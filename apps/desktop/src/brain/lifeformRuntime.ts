/**
 * lifeformRuntime —— MVL 具身生命体本地协调运行时（S3-3/S3-4/S3-5）。
 *
 * 串联全部无 LLM 确定性本地能力：
 * - 启动加载 Rust `selfstate` 并运行离线有界模拟；
 * - 1 Hz 自主决策（需求 + 快慢情绪 + 承诺/习惯化 + 拒绝边界）与行为状态机；
 * - 五阶段交互反应链（察觉 ≤100ms → 反射姿态/微声 → 评价/关系更新 → 恢复 → 回归）；
 * - 节流持久化（每 8s 批量保存主体，离散高显著事件即时追加 JSONL）+ 会话自动记录。
 */
import type { BodyStateSnapshot, Emotion } from "@mochi/protocol";
import {
  createDefaultSelfState,
  selfStateApi,
  type PerceptionPermissions,
  type PersonalitySliders,
  type SelfState,
  type SelfStateClient,
  type SelfStateEvent,
} from "../api/selfStateClient";
import type { TouchZone } from "../character/reflexRules";
import { microAudio, type MicroAudioPlayer, type MicroSoundKind } from "../character/microAudio";
import { loadStagePrefs } from "../character/stagePrefs";
import { appraiseEvent } from "./appraisal";
import { BehaviorStateMachine, MVL_BEHAVIORS, type BehaviorId } from "./behaviorGraph";
import { EmotionField, type EmotionSample } from "./emotionField";
import { LifeformUtilityDecider } from "./lifeformDecider";
import { simulateOfflinePeriod, type OfflineSimulationResult } from "./offlineSim";
import { applySliderChange, resetPersonalityState, resolveEffectiveParams } from "./personality";
import { advanceProjects, describeProjectProgress, ensureDefaultProjects } from "./projectStack";
import { relationTierWord, updateRelation } from "./relationModel";
import { evaluateReunion, type ReunionEvent, type ReunionTrigger } from "./reunion";
import { SessionRecorder } from "./sessionRecorder";

export interface HydrateResult extends OfflineSimulationResult {
  reunion: ReunionEvent | null;
}

export interface LifeformFrameState {
  behavior: BehaviorId;
  activityWord: string;
  propAnimPhase: number;
  emotion: EmotionSample;
  baselinePleasure: number;
  energyNorm: number;
  dozing: boolean;
  refusing: "none" | "tired" | "annoyed";
  projectSummary: string;
  relationTier: string;
  offlineSummary: string | null;
  microAudioEnabled: boolean;
  visualEmotesEnabled: boolean;
}

export interface LifeformRuntimeOptions {
  store?: SelfStateClient;
  audio?: MicroAudioPlayer;
  now?: () => number;
  random?: () => number;
}

const SAVE_THROTTLE_MS = 8000;
const POKE_WINDOW_MS = 12_000;
const ANNOYED_REFUSAL_MS = 45_000;
const HIGHLIGHT_TTL_MS = 5 * 60_000;
/** 同一唤醒周期内的去重防抖窗：防止原生 wake 事件与墙钟跃迁兜底并发双重问候 */
const WAKE_DEDUPE_WINDOW_MS = 30_000;

export class LifeformRuntime {
  private readonly store: SelfStateClient;
  private readonly audio: MicroAudioPlayer;
  private readonly nowFn: () => number;
  private readonly random: () => number;

  private state: SelfState;
  private emotionField: EmotionField;
  private decider: LifeformUtilityDecider;
  private machine: BehaviorStateMachine;
  private recorder: SessionRecorder;

  private hydrated = false;
  private hydratePromise: Promise<HydrateResult> | null = null;
  private wakeInFlight: Promise<ReunionEvent | null> | null = null;
  private lastWakeHandledAtMs = 0;
  private lastWakeDepartedAtMs: number | null = null;
  private dirty = false;
  private lastSavedAt = 0;
  private eventSeq = 0;
  private offlineSummary: string | null = null;
  private lastEmotion: EmotionSample;
  /** 记录自上次 1Hz stepDecision 以来已由高频 stepFrame 推进过的情绪时长（秒），消除双重积分 */
  private frameEmotionSteppedSec = 0;

  // 五阶段反应链控制状态
  private reflexLockUntilMs = 0;
  private pokeTimestamps: number[] = [];
  private annoyedRefusalUntilMs = 0;
  private draggingActive = false;
  private prevBehaviorForSound: BehaviorId = "stand_idle";
  private lastPageSoundAt = 0;
  /** 最近高显著互动短语（5 分钟内随 chat.send 上报给 LLM，消灭双脑失忆） */
  private recentHighlights: Array<{ tsMs: number; text: string }> = [];
  private offlineSummaryDelivered = false;
  private pendingUserMessages: Array<{ nowMs: number; shippedOfflineSummary: boolean }> = [];
  private userWorkSummary: string | null = null;

  // 本地 UI 偏好（从 stagePrefs 单一事实源加载，切 Tab/重启不丢）
  private microAudioEnabled = loadStagePrefs().microAudioEnabled;
  private visualEmotesEnabled = loadStagePrefs().visualEmotesEnabled;
  private externalAudioPlaying: boolean | null = null;
  private currentFocused = false;

  constructor(opts: LifeformRuntimeOptions = {}) {
    this.store = opts.store ?? selfStateApi;
    this.audio = opts.audio ?? microAudio;
    this.nowFn = opts.now ?? Date.now;
    this.random = opts.random ?? Math.random;

    const t0 = this.nowFn();
    this.state = createDefaultSelfState(t0);
    this.state.projects = ensureDefaultProjects(this.state.projects, t0);
    const eff = resolveEffectiveParams(this.state.personality);
    this.emotionField = new EmotionField(eff, this.state.mood.slow);
    this.decider = new LifeformUtilityDecider(t0, this.random);
    this.machine = new BehaviorStateMachine(this.random);
    this.recorder = new SessionRecorder(t0, 0);
    this.lastEmotion = this.emotionField.sample();
  }

  get currentState(): SelfState {
    return this.state;
  }

  get isHydrated(): boolean {
    return this.hydrated;
  }

  /** 启动时从 Rust selfstate 加载、运行离线有界模拟，并判定是否构成“分开后再见面”重逢。 */
  async hydrate(): Promise<HydrateResult> {
    if (this.hydratePromise) return this.hydratePromise;
    const run = (async () => {
      const nowMs = this.nowFn();
      const loaded = await this.store.load();
      const prevLastSeenAtMs = loaded.state.lastSeenAtMs;
      const isFirstRun = loaded.state.sessionCount === 0;
      const sim = simulateOfflinePeriod(loaded.state, nowMs, loaded.state.sessionCount + 1);
      sim.state.sessionCount += 1;
      this.state = sim.state;
      this.offlineSummary = sim.summary;

      const eff = resolveEffectiveParams(this.state.personality);
      this.emotionField = new EmotionField(eff, this.state.mood.slow);
      this.decider = new LifeformUtilityDecider(nowMs, this.random);
      this.recorder = new SessionRecorder(nowMs, sim.offlineMs);
      this.lastEmotion = this.emotionField.sample();
      this.hydrated = true;

      const reunion = evaluateReunion({
        departedAtMs: prevLastSeenAtMs,
        returnedAtMs: nowMs,
        trigger: "app_launch",
        relationTier: relationTierWord(this.state.relation),
        offlineSummary: this.offlineSummary,
        isFirstRun,
      });
      if (reunion) {
        this.applyReunionMoodBoost(reunion, nowMs);
      }

      // 回放在水合完成前暂存的用户对话互动，防止首屏发送消息丢失关系更新
      if (this.pendingUserMessages.length > 0) {
        const queued = this.pendingUserMessages;
        this.pendingUserMessages = [];
        for (const item of queued) {
          this.applyUserMessageLocked(item.nowMs, item.shippedOfflineSummary);
        }
      }
      this.dirty = true;
      await this.flushSave(nowMs, true);
      return { ...sim, reunion };
    })();
    this.hydratePromise = run;
    try {
      return await run;
    } catch (err) {
      this.hydratePromise = null;
      throw err;
    }
  }

  /** 系统即将合盖/睡眠：等待水合完成并立即落盘精确离开时刻，保证休眠中掉电也不丢重逢基准。 */
  async onSystemSleep(nowMs = this.nowFn()): Promise<void> {
    await this.ensureHydratedIfStarted();
    if (!this.hydrated) return;
    this.state.lastSeenAtMs = nowMs;
    this.state.updatedAtMs = nowMs;
    this.dirty = true;
    await this.flushSave(nowMs, true);
  }

  /** 系统合盖唤醒或用户长时间离开桌面后归来：单飞去重 + 推进离线经历并评估是否触发重逢问候。 */
  async onSystemWake(
    departedAtMs: number,
    returnedAtMs = this.nowFn(),
    trigger: ReunionTrigger = "system_wake",
    opts: { force?: boolean } = {},
  ): Promise<ReunionEvent | null> {
    if (!opts.force) {
      if (this.wakeInFlight) return null;
      if (
        this.lastWakeHandledAtMs > 0 &&
        Math.abs(returnedAtMs - this.lastWakeHandledAtMs) < WAKE_DEDUPE_WINDOW_MS
      ) {
        return null;
      }
      if (
        this.lastWakeDepartedAtMs !== null &&
        Math.abs(departedAtMs - this.lastWakeDepartedAtMs) < WAKE_DEDUPE_WINDOW_MS
      ) {
        return null;
      }
    }
    const run = this.executeSystemWake(departedAtMs, returnedAtMs, trigger);
    this.wakeInFlight = run;
    try {
      const evt = await run;
      if (evt) {
        this.lastWakeHandledAtMs = returnedAtMs;
        this.lastWakeDepartedAtMs = departedAtMs;
      }
      return evt;
    } finally {
      if (this.wakeInFlight === run) this.wakeInFlight = null;
    }
  }

  private async executeSystemWake(
    departedAtMs: number,
    returnedAtMs: number,
    trigger: ReunionTrigger,
  ): Promise<ReunionEvent | null> {
    await this.ensureHydratedIfStarted();
    if (!this.hydrated) return null;
    const lastActivity = MVL_BEHAVIORS[this.machine.behavior].activityWord;
    let offlineSummaryForReunion: string | null = this.offlineSummary;
    // 仅进程真正被挂起（合盖休眠）时才补跑离线模拟；
    // “离开桌面（return_from_away）”期间 1 Hz 决策循环一直在运行，重跑会双计精力与读书进度
    if (trigger !== "return_from_away") {
      const sim = simulateOfflinePeriod(
        { ...this.state, lastSeenAtMs: departedAtMs },
        returnedAtMs,
        this.state.sessionCount + 1,
      );
      this.state = sim.state;
      if (sim.summary) {
        this.offlineSummary = sim.summary;
        this.offlineSummaryDelivered = false;
        offlineSummaryForReunion = sim.summary;
      }
      const eff = resolveEffectiveParams(this.state.personality);
      this.emotionField = new EmotionField(eff, this.state.mood.slow);
      this.lastEmotion = this.emotionField.sample();
    } else {
      offlineSummaryForReunion = null;
    }

    const reunion = evaluateReunion({
      departedAtMs,
      returnedAtMs,
      trigger,
      relationTier: relationTierWord(this.state.relation),
      offlineSummary: offlineSummaryForReunion,
      lastActivity,
    });
    if (reunion) {
      this.applyReunionMoodBoost(reunion, returnedAtMs);
      this.pushHighlight(
        reunion.tier === "full" ? "刚和对方久别重逢打了个照面" : "对方离开一会儿后刚回来",
        returnedAtMs,
      );
    }
    this.dirty = true;
    await this.flushSave(returnedAtMs, true);
    return reunion;
  }

  private applyReunionMoodBoost(reunion: ReunionEvent, nowMs: number): void {
    const isFull = reunion.tier === "full";
    this.emotionField.applyPerturbation({
      delta: isFull ? { p: 0.24, a: 0.18, d: 0.04 } : { p: 0.1, a: 0.08, d: 0.02 },
      salience: isFull ? 0.65 : 0.35,
      pulse: { prototype: "joy", intensity: isFull ? 0.42 : 0.22 },
      source: "reunion",
      rule: `reunion:${reunion.tier}`,
      summary: isFull ? "久别重逢很开心" : "看到对方回来心情不错",
      tsMs: nowMs,
    });
    this.lastEmotion = this.emotionField.sample();
  }

  private async ensureHydratedIfStarted(): Promise<void> {
    if (!this.hydrated && this.hydratePromise) {
      await this.hydratePromise.catch(() => undefined);
    }
  }

  setPreferences(prefs: { microAudioEnabled?: boolean; visualEmotesEnabled?: boolean }): void {
    if (typeof prefs.microAudioEnabled === "boolean")
      this.microAudioEnabled = prefs.microAudioEnabled;
    if (typeof prefs.visualEmotesEnabled === "boolean")
      this.visualEmotesEnabled = prefs.visualEmotesEnabled;
  }

  /** 同步最新工作强度/电源简述，随 chat.send 的 BodyStateSnapshot 供大脑自然感知。 */
  setUserWorkSummary(summary: string | null): void {
    this.userWorkSummary = summary && summary.trim() ? summary.trim() : null;
  }

  /** 运行时更新并持久化感知授权开关，写入溯源事件。 */
  async updatePermissions(patch: Partial<PerceptionPermissions>): Promise<SelfState> {
    await this.ensureHydratedIfStarted();
    const nowMs = this.nowFn();
    this.state = {
      ...this.state,
      permissions: { ...this.state.permissions, ...patch },
      updatedAtMs: nowMs,
    };
    this.dirty = true;
    await this.appendTrace({
      tsMs: nowMs,
      kind: "permission_change",
      source: "settings",
      rule: "user_toggle",
      summary: `更新感知授权：${JSON.stringify(patch)}`,
      delta: patch,
    });
    await this.flushSave(nowMs, true);
    return this.state;
  }

  /** 运行时更新人格滑块（重置对应漂移）并立即刷新情绪场参数。 */
  async updatePersonalitySliders(patch: Partial<PersonalitySliders>): Promise<SelfState> {
    await this.ensureHydratedIfStarted();
    const nowMs = this.nowFn();
    this.state = {
      ...this.state,
      personality: applySliderChange(this.state.personality, patch),
      updatedAtMs: nowMs,
    };
    this.emotionField.setPersonality(resolveEffectiveParams(this.state.personality));
    this.dirty = true;
    await this.flushSave(nowMs, true);
    return this.state;
  }

  async resetPersonality(): Promise<SelfState> {
    await this.ensureHydratedIfStarted();
    const nowMs = this.nowFn();
    this.state = {
      ...this.state,
      personality: resetPersonalityState(),
      updatedAtMs: nowMs,
    };
    this.emotionField.setPersonality(resolveEffectiveParams(this.state.personality));
    this.dirty = true;
    await this.flushSave(nowMs, true);
    return this.state;
  }

  /** 五阶段交互反应链：轻抚头顶或戳击（察觉 ≤100ms → 反射 → 评价 → 恢复 → 回归）。 */
  onTouch(zone: TouchZone, repeated: boolean, nowMs = this.nowFn()): void {
    this.audio.unlock();
    const rolled = this.recorder.recordInteraction(nowMs);
    if (rolled) void this.store.appendEvent(this.recorder.toSelfStateEvent(rolled));

    const busyWithProject = this.machine.behavior === "read_book";

    if (zone === "Head" && !repeated) {
      // 阶段 1 & 2：立刻切入抚头反应姿态 + 轻哼微声
      this.machine.hardInterrupt("petted");
      this.reflexLockUntilMs = nowMs + 1800;
      this.playSound("pet", nowMs);

      // 阶段 3：评价 + 关系更新 + 若处于赌气拒绝则安抚修复
      const wasAnnoyed = nowMs < this.annoyedRefusalUntilMs;
      const outcome = appraiseEvent("pet_head", {
        relation: this.state.relation,
        energy: this.state.needs.energy,
        busyWithProject,
      });
      this.emotionField.applyPerturbation({
        ...outcome,
        source: "touch",
        tsMs: nowMs,
      });
      const rel = updateRelation(
        this.state.relation,
        wasAnnoyed ? "repair_soothe" : "pet_head",
        nowMs,
      );
      this.state.relation = rel.relation;
      if (rel.clearsAnnoyedRefusal) {
        this.annoyedRefusalUntilMs = 0;
        this.pokeTimestamps = [];
        // 同步复位效用决策器，防止 minDwellMs(6s) 未满导致 1.8s 后重新变脸回 refuse_annoyed
        if (this.decider.currentBehavior === "refuse_annoyed") {
          this.decider.forceBehavior("stand_idle", nowMs);
        }
      }
      this.state.needs.social = Math.max(0, this.state.needs.social - 14);
      this.pushHighlight(wasAnnoyed ? "刚被轻抚安抚后心情和好了" : "刚被温柔轻抚了头顶", nowMs);
      this.dirty = true;
      void this.appendTrace({
        tsMs: nowMs,
        kind: "episode",
        source: "touch",
        rule: rel.rule,
        summary: wasAnnoyed ? "轻抚安抚后心情和好" : outcome.summary,
        delta: rel.delta,
      });
      return;
    }

    // 轻点身体唤起聊天：温和回应，不走“戳脸”惊吓/扣分/赌气分支，不写入伪造戳脸高光
    if (zone === "Body" && !repeated) {
      this.state.needs.social = Math.max(0, this.state.needs.social - 6);
      this.emotionField.applyPerturbation({
        delta: { p: 0.06, a: 0.08, d: 0.02 },
        salience: 0.35,
        source: "touch",
        rule: "body_wake",
        summary: "轻点身体唤起对话",
        tsMs: nowMs,
      });
      this.lastEmotion = this.emotionField.sample();
      this.dirty = true;
      return;
    }

    // 戳击反应链（脸颊或连续戳击）
    this.pokeTimestamps = [
      ...this.pokeTimestamps.filter((t) => nowMs - t <= POKE_WINDOW_MS),
      nowMs,
    ];
    const pokeCount = Math.max(this.pokeTimestamps.length, repeated ? 3 : 1);
    const triggersAnnoyed =
      pokeCount >= 3 || (busyWithProject && pokeCount >= 2) || nowMs < this.annoyedRefusalUntilMs;

    const outcome = appraiseEvent("poke", {
      relation: this.state.relation,
      energy: this.state.needs.energy,
      busyWithProject,
      repeatCount: pokeCount,
    });
    this.emotionField.applyPerturbation({ ...outcome, source: "touch", tsMs: nowMs });
    this.lastEmotion = this.emotionField.sample();
    const rel = updateRelation(
      this.state.relation,
      pokeCount >= 3 ? "poke_repeated" : "poke_single",
      nowMs,
    );
    this.state.relation = rel.relation;

    if (triggersAnnoyed) {
      this.annoyedRefusalUntilMs = nowMs + ANNOYED_REFUSAL_MS;
      // 达到赌气阈值立刻切入 refuse_annoyed 并同步决策器，不等 1Hz tick 且连戳不会卡死在 poked
      this.machine.hardInterrupt("refuse_annoyed");
      this.decider.forceBehavior("refuse_annoyed", nowMs);
      this.reflexLockUntilMs = nowMs + 400;
      this.playSound("sigh", nowMs);
      this.pushHighlight("刚被连续戳了好几下有点烦", nowMs);
    } else {
      this.machine.hardInterrupt("poked");
      this.reflexLockUntilMs = nowMs + 900;
      this.playSound("poke", nowMs);
      this.pushHighlight("刚被戳了一下脸颊", nowMs);
    }
    this.dirty = true;
    void this.appendTrace({
      tsMs: nowMs,
      kind: "episode",
      source: "touch",
      rule: outcome.rule,
      summary: outcome.summary,
      delta: rel.delta,
    });
  }

  /** 原生拖拽物理通道回调（来自 Rust `mochi:window-motion`）。 */
  onDragMotion(dragging: boolean, ended: boolean, nowMs = this.nowFn()): void {
    if (dragging && !this.draggingActive) {
      this.draggingActive = true;
      this.machine.hardInterrupt("drag_dangle");
      this.reflexLockUntilMs = nowMs + 60_000;
      const outcome = appraiseEvent("drag_start", {
        relation: this.state.relation,
        energy: this.state.needs.energy,
      });
      this.emotionField.applyPerturbation({ ...outcome, source: "drag", tsMs: nowMs });
    } else if (ended && this.draggingActive) {
      this.draggingActive = false;
      this.machine.hardInterrupt("land_cushion");
      this.reflexLockUntilMs = nowMs + 550;
      this.playSound("land", nowMs);
      const outcome = appraiseEvent("drag_land", {
        relation: this.state.relation,
        energy: this.state.needs.energy,
      });
      this.emotionField.applyPerturbation({ ...outcome, source: "drag", tsMs: nowMs });
      this.pushHighlight("刚被拎起来换了个位置放下", nowMs);
    }
  }

  /** 用户发来文字/语音对话（L3 双脑合一）：更新社交需求、温和关系计分并落盘。 */
  onUserMessage(nowMs = this.nowFn(), shippedOfflineSummary = false): void {
    if (!this.hydrated && this.hydratePromise) {
      this.pendingUserMessages.push({ nowMs, shippedOfflineSummary });
      return;
    }
    this.applyUserMessageLocked(nowMs, shippedOfflineSummary);
  }

  private applyUserMessageLocked(nowMs: number, shippedOfflineSummary: boolean): void {
    const rolled = this.recorder.recordInteraction(nowMs);
    if (rolled) void this.store.appendEvent(this.recorder.toSelfStateEvent(rolled));
    this.state.needs.social = Math.max(0, this.state.needs.social - 16);
    const rel = updateRelation(this.state.relation, "user_replied", nowMs);
    this.state.relation = rel.relation;
    // 主动搭话也会小幅缓和赌气剩余时长，并在清零时同步复位决策器
    if (this.annoyedRefusalUntilMs > nowMs) {
      this.annoyedRefusalUntilMs = Math.max(nowMs, this.annoyedRefusalUntilMs - 15_000);
      if (
        this.annoyedRefusalUntilMs <= nowMs &&
        this.decider.currentBehavior === "refuse_annoyed"
      ) {
        this.decider.forceBehavior("stand_idle", nowMs);
      }
    }
    if (shippedOfflineSummary) {
      this.offlineSummaryDelivered = true;
    }
    this.dirty = true;
  }

  /** 吸收服务端对话情绪事件，使回复情绪在慢/快 PAD 情绪场留有自然余韵。 */
  onConversationEmotion(emotion: Emotion, nowMs = this.nowFn()): void {
    const map: Record<
      Emotion,
      {
        dp: number;
        da: number;
        dd: number;
        proto?: "joy" | "sad" | "surprised" | "shy" | "annoyed";
      }
    > = {
      neutral: { dp: 0, da: 0, dd: 0 },
      happy: { dp: 0.28, da: 0.16, dd: 0.05, proto: "joy" },
      sad: { dp: -0.26, da: -0.14, dd: -0.12, proto: "sad" },
      confused: { dp: -0.05, da: 0.12, dd: -0.05 },
      surprised: { dp: 0.06, da: 0.34, dd: -0.04, proto: "surprised" },
      embarrassed: { dp: 0.12, da: 0.24, dd: -0.14, proto: "shy" },
      angry: { dp: -0.32, da: 0.28, dd: 0.18, proto: "annoyed" },
    };
    const delta = map[emotion];
    if (!delta || (delta.dp === 0 && delta.da === 0 && delta.dd === 0)) return;
    this.emotionField.applyPerturbation({
      delta: { p: delta.dp, a: delta.da, d: delta.dd },
      salience: 0.65,
      pulse: delta.proto ? { prototype: delta.proto, intensity: 0.45 } : undefined,
      source: "conversation",
      rule: `llm_emotion:${emotion}`,
      summary: `对话情绪同步（${emotion}）`,
      tsMs: nowMs,
    });
    this.lastEmotion = this.emotionField.sample();
  }

  /** 构建随 `chat.send` 发送给服务端的实时具身状态快照。 */
  buildBodyStateSnapshot(nowMs = this.nowFn()): BodyStateSnapshot {
    const snap = this.snapshot();
    const freshHighlights = this.recentHighlights
      .filter((item) => nowMs - item.tsMs <= HIGHLIGHT_TTL_MS)
      .slice(-2)
      .map((item) => item.text);
    const clampedEnergy = Math.min(100, Math.max(0, Math.round(this.state.needs.energy)));
    const out: BodyStateSnapshot = {
      activity: snap.activityWord,
      mood: snap.emotion.moodWord,
      energy: clampedEnergy,
      refusing: snap.refusing,
      relationTier: snap.relationTier,
      projectSummary: snap.projectSummary,
    };
    if (freshHighlights.length > 0) out.recentEvents = freshHighlights;
    if (snap.offlineSummary && !this.offlineSummaryDelivered) {
      out.offlineSummary = snap.offlineSummary;
    }
    if (this.userWorkSummary) {
      out.userWorkSummary = this.userWorkSummary;
    }
    return out;
  }

  private pushHighlight(text: string, nowMs: number): void {
    this.recentHighlights = [
      ...this.recentHighlights.filter((i) => nowMs - i.tsMs <= 5 * 60_000).slice(-3),
      { tsMs: nowMs, text },
    ];
  }

  /** 1 Hz 自主决策与状态积分步进（纯本地，不依赖服务端）。 */
  stepDecision(input: {
    nowMs?: number;
    hour?: number;
    focused: boolean;
    idleMs: number | null;
    cursorNovelty: boolean;
    externalAudioPlaying?: boolean | null;
  }): LifeformFrameState {
    const nowMs = input.nowMs ?? this.nowFn();
    const hour = input.hour ?? new Date(nowMs).getHours();
    this.currentFocused = input.focused;
    if (input.externalAudioPlaying !== undefined) {
      this.externalAudioPlaying = input.externalAudioPlaying;
    }

    const effParams = resolveEffectiveParams(this.state.personality);
    const remainingEmotionSec = Math.max(0, 1 - this.frameEmotionSteppedSec);
    this.frameEmotionSteppedSec = 0;
    if (remainingEmotionSec > 1e-4) {
      this.lastEmotion = this.emotionField.step(remainingEmotionSec);
    } else {
      this.lastEmotion = this.emotionField.sample();
    }
    this.state.mood = { fast: this.lastEmotion.fast, slow: this.lastEmotion.slow };
    this.state.lastSeenAtMs = nowMs;

    // 仅在看书循环态推进看书进度
    if (this.machine.behavior === "read_book" && this.machine.currentPhase === "loop") {
      const projRes = advanceProjects(this.state.projects, "read_book", 1, nowMs);
      this.state.projects = projRes.projects;
      if (projRes.completedNow) {
        this.dirty = true;
        void this.appendTrace({
          tsMs: nowMs,
          kind: "episode",
          source: "project",
          rule: "book_completed",
          summary: `读完了一本书（累计 ${projRes.completedNow.completedCount} 本）`,
        });
      }
    } else {
      const projRes = advanceProjects(this.state.projects, null, 1, nowMs);
      this.state.projects = projRes.projects;
    }

    // 交互反射锁定期结束后再交回 Utility AI 自主决策（阶段 4/5 恢复与回归）
    if (!this.draggingActive && nowMs >= this.reflexLockUntilMs) {
      const recentPokes = this.pokeTimestamps.filter((t) => nowMs - t <= POKE_WINDOW_MS).length;
      const decision = this.decider.step({
        nowMs,
        hour,
        focused: input.focused,
        idleMs: this.state.permissions.systemIdle ? input.idleMs : null,
        cursorNovelty: this.state.permissions.cursorMotion ? input.cursorNovelty : false,
        interacted: false,
        recentPokeCount: recentPokes,
        annoyedRefusalRemainingMs: Math.max(0, this.annoyedRefusalUntilMs - nowMs),
        needs: this.state.needs,
        mood: this.lastEmotion.pad,
        personality: effParams,
        relation: this.state.relation,
        projects: this.state.projects,
      });

      this.state.needs = decision.needs;
      if (decision.switched || this.machine.behavior !== decision.chosen) {
        this.machine.transitionTo(decision.chosen);
        const rolled = this.recorder.recordBehavior(decision.chosen, nowMs);
        if (rolled) void this.store.appendEvent(this.recorder.toSelfStateEvent(rolled));
        if (decision.reason) {
          this.dirty = true;
          void this.appendTrace({
            tsMs: nowMs,
            kind: "trace",
            source: "utility",
            rule: "behavior_switch",
            summary: decision.reason,
          });
        }
      }
    }

    // 统计当前行为累计时长并按节流保存
    const curBeh = this.machine.behavior;
    const prevStat = this.state.behaviorStats[curBeh] ?? {
      recentCount: 0,
      totalSeconds: 0,
      lastPlayedMs: null,
    };
    this.state.behaviorStats[curBeh] = {
      recentCount: prevStat.recentCount + (curBeh !== this.prevBehaviorForSound ? 1 : 0),
      totalSeconds: Number((prevStat.totalSeconds + 1).toFixed(1)),
      lastPlayedMs: nowMs,
    };
    this.prevBehaviorForSound = curBeh;
    this.dirty = true;
    void this.flushSave(nowMs, false);

    return this.snapshot();
  }

  /** 每帧高频步进（60/30 FPS）：推进姿态变体、翻页相位与情绪微衰减。 */
  stepFrame(dtSec: number, nowMs = this.nowFn()): LifeformFrameState {
    const snap = this.machine.step(dtSec * 1000);
    if (
      snap.behavior === "read_book" &&
      snap.propAnimPhase > 0.1 &&
      nowMs - this.lastPageSoundAt > 5000
    ) {
      this.lastPageSoundAt = nowMs;
      this.playSound("page_turn", nowMs);
    }
    this.frameEmotionSteppedSec += Math.max(0, dtSec);
    this.lastEmotion = this.emotionField.step(dtSec);
    return this.buildFrameState(snap);
  }

  snapshot(): LifeformFrameState {
    return this.buildFrameState(this.machine.step(0));
  }

  /** 退出应用前强制刷盘主体状态与当前会话摘要（未水合完成前严禁覆盖磁盘）。 */
  async shutdown(): Promise<void> {
    if (!this.hydrated) return;
    const nowMs = this.nowFn();
    const summary = this.recorder.flush(nowMs);
    await this.store.appendEvent(this.recorder.toSelfStateEvent(summary)).catch(() => undefined);
    await this.flushSave(nowMs, true);
  }

  private buildFrameState(snap: ReturnType<BehaviorStateMachine["step"]>): LifeformFrameState {
    const eff = resolveEffectiveParams(this.state.personality);
    const book = this.state.projects.find((p) => p.id === "read_book");
    const refusing: LifeformFrameState["refusing"] =
      snap.behavior === "refuse_tired"
        ? "tired"
        : snap.behavior === "refuse_annoyed"
          ? "annoyed"
          : "none";
    return {
      behavior: snap.behavior,
      activityWord: MVL_BEHAVIORS[snap.behavior].activityWord,
      propAnimPhase: snap.propAnimPhase,
      emotion: this.lastEmotion,
      baselinePleasure: eff.baselinePleasure,
      energyNorm: this.state.needs.energy / 100,
      dozing: snap.behavior === "doze" || snap.behavior === "refuse_tired",
      refusing,
      projectSummary: describeProjectProgress(book),
      relationTier: relationTierWord(this.state.relation),
      offlineSummary: this.offlineSummary,
      microAudioEnabled: this.microAudioEnabled,
      visualEmotesEnabled: this.visualEmotesEnabled,
    };
  }

  private playSound(kind: MicroSoundKind, nowMs: number): void {
    this.audio.play(
      kind,
      {
        enabled: this.microAudioEnabled,
        focused: this.currentFocused,
        audioPlaybackPermitted: this.state.permissions.audioPlayback,
        externalAudioPlaying: this.externalAudioPlaying,
      },
      nowMs,
    );
  }

  private async appendTrace(evt: Omit<SelfStateEvent, "id">): Promise<void> {
    this.eventSeq += 1;
    await this.store
      .appendEvent({
        id: `evt-${evt.tsMs}-${this.eventSeq}`,
        ...evt,
      })
      .catch(() => undefined);
  }

  private async flushSave(nowMs: number, force: boolean): Promise<void> {
    if (!this.hydrated || !this.dirty) return;
    if (!force && nowMs - this.lastSavedAt < SAVE_THROTTLE_MS) return;
    this.dirty = false;
    this.lastSavedAt = nowMs;
    await this.store.save(this.state).catch(() => {
      this.dirty = true;
    });
  }
}
