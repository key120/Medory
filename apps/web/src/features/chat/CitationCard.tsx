import { FileText } from "lucide-react";
import type { Citation } from "@medory/shared";
import { cn } from "@/lib/utils";

export interface CitationGroup {
  docId: string;
  citations: Citation[];
}

export interface CitationCardProps {
  /** 同一份资料在本轮回答里的全部引用（非空）。点击时整组交给抽屉。 */
  citations: Citation[];
  onOpen: (citations: Citation[]) => void;
  className?: string;
}

/**
 * 按 doc_id 归并引用，保持首次出现的顺序。
 * 一轮回答里同一份资料常被引用多处（多个 chunk），但用户看到的应该是"引了这份
 * 资料"这一件事——附件只出一张卡，多处原文留给抽屉里逐段标注。
 */
export function groupCitationsByDocument(citations: Citation[]): CitationGroup[] {
  const order: string[] = [];
  const byDoc = new Map<string, Citation[]>();
  for (const citation of citations) {
    const existing = byDoc.get(citation.doc_id);
    if (existing) {
      existing.push(citation);
      continue;
    }
    byDoc.set(citation.doc_id, [citation]);
    order.push(citation.doc_id);
  }
  return order.map((docId) => ({ docId, citations: byDoc.get(docId) ?? [] }));
}

/**
 * 单份资料的引用卡：只显示文件图标 / 文档名 / 就诊日期（多处引用时另加处数）。
 * **不显示原文摘录**——原文只在点开后的预览抽屉里给（`CitationPreviewDrawer`），
 * 回答下方的引用区保持成一行行紧凑的来源标签，不与回答正文抢注意力。
 * 数据只来自后端 message.citations 数组（服务端已校验 chunk 归属），
 * 绝不由回答正文文本反推或构造引用。
 */
export function CitationCard({ citations, onOpen, className }: CitationCardProps) {
  const first = citations[0];
  if (!first) return null;
  return (
    <button
      type="button"
      data-testid="citation-card"
      onClick={() => onOpen(citations)}
      className={cn(
        "flex w-full items-center gap-2 rounded-card border border-black/10 bg-black/5 px-3 py-2 text-left transition-colors hover:bg-green-light/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent",
        className
      )}
    >
      <FileText className="h-4 w-4 shrink-0 text-brand" aria-hidden />
      {/* 文档名 + 就诊日期同行；doc_date 可空（契约允许），为空就不渲染日期列 */}
      <span className="min-w-0 truncate text-xs font-semibold text-ink" title={first.doc_name}>
        {first.doc_name}
      </span>
      {first.doc_date && <span className="shrink-0 text-xs text-ink-soft">{first.doc_date}</span>}
      {/* 处数只在真有多处时出现：单处时它是纯噪声 */}
      {citations.length > 1 && (
        <span className="shrink-0 text-xs text-ink-soft">· {citations.length} 处引用</span>
      )}
    </button>
  );
}

export function CitationList({
  citations,
  onOpen,
}: {
  citations: Citation[];
  onOpen: (citations: Citation[]) => void;
}) {
  if (citations.length === 0) return null;
  return (
    <div data-testid="citation-list" className="mt-2 space-y-1.5 border-t border-black/10 pt-2">
      {groupCitationsByDocument(citations).map((group) => (
        <CitationCard key={group.docId} citations={group.citations} onOpen={onOpen} />
      ))}
    </div>
  );
}
