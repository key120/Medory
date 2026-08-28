import { useEffect, useRef, useState } from "react";
import type { Citation, Message } from "@medory/shared";
import { MessageBubble } from "./MessageBubble";
import { CitationPreviewDrawer } from "./CitationPreviewDrawer";
import type { PendingTurn } from "./useChatStream";

/**
 * 服务端消息与本地乐观轮次的合成。失效重取落地前后的短暂窗口里，服务端已带
 * 本轮 user 行（可能后面还跟着 assistant 行）——把「最后一条同内容 user 行」
 * 原位替换成乐观行，绝不重复显示两条提问。纯函数，单测钉住窗口语义。
 */
export function mergeVisibleMessages(messages: Message[], pending: PendingTurn | null): Message[] {
  if (!pending) return messages;
  let matchIndex = -1;
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const message = messages[i];
    if (message && message.role === "user" && message.content === pending.user.content) {
      matchIndex = i;
      break;
    }
  }
  if (matchIndex === -1) return [...messages, pending.user];
  const merged = [...messages];
  merged[matchIndex] = pending.user;
  return merged;
}

export function MessageList({
  messages,
  draft,
  isStreaming = false,
  memberId,
}: {
  messages: Message[];
  draft?: string | null;
  isStreaming?: boolean;
  /** 来自 URL 的成员 id：引用抽屉的详情 query 与原件 URL 都以它为唯一来源；缺省时不挂抽屉 */
  memberId?: string;
}) {
  const bottomRef = useRef<HTMLDivElement | null>(null);
  const [activeCitation, setActiveCitation] = useState<Citation | null>(null);

  // 新消息或草稿增长时贴底；jsdom 没有 scrollIntoView，可选调用兜底
  useEffect(() => {
    bottomRef.current?.scrollIntoView?.({ block: "end" });
  }, [messages.length, draft]);

  return (
    <div aria-label="会话消息" className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto py-4">
      {messages.map((message) => (
        <MessageBubble
          key={message.id}
          role={message.role}
          content={message.content}
          citations={message.citations}
          onCitationOpen={setActiveCitation}
        />
      ))}
      {isStreaming &&
        (draft ? (
          <MessageBubble role="assistant" content={draft} />
        ) : (
          <div className="text-sm text-ink-soft">正在思考…</div>
        ))}
      <div ref={bottomRef} />
      {memberId && (
        <CitationPreviewDrawer
          memberId={memberId}
          citation={activeCitation}
          open={activeCitation !== null}
          onOpenChange={(open) => !open && setActiveCitation(null)}
        />
      )}
    </div>
  );
}
