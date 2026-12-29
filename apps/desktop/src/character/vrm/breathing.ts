/**
 * breathing —— 生理呼吸与离散事件（叹气/哈欠/吸气预备）控制器（S1-3，设计 §4.8）。
 *
 * 特点：
 * - 静息 12–20 次/分（0.20–0.33 Hz），受精力、唤醒度与说话状态调制，不由 TTS 音量直接驱动；
 * - 吸气略快于呼气（非对称波形，比纯 sin 更自然）；
 * - 支持离散叹气（肩部下沉 + 深呼气）、打哈欠与预备短吸气。
 */

export interface BreathingModulation {
  /** 精力 [0, 1]，低精力时呼吸变慢变深 */
  energy?: number;
  /** 唤醒度 [-1, 1]，高唤醒或紧张时变快变浅 */
  arousal?: number;
  /** 是否正在说话 */
  speaking?: boolean;
}

export interface BreathingSample {
  /** 胸腔起伏量 [-1, 1.5]（正为吸气抬胸，负为呼气） */
  chest: number;
  /** 伴随叹气的肩部微下沉 [0, 1] */
  shoulderDrop: number;
  /** 伴随哈欠的嘴部辅助张开提示 [0, 1] */
  yawnOpen: number;
}

interface DiscreteBreath {
  kind: "sigh" | "yawn" | "inhale";
  elapsed: number;
  duration: number;
  strength: number;
}

const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v));

export class BreathingController {
  // 0.19 对应非对称波形零点上升沿（从静息平缓吸气开始）
  private phase = 0.19;
  private mod: Required<BreathingModulation> = { energy: 0.75, arousal: 0, speaking: false };
  private discrete: DiscreteBreath | null = null;
  private cycleBpmOffset = 0;
  private cycleDepthScale = 1.0;
  /** 呼气末生理微停顿剩余时长（秒） */
  private pauseRemaining = 0;

  setModulation(next: BreathingModulation): void {
    if (next.energy != null) this.mod.energy = clamp(next.energy, 0, 1);
    if (next.arousal != null) this.mod.arousal = clamp(next.arousal, -1, 1);
    if (next.speaking != null) this.mod.speaking = next.speaking;
  }

  triggerSigh(strength = 1): void {
    this.discrete = {
      kind: "sigh",
      elapsed: 0,
      duration: 2.4,
      strength: clamp(strength, 0.3, 1.2),
    };
  }

  triggerYawn(strength = 1): void {
    this.discrete = {
      kind: "yawn",
      elapsed: 0,
      duration: 3.1,
      strength: clamp(strength, 0.3, 1.2),
    };
  }

  triggerInhaleBoost(strength = 0.5): void {
    if (this.discrete && this.discrete.kind !== "inhale") return;
    this.discrete = {
      kind: "inhale",
      elapsed: 0,
      duration: 0.45,
      strength: clamp(strength, 0.1, 1),
    };
  }

  /** 当前瞬时呼吸频率（次/分），静息默认落在 12–20 次/分并逐次呼吸自然起伏。 */
  currentBpm(): number {
    const baseBpm =
      15.5 + this.mod.arousal * 3.5 - (1 - this.mod.energy) * 2.5 + this.cycleBpmOffset;
    return clamp(baseBpm, 11.5, 22);
  }

  step(dt: number, random = Math.random): BreathingSample {
    const safeDt = Math.min(Math.max(dt, 0), 0.1);
    const hz = this.currentBpm() / 60;
    const prevPhase = this.phase;
    if (this.pauseRemaining > 0) {
      this.pauseRemaining = Math.max(0, this.pauseRemaining - safeDt);
    } else {
      this.phase += safeDt * hz;
      if (this.phase >= 1) {
        this.phase %= 1;
        // 每次呼吸周期重新采样下一口呼吸的节律、深度与呼气末自然微停顿（0.15–0.65s）
        this.cycleBpmOffset = (random() - 0.5) * 7.5;
        this.cycleDepthScale = 0.85 + random() * 0.3;
        this.pauseRemaining = 0.15 + random() * 0.5;
      } else if (prevPhase === 0.19 && safeDt > 0) {
        this.cycleBpmOffset = (random() - 0.5) * 3.0;
      }
    }

    // 非对称波形：前 38% 吸气，后 62% 缓呼气
    const inhaleRatio = 0.38;
    let baseWave: number;
    if (this.phase < inhaleRatio) {
      const u = this.phase / inhaleRatio;
      baseWave = Math.sin((u - 0.5) * Math.PI); // -1 → +1
    } else {
      const u = (this.phase - inhaleRatio) / (1 - inhaleRatio);
      baseWave = Math.cos(u * Math.PI); // +1 → -1
    }

    // 疲惫时深呼吸，紧张高唤醒时略浅
    const depth =
      (0.92 + (1 - this.mod.energy) * 0.32 - Math.max(0, this.mod.arousal) * 0.2) *
      this.cycleDepthScale *
      (this.mod.speaking ? 0.65 : 1);
    let chest = baseWave * depth;
    let shoulderDrop = 0;
    let yawnOpen = 0;

    if (this.discrete) {
      this.discrete.elapsed += safeDt;
      const u = this.discrete.elapsed / this.discrete.duration;
      if (u >= 1) {
        this.discrete = null;
      } else if (this.discrete.kind === "sigh") {
        // 前 28% 短吸气，后 72% 长呼气伴随塌肩
        if (u < 0.28) {
          chest += Math.sin((u / 0.28) * Math.PI * 0.5) * 0.65 * this.discrete.strength;
        } else {
          const ex = (u - 0.28) / 0.72;
          chest += (0.65 * (1 - ex) - Math.sin(ex * Math.PI) * 0.85) * this.discrete.strength;
          shoulderDrop = Math.sin(ex * Math.PI) * 0.9 * this.discrete.strength;
        }
      } else if (this.discrete.kind === "yawn") {
        const env = Math.sin(u * Math.PI);
        chest += env * 0.95 * this.discrete.strength;
        yawnOpen = Math.pow(env, 1.3) * 0.85 * this.discrete.strength;
        if (u > 0.65) shoulderDrop = ((u - 0.65) / 0.35) * 0.4 * this.discrete.strength;
      } else {
        chest += Math.sin(u * Math.PI) * 0.55 * this.discrete.strength;
      }
    }

    return {
      chest: clamp(chest, -1.5, 1.6),
      shoulderDrop: clamp(shoulderDrop, 0, 1),
      yawnOpen: clamp(yawnOpen, 0, 1),
    };
  }
}
