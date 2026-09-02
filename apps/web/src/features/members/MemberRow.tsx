import { useState } from "react";
import { NavLink, useMatch } from "react-router-dom";
import { ChevronDown, ChevronRight, FolderHeart, MessageSquare, User } from "lucide-react";
import type { MemberSummary } from "@medory/shared";
import { cn } from "@/lib/utils";
import { useConversations } from "@/features/chat/useConversations";
import { MemberActionsMenu, type MemberActionCallbacks } from "./MemberActionsMenu";

interface MemberRowProps extends MemberActionCallbacks {
  member: MemberSummary;
  active: boolean;
  onNavigate?: () => void;
}

export function MemberRow({
  member,
  active,
  onNavigate,
  onEdit,
  onDelete,
}: MemberRowProps) {
  const [menuOpen, setMenuOpen] = useState(false);
  const hasDocuments = member.document_count > 0;
  const hasConversations = member.conversation_count > 0;
  // 已在该成员的资料/会话深路由上时默认展开，让用户看清自己在哪
  const onDocumentsRoute = useMatch(`/members/${member.id}/documents`) !== null;
  const onConversationsRoute = useMatch(`/members/${member.id}/conversations/*`) !== null;
  const [expanded, setExpanded] = useState(onDocumentsRoute || onConversationsRoute);
  const showChildren =
    (hasDocuments || hasConversations) && (expanded || onDocumentsRoute || onConversationsRoute);
  // 会话列表按需取：只在「咨询会话」节点可见且确有会话时才请求，
  // 折叠树里几十个成员行也不会各自发一遍会话列表请求。
  const { data: conversations = [] } = useConversations(member.id, {
    enabled: showChildren && hasConversations,
  });
  // 选中态只标「当前真正打开的那一项」：站在成员详情页时高亮成员行，站在
  // 资料/会话子路由上时只高亮那个子项、成员行恢复普通样式。否则父子会同时
  // 高亮，看不出到底选中了哪一层。右侧「…」按钮的常显仍跟 active（那是操作
  // 可达性，不是选中态）。
  const highlightSelf = active && !onDocumentsRoute && !onConversationsRoute;

  return (
    <div>
      <div className="group relative flex items-center rounded-lg">
        {hasDocuments || hasConversations ? (
          <button
            type="button"
            onClick={() => setExpanded((value) => !value)}
            aria-label={`${
              expanded || onDocumentsRoute || onConversationsRoute ? "收起" : "展开"
            } ${member.name} 的二级目录`}
            aria-expanded={showChildren}
            className="ml-1 flex h-6 w-5 shrink-0 items-center justify-center rounded text-ink-soft transition-colors hover:text-ink"
          >
            {showChildren ? (
              <ChevronDown className="h-3.5 w-3.5" aria-hidden />
            ) : (
              <ChevronRight className="h-3.5 w-3.5" aria-hidden />
            )}
          </button>
        ) : (
          // 无子目录也占位，保证成员名左边缘对齐
          <span className="ml-1 h-6 w-5 shrink-0" aria-hidden />
        )}
        <NavLink
          to={`/members/${member.id}`}
          onClick={onNavigate}
          className={cn(
            // 成员名是侧栏的主导航项，用主文本色（与「编辑/删除」菜单项同一档）；
            // 二级项与计数徽标才降到 ink-soft / black-40，层级靠这三档拉开。
            "flex min-w-0 flex-1 items-center gap-2 rounded-lg px-2 py-2 pr-9 text-sm text-ink transition-colors hover:bg-black/5",
            highlightSelf && "bg-black/5"
          )}
        >
          <User className="h-4 w-4 shrink-0" />
          <span className="truncate">{member.name}</span>
        </NavLink>
        <div
          className={cn(
            "absolute right-2 flex items-center transition-opacity",
            active || menuOpen
              ? "opacity-100"
              : "opacity-0 group-hover:opacity-100 group-focus-within:opacity-100"
          )}
        >
          <MemberActionsMenu
            member={member}
            onEdit={onEdit}
            onDelete={onDelete}
            onOpenChange={setMenuOpen}
            className={cn(
              active || menuOpen
                ? "opacity-100"
                : "opacity-0 group-hover:opacity-100 group-focus-within:opacity-100"
            )}
          />
        </div>
      </div>

      {showChildren && hasDocuments && (
        <NavLink
          to={`/members/${member.id}/documents`}
          onClick={onNavigate}
          className={({ isActive }) =>
            cn(
              "ml-7 flex items-center gap-2 rounded-lg px-2 py-1.5 text-sm text-ink-soft transition-colors hover:bg-black/5 hover:text-ink",
              isActive && "bg-black/5 text-ink"
            )
          }
        >
          <FolderHeart className="h-4 w-4 shrink-0" aria-hidden />
          <span className="truncate">健康资料</span>
          <span className="ml-auto tabular-nums text-xs text-black/40">{member.document_count}</span>
        </NavLink>
      )}

      {showChildren && hasConversations && (
        <div>
          {/* 会话没有独立索引页（成员/会话路由直达详情），所以这里只是分组标题，
              不做成链到不存在页面的链接；计数读成员列表回传的 conversation_count，
              不依赖子项列表是否已加载。 */}
          <div className="ml-7 flex items-center gap-2 rounded-lg px-2 py-1.5 text-sm text-ink-soft">
            <MessageSquare className="h-4 w-4 shrink-0" aria-hidden />
            <span className="truncate">咨询会话</span>
            <span className="ml-auto tabular-nums text-xs text-black/40">
              {member.conversation_count}
            </span>
          </div>
          {conversations.map((conv) => (
            <NavLink
              key={conv.id}
              to={`/members/${member.id}/conversations/${conv.id}`}
              onClick={onNavigate}
              className={({ isActive }) =>
                cn(
                  "ml-11 flex items-center gap-2 rounded-lg px-2 py-1.5 text-sm text-ink-soft transition-colors hover:bg-black/5 hover:text-ink",
                  isActive && "bg-black/5 text-ink"
                )
              }
            >
              <span className="truncate">{conv.title}</span>
            </NavLink>
          ))}
        </div>
      )}
    </div>
  );
}
