/**
 * sessionRecorder —— 自动会话观察日志记录器（S3-5，设计 §14.6）。
 *
 * 按“应用启动到退出，或无操作超 30 分钟视为新会话”切分，
 * 记录起止时间、离线时长、自主行为序列、互动次数、拒绝次数，供每周 5 问对照复盘。
 */
import type { SelfStateEvent } from "../api/selfStateClient";

export const SESSION_GAP_MS = 30 * 60 * 1000;

export interface SessionSummary {
  sessionId: string;
  startedAtMs: number;
  endedAtMs: number;
  offlineMs: number;
  behaviors: string[];
  interactionCount: number;
  refusalCount: number;
}

export class SessionRecorder {
  private sessionId: string;
  private startedAtMs: number;
  private lastActivityMs: number;
  private offlineMs: number;
  private readonly behaviors: string[] = [];
  private interactionCount = 0;
  private refusalCount = 0;

  constructor(nowMs: number, offlineMs = 0) {
    this.sessionId = `sess-${nowMs}`;
    this.startedAtMs = nowMs;
    this.lastActivityMs = nowMs;
    this.offlineMs = offlineMs;
  }

  recordBehavior(behavior: string, nowMs: number): SessionSummary | null {
    const rolled = this.rollIfExpired(nowMs);
    if (this.behaviors[this.behaviors.length - 1] !== behavior) {
      this.behaviors.push(behavior);
      if (this.behaviors.length > 40) this.behaviors.shift();
    }
    if (behavior === "refuse_tired" || behavior === "refuse_annoyed") {
      this.refusalCount += 1;
    }
    this.lastActivityMs = nowMs;
    return rolled;
  }

  recordInteraction(nowMs: number): SessionSummary | null {
    const rolled = this.rollIfExpired(nowMs);
    this.interactionCount += 1;
    this.lastActivityMs = nowMs;
    return rolled;
  }

  flush(nowMs: number): SessionSummary {
    return {
      sessionId: this.sessionId,
      startedAtMs: this.startedAtMs,
      endedAtMs: nowMs,
      offlineMs: this.offlineMs,
      behaviors: [...this.behaviors],
      interactionCount: this.interactionCount,
      refusalCount: this.refusalCount,
    };
  }

  toSelfStateEvent(summary: SessionSummary): SelfStateEvent {
    const mins = Math.max(1, Math.round((summary.endedAtMs - summary.startedAtMs) / 60_000));
    return {
      id: summary.sessionId,
      tsMs: summary.endedAtMs,
      kind: "session",
      source: "session_recorder",
      rule: "auto_session_log",
      summary: `会话 ${mins} 分钟：行为 [${summary.behaviors.slice(0, 6).join("→")}]，互动 ${summary.interactionCount} 次，拒绝 ${summary.refusalCount} 次`,
      meta: summary,
    };
  }

  private rollIfExpired(nowMs: number): SessionSummary | null {
    if (nowMs - this.lastActivityMs < SESSION_GAP_MS) return null;
    const finished = this.flush(this.lastActivityMs);
    this.offlineMs = nowMs - this.lastActivityMs;
    this.sessionId = `sess-${nowMs}`;
    this.startedAtMs = nowMs;
    this.lastActivityMs = nowMs;
    this.behaviors.length = 0;
    this.interactionCount = 0;
    this.refusalCount = 0;
    return finished;
  }
}
