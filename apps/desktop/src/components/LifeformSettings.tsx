/**
 * LifeformSettings —— 感知授权矩阵、人格 4 滑块与本地体验开关（S3-1，设计 §5.1、§14.4）。
 *
 * 状态直接持久化在桌面端 Rust `selfstate`（无 sidecar 时也可配置生效），
 * 并通过 Tauri 事件 `mochi:lifeform-prefs-changed` 实时广播到角色主窗口。
 */
import { useEffect, useState } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { emit } from "@tauri-apps/api/event";
import {
  createDefaultSelfState,
  selfStateApi,
  type PerceptionPermissions,
  type PersonalitySliders,
  type SelfState,
} from "../api/selfStateClient";
import { configApi } from "../api/configClient";
import { EVENT_SKIN_CHANGED } from "../panelWindow";
import { applySliderChange, resetPersonalityState } from "../brain/personality";
import type { Live2DSampleId } from "../character/live2d/live2dDriver";
import { loadStagePrefs, saveStagePrefs, type StagePrefs } from "../character/stagePrefs";

export const EVENT_LIFEFORM_PREFS_CHANGED = "mochi:lifeform-prefs-changed";

export interface LifeformPrefsPatch {
  permissions?: Partial<PerceptionPermissions>;
  sliders?: Partial<PersonalitySliders>;
  resetPersonality?: boolean;
  microAudioEnabled?: boolean;
  visualEmotesEnabled?: boolean;
}

interface PlatformPerceptionCaps {
  platform: string;
  windowCategory: boolean;
  inputRate: boolean;
  audioPlayback: boolean;
  cursorMotion: boolean;
  systemIdle: boolean;
}

const DEFAULT_CAPS: PlatformPerceptionCaps = {
  platform: "web",
  windowCategory: false,
  inputRate: false,
  audioPlayback: false,
  cursorMotion: true,
  systemIdle: false,
};

const PERMISSION_ITEMS: ReadonlyArray<{
  key: keyof PerceptionPermissions;
  label: string;
  hint: string;
}> = [
  { key: "cursorMotion", label: "光标接近与互动轨迹", hint: "用于视线跟随与轻触/抚头反应" },
  { key: "systemIdle", label: "系统空闲时长", hint: "仅采无操作时长，用于离开/打盹判断" },
  {
    key: "windowCategory",
    label: "前台应用类别",
    hint: "仅归类 IDE/浏览器/会议等，绝不采窗口标题",
  },
  { key: "inputRate", label: "键鼠聚合活跃度", hint: "仅统计聚合频率，绝不记录按键内容" },
  {
    key: "audioPlayback",
    label: "外部音频播放检测",
    hint: "未授权时保守策略：自主行为不主动出微声",
  },
];

const SLIDER_ITEMS: ReadonlyArray<{ key: keyof PersonalitySliders; label: string }> = [
  { key: "liveliness", label: "活泼度" },
  { key: "clinginess", label: "粘人度" },
  { key: "curiosity", label: "好奇度" },
  { key: "emotionality", label: "情绪强度" },
];

export function LifeformSettings() {
  const [state, setState] = useState<SelfState>(() => createDefaultSelfState());
  const [loaded, setLoaded] = useState(false);
  const [caps, setCaps] = useState<PlatformPerceptionCaps>(DEFAULT_CAPS);
  const [stagePrefs, setStagePrefs] = useState<StagePrefs>(() => loadStagePrefs());
  const [microAudioEnabled, setMicroAudioEnabled] = useState(
    () => loadStagePrefs().microAudioEnabled,
  );
  const [visualEmotesEnabled, setVisualEmotesEnabled] = useState(
    () => loadStagePrefs().visualEmotesEnabled,
  );

  useEffect(() => {
    let alive = true;
    void selfStateApi
      .load()
      .then((res) => {
        if (alive) setState(res.state);
      })
      .catch(() => undefined)
      .finally(() => {
        if (alive) setLoaded(true);
      });
    if (isTauri()) {
      void invoke<PlatformPerceptionCaps>("perception_capabilities")
        .then((c) => {
          if (alive) setCaps(c);
        })
        .catch(() => undefined);
    }
    return () => {
      alive = false;
    };
  }, []);

  /** 单一写者模式：设置面板只发送字段补丁，由主窗口 LifeformRuntime 合并并统一落盘。 */
  const broadcast = (payload: LifeformPrefsPatch) => {
    if (isTauri()) {
      void emit(EVENT_LIFEFORM_PREFS_CHANGED, payload).catch(() => undefined);
    } else {
      window.dispatchEvent(
        new CustomEvent<LifeformPrefsPatch>(EVENT_LIFEFORM_PREFS_CHANGED, { detail: payload }),
      );
    }
  };

  const togglePermission = (key: keyof PerceptionPermissions, checked: boolean) => {
    if (!loaded) return;
    setState((prev) => ({
      ...prev,
      permissions: { ...prev.permissions, [key]: checked },
    }));
    broadcast({ permissions: { [key]: checked } });
  };

  const updateSlider = (key: keyof PersonalitySliders, value: number) => {
    if (!loaded) return;
    setState((prev) => ({
      ...prev,
      personality: applySliderChange(prev.personality, { [key]: value }),
    }));
    broadcast({ sliders: { [key]: value } });
  };

  const handleResetPersonality = () => {
    if (!loaded) return;
    setState((prev) => ({
      ...prev,
      personality: resetPersonalityState(),
    }));
    broadcast({ resetPersonality: true });
  };

  const syncBuiltinSkin = (next: StagePrefs) => {
    const skinId = next.live2dSample === "Mao" ? "mochi-live2d-mao" : "mochi-live2d-hiyori";
    void configApi
      .setCharacter({ activeSkin: skinId })
      .then(() => {
        if (isTauri()) void emit(EVENT_SKIN_CHANGED, skinId).catch(() => undefined);
      })
      .catch(() => undefined);
  };

  return (
    <div className="settings__group">
      <h4>Live2D 角色样板（默认皮肤）</h4>
      <label className="settings__field">
        <span>内置 Live2D 角色</span>
        <select
          value={stagePrefs.live2dSample}
          onChange={(e) => {
            const next = saveStagePrefs({ live2dSample: e.target.value as Live2DSampleId });
            setStagePrefs(next);
            syncBuiltinSkin(next);
          }}
          aria-label="内置 Live2D 角色"
        >
          <option value="Hiyori">Hiyori（桃濑日和 · 日常清新风）</option>
          <option value="Mao">Mao（虹色真央 · 丰富微表情）</option>
        </select>
      </label>

      <h4>内在性格与表现</h4>
      {SLIDER_ITEMS.map(({ key, label }) => (
        <label className="settings__field" key={key}>
          <span>
            {label}：{Math.round(state.personality.sliders[key])}
          </span>
          <input
            type="range"
            min={0}
            max={100}
            disabled={!loaded}
            value={Math.round(state.personality.sliders[key])}
            onChange={(e) => updateSlider(key, Number(e.target.value))}
            aria-label={label}
          />
        </label>
      ))}
      <div className="settings__field settings__field--actions">
        <button type="button" disabled={!loaded} onClick={handleResetPersonality}>
          恢复默认性格
        </button>
      </div>

      <label className="settings__field settings__field--toggle">
        <span>轻量非语言微声（翻书/轻哼/叹气）</span>
        <input
          type="checkbox"
          checked={microAudioEnabled}
          onChange={(e) => {
            const v = e.target.checked;
            setMicroAudioEnabled(v);
            setStagePrefs(saveStagePrefs({ microAudioEnabled: v }));
            broadcast({ microAudioEnabled: v });
          }}
        />
        <small className="settings__hint">专注或检测到外部播放音频时自动静音</small>
      </label>

      <label className="settings__field settings__field--toggle">
        <span>轻量神态视觉补偿（脸红与微符号）</span>
        <input
          type="checkbox"
          checked={visualEmotesEnabled}
          onChange={(e) => {
            const v = e.target.checked;
            setVisualEmotesEnabled(v);
            setStagePrefs(saveStagePrefs({ visualEmotesEnabled: v }));
            broadcast({ visualEmotesEnabled: v });
          }}
        />
      </label>

      <h4>陪伴打招呼与工作关怀</h4>
      <label className="settings__field settings__field--toggle">
        <span>重逢打招呼</span>
        <input
          type="checkbox"
          checked={stagePrefs.reunionGreetingEnabled}
          onChange={(e) =>
            setStagePrefs(saveStagePrefs({ reunionGreetingEnabled: e.target.checked }))
          }
          aria-label="重逢打招呼"
        />
        <small className="settings__hint">
          合盖、关机或离开 15 分钟以上轻招呼，离开 8 小时以上完整重逢问候
        </small>
      </label>

      <label className="settings__field settings__field--toggle">
        <span>久坐与高强度工作关怀</span>
        <input
          type="checkbox"
          checked={stagePrefs.workCareEnabled}
          onChange={(e) => setStagePrefs(saveStagePrefs({ workCareEnabled: e.target.checked }))}
          aria-label="久坐与高强度工作关怀"
        />
        <small className="settings__hint">
          仅在你连续忙碌后停手歇气时轻声提醒，高速打字、全屏或开会期间绝不打扰
        </small>
      </label>

      <label className="settings__field settings__field--toggle">
        <span>深夜陪伴休息提醒</span>
        <input
          type="checkbox"
          checked={stagePrefs.lateNightCareEnabled}
          onChange={(e) =>
            setStagePrefs(saveStagePrefs({ lateNightCareEnabled: e.target.checked }))
          }
          aria-label="深夜陪伴休息提醒"
        />
        <small className="settings__hint">23:00–04:00 持续活跃时在自然停顿点轻声提醒早点休息</small>
      </label>

      <h4>感知能力授权（当前平台：{caps.platform}）</h4>
      {PERMISSION_ITEMS.map(({ key, label, hint }) => {
        const supported = caps[key];
        return (
          <label className="settings__field settings__field--toggle" key={key}>
            <span>
              {label}
              {!supported ? "（当前平台自动降级）" : ""}
            </span>
            <input
              type="checkbox"
              checked={state.permissions[key]}
              disabled={!loaded || !supported}
              onChange={(e) => togglePermission(key, e.target.checked)}
              aria-label={label}
            />
            <small className="settings__hint">{hint}</small>
          </label>
        );
      })}
    </div>
  );
}
