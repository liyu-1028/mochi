import * as THREE from "three";
import { describe, expect, it } from "vitest";
import type { VRM } from "@pixiv/three-vrm";
import { dampSpringScalar, SkeletonInertializer, quatToAxisAngleVec } from "./inertializer";
import { CHAIN_TIER_CONFIGS, DelayedSecondOrderScalar } from "./followThrough";
import { evaluateAnticipationEnvelope, planAnticipation } from "./anticipation";

function mockHumanoid() {
  const nodes = new Map<string, THREE.Object3D>();
  for (const name of ["hips", "spine", "head", "leftUpperArm", "leftLowerArm"]) {
    const o = new THREE.Object3D();
    o.name = name;
    nodes.set(name, o);
  }
  const humanoid = {
    getNormalizedBoneNode: (name: string) => nodes.get(name) ?? null,
  } as unknown as VRM["humanoid"];
  return { humanoid, nodes };
}

describe("S1-1 & S1-2 motion kernel (inertializer, followThrough, anticipation)", () => {
  it("critically damped spring converges smoothly to zero without overshoot", () => {
    let x = 1.0;
    let v = 0.0;
    for (let i = 0; i < 120; i += 1) {
      const next = dampSpringScalar(x, v, 0.12, 1 / 60);
      x = next.x;
      v = next.v;
      expect(x).toBeGreaterThanOrEqual(-1e-6); // 临界阻尼不过冲弹回
    }
    expect(Math.abs(x)).toBeLessThan(1e-3);
  });

  it("inertializer eliminates angle jump at sudden source switch and converges to new target", () => {
    const { humanoid, nodes } = mockHumanoid();
    const inertializer = new SkeletonInertializer(humanoid);
    const arm = nodes.get("leftUpperArm")!;
    const qA = new THREE.Quaternion().setFromEuler(new THREE.Euler(0, 0, -1.2));
    const qB = new THREE.Quaternion().setFromEuler(new THREE.Euler(0.6, 0.4, 0.2));

    // 先在 A 姿态稳定 5 帧
    for (let i = 0; i < 5; i += 1) {
      arm.quaternion.copy(qA);
      inertializer.apply(1 / 60);
    }

    // 突然切换到 B 姿态并触发惯性化
    inertializer.triggerTransition();
    const angles: number[] = [];
    for (let i = 0; i < 90; i += 1) {
      arm.quaternion.copy(qB);
      inertializer.apply(1 / 60);
      const diff = arm.quaternion.clone().multiply(qA.clone().invert());
      angles.push(quatToAxisAngleVec(diff).length());
    }

    // 第一帧离开 A 的位移必须平滑小步（远小于 A->B 总角度 ~1.5 rad）
    expect(angles[0]).toBeLessThan(0.25);
    // 1.5s 后基本收敛到目标 B
    const finalDiff = arm.quaternion.clone().multiply(qB.clone().invert());
    expect(quatToAxisAngleVec(finalDiff).length()).toBeLessThan(0.02);
  });

  it("follow-through chain delays forearm peak 40-120ms behind torso on step input", () => {
    const torso = new DelayedSecondOrderScalar(CHAIN_TIER_CONFIGS.torso, 0);
    const forearm = new DelayedSecondOrderScalar(CHAIN_TIER_CONFIGS.forearm, 0);

    const dt = 1 / 240;
    let torsoReachMs = -1;
    let forearmPeakMs = -1;
    let forearmMax = -Infinity;

    for (let i = 1; i <= 240; i += 1) {
      const tMs = i * dt * 1000;
      const vt = torso.step(1, dt);
      const vf = forearm.step(1, dt);
      if (torsoReachMs < 0 && vt >= 0.9) torsoReachMs = tMs;
      if (vf > forearmMax) {
        forearmMax = vf;
        forearmPeakMs = tMs;
      }
    }

    // 末端有轻微过冲（ζ=0.75 < 1）且峰值比近端 90% 到位晚 40-120ms
    expect(forearmMax).toBeGreaterThan(1.01);
    const lagMs = forearmPeakMs - torsoReachMs;
    expect(lagMs).toBeGreaterThanOrEqual(40);
    expect(lagMs).toBeLessThanOrEqual(120);
  });

  it("anticipation triggers reverse displacement in 10-25% range for large moves and skips small moves", () => {
    const small = planAnticipation({
      fromHipsOffset: [0, 0, 0],
      toHipsOffset: [0, -0.01, 0],
      fromSpineDeg: [0, 0, 0],
      toSpineDeg: [3, 0, 0],
    });
    expect(small.active).toBe(false);

    const sitDown = planAnticipation({
      fromHipsOffset: [0, 0, 0],
      toHipsOffset: [0, -0.38, 0],
      fromSpineDeg: [0, 0, 0],
      toSpineDeg: [14, 0, 0],
    });
    expect(sitDown.active).toBe(true);
    expect(sitDown.durationSec).toBeGreaterThanOrEqual(0.08);
    expect(sitDown.durationSec).toBeLessThanOrEqual(0.15);
    expect(sitDown.factor).toBeGreaterThanOrEqual(0.15);
    expect(sitDown.factor).toBeLessThanOrEqual(0.25);
    // 主运动向下 (-0.38)，预备必须反向向上 (>0)
    expect(sitDown.hipsPreDelta[1]).toBeGreaterThan(0.05);
    expect(
      evaluateAnticipationEnvelope(sitDown.durationSec * 0.5, sitDown.durationSec),
    ).toBeCloseTo(1, 4);
  });
});
