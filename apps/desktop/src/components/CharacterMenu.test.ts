/**
 * CharacterMenu 纯函数测试：
 * - getMenuSize：列表菜单宽高按条目与窗口尺寸钳制；
 * - clampMenuPosition：菜单不溢出窗口。
 */
import { describe, expect, it } from "vitest";
import {
  MENU_HEIGHT,
  MENU_ITEM_HEIGHT,
  MENU_WIDTH,
  clampMenuPosition,
  getMenuSize,
} from "./CharacterMenu";

const WIN_W = 320;
const WIN_H = 400;
const MENU = getMenuSize();

function clamp(x: number, y: number) {
  return clampMenuPosition(x, y, MENU.width, MENU.height, WIN_W, WIN_H);
}

describe("getMenuSize", () => {
  it("适应窄窗口并保留两侧边距，默认返回完整列表尺寸", () => {
    expect(getMenuSize(150, 120)).toEqual({ width: 134, height: 104 });
    expect(MENU).toEqual({ width: MENU_WIDTH, height: MENU_HEIGHT });
  });

  it("列表高度随菜单项与分组细线数量线性增长", () => {
    const fourItems = getMenuSize(Infinity, Infinity, 4, 0);
    const fiveWithDivider = getMenuSize(Infinity, Infinity, 5, 1);
    expect(fiveWithDivider.height - fourItems.height).toBeGreaterThan(MENU_ITEM_HEIGHT);
  });
});

describe("clampMenuPosition", () => {
  it("窗口中部原样返回", () => {
    expect(clamp(48, 100)).toEqual({ x: 48, y: 100 });
  });

  it("靠近右缘时向左收回", () => {
    const pos = clamp(310, 100);
    expect(pos.x).toBeLessThanOrEqual(WIN_W - MENU.width - 8);
    expect(pos.x).toBeGreaterThanOrEqual(8);
  });

  it("靠近下缘时向上收回", () => {
    const pos = clamp(50, 395);
    expect(pos.y).toBeLessThanOrEqual(WIN_H - MENU.height - 8);
    expect(pos.y).toBeGreaterThanOrEqual(8);
  });

  it("负坐标钳制到最小边距", () => {
    expect(clamp(-50, -50)).toEqual({ x: 8, y: 8 });
  });

  it("右下角极端坐标不溢出", () => {
    const pos = clamp(1000, 1000);
    expect(pos.x + MENU.width).toBeLessThanOrEqual(WIN_W - 8);
    expect(pos.y + MENU.height).toBeLessThanOrEqual(WIN_H - 8);
  });

  it("窗口比菜单更窄时不抛错且贴左缘", () => {
    const pos = clampMenuPosition(50, 50, MENU.width, MENU.height, 120, 100);
    expect(pos.x).toBe(8);
    expect(pos.y).toBe(8);
  });
});
