import { describe, expect, it } from "vitest";
import {
  computeBehaviorSwitchStats,
  computeBlinkStats,
  computeCyclicity,
  computeGazeError,
  computePoseSmoothness,
  computeReactionLatency,
  computeStaleDataImpactCount,
} from "./lifeformMetrics";
import { ProceduralLifeController } from "./vrm/proceduralLife";

describe("lifeformMetrics (S0-1 客观指标计算)", () => {
  it("computes reaction latency stats accurately", () => {
    const res = computeReactionLatency([
      { eventAtMs: 100, firstResponseAtMs: 140 },
      { eventAtMs: 200, firstResponseAtMs: 280 },
      { eventAtMs: 300, firstResponseAtMs: 360 },
    ]);
    expect(res.count).toBe(3);
    expect(res.meanMs).toBeCloseTo(60, 4);
    expect(res.maxMs).toBe(80);
  });

  it("distinguishes smooth trajectory from abrupt velocity jump", () => {
    const smooth = Array.from({ length: 60 }, (_, i) => {
      const t = i / 60;
      return { t, values: [Math.sin(t * 2)] };
    });
    const snapped = smooth.map((f, i) => ({
      t: f.t,
      values: [i >= 30 ? f.values[0] + 0.8 : f.values[0]],
    }));

    const s1 = computePoseSmoothness(smooth);
    const s2 = computePoseSmoothness(snapped);
    expect(s2.maxVelocityJump).toBeGreaterThan(s1.maxVelocityJump * 5);
    expect(s2.jerkRms).toBeGreaterThan(s1.jerkRms * 5);
  });

  it("detects periodic loop vs aperiodic procedural baseline", () => {
    // 严格周期正弦波：在周期滞后处自相关接近 1
    const periodic = Array.from({ length: 180 }, (_, i) => ({
      t: i / 30,
      values: [Math.sin((i / 30) * Math.PI * 2)],
    }));
    const pRes = computeCyclicity(periodic, 15, 45, 30);
    expect(pRes.peakAutocorrelation).toBeGreaterThan(0.95);
    expect(pRes.minWindowDistance).toBeLessThan(1e-6);

    // 现有 ProceduralLifeController 基线采样（用于建立 S0 对比基线）
    const ctrl = new ProceduralLifeController(() => 0.5);
    const lifeSamples = Array.from({ length: 300 }, (_, i) => {
      ctrl.step(1 / 30, true, 1);
      return { t: i / 30, values: [ctrl.breath, ctrl.sway, ctrl.gazeX, ctrl.gazeY] };
    });
    const lRes = computeCyclicity(lifeSamples, 60, 180, 30);
    expect(lRes.peakAutocorrelation).toBeGreaterThan(0);
    expect(lRes.minWindowDistance).toBeGreaterThan(0);
  });

  it("computes gaze error, blink rate, behavior switches, and stale impacts", () => {
    const gaze = computeGazeError([
      { targetDegX: 10, targetDegY: 0, actualDegX: 10, actualDegY: 0 },
      { targetDegX: 10, targetDegY: 0, actualDegX: 13, actualDegY: 4 },
    ]);
    expect(gaze.meanDeg).toBeCloseTo(2.5, 4);
    expect(gaze.maxDeg).toBeCloseTo(5, 4);

    const blinks = computeBlinkStats([0, 4000, 8000, 12000], 16_000);
    expect(blinks.meanIntervalSec).toBeCloseTo(4, 4);
    expect(blinks.blinksPerMinute).toBeCloseTo(15, 4);

    const switches = computeBehaviorSwitchStats(
      [
        { atMs: 0, behavior: "idle" },
        { atMs: 10_000, behavior: "read" },
        { atMs: 15_000, behavior: "idle" },
        { atMs: 90_000, behavior: "nap" },
      ],
      120_000,
    );
    expect(switches.switchCount).toBe(3);
    expect(switches.minDwellMs).toBe(5000);
    expect(switches.backAndForthCount1Min).toBe(1);

    expect(
      computeStaleDataImpactCount([
        { turnId: 1, activeTurnId: 2, mutatedState: false },
        { turnId: 1, activeTurnId: 2, mutatedState: true },
        { turnId: 2, activeTurnId: 2, mutatedState: true },
      ]),
    ).toBe(1);
  });
});
