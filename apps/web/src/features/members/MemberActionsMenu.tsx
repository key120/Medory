import { MoreHorizontal, Pencil, Trash2 } from "lucide-react";
import type { MemberSummary } from "@medory/shared";
import { cn } from "@/lib/utils";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

export interface MemberActionCallbacks {
  onEdit: (member: MemberSummary) => void;
  onDelete: (member: MemberSummary) => void;
}

export interface MemberActionsMenuProps extends MemberActionCallbacks {
  member: MemberSummary;
  onOpenChange?: (open: boolean) => void;
}

function stopNavigation(event: { stopPropagation(): void }) {
  event.stopPropagation();
}

export function MemberActionsMenu({
  member,
  onEdit,
  onDelete,
  onOpenChange,
  className,
}: MemberActionsMenuProps & { className?: string }) {
  return (
    <DropdownMenu onOpenChange={onOpenChange}>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          aria-label={`管理 ${member.name}`}
          className={cn(
            "rounded-md p-1 text-white/70 outline-none transition-colors hover:bg-white/10 hover:text-white focus-visible:bg-white/10 focus-visible:text-white",
            className
          )}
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
            onEdit(member);
          }}
        >
          <Pencil className="h-4 w-4" />
          编辑
        </DropdownMenuItem>
        <DropdownMenuItem
          className="text-danger focus:text-danger"
          onPointerDown={stopNavigation}
          onSelect={(event) => {
            stopNavigation(event);
            onDelete(member);
          }}
        >
          <Trash2 className="h-4 w-4" />
          删除
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
