/**
 * 持久自我状态库前端客户端（对应 Rust `src-tauri/src/selfstate/`）。
 *
 * 桌面端通过 Tauri invoke 读写本机唯一真相源；纯浏览器预览/测试环境自动降级为内存实现，
 * 保证无 Tauri runtime 时前端逻辑与单测完整成立。
 */
import { invoke, isTauri } from "@tauri-apps/api/core";

export const SELF_STATE_SCHEMA_VERSION = 1;

export interface PadVector {
  p: number;
  a: number;
  d: number;
}

export interface PersonalitySliders {
  liveliness: number;
  clinginess: number;
  curiosity: number;
  emotionality: number;
}

export interface PersonalityParams {
  baselinePleasure: number;
  baselineArousal: number;
  reactivity: number;
  damping: number;
  expressiveness: number;
  tempo: number;
  sociability: number;
  curiosityTrait: number;
}

export interface PersonalityState {
  sliders: PersonalitySliders;
  params: PersonalityParams;
  drift: Record<string, number>;
}

export interface NeedsState {
  energy: number;
  curiosity: number;
  social: number;
}

export interface MoodState {
  fast: PadVector;
  slow: PadVector;
}

export interface RelationState {
  familiarity: number;
  trust: number;
  closeness: number;
  ignoredProactiveCount: number;
  lastInteractionMs: number | null;
}

export interface PerceptionPermissions {
  windowCategory: boolean;
  inputRate: boolean;
  audioPlayback: boolean;
  cursorMotion: boolean;
  systemIdle: boolean;
}

export interface ProjectState {
  id: string;
  name: string;
  progress: number;
  interest: number;
  updatedAtMs: number;
  status: string;
  completedCount: number;
}

export interface BehaviorStat {
  recentCount: number;
  totalSeconds: number;
  lastPlayedMs: number | null;
}

export interface SelfNarrative {
  summary: string;
  relationNote: string;
  moodWord: string;
  nextIdeas: string[];
  updatedAtMs: number | null;
}

export interface SelfState {
  version: number;
  updatedAtMs: number;
  lastSeenAtMs: number;
  personality: PersonalityState;
  needs: NeedsState;
  mood: MoodState;
  relation: RelationState;
  permissions: PerceptionPermissions;
  projects: ProjectState[];
  behaviorStats: Record<string, BehaviorStat>;
  selfNarrative: SelfNarrative;
  lastReflectionAtMs: number | null;
  sessionCount: number;
}

export interface SelfStateEvent {
  id: string;
  tsMs: number;
  kind: string;
  source: string;
  rule?: string | null;
  summary: string;
  delta?: unknown;
  meta?: unknown;
}

export interface SelfStateLoadReport {
  state: SelfState;
  recoveredFromSnapshot: boolean;
  migratedFrom: number | null;
  warning: string | null;
}

export interface SelfStateHealthReport {
  rootDir: string;
  schemaVersion: number;
  stateExists: boolean;
  snapshotCount: number;
  eventFileCount: number;
  totalBytes: number;
}

export function createDefaultSelfState(nowMs = Date.now()): SelfState {
  return {
    version: SELF_STATE_SCHEMA_VERSION,
    updatedAtMs: nowMs,
    lastSeenAtMs: nowMs,
    personality: {
      sliders: { liveliness: 50, clinginess: 50, curiosity: 60, emotionality: 50 },
      params: {
        baselinePleasure: 0.5,
        baselineArousal: 0.5,
        reactivity: 0.5,
        damping: 0.5,
        expressiveness: 0.5,
        tempo: 0.5,
        sociability: 0.5,
        curiosityTrait: 0.6,
      },
      drift: {},
    },
    needs: { energy: 75, curiosity: 50, social: 30 },
    mood: {
      fast: { p: 0.1, a: 0, d: 0 },
      slow: { p: 0.1, a: 0, d: 0 },
    },
    relation: {
      familiarity: 20,
      trust: 30,
      closeness: 25,
      ignoredProactiveCount: 0,
      lastInteractionMs: null,
    },
    permissions: {
      windowCategory: false,
      inputRate: false,
      audioPlayback: false,
      cursorMotion: true,
      systemIdle: true,
    },
    projects: [],
    behaviorStats: {},
    selfNarrative: {
      summary: "",
      relationNote: "",
      moodWord: "",
      nextIdeas: [],
      updatedAtMs: null,
    },
    lastReflectionAtMs: null,
    sessionCount: 0,
  };
}

export interface SelfStateClient {
  load(): Promise<SelfStateLoadReport>;
  save(state: SelfState): Promise<SelfState>;
  appendEvent(event: SelfStateEvent): Promise<void>;
  recentEvents(limit: number, kind?: string): Promise<SelfStateEvent[]>;
  exportJson(): Promise<string>;
  reset(): Promise<SelfState>;
  clearMemories(): Promise<SelfState>;
  health(): Promise<SelfStateHealthReport>;
}

/** 浏览器/单测环境降级实现：完全在内存中维护状态与事件日志。 */
export function createMemorySelfStateClient(now: () => number = Date.now): SelfStateClient {
  let state: SelfState | null = null;
  let events: SelfStateEvent[] = [];

  return {
    async load() {
      if (!state) state = createDefaultSelfState(now());
      return {
        state: structuredClone(state),
        recoveredFromSnapshot: false,
        migratedFrom: null,
        warning: null,
      };
    },
    async save(next) {
      const saved: SelfState = {
        ...structuredClone(next),
        version: SELF_STATE_SCHEMA_VERSION,
        updatedAtMs: now(),
      };
      state = saved;
      return structuredClone(saved);
    },
    async appendEvent(event) {
      events.push(structuredClone(event));
      if (events.length > 2000) events = events.slice(events.length - 2000);
    },
    async recentEvents(limit, kind) {
      const filtered = kind ? events.filter((e) => e.kind === kind) : events;
      return filtered
        .slice(-Math.max(0, limit))
        .reverse()
        .map((e) => structuredClone(e));
    },
    async exportJson() {
      const current = state ?? createDefaultSelfState(now());
      return JSON.stringify(
        {
          exportedAtMs: now(),
          schemaVersion: SELF_STATE_SCHEMA_VERSION,
          state: current,
          recentEvents: [...events].reverse(),
        },
        null,
        2,
      );
    },
    async reset() {
      state = createDefaultSelfState(now());
      return structuredClone(state);
    },
    async clearMemories() {
      const current = state ?? createDefaultSelfState(now());
      events = [];
      state = {
        ...structuredClone(current),
        selfNarrative: {
          summary: "",
          relationNote: "",
          moodWord: "",
          nextIdeas: [],
          updatedAtMs: null,
        },
        lastReflectionAtMs: null,
        updatedAtMs: now(),
      };
      return structuredClone(state);
    },
    async health() {
      return {
        rootDir: "memory://selfstate",
        schemaVersion: SELF_STATE_SCHEMA_VERSION,
        stateExists: state !== null,
        snapshotCount: 0,
        eventFileCount: events.length > 0 ? 1 : 0,
        totalBytes: 0,
      };
    },
  };
}

const memoryFallback = createMemorySelfStateClient();

export const selfStateApi: SelfStateClient = {
  load() {
    return isTauri() ? invoke<SelfStateLoadReport>("selfstate_load") : memoryFallback.load();
  },
  save(state) {
    return isTauri() ? invoke<SelfState>("selfstate_save", { state }) : memoryFallback.save(state);
  },
  appendEvent(event) {
    return isTauri()
      ? invoke<void>("selfstate_append_event", { event })
      : memoryFallback.appendEvent(event);
  },
  recentEvents(limit, kind) {
    return isTauri()
      ? invoke<SelfStateEvent[]>("selfstate_recent_events", { limit, kind: kind ?? null })
      : memoryFallback.recentEvents(limit, kind);
  },
  exportJson() {
    return isTauri() ? invoke<string>("selfstate_export_json") : memoryFallback.exportJson();
  },
  reset() {
    return isTauri() ? invoke<SelfState>("selfstate_reset") : memoryFallback.reset();
  },
  clearMemories() {
    return isTauri()
      ? invoke<SelfState>("selfstate_clear_memories")
      : memoryFallback.clearMemories();
  },
  health() {
    return isTauri() ? invoke<SelfStateHealthReport>("selfstate_health") : memoryFallback.health();
  },
};
