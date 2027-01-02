/**
 * SettingsPanel —— 桌面端设置中心（左右分栏原生工作台形态）。
 *
 * 五个真实可用分组（无空壳占位、无未实现死开关）：
 * - 通用：界面语言、省电模式、陪伴互动、专注免打扰、数据与诊断；
 * - 模型：模型配置与连接管理；
 * - 角色：三维对话人格、内在性格倾向滑块、神态视觉补偿与回复长度上限；
 * - 语音：百炼语音引擎、播报控制与轻量非语言微声；
 * - 隐私：本机感知能力授权与数据去向说明。
 */
import { useState, type ReactNode } from "react";
import { useI18n } from "../i18n";
import { AppVersion } from "./AppVersion";
import { SettingsCharacterSection } from "./SettingsCharacterSection";
import { SettingsGeneralSection } from "./SettingsGeneralSection";
import { SettingsModelSection } from "./SettingsModelSection";
import { SettingsPrivacySection } from "./SettingsPrivacySection";
import { SettingsVoiceSection } from "./SettingsVoiceSection";

interface SettingsPanelProps {
  onClose: () => void;
}

export type SettingsTabId = "general" | "model" | "character" | "voice" | "privacy";

interface TabDef {
  id: SettingsTabId;
  labelKey: string;
  icon: ReactNode;
}

const iconProps = {
  width: 16,
  height: 16,
  viewBox: "0 0 24 24",
  fill: "none",
  stroke: "currentColor",
  strokeWidth: 1.75,
  strokeLinecap: "round" as const,
  strokeLinejoin: "round" as const,
  "aria-hidden": true as const,
};

const TABS: ReadonlyArray<TabDef> = [
  {
    id: "general",
    labelKey: "settings.sectionGeneral",
    icon: (
      <svg {...iconProps}>
        <line x1="4" y1="7" x2="20" y2="7" />
        <circle cx="9" cy="7" r="2.2" fill="currentColor" stroke="none" />
        <line x1="4" y1="17" x2="20" y2="17" />
        <circle cx="15" cy="17" r="2.2" fill="currentColor" stroke="none" />
      </svg>
    ),
  },
  {
    id: "model",
    labelKey: "settings.sectionModel",
    icon: (
      <svg {...iconProps}>
        <rect x="4" y="4" width="16" height="16" rx="3" />
        <rect x="9" y="9" width="6" height="6" rx="1" />
        <path d="M9 1v3M15 1v3M9 20v3M15 20v3M1 9h3M1 15h3M20 9h3M20 15h3" />
      </svg>
    ),
  },
  {
    id: "character",
    labelKey: "settings.sectionCharacter",
    icon: (
      <svg {...iconProps}>
        <circle cx="12" cy="8.5" r="4" />
        <path d="M4.5 20a7.5 7.5 0 0 1 15 0" />
      </svg>
    ),
  },
  {
    id: "voice",
    labelKey: "settings.sectionVoice",
    icon: (
      <svg {...iconProps}>
        <polygon points="11 5 6 9 3 9 3 15 6 15 11 19 11 5" />
        <path d="M15.5 8.5a5 5 0 0 1 0 7" />
        <path d="M18.5 5.5a9 9 0 0 1 0 13" />
      </svg>
    ),
  },
  {
    id: "privacy",
    labelKey: "settings.sectionPrivacy",
    icon: (
      <svg {...iconProps}>
        <path d="M12 3 5 6v5.5c0 4.5 3 8.1 7 9.5 4-1.4 7-5 7-9.5V6l-7-3Z" />
        <path d="m9.5 12 1.8 1.8 3.5-3.6" />
      </svg>
    ),
  },
];

function initialTabFromUrl(): SettingsTabId {
  if (typeof window === "undefined") return "general";
  const raw = new URLSearchParams(window.location.search).get("tab");
  if (raw && TABS.some((item) => item.id === raw)) return raw as SettingsTabId;
  return "general";
}

export function SettingsPanel({ onClose }: SettingsPanelProps) {
  const { t } = useI18n();
  const [tab, setTab] = useState<SettingsTabId>(initialTabFromUrl);
  const activeTab = TABS.find((item) => item.id === tab) ?? TABS[0];

  return (
    <div className="settings-overlay" onClick={onClose}>
      <div
        className="settings settings--tabbed"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-label={t("settings.title")}
      >
        <aside className="settings__sidebar">
          <div className="settings__brand" data-tauri-drag-region>
            <h2>{t("settings.title")}</h2>
          </div>

          <nav className="settings__nav" aria-label={t("settings.title")}>
            {TABS.map(({ id, labelKey, icon }) => (
              <button
                key={id}
                type="button"
                className={`settings__nav-item${tab === id ? " settings__nav-item--active" : ""}`}
                aria-current={tab === id ? "page" : undefined}
                onClick={() => setTab(id)}
              >
                <span className="settings__nav-icon">{icon}</span>
                <span>{t(labelKey)}</span>
              </button>
            ))}
          </nav>

          <AppVersion />
        </aside>

        <div className="settings__main">
          <header className="settings__header settings__header--pane" data-tauri-drag-region>
            <h3>{t(activeTab.labelKey)}</h3>
            <button
              type="button"
              className="settings__close"
              onClick={onClose}
              aria-label={t("common.close")}
            >
              <svg
                width="15"
                height="15"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                aria-hidden="true"
              >
                <path d="M18 6 6 18M6 6l12 12" />
              </svg>
            </button>
          </header>

          <div className="settings__content">
            {tab === "general" ? <SettingsGeneralSection /> : null}
            {tab === "model" ? <SettingsModelSection /> : null}
            {tab === "character" ? <SettingsCharacterSection /> : null}
            {tab === "voice" ? <SettingsVoiceSection /> : null}
            {tab === "privacy" ? <SettingsPrivacySection /> : null}
          </div>
        </div>
      </div>
    </div>
  );
}
