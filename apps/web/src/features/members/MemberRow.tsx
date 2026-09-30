import { useEffect, useRef, useState } from "react";
import { NavLink, useMatch } from "react-router-dom";
import { ChevronDown, ChevronRight, FolderHeart, User } from "lucide-react";
import type { MemberSummary } from "@medory/shared";
import { cn } from "@/lib/utils";
import { useConversations, usePrefetchConversations } from "@/features/chat/useConversations";
import { ConversationRow } from "@/features/chat/ConversationRow";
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
  const onDocumentsRoute = useMatch(`/app/members/${member.id}/documents`) !== null;
  const onConversationsRoute = useMatch(`/app/members/${member.id}/conversations/*`) !== null;
  const onDeepRoute = onDocumentsRoute || onConversationsRoute;
  const [expanded, setExpanded] = useState(onDeepRoute);
  // 走进该成员的资料/会话深路由时自动展开，让用户看清自己在哪。
  // 这必须是「一次性推一把」而不是把深路由并进 showChildren 的条件：并进去
  // 会让当前正打开着会话的那个成员**永远折不起来**（点箭头把 expanded 置 false，
  // 但 onDeepRoute 仍为 true，showChildren 恒真，表现为箭头点了没反应）。
  // 依赖是布尔量，同成员内切换会话不会重跑，所以手动折叠后不会被强行掀开。
  useEffect(() => {
    if (onDeepRoute) setExpanded(true);
  }, [onDeepRoute]);
  const showChildren = (hasDocuments || hasConversations) && expanded;
  // 会话列表按需取：只在二级目录可见且确有会话时才请求，
  // 折叠树里几十个成员行也不会各自发一遍会话列表请求。
  const { data: conversations = [] } = useConversations(member.id, {
    enabled: showChildren && hasConversations,
  });
  // 悬停/聚焦成员行即预取会话列表：把首次展开时才发的请求提前到「有展开意向」时，
  // 让 200ms 的展开动画对着已就绪的内容跑，消除首次展开的布局跳变（详见 hook 注释）。
  // 仅在确有会话时挂载，不对无会话成员发无谓请求。
  const prefetchConversations = usePrefetchConversations(member.id);
  const prefetchOnIntent = hasConversations ? prefetchConversations : undefined;
  // 选中态只标「当前真正打开的那一项」：站在成员详情页时高亮成员行，站在
  // 资料/会话子路由上时只高亮那个子项、成员行恢复普通样式。否则父子会同时
  // 高亮，看不出到底选中了哪一层。右侧「…」按钮的常显也跟着它——选中会话时
  // 父成员行不该有任何「被选中」的痕迹（hover 仍能唤出该按钮）。
  const highlightSelf = active && !onDeepRoute;
  // inert 不是 React 18 认识的 prop，只能经 ref 设置：折叠中的子树高度为 0，
  // 若不挡住焦点，Tab 会停在一个完全看不见的链接上。
  const subtreeRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = subtreeRef.current;
    if (!el) return;
    if (showChildren) el.removeAttribute("inert");
    else el.setAttribute("inert", "");
  }, [showChildren]);

  return (
    <div>
      <div
        className="group relative flex items-center rounded-lg"
        onPointerEnter={prefetchOnIntent}
        onFocusCapture={prefetchOnIntent}
      >
        {hasDocuments || hasConversations ? (
          <button
            type="button"
            onClick={() => setExpanded((value) => !value)}
            aria-label={`${showChildren ? "收起" : "展开"} ${member.name} 的二级目录`}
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
          to={`/app/members/${member.id}`}
          onClick={onNavigate}
          // 双击整行等于点箭头：箭头只有 20px 宽，是个很难瞄的靶子。
          // 无子目录时不响应（没有可展开的东西）。select-none 防止双击选中成员名。
          onDoubleClick={
            hasDocuments || hasConversations ? () => setExpanded((value) => !value) : undefined
          }
          className={cn(
            // 成员名是侧栏的主导航项，用主文本色（与「编辑/删除」菜单项同一档）；
            // 二级项与计数徽标才降到 ink-soft / black-40，层级靠这三档拉开。
            // pl-1（4px）与展开箭头的 ml-1 对齐：箭头与成员名之间的留白即 4px，
            // 不再是 px-2 的 8px（用户 2026-09-15 截图标注收紧）。
            "flex min-w-0 flex-1 select-none items-center gap-2 rounded-lg pl-1 py-2 pr-9 text-sm text-ink transition-colors hover:bg-black/5",
            // 选中态与 hover 同色，所以选中项自己的 hover 要再深一档，
            // 否则鼠标停在当前项上没有任何反馈。cn/tailwind-merge 负责让
            // 这里的 hover 覆盖上一行的 hover。
            highlightSelf && "bg-black/5 hover:bg-black/[0.08]"
          )}
        >
          <User className="h-4 w-4 shrink-0" />
          <span className="truncate">{member.name}</span>
        </NavLink>
        <div
          className={cn(
            "absolute right-2 flex items-center transition-opacity",
            highlightSelf || menuOpen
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
              highlightSelf || menuOpen
                ? "opacity-100"
                : "opacity-0 group-hover:opacity-100 group-focus-within:opacity-100"
            )}
          />
        </div>
      </div>

      {/* 二级目录的高度过渡：grid-template-rows 0fr↔1fr 是唯一不需要预先知道内容
          高度、又能纯 CSS 双向过渡的写法（max-height 要拍一个上限，内容超了会被裁；
          animate-in 只能做单向，收起时元素立即卸载）。子树因此常驻 DOM，两件事必须
          跟上：aria-hidden 把它从可访问性树里摘掉（Testing Library 的 byRole 默认也
          跟随这一点），inert 挡住 Tab 焦点落进一个高度为 0 的区域——inert 在 React 18
          里不是合法 prop，只能经 ref 设置。 */}
      {(hasDocuments || hasConversations) && (
        <div
          className={cn(
            "grid transition-[grid-template-rows] duration-200 ease-out",
            showChildren ? "grid-rows-[1fr]" : "grid-rows-[0fr]"
          )}
        >
          <div ref={subtreeRef} className="overflow-hidden" aria-hidden={!showChildren}>
            {hasDocuments && (
              <NavLink
                to={`/app/members/${member.id}/documents`}
                onClick={onNavigate}
                className={({ isActive }) =>
                  cn(
                    // py-2 与成员行同高（36px）：二级项过去是 py-1.5 的 32px，比父级矮一档
                    "ml-8 flex items-center gap-2 rounded-lg px-2 py-2 text-sm text-ink-soft transition-colors hover:bg-black/5 hover:text-ink",
                    isActive && "bg-black/5 text-ink hover:bg-black/[0.08]"
                  )
                }
              >
                <FolderHeart className="h-4 w-4 shrink-0" aria-hidden />
                <span className="truncate">健康资料</span>
                <span className="ml-auto tabular-nums text-xs text-black/40">
                  {member.document_count}
                </span>
              </NavLink>
            )}

            {/* 会话没有分组标题也没有索引页：每个会话直接作为二级项列在「健康资料」
                旁边（同 ml-8、文字左边缘对齐），少一层纯装饰的目录。会话自身不带图标，
                重命名/删除与截断气泡都收在 ConversationRow 里。 */}
            {hasConversations &&
              conversations.map((conv) => (
                <ConversationRow
                  key={conv.id}
                  memberId={member.id}
                  conversation={conv}
                  onNavigate={onNavigate}
                />
              ))}
          </div>
        </div>
      )}
    </div>
  );
}
