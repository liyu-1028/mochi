/**
 * personality —— 人格参数默认值、4 用户滑块映射与有界慢漂移（S2-3，设计 §5.3、§14.4）。
 *
 * - 内部 8 参数（0..1）：基线愉悦、基线唤醒、反应强度、阻尼、表达度、节奏、社交倾向、好奇倾向；
 * - 用户可见 4 滑块（0..100）：活泼度 50、粘人度 50、好奇度 60、情绪强度 50；
 * - 漂移：随经历缓慢变化，30 天内偏离默认值不超过 ±20%（绝对值 ≤ 0.20）；
 * - 用户拖动滑块立即重置对应内部参数的漂移。
 */
import type {
  PadVector,
  PersonalityParams,
  PersonalitySliders,
  PersonalityState,
} from "../api/selfStateClient";

export const DEFAULT_PERSONALITY_SLIDERS: PersonalitySliders = {
  liveliness: 50,
  clinginess: 50,
  curiosity: 60,
  emotionality: 50,
};

export const MAX_PERSONALITY_DRIFT = 0.2;

const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v));

/** 4 个用户滑块（0..100）→ 8 个内部基线参数（0..1）。 */
export function slidersToBaseParams(sliders: PersonalitySliders): PersonalityParams {
  const live = clamp(sliders.liveliness, 0, 100) / 100;
  const cling = clamp(sliders.clinginess, 0, 100) / 100;
  const cur = clamp(sliders.curiosity, 0, 100) / 100;
  const emo = clamp(sliders.emotionality, 0, 100) / 100;

  return {
    baselinePleasure: clamp(0.35 + live * 0.25 + cling * 0.05, 0.15, 0.85),
    baselineArousal: clamp(0.2 + live * 0.6, 0.1, 0.9),
    reactivity: clamp(0.2 + emo * 0.6, 0.15, 0.95),
    damping: clamp(0.75 - emo * 0.45, 0.2, 0.85),
    expressiveness: clamp(0.25 + emo * 0.45 + live * 0.15, 0.2, 0.95),
    tempo: clamp(0.25 + live * 0.55, 0.2, 0.9),
    sociability: clamp(0.15 + cling * 0.7, 0.1, 0.95),
    curiosityTrait: clamp(0.15 + cur * 0.7, 0.1, 0.95),
  };
}

/** 计算叠加有界漂移后的生效内部参数（每项严格钳制在 [0.05, 0.95]）。 */
export function resolveEffectiveParams(state: PersonalityState): PersonalityParams {
  const base = slidersToBaseParams(state.sliders);
  const out: PersonalityParams = { ...base };
  for (const key of Object.keys(base) as Array<keyof PersonalityParams>) {
    const rawDrift = state.drift[key] ?? 0;
    const boundedDrift = clamp(rawDrift, -MAX_PERSONALITY_DRIFT, MAX_PERSONALITY_DRIFT);
    out[key] = clamp(base[key] + boundedDrift, 0.05, 0.95);
  }
  return out;
}

/** 生效人格参数 → 静息基线 PAD 向量（[-1, 1]）。 */
export function baselinePadFromParams(params: PersonalityParams): PadVector {
  return {
    p: clamp((params.baselinePleasure - 0.5) * 0.6 + 0.08, -0.4, 0.5),
    a: clamp((params.baselineArousal - 0.5) * 0.5, -0.4, 0.4),
    d: clamp((params.sociability - 0.5) * 0.25 + (params.curiosityTrait - 0.5) * 0.2, -0.3, 0.3),
  };
}

const SLIDER_TO_KEYS: Record<keyof PersonalitySliders, readonly (keyof PersonalityParams)[]> = {
  liveliness: ["baselinePleasure", "baselineArousal", "tempo"],
  clinginess: ["sociability"],
  curiosity: ["curiosityTrait"],
  emotionality: ["reactivity", "damping", "expressiveness"],
};

/** 用户拖动滑块后更新滑块并清除受影响内部参数的漂移。 */
export function applySliderChange(
  prev: PersonalityState,
  patch: Partial<PersonalitySliders>,
): PersonalityState {
  const sliders: PersonalitySliders = { ...prev.sliders };
  const drift: Record<string, number> = { ...prev.drift };

  for (const key of Object.keys(patch) as Array<keyof PersonalitySliders>) {
    const nextVal = patch[key];
    if (typeof nextVal !== "number" || !Number.isFinite(nextVal)) continue;
    sliders[key] = clamp(nextVal, 0, 100);
    for (const paramKey of SLIDER_TO_KEYS[key]) {
      delete drift[paramKey];
    }
  }

  return {
    sliders,
    params: slidersToBaseParams(sliders),
    drift,
  };
}

/** 缓慢漂移一步（严格封顶 ±20%）。 */
export function applyPersonalityDrift(
  prev: PersonalityState,
  key: keyof PersonalityParams,
  delta: number,
): PersonalityState {
  const current = prev.drift[key] ?? 0;
  const next = clamp(current + delta, -MAX_PERSONALITY_DRIFT, MAX_PERSONALITY_DRIFT);
  return {
    ...prev,
    drift: { ...prev.drift, [key]: next },
  };
}

/** 恢复全部人格滑块与漂移至默认值。 */
export function resetPersonalityState(): PersonalityState {
  const sliders = { ...DEFAULT_PERSONALITY_SLIDERS };
  return {
    sliders,
    params: slidersToBaseParams(sliders),
    drift: {},
  };
}
