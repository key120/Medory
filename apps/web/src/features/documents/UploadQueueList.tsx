import { FileText, RotateCcw } from "lucide-react";
import { cn } from "@/lib/utils";
import type { UploadQueueItem } from "./useUploadQueue";

interface UploadQueueListProps {
  items: UploadQueueItem[];
  onRetry: (localId: string) => void;
}

const PHASE_LABELS: Record<UploadQueueItem["phase"], string> = {
  preparing: "准备中",
  uploading: "上传中",
  completing: "校验中",
  queued: "已提交，等待解析",
  duplicate: "已存在，未重复上传",
  error: "上传失败",
};

export function UploadQueueList({ items, onRetry }: UploadQueueListProps) {
  if (items.length === 0) return null;

  const done = items.filter((item) => item.phase === "queued" || item.phase === "duplicate").length;
  const failed = items.filter((item) => item.phase === "error").length;

  return (
    <section className="mt-4 rounded-card bg-card p-4 shadow-card">
      {/* 只有摘要是 live region：让每行都播报会把读屏淹没 */}
      <p
        data-testid="upload-queue-summary"
        aria-live="polite"
        className="mb-3 text-sm font-semibold text-ink"
      >
        共 {items.length} 份 · 已提交 {done} 份{failed > 0 ? ` · 失败 ${failed} 份` : ""}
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
              {PHASE_LABELS[item.phase]}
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
