import { describe, expect, it } from "vitest";
import { OVERWORK_HIGH_MINUTES, WORK_BREAK_RESET_MS, WorkIntensityTracker } from "./workIntensity";

function advanceWork(
  tracker: WorkIntensityTracker,
  startMs: number,
  minutes: number,
  opts: {
    localHour?: number;
    apm?: number;
    category?: string;
  } = {},
) {
  let now = startMs;
  const stepMs = 15_000;
  const steps = Math.ceil((minutes * 60_000) / stepMs);
  let last = tracker.step({
    nowMs: now,
    localHour: opts.localHour ?? 15,
    systemIdleMs: 500,
    inputRateApm: opts.apm ?? 70,
    windowCategory: opts.category ?? "ide",
    screenAsleep: false,
    focusGuarded: false,
  });
  for (let i = 0; i < steps; i++) {
    now += stepMs;
    last = tracker.step({
      nowMs: now,
      localHour: opts.localHour ?? 15,
      systemIdleMs: 1_000,
      inputRateApm: opts.apm ?? 70,
      windowCategory: opts.category ?? "ide",
      screenAsleep: false,
      focusGuarded: false,
    });
  }
  return { now, last };
}

describe("WorkIntensityTracker", () => {
  it("高强度敲代码达到阈值时绝不在打字中打断，停手进入自然停顿呼吸点才触发 overwork_break", () => {
    const tracker = new WorkIntensityTracker();
    const { now, last } = advanceWork(tracker, 1_000_000, OVERWORK_HIGH_MINUTES, {
      apm: 75,
      category: "ide",
    });

    // 仍在高速敲键盘：不触发关怀，但 summary 已就绪可喂入 BodyStateSnapshot
    expect(last.careEvent).toBeNull();
    expect(last.snapshot.level).toBe("high");
    expect(last.snapshot.continuousActiveMinutes).toBeGreaterThanOrEqual(OVERWORK_HIGH_MINUTES);
    expect(last.snapshot.summary).toContain("开发工具");

    // 停手 12 秒，进入自然停顿点 → 立即产出 overwork_break
    const breather = tracker.step({
      nowMs: now + 12_000,
      localHour: 15,
      systemIdleMs: 12_000,
      inputRateApm: 0,
      windowCategory: "ide",
      screenAsleep: false,
      focusGuarded: false,
    });
    expect(breather.snapshot.inNaturalBreather).toBe(true);
    expect(breather.careEvent?.careType).toBe("overwork_break");
    expect(breather.careEvent?.dedupeKey).toBe("work_care:break");

    // 冷却期内再次停顿不重复打扰
    const again = tracker.step({
      nowMs: now + 25_000,
      localHour: 15,
      systemIdleMs: 25_000,
      inputRateApm: 0,
      windowCategory: "ide",
      screenAsleep: false,
      focusGuarded: false,
    });
    expect(again.careEvent).toBeNull();
  });

  it("离开休息 >= 5 分钟或主屏息屏会自动清零连续工作时长", () => {
    const tracker = new WorkIntensityTracker();
    const { now } = advanceWork(tracker, 1_000_000, 35, { apm: 65, category: "ide" });
    expect(tracker.snapshot.continuousActiveMinutes).toBeGreaterThanOrEqual(35);

    const rested = tracker.step({
      nowMs: now + 10_000,
      localHour: 15,
      systemIdleMs: WORK_BREAK_RESET_MS + 1_000,
      inputRateApm: 0,
      windowCategory: "ide",
      screenAsleep: false,
      focusGuarded: false,
    });
    expect(rested.snapshot.continuousActiveMinutes).toBe(0);
    expect(rested.snapshot.level).toBe("resting");
    expect(rested.snapshot.summary).toBeNull();

    const { now: now2 } = advanceWork(tracker, now + 20_000, 30, { apm: 65, category: "ide" });
    const asleep = tracker.step({
      nowMs: now2 + 5_000,
      localHour: 15,
      systemIdleMs: 1_000,
      inputRateApm: 0,
      windowCategory: "ide",
      screenAsleep: true,
      focusGuarded: false,
    });
    expect(asleep.snapshot.continuousActiveMinutes).toBe(0);
    expect(asleep.snapshot.level).toBe("resting");
  });

  it("深夜 23:00–03:59 连续活跃 >= 30 分钟在自然停顿点触发 late_night_care，专注期静默", () => {
    const tracker = new WorkIntensityTracker();
    const { now } = advanceWork(tracker, 2_000_000, 31, {
      localHour: 1,
      apm: 35,
      category: "browser",
    });

    // 全屏/会议专注守护期静默不打扰
    const suppressed = tracker.step({
      nowMs: now + 10_000,
      localHour: 1,
      systemIdleMs: 10_000,
      inputRateApm: 0,
      windowCategory: "browser",
      screenAsleep: false,
      focusGuarded: true,
    });
    expect(suppressed.careEvent).toBeNull();

    const breather = tracker.step({
      nowMs: now + 12_000,
      localHour: 1,
      systemIdleMs: 12_000,
      inputRateApm: 0,
      windowCategory: "browser",
      screenAsleep: false,
      focusGuarded: false,
    });
    expect(breather.careEvent?.careType).toBe("late_night_care");
    expect(breather.snapshot.summary).toContain("深夜");
  });

  it("用户在设置中关闭久坐或深夜关怀开关时精准抑制主动提醒", () => {
    const tracker = new WorkIntensityTracker();
    const { now } = advanceWork(tracker, 3_000_000, OVERWORK_HIGH_MINUTES, {
      localHour: 1,
      apm: 72,
      category: "ide",
    });

    // 同时关闭深夜和久坐关怀 → 自然停顿点静默
    const bothOff = tracker.step({
      nowMs: now + 12_000,
      localHour: 1,
      systemIdleMs: 12_000,
      inputRateApm: 0,
      windowCategory: "ide",
      screenAsleep: false,
      focusGuarded: false,
      prefs: { workCareEnabled: false, lateNightCareEnabled: false },
    });
    expect(bothOff.careEvent).toBeNull();

    // 仅开久坐关怀、关深夜关怀 → 跳过 late_night_care，触发 overwork_break
    const workOnly = tracker.step({
      nowMs: now + 15_000,
      localHour: 1,
      systemIdleMs: 15_000,
      inputRateApm: 0,
      windowCategory: "ide",
      screenAsleep: false,
      focusGuarded: false,
      prefs: { workCareEnabled: true, lateNightCareEnabled: false },
    });
    expect(workOnly.careEvent?.careType).toBe("overwork_break");
  });
});
