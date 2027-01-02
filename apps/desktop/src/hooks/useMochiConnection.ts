/**
 * useMochiConnection —— WebSocketClient 与 conversation store 的装配点。
 *
 * 组件卸载时自动断开；sendText/cancelRun/interruptRun 是 UI 仅有的业务动作
 * （interrupt 供 S2 TTS 播报打断使用，当前无调用方）。
 */
import {
  COMMAND_TYPES,
  EVENT_TYPES,
  createCommand,
  type ChatCancelData,
  type ChatInterruptData,
  type ChatSendData,
  type CompanionSignalData,
  type IntentDecision,
  type SignalKind,
  type SignalSalience,
  type ToolConfirmData,
} from "@mochi/protocol";
import { useCallback, useEffect, useRef } from "react";
import { useAttentionSignals } from "./useAttentionSignals";
import { focusGuard, useFocusGuard } from "../brain/focusGuard";
import {
  WORK_CARE_PENDING_TTL_MS,
  consumePendingReunion,
  consumePendingWorkCare,
  getBodyStateSnapshot,
  notifyUserChat,
  requeuePendingReunion,
  requeuePendingWorkCare,
  subscribeReunion,
  subscribeWorkCare,
} from "../brain/lifeformBridge";
import {
  REUNION_PENDING_TTL_MS,
  toReunionSignalPayload,
  type ReunionEvent,
} from "../brain/reunion";
import { toWorkCareSignalPayload, type WorkCareEvent } from "../brain/workIntensity";
import { sessionApi } from "../api/configClient";
import { DEFAULT_SIDECAR_PORT, getRuntimePort } from "../api/sidecarRuntime";
import { historyToMessages, useConversation } from "../store/conversation";
import { WebSocketClient } from "../ws/WebSocketClient";

const APP_CLIENT_INFO = { name: "mochi-desktop", version: "0.1.0" };

export function useMochiConnection(url: string) {
  const clientRef = useRef<WebSocketClient | null>(null);
  const status = useConversation((s) => s.status);
  const activeSessionId = useConversation((s) => s.activeSessionId);

  useEffect(() => {
    const connectionUrl = new URL(url);
    connectionUrl.searchParams.set("sessionId", activeSessionId);
    const client = new WebSocketClient({
      url: connectionUrl.toString(),
      clientInfo: APP_CLIENT_INFO,
      onEvent: (event) => {
        if (
          clientRef.current === client &&
          useConversation.getState().activeSessionId === activeSessionId
        ) {
          useConversation.getState().applyEvent(event);
          const { suggestion, activeRunId, silenceSuggestion } = useConversation.getState();
          if (event.type === EVENT_TYPES.CompanionIntent && focusGuard.getState().active) {
            silenceSuggestion();
          }
          if (event.type === EVENT_TYPES.RunStarted && suggestion?.muted && activeRunId) {
            client.send(createCommand(COMMAND_TYPES.ChatInterrupt, { runId: activeRunId }));
          }
        }
      },
      onStatusChange: (status) => {
        if (
          clientRef.current === client &&
          useConversation.getState().activeSessionId === activeSessionId
        )
          useConversation.getState().setStatus(status);
      },
    });
    clientRef.current = client;
    client.connect();
    return () => {
      client.close();
      clientRef.current = null;
    };
  }, [url, activeSessionId]);

  // 连接就绪后回显历史（4.3）：重启应用能看到上一轮对话。
  // 切换后旧历史请求作废；hydrateHistory 不覆盖本轮已发出的新消息。
  useEffect(() => {
    if (status !== "connected") return;
    let cancelled = false;
    sessionApi
      .getMessages(activeSessionId)
      .then((history) => {
        if (
          !cancelled &&
          history.length > 0 &&
          useConversation.getState().activeSessionId === activeSessionId
        ) {
          useConversation.getState().hydrateHistory(historyToMessages(history));
        }
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [status, activeSessionId]);

  const sendText = useCallback((text: string): void => {
    const trimmed = text.trim();
    const client = clientRef.current;
    if (!trimmed || !client || useConversation.getState().status !== "connected") return;
    const bodyState = getBodyStateSnapshot();
    const data: ChatSendData = {
      runId: crypto.randomUUID(),
      sessionId: useConversation.getState().activeSessionId,
      text: trimmed,
      ...(bodyState ? { bodyState } : null),
    };
    // 仅确认 WS 成功发包后再落 UI 与驱动本地生命运行时，避免断连时状态脱节
    const sent = client.send(createCommand(COMMAND_TYPES.ChatSend, data));
    if (!sent) return;
    useConversation.getState().addUserMessage(trimmed);
    notifyUserChat(trimmed, {
      shippedOfflineSummary: Boolean(bodyState?.offlineSummary),
    });
  }, []);

  const cancelRun = useCallback((runId: string): void => {
    const data: ChatCancelData = { runId };
    clientRef.current?.send(createCommand(COMMAND_TYPES.ChatCancel, data));
  }, []);

  /** 打断播报（协议 §4）：停 TTS/展示、保留已生成内容，reason="interrupted"。 */
  const interruptRun = useCallback((runId: string): void => {
    const data: ChatInterruptData = { runId };
    clientRef.current?.send(createCommand(COMMAND_TYPES.ChatInterrupt, data));
  }, []);

  /** 危险工具确认（M1-S4，6.5）：唤醒服务端挂起中的回合。
      remember 仅 allow 生效（协议只定义「总是允许」）。 */
  const confirmTool = useCallback(
    (runId: string, toolCallId: string, decision: "allow" | "deny", remember = false): void => {
      const data: ToolConfirmData = { runId, toolCallId, decision, remember };
      clientRef.current?.send(createCommand(COMMAND_TYPES.ToolConfirm, data));
    },
    [],
  );

  /** 陪伴信号上报（M-D）：idle/focus 等环境事实 → 服务端注意力引擎裁决；返回是否实际写入 WS */
  const sendSignal = useCallback(
    (
      kind: SignalKind,
      salience: SignalSalience,
      payload: Record<string, unknown>,
      opts?: { dedupeKey?: string; notBefore?: number; expiresAt?: number },
    ): boolean => {
      const data: CompanionSignalData = {
        signalId: crypto.randomUUID(),
        kind,
        occurredAt: Date.now(),
        salience,
        payload,
        ...opts,
      };
      const sent =
        clientRef.current?.send(createCommand(COMMAND_TYPES.CompanionSignal, data)) ?? false;
      // dev 反馈：控制台注入信号时可见确认（GUI 实测/手工验证用）
      if (import.meta.env.DEV && sent) {
        console.info(
          `[mochi] companion.signal 已发送 kind=${kind} signalId=${data.signalId.slice(0, 8)}`,
        );
      }
      return sent;
    },
    [],
  );

  /** ask 快速操作回传（M-D）：later=稍后 / dismiss=不用提醒 / now=现在处理。
      本地立即收起操作条；服务端引擎按决定记账（snooze/主题冷却/触发）。 */
  const respondIntent = useCallback(
    (intentId: string, decision: IntentDecision): void => {
      useConversation.getState().clearPendingIntent();
      sendSignal("intent_response", 0, { intentId, decision });
    },
    [sendSignal],
  );

  // 环境信号（M-D D3）：闲置与连续活跃上报（引擎 idle→silent 只记账；
  // focus 连续活跃超阈触发休息提醒 ask）
  const reportFocus = useCallback(
    (active: boolean) => {
      sendSignal("focus_guard", 0, { active });
      if (active) {
        const runId = useConversation.getState().silenceSuggestion();
        if (runId) interruptRun(runId);
      }
    },
    [sendSignal, interruptRun],
  );
  useFocusGuard(status === "connected", reportFocus);
  useAttentionSignals(sendSignal);

  // 阶段 I1 重逢问候：WS 握手就绪时或合盖唤醒瞬间发送 reunion 信号；若重连临界发包失败则静默放回槽等待下次连上
  const dispatchReunion = useCallback(
    (evt: ReunionEvent | null): boolean => {
      if (!evt || useConversation.getState().status !== "connected") return false;
      return sendSignal("reunion", evt.tier === "full" ? 2 : 1, toReunionSignalPayload(evt), {
        dedupeKey: `reunion:${evt.tier}`,
        expiresAt: evt.returnedAtMs + REUNION_PENDING_TTL_MS,
      });
    },
    [sendSignal],
  );
  useEffect(() => {
    if (status !== "connected") return;
    const evt = consumePendingReunion();
    if (evt && !dispatchReunion(evt)) requeuePendingReunion(evt);
  }, [status, dispatchReunion]);
  useEffect(() => {
    return subscribeReunion(() => {
      if (useConversation.getState().status !== "connected") return;
      const evt = consumePendingReunion();
      if (evt && !dispatchReunion(evt)) requeuePendingReunion(evt);
    });
  }, [dispatchReunion]);

  // 阶段 I2 工作强度关怀：仅在自然停顿呼吸点触发，发包失败静默放回暂存槽防重连丢事件
  const dispatchWorkCare = useCallback(
    (evt: WorkCareEvent | null): boolean => {
      if (!evt || useConversation.getState().status !== "connected") return false;
      return sendSignal("work_care", 1, toWorkCareSignalPayload(evt), {
        dedupeKey: evt.dedupeKey,
        expiresAt: evt.occurredAtMs + WORK_CARE_PENDING_TTL_MS,
      });
    },
    [sendSignal],
  );
  useEffect(() => {
    if (status !== "connected") return;
    const evt = consumePendingWorkCare();
    if (evt && !dispatchWorkCare(evt)) requeuePendingWorkCare(evt);
  }, [status, dispatchWorkCare]);
  useEffect(() => {
    return subscribeWorkCare(() => {
      if (useConversation.getState().status !== "connected") return;
      const evt = consumePendingWorkCare();
      if (evt && !dispatchWorkCare(evt)) requeuePendingWorkCare(evt);
    });
  }, [dispatchWorkCare]);

  // DEV 观测/驱动钩子（M-D GUI 实测用，沿用 __mochiDirector 先例）：
  // 信号必须走前端自身连接（事件只回给提交方连接），测试经此注入
  if (import.meta.env.DEV) {
    (window as unknown as Record<string, unknown>).__mochiConn = { sendSignal, respondIntent };
  }

  return { sendText, cancelRun, interruptRun, confirmTool, respondIntent, sendSignal };
}

/**
 * sidecar WS 地址：VITE_WS_URL 覆盖 > runtime.json 发现端口 > 默认 8199。
 * 发现端口可能晚于首屏到达——App.tsx 订阅端口更新后以新 url 触发重连。
 */
export function resolveWsUrl(): string {
  if (import.meta.env.VITE_WS_URL) return import.meta.env.VITE_WS_URL;
  return `ws://127.0.0.1:${getRuntimePort() ?? DEFAULT_SIDECAR_PORT}/ws`;
}
