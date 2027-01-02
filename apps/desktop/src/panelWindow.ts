/**
 * panelWindow —— 面板独立窗口的打开/复用唯一入口。
 *
 * 功能面板（设置/聊天回忆/衣橱）与初始设置向导不再挤在 320×400 角色窗口内，
 * 而是以 560×640 无边框卡片窗口屏幕居中展示；角色窗口停在原地不受影响。
 * 跨窗口协作走事件：
 * - mochi:panel-navigate：主窗口菜单 → 已打开的面板窗口切换视图；
 * - mochi:onboarding-done：面板窗口 → 主窗口初始设置已完成；
 * - mochi:providers-changed：面板窗口增删 provider → 主窗口重新探测设置状态；
 * - mochi:language-changed：任一窗口切换界面语言 → 其余窗口同步（zustand 不跨窗口）。
 */
import { emit } from "@tauri-apps/api/event";
import { LogicalSize } from "@tauri-apps/api/dpi";
import { WebviewWindow } from "@tauri-apps/api/webviewWindow";

/** 面板窗口可承载的视图（与 CharacterMenu 菜单项一一对应 + 引导向导）。 */
export type PanelId = "settings" | "history" | "memory" | "skins" | "onboarding";

export const PANEL_WINDOW_LABEL = "panel";
export const EVENT_PANEL_NAVIGATE = "mochi:panel-navigate";
export const EVENT_ONBOARDING_DONE = "mochi:onboarding-done";
export const EVENT_PROVIDERS_CHANGED = "mochi:providers-changed";
export const EVENT_LANGUAGE_CHANGED = "mochi:language-changed";
/** 2.6 省电模式跨窗口同步（设置面板 ↔ 主窗口渲染层）。 */
export const EVENT_POWER_SAVE_CHANGED = "mochi:power-save-changed";
export const EVENT_NATURAL_IDLE_CHANGED = "mochi:natural-idle-changed";
export const EVENT_AUTONOMY_CHANGED = "mochi:autonomy-changed";
export const EVENT_VOICE_CHANGED = "mochi:voice-changed";
export const EVENT_SESSION_CHANGED = "mochi:session-changed";
/** M1-S1：衣橱面板换肤 → 主窗口重建角色舞台（3.3 热切换）。 */
export const EVENT_SKIN_CHANGED = "mochi:skin-changed";

/** 面板窗口尺寸：左侧导航 + 右侧表单/卡片舒展布局，各功能面板共用。 */
const PANEL_WIDTH = 660;
const PANEL_HEIGHT = 640;

/** 创建中守卫：StrictMode 双调用/快速连续点击时串行化，避免并发重复建窗。 */
let opening: Promise<void> | null = null;

/**
 * 打开（或复用）面板窗口并切到指定视图。
 * 浏览器环境（无 Tauri runtime，如 dev:web）下降级为 no-op。
 */
export function openPanelWindow(id: PanelId): Promise<void> {
  if (!("__TAURI_INTERNALS__" in window)) {
    console.warn(`[mochi] 浏览器环境无 Tauri runtime，跳过面板窗口：${id}`);
    return Promise.resolve();
  }
  const run = (opening ?? Promise.resolve()).then(() => open(id));
  // 存储永不 reject 的链，保证后续调用不被前一次失败拖垮
  opening = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

async function open(id: PanelId): Promise<void> {
  const existing = await WebviewWindow.getByLabel(PANEL_WINDOW_LABEL);
  const width = PANEL_WIDTH;
  const height = PANEL_HEIGHT;
  if (existing) {
    await existing.setSize(new LogicalSize(width, height));
    await existing.center();
    await existing.setFocus();
    await emit(EVENT_PANEL_NAVIGATE, { panelId: id });
    return;
  }
  const win = new WebviewWindow(PANEL_WINDOW_LABEL, {
    url: `index.html?panel=${id}`,
    title: "Mochi",
    width,
    height,
    center: true,
    resizable: false,
    // 功能面板使用普通窗口层级，切换应用后随系统窗口顺序退到后面。
    alwaysOnTop: false,
    focus: true,
    // 实底无边框窗口 + 系统原生阴影：彻底消除透明外圈留白与底层内容透出，
    // 顶部仍由各面板的 data-tauri-drag-region 承载拖拽，跨 macOS / Windows 一致。
    transparent: false,
    decorations: false,
    shadow: true,
    backgroundColor: "#fffcfb",
  });
  // 等创建落定再返回：后续 getByLabel 才能可靠判重（构造器异步注册窗口）
  await new Promise<void>((resolve) => {
    win.once("tauri://created", () => resolve());
    win.once("tauri://error", (e) => {
      console.error("[mochi] 面板窗口创建失败:", e);
      resolve();
    });
  });
}
