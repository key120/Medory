import { FileText } from "lucide-react";
import type { Citation } from "@medory/shared";
import { cn } from "@/lib/utils";

export interface CitationCardProps {
  citation: Citation;
  onOpen: (citation: Citation) => void;
  className?: string;
}

/**
 * 单条引用来源卡：文档名 / 日期 / 引文摘录。
 * 数据只来自后端 message.citations 数组（服务端已校验 chunk 归属），
 * 绝不由回答正文文本反推或构造引用。
 */
export function CitationCard({ citation, onOpen, className }: CitationCardProps) {
  return (
    <button
      type="button"
      data-testid="citation-card"
      onClick={() => onOpen(citation)}
      className={cn(
        "flex w-full items-start gap-2 rounded-card border border-black/10 bg-black/5 px-3 py-2 text-left transition-colors hover:bg-green-light/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent",
        className
      )}
    >
      <FileText className="mt-0.5 h-4 w-4 shrink-0 text-brand" aria-hidden />
      <span className="min-w-0 flex-1">
        {/* 文档名 + 日期同行；doc_date 可空（契约允许），为空就不渲染日期列 */}
        <span className="flex items-baseline gap-2">
          <span className="min-w-0 truncate text-xs font-semibold text-ink" title={citation.doc_name}>
            {citation.doc_name}
          </span>
          {citation.doc_date && <span className="shrink-0 text-xs text-ink-soft">{citation.doc_date}</span>}
        </span>
        <span className="mt-0.5 line-clamp-2 block text-xs leading-relaxed text-ink-soft">
          「{citation.quote}」
        </span>
      </span>
    </button>
  );
}

export function CitationList({
  citations,
  onOpen,
}: {
  citations: Citation[];
  onOpen: (citation: Citation) => void;
}) {
  if (citations.length === 0) return null;
  return (
    <div data-testid="citation-list" className="mt-2 space-y-1.5 border-t border-black/10 pt-2">
      {citations.map((citation, index) => (
        // chunk_id 在一轮回答内已去重；拼上 index 兜底历史数据里的重复
        <CitationCard key={`${citation.chunk_id}-${index}`} citation={citation} onOpen={onOpen} />
      ))}
    </div>
  );
}
