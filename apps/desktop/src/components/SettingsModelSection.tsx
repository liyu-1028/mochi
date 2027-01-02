/**
 * SettingsModelSection —— 精简版模型配置页。
 *
 * - 已配置模型以紧凑卡片呈现，去除重复厂商名与协议噪音；
 * - 试用模式仅在无真实模型或当前使用时作为卡片展示，否则收纳为底部轻量切换项；
 * - 添加/编辑走三步极简表单，保存后可直接设为默认模型。
 */
import { useCallback, useEffect, useState } from "react";
import { emit } from "@tauri-apps/api/event";
import {
  TRIAL_PROFILE_ID,
  configApi,
  type ModelProfileSummary,
  type ProviderPreset,
} from "../api/configClient";
import { useI18n } from "../i18n";
import { EVENT_PROVIDERS_CHANGED } from "../panelWindow";
import { ProviderForm } from "./ProviderForm";

function formatModelMeta(profile: ModelProfileSummary, presetName: string): string {
  const parts: string[] = [];
  if (presetName && presetName !== profile.displayName) {
    parts.push(presetName);
  }
  if (profile.model && profile.model !== profile.displayName) {
    parts.push(profile.model);
  }
  if (profile.maskedKey) {
    parts.push(`Key ${profile.maskedKey}`);
  }
  return parts.join(" · ") || profile.model;
}

export function SettingsModelSection() {
  const { t } = useI18n();
  const [profiles, setProfiles] = useState<ModelProfileSummary[]>([]);
  const [presets, setPresets] = useState<ProviderPreset[]>([]);
  const [defaultId, setDefaultId] = useState<string>(TRIAL_PROFILE_ID);
  const [showForm, setShowForm] = useState(false);
  const [editing, setEditing] = useState<ModelProfileSummary | null>(null);
  const [feedback, setFeedback] = useState<{ ok: boolean; text: string } | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    try {
      const [nextProfiles, nextPresets] = await Promise.all([
        configApi.listModelProfiles(),
        configApi.listModelPresets(),
      ]);
      setProfiles(nextProfiles);
      setPresets(nextPresets);
      setDefaultId(nextProfiles.find((profile) => profile.isDefault)?.id ?? TRIAL_PROFILE_ID);
    } catch {
      setFeedback({ ok: false, text: t("settings.feedbackUnreachable") });
    }
  }, [t]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  function closeForm() {
    setShowForm(false);
    setEditing(null);
  }

  async function handleSaved(profile: ModelProfileSummary, setAsDefault: boolean) {
    if (setAsDefault && !profile.isDefault) {
      await configApi.setDefaultModel(profile.id);
    }
    setFeedback({
      ok: true,
      text: t(
        editing
          ? "settings.updatedFeedback"
          : setAsDefault
            ? "settings.addedAndSwitchedFeedback"
            : "settings.addedFeedback",
        { name: profile.displayName },
      ),
    });
    closeForm();
    void emit(EVENT_PROVIDERS_CHANGED);
    await refresh();
  }

  async function handleTest(profile: ModelProfileSummary) {
    setBusyId(profile.id);
    setFeedback(null);
    try {
      const result = await configApi.testModel(profile.id);
      setFeedback({
        ok: result.ok,
        text: result.ok
          ? t("settings.testOk", { id: profile.displayName })
          : t("settings.testFail", {
              id: profile.displayName,
              hint: result.hint ?? t("settings.unknownReason"),
            }),
      });
    } catch (err) {
      setFeedback({
        ok: false,
        text: err instanceof Error ? err.message : t("settings.testError"),
      });
    } finally {
      setBusyId(null);
    }
  }

  async function handleSetDefault(id: string, label: string) {
    await configApi.setDefaultModel(id);
    setFeedback({ ok: true, text: t("settings.switchedFeedback", { id: label }) });
    await refresh();
  }

  async function handleDelete(profile: ModelProfileSummary) {
    const shared = profiles.filter((item) => item.connectionId === profile.connectionId);
    if (shared.length === 1) {
      await configApi.deleteModelConnection(profile.connectionId);
    } else {
      await configApi.deleteModelProfile(profile.id);
    }
    setFeedback({ ok: true, text: t("settings.deletedFeedback", { id: profile.displayName }) });
    void emit(EVENT_PROVIDERS_CHANGED);
    await refresh();
  }

  const showTrialAsCard = profiles.length === 0 || defaultId === TRIAL_PROFILE_ID;

  return (
    <div className="s-stack">
      <div className="model-toolbar">
        <p className="s-lead">{t("settings.modelSetupHint")}</p>
        {!showForm ? (
          <button
            type="button"
            className="btn btn--sm"
            disabled={presets.length === 0}
            onClick={() => {
              setEditing(null);
              setShowForm(true);
              setFeedback(null);
            }}
          >
            {t("settings.addProvider")}
          </button>
        ) : null}
      </div>

      {feedback ? (
        <p
          className={feedback.ok ? "settings__feedback" : "settings__error"}
          role={feedback.ok ? "status" : "alert"}
        >
          {feedback.text}
        </p>
      ) : null}

      {showForm ? (
        <ProviderForm
          key={editing?.id ?? "__create__"}
          presets={presets}
          profiles={profiles}
          initial={editing ?? undefined}
          showSetDefaultOption={profiles.length > 0}
          onSaved={handleSaved}
          onCancel={closeForm}
        />
      ) : null}

      <ul className="settings__list">
        {profiles.map((profile) => {
          const preset = presets.find((item) => item.id === profile.presetId);
          const meta = formatModelMeta(profile, preset?.displayName ?? profile.presetId);
          return (
            <li key={profile.id} className="settings__item">
              <div className="settings__item-main">
                <div className="settings__item-title">
                  <strong>{profile.displayName}</strong>
                  {profile.isDefault ? (
                    <span className="settings__tag">{t("settings.inUse")}</span>
                  ) : null}
                </div>
                <span className="settings__item-sub">{meta}</span>
              </div>
              <div className="settings__item-actions">
                {!profile.isDefault ? (
                  <button
                    type="button"
                    className="btn btn--ghost btn--sm"
                    onClick={() => void handleSetDefault(profile.id, profile.displayName)}
                  >
                    {t("settings.setDefault")}
                  </button>
                ) : null}
                <button
                  type="button"
                  className="btn btn--ghost btn--sm"
                  disabled={busyId === profile.id}
                  onClick={() => void handleTest(profile)}
                >
                  {busyId === profile.id ? t("settings.testing") : t("settings.test")}
                </button>
                <button
                  type="button"
                  className="btn btn--ghost btn--sm"
                  disabled={showForm || busyId === profile.id}
                  onClick={() => {
                    setEditing(profile);
                    setShowForm(true);
                    setFeedback(null);
                  }}
                >
                  {t("common.edit")}
                </button>
                <button
                  type="button"
                  className="btn btn--ghost btn--sm settings__danger"
                  onClick={() => void handleDelete(profile)}
                >
                  {t("common.delete")}
                </button>
              </div>
            </li>
          );
        })}

        {showTrialAsCard ? (
          <li className="settings__item">
            <div className="settings__item-main">
              <div className="settings__item-title">
                <strong>{t("settings.trialMode")}</strong>
                {defaultId === TRIAL_PROFILE_ID ? (
                  <span className="settings__tag">{t("settings.inUse")}</span>
                ) : null}
              </div>
              <span className="settings__item-sub">{t("settings.trialDesc")}</span>
            </div>
            {defaultId !== TRIAL_PROFILE_ID ? (
              <div className="settings__item-actions">
                <button
                  type="button"
                  className="btn btn--ghost btn--sm"
                  onClick={() => void handleSetDefault(TRIAL_PROFILE_ID, t("settings.trialMode"))}
                >
                  {t("settings.setDefault")}
                </button>
              </div>
            ) : null}
          </li>
        ) : null}
      </ul>

      {!showTrialAsCard ? (
        <div className="model-trial-link">
          <button
            type="button"
            className="model-form__adv-toggle"
            onClick={() => void handleSetDefault(TRIAL_PROFILE_ID, t("settings.trialMode"))}
          >
            {t("settings.switchToTrial")}
          </button>
        </div>
      ) : null}
    </div>
  );
}
