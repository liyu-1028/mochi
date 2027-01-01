/**
 * lifeformBridge —— 客户端生命运行时与 WebSocket 对话层的轻量双向桥（L3 双脑合一）。
 *
 * 职责：
 * - 上行：保存最新 `BodyStateSnapshot`，供 `useMochiConnection.sendText()` 在发起 `chat.send` 时同步附带；
 * - 下行：把用户发送消息事件转发回活跃的 `LifeformRuntime`，确保客户端 `selfstate` 始终是关系与互动的唯一真相源。
 */
import type { BodyStateSnapshot } from "@mochi/protocol";

type UserChatListener = (text: string) => void;

let latestSnapshot: BodyStateSnapshot | null = null;
const userChatListeners = new Set<UserChatListener>();

export function publishBodyStateSnapshot(snapshot: BodyStateSnapshot | null): void {
  latestSnapshot = snapshot;
}

export function getBodyStateSnapshot(): BodyStateSnapshot | undefined {
  return latestSnapshot ? { ...latestSnapshot } : undefined;
}

export function subscribeUserChat(listener: UserChatListener): () => void {
  userChatListeners.add(listener);
  return () => {
    userChatListeners.delete(listener);
  };
}

export function notifyUserChat(text: string): void {
  for (const fn of userChatListeners) {
    try {
      fn(text);
    } catch {
      // 隔离监听器异常，不影响消息发送
    }
  }
}

export function resetLifeformBridge(): void {
  latestSnapshot = null;
  userChatListeners.clear();
}
