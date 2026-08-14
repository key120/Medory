import { useState } from "react";
import { FolderHeart } from "lucide-react";
import type { MemberSummary } from "@medory/shared";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { MemberRow } from "./MemberRow";
import type { MemberActionCallbacks } from "./MemberActionsMenu";

interface CollapsedMemberMenuProps extends MemberActionCallbacks {
  members: MemberSummary[];
  activeMemberId?: string;
}

export function CollapsedMemberMenu({
  members,
  activeMemberId,
  onEdit,
  onDelete,
}: CollapsedMemberMenuProps) {
  const [open, setOpen] = useState(false);

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label="打开档案菜单"
          className="flex h-10 w-10 items-center justify-center rounded-lg text-white/75 outline-none transition-colors hover:bg-white/10 hover:text-white focus-visible:bg-white/10 focus-visible:text-white"
        >
          <FolderHeart className="h-5 w-5" />
        </button>
      </PopoverTrigger>
      <PopoverContent
        side="right"
        align="start"
        sideOffset={8}
        className="flex max-h-[min(70vh,32rem)] w-64 flex-col p-2"
      >
        <h2 className="px-3 pb-2 pt-1 text-sm font-semibold text-ink">健康档案</h2>
        <div className="overflow-y-auto rounded-lg bg-house p-1">
          {members.length === 0 ? (
            <p className="px-3 py-4 text-center text-sm text-white/60">暂无健康档案</p>
          ) : (
            <div className="space-y-1">
              {members.map((member) => (
                <MemberRow
                  key={member.id}
                  member={member}
                  active={member.id === activeMemberId}
                  onNavigate={() => setOpen(false)}
                  onEdit={(selectedMember) => {
                    setOpen(false);
                    onEdit(selectedMember);
                  }}
                  onDelete={(selectedMember) => {
                    setOpen(false);
                    onDelete(selectedMember);
                  }}
                />
              ))}
            </div>
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
}
