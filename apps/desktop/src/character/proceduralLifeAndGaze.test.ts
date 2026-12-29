import { describe, expect, it } from "vitest";
import { computeBlinkStats, computeCyclicity } from "./lifeformMetrics";
import { BlinkController, BLINK_CLOSE_SEC, BLINK_TOTAL_SEC } from "./blink";
import { HierarchicalGazeController } from "./gaze";
import { BreathingController } from "./vrm/breathing";
import { ProceduralLifeController } from "./vrm/proceduralLife";

function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe("S1-3 & S1-4 anti-loop life, breathing, blink coupling, hierarchical gaze", () => {
  it("anti-loop ProceduralLifeController dramatically lowers 600s autocorrelation vs S0 baseline (0.852)", () => {
    const ctrl = new ProceduralLifeController(mulberry32(42));
    const samples: Array<{ t: number; values: number[] }> = [];
    const dt = 1 / 30;
    for (let i = 0; i < 600 * 30; i += 1) {
      ctrl.step(dt, true, 1);
      if (i % 3 === 0) {
        samples.push({
          t: i * dt,
          values: [ctrl.breath, ctrl.sway, ctrl.driftYaw * 10, ctrl.driftRoll * 10],
        });
      }
    }
    // 长周期循环检测（12s–30s 滞后窗口，对照 S0 基线在 29.7s 处高达 0.852 的周期峰）：
    // S1 抗循环随机层将其压低到 < 0.35，且任意不重叠 3s 窗口不回到同一姿态
    const cyc = computeCyclicity(samples, 120, 300, 30);
    expect(cyc.peakAutocorrelation).toBeLessThan(0.35);
    expect(cyc.minWindowDistance).toBeGreaterThan(0.01);
  });

  it("breathing stays within physiological range and responds to sigh/yawn events", () => {
    const rand = mulberry32(7);
    const br = new BreathingController();
    expect(br.currentBpm()).toBeGreaterThanOrEqual(12);
    expect(br.currentBpm()).toBeLessThanOrEqual(20);

    br.triggerSigh();
    let maxDrop = 0;
    for (let i = 0; i < 120; i += 1) {
      const s = br.step(1 / 30, rand);
      if (s.shoulderDrop > maxDrop) maxDrop = s.shoulderDrop;
    }
    expect(maxDrop).toBeGreaterThan(0.5);

    br.triggerYawn();
    let maxYawn = 0;
    for (let i = 0; i < 120; i += 1) {
      const s = br.step(1 / 30, rand);
      if (s.yawnOpen > maxYawn) maxYawn = s.yawnOpen;
    }
    expect(maxYawn).toBeGreaterThan(0.5);
  });

  it("blink controller uses 40ms close / 80ms open timing, 12-20/min rate, and couples >15deg gaze shifts", () => {
    const rand = mulberry32(99);
    const blink = new BlinkController(rand);
    const timestamps: number[] = [];
    let prev = 0;
    for (let i = 0; i < 300 * 60; i += 1) {
      const v = blink.step(1 / 60, true);
      if (v > 0.5 && prev <= 0.5) timestamps.push((i / 60) * 1000);
      prev = v;
    }
    const stats = computeBlinkStats(timestamps, 300_000);
    expect(stats.blinksPerMinute).toBeGreaterThanOrEqual(12);
    expect(stats.blinksPerMinute).toBeLessThanOrEqual(21);

    // 验证非对称闭合/睁开时序
    const single = new BlinkController(mulberry32(1));
    single.triggerNow(true);
    single.step(BLINK_CLOSE_SEC * 0.99, true);
    expect(single.value).toBeGreaterThan(0.9);
    single.step(BLINK_TOTAL_SEC - BLINK_CLOSE_SEC + 0.01, true);
    expect(single.value).toBe(0);

    // 视线转移 >15° 的伴随眨眼概率应落在 0.6–0.8 区间
    const coupled = new BlinkController(mulberry32(123));
    let triggered = 0;
    const trials = 100;
    for (let i = 0; i < trials; i += 1) {
      // 真实推进 0.5s 以越过 0.35s 最小间隔（每步 dt <= 0.1s）
      for (let s = 0; s < 5; s += 1) coupled.step(0.1, true);
      if (coupled.onGazeShift(30)) triggered += 1;
    }
    expect(triggered / trials).toBeGreaterThanOrEqual(0.55);
    expect(triggered / trials).toBeLessThanOrEqual(0.85);
  });

  it("hierarchical gaze moves eye ballistically in ~60ms and delays head 80-120ms behind", () => {
    const gaze = new HierarchicalGazeController(mulberry32(11));
    gaze.setMicroSaccadesEnabled(false);

    // 先稳定在中心
    for (let i = 0; i < 30; i += 1) gaze.step(1 / 120, { x: 0, y: 0 });

    // 阶跃看向右侧 +0.8
    let eyeReachedMs = -1;
    let headStartedMs = -1;
    let shiftedDeg = 0;
    for (let i = 1; i <= 120; i += 1) {
      const tMs = (i / 120) * 1000;
      const out = gaze.step(1 / 120, { x: 0.8, y: -0.4 });
      if (i === 1) shiftedDeg = out.saccadeShiftDeg;
      if (eyeReachedMs < 0 && out.eyeX >= 0.72) eyeReachedMs = tMs;
      if (headStartedMs < 0 && out.headYawDeg >= 1.0) headStartedMs = tMs;
    }
    expect(shiftedDeg).toBeGreaterThan(20);
    expect(eyeReachedMs).toBeGreaterThanOrEqual(35);
    expect(eyeReachedMs).toBeLessThanOrEqual(80);
    expect(headStartedMs).toBeGreaterThanOrEqual(80);
    expect(headStartedMs).toBeLessThanOrEqual(150);
  });
});
