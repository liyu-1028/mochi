/**
 * useLifeformPrefs —— 具身状态（内在性格 4 滑块 + 本机感知授权）读写与跨窗口广播。
 *
 * 单一写者模式：设置窗口仅发送字段补丁到 `mochi:lifeform-prefs-changed`，
 * 由主窗口 LifeformRuntime 合并并落盘到 Rust `selfstate`。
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

export const EVENT_LIFEFORM_PREFS_CHANGED = "mochi:lifeform-prefs-changed";

export interface LifeformPrefsPatch {
  permissions?: Partial<PerceptionPermissions>;
  sliders?: Partial<PersonalitySliders>;
  resetPersonality?: boolean;
  microAudioEnabled?: boolean;
  visualEmotesEnabled?: boolean;
}

export interface PlatformPerceptionCaps {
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

export function broadcastLifeformPrefs(payload: LifeformPrefsPatch): void {
  if (isTauri()) {
    void emit(EVENT_LIFEFORM_PREFS_CHANGED, payload).catch(() => undefined);
  } else {
    window.dispatchEvent(
      new CustomEvent<LifeformPrefsPatch>(EVENT_LIFEFORM_PREFS_CHANGED, { detail: payload }),
    );
  }
}

export function useLifeformState() {
  const [state, setState] = useState<SelfState>(() => createDefaultSelfState());
  const [loaded, setLoaded] = useState(false);
  const [caps, setCaps] = useState<PlatformPerceptionCaps>(DEFAULT_CAPS);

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

  const togglePermission = (key: keyof PerceptionPermissions, checked: boolean) => {
    if (!loaded) return;
    setState((prev) => ({
      ...prev,
      permissions: { ...prev.permissions, [key]: checked },
    }));
    broadcastLifeformPrefs({ permissions: { [key]: checked } });
  };

  const updateSlider = (key: keyof PersonalitySliders, value: number) => {
    if (!loaded) return;
    setState((prev) => ({
      ...prev,
      personality: applySliderChange(prev.personality, { [key]: value }),
    }));
    broadcastLifeformPrefs({ sliders: { [key]: value } });
  };

  const resetPersonality = () => {
    if (!loaded) return;
    setState((prev) => ({
      ...prev,
      personality: resetPersonalityState(),
    }));
    broadcastLifeformPrefs({ resetPersonality: true });
  };

  return { state, loaded, caps, togglePermission, updateSlider, resetPersonality };
}
