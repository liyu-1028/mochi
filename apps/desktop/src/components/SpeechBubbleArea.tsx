/**
 * SpeechBubbleArea —— 方案 B 侧翼拓宽有机漫画对话气泡。
 *
 * 视觉与布局契约：
 * - 气泡不再挤压在角色窗口缝隙内，而是由 App 同步单侧拓宽透明侧翼
 *   （BUBBLE_WING_WIDTH = 200px），角色列原地不动，空白区完全鼠标穿透；
 * - 主视图聚焦展示最新一条回复，配弯曲 SVG 漫画尾指向 Mochi 嘴角/脸颊高度，
 *   不再把灰色的上一条卡片压在角色肩头（如有上一条，在头栏提供轻量「上一句」折叠查看）；
 * - 自动识别句首/句尾简短舞台动作注记（如 `(微笑)` / `（挥手）`）转为温柔动作提示，
 *   让正文像真实对话而非剧本台词；
 * - 退场播放 180ms 平滑淡出后才通知 onVisibleChange(false) 收拢侧翼，杜绝闪烁与裁切。
 */
import { type Emotion, type IntentDecision } from "@mochi/protocol";
import { useEffect, useRef, useState } from "react";
import { useBubbleSide, type BubbleSide } from "../hooks/useBubbleSide";
import { useTTSState } from "../hooks/useTTS";
import { useConversation } from "../store/conversation";
import type { ChatMessage } from "../store/conversation";
import { MarkdownBody } from "./MarkdownBody";

/** 阅读延迟估算（中文 ~5–7 字/秒 + 起始缓冲 + 上限封顶） */
export function computeHideDelay(text: string): number {
  const base = 2000;
  const perChar = 150;
  const max = 15000;
  return Math.min(base + text.length * perChar, max);
}

export interface BubbleStack {
  prev?: ChatMessage;
  latest?: ChatMessage;
}

/** 纯函数便于单测：assistant 消息（不含历史回显）取最后两条，prev=倒数第二。 */
export function pickBubbleStack(messages: ChatMessage[]): BubbleStack {
  const visible = messages.filter((m) => m.role === "assistant" && !m.fromHistory);
  if (visible.length === 0 || visible.at(-1)?.silenced) return {};
  const previous = visible.at(-2);
  return {
    prev: previous?.silenced ? undefined : previous,
    latest: visible[visible.length - 1],
  };
}

export interface ParsedBubbleContent {
  /** 从句首/句尾提取出的简短舞台动作注记（如「微笑」「挥手」），保留顺序且去重 */
  notes: string[];
  /** 去除首尾舞台注记后的纯对话正文；若提取后正文为空则原样回退 */
  body: string;
}

const LEADING_NOTE_RE = /^\s*[（(]([^（）()\n]{1,6})[）)]\s*/;
const TRAILING_NOTE_RE = /\s*[（(]([^（）()\n]{1,6})[）)]\s*$/;
const TECHNICAL_NOTE_RE = /[/:=@#{}[\]<>$\\`：，。！？、；]|https?|www\.|^\d+(?:\.\d+)?$/;
const CJK_CHAR_RE = /[\u4e00-\u9fff]/;

function isStageNoteCandidate(raw: string): boolean {
  const trimmed = raw.trim();
  // 舞台动作注记通常极短（≤6 字中文，如「微笑」「轻轻挥手」）；英文缩写如 (ok)/(PS) 或技术括号保留在正文
  if (!trimmed || trimmed.length > 6) return false;
  if (TECHNICAL_NOTE_RE.test(trimmed)) return false;
  if (!CJK_CHAR_RE.test(trimmed)) return false;
  return true;
}

/** 纯函数：拆分 LLM 回复首尾的简短动作括注（如 `(微笑) 嗨～（挥手）`），
 *  中间正文与技术括号原封不动保留给 MarkdownBody。 */
export function splitStageNotes(text: string): ParsedBubbleContent {
  if (!text) return { notes: [], body: "" };
  let rest = text;
  const notes: string[] = [];

  for (let i = 0; i < 3; i++) {
    const m = rest.match(LEADING_NOTE_RE);
    if (!m || !isStageNoteCandidate(m[1])) break;
    notes.push(m[1].trim());
    rest = rest.slice(m[0].length);
  }

  const trailingNotes: string[] = [];
  for (let i = 0; i < 3; i++) {
    const m = rest.match(TRAILING_NOTE_RE);
    if (!m || !isStageNoteCandidate(m[1])) break;
    trailingNotes.unshift(m[1].trim());
    rest = rest.slice(0, rest.length - m[0].length);
  }

  const body = rest.trim();
  if (!body) {
    return { notes: [], body: text };
  }
  const uniqueNotes: string[] = [];
  for (const n of [...notes, ...trailingNotes]) {
    if (!uniqueNotes.includes(n)) uniqueNotes.push(n);
  }
  return { notes: uniqueNotes, body };
}

/** 退场动画时长（与 styles.css bubble-exit 保持一致），结束后再收拢透明侧翼 */
const EXIT_ANIMATION_MS = 190;

export function SpeechBubbleArea({
  onRespondIntent,
  onQuickReply,
  side: controlledSide,
  onVisibleChange,
}: {
  /** ask 快速操作回传（M-D）：由 useMochiConnection 注入（App 下传） */
  onRespondIntent: (intentId: string, decision: IntentDecision) => void;
  /** 阶段 I3 情境快捷接话回调：点击气泡下方轻回应胶囊直接回复 Mochi */
  onQuickReply?: (text: string) => void;
  /** 由 App 统一锁定传入的侧翼方向；未传时回落本地 useBubbleSide 保持向后兼容 */
  side?: BubbleSide;
  /** 气泡区实际显隐回调（含退场动画收尾），供 App 同步展开/收拢透明侧翼窗口 */
  onVisibleChange?: (visible: boolean) => void;
}) {
  const messages = useConversation((s) => s.messages);
  const emotion = useConversation((s) => s.emotion);
  const pendingIntent = useConversation((s) => s.pendingIntent);
  const ttsActive = useTTSState((s) => s.playing || s.preparing);
  const { prev, latest } = pickBubbleStack(messages);
  const fallbackSide = useBubbleSide(controlledSide !== undefined);
  const side = controlledSide ?? fallbackSide;

  const [hidden, setHidden] = useState(false);
  const [hovered, setHovered] = useState(false);
  const [showPrev, setShowPrev] = useState(false);
  const [mounted, setMounted] = useState(false);
  const [exiting, setExiting] = useState(false);
  const hideTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const exitTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const latestId = latest?.id;
  const latestText = latest?.text;
  const latestStreaming = latest?.streaming ?? false;
  const prevId = prev?.id;
  const prevText = prev?.text;
  const hasQuickBar =
    shouldShowQuickBar(pendingIntent) ||
    (onQuickReply !== undefined && getContextualQuickReplies(pendingIntent).length > 0);

  // 新回复到来 → 重新展示气泡，收起上一句抽屉
  useEffect(() => {
    if (latestId !== undefined) {
      setHidden(false);
      setShowPrev(false);
    }
  }, [latestId]);

  // 主动陪伴意图（companion.intent）不一定会产生新的 assistant messageId：
  // 气泡已自动隐藏后若有快捷操作条到达，必须复位 hidden 使其可达
  useEffect(() => {
    if (hasQuickBar) {
      setHidden(false);
    }
  }, [hasQuickBar]);

  useEffect(() => {
    setShowPrev(false);
  }, [prevId]);

  // 自动隐藏计时：流式输出中、TTS 合成/播报中、鼠标悬停或存在待回应快捷操作条时不倒计时
  useEffect(() => {
    if (hideTimerRef.current) clearTimeout(hideTimerRef.current);
    hideTimerRef.current = null;
    if (
      latestId === undefined ||
      hidden ||
      hovered ||
      latestStreaming ||
      ttsActive ||
      hasQuickBar
    ) {
      return;
    }
    const readingText =
      showPrev && prevText ? `${prevText} ${latestText ?? ""}` : (latestText ?? "");
    const delay = computeHideDelay(readingText);
    hideTimerRef.current = setTimeout(() => setHidden(true), delay);
    return () => {
      if (hideTimerRef.current) clearTimeout(hideTimerRef.current);
      hideTimerRef.current = null;
    };
  }, [
    latestId,
    latestText,
    latestStreaming,
    ttsActive,
    prevText,
    hidden,
    hovered,
    showPrev,
    hasQuickBar,
  ]);

  const active = !hidden && (latest !== undefined || hasQuickBar);

  // 协调挂载/退场动画与侧翼窗口收拢：展开立即触发，收拢等 190ms 退场结束
  useEffect(() => {
    if (exitTimerRef.current) {
      clearTimeout(exitTimerRef.current);
      exitTimerRef.current = null;
    }
    if (active) {
      setMounted(true);
      setExiting(false);
      onVisibleChange?.(true);
      return;
    }
    if (!mounted) {
      onVisibleChange?.(false);
      return;
    }
    setExiting(true);
    exitTimerRef.current = setTimeout(() => {
      exitTimerRef.current = null;
      setMounted(false);
      setExiting(false);
      setHovered(false);
      onVisibleChange?.(false);
    }, EXIT_ANIMATION_MS);
    return () => {
      if (exitTimerRef.current) {
        clearTimeout(exitTimerRef.current);
        exitTimerRef.current = null;
      }
    };
  }, [active, mounted, onVisibleChange]);

  if (!mounted || (latest === undefined && !hasQuickBar)) {
    return null;
  }

  return (
    <div
      className={`bubbles bubbles--${side}${exiting ? " bubbles--exiting" : ""}`}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
    >
      {latest !== undefined ? (
        <CurrentBubble
          message={latest}
          prev={prev}
          showPrev={showPrev}
          onTogglePrev={() => setShowPrev((v) => !v)}
          onDismiss={() => {
            // 关闭时同步清零 hover：节点卸载时 WebView 不会补发 mouseleave，防后续气泡永久不自动隐藏
            setHovered(false);
            setHidden(true);
          }}
          emotion={emotion}
        />
      ) : null}
      <QuickAskBar onRespond={onRespondIntent} onQuickReply={onQuickReply} />
    </div>
  );
}

/** 快速操作按钮文案（纯函数便于单测） */
export function quickReplyLabel(q: "later" | "dismiss"): string {
  return q === "later" ? "稍后" : "不用提醒";
}

/** 纯函数：是否渲染快速操作条（ask 且带 quickReplies 才渲染） */
export function shouldShowQuickBar(
  pending: { action: string; quickReplies: string[] } | null,
): boolean {
  return pending !== null && pending.action === "ask" && pending.quickReplies.length > 0;
}

export interface ContextualQuickReply {
  label: string;
  text: string;
}

/** 纯函数（阶段 I3）：为主动重逢问候与工作关怀提供一键自然接话胶囊。 */
export function getContextualQuickReplies(
  pending: { kind: string; action: string } | null,
): ReadonlyArray<ContextualQuickReply> {
  if (!pending) return [];
  if (pending.kind === "reunion") {
    return [
      { label: "我回来啦", text: "我回来啦～" },
      { label: "刚忙完", text: "刚忙完一阵，回来歇会儿" },
    ];
  }
  if (pending.kind === "work_care") {
    return [{ label: "好，歇会儿", text: "好呀，我先活动一下歇会儿" }];
  }
  return [];
}

/** 主动提问与情境快捷接话操作条（M-D + I3）：
 *  数据源 store.pendingIntent：companion.intent 事件置入、
 *  过期/回传/用户发消息时移除（无声消失，不残留 UI）。 */
export function QuickAskBar({
  onRespond,
  onQuickReply,
}: {
  onRespond: (intentId: string, decision: IntentDecision) => void;
  onQuickReply?: (text: string) => void;
}) {
  const pending = useConversation((s) => s.pendingIntent);
  const contextual = onQuickReply ? getContextualQuickReplies(pending) : [];
  const showIntentActions = shouldShowQuickBar(pending);
  if (pending === null || (!showIntentActions && contextual.length === 0)) return null;
  return (
    <div className="bubble-quick" data-intent-id={pending.intentId}>
      {contextual.map((chip) => (
        <button
          key={chip.label}
          type="button"
          className="bubble-quick__btn bubble-quick__btn--primary"
          onClick={() => {
            // 发送成功后由 sendText -> addUserMessage 自动清空 pendingIntent；断线失败时保留以便重试
            onQuickReply?.(chip.text);
          }}
        >
          {chip.label}
        </button>
      ))}
      {pending.quickReplies.map((q) => (
        <button
          key={q}
          type="button"
          className="bubble-quick__btn"
          onClick={() => onRespond(pending.intentId, q)}
        >
          {quickReplyLabel(q)}
        </button>
      ))}
    </div>
  );
}

/** 有机漫画气泡弯曲小尾巴（SVG 贝塞尔曲线，固定锚定在气泡上方指向角色脸颊/嘴角） */
function SpeechTail() {
  return (
    <svg className="bubble__tail" viewBox="0 0 14 20" width="14" height="20" aria-hidden="true">
      <path
        className="bubble__tail-fill"
        d="M14 2 C9 4, 4.5 7.5, 0.5 10.5 C4.8 11.8, 9.5 14.2, 14 18 Z"
      />
      <path
        className="bubble__tail-stroke"
        d="M12.5 2.3 C8.4 4.3, 4.4 7.6, 0.8 10.5 C4.7 11.8, 8.8 14.1, 12.5 17.7"
        fill="none"
      />
    </svg>
  );
}

/** 最新回复漫画气泡：头栏情绪呼吸点 + 可选舞台注记 + 上一句内联折叠 + 流式呼吸三点 */
function CurrentBubble({
  message,
  prev,
  showPrev,
  onTogglePrev,
  onDismiss,
  emotion,
}: {
  message: ChatMessage;
  prev?: ChatMessage;
  showPrev: boolean;
  onTogglePrev: () => void;
  onDismiss: () => void;
  emotion: Emotion | null;
}) {
  const parsed = splitStageNotes(message.text);
  const prevParsed = prev ? splitStageNotes(prev.text) : null;

  return (
    <article className="bubble" data-emotion={emotion ?? "neutral"} aria-live="polite">
      <SpeechTail />
      <header className="bubble__header">
        <div className="bubble__identity">
          <span className="bubble__dot" aria-hidden="true" />
          <span className="bubble__speaker">Mochi</span>
          {parsed.notes.length > 0 ? (
            <span className="bubble__stage-note" title={parsed.notes.join(" · ")}>
              {parsed.notes.join(" · ")}
            </span>
          ) : null}
        </div>
        <div className="bubble__actions">
          {prev ? (
            <button
              type="button"
              className={`bubble__action-btn${showPrev ? " bubble__action-btn--active" : ""}`}
              aria-expanded={showPrev}
              onClick={onTogglePrev}
            >
              {showPrev ? "收起" : "上一句"}
            </button>
          ) : null}
          <button
            type="button"
            className="bubble__dismiss"
            aria-label="关闭气泡"
            title="关闭"
            onClick={onDismiss}
          >
            ×
          </button>
        </div>
      </header>

      {showPrev && prev && prevParsed ? (
        <div className="bubble__prev-drawer">
          <div className="bubble__prev-label">上一句</div>
          <div className="bubble__prev-text">
            {prevParsed.body ? <MarkdownBody text={prevParsed.body} /> : null}
          </div>
        </div>
      ) : null}

      <div className="bubble__body">
        {parsed.body ? (
          <MarkdownBody text={parsed.body} />
        ) : message.streaming ? (
          <span className="bubble__dots" aria-label="正在思考">
            <span />
            <span />
            <span />
          </span>
        ) : null}
        {message.streaming && parsed.body ? (
          <span className="bubble__dots bubble__dots--inline" aria-hidden="true">
            <span />
            <span />
            <span />
          </span>
        ) : null}
      </div>
    </article>
  );
}
