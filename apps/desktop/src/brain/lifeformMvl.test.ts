import { describe, expect, it } from "vitest";
import { createMemorySelfStateClient } from "../api/selfStateClient";
import { canPlayMicroSound } from "../character/microAudio";
import { LifeformRuntime } from "./lifeformRuntime";
import { runHeadlessSimulation, type SimulationScenario } from "./lifeformSim";
import { simulateOfflinePeriod } from "./offlineSim";

describe("S3 MVL embodied lifeform闭环与 7 天无头仿真", () => {
  it("runs 7-day headless simulation across all 4 scenarios with 0 back-and-forth jitter", () => {
    const scenarios: SimulationScenario[] = ["active", "sparse", "neglected", "poked"];
    for (const sc of scenarios) {
      const report = runHeadlessSimulation(sc, 7, 2026);
      expect(report.failures, `scenario=${sc}`).toEqual([]);
      expect(report.passed).toBe(true);
      expect(report.backAndForth1Min).toBe(0);
    }
  });

  it("handles five-stage touch reaction, annoyed refusal, soothe repair, drag/land, and offline book persistence", async () => {
    let clock = Date.UTC(2026, 11, 29, 10, 0, 0);
    const store = createMemorySelfStateClient(() => clock);
    const rt = new LifeformRuntime({ store, now: () => clock, random: () => 0.42 });
    await rt.hydrate();

    // 1. 轻抚头顶 → 立即进入 petted 反应且关系升温
    const trustBefore = rt.currentState.relation.trust;
    rt.onTouch("Head", false, clock);
    expect(rt.snapshot().behavior).toBe("petted");
    expect(rt.currentState.relation.trust).toBeGreaterThan(trustBefore);

    // 2. 连续戳击 3 次 → 触发赌气拒绝态；轻抚安抚可立即修复
    clock += 2500;
    rt.onTouch("Face", false, clock);
    rt.onTouch("Face", false, clock + 400);
    rt.onTouch("Face", true, clock + 800);
    clock += 2000;
    const refused = rt.stepDecision({
      nowMs: clock,
      hour: 10,
      focused: false,
      idleMs: 0,
      cursorNovelty: false,
    });
    expect(refused.refusing).toBe("annoyed");

    // 轻抚安抚修复
    clock += 7000;
    rt.onTouch("Head", false, clock);
    clock += 2000;
    const repaired = rt.stepDecision({
      nowMs: clock,
      hour: 10,
      focused: false,
      idleMs: 0,
      cursorNovelty: false,
    });
    expect(repaired.refusing).toBe("none");

    // 3. 拖拽悬垂 → 松手落地缓冲
    rt.onDragMotion(true, false, clock + 100);
    expect(rt.snapshot().behavior).toBe("drag_dangle");
    rt.onDragMotion(false, true, clock + 500);
    expect(rt.snapshot().behavior).toBe("land_cushion");

    // 4. 离线 3 小时重进 → 自动推进看书进度与精力恢复（跨会话保留）
    await rt.shutdown();
    const loaded = await store.load();
    const offline = simulateOfflinePeriod(loaded.state, clock + 3 * 3_600_000, 3);
    expect(offline.pagesRead).toBeGreaterThan(0);
    expect(offline.summary).toBeTruthy();
  });

  it("enforces strict silence gates for local micro audio and full permission revocation degradation", async () => {
    expect(
      canPlayMicroSound({
        enabled: true,
        focused: true,
        audioPlaybackPermitted: true,
        externalAudioPlaying: false,
      }),
    ).toBe(false);
    expect(
      canPlayMicroSound({
        enabled: true,
        focused: false,
        audioPlaybackPermitted: false,
        externalAudioPlaying: null,
      }),
    ).toBe(false);
    expect(
      canPlayMicroSound({
        enabled: true,
        focused: false,
        audioPlaybackPermitted: true,
        externalAudioPlaying: true,
      }),
    ).toBe(false);
    expect(
      canPlayMicroSound({
        enabled: true,
        focused: false,
        audioPlaybackPermitted: true,
        externalAudioPlaying: false,
      }),
    ).toBe(true);

    // 全部感知授权关闭时，MVL 运行时仍完整成立无报错
    let clock = Date.UTC(2026, 11, 29, 14, 0, 0);
    const store = createMemorySelfStateClient(() => clock);
    const rt = new LifeformRuntime({ store, now: () => clock, random: () => 0.3 });
    await rt.hydrate();
    await rt.updatePermissions({
      windowCategory: false,
      inputRate: false,
      audioPlayback: false,
      cursorMotion: false,
      systemIdle: false,
    });
    for (let i = 0; i < 30; i += 1) {
      clock += 1000;
      const snap = rt.stepDecision({
        nowMs: clock,
        hour: 14,
        focused: false,
        idleMs: 999999,
        cursorNovelty: true,
      });
      expect(snap.behavior).toBeTruthy();
    }
  });

  it("never overwrites persisted state.json before hydrate() finishes", async () => {
    const clock = Date.UTC(2026, 11, 29, 16, 0, 0);
    const store = createMemorySelfStateClient(() => clock);
    // 先通过正常会话写入历史进度（sessionCount = 1，提高关系信任度）
    const first = new LifeformRuntime({ store, now: () => clock, random: () => 0.4 });
    await first.hydrate();
    first.onTouch("Head", false, clock);
    const savedTrust = first.currentState.relation.trust;
    await first.shutdown();

    // 模拟冷启动卸载竞态：新实例尚未 hydrate() 即触发互动并 shutdown()
    const unhydrated = new LifeformRuntime({ store, now: () => clock + 5000, random: () => 0.4 });
    unhydrated.onTouch("Face", false, clock + 5000);
    await unhydrated.shutdown();

    // 磁盘持久化状态必须完整保留，不得被默认空状态覆盖
    const after = await store.load();
    expect(after.state.sessionCount).toBe(1);
    expect(after.state.relation.trust).toBeCloseTo(savedTrust, 6);
  });

  it("treats Body tap as gentle wake (not cheek poke) and keeps soothe cleared even within 6s minDwell", async () => {
    let clock = Date.UTC(2026, 11, 29, 17, 0, 0);
    const store = createMemorySelfStateClient(() => clock);
    const rt = new LifeformRuntime({ store, now: () => clock, random: () => 0.4 });
    await rt.hydrate();

    // 连续轻点身体 3 次唤起聊天，绝不触发 poked / 赌气 / 戳脸高光
    const trustBefore = rt.currentState.relation.trust;
    rt.onTouch("Body", false, clock);
    rt.onTouch("Body", false, clock + 300);
    rt.onTouch("Body", false, clock + 600);
    expect(rt.snapshot().behavior).not.toBe("poked");
    expect(rt.currentState.relation.trust).toBeGreaterThanOrEqual(trustBefore);
    const bodySnap = rt.buildBodyStateSnapshot(clock + 700);
    expect(bodySnap.refusing).toBe("none");
    expect(bodySnap.recentEvents ?? []).not.toContain("刚被戳了一下脸颊");

    // 连续戳脸触发赌气后，在 minDwellMs(6s) 内摸头哄好，2s 后不应反弹回 refuse_annoyed
    clock += 2000;
    rt.onTouch("Face", false, clock);
    rt.onTouch("Face", false, clock + 300);
    rt.onTouch("Face", true, clock + 600);
    clock += 2000;
    expect(
      rt.stepDecision({ nowMs: clock, hour: 17, focused: false, idleMs: 0, cursorNovelty: false })
        .refusing,
    ).toBe("annoyed");

    // 仅过 1 秒（远小于 6s minDwellMs）即摸头哄好
    clock += 1000;
    rt.onTouch("Head", false, clock);
    clock += 2000;
    expect(
      rt.stepDecision({ nowMs: clock, hour: 17, focused: false, idleMs: 0, cursorNovelty: false })
        .refusing,
    ).toBe("none");
  });
});
