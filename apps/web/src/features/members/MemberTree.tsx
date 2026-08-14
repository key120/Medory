import type { MemberSummary } from "@medory/shared";
import { MemberRow } from "./MemberRow";
import type { MemberActionCallbacks } from "./MemberActionsMenu";

export interface MemberTreeProps extends MemberActionCallbacks {
  members: MemberSummary[];
  activeMemberId?: string;
}

export function MemberTree({
  members,
  activeMemberId,
  onEdit,
  onDelete,
}: MemberTreeProps) {
  return (
    <nav className="space-y-1">
      {members.map((member) => (
        <MemberRow
          key={member.id}
          member={member}
          active={member.id === activeMemberId}
          onEdit={onEdit}
          onDelete={onDelete}
        />
      ))}
    </nav>
  );
}
