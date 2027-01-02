/**
 * OnboardingWizard —— 首次运行引导。
 *
 * 未配置模型时直接提供两条清晰入口：
 * 1. 前往设置配置云端模型 Key（DeepSeek / MiniMax / 百炼 / 智谱 / OpenAI / Anthropic 等）
 * 2. 先用试用模式体验界面与互动
 */
import { useEffect, useState } from "react";
import { configApi } from "../api/configClient";
import { useI18n } from "../i18n";

interface OnboardingWizardProps {
  onDone: () => void;
  onOpenSettings: () => void;
}

export function OnboardingWizard({ onDone, onOpenSettings }: OnboardingWizardProps) {
  const { t } = useI18n();
  const [checking, setChecking] = useState(true);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const profiles = await configApi.listModelProfiles();
        if (!cancelled && profiles.length > 0) {
          onDone();
          return;
        }
      } catch {
        // sidecar 未就绪时保持引导，不阻塞用户
      } finally {
        if (!cancelled) setChecking(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [onDone]);

  return (
    <div className="settings-overlay">
      <div className="settings settings--wizard">
        {/* data-tauri-drag-region：无边框面板窗口以头部为拖拽区 */}
        <header className="settings__header" data-tauri-drag-region>
          <h2>{t("onboarding.welcome")}</h2>
        </header>
        {checking ? (
          <p className="settings__feedback">{t("onboarding.searching")}</p>
        ) : (
          <>
            <p className="s-lead">{t("onboarding.setupHint")}</p>
            <div className="settings__actions">
              <button type="button" className="btn" onClick={onOpenSettings}>
                {t("onboarding.fillKey")}
              </button>
              <button type="button" className="btn btn--ghost" onClick={onDone}>
                {t("onboarding.useTrial")}
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
