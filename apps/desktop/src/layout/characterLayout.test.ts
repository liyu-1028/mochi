/**
 * characterLayout 纯函数测试：布局倒置的尺寸推导与脚底锚定。
 */
import { describe, expect, it } from "vitest";
import {
  BUBBLE_HEADROOM,
  BUBBLE_HEAD_OVERLAP,
  BUBBLE_WING_WIDTH,
  CHROME_HEIGHT,
  FALLBACK_LAYOUT,
  HEAD_GAP_RATIO,
  MAX_CHARACTER_WIDTH,
  MAX_STATIC_UPSCALE,
  MIN_WINDOW_WIDTH,
  PAD,
  TARGET_CHARACTER_HEIGHT,
  VRM_TOP_HEADROOM_RATIO,
  anchorBottomY,
  anchorCenterX,
  anchorRightX,
  clampWindowOriginToWorkArea,
  COMPANION_EXTRA_HEIGHT,
  COMPANION_EXTRA_WIDTH,
  computeBubbleWingLayout,
  computeBubbleWingOverlap,
  computeCharacterLayout,
  computeHybridWindowLayout,
  LOCOMOTION_AREA_RATIO,
  resolveWingAnchorX,
} from "./characterLayout";

describe("computeCharacterLayout", () => {
  it("VRM 顶部预留角色高度 20%，角色大小不变，气泡仍贴近头部", () => {
    for (const [w, h] of [
      [650, 1700],
      [4000, 1000],
    ]) {
      const base = computeCharacterLayout(w, h);
      const vrm = computeCharacterLayout(w, h, undefined, VRM_TOP_HEADROOM_RATIO);
      const extra = Math.ceil(base.charH * 0.2);
      expect(vrm.charH).toBe(base.charH);
      expect(vrm.charW).toBe(base.charW);
      expect(vrm.winW).toBe(base.winW);
      expect(vrm.winH - base.winH).toBe(extra);
      expect(vrm.bubbleTop - base.bubbleTop).toBe(extra);
    }
  });
  it("竖版模型：高度约束生效，角色达到目标高", () => {
    const layout = computeCharacterLayout(1000, 2000);
    expect(layout.scale).toBeCloseTo(TARGET_CHARACTER_HEIGHT / 2000, 10);
    expect(layout.charH).toBeCloseTo(TARGET_CHARACTER_HEIGHT, 10);
    expect(layout.charW).toBeCloseTo(140, 10);
    expect(layout.winW).toBe(MIN_WINDOW_WIDTH); // 窄角色：宽度下限兼顾输入条
    expect(layout.winH).toBe(BUBBLE_HEADROOM + 280 + CHROME_HEIGHT);
    expect(layout.bubbleTop).toBe(PAD + BUBBLE_HEADROOM - BUBBLE_HEAD_OVERLAP);
    expect(layout.headGap).toBe(Math.round(140 * HEAD_GAP_RATIO));
  });

  it("横版模型：宽度 clamp 生效，角色不超过 MAX_CHARACTER_WIDTH", () => {
    const layout = computeCharacterLayout(4000, 1000);
    expect(layout.charW).toBeCloseTo(MAX_CHARACTER_WIDTH, 10);
    expect(layout.charH).toBeCloseTo(90, 10);
    // 活动区扩容（I3）：charW≥MIN_WINDOW_WIDTH 时窗口放宽为角色宽×2.2
    expect(layout.winW).toBe(Math.ceil(360 * LOCOMOTION_AREA_RATIO) + PAD * 2);
  });

  it("窗口只包含角色高度与纵向开销，不预留头顶空白", () => {
    const layout = computeCharacterLayout(800, 1200);
    expect(layout.winH).toBe(Math.ceil(layout.charH) + CHROME_HEIGHT);
    expect(layout.winW).toBe(Math.max(Math.ceil(layout.charW) + PAD * 2, MIN_WINDOW_WIDTH));
  });

  it("宽度下限：窄角色不随角色收窄（dock 输入条可用性），宽角色不受影响", () => {
    const narrow = computeCharacterLayout(50, 400); // 瘦长模型：charW=35
    expect(narrow.charW).toBeCloseTo(35, 5);
    expect(narrow.winW).toBe(MIN_WINDOW_WIDTH);
    const wide = computeCharacterLayout(4000, 1000);
    expect(wide.winW).toBe(Math.ceil(360 * LOCOMOTION_AREA_RATIO) + PAD * 2);
  });

  it("活动区扩容（I3）：宽角色窗口放宽供容器联动平移，窄角色保持原语义", () => {
    const standard = computeCharacterLayout(800, 1200); // charW≈187 < 320：不扩容
    expect(standard.winW).toBe(MIN_WINDOW_WIDTH);
    const tall = computeCharacterLayout(1000, 2000); // charW=140：不扩容
    expect(tall.winW).toBe(MIN_WINDOW_WIDTH);
    const wide = computeCharacterLayout(3000, 2000); // charW=360（clamp）≥ 320：扩容
    expect(wide.winW).toBe(Math.ceil(360 * LOCOMOTION_AREA_RATIO) + PAD * 2);
  });

  it("放大上限：64px 小图 scale 封顶 MAX_STATIC_UPSCALE，不再无限拉大", () => {
    const capped = computeCharacterLayout(64, 64, MAX_STATIC_UPSCALE);
    expect(capped.scale).toBe(MAX_STATIC_UPSCALE);
    expect(capped.charH).toBe(128);
    // 使用默认上限保持目标高归一
    const uncapped = computeCharacterLayout(64, 64);
    expect(uncapped.scale).toBeCloseTo(TARGET_CHARACTER_HEIGHT / 64, 10);
  });

  it("放大上限：常规尺寸不受 cap 影响（snj 形状 1.34x < 2）", () => {
    const layout = computeCharacterLayout(148, 209, MAX_STATIC_UPSCALE);
    expect(layout.scale).toBeCloseTo(TARGET_CHARACTER_HEIGHT / 209, 10);
    expect(layout.charH).toBeCloseTo(TARGET_CHARACTER_HEIGHT, 10);
  });
});

describe("anchorBottomY", () => {
  it("resize 后底边屏幕位置不变", () => {
    const y = anchorBottomY(100, 800, 600);
    expect(y).toBe(300);
    expect(y + 600).toBe(100 + 800); // 底边守恒
  });

  it("长高时窗口顶边上移", () => {
    expect(anchorBottomY(100, 600, 800)).toBe(-100);
  });

  it("高度不变时 y 不变", () => {
    expect(anchorBottomY(42, 700, 700)).toBe(42);
  });
});

describe("FALLBACK_LAYOUT", () => {
  it("降级沿用现状 320×400 语义", () => {
    expect(FALLBACK_LAYOUT.winW).toBe(320);
    expect(FALLBACK_LAYOUT.winH).toBe(400);
  });
});

describe("混合态窗口扩展与工作区越界钳制（L2）", () => {
  it("ambient 保持基础紧凑轮廓，companion 平滑增加呼吸边距", () => {
    const base = computeCharacterLayout(1000, 1800, undefined, 0.36);
    expect(computeHybridWindowLayout(base, "ambient")).toBe(base);
    const expanded = computeHybridWindowLayout(base, "companion");
    expect(expanded.winW).toBe(base.winW + COMPANION_EXTRA_WIDTH);
    expect(expanded.winH).toBe(base.winH + COMPANION_EXTRA_HEIGHT);
  });

  it("水平中线锚定与工作区钳制保证贴边展开不飞出屏幕", () => {
    expect(anchorCenterX(100, 320, 364)).toBe(78);
    const clamped = clampWindowOriginToWorkArea(1800, -30, 364, 460, {
      x: 0,
      y: 25,
      width: 1920,
      height: 1055,
    });
    expect(clamped.x).toBe(1920 - 364);
    expect(clamped.y).toBe(25);
  });
});

describe("方案 B 侧翼气泡拓宽与角色零跳动锚定", () => {
  it("气泡未展开时窗口宽等于角色列宽；展开左/右翼时仅拓宽 BUBBLE_WING_WIDTH", () => {
    const base = computeCharacterLayout(1000, 1800, undefined, 0.36);
    const closed = computeBubbleWingLayout(base, "none");
    expect(closed.charColW).toBe(base.winW);
    expect(closed.winW).toBe(base.winW);
    expect(closed.wing).toBe("none");

    const rightOpen = computeBubbleWingLayout(base, "right");
    expect(rightOpen.charColW).toBe(base.winW);
    expect(rightOpen.winW).toBe(base.winW + BUBBLE_WING_WIDTH);
    expect(rightOpen.wing).toBe("right");

    const leftOpen = computeBubbleWingLayout(base, "left");
    expect(leftOpen.charColW).toBe(base.winW);
    expect(leftOpen.winW).toBe(base.winW + BUBBLE_WING_WIDTH);
    expect(leftOpen.wing).toBe("left");
  });

  it("anchorRightX 保持窗口右边不动（左侧翼展开/收回时右侧角色原地不动）", () => {
    const expandedX = anchorRightX(1200, 320, 320 + BUBBLE_WING_WIDTH);
    expect(expandedX + 320 + BUBBLE_WING_WIDTH).toBe(1200 + 320);
    const collapsedX = anchorRightX(expandedX, 320 + BUBBLE_WING_WIDTH, 320);
    expect(collapsedX).toBe(1200);
  });

  it("resolveWingAnchorX 按侧翼方向自动锁定角色所在一侧", () => {
    expect(resolveWingAnchorX("none", "none")).toBe("center");
    expect(resolveWingAnchorX("none", "right")).toBe("left");
    expect(resolveWingAnchorX("right", "none")).toBe("left");
    expect(resolveWingAnchorX("none", "left")).toBe("right");
    expect(resolveWingAnchorX("left", "none")).toBe("right");
  });

  it("computeBubbleWingOverlap 无论常驻态还是特写态都把气泡锚定在人物脸颊外缘而非画框边框", () => {
    const base = computeCharacterLayout(1000, 1800, undefined, 0.36);
    const ambientWing = computeBubbleWingLayout(base, "right");
    const companionWing = computeBubbleWingLayout(
      computeHybridWindowLayout(base, "companion"),
      "right",
    );
    const ambientOverlap = computeBubbleWingOverlap(ambientWing, "ambient");
    const companionOverlap = computeBubbleWingOverlap(companionWing, "companion");

    // 常驻态：320 宽角色列中线 160，探入 ~96px 让尾巴落在人物发梢旁 ~12px
    expect(ambientOverlap).toBeGreaterThanOrEqual(88);
    expect(ambientOverlap).toBeLessThanOrEqual(112);
    // 特写态：同样紧贴放大后的人物脸颊旁，不退回画框外边框
    expect(companionOverlap).toBeGreaterThanOrEqual(96);
    expect(companionOverlap).toBeLessThanOrEqual(124);
  });
});
