import { FileText, Check, Clock, AlertTriangle } from "lucide-react";

const CARDS = [
  { name: "2025体检报告.pdf", status: "done" as const },
  { name: "血常规_08月.png", status: "processing" as const },
  { name: "眼底照.heic", status: "partial" as const },
];

function Badge({ status }: { status: "done" | "processing" | "partial" }) {
  const map = {
    done: { icon: Check, label: "已完成", cls: "text-brand" },
    processing: { icon: Clock, label: "解析中", cls: "text-ink-soft" },
    partial: { icon: AlertTriangle, label: "部分解析", cls: "text-ink-soft" },
  }[status];
  const Icon = map.icon;
  return (
    <span className={"flex items-center gap-1 text-xs " + map.cls}>
      <Icon className="h-3.5 w-3.5" /> {map.label}
    </span>
  );
}

export function UploadsMock() {
  return (
    <div className="w-[380px] max-w-full rounded-card bg-card p-4 shadow-soft">
      <div className="mb-3 px-1 text-sm font-semibold text-brand">最近上传</div>
      <ul className="space-y-2">
        {CARDS.map((c) => (
          <li key={c.name} className="flex items-center justify-between rounded-lg bg-black/5 px-3 py-2.5">
            <span className="flex items-center gap-2 text-sm text-ink">
              <FileText className="h-4 w-4 text-accent" /> {c.name}
            </span>
            <Badge status={c.status} />
          </li>
        ))}
      </ul>
    </div>
  );
}
