import { useState } from "react";
import { NavLink, useMatch } from "react-router-dom";
import { ChevronDown, ChevronRight, FolderHeart, User } from "lucide-react";
import type { MemberSummary } from "@medory/shared";
import { cn } from "@/lib/utils";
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
  // 已在该成员的资料深路由上时默认展开，让用户看清自己在哪
  const onDocumentsRoute = useMatch(`/members/${member.id}/documents`) !== null;
  const [expanded, setExpanded] = useState(onDocumentsRoute);
  const showChildren = hasDocuments && (expanded || onDocumentsRoute);

  return (
    <div>
      <div className="group relative flex items-center rounded-lg">
        {hasDocuments ? (
          <button
            type="button"
            onClick={() => setExpanded((value) => !value)}
            aria-label={`${expanded || onDocumentsRoute ? "收起" : "展开"} ${member.name} 的二级目录`}
            aria-expanded={showChildren}
            className="ml-1 flex h-6 w-5 shrink-0 items-center justify-center rounded text-white/50 transition-colors hover:text-white"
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
            "flex min-w-0 flex-1 items-center gap-2 rounded-lg px-2 py-2 pr-9 text-sm text-white/80 transition-colors hover:bg-white/10",
            active && "bg-white/15 text-white"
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

      {showChildren && (
        <NavLink
          to={`/members/${member.id}/documents`}
          onClick={onNavigate}
          className={({ isActive }) =>
            cn(
              "ml-7 flex items-center gap-2 rounded-lg px-2 py-1.5 text-sm text-white/70 transition-colors hover:bg-white/10 hover:text-white",
              isActive && "bg-white/15 text-white"
            )
          }
        >
          <FolderHeart className="h-4 w-4 shrink-0" aria-hidden />
          <span className="truncate">健康资料</span>
          <span className="ml-auto tabular-nums text-xs text-white/50">{member.document_count}</span>
        </NavLink>
      )}
    </div>
  );
}
