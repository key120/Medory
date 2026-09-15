import { useEffect, useMemo, useRef, useState } from "react";
import type { DocumentSummary } from "@medory/shared";
import { ChevronDown, ChevronRight } from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { DocumentCard } from "./DocumentCard";
import { useBatchDownloadDocuments, useDeleteDocument, useReparseDocument } from "./useDocuments";

type SortMode = "upload-time" | "visit-time" | "institution-visit-time";

/** 三个分组模式的窄化类型：分组入口不接受 upload-time，防 fallthrough 误入组合分组。 */
type GroupedSortMode = Exclude<SortMode, "upload-time">;

type DocumentGroup = {
  key: string;
  label: string;
  documents: DocumentSummary[];
};

const UNKNOWN_INSTITUTION = "机构未知";
const UNKNOWN_INSTITUTION_KEY = "__unknown_institution__";
const UNKNOWN_DATE = "就诊日期未知";

/** 上传时间倒序：以 created_at 为准（doc_date 可能缺失或被模型解析错）。 */
function byUploadTimeDesc(a: DocumentSummary, b: DocumentSummary): number {
  return b.created_at - a.created_at;
}

function visitMonth(document: DocumentSummary): string | null {
  return document.doc_date?.slice(0, 7) ?? null;
}

function visitMonthLabel(month: string): string {
  const [year, value] = month.split("-");
  return `${year}年${value}月`;
}

function institutionKey(document: DocumentSummary): string {
  return document.institution || UNKNOWN_INSTITUTION_KEY;
}

function institutionLabel(key: string): string {
  return key === UNKNOWN_INSTITUTION_KEY ? UNKNOWN_INSTITUTION : key;
}

function byVisitDateDesc(a: DocumentSummary, b: DocumentSummary): number {
  const left = a.doc_date ?? "";
  const right = b.doc_date ?? "";
  if (left !== right) return right.localeCompare(left);
  return byUploadTimeDesc(a, b);
}

function compareInstitution(a: DocumentSummary, b: DocumentSummary): number {
  const left = institutionKey(a);
  const right = institutionKey(b);
  if (left === right) return 0;
  if (left === UNKNOWN_INSTITUTION_KEY) return 1;
  if (right === UNKNOWN_INSTITUTION_KEY) return -1;
  return left.localeCompare(right, "zh-Hans-CN");
}

/**
 * 组合模式的排序链：组间按就诊年月倒序（未知垫底）、同年月内机构名升序（未知垫底）；
 * 同组内（机构与年月都相同）继续按就诊日期倒序、再按上传时间倒序。
 */
function byVisitMonthThenInstitution(a: DocumentSummary, b: DocumentSummary): number {
  const left = visitMonth(a) ?? "";
  const right = visitMonth(b) ?? "";
  if (left !== right) {
    if (!left) return 1;
    if (!right) return -1;
    return right.localeCompare(left);
  }
  return compareInstitution(a, b) || byVisitDateDesc(a, b);
}

function groupBy(
  documents: DocumentSummary[],
  getKey: (document: DocumentSummary) => string,
  getLabel: (key: string) => string,
  compare: (a: DocumentSummary, b: DocumentSummary) => number
): DocumentGroup[] {
  const groups = new Map<string, DocumentSummary[]>();
  for (const document of documents) {
    const key = getKey(document);
    const group = groups.get(key);
    if (group) group.push(document);
    else groups.set(key, [document]);
  }

  return [...groups.entries()]
    .map(([key, group]) => ({ key, label: getLabel(key), documents: group.sort(compare) }))
    .sort((a, b) => compare(a.documents[0], b.documents[0]));
}

function visitTimeGroups(documents: DocumentSummary[]): DocumentGroup[] {
  return groupBy(
    documents,
    (document) => visitMonth(document) ?? "unknown-date",
    (key) => (key === "unknown-date" ? UNKNOWN_DATE : visitMonthLabel(key)),
    byVisitDateDesc
  );
}

function institutionVisitTimeGroups(documents: DocumentSummary[]): DocumentGroup[] {
  return groupBy(
    documents,
    (document) => `${institutionKey(document)}|${visitMonth(document) ?? "unknown-date"}`,
    (key) => {
      const separator = key.lastIndexOf("|");
      const institution = institutionLabel(key.slice(0, separator));
      const month = key.slice(separator + 1);
      return `${institution} ${month === "unknown-date" ? UNKNOWN_DATE : visitMonthLabel(month)}`;
    },
    byVisitMonthThenInstitution
  );
}

function groupedDocuments(documents: DocumentSummary[], sort: GroupedSortMode): DocumentGroup[] {
  if (sort === "visit-time") return visitTimeGroups(documents);
  return institutionVisitTimeGroups(documents);
}

export function DocumentGrid({ documents, memberId, onOpen }: DocumentGridProps) {
  const [sort, setSort] = useState<SortMode>("upload-time");
  const [collapsedGroups, setCollapsedGroups] = useState<Set<string>>(new Set());
  const [batchMode, setBatchMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [hint, setHint] = useState<string | null>(null);

  const reparse = useReparseDocument(memberId);
  const remove = useDeleteDocument(memberId);
  const download = useBatchDownloadDocuments(memberId);
  // 删除 mutation 在 Task 7 接确认框时启用；先挂载保持三个操作的依赖形态一致
  void remove;

  const uploaded = useMemo(() => [...documents].sort(byUploadTimeDesc), [documents]);
  const groups = useMemo(
    () => (sort === "upload-time" ? [] : groupedDocuments(documents, sort)),
    [documents, sort]
  );


  function toggleGroup(key: string) {
    setCollapsedGroups((current) => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  function toggleSelect(id: string) {
    setSelectedIds((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function toggleGroupSelect(groupDocs: DocumentSummary[]) {
    setSelectedIds((current) => {
      const next = new Set(current);
      const allSelected = groupDocs.every((document) => next.has(document.id));
      for (const document of groupDocs) {
        if (allSelected) next.delete(document.id);
        else next.add(document.id);
      }
      return next;
    });
  }

  /** 空选门禁：空选时提示并拦截，有选时清掉旧提示放行。 */
  function requireSelection(): boolean {
    if (selectedIds.size === 0) {
      setHint("请先勾选资料文件");
      return false;
    }
    setHint(null);
    return true;
  }

  async function handleParse() {
    if (!requireSelection()) return;
    let failed = 0;
    for (const id of selectedIds) {
      try {
        await reparse.mutateAsync(id);
      } catch {
        failed += 1;
      }
    }
    const succeeded = selectedIds.size - failed;
    setHint(failed === 0 ? null : `已重新解析 ${succeeded} 份，${failed} 份失败`);
  }

  async function handleDownload() {
    if (!requireSelection()) return;
    try {
      await download.mutateAsync([...selectedIds]);
    } catch {
      setHint("下载失败，请重试");
    }
  }

  function handleDeleteClick() {
    if (!requireSelection()) return;
    // 确认框与批量删除在后续任务接入
  }

  /** 进入/退出批量管理；退出时清空选择与提示（进入时保持当前排序与分组结构）。 */
  function toggleBatchMode(checked: boolean) {
    setBatchMode(checked);
    if (!checked) {
      setSelectedIds(new Set());
      setHint(null);
    }
  }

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
        <p className="text-sm text-ink-soft">{batchMode ? `已选 ${selectedIds.size} 份` : `共 ${documents.length} 份资料`}</p>
        {batchMode ? (
          <div className="flex items-center gap-2">
            <Button type="button" variant="ghost" onClick={handleParse}>解析</Button>
            <Button type="button" variant="ghost" onClick={handleDownload}>下载</Button>
            <Button type="button" variant="ghost" className="text-danger" onClick={handleDeleteClick}>删除</Button>
            <label className="ml-2 flex items-center gap-1.5 text-sm text-ink-soft">
              <input
                type="checkbox"
                checked
                onChange={(event) => toggleBatchMode(event.target.checked)}
                aria-label="批量管理"
              />
              批量管理
            </label>
          </div>
        ) : (
          <div className="flex items-center gap-3">
            <div className="inline-flex rounded-pill bg-black/5 p-0.5" role="group" aria-label="资料排序方式">
              <SortButton active={sort === "upload-time"} onClick={() => setSort("upload-time")} label="按上传时间排序" text="上传时间" />
              <SortButton active={sort === "visit-time"} onClick={() => setSort("visit-time")} label="按就诊时间排序" text="就诊时间" />
              <SortButton
                active={sort === "institution-visit-time"}
                onClick={() => setSort("institution-visit-time")}
                label="按机构&就诊时间排序"
                text="机构&就诊时间"
              />
            </div>
            <label className="flex items-center gap-1.5 text-sm text-ink-soft">
              <input
                type="checkbox"
                checked={false}
                onChange={(event) => toggleBatchMode(event.target.checked)}
                aria-label="批量管理"
              />
              批量管理
            </label>
          </div>
        )}
      </div>

      {hint && <p className="mb-3 text-sm text-danger" role="status">{hint}</p>}

      {sort === "upload-time" ? (
        <DocumentCards
          documents={uploaded}
          memberId={memberId}
          onOpen={onOpen}
          selectable={batchMode}
          selectedIds={selectedIds}
          onToggleSelect={toggleSelect}
        />
      ) : (
        <div className="space-y-5">
          {groups.map((group) => {
            const collapsed = collapsedGroups.has(`${sort}:${group.key}`);
            const groupKey = `${sort}:${group.key}`;
            return (
              <section
                key={group.key}
                data-testid="document-group"
                data-group-key={group.key}
                className="space-y-3"
              >
                <div className="flex items-center gap-2">
                  {batchMode && <GroupCheckbox documents={group.documents} label={group.label} selectedIds={selectedIds} onToggle={() => toggleGroupSelect(group.documents)} />}
                  <button
                    type="button"
                    aria-expanded={!collapsed}
                    onClick={() => toggleGroup(groupKey)}
                    className="flex items-center gap-1 text-sm font-semibold text-ink-soft transition-colors hover:text-ink"
                  >
                    <span>{group.label}</span>
                    {collapsed ? (
                      <ChevronRight className="h-3.5 w-3.5" aria-hidden />
                    ) : (
                      <ChevronDown className="h-3.5 w-3.5" aria-hidden />
                    )}
                    <span className="sr-only">{collapsed ? "展开" : "收起"}</span>
                  </button>
                </div>
                {!collapsed && (
                  <DocumentCards
                    documents={group.documents}
                    memberId={memberId}
                    onOpen={onOpen}
                    selectable={batchMode}
                    selectedIds={selectedIds}
                    onToggleSelect={toggleSelect}
                  />
                )}
              </section>
            );
          })}
        </div>
      )}
    </div>
  );
}

/**
 * 分组标题的全选 checkbox。indeterminate 不是 React 18 认识的 prop，
 * 只能经 ref + useEffect 设置（与 MemberRow 设 inert 同模式）。
 */
function GroupCheckbox({
  documents,
  label,
  selectedIds,
  onToggle,
}: {
  documents: DocumentSummary[];
  label: string;
  selectedIds: Set<string>;
  onToggle: () => void;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const selectedCount = documents.filter((document) => selectedIds.has(document.id)).length;
  const allSelected = selectedCount === documents.length;

  useEffect(() => {
    if (inputRef.current) inputRef.current.indeterminate = selectedCount > 0 && !allSelected;
  }, [selectedCount, allSelected]);

  return (
    <input
      ref={inputRef}
      type="checkbox"
      checked={allSelected}
      onChange={onToggle}
      aria-label={`全选 ${label}`}
    />
  );
}

function DocumentCards({
  documents,
  memberId,
  onOpen,
  selectable,
  selectedIds,
  onToggleSelect,
}: {
  documents: DocumentSummary[];
  memberId: string;
  onOpen: (document: DocumentSummary) => void;
  selectable?: boolean;
  selectedIds?: Set<string>;
  onToggleSelect?: (id: string) => void;
}) {
  return (
    <div data-testid="doc-grid" className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4">
      {documents.map((document) => (
        <DocumentCard
          key={document.id}
          document={document}
          memberId={memberId}
          onOpen={onOpen}
          selectable={selectable}
          selected={selectable ? selectedIds?.has(document.id) : undefined}
          onToggleSelect={selectable ? onToggleSelect : undefined}
        />
      ))}
    </div>
  );
}

interface DocumentGridProps {
  documents: DocumentSummary[];
  memberId: string;
  onOpen: (document: DocumentSummary) => void;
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

export { UNKNOWN_DATE, UNKNOWN_INSTITUTION };
