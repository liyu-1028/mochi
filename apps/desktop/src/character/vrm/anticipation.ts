/**
 * anticipation —— 大动作预备相位生成器（S1-2，设计 §4.4）。
 *
 * 当目标姿态相对当前姿态的髋位移（> 0.04 H）或脊柱/头部转角变化（> 12°）超阈值时，
 * 在主运动前插入 80–150 ms 的反向预备相位：
 *   pre = -k * (target - start), k ∈ [0.15, 0.25]
 * 作用于髋与脊柱，并同步给出吸气增量信号（由呼吸层消费）。
 */
import type { EulerDeg, Vec3 } from "./poses/types";

export interface AnticipationInput {
  fromHipsOffset: Vec3;
  toHipsOffset: Vec3;
  fromSpineDeg: EulerDeg;
  toSpineDeg: EulerDeg;
  /** 可选覆写预备系数；0 表示显式禁用预备 */
  anticipationScale?: number;
}

export interface AnticipationPlan {
  /** 是否需要预备动作 */
  active: boolean;
  /** 预备时长（秒，0.08–0.15 s） */
  durationSec: number;
  /** 反向预备系数（0.15–0.25） */
  factor: number;
  /** 预备峰值相对起点的髋位移增量 */
  hipsPreDelta: [number, number, number];
  /** 预备峰值相对起点的脊柱角度增量（度） */
  spinePreDeltaDeg: [number, number, number];
  /** 同步触发的吸气增强量 [0, 1] */
  inhaleBoost: number;
}

const HIPS_THRESHOLD = 0.04;
const SPINE_DEG_THRESHOLD = 12;

export function planAnticipation(input: AnticipationInput): AnticipationPlan {
  if (input.anticipationScale === 0) {
    return {
      active: false,
      durationSec: 0,
      factor: 0,
      hipsPreDelta: [0, 0, 0],
      spinePreDeltaDeg: [0, 0, 0],
      inhaleBoost: 0,
    };
  }

  const dh: [number, number, number] = [
    input.toHipsOffset[0] - input.fromHipsOffset[0],
    input.toHipsOffset[1] - input.fromHipsOffset[1],
    input.toHipsOffset[2] - input.fromHipsOffset[2],
  ];
  const ds: [number, number, number] = [
    input.toSpineDeg[0] - input.fromSpineDeg[0],
    input.toSpineDeg[1] - input.fromSpineDeg[1],
    input.toSpineDeg[2] - input.fromSpineDeg[2],
  ];

  const hipsMag = Math.hypot(dh[0], dh[1], dh[2]);
  const spineMag = Math.hypot(ds[0], ds[1], ds[2]);
  if (hipsMag < HIPS_THRESHOLD && spineMag < SPINE_DEG_THRESHOLD) {
    return {
      active: false,
      durationSec: 0,
      factor: 0,
      hipsPreDelta: [0, 0, 0],
      spinePreDeltaDeg: [0, 0, 0],
      inhaleBoost: 0,
    };
  }

  const intensity = Math.min(1, Math.max(hipsMag / 0.35, spineMag / 35));
  const factor = Math.min(0.25, Math.max(0.15, input.anticipationScale ?? 0.15 + intensity * 0.1));
  const durationSec = Math.min(0.15, 0.08 + intensity * 0.07); // 80–150 ms

  return {
    active: true,
    durationSec,
    factor,
    hipsPreDelta: [-dh[0] * factor, -dh[1] * factor, -dh[2] * factor],
    spinePreDeltaDeg: [-ds[0] * factor, -ds[1] * factor, -ds[2] * factor],
    inhaleBoost: 0.25 + intensity * 0.35,
  };
}

/** 预备包络曲线：t ∈ [0, 1] 呈 sin(πt) 平滑起落，返回当前应叠加的权重 [0, 1]。 */
export function evaluateAnticipationEnvelope(elapsedSec: number, durationSec: number): number {
  if (durationSec <= 0 || elapsedSec <= 0 || elapsedSec >= durationSec) return 0;
  return Math.sin((elapsedSec / durationSec) * Math.PI);
}
