/**
 * live2dParamMapper —— 将 S1/S2/S3 具身生命体状态连续映射到 Live2D Cubism 4/5 参数。
 *
 * 彻底抛弃僵硬的预设硬切：
 * - 眼-头-身三级生物学延迟跟随（眼 τ=45ms → 头 τ=160ms → 身 τ=380ms）；
 * - 4 个无理数频率微动叠加（避开机械循环感）+ S1 呼气末停顿生理呼吸；
 * - S2 快慢 PAD 情绪连续驱动眉/眼笑弧/嘴角/真脸红通道（同时兼容 Cubism 4 与 Cubism 5 元音/嘟嘴参数）；
 * - S3 行为语义（摸头蹭动、连戳赌气转头、打盹垂眼、看书扫视、拖拽惯性）自然融合，再交由 Live2D 原生物理引擎带动发丝与衣物。
 */
import type { BehaviorId } from "../../brain/behaviorGraph";
import type { EmotionSample } from "../../brain/emotionField";

export type HybridViewMode = "ambient" | "companion";

export interface Live2DFrameInput {
  dtSec: number;
  timeSec: number;
  behavior: BehaviorId;
  emotion: EmotionSample;
  baselinePleasure: number;
  energyNorm: number;
  /** 归一化视线目标 [-1, 1]（已含专注回避/害羞偏移） */
  gazeX: number;
  gazeY: number;
  /** S1 生理呼吸 [0, 1] */
  breath01: number;
  /** S1 自然眨眼睁眼度 [0, 1] */
  blinkOpen: number;
  /** 实时口型张开度 [0, 1]（TTS 音量或文本 delta） */
  mouthOpen: number;
  /** 窗口拖拽速度（px/s） */
  dragVx: number;
  dragVy: number;
  dragging: boolean;
  /** 视觉情绪补偿（脸红）开关 */
  visualEmotesEnabled: boolean;
  hybridMode: HybridViewMode;
}

export interface Live2DParamValues {
  ParamAngleX: number;
  ParamAngleY: number;
  ParamAngleZ: number;
  ParamBodyAngleX: number;
  ParamBodyAngleY: number;
  ParamBodyAngleZ: number;
  ParamEyeBallX: number;
  ParamEyeBallY: number;
  ParamEyeLOpen: number;
  ParamEyeROpen: number;
  ParamEyeLSmile: number;
  ParamEyeRSmile: number;
  ParamBrowLY: number;
  ParamBrowRY: number;
  ParamBrowLAngle: number;
  ParamBrowRAngle: number;
  ParamBrowLForm: number;
  ParamBrowRForm: number;
  ParamMouthForm: number;
  ParamMouthOpenY: number;
  ParamCheek: number;
  ParamBreath: number;
  ParamShoulder: number;
  // Cubism 5 / Mao 兼容扩展参数（若当前模型未定义会自动跳过）
  ParamA: number;
  ParamMouthUp: number;
  ParamMouthDown: number;
  ParamMouthAngry: number;
  ParamLeftShoulderUp: number;
  ParamRightShoulderUp: number;
  ParamEyeEffect: number;
}

export interface Live2DTransformLayout {
  scale: number;
  x: number;
  y: number;
}

const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v));

const expAlpha = (dtSec: number, tauSec: number): number => {
  if (dtSec <= 0 || tauSec <= 0) return 1;
  return 1 - Math.exp(-dtSec / tauSec);
};

/**
 * 计算混合态构图：
 * - ambient（常驻角落态）：完整全身展示（从头顶呆毛到脚尖完整无裁切，稳稳站立在底部之上）；
 * - companion（互动特写态）：平滑推进至半身/七分身特写，放大眼神与微表情，收拢后回到全身。
 */
export function computeLive2DTransform(
  stageW: number,
  stageH: number,
  modelW: number,
  modelH: number,
  mode: HybridViewMode,
): Live2DTransformLayout {
  const safeModelW = Math.max(1, modelW);
  const safeModelH = Math.max(1, modelH);
  if (mode === "ambient") {
    const scale = Math.min((stageH * 0.96) / safeModelH, (stageW * 0.96) / safeModelW);
    return {
      scale,
      x: stageW * 0.5,
      y: stageH * 0.505,
    };
  }
  const scale = Math.min((stageH * 1.42) / safeModelH, (stageW * 1.65) / safeModelW);
  const topOffset = stageH * 0.04;
  return {
    scale,
    x: stageW * 0.5,
    y: topOffset + safeModelH * scale * 0.5,
  };
}

/** 计算当前帧的目标 Live2D 参数（未平滑）。 */
export function computeLive2DParamTargets(input: Live2DFrameInput): Live2DParamValues {
  const t = input.timeSec;
  const { p, a } = input.emotion.pad;
  const effectiveP = clamp(p + input.baselinePleasure * 0.35, -1, 1);
  const liveliness = clamp(0.55 + a * 0.35 + input.energyNorm * 0.25, 0.35, 1.25);

  // 1. 抗循环多频微动（黄金/斐波那契近似无理数频率比，避免机械感）
  const swayX =
    (Math.sin(t * 0.82) * 0.55 + Math.sin(t * 1.37 + 1.1) * 0.3 + Math.cos(t * 2.19) * 0.15) *
    liveliness;
  const swayY = (Math.sin(t * 0.61 + 0.7) * 0.6 + Math.cos(t * 1.13 + 2.2) * 0.4) * liveliness;
  const swayZ = (Math.sin(t * 0.49 + 1.8) * 0.65 + Math.sin(t * 0.97 + 0.4) * 0.35) * liveliness;

  // 2. 基础视线 → 头 → 身联动（companion 态眼神更聚焦）
  const gazeScale = input.hybridMode === "companion" ? 0.92 : 0.78;
  let eyeX = clamp(input.gazeX * gazeScale, -1, 1);
  let eyeY = clamp(input.gazeY * gazeScale, -1, 1);

  let angleX = eyeX * 22 + swayX * 3.6;
  let angleY = eyeY * 15 + swayY * 2.6 + (input.breath01 - 0.5) * 2.2;
  let angleZ = -eyeX * 5.5 + swayZ * 4.2;

  let bodyX = eyeX * 6.5 + swayX * 2.1;
  let bodyY = eyeY * 3.2 + (input.breath01 - 0.5) * 3.0;
  let bodyZ = swayZ * 2.4 - eyeX * 2.2;
  let shoulder = (input.breath01 - 0.5) * 0.35;

  // 3. 情绪场连续映射面部微表情（含轻微左右眉眼不对称增加人味）
  const smileAmount = clamp(effectiveP * 0.95, 0, 1);
  const frownAmount = clamp(-effectiveP * 0.95, 0, 1);
  let eyeLOpen = input.blinkOpen * clamp(0.95 + a * 0.12 - frownAmount * 0.08, 0.75, 1.08);
  let eyeROpen = input.blinkOpen * clamp(0.95 + a * 0.12 - frownAmount * 0.08, 0.75, 1.08);
  let eyeLSmile = smileAmount * 0.72;
  let eyeRSmile = smileAmount * 0.68;

  let browLY = clamp(effectiveP * 0.32 + a * 0.22 - frownAmount * 0.35, -1, 1);
  let browRY = clamp(effectiveP * 0.28 + a * 0.2 - frownAmount * 0.32, -1, 1);
  let browLAngle = clamp(effectiveP * 0.25 - frownAmount * 0.55, -1, 1);
  let browRAngle = clamp(effectiveP * 0.25 - frownAmount * 0.55, -1, 1);
  let browLForm = clamp(effectiveP * 0.35 - frownAmount * 0.45, -1, 1);
  let browRForm = clamp(effectiveP * 0.35 - frownAmount * 0.45, -1, 1);

  let mouthForm = clamp(effectiveP * 0.85, -1, 1);
  let mouthOpen = clamp(input.mouthOpen, 0, 1);
  let cheek =
    input.visualEmotesEnabled && (input.emotion.dominant === "shy" || effectiveP > 0.42)
      ? clamp((effectiveP - 0.2) * 0.95, 0, 0.8)
      : 0;
  let mouthAngry = 0;
  let eyeEffect = smileAmount > 0.55 ? clamp((smileAmount - 0.45) * 1.4, 0, 1) : 0;

  // 4. 行为语义叠加（让自主生活与交互反应一眼可读）
  switch (input.behavior) {
    case "head_tilt": {
      angleZ += 14.5;
      angleY += 3.5;
      bodyZ += 3.2;
      browLY += 0.22;
      browRY += 0.14;
      mouthForm = Math.max(mouthForm, 0.25);
      break;
    }
    case "read_book": {
      // 模拟低头看书：眼睛周期性从左到右扫读并在行末回扫，偶尔抬头轻翻页
      const lineCycle = (t * 0.42) % 1;
      const scanX = -0.45 + lineCycle * 0.9;
      const pageLift = Math.sin(t * 0.28) > 0.92 ? 6 : 0;
      angleY = -12 + pageLift + swayY * 1.4;
      angleX = -4 + scanX * 6;
      angleZ = -5 + swayZ * 1.8;
      eyeX = scanX * 0.65;
      eyeY = -0.58 + pageLift * 0.05;
      bodyY -= 2.5;
      eyeLOpen *= 0.86;
      eyeROpen *= 0.86;
      break;
    }
    case "doze":
    case "refuse_tired": {
      const nod = Math.sin(t * 0.55) * 4.5;
      angleY = -14 + nod;
      angleZ = -7 + Math.sin(t * 0.33) * 3;
      bodyY = -4;
      eyeX *= 0.2;
      eyeY = -0.45;
      eyeLOpen = Math.min(eyeLOpen, 0.2 + Math.max(0, Math.sin(t * 0.4)) * 0.08);
      eyeROpen = Math.min(eyeROpen, 0.2 + Math.max(0, Math.sin(t * 0.4)) * 0.08);
      browLY -= 0.25;
      browRY -= 0.25;
      mouthForm = Math.min(mouthForm, 0.05);
      break;
    }
    case "petted": {
      // 享受摸头：微仰凑近 + 轻蹭晃动 + 弯弯笑眼 + 明显脸红
      const nuzzle = Math.sin(t * 3.8) * 7.5;
      angleY = 7.5;
      angleZ = nuzzle;
      angleX = nuzzle * 0.7;
      bodyZ = nuzzle * 0.35;
      eyeLSmile = 0.95;
      eyeRSmile = 0.95;
      eyeLOpen = Math.min(eyeLOpen, 0.18);
      eyeROpen = Math.min(eyeROpen, 0.18);
      browLY = 0.35;
      browRY = 0.35;
      mouthForm = 0.88;
      cheek = input.visualEmotesEnabled ? 0.82 : 0;
      eyeEffect = 0.9;
      break;
    }
    case "poked": {
      // 被戳瞬间弹开惊吓
      angleX = -15;
      angleY = 6;
      angleZ = 10;
      bodyX = -5;
      shoulder = 0.65;
      eyeLOpen = 1.08;
      eyeROpen = 1.08;
      eyeLSmile = 0;
      eyeRSmile = 0;
      browLY = 0.65;
      browRY = 0.65;
      browLAngle = -0.2;
      browRAngle = -0.2;
      mouthForm = -0.35;
      mouthOpen = Math.max(mouthOpen, 0.32);
      break;
    }
    case "refuse_annoyed": {
      // 赌气拒绝：果断偏头背视 + 气鼓鼓耸肩轻哼 + 深皱眉 + 鼓嘴 + 微微气红脸，一眼可读
      const huff = Math.sin(t * 2.4);
      angleX = -28 + swayX * 1.1;
      angleY = -5 + huff * 1.6;
      angleZ = 10 + huff * 1.4;
      bodyX = -9;
      bodyZ = -4.5;
      shoulder = 0.45 + huff * 0.25;
      eyeX = -0.95;
      eyeY = -0.22;
      eyeLOpen = Math.min(eyeLOpen, 0.68);
      eyeROpen = Math.min(eyeROpen, 0.68);
      eyeLSmile = 0;
      eyeRSmile = 0;
      browLY = -0.68;
      browRY = -0.68;
      browLAngle = -0.95;
      browRAngle = -0.95;
      browLForm = -0.85;
      browRForm = -0.85;
      mouthForm = -0.92;
      mouthAngry = 1.0;
      cheek = input.visualEmotesEnabled ? 0.55 : 0;
      break;
    }
    case "drag_dangle": {
      // 拖拽悬垂：随窗口速度反向惯性偏摆 + 睁大眼睛
      const tiltX = clamp(-input.dragVx * 0.025, -24, 24);
      const tiltY = clamp(input.dragVy * 0.02, -16, 16);
      angleX = tiltX;
      angleY = tiltY + 5;
      angleZ = clamp(-input.dragVx * 0.022, -20, 20) + Math.sin(t * 5.2) * 3.5;
      bodyZ = clamp(-input.dragVx * 0.015, -10, 10);
      shoulder = 0.7;
      eyeLOpen = 1.06;
      eyeROpen = 1.06;
      browLY = 0.55;
      browRY = 0.55;
      mouthOpen = Math.max(mouthOpen, 0.22);
      break;
    }
    case "land_cushion": {
      angleY = -6;
      bodyY = -5;
      shoulder = -0.3;
      break;
    }
    case "sit_idle": {
      bodyY -= 2;
      angleY -= 2;
      break;
    }
    case "stand_idle":
    default:
      break;
  }

  // 5. 说话口型仲裁：张嘴说话时缓和极端嘴角，避免嘴部变形，同时完整保留眉眼/脸红情绪
  if (mouthOpen > 0.06) {
    mouthForm = clamp(mouthForm * 0.65, -0.55, 0.65);
  }

  return {
    ParamAngleX: clamp(angleX, -30, 30),
    ParamAngleY: clamp(angleY, -30, 30),
    ParamAngleZ: clamp(angleZ, -30, 30),
    ParamBodyAngleX: clamp(bodyX, -10, 10),
    ParamBodyAngleY: clamp(bodyY, -10, 10),
    ParamBodyAngleZ: clamp(bodyZ, -10, 10),
    ParamEyeBallX: clamp(eyeX, -1, 1),
    ParamEyeBallY: clamp(eyeY, -1, 1),
    ParamEyeLOpen: clamp(eyeLOpen, 0, 1.15),
    ParamEyeROpen: clamp(eyeROpen, 0, 1.15),
    ParamEyeLSmile: clamp(eyeLSmile, 0, 1),
    ParamEyeRSmile: clamp(eyeRSmile, 0, 1),
    ParamBrowLY: clamp(browLY, -1, 1),
    ParamBrowRY: clamp(browRY, -1, 1),
    ParamBrowLAngle: clamp(browLAngle, -1, 1),
    ParamBrowRAngle: clamp(browRAngle, -1, 1),
    ParamBrowLForm: clamp(browLForm, -1, 1),
    ParamBrowRForm: clamp(browRForm, -1, 1),
    ParamMouthForm: clamp(mouthForm, -1, 1),
    ParamMouthOpenY: clamp(mouthOpen, 0, 1),
    ParamCheek: clamp(cheek, 0, 1),
    ParamBreath: clamp(input.breath01, 0, 1),
    ParamShoulder: clamp(shoulder, -1, 1),
    ParamA: clamp(mouthOpen, 0, 1),
    ParamMouthUp: clamp(Math.max(0, mouthForm), 0, 1),
    ParamMouthDown: clamp(Math.max(0, -mouthForm), 0, 1),
    ParamMouthAngry: clamp(mouthAngry, 0, 1),
    ParamLeftShoulderUp: clamp(Math.max(0, shoulder), 0, 1),
    ParamRightShoulderUp: clamp(Math.max(0, shoulder), 0, 1),
    ParamEyeEffect: clamp(eyeEffect, 0, 1),
  };
}

/** 分级生物学时间常数平滑器：眼快 → 头中 → 身慢，眨眼/口型干脆无拖泥带水。 */
export class Live2DParamSmoother {
  private current: Live2DParamValues | null = null;

  reset(): void {
    this.current = null;
  }

  step(target: Live2DParamValues, dtSec: number): Live2DParamValues {
    if (!this.current) {
      this.current = { ...target };
      return { ...this.current };
    }
    const c = this.current;
    const aEyeBall = expAlpha(dtSec, 0.045);
    const aEyeLid = expAlpha(dtSec, 0.028);
    const aHead = expAlpha(dtSec, 0.16);
    const aBody = expAlpha(dtSec, 0.38);
    const aFace = expAlpha(dtSec, 0.14);
    const aMouthOpen = expAlpha(dtSec, 0.04);

    const mix = (cur: number, dst: number, alpha: number) => cur + (dst - cur) * alpha;

    c.ParamEyeBallX = mix(c.ParamEyeBallX, target.ParamEyeBallX, aEyeBall);
    c.ParamEyeBallY = mix(c.ParamEyeBallY, target.ParamEyeBallY, aEyeBall);

    c.ParamEyeLOpen = mix(c.ParamEyeLOpen, target.ParamEyeLOpen, aEyeLid);
    c.ParamEyeROpen = mix(c.ParamEyeROpen, target.ParamEyeROpen, aEyeLid);

    c.ParamAngleX = mix(c.ParamAngleX, target.ParamAngleX, aHead);
    c.ParamAngleY = mix(c.ParamAngleY, target.ParamAngleY, aHead);
    c.ParamAngleZ = mix(c.ParamAngleZ, target.ParamAngleZ, aHead);

    c.ParamBodyAngleX = mix(c.ParamBodyAngleX, target.ParamBodyAngleX, aBody);
    c.ParamBodyAngleY = mix(c.ParamBodyAngleY, target.ParamBodyAngleY, aBody);
    c.ParamBodyAngleZ = mix(c.ParamBodyAngleZ, target.ParamBodyAngleZ, aBody);
    c.ParamShoulder = mix(c.ParamShoulder, target.ParamShoulder, aBody);
    c.ParamLeftShoulderUp = mix(c.ParamLeftShoulderUp, target.ParamLeftShoulderUp, aBody);
    c.ParamRightShoulderUp = mix(c.ParamRightShoulderUp, target.ParamRightShoulderUp, aBody);

    c.ParamEyeLSmile = mix(c.ParamEyeLSmile, target.ParamEyeLSmile, aFace);
    c.ParamEyeRSmile = mix(c.ParamEyeRSmile, target.ParamEyeRSmile, aFace);
    c.ParamBrowLY = mix(c.ParamBrowLY, target.ParamBrowLY, aFace);
    c.ParamBrowRY = mix(c.ParamBrowRY, target.ParamBrowRY, aFace);
    c.ParamBrowLAngle = mix(c.ParamBrowLAngle, target.ParamBrowLAngle, aFace);
    c.ParamBrowRAngle = mix(c.ParamBrowRAngle, target.ParamBrowRAngle, aFace);
    c.ParamBrowLForm = mix(c.ParamBrowLForm, target.ParamBrowLForm, aFace);
    c.ParamBrowRForm = mix(c.ParamBrowRForm, target.ParamBrowRForm, aFace);
    c.ParamMouthForm = mix(c.ParamMouthForm, target.ParamMouthForm, aFace);
    c.ParamCheek = mix(c.ParamCheek, target.ParamCheek, aFace);
    c.ParamMouthUp = mix(c.ParamMouthUp, target.ParamMouthUp, aFace);
    c.ParamMouthDown = mix(c.ParamMouthDown, target.ParamMouthDown, aFace);
    c.ParamMouthAngry = mix(c.ParamMouthAngry, target.ParamMouthAngry, aFace);
    c.ParamEyeEffect = mix(c.ParamEyeEffect, target.ParamEyeEffect, aFace);

    c.ParamMouthOpenY = mix(c.ParamMouthOpenY, target.ParamMouthOpenY, aMouthOpen);
    c.ParamA = mix(c.ParamA, target.ParamA, aMouthOpen);
    c.ParamBreath = target.ParamBreath;

    return { ...c };
  }
}
