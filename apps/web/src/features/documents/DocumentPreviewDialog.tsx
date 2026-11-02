import { useEffect, useState } from "react";
import { FileText, RotateCcw, Trash2 } from "lucide-react";
import type { DocumentSummary } from "@medory/shared";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { StatusBadge } from "./DocumentCard";
import { docTypeLabel } from "./docLabels";
import { useDeleteDocument, useDocument, useReparseDocument, useUpdateDocument } from "./useDocuments";
import { EditableMeta } from "./EditableMeta";

interface DocumentPreviewDialogProps {
  document: DocumentSummary | null;
  memberId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export function DocumentPreviewDialog({
  document,
  memberId,
  open,
  onOpenChange,
}: DocumentPreviewDialogProps) {
  const { data: detail } = useDocument(memberId, document?.id);
  const deleteDocument = useDeleteDocument(memberId);
  const reparse = useReparseDocument(memberId);
  const updateDocument = useUpdateDocument(memberId);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  // 左右两栏各自持错误态：重试错误就近显示在左栏按钮行，删除错误显示在右栏 footer。
  // 共用一个 error 会让左栏的失败消息漂到右栏（或反之），定位不直观。
  const [reparseError, setReparseError] = useState<string | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  // 换文档时重置本地确认态与错误，避免上一份的状态跟着新文档出现
  useEffect(() => {
    setConfirmingDelete(false);
    setReparseError(null);
    setDeleteError(null);
  }, [document?.id]);

  if (!document) return null;

  const fileUrl = `/api/members/${memberId}/documents/${document.id}/file`;
  const isImage = document.mime_type.startsWith("image/");
  const status = detail?.parse_status ?? document.parse_status;
  // 许可由服务端判定，包含已超时的 processing；旧响应仍按三个终态回落，不猜创建时间。
  const reparseAllowed = detail?.reparse_allowed ?? (status === "failed" || status === "partial" || status === "done");
  const parseTimedOut = status === "processing" && detail?.reparse_allowed === true;
  const parseError = detail?.parse_error ?? document.parse_error;

  async function handleDelete() {
    setDeleteError(null);
    try {
      await deleteDocument.mutateAsync(document!.id);
      onOpenChange(false);
    } catch (caught) {
      setDeleteError(caught instanceof Error ? caught.message : "删除失败");
    }
  }

  async function handleReparse() {
    setReparseError(null);
    try {
      await reparse.mutateAsync(document!.id);
    } catch (caught) {
      setReparseError(caught instanceof Error ? caught.message : "重试失败");
    }
  }

  async function handleUpdateMetadata(
    field: "doc_date" | "institution",
    newValue: string | null
  ) {
    await updateDocument.mutateAsync({
      docId: document!.id,
      input: { [field]: newValue },
    });
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {/* 不在 Dialog 内再套一层 card：预览面板本身就是那张纸 */}
      <DialogContent className="flex h-[min(85vh,900px)] max-w-6xl flex-col gap-0 overflow-hidden p-0">
        <DialogHeader className="shrink-0 border-b border-black/10 px-6 py-4">
          <DialogTitle className="flex min-w-0 items-center gap-3 text-base">
            <span className="min-w-0 truncate">{document.file_name}</span>
            <StatusBadge status={status} />
          </DialogTitle>
        </DialogHeader>

        <div className="grid min-h-0 flex-1 grid-cols-1 overflow-y-auto md:grid-cols-[3fr_2fr] md:overflow-hidden">
          {/* 左：原件。整栏全部留给图片展示——按宽度铺满、纵向可滚动看全（收费凭条这类细长图
              object-contain 会被压得看不清字），顶部对齐方便从头读。操作按钮（重新解析 / 删除）
              都在右栏底部操作行，左栏不再承载任何按钮。 */}
          <div data-testid="preview-pane" className="flex min-h-64 flex-col bg-black/5 md:min-h-0">
            <div className="flex min-h-64 flex-1 justify-center overflow-hidden bg-black/5 p-4 md:min-h-0 md:overflow-y-auto">
              {isImage ? (
                <img
                  src={fileUrl}
                  alt={`${document.file_name} 原件`}
                  className="h-auto w-full self-start object-contain"
                />
              ) : (
                <iframe src={fileUrl} title={`${document.file_name} 原件`} className="h-full min-h-96 w-full" />
              )}
            </div>
          </div>

          {/* 右：元数据 + 全文（可滚动） + 固定在本栏底部的操作行。整栏是一个 flex-col：
              内容区独立滚动，操作 footer shrink-0 钉在本栏底部、不随内容滚动，方便随时操作。
              窄屏由外层 grid 单一滚动，footer 自然流在内容之后。左侧「重新解析」、右侧「删除资料」
              都在这一行——左栏全部留给原件。 */}
          <div data-testid="meta-pane" className="flex min-h-0 flex-col border-t border-black/10 md:border-l md:border-t-0">
            <div className="flex flex-col gap-4 p-6 md:min-h-0 md:flex-1 md:overflow-y-auto">
              <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-2 text-sm">
                <Meta label="类型" value={docTypeLabel(detail?.doc_type ?? document.doc_type)} />
                <EditableMeta
                  label="就诊日期"
                  value={detail?.doc_date ?? document.doc_date}
                  field="doc_date"
                  onSave={handleUpdateMetadata}
                  disabled={status === "pending" || status === "processing" || status === "deleting"}
                />
                <EditableMeta
                  label="机构"
                  value={detail?.institution ?? document.institution}
                  field="institution"
                  onSave={handleUpdateMetadata}
                  disabled={status === "pending" || status === "processing" || status === "deleting"}
                />
                <Meta label="科室" value={detail?.department ?? document.department ?? "—"} />
                <Meta label="就诊人" value={detail?.patient_name ?? "—"} />
              </dl>

              {parseTimedOut && (
                <p role="note" className="rounded-card bg-black/5 p-3 text-sm text-ink-soft">
                  解析已超时，可重新解析
                </p>
              )}
              {status === "partial" && (
                <p role="note" className="rounded-card bg-amber-50 p-3 text-sm text-amber-900">
                  全文已保存，问答与检索均可正常使用；如需补全，可重新解析，或换一张更清晰的照片重新上传。
                </p>
              )}
              {status === "failed" && (
                <p role="note" className="rounded-card bg-red-50 p-3 text-sm text-danger">
                  解析失败，原件仍可查看与下载。{parseError ? `（${parseError}）` : ""}
                </p>
              )}

              {detail?.summary && (
                <div>
                  <h3 className="text-sm font-semibold text-ink">摘要</h3>
                  <p className="mt-1 text-sm text-ink-soft">{detail.summary}</p>
                </div>
              )}

              {detail?.content_md && (
                <div>
                  <h3 className="text-sm font-semibold text-ink">全文</h3>
                  {/* M2 先用纯文本 whitespace-pre-wrap；M3 接正式 Markdown renderer */}
                  <p className="mt-1 whitespace-pre-wrap break-words text-sm text-ink-soft">{detail.content_md}</p>
                </div>
              )}

              {!detail?.content_md && status !== "failed" && !parseTimedOut && (
                <p className="flex items-center gap-2 text-sm text-ink-soft">
                  <FileText className="h-4 w-4" aria-hidden />
                  正在解析，稍后可查看全文
                </p>
              )}
            </div>

            {/* 操作 footer：钉在右栏底部、不随内容滚动。左侧「重新解析」（failed/partial/done
                三终态常显、居左），右侧「删除资料」（ml-auto 靠右）。两者的错误提示都就近显示
                在本行上方。 */}
            <div className="shrink-0 border-t border-black/10 px-6 py-4">
              {reparseError && <p className="mb-2 text-sm text-danger">{reparseError}</p>}
              {deleteError && <p className="mb-2 text-sm text-danger">{deleteError}</p>}
              {confirmingDelete ? (
                <div data-testid="delete-confirm" className="rounded-card bg-red-50 p-3">
                  <p className="text-sm text-danger">
                    确认删除「{document.file_name}」？原件与解析结果将一并移除，且不可恢复。
                  </p>
                  <div className="mt-3 flex gap-2">
                    <Button variant="destructive" onClick={handleDelete} disabled={deleteDocument.isPending}>
                      确认删除
                    </Button>
                    <Button variant="ghost" onClick={() => setConfirmingDelete(false)} disabled={deleteDocument.isPending}>
                      取消
                    </Button>
                  </div>
                </div>
              ) : (
                <div className="flex items-center gap-2">
                  {/* 始终渲染：未获服务端恢复许可的进行中状态下禁用，而不是消失。 */}
                  <Button
                    variant="outline"
                    onClick={handleReparse}
                    disabled={!reparseAllowed || reparse.isPending}
                  >
                    {/* 不加 mr-*：Button base 已有 gap-2，叠加会变成 16px 的过宽间距 */}
                    <RotateCcw aria-hidden />
                    {reparse.isPending ? "解析中…" : "重新解析"}
                  </Button>
                  <Button
                    variant="ghost"
                    className="ml-auto text-danger hover:text-danger"
                    onClick={() => setConfirmingDelete(true)}
                  >
                    <Trash2 aria-hidden />
                    删除资料
                  </Button>
                </div>
              )}
            </div>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function Meta({ label, value }: { label: string; value: string }) {
  return (
    <>
      <dt className="text-ink-soft">{label}</dt>
      <dd className="min-w-0 truncate text-ink">{value}</dd>
    </>
  );
}
