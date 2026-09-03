import { useCallback, useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { ChatStreamEvent, Message } from "@medory/shared";
import { ApiError } from "@/lib/api";
import { ChatStreamError, parseChatSse, sendChatStream } from "./chatStream";
import { conversationQueryKey, conversationsQueryKey } from "./useConversations";

/** 一轮进行中的问答：乐观 user 消息 + assistant 草稿。只存在于本地状态，不进缓存。 */
export interface PendingTurn {
  user: Message;
  draft: string;
}

let optimisticSeq = 0;

/**
 * 消息流式问答 hook。
 *
 * 缓存策略（控制器裁定）：流结束后 invalidate 会话详情 + 该成员会话列表，让
 * 引用/模型/用量真值来自服务端行——不用 setQueryData 拼接最终消息。流式期间的
 * 乐观 user 消息与 assistant 草稿只活在本 hook 的本地状态里。
 *
 * 隔离与竞态纪律：
 * - 成员/会话切换（props 变化）或卸载时中止进行中的流；
 * - 每个事件回调先查「当前流是否仍是启动时的那个」，被替换或中止后一律忽略；
 * - 写缓存（invalidate）前做闭包校验：memberId/conversationId 必须仍与启动时
 *   一致，绝不把旧会话的失效波及到新会话，也绝不动其他成员的缓存。
 */
export function useChatStream(memberId: string | undefined, conversationId: string | undefined) {
  const qc = useQueryClient();
  const [isStreaming, setIsStreaming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pendingTurn, setPendingTurn] = useState<PendingTurn | null>(null);
  const controllerRef = useRef<AbortController | null>(null);
  const lastContentRef = useRef<string | null>(null);
  // 闭包校验的事实来源：每次渲染同步为最新 props
  const idsRef = useRef<{ memberId: string | undefined; conversationId: string | undefined }>({
    memberId,
    conversationId,
  });
  idsRef.current = { memberId, conversationId };

  // 成员/会话切换或卸载：中止旧流并清空上一会话的临时状态。
  // 缓存写入由 send 内部的 superseded / 闭包校验拦截，这里只管本地状态。
  useEffect(() => {
    return () => {
      controllerRef.current?.abort();
      controllerRef.current = null;
      setIsStreaming(false);
      setPendingTurn(null);
      setError(null);
      // 重试内容属于旧会话，切走即作废
      lastContentRef.current = null;
    };
  }, [memberId, conversationId]);

  const send = useCallback(
    async (content: string) => {
      if (!memberId || !conversationId) return;
      if (controllerRef.current) return; // 单流；流式期间 Composer 已禁用，这里兜底
      const trimmed = content.trim();
      if (!trimmed) return;

      const controller = new AbortController();
      controllerRef.current = controller;
      lastContentRef.current = trimmed;
      setError(null);
      setIsStreaming(true);
      setPendingTurn({
        user: {
          id: `optimistic-${Date.now()}-${(optimisticSeq += 1)}`,
          conversation_id: conversationId,
          member_id: memberId,
          role: "user",
          content: trimmed,
          citations: [],
          created_at: Date.now(),
        },
        draft: "",
      });

      // superseded：本流已被新流替换或随会话切换被清理——之后的一切都不再属于它
      const superseded = () => controllerRef.current !== controller;
      const dropped = () => superseded() || controller.signal.aborted;

      const finalize = async () => {
        // 写缓存前的闭包校验：ids 与启动时不一致（已切走）就绝不动缓存
        if (idsRef.current.memberId !== memberId || idsRef.current.conversationId !== conversationId) {
          return;
        }
        await Promise.all([
          qc.invalidateQueries({ queryKey: conversationQueryKey(memberId, conversationId), exact: true }),
          qc.invalidateQueries({ queryKey: conversationsQueryKey(memberId), exact: true }),
        ]).catch(() => undefined);
      };

      try {
        const response = await sendChatStream(memberId, conversationId, { content: trimmed }, controller.signal);
        if (superseded()) return;
        const events = await parseChatSse(
          response,
          (event) => {
            if (dropped() || event.type !== "token") return;
            setPendingTurn((prev) => (prev ? { ...prev, draft: prev.draft + event.delta } : prev));
          },
          controller.signal
        );
        if (superseded()) return;
        // error 事件：服务端已发完稳定码即收流；草稿清空、真值交给失效重取
        const errorEvent = events.find(
          (event): event is Extract<ChatStreamEvent, { type: "error" }> => event.type === "error"
        );
        if (errorEvent) setError(errorEvent.code);
      } catch (err) {
        if (superseded()) return;
        if (err instanceof ApiError || err instanceof ChatStreamError) {
          setError(err.code);
        } else if (!controller.signal.aborted) {
          // 非中止的未知异常（断网等）：前端稳定码，进 UI 展示层
          setError("NETWORK");
        }
        // 中止（用户停止/切换会话）：静默收束
      }

      if (superseded()) return;
      controllerRef.current = null;
      // 先等失效重取落地，再一次性清掉本轮的本地状态。
      // 次序很关键：过去是「先 setIsStreaming(false) → 再 await finalize()」，
      // 于是重取在途的那几百毫秒里草稿已停渲、服务端 assistant 行又还没到，
      // 回答整段消失、只剩用户的问题停在底部——用户看到的就是"问题又闪现一下、
      // 页面内容位移"。现在这段窗口里 isStreaming 仍为 true，草稿继续显示，
      // 真值落地时由 MessageList 按「末尾已是 assistant 行」结构性地停渲草稿。
      await finalize();
      // finalize 期间可能已有新一轮 send（controllerRef 非 null），绝不清掉新轮的状态。
      // 两个 set 放在同一个同步块里，React 批成一次渲染，不留中间态。
      if (controllerRef.current === null) {
        setIsStreaming(false);
        setPendingTurn(null);
      }
    },
    [memberId, conversationId, qc]
  );

  const stop = useCallback(() => {
    controllerRef.current?.abort();
  }, []);

  const retry = useCallback(() => {
    if (controllerRef.current) return;
    const content = lastContentRef.current;
    if (content) void send(content);
  }, [send]);

  return { send, stop, retry, isStreaming, error, pendingTurn };
}
