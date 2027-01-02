/**
 * SettingsCharacterSection —— 设置「角色」tab。
 *
 * 将所有与 Mochi 性格、表达和回复风格相关的真实设置归拢在同一视图：
 * - 对话人格（灵魂 / 性格 / 说话风格 预设与自定义）；
 * - 内在性格倾向（活泼度 / 粘人度 / 好奇度 / 情绪强度 4 滑块 + 恢复默认）；
 * - 表达与回复（神态视觉补偿 + 单次回复上限）。
 */
import { useState } from "react";
import type { PersonalitySliders } from "../api/selfStateClient";
import { loadStagePrefs, saveStagePrefs } from "../character/stagePrefs";
import { broadcastLifeformPrefs, useLifeformState } from "../hooks/useLifeformPrefs";
import { useI18n } from "../i18n";
import { PersonaSection } from "./PersonaSection";
import { SettingsAgentSection } from "./SettingsAgentSection";
import { SettingsGroup, SettingsSliderRow, SettingsToggleRow } from "./SettingsControls";

const TRAIT_ITEMS: ReadonlyArray<{ key: keyof PersonalitySliders; labelKey: string }> = [
  { key: "liveliness", labelKey: "settings.traitLiveliness" },
  { key: "clinginess", labelKey: "settings.traitClinginess" },
  { key: "curiosity", labelKey: "settings.traitCuriosity" },
  { key: "emotionality", labelKey: "settings.traitEmotionality" },
];

export function SettingsCharacterSection() {
  const { t } = useI18n();
  const { state, loaded, updateSlider, resetPersonality } = useLifeformState();
  const [visualEmotesEnabled, setVisualEmotesEnabled] = useState(
    () => loadStagePrefs().visualEmotesEnabled,
  );

  const handleVisualEmotes = (checked: boolean) => {
    setVisualEmotesEnabled(checked);
    saveStagePrefs({ visualEmotesEnabled: checked });
    broadcastLifeformPrefs({ visualEmotesEnabled: checked });
  };

  return (
    <div className="s-stack">
      <PersonaSection />

      <SettingsGroup
        title={t("settings.groupTraits")}
        action={
          <button
            type="button"
            className="btn btn--ghost btn--sm"
            disabled={!loaded}
            onClick={resetPersonality}
          >
            {t("settings.resetTraits")}
          </button>
        }
      >
        {TRAIT_ITEMS.map(({ key, labelKey }) => {
          const val = Math.round(state.personality.sliders[key]);
          return (
            <SettingsSliderRow
              key={key}
              label={t(labelKey)}
              valueText={String(val)}
              min={0}
              max={100}
              value={val}
              disabled={!loaded}
              onChange={(v) => updateSlider(key, v)}
            />
          );
        })}
      </SettingsGroup>

      <SettingsGroup title={t("settings.groupExpression")}>
        <SettingsToggleRow
          label={t("settings.visualEmotes")}
          hint={t("settings.visualEmotesHint")}
          checked={visualEmotesEnabled}
          onChange={handleVisualEmotes}
        />
        <SettingsAgentSection />
      </SettingsGroup>
    </div>
  );
}
