/**
 * inertializer —— 四元数与根位移惯性化过渡引擎（S1-1，设计 §4.2）。
 *
 * 切换动作源或关键姿态目标时，不并行播放两段动画，也不做线性 crossfade：
 * 1. 计算切换瞬间的姿态差 `offset = prevOut * inverse(newTarget)` 与角速度差 `offsetVel`；
 * 2. 每帧通过临界阻尼弹簧（解析解，无条件稳定、零过冲弹回）把 `offset` 衰减到 0；
 * 3. 半衰期按偏差角度自适应映射至 [0.08, 0.20] s，上限 0.35 s。
 *
 * 为控制每帧计算预算（≤ 2 ms），默认追踪核心 18 根主骨（跳过手指细骨）。
 */
import * as THREE from "three";
import type { VRM, VRMHumanBoneName } from "@pixiv/three-vrm";

export const INERTIALIZED_BONES: readonly VRMHumanBoneName[] = [
  "hips",
  "spine",
  "chest",
  "upperChest",
  "neck",
  "head",
  "leftShoulder",
  "leftUpperArm",
  "leftLowerArm",
  "leftHand",
  "rightShoulder",
  "rightUpperArm",
  "rightLowerArm",
  "rightHand",
  "leftUpperLeg",
  "leftLowerLeg",
  "leftFoot",
  "rightUpperLeg",
  "rightLowerLeg",
  "rightFoot",
];

const LN2_4 = 4 * Math.LN2;
const MIN_HALF_LIFE = 0.08;
const MAX_ADAPTIVE_HALF_LIFE = 0.2;
const HARD_MAX_HALF_LIFE = 0.35;

/** 纯函数：一维临界阻尼弹簧步进（解析解，任意 dt>0 绝对稳定且无过冲）。 */
export function dampSpringScalar(
  x: number,
  v: number,
  halfLife: number,
  dt: number,
): { x: number; v: number } {
  if (dt <= 0) return { x, v };
  const hl = Math.min(HARD_MAX_HALF_LIFE, Math.max(0.01, halfLife));
  const y = LN2_4 / hl;
  const ey = Math.exp(-y * dt);
  const j1 = v + y * x;
  return {
    x: ey * (x + j1 * dt),
    v: ey * (v - y * j1 * dt),
  };
}

/** 根据偏差角度（弧度）自适应计算半衰期：小偏差快收敛（0.08s），大偏差平稳（0.20s）。 */
export function adaptiveHalfLife(angleRad: number): number {
  const t = THREE.MathUtils.clamp(angleRad / Math.PI, 0, 1);
  return THREE.MathUtils.lerp(MIN_HALF_LIFE, MAX_ADAPTIVE_HALF_LIFE, t);
}

/** 单位四元数转轴角向量（长度 = 最短弧角度 ∈ [0, π]）。 */
export function quatToAxisAngleVec(q: THREE.Quaternion, out = new THREE.Vector3()): THREE.Vector3 {
  const sign = q.w < 0 ? -1 : 1;
  const qw = THREE.MathUtils.clamp(q.w * sign, -1, 1);
  const sinHalf = Math.sqrt(Math.max(0, 1 - qw * qw));
  const angle = 2 * Math.acos(qw);
  if (sinHalf < 1e-6 || angle < 1e-6) {
    return out.set(0, 0, 0);
  }
  const scale = angle / sinHalf;
  return out.set(q.x * sign * scale, q.y * sign * scale, q.z * sign * scale);
}

/** 轴角向量转单位四元数。 */
export function axisAngleVecToQuat(
  vec: THREE.Vector3,
  out = new THREE.Quaternion(),
): THREE.Quaternion {
  const angle = vec.length();
  if (angle < 1e-6) return out.identity();
  const half = angle * 0.5;
  const s = Math.sin(half) / angle;
  return out.set(vec.x * s, vec.y * s, vec.z * s, Math.cos(half)).normalize();
}

interface BoneSpringState {
  node: THREE.Object3D;
  /** 上一帧最终输出姿态 */
  prevOut: THREE.Quaternion;
  /** 上一帧估算角速度（轴角 rad/s） */
  prevVel: THREE.Vector3;
  /** 当前剩余旋转偏差（轴角向量） */
  offsetVec: THREE.Vector3;
  /** 当前剩余偏差角速度 */
  offsetVel: THREE.Vector3;
  halfLife: number;
  initialized: boolean;
}

export class SkeletonInertializer {
  private readonly bones: BoneSpringState[] = [];
  private readonly hipsNode: THREE.Object3D | null;
  private readonly prevHipsPos = new THREE.Vector3();
  private readonly prevHipsVel = new THREE.Vector3();
  private readonly hipsOffset = new THREE.Vector3();
  private readonly hipsOffsetVel = new THREE.Vector3();
  private hipsHalfLife = 0.14;
  private hipsInitialized = false;
  private pendingTransition = false;
  private pendingHalfLifeOverride: number | null = null;

  // 复用临时对象，避免逐帧 GC 分配
  private readonly tmpQ1 = new THREE.Quaternion();
  private readonly tmpQ2 = new THREE.Quaternion();
  private readonly tmpV1 = new THREE.Vector3();

  constructor(
    humanoid: VRM["humanoid"],
    boneNames: readonly VRMHumanBoneName[] = INERTIALIZED_BONES,
  ) {
    for (const name of boneNames) {
      const node = humanoid.getNormalizedBoneNode(name);
      if (!node) continue;
      this.bones.push({
        node,
        prevOut: node.quaternion.clone(),
        prevVel: new THREE.Vector3(),
        offsetVec: new THREE.Vector3(),
        offsetVel: new THREE.Vector3(),
        halfLife: 0.12,
        initialized: false,
      });
    }
    this.hipsNode = humanoid.getNormalizedBoneNode("hips");
  }

  /**
   * 标记源切换：在下一帧 `apply()` 时将上一帧输出平滑过渡到新源目标，
   * 保证位置和速度连续且无需两段动画同时播放。
   */
  triggerTransition(halfLifeOverrideSec?: number): void {
    this.pendingTransition = true;
    this.pendingHalfLifeOverride =
      halfLifeOverrideSec != null
        ? THREE.MathUtils.clamp(halfLifeOverrideSec, 0.04, HARD_MAX_HALF_LIFE)
        : null;
  }

  /** 立即清空残余偏差（用于换模型/强制复位）。 */
  reset(): void {
    this.pendingTransition = false;
    this.pendingHalfLifeOverride = null;
    for (const b of this.bones) {
      b.offsetVec.set(0, 0, 0);
      b.offsetVel.set(0, 0, 0);
      b.prevVel.set(0, 0, 0);
      b.initialized = false;
    }
    this.hipsOffset.set(0, 0, 0);
    this.hipsOffsetVel.set(0, 0, 0);
    this.prevHipsVel.set(0, 0, 0);
    this.hipsInitialized = false;
  }

  /** 当前是否存在尚未收敛的过渡残差（用于测试与调试观测）。 */
  isActive(): boolean {
    if (this.hipsOffset.lengthSq() > 1e-8) return true;
    return this.bones.some((b) => b.offsetVec.lengthSq() > 1e-8);
  }

  /** 在所有姿态层写入骨骼后、最终渲染前调用。 */
  apply(dt: number): void {
    const safeDt = Math.min(Math.max(dt, 1 / 240), 0.1);
    const transitioning = this.pendingTransition;
    const hlOverride = this.pendingHalfLifeOverride;
    this.pendingTransition = false;
    this.pendingHalfLifeOverride = null;

    for (const b of this.bones) {
      const target = b.node.quaternion;
      if (!b.initialized) {
        b.prevOut.copy(target);
        b.prevVel.set(0, 0, 0);
        b.initialized = true;
        continue;
      }

      if (transitioning) {
        // diff = prevOut * inverse(newTarget) => diff * newTarget === prevOut
        this.tmpQ1.copy(target).invert();
        this.tmpQ2.copy(b.prevOut).multiply(this.tmpQ1);
        quatToAxisAngleVec(this.tmpQ2, b.offsetVec);
        b.offsetVel.copy(b.prevVel);
        b.halfLife = hlOverride ?? adaptiveHalfLife(b.offsetVec.length());
      }

      if (b.offsetVec.lengthSq() > 1e-10 || b.offsetVel.lengthSq() > 1e-10) {
        const sx = dampSpringScalar(b.offsetVec.x, b.offsetVel.x, b.halfLife, safeDt);
        const sy = dampSpringScalar(b.offsetVec.y, b.offsetVel.y, b.halfLife, safeDt);
        const sz = dampSpringScalar(b.offsetVec.z, b.offsetVel.z, b.halfLife, safeDt);
        b.offsetVec.set(sx.x, sy.x, sz.x);
        b.offsetVel.set(sx.v, sy.v, sz.v);
        if (b.offsetVec.lengthSq() < 1e-10 && b.offsetVel.lengthSq() < 1e-10) {
          b.offsetVec.set(0, 0, 0);
          b.offsetVel.set(0, 0, 0);
        } else {
          axisAngleVecToQuat(b.offsetVec, this.tmpQ1);
          target.premultiply(this.tmpQ1).normalize();
        }
      }

      // 估算本帧真实输出角速度，供下一次突然切换时保持速度连续
      this.tmpQ1.copy(b.prevOut).invert();
      this.tmpQ2.copy(target).multiply(this.tmpQ1);
      quatToAxisAngleVec(this.tmpQ2, this.tmpV1);
      b.prevVel.copy(this.tmpV1).divideScalar(safeDt);
      b.prevOut.copy(target);
    }

    if (this.hipsNode) {
      const pos = this.hipsNode.position;
      if (!this.hipsInitialized) {
        this.prevHipsPos.copy(pos);
        this.prevHipsVel.set(0, 0, 0);
        this.hipsInitialized = true;
      } else {
        if (transitioning) {
          this.hipsOffset.copy(this.prevHipsPos).sub(pos);
          this.hipsOffsetVel.copy(this.prevHipsVel);
          const dist = this.hipsOffset.length();
          this.hipsHalfLife =
            hlOverride ??
            THREE.MathUtils.lerp(MIN_HALF_LIFE, MAX_ADAPTIVE_HALF_LIFE, Math.min(1, dist / 0.5));
        }
        if (this.hipsOffset.lengthSq() > 1e-10 || this.hipsOffsetVel.lengthSq() > 1e-10) {
          const px = dampSpringScalar(
            this.hipsOffset.x,
            this.hipsOffsetVel.x,
            this.hipsHalfLife,
            safeDt,
          );
          const py = dampSpringScalar(
            this.hipsOffset.y,
            this.hipsOffsetVel.y,
            this.hipsHalfLife,
            safeDt,
          );
          const pz = dampSpringScalar(
            this.hipsOffset.z,
            this.hipsOffsetVel.z,
            this.hipsHalfLife,
            safeDt,
          );
          this.hipsOffset.set(px.x, py.x, pz.x);
          this.hipsOffsetVel.set(px.v, py.v, pz.v);
          pos.add(this.hipsOffset);
        }
        this.prevHipsVel.copy(pos).sub(this.prevHipsPos).divideScalar(safeDt);
        this.prevHipsPos.copy(pos);
      }
    }
  }
}
