/**
 * 极简三步模型配置表单：选厂商 → 选/填模型 → 填 API Key → 测试并保存。
 *
 * 协议、端点、显示名称、上下文窗口全部由服务端目录自动匹配并折叠进「高级设置」；
 * 同厂商已有带 Key 连接时，才自动提供「复用已有 Key」选项，不展示无关连接噪音。
 */
import { useMemo, useState, type FormEvent } from "react";
import {
  configApi,
  type ModelConfigureInput,
  type ModelProfileSummary,
  type ProviderPreset,
  type WireProtocol,
} from "../api/configClient";
import { useI18n } from "../i18n";

interface ProviderFormProps {
  presets: ProviderPreset[];
  profiles: ModelProfileSummary[];
  initial?: ModelProfileSummary;
  showSetDefaultOption?: boolean;
  onSaved: (profile: ModelProfileSummary, setAsDefault: boolean) => Promise<void> | void;
  onCancel: () => void;
}

export function safeId(value: string, fallback: string): string {
  const normalized = value
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
  return normalized || fallback;
}

export function uniqueId(seed: string, used: Set<string>, current?: string): string {
  const base = safeId(seed, "model");
  if (base === current || !used.has(base)) return base;
  for (let index = 2; ; index += 1) {
    const candidate = `${base}-${index}`;
    if (candidate === current || !used.has(candidate)) return candidate;
  }
}

export function ProviderForm({
  presets,
  profiles,
  initial,
  showSetDefaultOption = false,
  onSaved,
  onCancel,
}: ProviderFormProps) {
  const { t } = useI18n();
  const isEdit = initial !== undefined;
  const initialPreset = presets.find((preset) => preset.id === initial?.presetId) ?? presets[0];

  const [presetId, setPresetId] = useState(initialPreset?.id ?? "deepseek");
  const [protocol, setProtocol] = useState<WireProtocol>(
    initial?.protocol ?? initialPreset?.recommendedProtocol ?? "openai_chat",
  );
  const [model, setModel] = useState(initial?.model ?? initialPreset?.suggestedModels?.[0] ?? "");
  const [profileName, setProfileName] = useState(initial?.displayName ?? "");
  const [apiKey, setApiKey] = useState("");
  const [baseUrl, setBaseUrl] = useState(initial?.baseUrl ?? "");
  const [contextWindow, setContextWindow] = useState(
    initial?.contextWindow ? String(initial.contextWindow) : "",
  );
  const [advanced, setAdvanced] = useState(initial?.presetId === "custom");
  const [setAsDefault, setSetAsDefault] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // 仅收集“与当前厂商一致且已存有 Key”的连接，便于同厂商多模型共享密钥
  const matchingKeyedConnections = useMemo(() => {
    const byId = new Map<string, ModelProfileSummary>();
    for (const profile of profiles) {
      if (profile.presetId === presetId && profile.maskedKey) {
        byId.set(profile.connectionId, profile);
      }
    }
    return [...byId.values()];
  }, [profiles, presetId]);

  const [reuseConnectionId, setReuseConnectionId] = useState<string>(() => {
    if (isEdit) return "";
    const first = profiles.find(
      (p) => p.presetId === (initialPreset?.id ?? "deepseek") && Boolean(p.maskedKey),
    );
    return first?.connectionId ?? "";
  });

  const selectedPreset = presets.find((preset) => preset.id === presetId) ?? presets[0];
  const needsKey = selectedPreset?.authKind === "api_key";
  const reusedConnection =
    !isEdit && needsKey
      ? matchingKeyedConnections.find((item) => item.connectionId === reuseConnectionId)
      : undefined;
  const endpoint = baseUrl || selectedPreset?.defaultEndpoints[protocol] || "";
  const suggestedModels = selectedPreset?.suggestedModels ?? [];

  function selectPreset(nextId: string) {
    const next = presets.find((preset) => preset.id === nextId);
    if (!next) return;
    const prevSuggested = selectedPreset?.suggestedModels ?? [];
    setPresetId(next.id);
    setProtocol(next.recommendedProtocol);
    setBaseUrl(next.defaultEndpoints[next.recommendedProtocol] ?? "");
    setAdvanced(next.id === "custom");
    setError(null);
    // 若用户尚未手填自定义模型名，自动切到新厂商的推荐模型
    if (!model.trim() || prevSuggested.includes(model.trim())) {
      setModel(next.suggestedModels?.[0] ?? "");
    }
    const match = profiles.find((p) => p.presetId === next.id && Boolean(p.maskedKey));
    setReuseConnectionId(match?.connectionId ?? "");
  }

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    setError(null);
    if (!selectedPreset) {
      setError(t("providerForm.errPreset"));
      return;
    }
    if (!model.trim()) {
      setError(t("providerForm.errModel"));
      return;
    }
    if (!reusedConnection && needsKey && !apiKey.trim() && !initial?.maskedKey) {
      setError(t("providerForm.errApiKey"));
      return;
    }
    if (selectedPreset.id === "custom" && !endpoint.trim()) {
      setError(t("providerForm.errBaseUrl"));
      return;
    }

    const usedProfiles = new Set(profiles.map((item) => item.id));
    const usedConnections = new Set(profiles.map((item) => item.connectionId));
    const finalProfileId = initial?.id ?? uniqueId(`${selectedPreset.id}-${model}`, usedProfiles);
    const finalConnectionId =
      initial?.connectionId ??
      reusedConnection?.connectionId ??
      uniqueId(selectedPreset.id, usedConnections);
    const body: ModelConfigureInput = {
      profileId: finalProfileId,
      connectionId: finalConnectionId,
      presetId: selectedPreset.id,
      connectionName: reusedConnection?.connectionName ?? selectedPreset.displayName,
      profileName: profileName.trim() || model.trim(),
      protocol,
      model: model.trim(),
      baseUrl: endpoint.trim() || undefined,
      apiKey: reusedConnection && !isEdit ? undefined : apiKey.trim() || undefined,
      contextWindow: contextWindow ? Number(contextWindow) : undefined,
    };

    setBusy(true);
    try {
      const result = await configApi.configureModel(body);
      if (!result.ok || !result.profile) {
        setError(result.hint ?? t("settings.unknownReason"));
        return;
      }
      await onSaved(result.profile, !isEdit && showSetDefaultOption && setAsDefault);
    } catch (err) {
      setError(err instanceof Error ? err.message : t("providerForm.errSave"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="settings__form" onSubmit={handleSubmit}>
      <div className="model-form__head">
        <h4>{t(isEdit ? "providerForm.editTitle" : "providerForm.addTitle")}</h4>
      </div>

      <label className="settings__field">
        <span>{t("providerForm.provider")}</span>
        <select
          value={selectedPreset?.id}
          onChange={(event) => selectPreset(event.target.value)}
          disabled={isEdit}
        >
          {presets.map((preset) => (
            <option key={preset.id} value={preset.id}>
              {preset.displayName}
            </option>
          ))}
        </select>
        {selectedPreset ? <small>{selectedPreset.description}</small> : null}
      </label>

      <div className="settings__field">
        <label className="settings__field">
          <span>{t("providerForm.model")}</span>
          <input
            value={model}
            onChange={(event) => setModel(event.target.value)}
            placeholder={selectedPreset?.modelPlaceholder}
            autoFocus={!isEdit}
          />
        </label>
        {suggestedModels.length > 0 ? (
          <div className="model-chips" role="group" aria-label={t("providerForm.quickPick")}>
            {suggestedModels.map((candidate) => {
              const active = model.trim() === candidate;
              return (
                <button
                  key={candidate}
                  type="button"
                  className={`model-chip${active ? " model-chip--active" : ""}`}
                  onClick={() => setModel(candidate)}
                >
                  {candidate}
                </button>
              );
            })}
          </div>
        ) : null}
      </div>

      {!isEdit && needsKey && matchingKeyedConnections.length > 0 ? (
        <label className="model-form__check">
          <input
            type="checkbox"
            checked={Boolean(reusedConnection)}
            onChange={(event) =>
              setReuseConnectionId(
                event.target.checked ? (matchingKeyedConnections[0]?.connectionId ?? "") : "",
              )
            }
          />
          <span>
            {t("providerForm.reuseSameKey", {
              name: matchingKeyedConnections[0].connectionName,
              key: matchingKeyedConnections[0].maskedKey ?? "",
            })}
          </span>
        </label>
      ) : null}

      {needsKey && (!reusedConnection || isEdit) ? (
        <label className="settings__field">
          <span>{t("providerForm.apiKey")}</span>
          <input
            type="password"
            value={apiKey}
            onChange={(event) => setApiKey(event.target.value)}
            placeholder={isEdit ? t("providerForm.apiKeyEditPlaceholder") : "sk-..."}
            autoComplete="off"
          />
        </label>
      ) : null}

      {!isEdit && showSetDefaultOption ? (
        <label className="model-form__check">
          <input
            type="checkbox"
            checked={setAsDefault}
            onChange={(event) => setSetAsDefault(event.target.checked)}
          />
          <span>{t("providerForm.setDefaultAfterSave")}</span>
        </label>
      ) : null}

      <div>
        <button
          type="button"
          className="model-form__adv-toggle"
          onClick={() => setAdvanced((value) => !value)}
        >
          {advanced ? t("providerForm.hideAdvanced") : t("providerForm.showAdvanced")}
        </button>
      </div>

      {advanced ? (
        <div className="model-form__advanced">
          <label className="settings__field">
            <span>{t("providerForm.profileName")}</span>
            <input
              value={profileName}
              onChange={(event) => setProfileName(event.target.value)}
              placeholder={model || t("providerForm.profileNamePlaceholder")}
            />
          </label>
          {(selectedPreset?.protocols.length ?? 0) > 1 ? (
            <label className="settings__field">
              <span>{t("providerForm.protocol")}</span>
              <select
                value={protocol}
                onChange={(event) => {
                  const next = event.target.value as WireProtocol;
                  setProtocol(next);
                  setBaseUrl(selectedPreset?.defaultEndpoints[next] ?? "");
                }}
              >
                {selectedPreset?.protocols.map((item) => (
                  <option key={item} value={item}>
                    {t(`providerForm.protocol.${item}`)}
                  </option>
                ))}
              </select>
            </label>
          ) : null}
          <label className="settings__field">
            <span>{t("providerForm.baseUrl")}</span>
            <input
              value={endpoint}
              onChange={(event) => setBaseUrl(event.target.value)}
              placeholder={selectedPreset?.defaultEndpoints[protocol] ?? "https://..."}
            />
          </label>
          <label className="settings__field">
            <span>{t("providerForm.contextWindow")}</span>
            <input
              type="number"
              min="1"
              value={contextWindow}
              onChange={(event) => setContextWindow(event.target.value)}
              placeholder={t("providerForm.contextWindowPlaceholder")}
            />
          </label>
        </div>
      ) : null}

      {error ? (
        <p className="settings__error" role="alert">
          {error}
        </p>
      ) : null}
      <p className="s-note">{t("providerForm.testAndSaveHint")}</p>
      <div className="settings__actions">
        <button type="button" className="btn btn--ghost" onClick={onCancel} disabled={busy}>
          {t("common.cancel")}
        </button>
        <button type="submit" className="btn" disabled={busy}>
          {busy ? t("providerForm.testingAndSaving") : t("providerForm.testAndSave")}
        </button>
      </div>
    </form>
  );
}
