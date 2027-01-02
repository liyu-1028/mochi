/**
 * CharacterMenu —— 右键 Mochi 的列表式上下文菜单（M1-CTX）。
 *
 * webview 自绘（非 Tauri 原生菜单）：与方案 B 瓷白磨砂漫画气泡视觉统一，零 Rust 改动；
 * 系统托盘（S2）走原生，两套职责分离。
 *
 * 交互：光标处弹出（clamp 到窗口内）、点外部/Esc/选中即关、↑↓/Home/End+Enter 键盘可达。
 *
 * 点外部关闭走透明 backdrop（菜单下方铺满窗口的隐形层）：菜单打开期间
 * 窗口交互被它接管，点谁都是「先关菜单」，与系统下拉菜单语义一致。
 * backdrop 之上再叠 window 捕获监听 + blur + hasFocus 轮询兜底。
 */
import { Fragment, useEffect, useRef, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { invoke } from "@tauri-apps/api/core";
import { useI18n } from "../i18n";

export type MenuItemId = "history" | "memory" | "skins" | "settings";

type MenuEntry = {
  id: MenuItemId | "devtools";
  icon: string;
  labelKey: string;
  /** 是否在该条目上方显示分组细线（用于区隔开发期诊断项） */
  dividerBefore?: boolean;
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
    dividerBefore: true,
    action: () => {
      if (!("__TAURI_INTERNALS__" in window)) return;
      void invoke("plugin:webview|internal_toggle_devtools").catch((err) =>
        console.error("[mochi] devtools 切换失败：", err),
      );
    },
  });
}

export const MENU_WIDTH = 164;
export const MENU_ITEM_HEIGHT = 34;
/** 对应 styles.css .character-menu 的 padding: 6px（上下合计 12px）与 border: 1px（上下合计 2px） */
const MENU_PADDING_Y = 12;
const MENU_BORDER_Y = 2;
/** 对应 styles.css .character-menu__divider 的 height: 1px + margin: 4px 0 */
const MENU_DIVIDER_HEIGHT = 9;

/** 列表菜单像素尺寸（clamp 定位估算用，与 CSS 列表高度一致）。 */
export function getMenuSize(
  winW = Infinity,
  winH = Infinity,
  itemCount = MENU_ITEMS.length,
  dividerCount = MENU_ITEMS.filter((item) => item.dividerBefore).length,
) {
  const naturalH =
    itemCount * MENU_ITEM_HEIGHT +
    MENU_PADDING_Y +
    MENU_BORDER_Y +
    dividerCount * MENU_DIVIDER_HEIGHT;
  return {
    width: Math.max(0, Math.min(MENU_WIDTH, winW - 16)),
    height: Math.max(0, Math.min(naturalH, winH - 16)),
  };
}

export const MENU_HEIGHT = getMenuSize(Infinity, Infinity).height;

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

export function CharacterMenu({ x, y, onSelect, onClose }: CharacterMenuProps) {
  const { t } = useI18n();
  const [focused, setFocused] = useState(0);
  const menuRef = useRef<HTMLDivElement>(null);

  const winW = window.innerWidth;
  const winH = window.innerHeight;
  const { width, height } = getMenuSize(winW, winH);
  // 贴近右键光标点展开，靠边时自动收回窗口内
  const pos = clampMenuPosition(x, y, width, height, winW, winH);

  // 打开菜单时主动让窗口取焦（macOS 右键不会自动让窗口成为 key window）
  useEffect(() => {
    if ("__TAURI_INTERNALS__" in window) {
      getCurrentWindow()
        .setFocus()
        .catch(() => {
          /* 取焦失败仅退化回原行为，下方轮询兜底 */
        });
    }
  }, []);

  // 焦点流失轮询兜底：blur 偶发不触发时通过 hasFocus() 的「有→无」跳变关闭
  useEffect(() => {
    let hadFocus = document.hasFocus();
    const timer = setInterval(() => {
      const hasFocus = document.hasFocus();
      if (hadFocus && !hasFocus) onClose();
      hadFocus = hasFocus;
    }, 400);
    return () => clearInterval(timer);
  }, [onClose]);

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
      case "Tab":
        e.preventDefault();
        onClose();
        break;
      case "ArrowDown":
        e.preventDefault();
        setFocused((i) => (i + 1) % MENU_ITEMS.length);
        break;
      case "ArrowUp":
        e.preventDefault();
        setFocused((i) => (i - 1 + MENU_ITEMS.length) % MENU_ITEMS.length);
        break;
      case "Home":
        e.preventDefault();
        setFocused(0);
        break;
      case "End":
        e.preventDefault();
        setFocused(MENU_ITEMS.length - 1);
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
        style={{ left: pos.x, top: pos.y, width }}
        aria-activedescendant={`menu-${MENU_ITEMS[focused].id}`}
        onKeyDown={handleKeyDown}
        onContextMenu={(e) => e.preventDefault()}
      >
        {MENU_ITEMS.map((item, index) => (
          <Fragment key={item.id}>
            {item.dividerBefore ? (
              <div className="character-menu__divider" role="separator" />
            ) : null}
            <button
              id={`menu-${item.id}`}
              type="button"
              role="menuitem"
              tabIndex={-1}
              className={`character-menu__item${focused === index ? " character-menu__item--focused" : ""}`}
              onMouseEnter={() => setFocused(index)}
              onClick={() => activate(item)}
            >
              <svg
                className="character-menu__icon"
                width="16"
                height="16"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                aria-hidden
              >
                <path
                  d={item.icon}
                  strokeWidth="1.8"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
              <span className="character-menu__text">{t(item.labelKey)}</span>
            </button>
          </Fragment>
        ))}
      </div>
    </>
  );
}
