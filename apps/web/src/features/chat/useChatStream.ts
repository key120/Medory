import { createContext, useCallback, useContext } from "react";
import type { Message } from "@medory/shared";

/** 一轮进行中的问答：乐观 user 消息 + assistant 草稿。只存在于流引擎的本地状态，不进缓存。 */
export interface PendingTurn {
  user: Message;
  draft: string;
}

/** 当前进行中的流所属的成员/会话。单流：整个应用同一时刻只有一个 active。 */
export interface ChatStreamActive {
  memberId: string;
  conversationId: string;
}

/**
 * 流引擎的上下文契约。引擎（ChatStreamProvider）持有唯一一条进行中的流，并给出它归属的
 * `active` 成员/会话；send/stop/retry 都显式带成员/会话 id，绝不从别处推断（隔离：第 3 道
 * 防线在前端的对偶）。状态挂在 AppShell 之上的 Provider 里，因此**切换页面不再中止它**。
 */
export interface ChatStreamContextValue {
  active: ChatStreamActive | null;
  pendingTurn: PendingTurn | null;
  isStreaming: boolean;
  error: string | null;
  send: (memberId: string, conversationId: string, content: string) => Promise<void>;
  stop: () => void;
  retry: (memberId: string, conversationId: string) => void;
}

export const ChatStreamContext = createContext<ChatStreamContextValue | null>(null);

/**
 * 会话页消费流引擎的 hook。返回形状与旧版逐组件 hook 完全一致（send/stop/retry/isStreaming/
 * error/pendingTurn），因此 ConversationView 几乎不用改；差别在于状态来自 AppShell 之上的
 * 单例 Provider，切走再切回时同一会话的草稿/秒数继续存在。
 *
 * **按成员+会话 id 做作用域**：只有当进行中的流恰好属于本视图的 (memberId, conversationId)
 * 时才回传 pendingTurn/isStreaming/error；否则一律回传空——因此成员 A 的进行中回答绝不会在
 * 成员 B 的界面上露出（宁可丢弃，不可串档）。
 */
export function useChatStream(memberId: string | undefined, conversationId: string | undefined) {
  const ctx = useContext(ChatStreamContext);
  if (!ctx) throw new Error("useChatStream 必须在 ChatStreamProvider 内使用");

  const isActive =
    !!memberId &&
    !!conversationId &&
    ctx.active?.memberId === memberId &&
    ctx.active?.conversationId === conversationId;

  const send = useCallback(
    (content: string) =>
      memberId && conversationId ? ctx.send(memberId, conversationId, content) : Promise.resolve(),
    [ctx, memberId, conversationId]
  );
  const stop = useCallback(() => {
    if (isActive) ctx.stop();
  }, [ctx, isActive]);
  const retry = useCallback(() => {
    if (memberId && conversationId) ctx.retry(memberId, conversationId);
  }, [ctx, memberId, conversationId]);

  return {
    send,
    stop,
    retry,
    isStreaming: isActive ? ctx.isStreaming : false,
    error: isActive ? ctx.error : null,
    pendingTurn: isActive ? ctx.pendingTurn : null,
  };
}
