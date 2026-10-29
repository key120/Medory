import { useEffect, useMemo, useRef, useState } from "react";
import type { DocumentSummary } from "@medory/shared";
import { ChevronDown, ChevronRight, Loader2 } from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { DocumentCard } from "./DocumentCard";
import {
  useBatchDeleteDocuments,
  useBatchDownloadDocuments,
  usePendingBatchDeleteIds,
  useReparseDocument,
} from "./useDocuments";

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
  const download = useBatchDownloadDocuments(memberId);
  // 批量删除走独立 hook：乐观立即移除 + 六份并发，整批只失效一次列表。
  const batchDelete = useBatchDeleteDocuments(memberId);

  // 批量删除的二次确认态（Radix Dialog，与 ConversationRow 的删除确认框同款用法）
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  // 在途标志：三个操作互斥（任一在途时工具栏三按钮全禁用，防双击并发）；
  // handleDownload 直接复用 download.isPending，不另设 state。
  const [parseRunning, setParseRunning] = useState(false);
  // 本组件发起的删除批次。memberId 随批次固定：切成员后旧批次不得写进新成员的 UI。
  const [deleteBatch, setDeleteBatch] = useState<{ memberId: string; ids: string[] } | null>(null);
  // 成员级 pending 遮罩：切页重挂后由 mutation cache 接管，本组件的 state 会丢。
  const pendingDeleteIds = usePendingBatchDeleteIds(memberId);
  const deleteRunning = deleteBatch !== null || pendingDeleteIds.length > 0;
  const batchInFlight = parseRunning || download.isPending || deleteRunning;

  // 在途删除的资料不进视图：乐观移除已把它从缓存剔掉，遮罩负责挡住
  // 「删除尚未落地时又来一次列表重取」的旧值复活。
  const visibleDocuments = useMemo(() => {
    if (pendingDeleteIds.length === 0) return documents;
    const pending = new Set(pendingDeleteIds);
    return documents.filter((document) => !pending.has(document.id));
  }, [documents, pendingDeleteIds]);

  const uploaded = useMemo(() => [...visibleDocuments].sort(byUploadTimeDesc), [visibleDocuments]);
  const groups = useMemo(
    () => (sort === "upload-time" ? [] : groupedDocuments(visibleDocuments, sort)),
    [visibleDocuments, sort]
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
    setParseRunning(true);
    try {
      let skipped = 0;
      for (const id of selectedIds) {
        try {
          await reparse.mutateAsync(id);
        } catch {
          // 409（pending/processing/deleting 等状态拒绝）是「该文件当前不可重解析」的
          // 预期分支：计入跳过、不中断循环；网络等其他错误同样跳过，
          // 汇总文案统一用「已跳过」，失败细节靠控制台/网络面板排查。
          skipped += 1;
        }
      }
      setHint(
        skipped > 0 ? `已重新解析 ${selectedIds.size - skipped} 份，${skipped} 份当前不可重解析已跳过` : null
      );
    } finally {
      setParseRunning(false);
    }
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
    setConfirmingDelete(true);
  }

  async function confirmDelete() {
    const ids = [...selectedIds];
    const batchMemberId = memberId;
    // 同一同步块内关框 + 清选 + 记录批次：确认后立刻不再有模态遮罩。
    setConfirmingDelete(false);
    setSelectedIds(new Set());
    setHint(null);
    setDeleteBatch({ memberId: batchMemberId, ids });
    try {
      const result = await batchDelete.mutateAsync(ids);
      // 切成员或卸载后不得把旧批次的结果写进当前 UI。
      if (batchMemberId !== memberId) return;
      if (result.failed.length > 0) {
        // 失败项回到勾选态，用户可直接重试；已删除项不再勾选。
        setSelectedIds((current) => {
          const next = new Set(current);
          for (const id of result.failed) next.add(id);
          return next;
        });
        setHint(`已删除 ${result.succeeded.length} 份，${result.failed.length} 份删除失败，请重试`);
      } else {
        setHint(null);
      }
    } catch {
      // 整批编排异常（如成员缺失、网络整体不可用）：全部视作失败，允许重试。
      if (batchMemberId !== memberId) return;
      setSelectedIds((current) => {
        const next = new Set(current);
        for (const id of ids) next.add(id);
        return next;
      });
      setHint(`已删除 0 份，${ids.length} 份删除失败，请重试`);
    } finally {
      // 只清自己发起的那一批：期间又起了新批次时不能误清。
      setDeleteBatch((current) =>
        current && current.memberId === batchMemberId && current.ids === ids ? null : current
      );
    }
  }

  /** 进入/退出批量管理；退出时清空选择、提示与在途确认态（进入时保持当前排序与分组结构）。 */
  function toggleBatchMode(checked: boolean) {
    setBatchMode(checked);
    if (!checked) {
      setSelectedIds(new Set());
      setHint(null);
      setConfirmingDelete(false);
    }
  }

  // 删除在途时列表可能已空（全部勾选并删除）。此时不能提前显示普通空态——
  // 用户需要看到「正在删除 N 份…」，否则会以为资料凭空消失、删除没生效。
  if (visibleDocuments.length === 0 && !deleteRunning) {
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
        <div className="flex items-center gap-2.5">
          {/* 全选钉在计数文案左侧：勾选资料时只有右侧字数在变，checkbox 不来回跳。
              aria-label 与可见文字一致（WCAG 2.5.3），否则语音控制说「点击全选」找不到。 */}
          {batchMode && (
            <label className="flex items-center gap-1.5 text-sm text-ink-soft">
              <SelectAllCheckbox documents={visibleDocuments} label="全选" selectedIds={selectedIds} onToggle={() => toggleGroupSelect(visibleDocuments)} />
              全选
            </label>
          )}
          <p className="text-sm text-ink-soft">{batchMode ? `已选 ${selectedIds.size} 份` : `共 ${visibleDocuments.length} 份资料`}</p>
        </div>
        {batchMode ? (
          <div data-testid="batch-actions" className="flex items-center gap-2.5">
            <Button type="button" variant="outline" className="h-8 border-black/15 bg-card px-4 text-ink hover:border-black/25 hover:bg-card hover:text-ink" disabled={batchInFlight} onClick={handleParse}>解析</Button>
            {/* 下载在途（download.isPending）时按钮内显示旋转图标：打包 + 传输整段响应期间按钮置灰，
                加图标让用户知道在进行中而非卡死；落地（保存触发）后 isPending 转 false，恢复常态。
                Button base 已给 gap-2 与 [&_svg]:size-4，图标无需再设尺寸/间距；aria-hidden 保持可访问名为「下载」。 */}
            <Button type="button" variant="outline" className="h-8 border-black/15 bg-card px-4 text-ink hover:border-black/25 hover:bg-card hover:text-ink" disabled={batchInFlight} onClick={handleDownload}>
              {download.isPending && <Loader2 className="animate-spin" aria-hidden />}
              下载
            </Button>
            {/* 删除与解析/下载同为白底浅灰边框，仅文字保持 danger 红。
                hover:text-danger 必须显式覆盖 outline 变体自带的 hover:text-white，
                否则鼠标一悬停红字就变白字。 */}
            <Button
              type="button"
              variant="outline"
              className="h-8 border-black/15 bg-card px-4 text-danger hover:border-black/25 hover:bg-card hover:text-danger"
              disabled={batchInFlight}
              onClick={handleDeleteClick}
            >
              删除
            </Button>
            <label className="ml-2 flex items-center gap-1.5 text-sm text-ink-soft">
              <input
                type="checkbox"
                className="h-4 w-4 accent-accent"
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
                className="h-4 w-4 accent-accent"
                checked={false}
                onChange={(event) => toggleBatchMode(event.target.checked)}
                aria-label="批量管理"
              />
              批量管理
            </label>
          </div>
        )}
      </div>

      {/* 进行中与结果分色：进行中是中性灰（不是错误），结果失败才是红字。
          进行中提示必须在列表已空时也出现——否则用户看不到任何反馈。 */}
      {deleteRunning && (
        <p className="mb-3 text-sm text-ink-soft" role="status">
          正在删除 {deleteBatch ? deleteBatch.ids.length : pendingDeleteIds.length} 份…
        </p>
      )}
      {!deleteRunning && hint && <p className="mb-3 text-sm text-danger" role="status">{hint}</p>}

      {sort === "upload-time" ? (
        // 空列表不渲染零长度的网格容器：删除在途时不该留下一个空壳。
        uploaded.length > 0 ? (
          <DocumentCards
            documents={uploaded}
            memberId={memberId}
            onOpen={onOpen}
            selectable={batchMode}
            selectedIds={selectedIds}
            onToggleSelect={toggleSelect}
          />
        ) : null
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
                  {batchMode && <SelectAllCheckbox documents={group.documents} label={`全选 ${group.label}`} selectedIds={selectedIds} onToggle={() => toggleGroupSelect(group.documents)} />}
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

      {/* 批量删除二次确认框：与 ConversationRow 的删除确认同款 Radix Dialog。
          确认后立即关闭（卡片同步消失，不等请求落地）——原先「在途时禁止关闭」的
          逻辑已成死代码：确认即关框，框内不再有在途态。 */}
      <Dialog open={confirmingDelete} onOpenChange={setConfirmingDelete}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle className="text-brand">删除资料</DialogTitle>
            <DialogDescription>
              确定要删除已勾选的 {selectedIds.size} 份资料吗？原件与解析结果将一并移除，且不可恢复。
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={() => setConfirmingDelete(false)}>
              取消
            </Button>
            <Button type="button" variant="destructive" onClick={confirmDelete}>
              确认删除
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

/**
 * 三态全选 checkbox（组标题全选与工具栏「一键全选」共用）。
 * indeterminate 不是 React 18 认识的 prop，只能经 ref + useEffect 设置
 * （与 MemberRow 设 inert 同模式）。尺寸取 16×16（h-4 w-4）、填充 accent
 * 主题色，与卡片勾选框一致。
 */
function SelectAllCheckbox({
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
      className="h-4 w-4 accent-accent"
      checked={allSelected}
      onChange={onToggle}
      aria-label={label}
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
