import { useEffect, useRef, useState } from "react";
import { NavLink, useMatch } from "react-router-dom";
import { MoreHorizontal, Pencil, Trash2 } from "lucide-react";
import type { ConversationSummary } from "@medory/shared";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useDeleteConversation, useRenameConversation } from "./useConversations";

interface ConversationRowProps {
  memberId: string;
  conversation: ConversationSummary;
  onNavigate?: () => void;
}

function stopNavigation(event: { stopPropagation(): void }) {
  event.stopPropagation();
}

/**
 * 侧栏里的单个会话项。与「健康资料」同层：ml-7 + 一个与图标等宽的透明占位，
 * 让没有图标的会话标题仍与带图标的兄弟项文字左对齐（同 MemberRow 里无子目录
 * 成员行的占位思路）。
 *
 * 重命名走行内编辑：Enter 或失焦保存，Escape 放弃。删除带确认对话框——会话行
 * 一删，它的全部消息会被 0004 的 ON DELETE CASCADE 一起清掉，不可撤销。
 */
export function ConversationRow({ memberId, conversation, onNavigate }: ConversationRowProps) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(conversation.title);
  const [menuOpen, setMenuOpen] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  // 只有真被截断时才给气泡：短标题也弹一遍全称纯属噪声
  const [truncated, setTruncated] = useState(false);
  const labelRef = useRef<HTMLSpanElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  // Escape 会先卸载 input，blur 保存路径必须能识别「这是放弃，不是提交」
  const abandonRef = useRef(false);

  const rename = useRenameConversation(memberId);
  const remove = useDeleteConversation(memberId);
  const isActive = useMatch(`/members/${memberId}/conversations/${conversation.id}`) !== null;

  // 侧栏宽度固定，挂载与标题变化时各测一次就够
  useEffect(() => {
    const el = labelRef.current;
    if (el) setTruncated(el.scrollWidth > el.clientWidth);
  }, [conversation.title]);

  function startEditing() {
    abandonRef.current = false;
    setDraft(conversation.title);
    setEditing(true);
  }

  // 进入编辑态即全选：用户最常见的意图是整条替换（截图里的蓝色高亮就是这个态）
  useEffect(() => {
    if (!editing) return;
    const el = inputRef.current;
    if (!el) return;
    el.focus();
    el.select();
  }, [editing]);

  function commit() {
    if (abandonRef.current) return;
    setEditing(false);
    const title = draft.trim();
    // 空标题会被服务端 schema 拒绝；未改动则无需往返
    if (!title || title === conversation.title) return;
    rename.mutate({ conversationId: conversation.id, title });
  }

  function abandon() {
    abandonRef.current = true;
    setEditing(false);
    setDraft(conversation.title);
  }

  async function handleDelete() {
    setDeleteError(null);
    try {
      await remove.mutateAsync(conversation.id);
      setConfirming(false);
    } catch {
      setDeleteError("删除失败，请重试");
    }
  }

  if (editing) {
    return (
      <div className="ml-7 flex items-center gap-2 px-2 py-2">
        <span className="h-4 w-4 shrink-0" aria-hidden />
        <input
          ref={inputRef}
          value={draft}
          maxLength={200}
          aria-label={`重命名会话 ${conversation.title}`}
          onChange={(event) => setDraft(event.target.value)}
          onBlur={commit}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              commit();
            } else if (event.key === "Escape") {
              event.preventDefault();
              abandon();
            }
          }}
          className="min-w-0 flex-1 rounded-md border border-accent/40 bg-card px-1.5 py-0.5 text-sm text-ink outline-none focus:ring-2 focus:ring-accent/40"
        />
      </div>
    );
  }

  return (
    <div className="group/conv relative flex items-center">
      <Tooltip>
        <TooltipTrigger asChild>
          <NavLink
            to={`/members/${memberId}/conversations/${conversation.id}`}
            onClick={onNavigate}
            // className 必须是字符串，不能用 NavLink 的 ({isActive}) => … 函数形式：
            // Radix 的 asChild/Slot 会把 child 的 className 与自己的做字符串拼接，
            // 函数会被 toString() 成源码，整行样式当场失效。选中态因此改由 useMatch 判定。
            className={cn(
              // py-2 与成员行/健康资料同高（36px），二级项不再比父级矮一档
              "ml-7 flex min-w-0 flex-1 items-center gap-2 rounded-lg px-2 py-2 pr-9 text-sm text-ink-soft transition-colors hover:bg-black/5 hover:text-ink",
              isActive && "bg-black/5 text-ink hover:bg-black/[0.08]"
            )}
          >
            {/* 与「健康资料」的图标等宽的占位：会话本身不要图标，但文字要对齐 */}
            <span className="h-4 w-4 shrink-0" aria-hidden />
            <span ref={labelRef} className="truncate">
              {conversation.title}
            </span>
          </NavLink>
        </TooltipTrigger>
        {truncated && <TooltipContent side="right">{conversation.title}</TooltipContent>}
      </Tooltip>

      <div
        className={cn(
          "absolute right-2 flex items-center transition-opacity",
          menuOpen
            ? "opacity-100"
            : "opacity-0 group-hover/conv:opacity-100 group-focus-within/conv:opacity-100"
        )}
      >
        <DropdownMenu onOpenChange={setMenuOpen}>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              aria-label={`管理会话 ${conversation.title}`}
              className="rounded-md p-1 text-ink-soft outline-none transition-colors hover:bg-black/5 hover:text-ink focus-visible:bg-black/5 focus-visible:text-ink"
              onPointerDown={stopNavigation}
              onClick={stopNavigation}
            >
              <MoreHorizontal className="h-4 w-4" />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem
              onPointerDown={stopNavigation}
              onSelect={(event) => {
                stopNavigation(event);
                startEditing();
              }}
            >
              <Pencil className="h-4 w-4" />
              重命名
            </DropdownMenuItem>
            <DropdownMenuItem
              className="text-danger focus:text-danger"
              onPointerDown={stopNavigation}
              onSelect={(event) => {
                stopNavigation(event);
                setConfirming(true);
              }}
            >
              <Trash2 className="h-4 w-4" />
              删除
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>

      <Dialog
        open={confirming}
        onOpenChange={(next) => {
          if (!next && remove.isPending) return;
          if (!next) setDeleteError(null);
          setConfirming(next);
        }}
      >
        <DialogContent
          onEscapeKeyDown={(event) => {
            if (remove.isPending) event.preventDefault();
          }}
          onInteractOutside={(event) => {
            if (remove.isPending) event.preventDefault();
          }}
        >
          <DialogHeader>
            <DialogTitle className="text-brand">删除会话</DialogTitle>
            <DialogDescription>
              确定要删除“{conversation.title}”吗？该会话的全部问答记录会一并删除，此操作无法撤销。
            </DialogDescription>
          </DialogHeader>
          {deleteError && <p className="text-sm text-danger">{deleteError}</p>}
          <DialogFooter>
            <Button
              type="button"
              variant="ghost"
              disabled={remove.isPending}
              onClick={() => setConfirming(false)}
            >
              取消
            </Button>
            <Button
              type="button"
              variant="destructive"
              disabled={remove.isPending}
              onClick={handleDelete}
            >
              {remove.isPending ? "删除中…" : "确认删除"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
