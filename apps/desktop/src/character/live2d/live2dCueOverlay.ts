/**
 * live2dCueOverlay —— 服务端内联 `[[cue:...]]` 语义动作 → Live2D 参数包络叠加层（L3 双脑合一）。
 *
 * 当 LLM 在流式回复中输出 `[[cue:wink]]`、`[[cue:nod]]`、`[[cue:pout]]`、`[[cue:shy_shake]]` 等
 * 语义动作时，将其渲染为平滑的钟形/阻尼振荡参数叠加包络，与基础 S1/S2/S3 生命引擎自然融合、
 * 与语音口型并行不冲突，消除“嘴上说一套、脸上没反应”的割裂感。
 */
import type { Live2DParamValues } from "./live2dParamMapper";

export interface Live2DCueDelta {
  angleX?: number;
  angleY?: number;
  angleZ?: number;
  bodyX?: number;
  bodyY?: number;
  bodyZ?: number;
  eyeLOpenMul?: number;
  eyeROpenMul?: number;
  eyeLSmileAdd?: number;
  eyeRSmileAdd?: number;
  browLYAdd?: number;
  browRYAdd?: number;
  browAngleAdd?: number;
  mouthFormAdd?: number;
  mouthAngryAdd?: number;
  cheekAdd?: number;
  eyeEffectAdd?: number;
}

interface ActiveCue {
  actionId: string;
  elapsedSec: number;
  durationSec: number;
}

const CUE_DURATIONS_SEC: Record<string, number> = {
  wink: 0.95,
  nod: 1.0,
  shake_head: 1.05,
  pout: 1.8,
  laugh: 1.6,
  celebrate: 1.8,
  wave: 1.5,
  shy_shake: 1.7,
  surprised: 1.1,
  alert: 1.0,
  question: 1.5,
  think: 1.8,
  comfort: 1.4,
  finger_heart: 1.5,
  blow_kiss: 1.5,
  stretch: 1.8,
  doze: 1.8,
  bow: 1.4,
  jump: 1.1,
  spin: 1.4,
  dance: 2.0,
};

/** 哪些大幅语义动作适合同时触发模型内置 `TapBody` 肢体动作组 */
export const MOTION_GROUP_CUES = new Set(["wave", "celebrate", "laugh", "jump", "dance", "bow"]);

const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v));

/** 平滑起落窗函数：t ∈ [0, 1] → 起势快、保持稳、回落柔和。 */
function smoothWindow(u: number): number {
  const x = clamp(u, 0, 1);
  if (x < 0.2) {
    const k = x / 0.2;
    return k * k * (3 - 2 * k);
  }
  if (x > 0.72) {
    const k = (1 - x) / 0.28;
    return k * k * (3 - 2 * k);
  }
  return 1;
}

export function evaluateCueDelta(actionId: string, u: number): Live2DCueDelta {
  const env = smoothWindow(u);
  switch (actionId) {
    case "wink":
      return {
        angleZ: 9 * env,
        angleX: 5 * env,
        eyeLOpenMul: 1 - 0.94 * env,
        eyeLSmileAdd: 0.95 * env,
        mouthFormAdd: 0.55 * env,
        cheekAdd: 0.28 * env,
        eyeEffectAdd: 0.6 * env,
      };
    case "nod":
    case "comfort": {
      const beat = Math.sin(u * Math.PI * 3.2) * env;
      return {
        angleY: -13 * Math.max(0, beat) + 3 * env,
        bodyY: -2.2 * Math.max(0, beat),
        mouthFormAdd: 0.35 * env,
        eyeLSmileAdd: 0.35 * env,
        eyeRSmileAdd: 0.35 * env,
      };
    }
    case "shake_head": {
      const osc = Math.sin(u * Math.PI * 3.5) * env;
      return {
        angleX: 16 * osc,
        angleZ: -4 * osc,
        bodyX: 3 * osc,
      };
    }
    case "pout":
      return {
        angleX: -12 * env,
        angleZ: 6 * env,
        browLYAdd: -0.45 * env,
        browRYAdd: -0.45 * env,
        browAngleAdd: -0.65 * env,
        mouthFormAdd: -0.7 * env,
        mouthAngryAdd: 0.9 * env,
        cheekAdd: 0.42 * env,
      };
    case "laugh":
    case "celebrate":
    case "jump":
    case "dance": {
      const bounce = Math.abs(Math.sin(u * Math.PI * 3)) * env;
      return {
        angleY: 7 * bounce,
        angleZ: Math.sin(u * Math.PI * 4) * 8 * env,
        bodyY: 4.5 * bounce,
        eyeLOpenMul: 1 - 0.72 * env,
        eyeROpenMul: 1 - 0.72 * env,
        eyeLSmileAdd: 0.95 * env,
        eyeRSmileAdd: 0.95 * env,
        mouthFormAdd: 0.8 * env,
        cheekAdd: 0.55 * env,
        eyeEffectAdd: 0.95 * env,
      };
    }
    case "wave":
    case "finger_heart":
    case "blow_kiss": {
      const sway = Math.sin(u * Math.PI * 2.5) * env;
      return {
        angleZ: 10 * sway,
        bodyZ: 4 * sway,
        eyeLSmileAdd: 0.65 * env,
        eyeRSmileAdd: 0.65 * env,
        mouthFormAdd: 0.65 * env,
        cheekAdd: (actionId === "wave" ? 0.3 : 0.65) * env,
        eyeEffectAdd: 0.7 * env,
      };
    }
    case "shy_shake": {
      const sway = Math.sin(u * Math.PI * 3.5) * env;
      return {
        angleX: 9 * sway,
        angleY: -6 * env,
        angleZ: 8 * sway,
        bodyZ: 4.5 * sway,
        eyeLSmileAdd: 0.55 * env,
        eyeRSmileAdd: 0.55 * env,
        cheekAdd: 0.85 * env,
        mouthFormAdd: 0.25 * env,
      };
    }
    case "surprised":
    case "alert":
      return {
        angleY: 8 * env,
        bodyY: 3.5 * env,
        browLYAdd: 0.7 * env,
        browRYAdd: 0.7 * env,
        eyeLOpenMul: 1 + 0.14 * env,
        eyeROpenMul: 1 + 0.14 * env,
      };
    case "question":
    case "think":
      return {
        angleZ: 16 * env,
        angleY: 4 * env,
        browLYAdd: 0.45 * env,
        browRYAdd: -0.1 * env,
      };
    case "bow":
      return {
        angleY: -18 * env,
        bodyY: -6 * env,
        eyeLOpenMul: 1 - 0.6 * env,
        eyeROpenMul: 1 - 0.6 * env,
      };
    case "stretch":
      return {
        angleY: 11 * env,
        bodyY: 5 * env,
        eyeLOpenMul: 1 - 0.5 * env,
        eyeROpenMul: 1 - 0.5 * env,
        mouthFormAdd: 0.3 * env,
      };
    case "doze":
      return {
        angleY: -10 * env,
        angleZ: 6 * Math.sin(u * Math.PI) * env,
        bodyY: -3 * env,
        eyeLOpenMul: 1 - 0.78 * env,
        eyeROpenMul: 1 - 0.78 * env,
      };
    case "spin": {
      const twirl = Math.sin(u * Math.PI * 2) * env;
      return {
        angleX: 18 * twirl,
        angleZ: 10 * twirl,
        bodyX: 7 * twirl,
        bodyZ: 6 * twirl,
        eyeLSmileAdd: 0.6 * env,
        eyeRSmileAdd: 0.6 * env,
        mouthFormAdd: 0.45 * env,
      };
    }
    case "look_around": {
      const sweep = Math.sin(u * Math.PI * 2) * env;
      return {
        angleX: 11 * sweep,
        angleY: 3 * env,
        bodyX: 3 * sweep,
      };
    }
    case "listen":
      return {
        angleZ: 5 * env,
        angleY: 3 * env,
        browLYAdd: 0.25 * env,
        browRYAdd: 0.25 * env,
      };
    case "type": {
      const tap = Math.sin(u * Math.PI * 6) * env;
      return {
        angleY: -6 * env,
        bodyY: -2 * env + 0.8 * tap,
      };
    }
    default:
      return {};
  }
}

const CUE_CROSSFADE_SEC = 0.18;

function scaleCueDelta(d: Live2DCueDelta, w: number): Live2DCueDelta {
  return {
    angleX: (d.angleX ?? 0) * w,
    angleY: (d.angleY ?? 0) * w,
    angleZ: (d.angleZ ?? 0) * w,
    bodyX: (d.bodyX ?? 0) * w,
    bodyY: (d.bodyY ?? 0) * w,
    bodyZ: (d.bodyZ ?? 0) * w,
    eyeLOpenMul: 1 - (1 - (d.eyeLOpenMul ?? 1)) * w,
    eyeROpenMul: 1 - (1 - (d.eyeROpenMul ?? 1)) * w,
    eyeLSmileAdd: (d.eyeLSmileAdd ?? 0) * w,
    eyeRSmileAdd: (d.eyeRSmileAdd ?? 0) * w,
    browLYAdd: (d.browLYAdd ?? 0) * w,
    browRYAdd: (d.browRYAdd ?? 0) * w,
    browAngleAdd: (d.browAngleAdd ?? 0) * w,
    mouthFormAdd: (d.mouthFormAdd ?? 0) * w,
    mouthAngryAdd: (d.mouthAngryAdd ?? 0) * w,
    cheekAdd: (d.cheekAdd ?? 0) * w,
    eyeEffectAdd: (d.eyeEffectAdd ?? 0) * w,
  };
}

function blendCueDeltas(a: Live2DCueDelta, b: Live2DCueDelta): Live2DCueDelta {
  return {
    angleX: (a.angleX ?? 0) + (b.angleX ?? 0),
    angleY: (a.angleY ?? 0) + (b.angleY ?? 0),
    angleZ: (a.angleZ ?? 0) + (b.angleZ ?? 0),
    bodyX: (a.bodyX ?? 0) + (b.bodyX ?? 0),
    bodyY: (a.bodyY ?? 0) + (b.bodyY ?? 0),
    bodyZ: (a.bodyZ ?? 0) + (b.bodyZ ?? 0),
    eyeLOpenMul: (a.eyeLOpenMul ?? 1) * (b.eyeLOpenMul ?? 1),
    eyeROpenMul: (a.eyeROpenMul ?? 1) * (b.eyeROpenMul ?? 1),
    eyeLSmileAdd: (a.eyeLSmileAdd ?? 0) + (b.eyeLSmileAdd ?? 0),
    eyeRSmileAdd: (a.eyeRSmileAdd ?? 0) + (b.eyeRSmileAdd ?? 0),
    browLYAdd: (a.browLYAdd ?? 0) + (b.browLYAdd ?? 0),
    browRYAdd: (a.browRYAdd ?? 0) + (b.browRYAdd ?? 0),
    browAngleAdd: (a.browAngleAdd ?? 0) + (b.browAngleAdd ?? 0),
    mouthFormAdd: (a.mouthFormAdd ?? 0) + (b.mouthFormAdd ?? 0),
    mouthAngryAdd: (a.mouthAngryAdd ?? 0) + (b.mouthAngryAdd ?? 0),
    cheekAdd: (a.cheekAdd ?? 0) + (b.cheekAdd ?? 0),
    eyeEffectAdd: (a.eyeEffectAdd ?? 0) + (b.eyeEffectAdd ?? 0),
  };
}

export class Live2DCuePlayer {
  private active: ActiveCue | null = null;
  private fading: { snapshot: Live2DCueDelta; elapsedSec: number } | null = null;

  get currentActionId(): string | null {
    return this.active?.actionId ?? null;
  }

  trigger(actionId: string): boolean {
    if (!actionId || actionId === "idle_neutral") return false;
    // 同一动作在播时忽略重复触发，避免包络归零导致姿态抽搐
    if (this.active?.actionId === actionId) return false;
    if (this.active) {
      const prevU = clamp(this.active.elapsedSec / this.active.durationSec, 0, 1);
      this.fading = {
        snapshot: evaluateCueDelta(this.active.actionId, prevU),
        elapsedSec: 0,
      };
    }
    this.active = {
      actionId,
      elapsedSec: 0,
      durationSec: CUE_DURATIONS_SEC[actionId] ?? 1.2,
    };
    return true;
  }

  step(dtSec: number): Live2DCueDelta | null {
    const dt = Number.isFinite(dtSec) ? Math.max(0, dtSec) : 0;
    let fadeDelta: Live2DCueDelta | null = null;
    if (this.fading) {
      this.fading.elapsedSec += dt;
      if (this.fading.elapsedSec >= CUE_CROSSFADE_SEC) {
        this.fading = null;
      } else {
        const w = 1 - this.fading.elapsedSec / CUE_CROSSFADE_SEC;
        fadeDelta = scaleCueDelta(this.fading.snapshot, w);
      }
    }
    if (!this.active) return fadeDelta;
    this.active.elapsedSec += dt;
    if (this.active.elapsedSec >= this.active.durationSec) {
      this.active = null;
      return fadeDelta;
    }
    const u = this.active.elapsedSec / this.active.durationSec;
    const curDelta = evaluateCueDelta(this.active.actionId, u);
    return fadeDelta ? blendCueDeltas(curDelta, fadeDelta) : curDelta;
  }
}

export interface CueOverlayOptions {
  /** 是否允许叠加腮红与眼部微符号（遵循用户“轻量神态视觉补偿”开关） */
  visualEmotesEnabled?: boolean;
}

/** 将 cue 叠加包络安全融合到目标 Live2D 参数中（说话期仲裁嘴角幅度、不覆盖口型开合）。 */
export function applyCueOverlayToParams(
  base: Live2DParamValues,
  delta: Live2DCueDelta | null,
  options: CueOverlayOptions = {},
): Live2DParamValues {
  if (!delta) return base;
  const visualEmotesEnabled = options.visualEmotesEnabled ?? true;
  const speaking = base.ParamMouthOpenY > 0.06;
  const mouthFormAdd = delta.mouthFormAdd ?? 0;
  // 与 live2dParamMapper 说话期口型仲裁一致：发声时衰减并限制嘴角幅度，防止嘴型穿帮
  const mouthForm = speaking
    ? clamp(base.ParamMouthForm + mouthFormAdd * 0.55, -0.55, 0.65)
    : clamp(base.ParamMouthForm + mouthFormAdd, -1, 1);
  return {
    ...base,
    ParamAngleX: clamp(base.ParamAngleX + (delta.angleX ?? 0), -30, 30),
    ParamAngleY: clamp(base.ParamAngleY + (delta.angleY ?? 0), -30, 30),
    ParamAngleZ: clamp(base.ParamAngleZ + (delta.angleZ ?? 0), -30, 30),
    ParamBodyAngleX: clamp(base.ParamBodyAngleX + (delta.bodyX ?? 0), -10, 10),
    ParamBodyAngleY: clamp(base.ParamBodyAngleY + (delta.bodyY ?? 0), -10, 10),
    ParamBodyAngleZ: clamp(base.ParamBodyAngleZ + (delta.bodyZ ?? 0), -10, 10),
    ParamEyeLOpen: clamp(base.ParamEyeLOpen * (delta.eyeLOpenMul ?? 1), 0, 1.15),
    ParamEyeROpen: clamp(base.ParamEyeROpen * (delta.eyeROpenMul ?? 1), 0, 1.15),
    ParamEyeLSmile: clamp(base.ParamEyeLSmile + (delta.eyeLSmileAdd ?? 0), 0, 1),
    ParamEyeRSmile: clamp(base.ParamEyeRSmile + (delta.eyeRSmileAdd ?? 0), 0, 1),
    ParamBrowLY: clamp(base.ParamBrowLY + (delta.browLYAdd ?? 0), -1, 1),
    ParamBrowRY: clamp(base.ParamBrowRY + (delta.browRYAdd ?? 0), -1, 1),
    ParamBrowLAngle: clamp(base.ParamBrowLAngle + (delta.browAngleAdd ?? 0), -1, 1),
    ParamBrowRAngle: clamp(base.ParamBrowRAngle + (delta.browAngleAdd ?? 0), -1, 1),
    ParamMouthForm: mouthForm,
    ParamMouthUp: clamp(Math.max(0, mouthForm), 0, 1),
    ParamMouthDown: clamp(Math.max(0, -mouthForm), 0, 1),
    ParamMouthAngry: clamp(base.ParamMouthAngry + (delta.mouthAngryAdd ?? 0), 0, 1),
    ParamCheek: visualEmotesEnabled
      ? clamp(base.ParamCheek + (delta.cheekAdd ?? 0), 0, 1)
      : base.ParamCheek,
    ParamEyeEffect: visualEmotesEnabled
      ? clamp(base.ParamEyeEffect + (delta.eyeEffectAdd ?? 0), 0, 1)
      : base.ParamEyeEffect,
  };
}
