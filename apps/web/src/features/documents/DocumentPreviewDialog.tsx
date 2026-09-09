import { useEffect, useState } from "react";
import { FileText, RotateCcw, Trash2 } from "lucide-react";
import type { DocumentSummary } from "@medory/shared";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { StatusBadge } from "./DocumentCard";
import { docTypeLabel } from "./docLabels";
import { useDeleteDocument, useDocument, useReparseDocument } from "./useDocuments";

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
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // 换文档时重置本地确认态，避免上一份的确认框跟着新文档出现
  useEffect(() => {
    setConfirmingDelete(false);
    setError(null);
  }, [document?.id]);

  if (!document) return null;

  const fileUrl = `/api/members/${memberId}/documents/${document.id}/file`;
  const isImage = document.mime_type.startsWith("image/");
  const status = detail?.parse_status ?? document.parse_status;
  const canReparse = status === "failed" || status === "partial";
  const parseError = detail?.parse_error ?? document.parse_error;

  async function handleDelete() {
    setError(null);
    try {
      await deleteDocument.mutateAsync(document!.id);
      onOpenChange(false);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "删除失败");
    }
  }

  async function handleReparse() {
    setError(null);
    try {
      await reparse.mutateAsync(document!.id);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "重试失败");
    }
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
          {/* 左：原件。图片按宽度铺满、纵向可滚动看全（收费凭条这类细长图 object-contain
              会被压得极小、看不清字），顶部对齐方便从头读。窄屏跟随外层 grid 单一滚动，
              桌面本栏独立滚动。PDF 交给浏览器内置查看器。 */}
          <div className="flex min-h-64 justify-center bg-black/5 p-4 md:min-h-0 md:overflow-y-auto">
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

          {/* 右：元数据 + 全文（可滚动） + 固定在本栏底部的操作行。整栏是一个 flex-col：
              内容区独立滚动，操作 footer shrink-0 钉在本栏底部、不随内容滚动，方便随时
              重试/删除。窄屏由外层 grid 单一滚动，footer 自然流在内容之后。 */}
          <div className="flex min-h-0 flex-col border-t border-black/10 md:border-l md:border-t-0">
            <div className="flex flex-col gap-4 p-6 md:min-h-0 md:flex-1 md:overflow-y-auto">
              <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-2 text-sm">
                <Meta label="类型" value={docTypeLabel(detail?.doc_type ?? document.doc_type)} />
                <Meta label="就诊日期" value={detail?.doc_date ?? document.doc_date ?? "—"} />
                <Meta label="机构" value={detail?.institution ?? document.institution ?? "—"} />
                <Meta label="科室" value={detail?.department ?? document.department ?? "—"} />
                <Meta label="就诊人" value={detail?.patient_name ?? "—"} />
              </dl>

              {status === "partial" && (
                <p role="note" className="rounded-card bg-amber-50 p-3 text-sm text-amber-900">
                  全文已保存，问答与检索均可正常使用；如需补全，可重试解析，或换一张更清晰的照片重新上传。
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

              {!detail?.content_md && status !== "failed" && (
                <p className="flex items-center gap-2 text-sm text-ink-soft">
                  <FileText className="h-4 w-4" aria-hidden />
                  正在解析，稍后可查看全文
                </p>
              )}
            </div>

            {/* 操作 footer：钉在右栏底部、不随内容滚动。重试解析在左（存在时），删除资料
                ml-auto 恒靠右——即使没有重试按钮也稳定停在右侧。确认框展开时占满本栏底部。 */}
            <div className="shrink-0 border-t border-black/10 px-6 py-4">
              {error && <p className="mb-2 text-sm text-danger">{error}</p>}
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
                  {canReparse && (
                    <Button variant="outline" onClick={handleReparse} disabled={reparse.isPending}>
                      {/* 不加 mr-*：Button base 已有 gap-2，叠加会变成 16px 的过宽间距 */}
                      <RotateCcw aria-hidden />
                      重试解析
                    </Button>
                  )}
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
