import { FolderHeart, FileText, Stethoscope } from "lucide-react";

const MEMBERS = [
  { name: "张伟", docs: 12, active: true },
  { name: "李娜", docs: 7 },
  { name: "王小萌", docs: 3 },
];

export function MembersMock() {
  return (
    <div className="w-[540px] max-w-full rounded-card bg-card p-5 shadow-soft">
      <div className="mb-4 flex items-center gap-2 px-1 text-base font-semibold text-brand">
        <FolderHeart className="h-5 w-5 text-accent" /> 家庭成员
      </div>
      <ul className="space-y-1.5">
        {MEMBERS.map((m) => (
          <li
            key={m.name}
            className={
              "flex items-center justify-between rounded-lg px-4 py-3 text-sm " +
              (m.active ? "bg-black/5 text-ink" : "text-ink-soft")
            }
          >
            <span className="flex items-center gap-3">
              <span className="flex h-9 w-9 items-center justify-center rounded-full bg-brand text-sm font-semibold text-white">
                {m.name.charAt(0)}
              </span>
              {m.name}
            </span>
            <span className="flex items-center gap-1.5 text-xs text-ink-soft">
              <FileText className="h-4 w-4" /> {m.docs} 份资料
            </span>
          </li>
        ))}
      </ul>
      {/* 最近就诊：呼应「档案 + 就诊时间优先分组」的产品能力 */}
      <div className="mt-4 flex items-center gap-2 rounded-lg bg-black/5 px-4 py-3 text-sm text-ink">
        <Stethoscope className="h-4 w-4 text-accent" />
        张伟 · 最近就诊：2025-08-12 内分泌科
      </div>
    </div>
  );
}
