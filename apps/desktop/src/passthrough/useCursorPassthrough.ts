/**
 * useCursorPassthrough —— 透明区域动态鼠标穿透（「点击区域过大」修复的窗口层）。
 *
 * 窗口矩形大于可见角色，透明区域若照常接收事件会挡住下层应用。此 hook 以
 * 固定间隔轮询全局光标位置（物理 px）+ 窗口矩形缓存，换算出窗口内 CSS px
 * 坐标后交给 getInteractiveAt 判定：
 *   - 命中角色本体 / dock / 气泡 / 菜单等 UI → 正常接收事件；
 *   - 处于透明区域 → setIgnoreCursorEvents(true)，点击穿透到桌面。
 *
 * 浏览器环境（dev:web 无 Tauri runtime）整体 no-op。
 */
import { useEffect, useRef } from "react";
import { cursorPosition, getCurrentWindow } from "@tauri-apps/api/window";
import { reportCursor, toWindowPoint } from "./cursorTracker";

/** 轮询间隔（ms）：穿透切换时延上限。 */
const POLL_MS = 60;
/** 窗口矩形缓存寿命（ms）：移动/缩放事件主动失效，周期性兜底刷新。 */
const RECT_REFRESH_MS = 600;
/** 连续硬错误上限：瞬时 IPC 抖动不永久停用，连续失败才停轮询并兜底恢复接收。 */
const MAX_CONSECUTIVE_FAILURES = 5;

interface WindowRect {
  x: number;
  y: number;
  w: number;
  h: number;
  factor: number;
  at: number;
}

export function useCursorPassthrough(getInteractiveAt: (x: number, y: number) => boolean): void {
  const interactiveRef = useRef(getInteractiveAt);
  interactiveRef.current = getInteractiveAt;

  useEffect(() => {
    if (typeof window === "undefined" || !("__TAURI_INTERNALS__" in window)) return;
    const win = getCurrentWindow();
    let appliedIgnoring = false;
    let desiredIgnoring = false;
    let syncing = false;
    let tickInFlight = false;
    let consecutiveFailures = 0;
    let hardFailed = false;
    let rect: WindowRect | null = null;
    let buttonsDown = 0;
    let toggles = 0;

    const onDown = () => {
      buttonsDown = 1;
    };
    const onUp = () => {
      buttonsDown = 0;
    };
    const onBlur = () => {
      buttonsDown = 0;
    };
    window.addEventListener("pointerdown", onDown, true);
    window.addEventListener("pointerup", onUp, true);
    window.addEventListener("pointercancel", onUp, true);
    window.addEventListener("blur", onBlur);

    // 窗口位置/尺寸变化时主动使几何缓存失效，避免光标在窗内常态悬浮时高频重复 IPC
    const unlistenMoved = win.onMoved(() => {
      rect = null;
    });
    const unlistenResized = win.onResized(() => {
      rect = null;
    });

    const syncIgnoring = async () => {
      if (syncing || hardFailed) return;
      syncing = true;
      try {
        while (!hardFailed && appliedIgnoring !== desiredIgnoring) {
          const target = desiredIgnoring;
          await win.setIgnoreCursorEvents(target);
          appliedIgnoring = target;
          consecutiveFailures = 0;
          toggles += 1;
        }
      } catch (err) {
        consecutiveFailures += 1;
        if (consecutiveFailures >= MAX_CONSECUTIVE_FAILURES) {
          console.error("[mochi] 鼠标穿透连续切换失败，停止轮询并恢复接收：", err);
          hardFailed = true;
          appliedIgnoring = false;
          desiredIgnoring = false;
          void win.setIgnoreCursorEvents(false).catch(() => {});
        }
      } finally {
        syncing = false;
      }
    };

    const setIgnoring = (next: boolean) => {
      desiredIgnoring = next;
      if (desiredIgnoring !== appliedIgnoring) {
        void syncIgnoring();
      }
    };

    const publishDebug = (
      cur: { x: number; y: number },
      r: WindowRect,
      interactive: boolean | null,
    ) => {
      (window as unknown as { __mochiPassthrough?: unknown }).__mochiPassthrough = {
        cursor: cur,
        winRect: r,
        local: toWindowPoint(cur, r),
        interactive,
        ignoring: desiredIgnoring,
        appliedIgnoring,
        toggles,
        hardFailed,
        buttonsDown,
        at: performance.now(),
      };
    };

    const refreshRect = async (now: number): Promise<WindowRect> => {
      const [factor, pos, size] = await Promise.all([
        win.scaleFactor(),
        win.innerPosition(),
        win.innerSize(),
      ]);
      rect = { x: pos.x, y: pos.y, w: size.width, h: size.height, factor, at: now };
      return rect;
    };

    const tick = async () => {
      if (hardFailed || tickInFlight) return;
      tickInFlight = true;
      try {
        const now = performance.now();
        const cur = await cursorPosition();
        const fresh = rect && now - rect.at <= RECT_REFRESH_MS ? rect : null;
        // 仅在缓存过期或拖拽按住中才重新拉取窗口几何，消除窗内悬停每 tick 3 次多余 IPC
        const r = fresh && buttonsDown === 0 ? fresh : await refreshRect(now);
        const local = toWindowPoint(cur, r);
        reportCursor(local.x, local.y);
        if (!inside(r, cur)) {
          // 光标已在窗外：窗外松开鼠标或 startDragging 吞掉 pointerup 时在此自愈归零
          buttonsDown = 0;
          setIgnoring(false);
          publishDebug(cur, r, null);
          return;
        }
        if (buttonsDown > 0) return;
        let interactive = true;
        try {
          interactive = interactiveRef.current(local.x, local.y);
        } catch (cbErr) {
          console.warn("[mochi] 鼠标穿透命中回调异常，保守恢复接收：", cbErr);
          interactive = true;
        }
        publishDebug(cur, r, interactive);
        setIgnoring(!interactive);
      } catch {
        // 单 tick IPC 异常：跳过本轮
      } finally {
        tickInFlight = false;
      }
    };

    const timer = window.setInterval(() => {
      void tick();
    }, POLL_MS);

    return () => {
      window.clearInterval(timer);
      window.removeEventListener("pointerdown", onDown, true);
      window.removeEventListener("pointerup", onUp, true);
      window.removeEventListener("pointercancel", onUp, true);
      window.removeEventListener("blur", onBlur);
      void unlistenMoved.then((fn) => fn()).catch(() => {});
      void unlistenResized.then((fn) => fn()).catch(() => {});
      void win.setIgnoreCursorEvents(false).catch(() => {});
    };
  }, []);
}

function inside(r: WindowRect, p: { x: number; y: number }): boolean {
  return p.x >= r.x && p.x < r.x + r.w && p.y >= r.y && p.y < r.y + r.h;
}
