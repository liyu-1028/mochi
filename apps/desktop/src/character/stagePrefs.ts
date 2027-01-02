/**
 * stagePrefs —— Live2D 样板皮与陪伴互动偏好（localStorage 持久化 + Tauri 跨窗口实时同步）。
 */
import { emit } from "@tauri-apps/api/event";
import { isTauri } from "@tauri-apps/api/core";
import type { Live2DSampleId } from "./live2d/live2dDriver";

export interface StagePrefs {
  live2dSample: Live2DSampleId;
  microAudioEnabled: boolean;
  visualEmotesEnabled: boolean;
  /** 阶段 I1/I3：开机/合盖/离开 ≥15 分钟后再次见面时主动打招呼 */
  reunionGreetingEnabled: boolean;
  /** 阶段 I2/I3：连续工作后在自然停顿呼吸点提醒活动休息 */
  workCareEnabled: boolean;
  /** 阶段 I2/I3：深夜 23:00–04:00 持续忙碌时在自然停顿点轻声提醒休息 */
  lateNightCareEnabled: boolean;
}

export const EVENT_STAGE_PREFS_CHANGED = "mochi:stage-prefs-changed";
const STORAGE_KEY = "mochi.stage.prefs.v1";

const DEFAULT_PREFS: StagePrefs = {
  live2dSample: "Hiyori",
  microAudioEnabled: true,
  visualEmotesEnabled: true,
  reunionGreetingEnabled: true,
  workCareEnabled: true,
  lateNightCareEnabled: true,
};

function readBool(value: unknown, fallback: boolean): boolean {
  return typeof value === "boolean" ? value : fallback;
}

export function loadStagePrefs(): StagePrefs {
  try {
    if (typeof window === "undefined") return { ...DEFAULT_PREFS };
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return { ...DEFAULT_PREFS };
    const parsed = JSON.parse(raw) as Partial<StagePrefs>;
    const live2dSample: Live2DSampleId = parsed.live2dSample === "Mao" ? "Mao" : "Hiyori";
    return {
      live2dSample,
      microAudioEnabled: readBool(parsed.microAudioEnabled, DEFAULT_PREFS.microAudioEnabled),
      visualEmotesEnabled: readBool(parsed.visualEmotesEnabled, DEFAULT_PREFS.visualEmotesEnabled),
      reunionGreetingEnabled: readBool(
        parsed.reunionGreetingEnabled,
        DEFAULT_PREFS.reunionGreetingEnabled,
      ),
      workCareEnabled: readBool(parsed.workCareEnabled, DEFAULT_PREFS.workCareEnabled),
      lateNightCareEnabled: readBool(
        parsed.lateNightCareEnabled,
        DEFAULT_PREFS.lateNightCareEnabled,
      ),
    };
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
