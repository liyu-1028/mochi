/**
 * lifeformBridge —— 客户端生命运行时与 WebSocket 对话层的轻量双向桥（L3 双脑合一）。
 *
 * 职责：
 * - 上行：保存最新 `BodyStateSnapshot`，供 `useMochiConnection.sendText()` 在发起 `chat.send` 时同步附带；
 * - 下行：把用户发送消息事件转发回活跃的 `LifeformRuntime`，确保客户端 `selfstate` 始终是关系与互动的唯一真相源。
 */
import type { BodyStateSnapshot } from "@mochi/protocol";
import { REUNION_PENDING_TTL_MS, type ReunionEvent } from "./reunion";
import type { WorkCareEvent } from "./workIntensity";

export const WORK_CARE_PENDING_TTL_MS = 60_000;

export interface UserChatDeliveryMeta {
  shippedOfflineSummary: boolean;
}

type UserChatListener = (text: string, meta: UserChatDeliveryMeta) => void;
type ReunionListener = (event: ReunionEvent) => void;
type WorkCareListener = (event: WorkCareEvent) => void;

let latestSnapshot: BodyStateSnapshot | null = null;
let pendingReunion: ReunionEvent | null = null;
let pendingWorkCare: WorkCareEvent | null = null;
const userChatListeners = new Set<UserChatListener>();
const reunionListeners = new Set<ReunionListener>();
const workCareListeners = new Set<WorkCareListener>();

export function publishBodyStateSnapshot(snapshot: BodyStateSnapshot | null): void {
  latestSnapshot = snapshot
    ? {
        ...snapshot,
        ...(snapshot.recentEvents ? { recentEvents: [...snapshot.recentEvents] } : null),
      }
    : null;
}

export function getBodyStateSnapshot(): BodyStateSnapshot | undefined {
  if (!latestSnapshot) return undefined;
  return {
    ...latestSnapshot,
    ...(latestSnapshot.recentEvents ? { recentEvents: [...latestSnapshot.recentEvents] } : null),
  };
}

export function subscribeUserChat(listener: UserChatListener): () => void {
  userChatListeners.add(listener);
  return () => {
    userChatListeners.delete(listener);
  };
}

export function notifyUserChat(
  text: string,
  meta: UserChatDeliveryMeta = { shippedOfflineSummary: false },
): void {
  for (const fn of userChatListeners) {
    try {
      fn(text, meta);
    } catch {
      // 隔离监听器异常，不影响消息发送
    }
  }
}

/** 发布一次待发送给服务端的重逢事件（若 WS 尚未就绪则暂存，连上后 2 分钟内自动消费一次）。 */
export function publishPendingReunion(event: ReunionEvent | null): void {
  pendingReunion = event ? { ...event } : null;
  if (!pendingReunion) return;
  const copy = { ...pendingReunion };
  for (const fn of reunionListeners) {
    try {
      fn(copy);
    } catch {
      // 隔离监听器异常
    }
  }
}

/** 原子取出并清空待发送重逢事件（超过 TTL 自动作废，确保每次重逢最多问候一次）。 */
export function consumePendingReunion(nowMs = Date.now()): ReunionEvent | null {
  const evt = pendingReunion;
  pendingReunion = null;
  if (!evt) return null;
  if (nowMs - evt.returnedAtMs > REUNION_PENDING_TTL_MS) return null;
  return { ...evt };
}

/** 发送失败时静默放回暂存槽（不触发订阅回调防递归），等待下次连接就绪再消费。 */
export function requeuePendingReunion(event: ReunionEvent): void {
  if (!pendingReunion) {
    pendingReunion = { ...event };
  }
}

export function subscribeReunion(listener: ReunionListener): () => void {
  reunionListeners.add(listener);
  return () => {
    reunionListeners.delete(listener);
  };
}

/** 发布一次工作强度/低电关怀事件（WS 暂断时保留 60s，连上后自动消费一次）。 */
export function publishPendingWorkCare(event: WorkCareEvent | null): void {
  pendingWorkCare = event ? { ...event } : null;
  if (!pendingWorkCare) return;
  const copy = { ...pendingWorkCare };
  for (const fn of workCareListeners) {
    try {
      fn(copy);
    } catch {
      // 隔离监听器异常
    }
  }
}

export function consumePendingWorkCare(nowMs = Date.now()): WorkCareEvent | null {
  const evt = pendingWorkCare;
  pendingWorkCare = null;
  if (!evt) return null;
  if (nowMs - evt.occurredAtMs > WORK_CARE_PENDING_TTL_MS) return null;
  return { ...evt };
}

/** 发送失败时静默放回暂存槽（不触发订阅回调防递归），等待下次连接就绪再消费。 */
export function requeuePendingWorkCare(event: WorkCareEvent): void {
  if (!pendingWorkCare) {
    pendingWorkCare = { ...event };
  }
}

export function subscribeWorkCare(listener: WorkCareListener): () => void {
  workCareListeners.add(listener);
  return () => {
    workCareListeners.delete(listener);
  };
}

export function resetLifeformBridge(): void {
  latestSnapshot = null;
  pendingReunion = null;
  pendingWorkCare = null;
  userChatListeners.clear();
  reunionListeners.clear();
  workCareListeners.clear();
}
