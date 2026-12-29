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
import { applySliderChange, resetPersonalityState } from "../brain/personality";
import type { Live2DSampleId } from "../character/live2d/live2dDriver";
import {
  loadStagePrefs,
  saveStagePrefs,
  type StagePrefs,
  type StageRendererId,
} from "../character/stagePrefs";

export const EVENT_LIFEFORM_PREFS_CHANGED = "mochi:lifeform-prefs-changed";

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
  const [caps, setCaps] = useState<PlatformPerceptionCaps>(DEFAULT_CAPS);
  const [microAudioEnabled, setMicroAudioEnabled] = useState(true);
  const [visualEmotesEnabled, setVisualEmotesEnabled] = useState(true);
  const [stagePrefs, setStagePrefs] = useState<StagePrefs>(() => loadStagePrefs());

  useEffect(() => {
    let alive = true;
    void selfStateApi
      .load()
      .then((res) => {
        if (alive) setState(res.state);
      })
      .catch(() => undefined);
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

  const broadcast = (payload: {
    permissions?: PerceptionPermissions;
    sliders?: PersonalitySliders;
    microAudioEnabled?: boolean;
    visualEmotesEnabled?: boolean;
  }) => {
    if (isTauri()) {
      void emit(EVENT_LIFEFORM_PREFS_CHANGED, payload).catch(() => undefined);
    }
  };

  const togglePermission = (key: keyof PerceptionPermissions, checked: boolean) => {
    const nextPermissions = { ...state.permissions, [key]: checked };
    const next = { ...state, permissions: nextPermissions };
    setState(next);
    void selfStateApi.save(next).catch(() => undefined);
    broadcast({ permissions: nextPermissions });
  };

  const updateSlider = (key: keyof PersonalitySliders, value: number) => {
    const nextPersonality = applySliderChange(state.personality, { [key]: value });
    const next = { ...state, personality: nextPersonality };
    setState(next);
    void selfStateApi.save(next).catch(() => undefined);
    broadcast({ sliders: nextPersonality.sliders });
  };

  const handleResetPersonality = () => {
    const nextPersonality = resetPersonalityState();
    const next = { ...state, personality: nextPersonality };
    setState(next);
    void selfStateApi.save(next).catch(() => undefined);
    broadcast({ sliders: nextPersonality.sliders });
  };

  return (
    <div className="settings__group">
      <h4>角色渲染舞台（混合态体验）</h4>
      <label className="settings__field">
        <span>表现引擎</span>
        <select
          value={stagePrefs.renderer}
          onChange={(e) =>
            setStagePrefs(saveStagePrefs({ renderer: e.target.value as StageRendererId }))
          }
          aria-label="表现引擎"
        >
          <option value="live2d">Live2D 2.5D 全身（推荐 · 混合态）</option>
          <option value="vrm">VRM 3D（旧版兼容）</option>
        </select>
      </label>

      {stagePrefs.renderer === "live2d" ? (
        <label className="settings__field">
          <span>Live2D 样板角色</span>
          <select
            value={stagePrefs.live2dSample}
            onChange={(e) =>
              setStagePrefs(saveStagePrefs({ live2dSample: e.target.value as Live2DSampleId }))
            }
            aria-label="Live2D 样板角色"
          >
            <option value="Hiyori">Hiyori（桃濑日和 · 日常清新风）</option>
            <option value="Mao">Mao（虹色真央 · 丰富微表情）</option>
          </select>
        </label>
      ) : null}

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
            value={Math.round(state.personality.sliders[key])}
            onChange={(e) => updateSlider(key, Number(e.target.value))}
            aria-label={label}
          />
        </label>
      ))}
      <div className="settings__field settings__field--actions">
        <button type="button" onClick={handleResetPersonality}>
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
            broadcast({ visualEmotesEnabled: v });
          }}
        />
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
              disabled={!supported}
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
