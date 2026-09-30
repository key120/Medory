import { FileText, Check, Clock, AlertTriangle, Download } from "lucide-react";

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
      <Icon className="h-4 w-4" /> {map.label}
    </span>
  );
}

export function UploadsMock() {
  return (
    <div className="w-[540px] max-w-full rounded-card bg-card p-5 shadow-soft">
      <div className="mb-4 px-1 text-base font-semibold text-brand">最近上传</div>
      <ul className="space-y-2">
        {CARDS.map((c) => (
          <li key={c.name} className="flex items-center justify-between rounded-lg bg-black/5 px-4 py-3">
            <span className="flex items-center gap-2.5 text-sm text-ink">
              <FileText className="h-5 w-5 text-accent" /> {c.name}
            </span>
            <Badge status={c.status} />
          </li>
        ))}
      </ul>
      {/* 批量能力：与产品批量下载/批量管理对齐 */}
      <div className="mt-4 flex items-center justify-between rounded-lg bg-black/5 px-4 py-3 text-sm text-ink">
        <span className="flex items-center gap-2 text-xs text-ink-soft">
          已选 3 份 · 可打包下载或批量重新解析
        </span>
        <span className="flex items-center gap-1.5 text-xs font-medium text-accent">
          <Download className="h-4 w-4" /> 批量下载
        </span>
      </div>
    </div>
  );
}
