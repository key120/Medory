import { NavLink } from "react-router-dom";
import { User } from "lucide-react";
import type { MemberSummary } from "@medory/shared";
import { cn } from "@/lib/utils";

export function MemberTree({ members }: { members: MemberSummary[] }) {
  return (
    <nav className="space-y-1">
      {members.map((m) => (
        <NavLink
          key={m.id}
          to={`/members/${m.id}`}
          className={({ isActive }) =>
            cn(
              "flex items-center gap-2 rounded-lg px-3 py-2 text-sm text-white/80 transition-colors hover:bg-white/10",
              isActive && "bg-white/15 text-white"
            )
          }
        >
          <User className="h-4 w-4 shrink-0" />
          <span className="truncate">{m.name}</span>
        </NavLink>
      ))}
    </nav>
  );
}
