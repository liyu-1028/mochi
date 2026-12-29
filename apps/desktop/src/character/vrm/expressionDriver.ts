/**
 * expressionDriver —— L1/L0 两级表情驱动、区级时序与说话口型仲裁（S2-1/S2-4，设计 §4.7）。
 *
 * 特性：
 * - L1（VRoid Fcl / ARKit）：眉、眼、口三区按独立时间常数与眼/口先导延迟（40–80 ms）驱动；
 *   可用左右眼通道每次新实例随机施加 ±5–10% 微不对称；
 *   说话时（mouthOpen > 0.08）口部表情权重压低至 ≤ 30%，眉眼情绪 100% 完整保留；
 * - L0（标准 VRM 6 preset）：自动回落到标准 preset；说话时对带强嘴部变形的 preset 动态限幅，
 *   并输出头部微倾补偿提示（postureHintDeg）；
 * - 基线微表情：静息绝不归零，按人格基线愉悦度叠加慢噪声保持小幅眉眼/嘴角张力。
 */
import * as THREE from "three";
import type { VRM } from "@pixiv/three-vrm";
import {
  PROTOTYPE_LIBRARY,
  type BrowChannel,
  type EmotionPrototype,
  type EyeChannel,
  type MouthChannel,
  type VisualEmoteSymbol,
} from "./expressionPrototypes";
import {
  probeExpressionCapability,
  type ExpressionCapability,
  type MorphBinding,
} from "./expressionProber";

export interface ExpressionDriveInput {
  /** 各情绪原型的目标权重（一般由 EmotionField 产出，总和 ≤ 1.2） */
  weights: Partial<Record<EmotionPrototype, number>>;
  /** 当前口型张开度（0..1，用于说话时口型仲裁） */
  mouthOpen: number;
  /** 说话音高/重音增强（0..1，在音高峰值处微幅加强眉毛表现） */
  pitchAccent?: number;
  /** 人格基线愉悦度（0..1，决定静息微表情基线，永不归零） */
  baselinePleasure?: number;
}

export interface ExpressionFrameOutput {
  tier: ExpressionCapability["tier"];
  /** 脸颊 blush 目标透明度 [0, 1]（供 VisualEmotes 消费） */
  blush: number;
  /** 激活的轻量神态微符号 */
  symbol: VisualEmoteSymbol;
  /** 辅助头部微倾补偿（度）[pitch, roll] */
  postureHintDeg: [number, number];
  /** 观测快照：当前眉/眼/口三区标量活跃度（供单测校验起落时序与口部压制） */
  metrics: {
    browEnergy: number;
    eyeEnergy: number;
    mouthEnergy: number;
    asymmetryBias: number;
  };
}

interface DelayedZoneChannel {
  current: number;
  pendingTarget: number;
  delayRemainingSec: number;
  lastGoal: number;
}

const BROW_CHANNELS: readonly BrowChannel[] = ["joy", "fun", "angry", "sorrow", "surprised"];
const EYE_CHANNELS: readonly EyeChannel[] = [
  "joy",
  "fun",
  "angry",
  "sorrow",
  "surprised",
  "close",
  "spread",
];
const MOUTH_CHANNELS: readonly MouthChannel[] = [
  "joy",
  "fun",
  "angry",
  "sorrow",
  "surprised",
  "up",
  "down",
  "small",
  "close",
];

function applyBindings(bindings: readonly MorphBinding[] | undefined, value: number): void {
  if (!bindings || bindings.length === 0) return;
  const clamped = THREE.MathUtils.clamp(value, 0, 1);
  for (const b of bindings) {
    const inf = b.mesh.morphTargetInfluences;
    if (inf && b.index < inf.length) inf[b.index] = clamped;
  }
}

export class ExpressionDriver {
  readonly capability: ExpressionCapability;
  private readonly browState = new Map<BrowChannel, DelayedZoneChannel>();
  private readonly eyeState = new Map<EyeChannel, DelayedZoneChannel>();
  private readonly mouthState = new Map<MouthChannel, DelayedZoneChannel>();
  private readonly l0Weights = new Map<string, number>();

  private elapsed = 0;
  private dominantProto: EmotionPrototype | null = null;
  /** 每次切换主导情绪实例时重采样 ±5–10% 左右微不对称偏置 */
  private asymmetryBias = 0;
  private currentBlush = 0;
  private currentHintPitch = 0;
  private currentHintRoll = 0;

  constructor(
    private readonly vrm: VRM,
    private readonly random = Math.random,
    capabilityOverride?: ExpressionCapability,
  ) {
    this.capability = capabilityOverride ?? probeExpressionCapability(vrm);
    for (const c of BROW_CHANNELS) {
      this.browState.set(c, { current: 0, pendingTarget: 0, delayRemainingSec: 0, lastGoal: 0 });
    }
    for (const c of EYE_CHANNELS) {
      this.eyeState.set(c, { current: 0, pendingTarget: 0, delayRemainingSec: 0, lastGoal: 0 });
    }
    for (const c of MOUTH_CHANNELS) {
      this.mouthState.set(c, { current: 0, pendingTarget: 0, delayRemainingSec: 0, lastGoal: 0 });
    }
  }

  /** 将当前所有驱动通道清零（用于切回旧兼容路径或销毁）。 */
  clear(): void {
    for (const ch of BROW_CHANNELS) applyBindings(this.capability.brow[ch], 0);
    for (const ch of EYE_CHANNELS) applyBindings(this.capability.eye[ch], 0);
    for (const ch of MOUTH_CHANNELS) applyBindings(this.capability.mouth[ch], 0);
    applyBindings(this.capability.eyeLeft.joy, 0);
    applyBindings(this.capability.eyeRight.joy, 0);
    applyBindings(this.capability.eyeLeft.close, 0);
    applyBindings(this.capability.eyeRight.close, 0);
    const em = this.vrm.expressionManager;
    if (em) {
      for (const preset of this.l0Weights.keys()) em.setValue(preset, 0);
    }
    this.l0Weights.clear();
  }

  step(dt: number, input: ExpressionDriveInput): ExpressionFrameOutput {
    const safeDt = Math.min(Math.max(dt, 0), 0.1);
    this.elapsed += safeDt;

    const baselineP = THREE.MathUtils.clamp(input.baselinePleasure ?? 0.5, 0, 1);
    const pitchAccent = THREE.MathUtils.clamp(input.pitchAccent ?? 0, 0, 1);
    const mouthOpen = THREE.MathUtils.clamp(input.mouthOpen, 0, 1);

    // 1. 聚合 15 原型权重 → 主导原型、时间常数、blush、微符号与姿态提示
    let dominant: EmotionPrototype | null = null;
    let dominantWeight = 0;
    let onsetMsSum = 0;
    let decayMsSum = 0;
    let eyeLeadMsSum = 0;
    let weightTotal = 0;
    let targetBlush = 0;
    let hintPitch = 0;
    let hintRoll = 0;
    let activeSymbol: VisualEmoteSymbol = "none";

    const browGoal: Record<BrowChannel, number> = {
      joy: 0,
      fun: 0,
      angry: 0,
      sorrow: 0,
      surprised: 0,
    };
    const eyeGoal: Record<EyeChannel, number> = {
      joy: 0,
      fun: 0,
      angry: 0,
      sorrow: 0,
      surprised: 0,
      close: 0,
      spread: 0,
    };
    const mouthGoal: Record<MouthChannel, number> = {
      joy: 0,
      fun: 0,
      angry: 0,
      sorrow: 0,
      surprised: 0,
      up: 0,
      down: 0,
      small: 0,
      close: 0,
    };
    const l0Goal: Record<string, number> = {
      happy: 0,
      angry: 0,
      sad: 0,
      relaxed: 0,
      surprised: 0,
    };

    for (const [key, rawWeight] of Object.entries(input.weights) as Array<
      [EmotionPrototype, number | undefined]
    >) {
      const w = THREE.MathUtils.clamp(rawWeight ?? 0, 0, 1);
      if (w <= 0.005) continue;
      const spec = PROTOTYPE_LIBRARY[key];
      if (!spec) continue;
      weightTotal += w;
      onsetMsSum += spec.onsetMs * w;
      decayMsSum += spec.decayMs * w;
      eyeLeadMsSum += spec.eyeLeadMs * w;
      targetBlush = Math.max(targetBlush, spec.blush * w);
      hintPitch += spec.postureHintDeg[0] * w;
      hintRoll += spec.postureHintDeg[1] * w;

      if (w > dominantWeight) {
        dominantWeight = w;
        dominant = key;
        if (w >= 0.32 && spec.symbol !== "none") activeSymbol = spec.symbol;
      }

      for (const [ch, v] of Object.entries(spec.brow) as Array<[BrowChannel, number]>) {
        browGoal[ch] = Math.min(1, browGoal[ch] + v * w);
      }
      for (const [ch, v] of Object.entries(spec.eye) as Array<[EyeChannel, number]>) {
        eyeGoal[ch] = Math.min(1, eyeGoal[ch] + v * w);
      }
      for (const [ch, v] of Object.entries(spec.mouth) as Array<[MouthChannel, number]>) {
        mouthGoal[ch] = Math.min(1, mouthGoal[ch] + v * w);
      }
      for (const [preset, v] of Object.entries(spec.l0Presets)) {
        l0Goal[preset] = Math.min(1, (l0Goal[preset] ?? 0) + (v ?? 0) * w);
      }
    }

    // 每次进入新的主导表情实例，随机生成 ±5–10% 左右微不对称偏置
    if (dominant !== this.dominantProto) {
      this.dominantProto = dominant;
      if (dominant && this.capability.asymmetrySupported) {
        const mag = 0.05 + this.random() * 0.05;
        this.asymmetryBias = this.random() < 0.5 ? -mag : mag;
      } else {
        this.asymmetryBias = 0;
      }
    }

    // 2. 静息基线微表情（永不归零）：按人格基线愉悦度叠加慢噪声
    const slowNoise = 0.015 * Math.sin(this.elapsed * 0.41) + 0.01 * Math.sin(this.elapsed * 0.73);
    const baselineMouthUp = THREE.MathUtils.clamp(0.05 + baselineP * 0.07 + slowNoise, 0.03, 0.14);
    const baselineEyeWarmth = THREE.MathUtils.clamp(
      0.04 + baselineP * 0.05 + slowNoise,
      0.02,
      0.12,
    );
    mouthGoal.up = Math.max(mouthGoal.up, baselineMouthUp);
    eyeGoal.fun = Math.max(eyeGoal.fun, baselineEyeWarmth);
    l0Goal.relaxed = Math.max(l0Goal.relaxed, 0.06 + baselineP * 0.06 + slowNoise * 0.5);

    // 说话音高峰值微幅加强眉毛表现
    if (pitchAccent > 0.05) {
      browGoal.fun = Math.min(1, browGoal.fun + pitchAccent * 0.22);
    }

    // 3. 说话口型仲裁：L1 将表情口部压低至 ≤ 30%；L0 动态限幅强口部 preset
    const speaking = mouthOpen > 0.08;
    if (speaking) {
      const mouthCap = 0.3 * (1 - mouthOpen * 0.45);
      for (const ch of MOUTH_CHANNELS) {
        mouthGoal[ch] = Math.min(mouthGoal[ch], mouthCap);
      }
    }

    const avgOnsetSec = (weightTotal > 0 ? onsetMsSum / weightTotal : 260) / 1000;
    const avgDecaySec = (weightTotal > 0 ? decayMsSum / weightTotal : 500) / 1000;
    const avgEyeLeadSec = (weightTotal > 0 ? eyeLeadMsSum / weightTotal : 50) / 1000;

    // 4. 按能力档位写入模型
    let browEnergy = 0;
    let eyeEnergy = 0;
    let mouthEnergy = 0;

    if (this.capability.tier !== "L0-standard") {
      // L1 分区驱动：正性情绪眼先于口（口延迟 avgEyeLeadSec）；悲伤时口先于眼（眼延迟 |avgEyeLeadSec|）
      const eyeDelaySec = avgEyeLeadSec < 0 ? Math.abs(avgEyeLeadSec) : 0;
      const mouthDelaySec = avgEyeLeadSec > 0 ? avgEyeLeadSec : 0;

      for (const ch of BROW_CHANNELS) {
        const val = this.stepZone(
          this.browState.get(ch)!,
          browGoal[ch],
          0,
          avgOnsetSec,
          avgDecaySec,
          safeDt,
        );
        applyBindings(this.capability.brow[ch], val);
        browEnergy = Math.max(browEnergy, val);
      }

      for (const ch of EYE_CHANNELS) {
        const val = this.stepZone(
          this.eyeState.get(ch)!,
          eyeGoal[ch],
          eyeDelaySec,
          avgOnsetSec,
          avgDecaySec,
          safeDt,
        );
        if (ch === "joy" && this.capability.eyeLeft.joy && this.capability.eyeRight.joy) {
          applyBindings(this.capability.eye[ch], 0);
          applyBindings(this.capability.eyeLeft.joy, val * (1 + this.asymmetryBias));
          applyBindings(this.capability.eyeRight.joy, val * (1 - this.asymmetryBias));
        } else if (
          ch === "close" &&
          this.capability.eyeLeft.close &&
          this.capability.eyeRight.close
        ) {
          applyBindings(this.capability.eye[ch], 0);
          applyBindings(this.capability.eyeLeft.close, val * (1 + this.asymmetryBias * 0.5));
          applyBindings(this.capability.eyeRight.close, val * (1 - this.asymmetryBias * 0.5));
        } else {
          applyBindings(this.capability.eye[ch], val);
        }
        eyeEnergy = Math.max(eyeEnergy, val);
      }

      for (const ch of MOUTH_CHANNELS) {
        const val = this.stepZone(
          this.mouthState.get(ch)!,
          mouthGoal[ch],
          mouthDelaySec,
          avgOnsetSec,
          avgDecaySec,
          safeDt,
        );
        applyBindings(this.capability.mouth[ch], val);
        mouthEnergy = Math.max(mouthEnergy, val);
      }
    } else {
      // L0 标准 VRM preset 降级模式
      const em = this.vrm.expressionManager;
      for (const [preset, rawGoal] of Object.entries(l0Goal)) {
        // 说话时对会剧烈拉扯嘴型的全脸 preset 限幅防穿模
        let goal = rawGoal;
        if (
          mouthOpen > 0.15 &&
          (preset === "happy" || preset === "surprised" || preset === "angry")
        ) {
          goal = Math.min(goal, 0.35);
        }
        const prev = this.l0Weights.get(preset) ?? 0;
        const tau = goal >= prev ? avgOnsetSec : avgDecaySec;
        const next = prev + (goal - prev) * (1 - Math.exp(-safeDt / Math.max(0.03, tau)));
        this.l0Weights.set(preset, next);
        if (em && this.capability.availablePresets.has(preset)) {
          em.setValue(preset, THREE.MathUtils.clamp(next, 0, 1));
        }
        browEnergy = Math.max(browEnergy, next);
        eyeEnergy = Math.max(eyeEnergy, next);
        mouthEnergy = Math.max(mouthEnergy, speaking ? Math.min(next, 0.3) : next);
      }
    }

    // 5. 平滑脸颊 blush 与姿态微倾提示
    const blushRate = targetBlush >= this.currentBlush ? 4.5 : 1.8;
    this.currentBlush += (targetBlush - this.currentBlush) * (1 - Math.exp(-safeDt * blushRate));
    const hintRate = 1 - Math.exp(-safeDt * 6);
    this.currentHintPitch += (hintPitch - this.currentHintPitch) * hintRate;
    this.currentHintRoll += (hintRoll - this.currentHintRoll) * hintRate;

    return {
      tier: this.capability.tier,
      blush: THREE.MathUtils.clamp(this.currentBlush, 0, 1),
      symbol: activeSymbol,
      postureHintDeg: [this.currentHintPitch, this.currentHintRoll],
      metrics: {
        browEnergy,
        eyeEnergy,
        mouthEnergy,
        asymmetryBias: this.asymmetryBias,
      },
    };
  }

  private stepZone(
    st: DelayedZoneChannel,
    goal: number,
    onsetDelaySec: number,
    onsetSec: number,
    decaySec: number,
    dt: number,
  ): number {
    // 显著上升沿时插入眼/口先后延迟（40–80 ms），回落直接衰减不延迟
    if (goal > st.lastGoal + 0.12 && onsetDelaySec > 0 && st.delayRemainingSec <= 0) {
      st.pendingTarget = st.current;
      st.delayRemainingSec = onsetDelaySec;
    }
    st.lastGoal = goal;

    let effectiveGoal = goal;
    if (st.delayRemainingSec > 0) {
      st.delayRemainingSec = Math.max(0, st.delayRemainingSec - dt);
      effectiveGoal = st.pendingTarget;
    }

    const tau = effectiveGoal >= st.current ? onsetSec * 0.45 : decaySec * 0.5;
    st.current += (effectiveGoal - st.current) * (1 - Math.exp(-dt / Math.max(0.025, tau)));
    return THREE.MathUtils.clamp(st.current, 0, 1);
  }
}
