/**
 * emotionField —— 快慢两层 PAD 情绪场、离散脉冲与非线性原型映射（S2-3，设计 §4.7、§5.3）。
 *
 * - 快层（20–30 Hz 积分）：秒级瞬时情绪，受阻尼与人格反应强度调制，驱动当下表情与姿态；
 * - 慢层（分钟~小时级心情）：高显著事件按权重沉淀，带余韵、不机械回零；
 * - 非线性原型混合：按合成 PAD 与 15 个原型锚点的欧氏距离经高斯核加权，强度由偏离基线幅度决定；
 * - 支配度 D 主要输出为姿态抬头高度与注视直接度（不直接拉扯五官）；
 * - 离散事件脉冲（惊吓、害羞、被戳）直接作用于原型权重并独立衰减，不绕慢路径。
 */
import type { PadVector, PersonalityParams } from "../api/selfStateClient";
import {
  EMOTION_PROTOTYPES,
  PROTOTYPE_LIBRARY,
  type EmotionPrototype,
} from "../character/vrm/expressionPrototypes";
import {
  baselinePadFromParams,
  slidersToBaseParams,
  DEFAULT_PERSONALITY_SLIDERS,
} from "./personality";

export interface EmotionTrace {
  tsMs: number;
  source: string;
  rule: string;
  summary: string;
  deltaFast: PadVector;
  deltaSlow: PadVector;
  pulse?: { prototype: EmotionPrototype; intensity: number };
}

export interface EmotionSample {
  /** 合成后当前有效 PAD（快层 + 慢层余韵） */
  pad: PadVector;
  fast: PadVector;
  slow: PadVector;
  /** 非线性映射 + 离散脉冲叠加后的 15 原型权重 */
  prototypeWeights: Partial<Record<EmotionPrototype, number>>;
  dominant: EmotionPrototype;
  moodWord: string;
  /** 支配度 D 驱动的姿态/视线调制量 */
  dominance: {
    /** 抬头/低头偏置（度），正=微抬头，负=微低头 */
    headPitchBiasDeg: number;
    /** 注视直接程度 [0.3, 1.0]，低支配度时更易回避目光 */
    gazeDirectness: number;
  };
}

interface DiscretePulse {
  prototype: EmotionPrototype;
  intensity: number;
  decayRate: number;
}

const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v));

export class EmotionField {
  private fast: PadVector;
  private slow: PadVector;
  private params: PersonalityParams;
  private baseline: PadVector;
  private readonly pulses: DiscretePulse[] = [];
  private readonly traces: EmotionTrace[] = [];

  constructor(
    params: PersonalityParams = slidersToBaseParams(DEFAULT_PERSONALITY_SLIDERS),
    initialSlow?: PadVector,
  ) {
    this.params = { ...params };
    this.baseline = baselinePadFromParams(this.params);
    this.slow = initialSlow ? { ...initialSlow } : { ...this.baseline };
    this.fast = { p: 0, a: 0, d: 0 };
  }

  setPersonality(params: PersonalityParams): void {
    this.params = { ...params };
    this.baseline = baselinePadFromParams(this.params);
  }

  getRecentTraces(limit = 10): EmotionTrace[] {
    return this.traces.slice(-limit).reverse();
  }

  /**
   * 施加一次有界 PAD 扰动（快层即时叠加，高显著事件按 salience 沉淀到慢层心情），并写入溯源。
   */
  applyPerturbation(opts: {
    delta: PadVector;
    salience: number;
    source: string;
    rule: string;
    summary: string;
    tsMs?: number;
    pulse?: { prototype: EmotionPrototype; intensity: number; halfLifeSec?: number };
  }): EmotionTrace {
    const react = 0.65 + this.params.reactivity * 0.7; // [0.75, 1.32]
    const salience = clamp(opts.salience, 0, 1);

    // 单次变化率保护：单次扰动有严格上下界
    const df: PadVector = {
      p: clamp(opts.delta.p * react, -0.7, 0.7),
      a: clamp(opts.delta.a * react, -0.7, 0.7),
      d: clamp(opts.delta.d * react, -0.6, 0.6),
    };
    const slowScale = salience * 0.35;
    const ds: PadVector = {
      p: clamp(df.p * slowScale, -0.25, 0.25),
      a: clamp(df.a * slowScale, -0.25, 0.25),
      d: clamp(df.d * slowScale, -0.2, 0.2),
    };

    this.fast = {
      p: clamp(this.fast.p + df.p, -0.95, 0.95),
      a: clamp(this.fast.a + df.a, -0.95, 0.95),
      d: clamp(this.fast.d + df.d, -0.95, 0.95),
    };
    this.slow = {
      p: clamp(this.slow.p + ds.p, -0.85, 0.85),
      a: clamp(this.slow.a + ds.a, -0.85, 0.85),
      d: clamp(this.slow.d + ds.d, -0.85, 0.85),
    };

    if (opts.pulse) {
      this.triggerPulse(opts.pulse.prototype, opts.pulse.intensity * react, opts.pulse.halfLifeSec);
    }

    const trace: EmotionTrace = {
      tsMs: opts.tsMs ?? Date.now(),
      source: opts.source,
      rule: opts.rule,
      summary: opts.summary,
      deltaFast: df,
      deltaSlow: ds,
      pulse: opts.pulse
        ? { prototype: opts.pulse.prototype, intensity: clamp(opts.pulse.intensity * react, 0, 1) }
        : undefined,
    };
    this.traces.push(trace);
    if (this.traces.length > 64) this.traces.shift();
    return trace;
  }

  /** 离散快事件脉冲（惊吓、害羞、被戳），不绕 PAD 慢路径。 */
  triggerPulse(prototype: EmotionPrototype, intensity: number, halfLifeSec = 1.6): void {
    const val = clamp(intensity, 0.05, 1);
    const decayRate = Math.LN2 / Math.max(0.25, halfLifeSec);
    const existing = this.pulses.find((p) => p.prototype === prototype);
    if (existing) {
      existing.intensity = Math.max(existing.intensity, val);
      existing.decayRate = decayRate;
    } else {
      this.pulses.push({ prototype, intensity: val, decayRate });
    }
  }

  /** 推进快慢两层衰减与离散脉冲，返回当前时刻完整情绪样本。 */
  step(dt: number): EmotionSample {
    const safeDt = Math.min(Math.max(dt, 0), 3600);

    // 快层衰减：阻尼越高回落越快（约 8–22 秒半衰期）
    const fastRate = 0.04 + this.params.damping * 0.08;
    const fastDecay = Math.exp(-fastRate * safeDt);
    this.fast.p *= fastDecay;
    this.fast.a *= fastDecay;
    this.fast.d *= fastDecay;

    // 慢层心情余韵：分钟到小时级缓慢向人格基线回归（不机械回零）
    const slowRate = 1 / 1800; // ~30 分钟时间常数
    const slowAlpha = 1 - Math.exp(-slowRate * safeDt);
    this.slow.p += (this.baseline.p - this.slow.p) * slowAlpha;
    this.slow.a += (this.baseline.a - this.slow.a) * slowAlpha;
    this.slow.d += (this.baseline.d - this.slow.d) * slowAlpha;

    // 离散脉冲指数衰减
    for (let i = this.pulses.length - 1; i >= 0; i -= 1) {
      this.pulses[i].intensity *= Math.exp(-this.pulses[i].decayRate * safeDt);
      if (this.pulses[i].intensity < 0.02) this.pulses.splice(i, 1);
    }

    return this.sample();
  }

  sample(): EmotionSample {
    const pad: PadVector = {
      p: clamp(this.slow.p + this.fast.p, -1, 1),
      a: clamp(this.slow.a + this.fast.a, -1, 1),
      d: clamp(this.slow.d + this.fast.d, -1, 1),
    };

    // 偏离基线幅度决定非线性混合总强度（近基线保持轻度惬意余韵）
    const dev = Math.hypot(
      pad.p - this.baseline.p,
      pad.a - this.baseline.a,
      (pad.d - this.baseline.d) * 0.7,
    );
    const expressScale = 0.7 + this.params.expressiveness * 0.55;
    const intensity = clamp(Math.pow(Math.min(1, dev / 0.85), 0.82) * expressScale, 0.08, 1);

    // 高斯核计算 PAD 空间与 15 原型锚点的非线性接近度（取前 3 主导原型避免脏混合）
    const sigmaSq = 0.42 * 0.42;
    const scored = EMOTION_PROTOTYPES.map((id) => {
      const [ap, aa, ad] = PROTOTYPE_LIBRARY[id].pad;
      const distSq = (pad.p - ap) ** 2 + (pad.a - aa) ** 2 + 0.65 * (pad.d - ad) ** 2;
      return { id, score: Math.exp(-distSq / (2 * sigmaSq)) };
    }).sort((a, b) => b.score - a.score);

    const top = scored.slice(0, 3);
    const sum = top.reduce((acc, item) => acc + item.score, 0) || 1;
    const prototypeWeights: Partial<Record<EmotionPrototype, number>> = {};
    for (const item of top) {
      const w = (item.score / sum) * intensity;
      if (w >= 0.03) prototypeWeights[item.id] = Number(w.toFixed(4));
    }

    // 叠加离散事件脉冲（直接生效，优先生效于面部原型）
    for (const pulse of this.pulses) {
      prototypeWeights[pulse.prototype] = Math.min(
        1,
        Math.max(prototypeWeights[pulse.prototype] ?? 0, pulse.intensity),
      );
    }

    let dominant: EmotionPrototype = top[0].id;
    let maxW = 0;
    for (const [id, w] of Object.entries(prototypeWeights) as Array<[EmotionPrototype, number]>) {
      if (w > maxW) {
        maxW = w;
        dominant = id;
      }
    }

    return {
      pad,
      fast: { ...this.fast },
      slow: { ...this.slow },
      prototypeWeights,
      dominant,
      moodWord: PROTOTYPE_LIBRARY[dominant].moodWord,
      dominance: {
        headPitchBiasDeg: clamp(-pad.d * 7, -8, 8),
        gazeDirectness: clamp(0.65 + pad.d * 0.35, 0.3, 1.0),
      },
    };
  }
}
