/**
 * ambientLighting —— 昼夜时段与情绪慢层融合的陪伴氛围光引擎（L2）。
 *
 * 在互动陪伴态（companion）下为角色提供温和的环境光影与情绪边光：
 * - 清晨（05–08）：柔粉晨光；
 * - 白昼（09–16）：通透柔和暖白光；
 * - 黄昏（17–20）：琥珀日落边光；
 * - 深夜（21–04）：低眩光护眼台灯暖光。
 * 同时根据情绪愉悦度与拒绝态微调状态点与细微边光，不花哨、不抢焦点。
 */
import type { BodyStateSnapshot } from "@mochi/protocol";
import type { PadVector } from "../../api/selfStateClient";

export type CircadianPhase = "dawn" | "day" | "dusk" | "night";

export interface AmbientAtmosphere {
  phase: CircadianPhase;
  phaseLabel: string;
  glowColor: string;
  bgTop: string;
  bgBottom: string;
  borderColor: string;
  dotColor: string;
}

export function resolveCircadianPhase(hour: number): CircadianPhase {
  if (!Number.isFinite(hour)) return "day";
  const h = ((Math.floor(hour) % 24) + 24) % 24;
  if (h >= 5 && h < 9) return "dawn";
  if (h >= 9 && h < 17) return "day";
  if (h >= 17 && h < 21) return "dusk";
  return "night";
}

const BASE_PALETTE: Record<
  CircadianPhase,
  { label: string; glow: string; bgTop: string; bgBottom: string; border: string }
> = {
  dawn: {
    label: "清晨",
    glow: "rgba(255, 214, 206, 0.44)",
    bgTop: "rgba(44, 34, 46, 0.78)",
    bgBottom: "rgba(28, 23, 35, 0.86)",
    border: "rgba(255, 216, 224, 0.28)",
  },
  day: {
    label: "白昼",
    glow: "rgba(255, 240, 232, 0.42)",
    bgTop: "rgba(40, 35, 44, 0.76)",
    bgBottom: "rgba(26, 24, 33, 0.84)",
    border: "rgba(255, 234, 238, 0.26)",
  },
  dusk: {
    label: "黄昏",
    glow: "rgba(255, 198, 158, 0.46)",
    bgTop: "rgba(46, 32, 38, 0.80)",
    bgBottom: "rgba(27, 20, 30, 0.88)",
    border: "rgba(255, 208, 182, 0.30)",
  },
  night: {
    label: "深夜",
    glow: "rgba(255, 214, 170, 0.30)",
    bgTop: "rgba(24, 23, 36, 0.84)",
    bgBottom: "rgba(15, 15, 26, 0.90)",
    border: "rgba(216, 212, 245, 0.22)",
  },
};

export function computeAmbientAtmosphere(
  hour: number,
  pad: PadVector,
  refusing: BodyStateSnapshot["refusing"],
): AmbientAtmosphere {
  const phase = resolveCircadianPhase(hour);
  const base = BASE_PALETTE[phase];

  let dotColor = "#ffb7c5";
  let borderColor = base.border;

  if (refusing === "annoyed") {
    dotColor = "#ff9e7d";
    borderColor = "rgba(255, 168, 140, 0.36)";
  } else if (refusing === "tired") {
    dotColor = "#b8b5e8";
    borderColor = "rgba(190, 188, 238, 0.26)";
  } else if (pad.p >= 0.35) {
    dotColor = "#ff9ebc";
    borderColor = "rgba(255, 196, 214, 0.36)";
  } else if (pad.p <= -0.25) {
    dotColor = "#9db7e0";
    borderColor = "rgba(176, 198, 235, 0.28)";
  }

  return {
    phase,
    phaseLabel: base.label,
    glowColor: base.glow,
    bgTop: base.bgTop,
    bgBottom: base.bgBottom,
    borderColor,
    dotColor,
  };
}
