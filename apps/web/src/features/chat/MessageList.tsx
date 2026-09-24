import { useEffect, useRef, useState } from "react";
import type { Citation, Message } from "@medory/shared";
import { MessageBubble } from "./MessageBubble";
import { CitationPreviewDrawer } from "./CitationPreviewDrawer";
import type { PendingTurn } from "./useChatStream";

/** 从尾部找最后一条内容相同的 user 行；找不到返回 -1。 */
function lastUserIndexWithContent(messages: Message[], content: string): number {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const message = messages[i];
    if (message && message.role === "user" && message.content === content) return i;
  }
  return -1;
}

/**
 * 服务端消息与本地乐观轮次的合成。失效重取落地前后的短暂窗口里，服务端已带
 * 本轮 user 行（可能后面还跟着 assistant 行）——此时**保留服务端那条**、不追加
 * 乐观行，绝不重复显示两条提问。
 *
 * 保留服务端行（而不是用乐观行原位顶替）是有意的：顶替会让这条气泡的 key 从
 * `optimistic-…` 变成真实 id，同内容气泡因此卸载重挂，用户看到自己的问题"又闪
 * 了一下"。留服务端行则整轮下来 key 全程稳定。纯函数，单测钉住窗口语义。
 */
export function mergeVisibleMessages(messages: Message[], pending: PendingTurn | null): Message[] {
  if (!pending) return messages;
  if (lastUserIndexWithContent(messages, pending.user.content) !== -1) return messages;
  return [...messages, pending.user];
}

/**
 * 「正在思考」指示器：文案静止，只有末尾三个小点循环起落。静止的纯文案在模型
 * 首字延迟几秒时分不清是在等还是卡死了，所以那三个点必须一直在动。
 * 点是纯装饰（aria-hidden），可访问性信息全在「正在思考」这句文案上。
 *
 * startedAt（本轮提问的 created_at）存在时，末尾再追加「（Ns）」动态思考秒数，
 * 每秒递增。秒数按 Date.now() - startedAt 实时算，因此即便切走再回来也显示真实
 * 累计等待时长，而不是从组件重新挂载起算。秒数是 aria-hidden 装饰：无障碍名保持
 * 「正在思考」，避免每秒一次的读屏播报。
 */
function ThinkingDots({ startedAt }: { startedAt?: number | null }) {
  const showSeconds = typeof startedAt === "number" && Number.isFinite(startedAt);
  const secondsSince = () => (showSeconds ? Math.max(0, Math.floor((Date.now() - (startedAt as number)) / 1000)) : 0);
  const [elapsed, setElapsed] = useState(secondsSince);

  useEffect(() => {
    if (!showSeconds) return;
    setElapsed(secondsSince());
    const timer = setInterval(() => setElapsed(secondsSince()), 1000);
    return () => clearInterval(timer);
    // secondsSince 是闭包读 startedAt/showSeconds，依赖这两者即可覆盖变化
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showSeconds, startedAt]);

  return (
    <div
      role="status"
      aria-live="polite"
      className="flex items-center gap-1.5 px-4 py-3 text-base text-ink-soft"
    >
      正在思考
      <span className="flex items-center gap-1" aria-hidden>
        {[0, 1, 2].map((index) => (
          <span
            key={index}
            data-testid="thinking-dot"
            // animate-bounce 自带无限循环；错开 160ms 形成依次起落，而不是三点齐动
            className="h-1.5 w-1.5 animate-bounce rounded-full bg-ink-soft/70"
            style={{ animationDelay: `${index * 160}ms` }}
          />
        ))}
      </span>
      {showSeconds && (
        <span aria-hidden data-testid="thinking-seconds">
          （{elapsed}s）
        </span>
      )}
    </div>
  );
}

export function MessageList({
  messages,
  draft,
  isStreaming = false,
  memberId,
  thinkingStartedAt,
}: {
  messages: Message[];
  draft?: string | null;
  isStreaming?: boolean;
  /** 来自 URL 的成员 id：引用抽屉的详情 query 与原件 URL 都以它为唯一来源；缺省时不挂抽屉 */
  memberId?: string;
  /** 本轮提问的时间戳（pendingTurn.user.created_at）：驱动「正在思考」的动态秒数。 */
  thinkingStartedAt?: number | null;
}) {
  const bottomRef = useRef<HTMLDivElement | null>(null);
  const [activeCitations, setActiveCitations] = useState<Citation[] | null>(null);

  // 新消息或草稿增长时贴底；jsdom 没有 scrollIntoView，可选调用兜底
  useEffect(() => {
    bottomRef.current?.scrollIntoView?.({ block: "end" });
  }, [messages.length, draft]);

  // 服务端真值一旦落地（列表末尾变成 assistant 行），本地草稿就只是它的过期副本：
  // 必须立刻停渲，否则「重取落地」与「清 pendingTurn」之间会有一帧同时出现两份
  // 同样的回答。反过来，草稿的显示**不能**只挂在 isStreaming 上——流结束到重取
  // 落地之间 isStreaming 已为 false，那段时间里回答会整段消失、只剩用户的问题
  // 停在底部，看上去就是"问题又闪现一下、内容整体位移"。
  const draftSuperseded = messages[messages.length - 1]?.role === "assistant";
  const showDraft = Boolean(draft) && !draftSuperseded;
  const showThinking = isStreaming && !showDraft && !draftSuperseded;

  return (
    // 滚动容器本身是整宽的，所以纵向滚动条永远贴在视口最右侧（内容区右缘），
    // 而不是出现在居中列的右边。可读宽度由内层的 max-w-3xl 居中列负责——
    // 这两层不能合成一层，合了滚动条就会跟着列一起被推到中间。
    <div aria-label="会话消息" className="min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto flex w-full max-w-3xl flex-col gap-3 px-4 py-4 sm:px-6">
        {messages.map((message) => (
          <MessageBubble
            key={message.id}
            role={message.role}
            content={message.content}
            citations={message.citations}
            onCitationOpen={setActiveCitations}
          />
        ))}
        {/* streaming：本地草稿可能截在 cite 标记中间，交给气泡剥掉尾部半个标记。
            上面 messages.map 的那些是服务端定稿正文，绝不能传（末尾合法的 `<`
            会被吃掉）。 */}
        {showDraft && <MessageBubble role="assistant" content={draft as string} streaming />}
        {showThinking && <ThinkingDots startedAt={thinkingStartedAt} />}
        <div ref={bottomRef} />
      </div>
      {memberId && (
        <CitationPreviewDrawer
          memberId={memberId}
          citations={activeCitations}
          open={activeCitations !== null}
          onOpenChange={(open) => !open && setActiveCitations(null)}
        />
      )}
    </div>
  );
}
