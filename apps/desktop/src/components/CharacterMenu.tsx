/**
 * CharacterMenu —— 右键 Mochi 的上下文菜单（M1-CTX）。
 *
 * webview 自绘（非 Tauri 原生菜单）：与透明窗口卡片风格统一，零 Rust 改动；
 * 系统托盘（S2）走原生，两套职责分离。
 *
 * 交互：光标处弹出（clamp 到窗口内）、点外部/Esc/选中即关、↑↓+Enter 键盘可达。
 *
 * 点外部关闭走透明 backdrop（菜单下方铺满窗口的隐形层）：菜单打开期间
 * 窗口交互被它接管，点谁都是「先关菜单」，与系统下拉菜单语义一致。
 * backdrop 之上再叠 window 捕获监听 + blur + hasFocus 轮询兜底。
 *
 * 打开时 setFocus 取焦是关键前提：macOS 右键不会让窗口成为 key window，
 * 不取焦则「直接点其他应用」没有失焦事件、blur 不触发，菜单关不掉；
 * 且未持焦窗口的首个左键会被系统吃掉做激活（acceptsFirstMouse），
 * backdrop 也收不到。取焦后这些路径全部恢复正常。
 */
import { useEffect, useRef, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { invoke } from "@tauri-apps/api/core";
import { useI18n } from "../i18n";

export type MenuItemId = "history" | "memory" | "skins" | "motions" | "settings";

type MenuEntry = {
  id: MenuItemId | "devtools";
  icon: string;
  labelKey: string;
  /** 自包含动作（不冒泡给 onSelect）：目前仅 devtools（开发期诊断入口） */
  action?: () => void;
};

const MENU_ITEMS: MenuEntry[] = [
  {
    id: "history",
    icon: "M4 17a9 8 0 1 1 4 2l-5 2z M8 10h8 M8 14h5",
    labelKey: "menu.history",
  },
  {
    id: "memory",
    icon: "M12 20 4 12C-2 5 7 0 12 7c5-7 14-2 8 5z",
    labelKey: "menu.memory",
  },
  {
    id: "skins",
    icon: "M8 3 2 7l3 5 2-1v10h10V11l2 1 3-5-6-4a4 4 0 0 1-8 0Z",
    labelKey: "menu.skins",
  },
  {
    id: "motions",
    icon: "M13 5a2 2 0 1 1 4 0 2 2 0 0 1-4 0 M4 11l4-3 5 2 3 4 5-1 M13 10l-3 5 5 2 2 5 M10 15l-3 5H2",
    labelKey: "menu.motions",
  },
  {
    id: "settings",
    icon: "M3 7h4m5 0h9M3 17h9m5 0h4 M7 7a2.5 2.5 0 1 1 5 0 2.5 2.5 0 0 1-5 0 M12 17a2.5 2.5 0 1 1 5 0 2.5 2.5 0 0 1-5 0",
    labelKey: "menu.settings",
  },
];

// 开发期诊断入口：右键被 CharacterMenu 的 preventDefault 接管，WKWebView
// 自带的“检查元素”菜单不可达；debug 构建下经 internal_toggle_devtools
// 命令打开（release 下该命令不存在，仅 DEV 构建渲染此入口）
if (import.meta.env.DEV) {
  MENU_ITEMS.push({
    id: "devtools",
    icon: "M7 7l-5 5 5 5M17 7l5 5-5 5M14 4l-4 16",
    labelKey: "menu.devtools",
    action: () => {
      if (!("__TAURI_INTERNALS__" in window)) return;
      void invoke("plugin:webview|internal_toggle_devtools").catch((err) =>
        console.error("[mochi] devtools 切换失败：", err),
      );
    },
  });
}

export const MENU_WIDTH = 216;
export const MENU_HEIGHT = MENU_WIDTH;

/** 菜单像素尺寸（clamp 定位估算用，与 CSS 固定尺寸一致）。 */
export function getMenuSize(winW = Infinity, winH = Infinity) {
  const size = Math.max(0, Math.min(MENU_WIDTH, winW - 16, winH - 16));
  return { width: size, height: size };
}

export function radialPosition(index: number, count: number) {
  const angle = (index / count) * Math.PI * 2;
  return { left: `${50 + 36 * Math.sin(angle)}%`, top: `${50 - 36 * Math.cos(angle)}%` };
}

/** 纯函数：把光标坐标 clamp 到窗口内（含 pad 边距），防菜单溢出动态窗口。 */
export function clampMenuPosition(
  x: number,
  y: number,
  menuW: number,
  menuH: number,
  winW: number,
  winH: number,
  pad = 8,
): { x: number; y: number } {
  return {
    x: Math.min(Math.max(x, pad), Math.max(pad, winW - menuW - pad)),
    y: Math.min(Math.max(y, pad), Math.max(pad, winH - menuH - pad)),
  };
}

interface CharacterMenuProps {
  x: number;
  y: number;
  onSelect: (item: MenuItemId) => void;
  onClose: () => void;
}

// （MENU_ITEMS 已在上方模块级定义，含 DEV 构建的 devtools 项）

export function CharacterMenu({ x, y, onSelect, onClose }: CharacterMenuProps) {
  const { t } = useI18n();
  const [focused, setFocused] = useState(0);
  const menuRef = useRef<HTMLDivElement>(null);

  const winW = window.innerWidth;
  const winH = window.innerHeight;
  const { width, height } = getMenuSize(winW, winH);
  const pos = clampMenuPosition(x - width / 2, y - height / 2, width, height, winW, winH);

  // 打开菜单时主动让窗口取焦。
  // macOS 右键不会把窗口变成 key window：若不取焦，之后「直接点其他应用」
  // 不存在失焦过程、blur 永远不触发，菜单就关不掉（取焦后一切正常：
  // 点其他应用 → blur → 关；窗口内点击也能正常送达 backdrop）。
  useEffect(() => {
    if ("__TAURI_INTERNALS__" in window) {
      getCurrentWindow()
        .setFocus()
        .catch(() => {
          /* 取焦失败仅退化回原行为，下方轮询兜底 */
        });
    }
  }, []);

  // 焦点流失轮询兜底：blur 偶发不触发时（如取焦失败、系统级焦点切换），
  // 通过 hasFocus() 的「有→无」跳变关闭。只监听跳变，避免打开即误关。
  useEffect(() => {
    let hadFocus = document.hasFocus();
    const timer = setInterval(() => {
      const hasFocus = document.hasFocus();
      if (hadFocus && !hasFocus) onClose();
      hadFocus = hasFocus;
    }, 400);
    return () => clearInterval(timer);
  }, [onClose]);

  // 兜底关闭（主路径是下方 backdrop）：
  // - 窗口失焦（点了其他应用/桌面）→ 关闭；
  // - 捕获阶段 pointerdown/contextmenu → 关闭（捕获先于 drag.js 的 document
  //   冒泡拦截，事件一定能到达；backdrop 之上的极端路径双保险）。
  useEffect(() => {
    const isOutside = (target: EventTarget | null) =>
      menuRef.current !== null && !menuRef.current.contains(target as Node);
    const onPointerDown = (e: PointerEvent) => {
      if (isOutside(e.target)) onClose();
    };
    const onContextMenu = (e: MouseEvent) => {
      if (isOutside(e.target)) onClose();
    };
    const onBlur = () => onClose();
    window.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("contextmenu", onContextMenu, true);
    window.addEventListener("blur", onBlur);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("contextmenu", onContextMenu, true);
      window.removeEventListener("blur", onBlur);
    };
  }, [onClose]);

  useEffect(() => {
    menuRef.current?.focus();
  }, []);

  const handleKeyDown = (e: React.KeyboardEvent) => {
    switch (e.key) {
      case "Escape":
        e.preventDefault();
        onClose();
        break;
      case "ArrowRight":
      case "ArrowDown":
        e.preventDefault();
        setFocused((i) => (i + 1) % MENU_ITEMS.length);
        break;
      case "ArrowLeft":
      case "ArrowUp":
        e.preventDefault();
        setFocused((i) => (i - 1 + MENU_ITEMS.length) % MENU_ITEMS.length);
        break;
      case " ":
      case "Enter":
        e.preventDefault();
        activate(MENU_ITEMS[focused]);
        break;
    }
  };

  /** 选中条目：自包含动作（devtools）就地执行，其余冒泡给 onSelect 开面板 */
  const activate = (item: MenuEntry) => {
    if (item.action) {
      item.action();
      onClose();
      return;
    }
    onSelect(item.id as MenuItemId);
  };

  return (
    <>
      {/* 透明 backdrop：菜单打开期间接管菜单外的全部窗口交互，
          任意按下/右键都关闭菜单（系统下拉菜单语义）。z-index 低于菜单，
          不带 data-tauri-drag-region，不会触发 drag.js 的窗口拖动。 */}
      <div
        className="character-menu-backdrop"
        onMouseDown={onClose}
        onContextMenu={(e) => {
          e.preventDefault();
          onClose();
        }}
      />
      <div
        ref={menuRef}
        className="character-menu"
        role="menu"
        tabIndex={-1}
        style={{ left: pos.x, top: pos.y, width, height }}
        aria-activedescendant={`menu-${MENU_ITEMS[focused].id}`}
        onKeyDown={handleKeyDown}
        onContextMenu={(e) => e.preventDefault()}
      >
        <span className="character-menu__label" aria-hidden>
          {t(MENU_ITEMS[focused].labelKey)}
        </span>
        {MENU_ITEMS.map((item, index) => (
          <button
            key={item.id}
            id={`menu-${item.id}`}
            type="button"
            role="menuitem"
            tabIndex={-1}
            aria-label={t(item.labelKey)}
            className={`character-menu__item${focused === index ? " character-menu__item--focused" : ""}`}
            style={radialPosition(index, MENU_ITEMS.length)}
            onMouseEnter={() => setFocused(index)}
            onClick={() => activate(item)}
          >
            <svg
              width="23"
              height="23"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              aria-hidden
            >
              <path d={item.icon} strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </button>
        ))}
      </div>
    </>
  );
}
