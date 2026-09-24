import { useParams } from "react-router-dom";
import { RotateCcw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useMember } from "@/features/members/useMembers";
import { useConversation } from "@/features/chat/useConversations";
import { useChatStream } from "@/features/chat/useChatStream";
import { MemberIdentityBar } from "@/features/chat/MemberIdentityBar";
import { NewConversationButton } from "@/features/chat/NewConversationButton";
import { MessageList, mergeVisibleMessages } from "@/features/chat/MessageList";
import { Composer } from "@/features/chat/Composer";

/**
 * 会话页（任务 8 基础版）：成员身份条 + 消息列表 + 输入框。
 * 上传 provider 由 AppShell 统一持有（key=memberId），本视图绝不重复创建。
 * memberId/conversationId 只取自 URL 参数——两层 query 与流式请求都以此为唯一来源。
 */
export function ConversationView() {
  const { memberId, conversationId } = useParams();
  const { data: member, isLoading: memberLoading, isError: memberError } = useMember(memberId);
  const {
    data: conversation,
    isLoading: conversationLoading,
    isError: conversationError,
    refetch,
  } = useConversation(memberId, conversationId);
  const chat = useChatStream(memberId, conversationId);

  if (memberLoading || conversationLoading) {
    return <div className="grid h-full place-items-center text-sm text-ink-soft">加载会话…</div>;
  }

  if (memberError || conversationError || !member || !conversation) {
    return (
      <div className="grid h-full place-items-center gap-3 p-6 text-center">
        <p className="text-sm text-danger">会话不存在或无权访问</p>
        <Button variant="outline" size="sm" onClick={() => void refetch()}>
          <RotateCcw aria-hidden /> 重试
        </Button>
      </div>
    );
  }

  const visibleMessages = mergeVisibleMessages(conversation.messages, chat.pendingTurn);
  const isEmpty = conversation.messages.length === 0 && !chat.pendingTurn;

  return (
    // 整宽三段式：身份条 / 消息滚动区 / 输入框。max-w-3xl 的居中列下沉到每一段
    // 内部（身份条与 MessageList 各自负责），外层不再限宽——否则滚动条会被限在
    // 居中列的右缘，而不是贴着视口最右侧（见 MessageList 的注释）。
    <div className="flex h-full w-full min-w-0 flex-col">
      {/* 「新建会话」就近放在身份条右侧：此前只有两个成员页有这个入口，用户想开新
          话题得先退回档案页。按钮自带失败播报与跳转，本视图不接任何状态。 */}
      <MemberIdentityBar member={member} action={<NewConversationButton memberId={memberId} />} />
      {isEmpty ? (
        <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-1 p-6 text-center">
          <p className="text-sm text-ink">还没有消息</p>
          <p className="text-xs text-ink-soft">
            在下方输入关于 {member.name} 健康资料的问题，回答会附带可溯源的引用。
          </p>
        </div>
      ) : (
        <MessageList
          messages={visibleMessages}
          draft={chat.pendingTurn?.draft ?? null}
          isStreaming={chat.isStreaming}
          memberId={memberId}
          thinkingStartedAt={chat.pendingTurn?.user.created_at ?? null}
        />
      )}
      <div className="mx-auto w-full max-w-3xl px-4 sm:px-6">
        {chat.error && (
          <div
            role="alert"
            className="mb-2 flex items-center justify-between gap-3 rounded-card border border-danger/30 bg-danger/5 px-4 py-2 text-sm text-danger"
          >
            <span className="min-w-0 truncate">请求失败（{chat.error}）</span>
            {/* 文案对齐真实行为：后端在流开始前已落库 user 行，此处是「重新提出同一问题」
                （会新增一条 user 行），不是幂等重发——所以不叫「重试」。 */}
            <Button variant="outline" size="sm" onClick={chat.retry}>
              重新提问
            </Button>
          </div>
        )}
        <div className="pb-4">
          <Composer onSend={chat.send} disabled={chat.isStreaming} />
        </div>
      </div>
    </div>
  );
}
