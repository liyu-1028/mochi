/**
 * SettingsGeneralSection —— 设置「通用」tab。
 *
 * 仅保留真实生效的设置项（已移除未接入运行时的自然待机、自主移动画框等死开关）：
 * - 基础：界面语言、省电模式；
 * - 陪伴互动：重逢打招呼、久坐与高强度工作关怀、深夜休息提醒；
 * - 专注免打扰：按当前平台展示真实生效的全屏/高速输入/会议静默开关（即时保存）；
 * - 数据与诊断：导出诊断包、导出设置、导入设置。
 */
import { useEffect, useRef, useState } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { exportDiagnostics, exportSettings, importSettings } from "../api/diagnosticsClient";
import { loadStagePrefs, saveStagePrefs, type StagePrefs } from "../character/stagePrefs";
import { useI18n } from "../i18n";
import type { Language } from "../i18n/strings";
import { useSettings } from "../store/settings";
import { SettingsGroup, SettingsToggleRow } from "./SettingsControls";

type FocusKey = "fullscreen" | "typing" | "meeting";

export function SettingsGeneralSection() {
  const { t } = useI18n();
  const language = useSettings((s) => s.language);
  const setLanguage = useSettings((s) => s.setLanguage);
  const powerSave = useSettings((s) => s.powerSave);
  const setPowerSave = useSettings((s) => s.setPowerSave);
  const autonomy = useSettings((s) => s.autonomy);
  const saveAutonomy = useSettings((s) => s.saveAutonomy);
  const hydrate = useSettings((s) => s.hydrate);

  const [stagePrefs, setStagePrefs] = useState<StagePrefs>(() => loadStagePrefs());
  const [platform, setPlatform] = useState("");
  const [focusBusy, setFocusBusy] = useState(false);
  const [focusError, setFocusError] = useState(false);
  const [feedback, setFeedback] = useState<{ key: string; detail?: string } | null>(null);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!isTauri()) return;
    void invoke<string>("focus_platform")
      .then(setPlatform)
      .catch(() => undefined);
  }, []);

  const isMac = platform === "macos";
  const isWindows = platform === "windows";
  const focusItems: FocusKey[] = isMac
    ? ["fullscreen", "typing", "meeting"]
    : isWindows
      ? ["fullscreen"]
      : [];

  const updateStagePref = (patch: Partial<StagePrefs>) => {
    setStagePrefs(saveStagePrefs(patch));
  };

  const toggleFocus = async (key: FocusKey, checked: boolean) => {
    setFocusBusy(true);
    setFocusError(false);
    const nextFullscreen = key === "fullscreen" ? checked : autonomy.fullscreen;
    const nextTyping = key === "typing" ? checked : autonomy.typing;
    const nextMeeting = key === "meeting" ? checked : autonomy.meeting;
    const anyFocusEnabled = nextFullscreen || nextTyping || nextMeeting;
    try {
      await saveAutonomy({
        ...autonomy,
        enabled: anyFocusEnabled,
        fullscreen: nextFullscreen,
        typing: nextTyping,
        meeting: nextMeeting,
      });
    } catch {
      setFocusError(true);
    } finally {
      setFocusBusy(false);
    }
  };

  const run = async (label: string, action: () => Promise<unknown>) => {
    setBusy(true);
    setFeedback(null);
    setFailed(false);
    try {
      const result = await action();
      setFeedback(result === null ? null : { key: label });
    } catch (err) {
      setFailed(true);
      const detail = err instanceof Error ? err.message : String(err);
      setFeedback(
        detail === "invalid-json"
          ? { key: "settings.invalidJson" }
          : detail === "settings-file-too-large"
            ? { key: "settings.fileTooLarge" }
            : { key: "settings.ioFailed", detail },
      );
    } finally {
      setBusy(false);
    }
  };

  const applyFile = async (file?: File) => {
    const result = await importSettings(file);
    if (result) await hydrate();
    return result;
  };

  return (
    <div className="s-stack">
      <SettingsGroup title={t("settings.groupBasics")}>
        <label className="s-row s-row--select">
          <span className="s-row__copy">
            <span className="s-row__label">{t("settings.language")}</span>
          </span>
          <select
            className="s-select"
            value={language}
            onChange={(e) => setLanguage(e.target.value as Language)}
            aria-label={t("settings.language")}
          >
            <option value="zh-CN">{t("settings.languageZh")}</option>
            <option value="en">{t("settings.languageEn")}</option>
          </select>
        </label>
        <SettingsToggleRow
          label={t("settings.powerSave")}
          hint={t("settings.powerSaveHint")}
          checked={powerSave}
          onChange={setPowerSave}
        />
      </SettingsGroup>

      <SettingsGroup title={t("settings.groupCompanion")}>
        <SettingsToggleRow
          label={t("settings.reunionGreeting")}
          hint={t("settings.reunionGreetingHint")}
          checked={stagePrefs.reunionGreetingEnabled}
          onChange={(checked) => updateStagePref({ reunionGreetingEnabled: checked })}
        />
        <SettingsToggleRow
          label={t("settings.workCare")}
          hint={t("settings.workCareHint")}
          checked={stagePrefs.workCareEnabled}
          onChange={(checked) => updateStagePref({ workCareEnabled: checked })}
        />
        <SettingsToggleRow
          label={t("settings.lateNightCare")}
          hint={t("settings.lateNightCareHint")}
          checked={stagePrefs.lateNightCareEnabled}
          onChange={(checked) => updateStagePref({ lateNightCareEnabled: checked })}
        />
      </SettingsGroup>

      {focusItems.length > 0 ? (
        <SettingsGroup title={t("settings.groupFocus")}>
          {focusItems.map((key) => (
            <SettingsToggleRow
              key={key}
              label={t(`autonomy.${key}`)}
              hint={t(isWindows ? "autonomy.windowsHint" : `autonomy.${key}Hint`)}
              checked={autonomy.enabled && autonomy[key]}
              disabled={focusBusy}
              onChange={(checked) => void toggleFocus(key, checked)}
            />
          ))}
          {focusError ? (
            <div className="s-row">
              <p className="settings__error" role="alert">
                {t("settings.focusSaveFailed")}
              </p>
            </div>
          ) : null}
        </SettingsGroup>
      ) : null}

      <SettingsGroup title={t("settings.groupData")}>
        <div className="s-row s-row--actions">
          <div className="s-btn-row">
            <button
              className="btn btn--ghost"
              disabled={busy}
              type="button"
              onClick={() => void run("settings.diagDone", exportDiagnostics)}
            >
              {t("settings.exportDiagnostics")}
            </button>
            <button
              className="btn btn--ghost"
              disabled={busy}
              type="button"
              onClick={() => void run("settings.exportDone", exportSettings)}
            >
              {t("settings.exportSettings")}
            </button>
            <button
              className="btn btn--ghost"
              type="button"
              disabled={busy}
              onClick={() =>
                isTauri()
                  ? void run("settings.importDone", () => applyFile())
                  : fileInput.current?.click()
              }
            >
              {t("settings.importSettings")}
            </button>
            <input
              ref={fileInput}
              type="file"
              accept=".json,application/json"
              hidden
              aria-label={t("settings.importSettings")}
              onChange={(event) => {
                const file = event.target.files?.[0];
                event.target.value = "";
                if (file) void run("settings.importDone", () => applyFile(file));
              }}
            />
          </div>
          {feedback !== null ? (
            <p
              className={failed ? "settings__error" : "settings__feedback"}
              role={failed ? "alert" : "status"}
            >
              {t(feedback.key)}
              {feedback.detail ? `：${feedback.detail}` : ""}
            </p>
          ) : null}
          <p className="s-note">{t("settings.backupHint")}</p>
        </div>
      </SettingsGroup>
    </div>
  );
}
