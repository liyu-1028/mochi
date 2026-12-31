/**
 * applyWindowLayout —— 把角色布局同步到 OS 窗口（Tauri API 层，macOS/Windows 双端一致）。
 *
 * 顺序固定先 setSize 后 setPosition：
 * - 以脚底锚定（anchorBottomY）与水平中线锚定（anchorCenterX）补偿混合态展开/收拢尺寸变化，
 *   角色脚底与居中视觉锚点不跳动；
 * - 若可读取当前显示器 workArea，自动钳制在可用工作区内，防贴边展开被任务栏或屏幕边界裁切。
 * dev:web 等浏览器环境无 Tauri runtime，整体 no-op（DOM 布局自行适应）。
 */
import { currentMonitor, getCurrentWindow } from "@tauri-apps/api/window";
import { LogicalSize, PhysicalPosition } from "@tauri-apps/api/dpi";
import {
  anchorBottomY,
  anchorCenterX,
  clampWindowOriginToWorkArea,
  type CharacterLayout,
} from "./characterLayout";

export async function applyCharacterLayout(layout: CharacterLayout): Promise<void> {
  if (!("__TAURI_INTERNALS__" in window)) return;
  const win = getCurrentWindow();
  const [factor, pos, oldSize, monitor] = await Promise.all([
    win.scaleFactor(),
    win.outerPosition(),
    win.outerSize(),
    currentMonitor().catch(() => null),
  ]);
  const newOuterW = Math.round(layout.winW * factor);
  const newOuterH = Math.round(layout.winH * factor);
  if (Math.abs(oldSize.width - newOuterW) <= 1 && Math.abs(oldSize.height - newOuterH) <= 1) {
    return;
  }

  await win.setSize(new LogicalSize(layout.winW, layout.winH));
  let targetX = anchorCenterX(pos.x, oldSize.width, newOuterW);
  let targetY = anchorBottomY(pos.y, oldSize.height, newOuterH);
  if (monitor) {
    const wa = monitor.workArea;
    const clamped = clampWindowOriginToWorkArea(targetX, targetY, newOuterW, newOuterH, {
      x: wa.position.x,
      y: wa.position.y,
      width: wa.size.width,
      height: wa.size.height,
    });
    targetX = clamped.x;
    targetY = clamped.y;
  }
  await win.setPosition(new PhysicalPosition(targetX, targetY));
}
