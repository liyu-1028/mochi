/**
 * conversation store —— 事件协议 → UI 状态 的唯一归约器。
 *
 * 纯状态逻辑（不持有 WebSocket 实例），便于 vitest 直测。
 * 未知事件类型一律忽略（协议 §1.3 前向兼容）。
 */
import {
  EVENT_TYPES,
  type CharacterCueData,
  type CharacterState,
  type Emotion,
  type ServerEvent,
} from "@mochi/protocol";
import { create } from "zustand";
import type { ConnectionStatus } from "../ws/WebSocketClient";

const ACTIVE_SESSION_KEY = "mochi.activeSessionId";

/** 沿用已有 default 历史；之后只持久化当前会话选择，不持久化流式状态。 */
function readActiveSessionId(): string {
  try {
    return window.localStorage.getItem(ACTIVE_SESSION_KEY) || "default";
  } catch {
    return "default";
  }
}

export interface ChatMessage {
  id: string;
  role: "user" | "assistant";
  text: string;
  streaming: boolean;
  /** 历史回显消息（hydrateHistory 注入）：不以气泡形式在主界面闪现，
      仅在聊天回忆面板回顾（测试报告 2026-08-05 Bug 3）。 */
  fromHistory?: boolean;
  silenced?: boolean;
}

/** 工具调用的 UI 视图状态（M1-S4，6.5/6.6）：working 期间的 chip 与确认框数据源。 */
export type ToolCallStatus = "confirming" | "running" | "success" | "error" | "denied";

export interface ToolCallView {
  toolCallId: string;
  name: string;
  args: Record<string, unknown>;
  status: ToolCallStatus;
  result?: unknown;
  /** 首次 tool.call.start 到达时刻（ms，6.6 运行计时基准） */
  startedAt: number;
}

/** 内存中保留的消息上限（M1-S1）：超出裁掉最旧，历史事实源在 sidecar SQLite。 */
export const MAX_IN_MEMORY_MESSAGES = 40;

/** 记录「发过 reply cue」的 run 上限（迟到 emotion 互斥判定用，M-C）。 */
export const MAX_CUE_RUN_IDS = 20;

/** 排队中的 cue 上限（单回合服务的节拍数；超出丢弃防膨胀）。 */
export const MAX_PENDING_CUES = 32;

/** 主动提问的 UI 视图（M-D）：companion.intent 事件 → 快速操作条数据源。 */
export interface PendingIntentView {
  intentId: string;
  action: "speak" | "ask";
  kind: string;
  quickReplies: Array<"later" | "dismiss">;
  /** 无声过期时刻（epoch ms）：到期自动移除，不残留 UI（验收项） */
  expiresAt: number | null;
}

/** pendingIntent 的过期计时器（模块级单槽：新意图到达先清旧计时） */
let intentExpiryTimer: ReturnType<typeof setTimeout> | null = null;

/** 纯函数：追加一条消息并裁剪到最近 max 条（保持时间正序）。 */
export function appendCapped(
  messages: ChatMessage[],
  next: ChatMessage,
  max: number,
): ChatMessage[] {
  const appended = [...messages, next];
  return appended.length > max ? appended.slice(appended.length - max) : appended;
}

/** 纯函数：run 终态兜底收口——把仍处于 streaming 的消息统一置为完成。
    异常路径（超时/限流/Key 失效）后端会跳过 text.end 直接发 run.error /
    run.finished，若不清理则气泡光标 ▍ 与口型状态永久残留
    （测试报告 2026-08-05：streaming 状态未闭合）。 */
export function finalizeStreamingMessages(messages: ChatMessage[]): ChatMessage[] {
  return messages.some((m) => m.streaming)
    ? messages.map((m) => (m.streaming ? { ...m, streaming: false } : m))
    : messages;
}

/** 纯函数：run 终态对未收口的工具 chip 兜底（cancelled/error 路径服务端
    不会发 tool.call.end）——confirming/running 置为 error，防「执行中」假象。 */
export function finalizeToolCalls(calls: ToolCallView[]): ToolCallView[] {
  return calls.some((t) => t.status === "confirming" || t.status === "running")
    ? calls.map((t) =>
        t.status === "confirming" || t.status === "running" ? { ...t, status: "error" } : t,
      )
    : calls;
}

/** 纯函数：把后端历史消息映射为 UI 消息（用于重启后回显）。
    全部打 fromHistory 标记：气泡区据此过滤，避免历史批量闪现。 */
export function historyToMessages(
  history: ReadonlyArray<{ role: "user" | "assistant"; content: string; ts: number }>,
): ChatMessage[] {
  return history.map((h, i) => ({
    id: `h-${h.ts}-${i}`,
    role: h.role,
    text: h.content,
    streaming: false,
    fromHistory: true,
  }));
}

export interface ConversationState {
  activeSessionId: string;
  activateSession: (sessionId: string) => void;
  status: ConnectionStatus;
  characterState: CharacterState;
  emotion: Emotion | null;
  /** 情绪事件递增序号：连续相同情绪（如 happy -> happy）也触发下游情绪场同步 */
  emotionSeq: number;
  messages: ChatMessage[];
  /** 当前回合的工具调用序列（run 开始时清空；chip 列表数据源） */
  toolCalls: ToolCallView[];
  /** 等待用户裁决的危险工具调用（确认对话框数据源；null = 无） */
  pendingConfirm: ToolCallView | null;
  /** 当前活跃回合；为 null 时允许发起新对话 */
  activeRunId: string | null;
  /** 错误/提示横幅文案（run.error、hello_error） */
  notice: string | null;
  /** 口型驱动信号（M0-S3，功能清单 2.3）：最近 delta 时间戳/内容/说话区间 */
  lastTextDeltaAt: number;
  lastTextDelta: string;
  isSpeaking: boolean;
  /** TTS（M1-S2，5.1）：最近完成回合全文+时间戳（合成触发）、run 终态原因（停播） */
  lastSpokenText: string | null;
  lastTextEndAt: number;
  lastFinishReason: string | null;
  /** 表演节拍（M-C）：run 内到达、待 cueScheduler 消费的 character.cue 队列 */
  pendingCues: Array<{ cue: CharacterCueData; ts: number }>;
  /** 消费头部 n 条已入调度器的节拍（VrmStage 排水后调用，保持队列语义干净） */
  consumePendingCues: (n: number) => void;
  /** 发过 reply cue 的 run（迟到 emotion 互斥；新回合不清空，容量截断） */
  cueRunIds: string[];
  /** 当前展示中的主动意图（M-D）：null = 无快速操作条 */
  pendingIntent: PendingIntentView | null;
  suggestion: {
    intentId: string;
    runId: string | null;
    messageId: string | null;
    muted: boolean;
  } | null;
  silenceSuggestion: () => string | null;
  /** 清除主动意图（快速操作回传/过期/用户发消息时调用） */
  clearPendingIntent: () => void;

  setStatus: (status: ConnectionStatus) => void;
  addUserMessage: (text: string) => void;
  applyEvent: (event: ServerEvent) => void;
  clearNotice: () => void;
  /** 重启后从 sidecar 拉取历史回显（仅当当前无消息时生效，避免重连重复）。 */
  hydrateHistory: (messages: ChatMessage[]) => void;
  /** 清空主界面内存消息：回忆面板删除活跃会话后调用，保证前端内存状态
      与 sidecar 持久化一致（测试报告 2026-08-06 问题 2：删除后状态脱节）。 */
  resetMessages: () => void;
}

export const useConversation = create<ConversationState>()((set, get) => ({
  activeSessionId: readActiveSessionId(),
  activateSession: (sessionId) => {
    if (sessionId === get().activeSessionId) return;
    try {
      window.localStorage.setItem(ACTIVE_SESSION_KEY, sessionId);
    } catch {
      // 存储不可用时仍可在本次运行切换会话。
    }
    get().clearPendingIntent();
    set({
      activeSessionId: sessionId,
      suggestion: null,
      status: "connecting",
      messages: [],
      characterState: "idle",
      emotion: null,
      emotionSeq: 0,
      activeRunId: null,
      toolCalls: [],
      pendingConfirm: null,
      notice: null,
      isSpeaking: false,
      lastTextDeltaAt: 0,
      lastTextDelta: "",
      lastSpokenText: null,
      lastTextEndAt: 0,
      lastFinishReason: null,
      pendingCues: [],
      cueRunIds: [],
    });
  },
  status: "disconnected",
  characterState: "idle",
  emotion: null,
  emotionSeq: 0,
  messages: [],
  toolCalls: [],
  pendingConfirm: null,
  activeRunId: null,
  notice: null,
  lastTextDeltaAt: 0,
  lastTextDelta: "",
  isSpeaking: false,
  lastSpokenText: null,
  lastTextEndAt: 0,
  lastFinishReason: null,
  pendingCues: [],
  cueRunIds: [],
  pendingIntent: null,

  suggestion: null,
  silenceSuggestion: () => {
    const { suggestion, activeRunId, pendingIntent } = get();
    if (!suggestion || suggestion.muted) return null;
    if (pendingIntent?.intentId === suggestion.intentId) get().clearPendingIntent();
    set((state) => ({
      suggestion: { ...suggestion, muted: true },
      messages: state.messages.map((message) =>
        message.id === suggestion.messageId
          ? { ...message, silenced: true, streaming: false }
          : message,
      ),
      ...(suggestion.runId && suggestion.runId === activeRunId
        ? { pendingCues: [], isSpeaking: false, lastTextDelta: "" }
        : {}),
    }));
    return suggestion.runId === activeRunId ? activeRunId : null;
  },

  consumePendingCues: (n) => set((s) => (n > 0 ? { pendingCues: s.pendingCues.slice(n) } : {})),

  clearPendingIntent: () => {
    if (intentExpiryTimer) {
      clearTimeout(intentExpiryTimer);
      intentExpiryTimer = null;
    }
    set({ pendingIntent: null });
  },

  setStatus: (status) => set({ status }),

  addUserMessage: (text) =>
    set((s) => ({
      messages: appendCapped(
        s.messages,
        { id: `u-${crypto.randomUUID()}`, role: "user", text, streaming: false },
        MAX_IN_MEMORY_MESSAGES,
      ),
      // 用户开口 → 未回应的主动提问条让位（§8.6：用户发新消息取消未展示的
      // 低优先级意图；服务端引擎同步取消挂起——此处是本地 UI 半边）
      pendingIntent: null,
    })),

  clearNotice: () => set({ notice: null }),

  hydrateHistory: (incoming) =>
    set((s) => {
      // 已有消息（重连/本轮已对话）则不覆盖；仅在空白时回显历史
      if (s.messages.length > 0) return {};
      const capped =
        incoming.length > MAX_IN_MEMORY_MESSAGES
          ? incoming.slice(incoming.length - MAX_IN_MEMORY_MESSAGES)
          : incoming;
      return { messages: capped };
    }),

  resetMessages: () =>
    set({ messages: [], isSpeaking: false, toolCalls: [], pendingConfirm: null }),

  applyEvent: (event) => {
    const data = event.data as Record<string, unknown>;
    const suggestion = get().suggestion;
    if (
      suggestion?.muted &&
      suggestion.runId &&
      data.runId === suggestion.runId &&
      (event.type.startsWith("text.") || event.type === EVENT_TYPES.CharacterCue)
    )
      return;

    switch (event.type) {
      case EVENT_TYPES.RunStarted:
        set({
          suggestion:
            suggestion && data.source === "proactive" && data.intentId === suggestion.intentId
              ? { ...suggestion, runId: data.runId as string }
              : null,
          activeRunId: data.runId as string,
          lastFinishReason: null,
          notice: null,
          toolCalls: [], // 新回合清空上一回合的 chip（M1-S4）
          pendingConfirm: null,
          pendingCues: [], // 新回合清空上一回合未消费的节拍（M-C）
        });
        break;

      case EVENT_TYPES.RunFinished:
        // 终态兜底收口：异常路径可能缺失 text.end，统一归零残留的 streaming
        // 与口型信号，杜绝"生成中"假象（测试报告 2026-08-05）
        set((s) => ({
          activeRunId: null,
          messages: finalizeStreamingMessages(s.messages),
          isSpeaking: false,
          lastFinishReason: (data.reason as string) ?? null,
          toolCalls: finalizeToolCalls(s.toolCalls),
          pendingConfirm: null, // 回合终止（如 cancel）→ 确认框必须消失
          // 正常完成后仍随音频／文字推进；取消时不保留待消费节拍。
          pendingCues: data.reason === "complete" ? s.pendingCues : [],
        }));
        break;

      case EVENT_TYPES.RunError: {
        const error = data.error as { message?: string; hint?: string } | undefined;
        // hint 优先：适配层针对 Key/网络/限流的引导文案（功能清单 6.7）；
        // 同样收口 streaming——错误常发生在 text.start 之后、text.end 之前
        set((s) => ({
          notice: error?.hint ?? error?.message ?? "出了点问题，请重试",
          messages: finalizeStreamingMessages(s.messages),
          isSpeaking: false,
          pendingConfirm: null,
          toolCalls: finalizeToolCalls(s.toolCalls),
          pendingCues: [], // 回合异常终止 → 未消费节拍作废
          lastFinishReason: "error",
        }));
        break;
      }

      case EVENT_TYPES.HelloError: {
        const error = data.error as { message?: string; hint?: string } | undefined;
        set({ notice: error?.hint ?? error?.message ?? "连接被拒绝" });
        break;
      }

      case EVENT_TYPES.TextStart:
        set((s) => ({
          suggestion:
            suggestion && suggestion.runId === data.runId
              ? { ...suggestion, messageId: data.messageId as string }
              : suggestion,
          messages: appendCapped(
            s.messages,
            { id: data.messageId as string, role: "assistant", text: "", streaming: true },
            MAX_IN_MEMORY_MESSAGES,
          ),
          isSpeaking: true,
        }));
        break;

      case EVENT_TYPES.TextDelta:
        set((s) => ({
          messages: s.messages.map((m) =>
            m.id === data.messageId ? { ...m, text: m.text + (data.delta as string) } : m,
          ),
          lastTextDeltaAt: event.ts,
          lastTextDelta: data.delta as string,
        }));
        break;

      case EVENT_TYPES.TextEnd:
        set((s) => ({
          messages: s.messages.map((m) =>
            m.id === data.messageId
              ? { ...m, text: (data.fullText as string) || m.text, streaming: false }
              : m,
          ),
          isSpeaking: false,
          lastSpokenText: (data.fullText as string) || null,
          lastTextEndAt: Date.now(),
        }));
        break;

      case EVENT_TYPES.StateChange:
        set({ characterState: data.state as CharacterState });
        break;

      case EVENT_TYPES.Emotion: {
        // 互斥（M-C 验收）：同一 run 收到过 reply cue → 迟到 emotion 分类不覆盖
        //（cue 表演优先；服务端已同规则双保险）
        const emotionRunId = typeof data.runId === "string" ? data.runId : null;
        if (emotionRunId !== null && get().cueRunIds.includes(emotionRunId)) break;
        set((s) => ({ emotion: data.emotion as Emotion, emotionSeq: s.emotionSeq + 1 }));
        break;
      }

      case EVENT_TYPES.CharacterCue: {
        // 迟到丢弃（协议 §5.6）：run.finished 后到达（activeRunId 已清）→ 不补演；
        // 例外（M-D）：source=proactive 的动作 cue（如长任务庆祝）不经 run，
        // 无 activeRunId 也要放行；ttl 到期丢弃在 cueScheduler.submitCue 校验
        const s = get();
        const cue = data as unknown as CharacterCueData;
        if (!s.activeRunId && cue.source !== "proactive") break;
        const cueRunId = typeof cue.runId === "string" ? cue.runId : (s.activeRunId ?? null);
        set({
          pendingCues: [...s.pendingCues.slice(-(MAX_PENDING_CUES - 1)), { cue, ts: event.ts }],
          cueRunIds:
            cueRunId !== null && !s.cueRunIds.includes(cueRunId)
              ? [...s.cueRunIds.slice(-(MAX_CUE_RUN_IDS - 1)), cueRunId]
              : s.cueRunIds,
        });
        break;
      }

      case EVENT_TYPES.CompanionIntent: {
        // 主动意图展示（M-D）：快速操作条数据源；无声过期自动移除（验收项）
        const intent: PendingIntentView = {
          intentId: data.intentId as string,
          action: (data.action as "speak" | "ask") ?? "speak",
          kind: (data.kind as string) ?? "",
          quickReplies: (data.quickReplies as Array<"later" | "dismiss">) ?? [],
          expiresAt: typeof data.expiresAt === "number" ? data.expiresAt : null,
        };
        if (intentExpiryTimer) {
          clearTimeout(intentExpiryTimer);
          intentExpiryTimer = null;
        }
        if (intent.expiresAt !== null) {
          const delay = Math.max(0, intent.expiresAt - Date.now());
          intentExpiryTimer = setTimeout(() => {
            intentExpiryTimer = null;
            useConversation.setState({ pendingIntent: null });
          }, delay);
        }
        set({
          pendingIntent: intent,
          suggestion:
            data.autonomous === true
              ? { intentId: intent.intentId, runId: null, messageId: null, muted: false }
              : null,
        });
        break;
      }

      case EVENT_TYPES.ToolCallStart: {
        // 工具调用 chip（M1-S4，6.5/6.6）：requiresConfirmation → 弹确认框
        const call: ToolCallView = {
          toolCallId: data.toolCallId as string,
          name: data.name as string,
          args: (data.args as Record<string, unknown>) ?? {},
          status: data.requiresConfirmation ? "confirming" : "running",
          startedAt: Date.now(),
        };
        set((s) => ({
          toolCalls: [...s.toolCalls, call],
          pendingConfirm: call.status === "confirming" ? call : s.pendingConfirm,
        }));
        break;
      }

      case EVENT_TYPES.ToolCallEnd: {
        const status = data.status as ToolCallView["status"];
        set((s) => ({
          toolCalls: s.toolCalls.map((t) =>
            t.toolCallId === data.toolCallId ? { ...t, status, result: data.result } : t,
          ),
          pendingConfirm:
            s.pendingConfirm?.toolCallId === data.toolCallId ? null : s.pendingConfirm,
        }));
        break;
      }

      default:
        // thinking.* 及未知类型：保持忽略（协议 §1.3 前向兼容）
        void get();
    }
  },
}));
