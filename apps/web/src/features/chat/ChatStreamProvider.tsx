import { useCallback, useMemo, useRef, useState, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { ChatStreamEvent } from "@medory/shared";
import { ApiError } from "@/lib/api";
import { ChatStreamError, parseChatSse, sendChatStream } from "./chatStream";
import { conversationQueryKey, conversationsQueryKey } from "./useConversations";
import { ChatStreamContext, type ChatStreamActive, type ChatStreamContextValue } from "./useChatStream";

// 流引擎：挂在 AppShell 之上（UploadProvider 之外，因此连切换成员都不中止），持有唯一一条
// 进行中的流。切换页面 / 会话 / 成员都不再中止它——这是「思考中切走再切回不被打断」的实现点。
//
// 缓存策略（沿用旧版控制器裁定）：流结束后 invalidate 会话详情 + 该成员会话列表，让引用/模型/
// 用量真值来自服务端行，不 setQueryData 拼接。流式期间的乐观 user 消息与 assistant 草稿只活在
// 本引擎的本地状态里。
//
// 竞态纪律：
// - 单流：新一轮 send（无论同会话还是切换会话）先中止当前流再开新流；被动切页不中止；
// - 每个事件回调先查「当前流是否仍是启动时的那个」，被替换/中止后一律忽略；
// - finalize 无条件失效**本轮那对 (memberId, conversationId)** 的 key：与旧版不同，切走后也要
//   失效（否则用户切回来看到的还是旧列表）；它带的是启动时锁定的 id，绝不波及别的会话/成员。

let optimisticSeq = 0;

export function ChatStreamProvider({ children }: { children: ReactNode }) {
  const qc = useQueryClient();
  const [active, setActive] = useState<ChatStreamActive | null>(null);
  const [isStreaming, setIsStreaming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pendingTurn, setPendingTurn] = useState<ChatStreamContextValue["pendingTurn"]>(null);
  const controllerRef = useRef<AbortController | null>(null);
  // 最近一次发送的内容 + 其归属会话，供 retry 精确重发（不误发到别的会话）。
  const lastSentRef = useRef<{ memberId: string; conversationId: string; content: string } | null>(null);

  const send = useCallback(
    async (memberId: string, conversationId: string, content: string) => {
      const trimmed = content.trim();
      if (!trimmed) return;
      // 新一轮问答替换当前进行中的流：「在别处主动提问」是用户的显式动作，可以打断旧流
      // （与被动切页不同——被动切页不会走到 send）。
      controllerRef.current?.abort();

      const controller = new AbortController();
      controllerRef.current = controller;
      lastSentRef.current = { memberId, conversationId, content: trimmed };
      setActive({ memberId, conversationId });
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

      // superseded：本流已被新一轮 send 替换——之后的一切都不再属于它。
      const superseded = () => controllerRef.current !== controller;
      const dropped = () => superseded() || controller.signal.aborted;

      const finalize = async () => {
        // 无条件失效本轮锁定的这对 id：切走后也要落地真值（否则切回来还是旧列表）。
        // 带的是启动时的 memberId/conversationId，绝不波及别的会话/成员。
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
        const errorEvent = events.find(
          (event): event is Extract<ChatStreamEvent, { type: "error" }> => event.type === "error"
        );
        if (errorEvent) setError(errorEvent.code);
      } catch (err) {
        if (superseded()) return;
        if (err instanceof ApiError || err instanceof ChatStreamError) setError(err.code);
        else if (!controller.signal.aborted) setError("NETWORK");
        // 中止（用户停止 / 被新一轮替换）：静默收束
      }

      if (superseded()) return;
      controllerRef.current = null;
      // 「回合末不闪烁」硬约束：先 await finalize()（等失效重取落地），再在同一同步块里清
      // isStreaming + pendingTurn；这段窗口 isStreaming 仍为 true、草稿继续显示，真值落地时
      // 由 MessageList 按「末尾已是 assistant 行」结构性停渲草稿。
      await finalize();
      // finalize 期间可能已有新一轮 send（controllerRef 非 null），绝不清掉新轮状态。
      if (controllerRef.current === null) {
        setIsStreaming(false);
        setPendingTurn(null);
      }
    },
    [qc]
  );

  const stop = useCallback(() => {
    controllerRef.current?.abort();
  }, []);

  const retry = useCallback(
    (memberId: string, conversationId: string) => {
      if (controllerRef.current) return;
      const last = lastSentRef.current;
      if (last && last.memberId === memberId && last.conversationId === conversationId) {
        void send(memberId, conversationId, last.content);
      }
    },
    [send]
  );

  const value = useMemo<ChatStreamContextValue>(
    () => ({ active, pendingTurn, isStreaming, error, send, stop, retry }),
    [active, pendingTurn, isStreaming, error, send, stop, retry]
  );

  return <ChatStreamContext.Provider value={value}>{children}</ChatStreamContext.Provider>;
}
