/**
 * live2dCapabilities —— Live2D Cubism 3/4/5 模型参数、表情、动作组与命中区自动探测（L1）。
 *
 * 兼容不同画师/版本导出的命名习惯（Cubism 3/4 `Param*`、Cubism 5 元音/情绪扩展与旧版 `PARAM_*` 别名），
 * 让用户从 Booth / Nizima 导入的任意第三方 Live2D 模型都能无缝接入 S1–S3 生命内核。
 */
import type { TouchZone } from "../reflexRules";
import type { HybridViewMode, Live2DParamValues } from "./live2dParamMapper";

export interface Live2DModelCapabilities {
  /** 标准参数键 -> 当前模型实际存在的参数 ID */
  paramMap: Partial<Record<keyof Live2DParamValues, string>>;
  hasCheek: boolean;
  hasEyeSmile: boolean;
  hasVowelMouth: boolean;
  expressionNames: string[];
  motionGroups: string[];
  hitAreaNames: string[];
}

/** 每个标准参数及其兼容别名列表（优先匹配 Cubism 3/4/5 标准名，其次回退旧版大写下划线名）。 */
const PARAM_CANDIDATES: Record<keyof Live2DParamValues, readonly string[]> = {
  ParamAngleX: ["ParamAngleX", "PARAM_ANGLE_X"],
  ParamAngleY: ["ParamAngleY", "PARAM_ANGLE_Y"],
  ParamAngleZ: ["ParamAngleZ", "PARAM_ANGLE_Z"],
  ParamBodyAngleX: ["ParamBodyAngleX", "PARAM_BODY_ANGLE_X"],
  ParamBodyAngleY: ["ParamBodyAngleY", "PARAM_BODY_ANGLE_Y"],
  ParamBodyAngleZ: ["ParamBodyAngleZ", "PARAM_BODY_ANGLE_Z"],
  ParamEyeBallX: ["ParamEyeBallX", "PARAM_EYE_BALL_X"],
  ParamEyeBallY: ["ParamEyeBallY", "PARAM_EYE_BALL_Y"],
  ParamEyeLOpen: ["ParamEyeLOpen", "PARAM_EYE_L_OPEN"],
  ParamEyeROpen: ["ParamEyeROpen", "PARAM_EYE_R_OPEN"],
  ParamEyeLSmile: ["ParamEyeLSmile", "PARAM_EYE_L_SMILE"],
  ParamEyeRSmile: ["ParamEyeRSmile", "PARAM_EYE_R_SMILE"],
  ParamBrowLY: ["ParamBrowLY", "PARAM_BROW_L_Y"],
  ParamBrowRY: ["ParamBrowRY", "PARAM_BROW_R_Y"],
  ParamBrowLAngle: ["ParamBrowLAngle", "PARAM_BROW_L_ANGLE"],
  ParamBrowRAngle: ["ParamBrowRAngle", "PARAM_BROW_R_ANGLE"],
  ParamBrowLForm: ["ParamBrowLForm", "PARAM_BROW_L_FORM"],
  ParamBrowRForm: ["ParamBrowRForm", "PARAM_BROW_R_FORM"],
  ParamMouthForm: ["ParamMouthForm", "PARAM_MOUTH_FORM"],
  ParamMouthOpenY: ["ParamMouthOpenY", "PARAM_MOUTH_OPEN_Y"],
  ParamCheek: ["ParamCheek", "PARAM_CHEEK"],
  ParamBreath: ["ParamBreath", "PARAM_BREATH"],
  ParamShoulder: ["ParamShoulder", "PARAM_SHOULDER"],
  ParamA: ["ParamA", "ParamMouthA"],
  ParamMouthUp: ["ParamMouthUp"],
  ParamMouthDown: ["ParamMouthDown"],
  ParamMouthAngry: ["ParamMouthAngry"],
  ParamLeftShoulderUp: ["ParamLeftShoulderUp"],
  ParamRightShoulderUp: ["ParamRightShoulderUp"],
  ParamEyeEffect: ["ParamEyeEffect"],
};

export interface ParameterIndexLookup {
  getParameterIndex(id: string): number;
}

export function probeLive2DCapabilities(
  lookup: ParameterIndexLookup,
  extras?: {
    expressionNames?: readonly string[];
    motionGroups?: readonly string[];
    hitAreaNames?: readonly string[];
  },
): Live2DModelCapabilities {
  const paramMap: Partial<Record<keyof Live2DParamValues, string>> = {};
  let firstError: unknown = null;
  for (const key of Object.keys(PARAM_CANDIDATES) as Array<keyof Live2DParamValues>) {
    for (const candidate of PARAM_CANDIDATES[key]) {
      try {
        if (lookup.getParameterIndex(candidate) >= 0) {
          paramMap[key] = candidate;
          break;
        }
      } catch (err) {
        firstError ??= err;
      }
    }
  }
  if (Object.keys(paramMap).length === 0 && firstError !== null) {
    console.warn("[mochi] Live2D 参数探测全部失败：", firstError);
  }
  return {
    paramMap,
    hasCheek: Boolean(paramMap.ParamCheek),
    hasEyeSmile: Boolean(paramMap.ParamEyeLSmile || paramMap.ParamEyeRSmile),
    hasVowelMouth: Boolean(paramMap.ParamA),
    expressionNames: [...(extras?.expressionNames ?? [])],
    motionGroups: [...(extras?.motionGroups ?? [])],
    hitAreaNames: [...(extras?.hitAreaNames ?? [])],
  };
}

/**
 * 命中区归类：
 * 1. 若模型自带精细 Face/Cheek/Mouth 或 Hair HitArea，优先采信模型原生语义；
 * 2. 若仅声明涵盖整颗头部的泛化 Head（如 Mao 的 HitAreaHead），按头顶/脸颊分界切分 Head 与 Face；
 * 3. 若仅声明泛化的 Body（如 Hiyori）或未声明 HitArea，则按可见轮廓纵向解剖比例切分头/脸/身。
 */
export function classifyLive2DHitZone(
  hitAreas: readonly string[],
  relY: number,
  mode: HybridViewMode,
): TouchZone {
  const lower = hitAreas.map((h) => h.toLowerCase());
  const headCutoff = mode === "companion" ? 0.2 : 0.12;
  const faceCutoff = mode === "companion" ? 0.45 : 0.26;

  if (lower.some((h) => h.includes("face") || h.includes("cheek") || h.includes("mouth"))) {
    return "Face";
  }
  if (lower.some((h) => h.includes("hair"))) {
    return "Head";
  }
  if (lower.some((h) => h.includes("head"))) {
    return relY < headCutoff ? "Head" : "Face";
  }
  if (relY < headCutoff) return "Head";
  if (relY < faceCutoff) return "Face";
  return "Body";
}
