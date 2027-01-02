/**
 * SettingsPrivacySection —— 设置「隐私」tab（替代原空壳 SettingsPlaceholder）。
 *
 * 承载所有真实已实现的本机感知权限开关与数据去向说明：
 * - 本机感知授权：光标轨迹 / 系统空闲 / 前台应用类别 / 键鼠聚合活跃度 / 外部音频检测；
 * - 隐私与数据去向：安全输入保护、系统钥匙串隔离、本机数据库存储说明。
 */
import type { PerceptionPermissions } from "../api/selfStateClient";
import { useLifeformState } from "../hooks/useLifeformPrefs";
import { useI18n } from "../i18n";
import { SettingsGroup, SettingsToggleRow } from "./SettingsControls";

const PERMISSION_ITEMS: ReadonlyArray<{
  key: keyof PerceptionPermissions;
  labelKey: string;
  hintKey: string;
}> = [
  {
    key: "cursorMotion",
    labelKey: "settings.permCursorMotion",
    hintKey: "settings.permCursorMotionHint",
  },
  {
    key: "systemIdle",
    labelKey: "settings.permSystemIdle",
    hintKey: "settings.permSystemIdleHint",
  },
  {
    key: "windowCategory",
    labelKey: "settings.permWindowCategory",
    hintKey: "settings.permWindowCategoryHint",
  },
  {
    key: "inputRate",
    labelKey: "settings.permInputRate",
    hintKey: "settings.permInputRateHint",
  },
  {
    key: "audioPlayback",
    labelKey: "settings.permAudioPlayback",
    hintKey: "settings.permAudioPlaybackHint",
  },
];

export function SettingsPrivacySection() {
  const { t } = useI18n();
  const { state, loaded, caps, togglePermission } = useLifeformState();
  const supportedItems = PERMISSION_ITEMS.filter(({ key }) => caps[key]);

  return (
    <div className="s-stack">
      {supportedItems.length > 0 ? (
        <SettingsGroup title={t("settings.groupPerception")}>
          {supportedItems.map(({ key, labelKey, hintKey }) => (
            <SettingsToggleRow
              key={key}
              label={t(labelKey)}
              hint={t(hintKey)}
              checked={state.permissions[key]}
              disabled={!loaded}
              onChange={(checked) => togglePermission(key, checked)}
            />
          ))}
        </SettingsGroup>
      ) : null}

      <SettingsGroup title={t("settings.groupPrivacySummary")}>
        <div className="s-row s-row--info">
          <span className="s-row__label">{t("settings.privacyLocalTitle")}</span>
          <span className="s-row__hint">{t("settings.privacyLocalDesc")}</span>
        </div>
        <div className="s-row s-row--info">
          <span className="s-row__label">{t("settings.privacyKeysTitle")}</span>
          <span className="s-row__hint">{t("settings.privacyKeysDesc")}</span>
        </div>
        <div className="s-row s-row--info">
          <span className="s-row__label">{t("settings.privacyDataTitle")}</span>
          <span className="s-row__hint">{t("settings.privacyDataDesc")}</span>
        </div>
      </SettingsGroup>
    </div>
  );
}
