/**
 * stagePrefs —— 角色舞台渲染器（Live2D / VRM）与 Live2D 样板皮偏好（L0）。
 *
 * 通过 localStorage 持久化，并在 Tauri 多窗口下用 `mochi:stage-prefs-changed` 实时同步。
 */
import { emit } from "@tauri-apps/api/event";
import { isTauri } from "@tauri-apps/api/core";
import type { Live2DSampleId } from "./live2d/live2dDriver";

export type StageRendererId = "live2d" | "vrm";

export interface StagePrefs {
  renderer: StageRendererId;
  live2dSample: Live2DSampleId;
}

export const EVENT_STAGE_PREFS_CHANGED = "mochi:stage-prefs-changed";
const STORAGE_KEY = "mochi.stage.prefs.v1";

const DEFAULT_PREFS: StagePrefs = {
  renderer: "live2d",
  live2dSample: "Hiyori",
};

export function loadStagePrefs(): StagePrefs {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return { ...DEFAULT_PREFS };
    const parsed = JSON.parse(raw) as Partial<StagePrefs>;
    const renderer: StageRendererId = parsed.renderer === "vrm" ? "vrm" : "live2d";
    const live2dSample: Live2DSampleId = parsed.live2dSample === "Mao" ? "Mao" : "Hiyori";
    return { renderer, live2dSample };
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
