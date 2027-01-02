/**
 * characterLayout —— 窗口/角色布局倒置的纯函数事实源（可直测）。
 *
 * 倒置前：窗口固定 320×400 → canvas 跟随 → 模型缩放适配 canvas；
 * 倒置后：设计常量定角色目标像素高 → 反推 scale → 模型包围盒 → 窗口尺寸，
 * OS 窗口经 applyWindowLayout 同步，真正「只有角色那么大」。
 *
 * 窗口纵向结构（与 styles.css 一一对应，见 CHROME_HEIGHT）：
 *   PAD(顶) + 角色高 + gap + dock + PAD(底)
 * 气泡渲染在角色图层之上、头部高度侧向贴近（headGap ≈ 头半宽），
 * 出现/消失不改变窗口尺寸。
 */

/** 角色目标像素高（逻辑 px）：桌面存在感基线。 */
export const TARGET_CHARACTER_HEIGHT = 280;
/** 宽屏/横版模型 clamp：防窗口被拉得过宽。 */
export const MAX_CHARACTER_WIDTH = 360;
/** 窗口宽度下限（逻辑 px）：底部 dock 输入条/状态文案的可用性基线。
 *  窄角色（静态皮肤）时窗口不随角色收窄，多出的边距为透明区——鼠标
 *  穿透层（passthrough/useCursorPassthrough）保证不拦截桌面交互。 */
export const MIN_WINDOW_WIDTH = 320;
/** 静态皮肤渲染放大上限：小图拉到标准高的倍数封顶（扁平风 ≤2x 糊感可控）。
 *  VRM 使用默认上限。 */
export const MAX_STATIC_UPSCALE = 2;
/** 活动区宽度比（I3/M-H）：窗口宽 = 角色宽 × 该比例，左右各留约半个身位
 *  余量供位置动作扩展使用；透明余量区由穿透层保证不拦桌面。
 *  仅在余量有效时生效：窄角色受 MIN_WINDOW_WIDTH 兑底时不额外扩宽。 */
export const LOCOMOTION_AREA_RATIO = 2.2;
/** 气泡侧向贴头，无需为角色头顶预留额外窗口高度。 */
export const BUBBLE_HEADROOM = 0;
/** VRM 桌面角色头顶动作余量：站姿高度的 20%，容纳抬手动作。 */
export const VRM_TOP_HEADROOM_RATIO = 0.2;
/** 气泡内缘距窗口中线的间距占角色宽比例（头半宽经验值）：贴近头部又不遮脸。 */
export const HEAD_GAP_RATIO = 0.12;
/** 气泡顶边相对角色头顶的上移重叠量，视觉更贴合头部。 */
export const BUBBLE_HEAD_OVERLAP = 4;
/** 底部 dock 槽位高（styles.css .app__dock）。 */
export const DOCK_HEIGHT = 46;
/** .app 内边距（styles.css .app padding）。 */
export const PAD = 8;
/** .app 的 stage 与 dock 之间 gap（styles.css .app gap）。 */
export const GAP = 4;

/** 非角色区纵向开销 = 顶 PAD + gap + dock + 底 PAD，与 styles.css 同源。 */
export const CHROME_HEIGHT = PAD + GAP + DOCK_HEIGHT + PAD;

export interface CharacterLayout {
  winW: number;
  winH: number;
  scale: number;
  charW: number;
  charH: number;
  /** 气泡顶边（相对 .app）：角色头顶略上移重叠，侧向贴近头部。 */
  bubbleTop: number;
  /** 气泡内缘与窗口中线的水平间距（≈头半宽）：侧向贴头且不遮脸。 */
  headGap: number;
}

/** 模型原始尺寸 → 布局：scale 取「目标高」「最大宽」与可选放大上限的较小者。
 *  maxUpscale 防小图位图无限放大发糊（静态皮肤传 MAX_STATIC_UPSCALE）。 */
export function computeCharacterLayout(
  modelW: number,
  modelH: number,
  maxUpscale: number = Number.POSITIVE_INFINITY,
  topHeadroomRatio: number = 0,
): CharacterLayout {
  const scale = Math.min(
    TARGET_CHARACTER_HEIGHT / modelH,
    MAX_CHARACTER_WIDTH / modelW,
    maxUpscale,
  );
  const charW = modelW * scale;
  const charH = modelH * scale;
  const headroom = BUBBLE_HEADROOM + Math.ceil(charH * topHeadroomRatio);
  // 活动区扩容（I3）：仅当角色宽足以撑出余量时才放宽窗口，
  // 否则保持「只有角色那么大」的原语义（窄角色/静态皮肤兑底）
  const stageW = Math.ceil(charW) + PAD * 2;
  const areaW = Math.ceil(charW * LOCOMOTION_AREA_RATIO) + PAD * 2;
  const expandedW = charW >= MIN_WINDOW_WIDTH ? areaW : stageW;
  return {
    // 宽度下限保 dock 输入条可用（窄角色不再压扁输入框，见 MIN_WINDOW_WIDTH）
    winW: Math.max(expandedW, MIN_WINDOW_WIDTH),
    winH: headroom + Math.ceil(charH) + CHROME_HEIGHT,
    scale,
    charW,
    charH,
    bubbleTop: PAD + headroom - BUBBLE_HEAD_OVERLAP,
    headGap: Math.round(charW * HEAD_GAP_RATIO),
  };
}

/** 角色降级为 CharacterBadge 占位时的兜底布局：沿用现状 320×400 语义。 */
export const FALLBACK_LAYOUT: CharacterLayout = {
  winW: 320,
  winH: 400,
  scale: 1,
  charW: 320,
  charH: 400,
  bubbleTop: PAD + BUBBLE_HEADROOM - BUBBLE_HEAD_OVERLAP,
  headGap: Math.round(320 * HEAD_GAP_RATIO),
};

/** 混合态互动展开窗口增量（逻辑 px）：给柔光陪伴画框与特写构图适度呼吸感，收拢后回到紧凑全身轮廓。 */
export const COMPANION_EXTRA_WIDTH = 44;
export const COMPANION_EXTRA_HEIGHT = 20;

/** 方案 B 侧翼漫画气泡展开时的透明画布单侧拓宽量（逻辑 px）：
 *  气泡向角色列透明留白区探入紧贴人物脸颊，窗口外侧仅需扩宽 200px 即可完整容纳 248px 舒展气泡与投影。 */
export const BUBBLE_WING_WIDTH = 200;

export type BubbleWingSide = "none" | "left" | "right";
export type HorizontalAnchor = "center" | "left" | "right";

export interface WingedCharacterLayout extends CharacterLayout {
  /** 角色列固定宽度（不含侧翼气泡宽），保证气泡开合时 Live2D 画布零尺寸抖动 */
  charColW: number;
  wing: BubbleWingSide;
}

export function computeHybridWindowLayout(
  base: CharacterLayout,
  mode: "ambient" | "companion",
): CharacterLayout {
  if (mode === "ambient") return base;
  return {
    ...base,
    winW: base.winW + COMPANION_EXTRA_WIDTH,
    winH: base.winH + COMPANION_EXTRA_HEIGHT,
  };
}

/** 根据侧翼气泡是否展开，计算含透明气泡翼的窗口总宽与角色列宽。 */
export function computeBubbleWingLayout(
  base: CharacterLayout,
  wing: BubbleWingSide,
): WingedCharacterLayout {
  return {
    ...base,
    charColW: base.winW,
    winW: base.winW + (wing === "none" ? 0 : BUBBLE_WING_WIDTH),
    wing,
  };
}

/** 计算气泡侧翼向角色列内探入的净像素距离：
 *  以「人物脸颊/发梢外缘」而非窗口或特写画框边框作为锚点，无论常驻全身还是特写展开，
 *  气泡尾巴都紧贴在角色脸侧自然说话。 */
export function computeBubbleWingOverlap(
  layout: Pick<WingedCharacterLayout, "charW" | "charColW">,
  mode: "ambient" | "companion",
): number {
  const baseHeadHalf = Math.max(42, Math.min(58, Math.round(layout.charW * 0.28)));
  const headHalf = mode === "companion" ? Math.round(baseHeadHalf * 1.28) : baseHeadHalf;
  // 12px 漫画尾巴宽 + 10px 贴脸呼吸间距
  const anchorFromCenter = headHalf + 22;
  const rawOverlap = Math.round(layout.charColW / 2) - anchorFromCenter;
  return Math.max(16, Math.min(rawOverlap, Math.round(layout.charColW * 0.42)));
}

/** resize 时保持底边（角色脚底）屏幕位置不变；输入输出均为物理 px。 */
export function anchorBottomY(currentY: number, oldOuterH: number, newOuterH: number): number {
  return currentY + (oldOuterH - newOuterH);
}

/** resize 时保持水平中心线不动；输入输出均为物理 px。 */
export function anchorCenterX(currentX: number, oldOuterW: number, newOuterW: number): number {
  return currentX + Math.round((oldOuterW - newOuterW) / 2);
}

/** resize 时保持右边不动（用于左侧透明气泡翼展开/收回，确保右侧角色像素零位移）。 */
export function anchorRightX(currentX: number, oldOuterW: number, newOuterW: number): number {
  return currentX + (oldOuterW - newOuterW);
}

/** 根据前后侧翼方向推导水平定锚策略，保证气泡开合时角色在屏幕上纹丝不动。 */
export function resolveWingAnchorX(
  prevWing: BubbleWingSide,
  nextWing: BubbleWingSide,
): HorizontalAnchor {
  if (prevWing === "right" || nextWing === "right") return "left";
  if (prevWing === "left" || nextWing === "left") return "right";
  return "center";
}

export interface PhysicalWorkArea {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** 把展开/收拢后的窗口原点钳制在当前显示器可用工作区内，防贴边展开时越界裁切（macOS/Windows 通用）。 */
export function clampWindowOriginToWorkArea(
  x: number,
  y: number,
  outerW: number,
  outerH: number,
  workArea: PhysicalWorkArea,
): { x: number; y: number } {
  const maxX = Math.max(workArea.x, workArea.x + workArea.width - outerW);
  const maxY = Math.max(workArea.y, workArea.y + workArea.height - outerH);
  return {
    x: Math.min(Math.max(x, workArea.x), maxX),
    y: Math.min(Math.max(y, workArea.y), maxY),
  };
}
