/**
 * SettingsVoiceSection —— 设置「语音」tab（云端语音播报 + 非语言微声）。
 *
 * - 语音引擎：百炼连接状态 / 录入或复用连接 / 测试 / 解绑；
 * - 语音播报：输出开关、静音、音色、音量、语速、试听；
 * - 非语言微声：翻书、轻哼、叹气等陪伴微声开关。
 */
import { useEffect, useState, type ReactNode } from "react";
import { configApi, type VoiceConnectionStatus, type VoiceSettings } from "../api/configClient";
import { ttsApi, type TtsVoiceOption } from "../api/ttsClient";
import { loadStagePrefs, saveStagePrefs } from "../character/stagePrefs";
import { broadcastLifeformPrefs } from "../hooks/useLifeformPrefs";
import { speakText } from "../hooks/useTTS";
import { useI18n } from "../i18n";
import { notifyVoiceChanged, voiceEvents } from "../store/voiceEvents";
import { SettingsGroup, SettingsSliderRow, SettingsToggleRow } from "./SettingsControls";

/** setup 请求参数：复用连接优先，其次新 Key；两者皆空返回 null（按钮禁用兜底）。 */
export function buildSetupInput(
  apiKey: string,
  reuseId: string,
): { apiKey: string } | { reuseConnectionId: string } | null {
  if (reuseId) return { reuseConnectionId: reuseId };
  if (apiKey) return { apiKey };
  return null;
}

/** 音色目录按品类 optgroup 分组渲染；无 category 的平铺（默认兜底项也走这里）。 */
export function renderVoiceOptions(
  options: TtsVoiceOption[],
  t: (key: string) => string,
): ReactNode[] {
  const groups = new Map<string, TtsVoiceOption[]>();
  const plain: TtsVoiceOption[] = [];
  for (const v of options) {
    if (v.category) groups.set(v.category, [...(groups.get(v.category) ?? []), v]);
    else plain.push(v);
  }
  const renderOption = (v: TtsVoiceOption) => (
    <option key={v.id} value={v.id}>
      {`${v.name}${v.lang && v.lang !== "zh-CN" ? `（${v.lang}）` : ""}`}
    </option>
  );
  return [
    ...[...groups.entries()].map(([category, items]) => (
      <optgroup key={category} label={t(`voice.category.${category}`)}>
        {items.map(renderOption)}
      </optgroup>
    )),
    ...plain.map(renderOption),
  ];
}

export function SettingsVoiceSection() {
  const { t } = useI18n();
  const [voice, setVoice] = useState<VoiceSettings | null>(null);
  const [voices, setVoices] = useState<TtsVoiceOption[]>([]);
  const [status, setStatus] = useState<VoiceConnectionStatus | null>(null);
  const [apiKey, setApiKey] = useState("");
  const [reuseId, setReuseId] = useState("");
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ ok: boolean; text: string } | null>(null);
  const [microAudioEnabled, setMicroAudioEnabled] = useState(
    () => loadStagePrefs().microAudioEnabled,
  );

  const reload = () => {
    configApi
      .getVoice()
      .then(setVoice)
      .catch(() => {});
    ttsApi
      .voices()
      .then((v) => setVoices(v.voices))
      .catch(() => {});
    configApi
      .voiceStatus()
      .then(setStatus)
      .catch(() => {});
  };
  useEffect(() => {
    reload();
    voiceEvents.addEventListener("voice-changed", reload);
    return () => voiceEvents.removeEventListener("voice-changed", reload);
  }, []);

  async function update(patch: Partial<VoiceSettings>) {
    if (!voice) return;
    const next = { ...voice, ...patch };
    setVoice(next);
    try {
      const saved = await configApi.putVoice(patch);
      setVoice(saved);
      notifyVoiceChanged();
    } catch {
      configApi
        .getVoice()
        .then(setVoice)
        .catch(() => {});
    }
  }

  async function setupConnection() {
    setBusy(true);
    setFeedback(null);
    try {
      const input = buildSetupInput(apiKey, reuseId);
      if (!input) return;
      const result = await configApi.setupVoiceConnection(input);
      if (result.ok) {
        setFeedback({ ok: true, text: t("voice.setupOk") });
        setApiKey("");
        reload();
        notifyVoiceChanged();
      } else {
        setFeedback({ ok: false, text: t("voice.setupFail") });
      }
    } catch {
      setFeedback({ ok: false, text: t("voice.setupFail") });
    } finally {
      setBusy(false);
    }
  }

  async function testConnection() {
    setBusy(true);
    setFeedback(null);
    try {
      const outcome = await speakText(t("voice.testText"));
      setFeedback({
        ok: outcome === "played",
        text: t(outcome === "played" ? "voice.setupOk" : "voice.setupFail"),
      });
    } catch {
      setFeedback({ ok: false, text: t("voice.setupFail") });
    } finally {
      setBusy(false);
    }
  }

  const handleMicroAudio = (checked: boolean) => {
    setMicroAudioEnabled(checked);
    saveStagePrefs({ microAudioEnabled: checked });
    broadcastLifeformPrefs({ microAudioEnabled: checked });
  };

  if (!voice) return null;

  return (
    <div className="s-stack">
      <SettingsGroup title={t("voice.engine")}>
        {status?.configured ? (
          <div className="s-row s-row--engine">
            <div className="s-row__copy">
              <span className="s-row__label">
                {status.displayName?.startsWith("百炼")
                  ? status.displayName
                  : `百炼${status.displayName ? ` · ${status.displayName}` : ""}`}
              </span>
              {status.maskedKey ? (
                <span className="s-row__hint">Key {status.maskedKey}</span>
              ) : null}
            </div>
            <div className="settings__item-actions">
              <button
                type="button"
                className="btn btn--ghost btn--sm"
                disabled={busy}
                onClick={() => void testConnection()}
              >
                {t("voice.testConnection")}
              </button>
              <button
                type="button"
                className="btn btn--ghost btn--sm settings__danger"
                onClick={() => {
                  void update({ connectionId: null, ttsEnabled: false });
                  reload();
                }}
              >
                {t("voice.unbind")}
              </button>
            </div>
          </div>
        ) : (
          <div className="s-row s-row--stack">
            <p className="s-note">{t("voice.unconfiguredHint")}</p>
            <label className="settings__field">
              <span>{t("voice.apiKeyLabel")}</span>
              <input
                type="password"
                value={apiKey}
                placeholder={t("voice.apiKeyPlaceholder")}
                onChange={(e) => setApiKey(e.target.value)}
                aria-label={t("voice.apiKeyLabel")}
              />
            </label>
            {(status?.reusable.length ?? 0) > 0 ? (
              <label className="settings__field">
                <span>{t("voice.useExistingConnection")}</span>
                <select
                  value={reuseId}
                  onChange={(e) => setReuseId(e.target.value)}
                  aria-label={t("voice.useExistingConnection")}
                >
                  <option value="">—</option>
                  {status?.reusable.map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.displayName} · {r.maskedKey}
                    </option>
                  ))}
                </select>
              </label>
            ) : null}
            <div className="settings__actions">
              <button
                type="button"
                className="btn"
                disabled={busy || (!reuseId && !apiKey)}
                onClick={() => void setupConnection()}
              >
                {busy ? t("voice.setupTesting") : t("voice.setupButton")}
              </button>
            </div>
          </div>
        )}
        {feedback ? (
          <div className="s-row">
            <p
              className={feedback.ok ? "settings__feedback" : "settings__error"}
              role={feedback.ok ? "status" : "alert"}
            >
              {feedback.text}
            </p>
          </div>
        ) : null}
      </SettingsGroup>

      <SettingsGroup title={t("settings.groupVoicePlayback")}>
        <SettingsToggleRow
          label={t("voice.enabled")}
          checked={voice.ttsEnabled}
          onChange={(checked) => void update({ ttsEnabled: checked })}
        />
        <SettingsToggleRow
          label={t("voice.muted")}
          checked={voice.muted}
          onChange={(checked) => void update({ muted: checked })}
        />
        <label className="s-row s-row--select">
          <span className="s-row__copy">
            <span className="s-row__label">{t("voice.voice")}</span>
          </span>
          <select
            className="s-select"
            value={voice.voiceId}
            onChange={(e) => void update({ voiceId: e.target.value })}
            aria-label={t("voice.voice")}
          >
            {renderVoiceOptions(
              voices.length > 0
                ? voices
                : [{ id: voice.voiceId, name: voice.voiceId, lang: "", gender: "" }],
              t,
            )}
          </select>
        </label>
        <SettingsSliderRow
          label={t("voice.volume")}
          valueText={`${Math.round(voice.volume * 100)}%`}
          min={0}
          max={1}
          step={0.05}
          value={voice.volume}
          onChange={(v) => void update({ volume: v })}
        />
        <SettingsSliderRow
          label={t("voice.rate")}
          valueText={`${voice.rate.toFixed(1)}×`}
          min={0.5}
          max={2}
          step={0.1}
          value={voice.rate}
          onChange={(v) => void update({ rate: v })}
        />
        <div className="s-row s-row--actions">
          <div className="s-btn-row">
            <button
              type="button"
              className="btn btn--ghost"
              onClick={() =>
                void speakText(t("voice.testText"), { voiceId: voice.voiceId, rate: voice.rate })
              }
            >
              {t("voice.test")}
            </button>
          </div>
          <p className="s-note">{t("voice.asrHint")}</p>
          <p className="s-note">{t("voice.hint")}</p>
        </div>
      </SettingsGroup>

      <SettingsGroup title={t("settings.groupMicroAudio")}>
        <SettingsToggleRow
          label={t("settings.microAudio")}
          hint={t("settings.microAudioHint")}
          checked={microAudioEnabled}
          onChange={handleMicroAudio}
        />
      </SettingsGroup>
    </div>
  );
}
