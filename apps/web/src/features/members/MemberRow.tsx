import { useState } from "react";
import { NavLink } from "react-router-dom";
import { User } from "lucide-react";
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

  return (
    <div className="group relative flex items-center rounded-lg">
      <NavLink
        to={`/members/${member.id}`}
        onClick={onNavigate}
        className={cn(
          "flex min-w-0 flex-1 items-center gap-2 rounded-lg px-3 py-2 pr-9 text-sm text-white/80 transition-colors hover:bg-white/10",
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
  );
}
