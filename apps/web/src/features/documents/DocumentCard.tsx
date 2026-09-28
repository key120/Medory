import { useState } from "react";
import { FileText } from "lucide-react";
import type { DocumentSummary, ParseStatus } from "@medory/shared";
import { cn } from "@/lib/utils";
import { PARSE_STATUS_CLASSES, docTypeLabel, parseStatusLabel } from "./docLabels";

interface DocumentCardProps {
  document: DocumentSummary;
  memberId: string;
  onOpen: (document: DocumentSummary) => void;
  selectable?: boolean;
  selected?: boolean;
  onToggleSelect?: (id: string) => void;
}

export function StatusBadge({ status }: { status: ParseStatus }) {
  return (
    <span
      className={cn(
        // 固定高度：状态文字长短变化不得让卡片抖动
        "inline-flex h-6 shrink-0 items-center rounded-pill px-2 text-xs font-semibold",
        PARSE_STATUS_CLASSES[status]
      )}
    >
      {parseStatusLabel(status)}
    </span>
  );
}

export function DocumentCard({ document, memberId, onOpen, selectable, selected, onToggleSelect }: DocumentCardProps) {
  const [loaded, setLoaded] = useState(false);
  // 卡片用缩略图端点：命中缩略图则小而可缓存（重复打开瞬显），老文档/无缩略图时服务端回退原件 302。
  // 同源成员嵌套路由，浏览器自动跟随 302；绝不接受外部 URL。
  const thumbUrl = `/api/members/${memberId}/documents/${document.id}/thumb`;
  const isImage = document.mime_type.startsWith("image/");

  return (
    <article className="group relative overflow-hidden rounded-card bg-card shadow-soft transition-shadow hover:shadow-lift">
      {selectable && (
        // checkbox 是覆盖全卡的 onOpen button 的兄弟节点，不能嵌进去（嵌套 button 非法，且会冒泡触发预览）
        <label className="absolute right-2 top-2 z-10 flex h-6 w-6 items-center justify-center rounded-md bg-card/90 shadow-soft">
          <input
            type="checkbox"
            className="h-4 w-4 accent-accent"
            checked={Boolean(selected)}
            aria-label={`选择 ${document.file_name}`}
            onChange={() => onToggleSelect?.(document.id)}
          />
        </label>
      )}
      <button type="button" className="block w-full text-left" onClick={() => onOpen(document)}>
        <div data-testid="doc-thumb" className="aspect-[4/3] overflow-hidden bg-black/5">
          {isImage ? (
            <img
              className={cn(
                "h-full w-full object-cover transition-opacity duration-300",
                loaded ? "opacity-100" : "opacity-0"
              )}
              src={thumbUrl}
              alt={`${document.file_name} 缩略图`}
              loading="lazy"
              decoding="async"
              onLoad={() => setLoaded(true)}
            />
          ) : (
            <div className="grid h-full place-items-center">
              <FileText className="h-12 w-12 text-brand/70" aria-hidden />
            </div>
          )}
        </div>
        <div className="p-4">
          <div className="flex items-start justify-between gap-3">
            <h3 className="min-w-0 truncate text-sm font-semibold text-ink" title={document.file_name}>
              {document.file_name}
            </h3>
            <StatusBadge status={document.parse_status} />
          </div>
          <p data-testid="doc-summary" className="mt-2 line-clamp-2 min-h-10 text-sm text-ink-soft">
            {document.summary ?? docTypeLabel(document.doc_type)}
          </p>
        </div>
      </button>
    </article>
  );
}
