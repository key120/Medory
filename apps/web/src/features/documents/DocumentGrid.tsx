import { useMemo, useState } from "react";
import type { DocumentSummary } from "@medory/shared";
import { cn } from "@/lib/utils";
import { DocumentCard } from "./DocumentCard";

type SortMode = "time" | "institution";

const UNKNOWN_INSTITUTION = "机构未知";

interface DocumentGridProps {
  documents: DocumentSummary[];
  memberId: string;
  onOpen: (document: DocumentSummary) => void;
}

/** 时间倒序：以 created_at 为准（doc_date 可能缺失或被模型解析错）。 */
function byTimeDesc(a: DocumentSummary, b: DocumentSummary): number {
  return b.created_at - a.created_at;
}

/**
 * 按机构分组：有机构的按机构名排序在前，机构未知统一落到最后；组内仍时间倒序。
 * 不用 null 参与字符串比较——那会让「未知」随 locale 漂移到中间。
 */
function byInstitution(a: DocumentSummary, b: DocumentSummary): number {
  const left = a.institution ?? "";
  const right = b.institution ?? "";
  if (left !== right) {
    if (!left) return 1;
    if (!right) return -1;
    return left.localeCompare(right, "zh-Hans-CN");
  }
  return byTimeDesc(a, b);
}

export function DocumentGrid({ documents, memberId, onOpen }: DocumentGridProps) {
  const [sort, setSort] = useState<SortMode>("time");

  const sorted = useMemo(
    () => [...documents].sort(sort === "time" ? byTimeDesc : byInstitution),
    [documents, sort]
  );

  if (documents.length === 0) {
    // 空态不套卡片边框：避免出现「空卡片里再套空卡片」的观感
    return (
      <div className="py-16 text-center">
        <p className="text-sm font-semibold text-ink">还没有医疗资料</p>
        <p className="mt-1 text-sm text-ink-soft">上传化验单、影像报告或病历，之后就能在这里查看</p>
      </div>
    );
  }

  return (
    <div>
      <div className="mb-4 flex items-center justify-between gap-3">
        <p className="text-sm text-ink-soft">共 {documents.length} 份资料</p>
        <div className="inline-flex rounded-pill bg-black/5 p-0.5" role="group" aria-label="资料排序方式">
          <SortButton active={sort === "time"} onClick={() => setSort("time")} label="按时间排序" text="时间" />
          <SortButton
            active={sort === "institution"}
            onClick={() => setSort("institution")}
            label="按机构排序"
            text="机构"
          />
        </div>
      </div>

      <div
        data-testid="doc-grid"
        className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4"
      >
        {sorted.map((document) => (
          <DocumentCard key={document.id} document={document} memberId={memberId} onOpen={onOpen} />
        ))}
      </div>
    </div>
  );
}

function SortButton({
  active,
  onClick,
  label,
  text,
}: {
  active: boolean;
  onClick: () => void;
  label: string;
  text: string;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={label}
      aria-pressed={active}
      className={cn(
        "rounded-pill px-3 py-1 text-sm transition-colors active:scale-95",
        active ? "bg-card text-ink shadow-soft" : "text-ink-soft hover:text-ink"
      )}
    >
      {text}
    </button>
  );
}

export { UNKNOWN_INSTITUTION };
