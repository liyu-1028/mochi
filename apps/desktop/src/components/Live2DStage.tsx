/**
 * Live2DStage —— 高工艺 2.5D Live2D + 混合态（常驻角落 / 互动陪伴特写）具身舞台（L0）。
 *
 * 完整接入已验证的 S1–S3 生命内核：
 * - S1：BreathingController（呼气末停顿生理呼吸）、BlinkController（40/80ms 眨眼 + 视线耦合）、
 *       HierarchicalGazeController（弹道扫视 + 专注/害羞回避）；
 * - S2：快慢两层 PAD 情绪场连续映射眉眼嘴角与真实 ParamCheek 脸红；
 * - S3：LifeformRuntime（1 Hz 承诺 Utility AI、看书扫视、五阶段摸头/连戳赌气拒绝/安抚修复、
 *       Rust 跨平台拖拽悬垂物理、本地静默门控微声与 selfstate 持久化）；
 * - 混合态：平时透明背景轻驻角落（30fps，空白穿透），互动/对话/手动展开时平滑切换为
 *       柔和氛围光陪伴特写画框（60fps，胸像推近，实时口型与微表情清晰可读）。
 */
import {
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { focusGuard } from "../brain/focusGuard";
import {
  publishBodyStateSnapshot,
  publishPendingReunion,
  publishPendingWorkCare,
  subscribeUserChat,
} from "../brain/lifeformBridge";
import {
  WorkIntensityTracker,
  type ScreenStatusSample,
  type WorkCareType,
} from "../brain/workIntensity";
import { LifeformRuntime } from "../brain/lifeformRuntime";
import {
  AWAY_IDLE_MIN_MS,
  WALL_CLOCK_SLEEP_JUMP_MS,
  type ReunionEvent,
  type ReunionTrigger,
} from "../brain/reunion";
import { BlinkController } from "../character/blink";
import { HierarchicalGazeController, normalizeGaze, type StageRect } from "../character/gaze";
import {
  computeAmbientAtmosphere,
  type AmbientAtmosphere,
} from "../character/live2d/ambientLighting";
import { Live2DDriver } from "../character/live2d/live2dDriver";
import {
  applyCueOverlayToParams,
  Live2DCuePlayer,
  MOTION_GROUP_CUES,
} from "../character/live2d/live2dCueOverlay";
import {
  computeLive2DParamTargets,
  Live2DParamSmoother,
  type HybridViewMode,
} from "../character/live2d/live2dParamMapper";
import { MOUTH_CLOSED, onDelta, stepMouth, volumeToOpen } from "../character/mouth";
import {
  EVENT_STAGE_PREFS_CHANGED,
  loadStagePrefs,
  type StagePrefs,
} from "../character/stagePrefs";
import { ttsPlayer } from "../character/ttsPlayer";
import { BreathingController } from "../character/breathing";
import { getCursor, reportCursor } from "../passthrough/cursorTracker";
import { useConversation } from "../store/conversation";
import { useTTSState } from "../hooks/useTTS";
import { useSettings } from "../store/settings";
import { CharacterBadge } from "./CharacterBadge";
import { EVENT_LIFEFORM_PREFS_CHANGED, type LifeformPrefsPatch } from "../hooks/useLifeformPrefs";

export interface Live2DStageProps {
  /** Live2D `.model3.json` 入口 URL（支持内置 `/live2d/...` 与用户导入 `/user-skins/...`） */
  modelUrl: string;
  /** 仅用于开发态观测展示 */
  skinLabel?: string;
  interactionOpen: boolean;
  onActivate: () => void;
  onContextMenu: (x: number, y: number) => void;
  onModelReady?: (width: number, height: number) => void;
  onFallback?: () => void;
  onHitTestReady?: (hitTest: ((x: number, y: number) => boolean) | null) => void;
  /** 通知外层同步混合态窗口尺寸（ambient 紧凑全身 / companion 展开画框） */
  onHybridModeChange?: (mode: HybridViewMode) => void;
}

const CLICK_DRAG_THRESHOLD = 4;
const COMPANION_LINGER_MS = 2200;

export function Live2DStage({
  modelUrl,
  skinLabel,
  interactionOpen,
  onActivate,
  onContextMenu,
  onModelReady,
  onFallback,
  onHitTestReady,
  onHybridModeChange,
}: Live2DStageProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const driverRef = useRef<Live2DDriver | null>(null);
  const lifeformRef = useRef<LifeformRuntime | null>(null);
  const pendingLocalCueRef = useRef<string | null>(null);
  const mouthRef = useRef(MOUTH_CLOSED);
  const dragMotionRef = useRef({ vx: 0, vy: 0, dragging: false });
  const stageRectRef = useRef<{ rect: StageRect; at: number } | null>(null);

  const [ready, setReady] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const [pinnedCompanion, setPinnedCompanion] = useState(false);
  const [lingerCompanion, setLingerCompanion] = useState(false);
  const [focusQuiet, setFocusQuiet] = useState(false);
  const [atmosphere, setAtmosphere] = useState<AmbientAtmosphere>(() =>
    computeAmbientAtmosphere(new Date().getHours(), { p: 0.1, a: 0, d: 0 }, "none"),
  );
  const [statusBadge, setStatusBadge] = useState<{ activity: string; mood: string }>({
    activity: "待机",
    mood: "平静",
  });

  const state = useConversation((s) => s.characterState);
  const conversationEmotion = useConversation((s) => s.emotion);
  const conversationEmotionSeq = useConversation((s) => s.emotionSeq);
  const ttsPlaying = useTTSState((s) => s.playing);
  const ttsPreparing = useTTSState((s) => s.preparing);
  const lastTextDelta = useConversation((s) => s.lastTextDelta);
  const lastTextDeltaAt = useConversation((s) => s.lastTextDeltaAt);
  const powerSave = useSettings((s) => s.powerSave);

  const effectiveState = ttsPlaying ? "talking" : state;
  // 说话活跃周期覆盖：文字流式输出 + 云端 TTS 合成在途 + 真实音频播报，彻底消除时延空档导致特写反复横跳
  const speechActive = effectiveState === "talking" || ttsPreparing;
  const companionActive = interactionOpen || speechActive;
  const interactionOpenRef = useRef(interactionOpen);
  interactionOpenRef.current = interactionOpen;
  const effectiveStateRef = useRef(effectiveState);
  effectiveStateRef.current = effectiveState;
  const speechActiveRef = useRef(speechActive);
  speechActiveRef.current = speechActive;
  const ttsPlayingRef = useRef(ttsPlaying);
  ttsPlayingRef.current = ttsPlaying;
  const powerSaveRef = useRef(powerSave);
  powerSaveRef.current = powerSave;
  const modelUrlRef = useRef(modelUrl);
  modelUrlRef.current = modelUrl;
  const skinLabelRef = useRef(skinLabel);
  skinLabelRef.current = skinLabel;

  // 聊天收起或语音播报结束后统一保留 2.2s 余韵再柔缓收拢，避免神态尚未落定或 TTS 延迟瞬间闪退全貌
  const prevCompanionActiveRef = useRef(companionActive);
  useEffect(() => {
    let timer: number | undefined;
    if (prevCompanionActiveRef.current && !companionActive) {
      setLingerCompanion(true);
      timer = window.setTimeout(() => setLingerCompanion(false), COMPANION_LINGER_MS);
    } else if (companionActive) {
      setLingerCompanion(false);
    }
    prevCompanionActiveRef.current = companionActive;
    return () => {
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, [companionActive]);

  const hybridMode: HybridViewMode =
    pinnedCompanion || lingerCompanion || companionActive ? "companion" : "ambient";
  const hybridModeRef = useRef<HybridViewMode>(hybridMode);
  hybridModeRef.current = hybridMode;

  useEffect(() => {
    onHybridModeChange?.(hybridMode);
  }, [hybridMode, onHybridModeChange]);

  // 1. 初始化 Live2DDriver 并加载本地样板模型
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    let alive = true;
    setReady(false);
    setFailed(null);

    let driver: Live2DDriver;
    try {
      driver = new Live2DDriver(el);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setFailed(msg);
      onFallback?.();
      return;
    }
    driverRef.current = driver;

    const ro = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (!entry) return;
      driver.resize(entry.contentRect.width, entry.contentRect.height);
    });
    ro.observe(el);

    void driver
      .loadModel(modelUrl)
      .then((dims) => {
        if (!alive) return;
        setReady(true);
        onModelReady?.(dims.width, dims.height);
      })
      .catch((err) => {
        if (!alive) return;
        const msg = err instanceof Error ? err.message : String(err);
        console.warn("[mochi] Live2D 模型加载失败：", msg);
        setFailed(msg);
        onFallback?.();
      });

    return () => {
      alive = false;
      if (import.meta.env.DEV) {
        const devWin = window as unknown as Record<string, unknown>;
        delete devWin.__mochiTriggerReunion;
        delete devWin.__mochiTriggerWorkCare;
      }
      ro.disconnect();
      driverRef.current = null;
      driver.dispose();
    };
  }, [modelUrl, onModelReady, onFallback]);

  // 2. 命中判定回调：空白透明区域穿透到桌面，角色本体可点击互动
  useEffect(() => {
    onHitTestReady?.((x, y) => {
      // 展开陪伴画框时整张氛围卡片可交互；常驻角落态仅角色本体命中
      if (hybridModeRef.current === "companion") return true;
      const driver = driverRef.current;
      if (!driver) return true;
      return driver.hitTestAt(x, y) !== null;
    });
    return () => onHitTestReady?.(null);
  }, [onHitTestReady]);

  // 3. 同步口型文本 delta
  useEffect(() => {
    if (lastTextDeltaAt > 0) {
      mouthRef.current = onDelta(mouthRef.current, lastTextDelta);
    }
  }, [lastTextDeltaAt, lastTextDelta]);

  // 3b. 服务端对话情绪同步至本地快慢情绪场（L3 双向统一；按 emotionSeq 触发，连续同情绪不丢失）
  useEffect(() => {
    if (!ready || !conversationEmotion || conversationEmotionSeq === 0) return;
    lifeformRef.current?.onConversationEmotion(conversationEmotion);
  }, [ready, conversationEmotion, conversationEmotionSeq]);

  // 4. 追踪窗口内光标
  useEffect(() => {
    if (!ready) return;
    const onMove = (e: MouseEvent) => reportCursor(e.clientX, e.clientY);
    window.addEventListener("mousemove", onMove);
    return () => window.removeEventListener("mousemove", onMove);
  }, [ready]);

  // 5. 挂载 S3 LifeformRuntime（1 Hz 自主决策、双端感知、拖拽物理与设置广播）
  useEffect(() => {
    if (!ready) return;
    const rt = new LifeformRuntime();
    lifeformRef.current = rt;
    let alive = true;
    let lastWallTickMs = Date.now();
    let lastSleepAtMs: number | null = null;
    let maxIdleSeenMs = 0;
    const workTracker = new WorkIntensityTracker();
    let lastScreenPollAtMs = 0;
    let cachedScreenAsleep: boolean | null = null;
    let companionPrefs: StagePrefs = loadStagePrefs();

    const handleReunion = (reunion: ReunionEvent | null, opts: { bypassFocus?: boolean } = {}) => {
      if (!alive || !reunion) return;
      workTracker.resetSession();
      rt.setUserWorkSummary(null);
      const fg = focusGuard.getState();
      if (
        !companionPrefs.reunionGreetingEnabled ||
        (!opts.bypassFocus && (fg.active || fg.protected))
      ) {
        publishBodyStateSnapshot(rt.buildBodyStateSnapshot());
        return;
      }
      // 见面瞬间先做自然肢体挥手，LLM 问候交由服务端 companion.signal 生成（无本地模板兜底）
      pendingLocalCueRef.current = "wave";
      const snap = rt.snapshot();
      setStatusBadge({ activity: snap.activityWord, mood: snap.emotion.moodWord });
      setAtmosphere(
        computeAmbientAtmosphere(new Date().getHours(), snap.emotion.slow, snap.refusing),
      );
      publishBodyStateSnapshot(rt.buildBodyStateSnapshot());
      publishPendingReunion(reunion);
    };

    void rt
      .hydrate()
      .then((res) => {
        if (!alive) return;
        const initialEmotion = useConversation.getState().emotion;
        if (initialEmotion) rt.onConversationEmotion(initialEmotion);
        publishBodyStateSnapshot(rt.buildBodyStateSnapshot());
        if (res.reunion) handleReunion(res.reunion);
      })
      .catch(() => undefined);
    const unsubChat = subscribeUserChat((_text, meta) => {
      if (!alive) return;
      rt.onUserMessage(undefined, meta.shippedOfflineSummary);
      publishBodyStateSnapshot(rt.buildBodyStateSnapshot());
    });

    if (import.meta.env.DEV) {
      const devWin = window as unknown as Record<string, unknown>;
      devWin.__mochiTriggerReunion = (
        awayMinutes: number,
        trigger: ReunionTrigger = "system_wake",
      ) => {
        const now = Date.now();
        const departed = now - Math.max(1, awayMinutes) * 60_000;
        return rt.onSystemWake(departed, now, trigger, { force: true }).then((evt) => {
          handleReunion(evt, { bypassFocus: true });
          return evt;
        });
      };
      devWin.__mochiTriggerWorkCare = (
        careType: WorkCareType = "overwork_break",
        overrides: Partial<{
          activeMinutes: number;
          appCategory: string;
          localHour: number;
        }> = {},
      ) => {
        const now = Date.now();
        const evt = {
          careType,
          occurredAtMs: now,
          activeMinutes: overrides.activeMinutes ?? (careType === "late_night_care" ? 42 : 58),
          intensity: "high" as const,
          avgApm: 72,
          appCategory: overrides.appCategory ?? "ide",
          localHour:
            overrides.localHour ?? (careType === "late_night_care" ? 1 : new Date(now).getHours()),
          dedupeKey: `dev:${careType}`,
        };
        publishPendingWorkCare(evt);
        return evt;
      };
    }

    let lastCursor = getCursor();
    let decisionInFlight = false;
    const timer = window.setInterval(async () => {
      if (!alive || decisionInFlight) return;
      decisionInFlight = true;
      try {
        const nowWall = Date.now();
        const wallGapMs = nowWall - lastWallTickMs;
        const prevWallTick = lastWallTickMs;
        lastWallTickMs = nowWall;

        // 跨平台休眠兜底：墙钟跃迁 ≥ 5 分钟说明电脑合盖/暂停过（即使未收到 OS 事件）
        if (wallGapMs >= WALL_CLOCK_SLEEP_JUMP_MS) {
          const departed = lastSleepAtMs ?? prevWallTick;
          lastSleepAtMs = null;
          maxIdleSeenMs = 0;
          const evt = await rt.onSystemWake(departed, nowWall, "system_wake").catch(() => null);
          handleReunion(evt);
        }

        const perms = rt.currentState.permissions;
        let idleMs: number | null = null;
        let externalAudioPlaying: boolean | null = null;
        let windowCategory: string | null = null;
        let inputRateApm: number | null = null;
        let sampleProtected = false;
        const focusState = focusGuard.getState();
        if (isTauri() && !document.hidden && !focusState.protected) {
          const needPerception = perms.windowCategory || perms.inputRate || perms.audioPlayback;
          const needScreen = nowWall - lastScreenPollAtMs >= 10_000;
          if (needScreen) lastScreenPollAtMs = nowWall;

          const [sampledIdle, sample, screenSample] = await Promise.all([
            perms.systemIdle
              ? invoke<number | null>("system_idle_ms").catch(() => null)
              : Promise.resolve(null),
            needPerception
              ? invoke<{
                  windowCategory: string | null;
                  inputRateApm: number | null;
                  audioPlaying: boolean | null;
                  protected?: boolean;
                }>("sample_perception", {
                  query: {
                    windowCategory: perms.windowCategory,
                    inputRate: perms.inputRate,
                    audioPlayback: perms.audioPlayback,
                  },
                }).catch(() => null)
              : Promise.resolve(null),
            needScreen
              ? invoke<ScreenStatusSample>("sample_screen_status").catch(() => null)
              : Promise.resolve(null),
          ]);
          idleMs = sampledIdle;
          windowCategory = sample?.windowCategory ?? null;
          inputRateApm = sample?.inputRateApm ?? null;
          externalAudioPlaying = sample?.audioPlaying ?? null;
          sampleProtected = sample?.protected === true;
          if (screenSample) cachedScreenAsleep = screenSample.screenAsleep;
        } else {
          // 窗口隐藏或密码保护期间跳过采样时清空缓存，避免沿用陈旧息屏状态
          cachedScreenAsleep = null;
        }
        if (!alive) return;

        // 离开桌面 ≥ 15 分钟后再回到键鼠前，也视作短暂分开后再见面
        if (idleMs !== null) {
          if (idleMs >= 10_000) {
            maxIdleSeenMs = Math.max(maxIdleSeenMs, idleMs);
          } else if (maxIdleSeenMs >= AWAY_IDLE_MIN_MS) {
            const departed = nowWall - maxIdleSeenMs;
            maxIdleSeenMs = 0;
            const evt = await rt
              .onSystemWake(departed, nowWall, "return_from_away")
              .catch(() => null);
            handleReunion(evt);
          } else {
            maxIdleSeenMs = 0;
          }
        }

        const latestFocus = focusGuard.getState();
        const focusedNow = latestFocus.active;
        const workTelemetryAllowed =
          companionPrefs.workCareEnabled || companionPrefs.lateNightCareEnabled;
        const workRes = workTracker.step({
          nowMs: nowWall,
          localHour: new Date(nowWall).getHours(),
          systemIdleMs: idleMs,
          inputRateApm,
          windowCategory,
          screenAsleep: cachedScreenAsleep,
          focusGuarded: focusedNow || latestFocus.protected || sampleProtected,
          prefs: {
            workCareEnabled: companionPrefs.workCareEnabled,
            lateNightCareEnabled: companionPrefs.lateNightCareEnabled,
          },
        });
        // 用户关闭全部工作关怀开关时，不向服务端/LLM 上报工作强度遥测摘要
        rt.setUserWorkSummary(workTelemetryAllowed ? workRes.snapshot.summary : null);
        if (workRes.careEvent) {
          publishPendingWorkCare(workRes.careEvent);
        }

        const cur = getCursor();
        const cursorNovelty =
          perms.cursorMotion &&
          cur.fresh &&
          lastCursor.fresh &&
          Math.hypot(cur.x - lastCursor.x, cur.y - lastCursor.y) > 90;
        lastCursor = cur;

        const snap = rt.stepDecision({
          focused: focusedNow,
          idleMs,
          cursorNovelty,
          externalAudioPlaying,
        });
        setStatusBadge({ activity: snap.activityWord, mood: snap.emotion.moodWord });
        publishBodyStateSnapshot(rt.buildBodyStateSnapshot());
        setAtmosphere(
          computeAmbientAtmosphere(new Date().getHours(), snap.emotion.slow, snap.refusing),
        );
        // 专注模式自动低调收拢：未打开聊天且非说话/语音播报期时自动退出特写钉选，轻柔退居角落
        const chatActive = interactionOpenRef.current;
        const talkingNow = speechActiveRef.current;
        if (focusedNow && !chatActive && !talkingNow) {
          setPinnedCompanion(false);
          setFocusQuiet(true);
        } else {
          setFocusQuiet(false);
        }

        if (import.meta.env.DEV) {
          (window as unknown as Record<string, unknown>).__mochiLifeform = {
            renderer: "live2d",
            skin: skinLabelRef.current ?? modelUrlRef.current,
            capabilities: driverRef.current?.modelCapabilities ?? null,
            hybridMode: hybridModeRef.current,
            focusQuiet: focusedNow && !chatActive,
            externalAudioPlaying,
            behavior: snap.behavior,
            activity: snap.activityWord,
            mood: snap.emotion.moodWord,
            refusing: snap.refusing,
            project: snap.projectSummary,
            relation: snap.relationTier,
            needs: rt.currentState.needs,
            offlineSummary: snap.offlineSummary,
            work: workRes.snapshot,
          };
        }
      } finally {
        decisionInFlight = false;
      }
    }, 1000);

    const applyPrefsPatch = (payload: LifeformPrefsPatch) => {
      if (!alive) return;
      if (payload.permissions) void rt.updatePermissions(payload.permissions);
      if (payload.resetPersonality) {
        void rt.resetPersonality();
      } else if (payload.sliders) {
        void rt.updatePersonalitySliders(payload.sliders);
      }
      rt.setPreferences({
        microAudioEnabled: payload.microAudioEnabled,
        visualEmotesEnabled: payload.visualEmotesEnabled,
      });
    };

    const unlisteners: Array<() => void> = [];
    if (isTauri()) {
      void listen<{
        vx: number;
        vy: number;
        ax: number;
        ay: number;
        dragging: boolean;
        ended: boolean;
      }>("mochi:window-motion", ({ payload }) => {
        if (!alive) return;
        dragMotionRef.current = {
          vx: payload.vx,
          vy: payload.vy,
          dragging: payload.dragging,
        };
        rt.onDragMotion(payload.dragging, payload.ended);
      })
        .then((fn) => {
          if (!alive) {
            fn();
            return;
          }
          unlisteners.push(fn);
        })
        .catch(() => undefined);

      void listen<{ kind: "sleep" | "wake"; tsMs: number }>(
        "mochi:system-lifecycle",
        ({ payload }) => {
          if (!alive) return;
          if (payload.kind === "sleep") {
            lastSleepAtMs = payload.tsMs;
            void rt.onSystemSleep(payload.tsMs).catch(() => undefined);
          } else if (payload.kind === "wake") {
            const departed = lastSleepAtMs ?? lastWallTickMs;
            lastSleepAtMs = null;
            lastWallTickMs = payload.tsMs;
            maxIdleSeenMs = 0;
            void rt
              .onSystemWake(departed, payload.tsMs, "system_wake")
              .then(handleReunion)
              .catch(() => undefined);
          }
        },
      )
        .then((fn) => {
          if (!alive) {
            fn();
            return;
          }
          unlisteners.push(fn);
        })
        .catch(() => undefined);

      void listen<LifeformPrefsPatch>(EVENT_LIFEFORM_PREFS_CHANGED, ({ payload }) => {
        applyPrefsPatch(payload);
      })
        .then((fn) => {
          if (!alive) {
            fn();
            return;
          }
          unlisteners.push(fn);
        })
        .catch(() => undefined);

      void listen<StagePrefs>(EVENT_STAGE_PREFS_CHANGED, ({ payload }) => {
        if (payload) companionPrefs = payload;
      })
        .then((fn) => {
          if (!alive) {
            fn();
            return;
          }
          unlisteners.push(fn);
        })
        .catch(() => undefined);
    } else {
      const onPrefsEvent = (evt: Event) => {
        const detail = (evt as CustomEvent<LifeformPrefsPatch>).detail;
        if (detail) applyPrefsPatch(detail);
      };
      const onStagePrefsEvent = (evt: Event) => {
        const detail = (evt as CustomEvent<StagePrefs>).detail;
        if (detail) companionPrefs = detail;
      };
      window.addEventListener(EVENT_LIFEFORM_PREFS_CHANGED, onPrefsEvent);
      window.addEventListener(EVENT_STAGE_PREFS_CHANGED, onStagePrefsEvent);
      unlisteners.push(() => {
        window.removeEventListener(EVENT_LIFEFORM_PREFS_CHANGED, onPrefsEvent);
        window.removeEventListener(EVENT_STAGE_PREFS_CHANGED, onStagePrefsEvent);
      });
    }

    return () => {
      alive = false;
      if (import.meta.env.DEV) {
        const devWin = window as unknown as Record<string, unknown>;
        delete devWin.__mochiTriggerReunion;
        delete devWin.__mochiTriggerWorkCare;
      }
      window.clearInterval(timer);
      unsubChat();
      for (const un of unlisteners) un();
      publishBodyStateSnapshot(null);
      void rt.shutdown().catch(() => undefined);
      lifeformRef.current = null;
    };
  }, [ready]);

  // 6. 60/30 FPS 实时渲染与生命参数驱动循环
  useEffect(() => {
    if (!ready) return;
    const breath = new BreathingController();
    const blink = new BlinkController();
    const gaze = new HierarchicalGazeController();
    const smoother = new Live2DParamSmoother();
    const cuePlayer = new Live2DCuePlayer();

    let raf = 0;
    let lastNow = performance.now();
    let lastRenderAt = 0;
    let elapsedSec = 0;

    const loop = (nowMs: number) => {
      raf = requestAnimationFrame(loop);
      const driver = driverRef.current;
      const rt = lifeformRef.current;
      if (!driver || !rt) return;

      const mode = hybridModeRef.current;
      let targetFps = 30;
      if (mode === "companion") targetFps = 60;
      if (powerSaveRef.current) targetFps = 20;
      const minIntervalMs = 1000 / targetFps;
      if (nowMs - lastRenderAt < minIntervalMs - 1) return;
      const dtMs = Math.min(100, Math.max(1, nowMs - lastNow));
      const dtSec = dtMs / 1000;
      lastNow = nowMs;
      lastRenderAt = nowMs;
      elapsedSec += dtSec;

      const snap = rt.stepFrame(dtSec, Date.now());
      const focused = focusGuard.getState().active;
      const speaking = effectiveStateRef.current === "talking" || ttsPlayingRef.current;

      // 呼吸与眨眼生理调制
      breath.setModulation({
        energy: snap.energyNorm,
        arousal: snap.emotion.pad.a,
        speaking,
      });
      const breathSample = breath.step(dtSec);
      const breath01 = Math.min(1, Math.max(0, 0.5 + breathSample.chest * 0.42));

      // 光标视线 + 专注回避 + 害羞移开
      const container = containerRef.current;
      let rawGaze = { x: 0, y: 0 };
      if (container) {
        let cached = stageRectRef.current;
        if (!cached || nowMs - cached.at > 250) {
          cached = { rect: container.getBoundingClientRect(), at: nowMs };
          stageRectRef.current = cached;
        }
        const cur = getCursor();
        if (cur.fresh && !snap.dozing) {
          rawGaze = normalizeGaze(cur.x, cur.y, cached.rect, 0.95);
        }
      }
      gaze.setSource("interaction", rawGaze);
      gaze.setAvoidanceContext({
        focused,
        shy: snap.emotion.dominant === "shy",
        speaking,
      });
      const gazeOut = gaze.step(dtSec);
      if (gazeOut.saccadeShiftDeg > 15) blink.onGazeShift(gazeOut.saccadeShiftDeg);
      if (gazeOut.avertBlinkRequested) blink.triggerNow();

      blink.setState({ arousal: snap.emotion.pad.a });
      const blinkClosed = blink.step(dtSec, !snap.dozing);
      const blinkOpen = Math.max(0, 1 - blinkClosed - gazeOut.eyelidFollow * 0.45);

      // 语音/文本口型
      let mouthOpen = 0;
      if (ttsPlayingRef.current) {
        mouthOpen = volumeToOpen(ttsPlayer.level());
        mouthRef.current = MOUTH_CLOSED;
      } else {
        mouthRef.current = stepMouth(mouthRef.current, dtMs);
        mouthOpen = mouthRef.current.open;
      }

      // 触发本地无延迟重逢肢体招呼（如 wave），同步触发模型内置 TapBody 动作组与服务端表现一致
      if (pendingLocalCueRef.current) {
        const localCue = pendingLocalCueRef.current;
        pendingLocalCueRef.current = null;
        const accepted = cuePlayer.trigger(localCue);
        const hasTapBody = driver.modelCapabilities?.motionGroups.includes("TapBody") ?? false;
        if (accepted && hasTapBody && MOTION_GROUP_CUES.has(localCue)) {
          driver.playMotionGroup("TapBody");
        }
      }

      // 排水服务端流式 [[cue:...]] 语义动作：遵守协议 §5.6 ttlMs 过期丢弃并逐条应用
      const conv = useConversation.getState();
      if (conv.pendingCues.length > 0) {
        const queued = conv.pendingCues;
        const nowEpochMs = Date.now();
        conv.consumePendingCues(queued.length);
        const hasTapBody = driver.modelCapabilities?.motionGroups.includes("TapBody") ?? false;
        for (const item of queued) {
          if (nowEpochMs - item.ts > item.cue.ttlMs) continue;
          const bodyActionId = item.cue.channels.body?.actionId;
          if (bodyActionId) {
            const accepted = cuePlayer.trigger(bodyActionId);
            if (accepted && hasTapBody && MOTION_GROUP_CUES.has(bodyActionId)) {
              driver.playMotionGroup("TapBody");
            }
          }
          if (item.cue.channels.face?.emotion) {
            rt.onConversationEmotion(item.cue.channels.face.emotion);
          }
        }
      }
      const cueDelta = cuePlayer.step(dtSec);

      driver.setHybridMode(mode);
      const baseTargets = computeLive2DParamTargets({
        dtSec,
        timeSec: elapsedSec,
        behavior: snap.behavior,
        emotion: snap.emotion,
        baselinePleasure: snap.baselinePleasure,
        energyNorm: snap.energyNorm,
        gazeX: gazeOut.eyeX,
        gazeY: gazeOut.eyeY,
        breath01,
        blinkOpen,
        mouthOpen,
        dragVx: dragMotionRef.current.vx,
        dragVy: dragMotionRef.current.vy,
        dragging: dragMotionRef.current.dragging,
        visualEmotesEnabled: snap.visualEmotesEnabled,
        hybridMode: mode,
      });
      const targets = applyCueOverlayToParams(baseTargets, cueDelta, {
        visualEmotesEnabled: snap.visualEmotesEnabled,
      });
      const smoothed = smoother.step(targets, dtSec);
      driver.renderFrame(dtMs, smoothed);
    };

    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [ready]);

  // 7. 鼠标点击 / 摸头 / 戳脸 / 拖拽窗体交互
  const dragOriginRef = useRef<{ x: number; y: number } | null>(null);
  const didDragRef = useRef(false);
  const pokeTimesRef = useRef<number[]>([]);

  const handlePointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    if ((e.target as HTMLElement).closest(".live2d-mode-pill")) return;
    const hit = driverRef.current?.hitTestAt(e.clientX, e.clientY);
    if (!hit && hybridMode !== "companion") return;
    didDragRef.current = false;
    dragOriginRef.current = { x: e.clientX, y: e.clientY };
  };

  const handlePointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const origin = dragOriginRef.current;
    if (!origin) return;
    if (Math.hypot(e.clientX - origin.x, e.clientY - origin.y) >= CLICK_DRAG_THRESHOLD) {
      didDragRef.current = true;
      dragOriginRef.current = null;
      if (isTauri()) {
        void getCurrentWindow()
          .startDragging()
          .catch(() => undefined);
      }
    }
  };

  const handleClick = (e: ReactMouseEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    if ((e.target as HTMLElement).closest(".live2d-mode-pill")) return;
    if (didDragRef.current) {
      didDragRef.current = false;
      dragOriginRef.current = null;
      return;
    }
    dragOriginRef.current = null;
    const zone = driverRef.current?.hitTestAt(e.clientX, e.clientY);
    if (!zone) {
      if (hybridMode === "companion") {
        onActivate();
      }
      return;
    }

    const now = Date.now();
    const rt = lifeformRef.current;
    const syncInstantUi = () => {
      if (!rt) return;
      const snap = rt.snapshot();
      setStatusBadge({ activity: snap.activityWord, mood: snap.emotion.moodWord });
      setAtmosphere(
        computeAmbientAtmosphere(new Date().getHours(), snap.emotion.slow, snap.refusing),
      );
      publishBodyStateSnapshot(rt.buildBodyStateSnapshot(now));
    };

    if (zone === "Head") {
      // 轻抚头顶：立即进入享受蹭动/脸红（或安抚赌气）
      rt?.onTouch("Head", false, now);
      pokeTimesRef.current = [];
      syncInstantUi();
      return;
    }
    if (zone === "Face") {
      // 戳脸：10 秒内连戳 ≥3 次立刻进入赌气拒绝态（赌气时不播开心 TapBody 动作以免覆盖神态）
      pokeTimesRef.current = [...pokeTimesRef.current.filter((t) => now - t < 10_000), now];
      const repeated = pokeTimesRef.current.length >= 3;
      rt?.onTouch("Face", repeated, now);
      syncInstantUi();
      if (!repeated && rt?.snapshot().refusing !== "annoyed") {
        driverRef.current?.playMotionGroup("TapBody");
      }
      return;
    }
    // 点击身体：打开聊天并自然进入互动陪伴展开态
    rt?.onTouch("Body", false, now);
    syncInstantUi();
    onActivate();
  };

  const handleContextMenu = (e: ReactMouseEvent<HTMLDivElement>) => {
    e.preventDefault();
    onContextMenu(e.clientX, e.clientY);
  };

  const stageStyle = {
    "--l2d-glow": atmosphere.glowColor,
    "--l2d-bg-top": atmosphere.bgTop,
    "--l2d-bg-bottom": atmosphere.bgBottom,
    "--l2d-border": atmosphere.borderColor,
    "--l2d-dot": atmosphere.dotColor,
  } as CSSProperties;

  return (
    <div
      ref={containerRef}
      className={`character-stage live2d-stage live2d-stage--${hybridMode}${focusQuiet ? " live2d-stage--focus-quiet" : ""}${failed ? " character-stage--failed" : ""}`}
      style={stageStyle}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onClick={handleClick}
      onContextMenu={handleContextMenu}
    >
      {/* 混合态柔和氛围画框：常驻态完全透明，互动/展开态淡入温润光影与极简状态角标 */}
      <div className="live2d-backdrop" aria-hidden="true" />

      {hybridMode === "companion" && ready && !failed ? (
        <div className="live2d-status-chip" aria-live="polite">
          <span className="live2d-status-chip__dot" />
          <span>
            {statusBadge.activity} · {statusBadge.mood}
          </span>
        </div>
      ) : null}

      {ready && !failed ? (
        <button
          type="button"
          className="live2d-mode-pill"
          onClick={(e) => {
            e.stopPropagation();
            setPinnedCompanion((v) => !v);
          }}
          title={hybridMode === "companion" ? "收拢为桌面角落轻驻态" : "展开为半身特写陪伴画框"}
        >
          {hybridMode === "companion" ? "轻驻" : "特写"}
        </button>
      ) : null}

      {failed ? <CharacterBadge /> : null}
    </div>
  );
}
