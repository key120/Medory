import { FileText, RotateCcw } from "lucide-react";
import type { ParseStatus } from "@medory/shared";
import { cn } from "@/lib/utils";
import type { UploadQueueItem } from "./useUploadQueue";
import { PARSE_STATUS_LABELS } from "./docLabels";

interface UploadQueueListProps {
  items: UploadQueueItem[];
  onRetry: (localId: string) => void;
  parseStatusByDocId?: Map<string, ParseStatus>;
}

const PHASE_LABELS: Record<UploadQueueItem["phase"], string> = {
  preparing: "准备中",
  uploading: "上传中",
  completing: "校验中",
  queued: "已提交，等待解析",
  duplicate: "已存在，未重复上传",
  error: "上传失败",
};

const UPLOADING_PHASES = new Set<UploadQueueItem["phase"]>(["preparing", "uploading", "completing"]);

/** 行状态文案：上传阶段用 PHASE_LABELS；已上传项优先用文档解析状态（等待解析/解析中）。 */
function rowStatusLabel(item: UploadQueueItem, parseStatusByDocId: Map<string, ParseStatus>): string {
  if (item.phase === "error" || UPLOADING_PHASES.has(item.phase)) return PHASE_LABELS[item.phase];
  const status = item.documentId != null ? parseStatusByDocId.get(item.documentId) : undefined;
  return status ? PARSE_STATUS_LABELS[status] : PHASE_LABELS[item.phase];
}

export function UploadQueueList({ items, onRetry, parseStatusByDocId = new Map() }: UploadQueueListProps) {
  if (items.length === 0) return null;

  const uploading = items.filter((i) => UPLOADING_PHASES.has(i.phase)).length;
  const failed = items.filter((i) => i.phase === "error").length;
  const parsing = items.filter(
    (i) => i.documentId != null && parseStatusByDocId.get(i.documentId) === "processing",
  ).length;
  // 显式计「等待解析」：已上传（非上传中/失败）且其文档解析状态为 pending 或尚未在 map 中出现。
  // 减法兜底会把 deleting/done/partial 等误算进来（尤其 deleting 罕见残留时会谎报「等待解析」）。
  const waiting = items.filter((i) => {
    if (i.phase === "error" || UPLOADING_PHASES.has(i.phase)) return false;
    const st = i.documentId != null ? parseStatusByDocId.get(i.documentId) : undefined;
    return st === undefined || st === "pending";
  }).length;
  const segments = [
    uploading > 0 ? `上传中 ${uploading}` : null,
    waiting > 0 ? `等待解析 ${waiting}` : null,
    parsing > 0 ? `解析中 ${parsing}` : null,
    failed > 0 ? `失败 ${failed}` : null,
  ].filter(Boolean);

  return (
    <section className="mt-4 rounded-card bg-card p-4 shadow-soft">
      {/* 只有摘要是 live region：让每行都播报会把读屏淹没 */}
      <p
        data-testid="upload-queue-summary"
        aria-live="polite"
        className="mb-3 text-sm font-semibold text-ink"
      >
        共 {items.length} 份{segments.length ? ` · ${segments.join(" · ")}` : ""}
      </p>

      <ul className="space-y-2">
        {items.map((item) => (
          <li
            key={item.localId}
            data-testid={`upload-queue-row-${item.localId}`}
            // 固定列宽 grid：文件名列可截断，进度槽宽度恒定，长文件名不会挤错位
            className="grid grid-cols-[auto_minmax(0,1fr)_7rem_6rem_auto] items-center gap-3 text-sm"
          >
            <FileText className="h-4 w-4 shrink-0 text-ink-soft" aria-hidden />
            <span className="truncate text-ink" title={item.fileName}>
              {item.fileName}
            </span>
            <span className={cn("tabular-nums", item.phase === "error" ? "text-danger" : "text-ink-soft")}>
              {rowStatusLabel(item, parseStatusByDocId)}
            </span>
            <div
              role="progressbar"
              aria-label={`${item.fileName} 上传进度`}
              aria-valuenow={item.percent}
              aria-valuemin={0}
              aria-valuemax={100}
              className="h-1.5 w-full overflow-hidden rounded-pill bg-black/10"
            >
              <div
                className={cn("h-full rounded-pill transition-all", item.phase === "error" ? "bg-danger" : "bg-accent")}
                style={{ width: `${item.percent}%` }}
              />
            </div>
            <div className="flex h-8 w-8 items-center justify-center">
              {item.phase === "error" && (
                <button
                  type="button"
                  onClick={() => onRetry(item.localId)}
                  aria-label={`重新上传 ${item.fileName}`}
                  title={`重新上传 ${item.fileName}`}
                  className="flex h-8 w-8 items-center justify-center rounded-pill text-ink-soft transition-colors hover:bg-black/5 hover:text-ink active:scale-95"
                >
                  <RotateCcw className="h-4 w-4" aria-hidden />
                </button>
              )}
            </div>
          </li>
        ))}
      </ul>

      {failed > 0 && (
        <ul className="mt-2 space-y-1 text-xs text-danger">
          {items
            .filter((item) => item.error)
            .map((item) => (
              <li key={item.localId}>
                {item.fileName}：{item.error}
              </li>
            ))}
        </ul>
      )}
    </section>
  );
}
