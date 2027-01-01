/**
 * stagePrefs —— Live2D 默认样板皮偏好（sidecar 未就绪或离线启动时的本地兜底）。
 *
 * 通过 localStorage 持久化，并在 Tauri 多窗口下用 `mochi:stage-prefs-changed` 实时同步。
 */
import { emit } from "@tauri-apps/api/event";
import { isTauri } from "@tauri-apps/api/core";
import type { Live2DSampleId } from "./live2d/live2dDriver";

export interface StagePrefs {
  live2dSample: Live2DSampleId;
  microAudioEnabled: boolean;
  visualEmotesEnabled: boolean;
}

export const EVENT_STAGE_PREFS_CHANGED = "mochi:stage-prefs-changed";
const STORAGE_KEY = "mochi.stage.prefs.v1";

const DEFAULT_PREFS: StagePrefs = {
  live2dSample: "Hiyori",
  microAudioEnabled: true,
  visualEmotesEnabled: true,
};

export function loadStagePrefs(): StagePrefs {
  try {
    if (typeof window === "undefined") return { ...DEFAULT_PREFS };
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return { ...DEFAULT_PREFS };
    const parsed = JSON.parse(raw) as Partial<StagePrefs>;
    const live2dSample: Live2DSampleId = parsed.live2dSample === "Mao" ? "Mao" : "Hiyori";
    const microAudioEnabled =
      typeof parsed.microAudioEnabled === "boolean" ? parsed.microAudioEnabled : true;
    const visualEmotesEnabled =
      typeof parsed.visualEmotesEnabled === "boolean" ? parsed.visualEmotesEnabled : true;
    return { live2dSample, microAudioEnabled, visualEmotesEnabled };
  } catch {
    return { ...DEFAULT_PREFS };
  }
}

export function saveStagePrefs(patch: Partial<StagePrefs>): StagePrefs {
  const next: StagePrefs = { ...loadStagePrefs(), ...patch };
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
  } catch {
    // 隐私模式或测试环境忽略写入失败
  }
  window.dispatchEvent(new CustomEvent<StagePrefs>(EVENT_STAGE_PREFS_CHANGED, { detail: next }));
  if (isTauri()) {
    void emit(EVENT_STAGE_PREFS_CHANGED, next).catch(() => undefined);
  }
  return next;
}
