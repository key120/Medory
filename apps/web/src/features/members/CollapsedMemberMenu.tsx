import { useState } from "react";
import { Users } from "lucide-react";
import type { MemberSummary } from "@medory/shared";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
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
      {/* 只在侧栏收起态使用，图标没有文字标签，所以无条件带名称气泡。
          Tooltip 与 Popover 共用同一按钮，按 shadcn 惯例双层 asChild 嵌套。 */}
      <Tooltip>
        <TooltipTrigger asChild>
          <PopoverTrigger asChild>
            <button
              type="button"
              aria-label="打开档案菜单"
              className="flex h-10 w-10 items-center justify-center rounded-lg text-ink-soft outline-none transition-colors hover:bg-black/5 hover:text-ink focus-visible:bg-black/5 focus-visible:text-ink"
            >
              <Users className="h-5 w-5" />
            </button>
          </PopoverTrigger>
        </TooltipTrigger>
        <TooltipContent side="right">打开档案菜单</TooltipContent>
      </Tooltip>
      <PopoverContent
        side="right"
        align="start"
        sideOffset={8}
        className="flex max-h-[min(70vh,32rem)] w-64 flex-col p-2"
      >
        <h2 className="px-3 pb-2 pt-1 text-sm font-semibold text-ink">健康档案</h2>
        {/* 弹层本身即白底，成员行沿用侧栏那套浅底样式，这里只保留滚动 */}
        <div className="overflow-y-auto">
          {members.length === 0 ? (
            <p className="px-3 py-4 text-center text-sm text-ink-soft">暂无健康档案</p>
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
