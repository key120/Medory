import { FolderHeart, FileText } from "lucide-react";

const MEMBERS = [
  { name: "张伟", docs: 12, active: true },
  { name: "李娜", docs: 7 },
  { name: "王小萌", docs: 3 },
];

export function MembersMock() {
  return (
    <div className="w-[380px] max-w-full rounded-card bg-card p-4 shadow-soft">
      <div className="mb-3 flex items-center gap-2 px-1 text-sm font-semibold text-brand">
        <FolderHeart className="h-4 w-4 text-accent" /> 家庭成员
      </div>
      <ul className="space-y-1">
        {MEMBERS.map((m) => (
          <li
            key={m.name}
            className={
              "flex items-center justify-between rounded-lg px-3 py-2.5 text-sm " +
              (m.active ? "bg-black/5 text-ink" : "text-ink-soft")
            }
          >
            <span className="flex items-center gap-2">
              <span className="flex h-7 w-7 items-center justify-center rounded-full bg-brand text-xs font-semibold text-white">
                {m.name.charAt(0)}
              </span>
              {m.name}
            </span>
            <span className="flex items-center gap-1 text-xs text-ink-soft">
              <FileText className="h-3.5 w-3.5" /> {m.docs} 份资料
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}
