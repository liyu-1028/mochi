import { describe, expect, it } from "vitest";
import { createMemorySelfStateClient } from "../api/selfStateClient";
import {
  consumePendingReunion,
  publishPendingReunion,
  requeuePendingReunion,
  resetLifeformBridge,
  subscribeReunion,
} from "./lifeformBridge";
import { LifeformRuntime } from "./lifeformRuntime";
import {
  evaluateReunion,
  formatTimePeriod,
  REUNION_BRIEF_MIN_MS,
  REUNION_FULL_MIN_MS,
  REUNION_PENDING_TTL_MS,
  toReunionSignalPayload,
} from "./reunion";

describe("阶段 I1：重逢打招呼判定与休眠唤醒生命周期", () => {
  it("enforces exact thresholds: <15m silent, 15m~8h brief, >=8h full", () => {
    const t0 = new Date(2027, 0, 2, 10, 0, 0).getTime();

    // 首次安装不触发重逢
    expect(
      evaluateReunion({
        departedAtMs: t0,
        returnedAtMs: t0 + 10 * 3_600_000,
        trigger: "app_launch",
        relationTier: "初见",
        isFirstRun: true,
      }),
    ).toBeNull();

    // 不足 15 分钟不触发
    expect(
      evaluateReunion({
        departedAtMs: t0,
        returnedAtMs: t0 + REUNION_BRIEF_MIN_MS - 1,
        trigger: "system_wake",
        relationTier: "熟悉",
      }),
    ).toBeNull();

    // 15 分钟 ~ 8 小时 → 轻招呼 brief
    const brief = evaluateReunion({
      departedAtMs: t0,
      returnedAtMs: t0 + 45 * 60_000,
      trigger: "system_wake",
      relationTier: "熟络",
      offlineSummary: "刚才安静翻了 5 页书",
    });
    expect(brief).not.toBeNull();
    expect(brief?.tier).toBe("brief");
    expect(brief?.sameDay).toBe(true);
    expect(brief?.departedPeriod).toBe("上午");
    expect(brief?.offlineSummary).toBe("刚才安静翻了 5 页书");

    // 刚好小于 8 小时仍是 brief
    const almostFull = evaluateReunion({
      departedAtMs: t0,
      returnedAtMs: t0 + REUNION_FULL_MIN_MS - 60_000,
      trigger: "app_launch",
      relationTier: "熟络",
    });
    expect(almostFull?.tier).toBe("brief");

    // ≥ 8 小时（一个工作日或隔夜）→ 完整重逢问候 full
    const departedLate = new Date(2027, 0, 1, 1, 30, 0).getTime();
    const returnedMorning = new Date(2027, 0, 2, 10, 0, 0).getTime();
    const full = evaluateReunion({
      departedAtMs: departedLate,
      returnedAtMs: returnedMorning,
      trigger: "app_launch",
      relationTier: "亲近",
      lastActivity: "在看书",
    });
    expect(full?.tier).toBe("full");
    expect(full?.sameDay).toBe(false);
    expect(full?.departedHour).toBe(1);
    expect(full?.departedPeriod).toBe("凌晨");
    expect(full?.returnedPeriod).toBe("上午");
    const payload = toReunionSignalPayload(full!);
    expect(payload.tier).toBe("full");
    expect(payload.trigger).toBe("app_launch");
    expect(payload.lastActivity).toBe("在看书");
  });

  it("formats local hours into natural Chinese periods", () => {
    expect(formatTimePeriod(2)).toBe("凌晨");
    expect(formatTimePeriod(7)).toBe("早上");
    expect(formatTimePeriod(10)).toBe("上午");
    expect(formatTimePeriod(12)).toBe("中午");
    expect(formatTimePeriod(16)).toBe("下午");
    expect(formatTimePeriod(19)).toBe("傍晚");
    expect(formatTimePeriod(21)).toBe("晚上");
    expect(formatTimePeriod(23)).toBe("深夜");
  });

  it("persists departure timestamp on sleep/shutdown and emits reunion on cold relaunch & wake", async () => {
    let clock = new Date(2027, 0, 1, 23, 30, 0).getTime();
    const store = createMemorySelfStateClient(() => clock);

    // 第一次打开（首次安装）：无重逢
    const first = new LifeformRuntime({ store, now: () => clock, random: () => 0.4 });
    const firstRes = await first.hydrate();
    expect(firstRes.reunion).toBeNull();
    await first.shutdown();

    // 关应用 9 小时后再次打开（隔夜完整重逢）
    clock += 9 * 3_600_000;
    const second = new LifeformRuntime({ store, now: () => clock, random: () => 0.4 });
    const secondRes = await second.hydrate();
    expect(secondRes.reunion?.tier).toBe("full");
    expect(secondRes.reunion?.trigger).toBe("app_launch");

    // 运行期合盖睡眠 30 分钟后唤醒 → 轻招呼 brief
    const sleepAt = clock + 5 * 60_000;
    clock = sleepAt;
    await second.onSystemSleep(sleepAt);
    const wakeAt = sleepAt + 30 * 60_000;
    clock = wakeAt;
    const wakeReunion = await second.onSystemWake(sleepAt, wakeAt, "system_wake");
    expect(wakeReunion?.tier).toBe("brief");
    expect(wakeReunion?.trigger).toBe("system_wake");

    // 桥接单次消费与 TTL 过期
    resetLifeformBridge();
    publishPendingReunion(wakeReunion);
    expect(consumePendingReunion(wakeAt + 1000)?.tier).toBe("brief");
    expect(consumePendingReunion(wakeAt + 2000)).toBeNull();

    publishPendingReunion(wakeReunion);
    expect(consumePendingReunion(wakeAt + REUNION_PENDING_TTL_MS + 1)).toBeNull();
    resetLifeformBridge();
  });

  it("P0-2/P1-4 回归：onSystemWake 单飞去重、return_from_away 不重复离线模拟、requeue 不递归", async () => {
    let clock = new Date(2027, 0, 2, 10, 0, 0).getTime();
    const store = createMemorySelfStateClient(() => clock);
    const rt = new LifeformRuntime({ store, now: () => clock, random: () => 0.4 });
    await rt.hydrate();

    // 1. 同一离开并发调用两次 onSystemWake（原生 wake + 墙钟兜底）仅触发一次
    const departed = clock;
    clock += 40 * 60_000;
    const [r1, r2] = await Promise.all([
      rt.onSystemWake(departed, clock, "system_wake"),
      rt.onSystemWake(departed, clock + 500, "system_wake"),
    ]);
    expect([r1, r2].filter(Boolean)).toHaveLength(1);

    // 2. return_from_away 进程未挂起：不重跑 simulateOfflinePeriod（精力不被双倍回满）
    rt.currentState.needs.energy = 42;
    const beforeEnergy = rt.currentState.needs.energy;
    const awayDepart = clock + 2 * 60_000;
    clock = awayDepart + 30 * 60_000;
    const awayEvt = await rt.onSystemWake(awayDepart, clock, "return_from_away");
    expect(awayEvt?.tier).toBe("brief");
    expect(rt.currentState.needs.energy).toBe(beforeEnergy);

    // 3. requeuePendingReunion 静默回填不触发订阅者防递归
    resetLifeformBridge();
    let listenerCalls = 0;
    const unsub = subscribeReunion(() => {
      listenerCalls += 1;
    });
    requeuePendingReunion(awayEvt!);
    expect(listenerCalls).toBe(0);
    expect(consumePendingReunion(clock + 1000)?.trigger).toBe("return_from_away");
    unsub();
    resetLifeformBridge();
  });
});
