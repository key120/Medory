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
  // 三种终态都允许在弹窗内重新解析（与批量入口对 done 的放宽对齐，见「解析流水线的不变式」——
  // reparse 后端接受 failed/partial/done）；pending/processing/deleting 是进行中/过渡态，
  // 后端会 409 REPARSE_NOT_ALLOWED，故这些状态下不展示按钮。
  const canReparse = status === "failed" || status === "partial" || status === "done";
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
              会被压得极小、看不清字），顶部对齐方便从头读。整栏改为 flex-col：
              原件预览区 flex-1 独立滚动，底部钉一个 shrink-0 操作行承载「重试解析」
              （居左），方便读原件时随时触发重解析，不必跳到右栏。 */}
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

            {/* 重新解析钉在左栏原件区底部、居左（justify-start）；三种终态（failed/partial/done）
                都常显示，方便读原件时随时在弹窗内重新触发解析。重试的错误提示就近放在本行，
                不漂到右栏。 */}
            {canReparse && (
              <div className="flex shrink-0 flex-col gap-2 border-t border-black/10 bg-card px-4 py-3">
                {reparseError && <p className="text-sm text-danger">{reparseError}</p>}
                <div className="flex items-center justify-start gap-2">
                  <Button variant="outline" onClick={handleReparse} disabled={reparse.isPending}>
                    {/* 不加 mr-*：Button base 已有 gap-2，叠加会变成 16px 的过宽间距 */}
                    <RotateCcw aria-hidden />
                    {reparse.isPending ? "解析中…" : "重新解析"}
                  </Button>
                </div>
              </div>
            )}
          </div>

          {/* 右：元数据 + 全文（可滚动） + 固定在本栏底部的操作行。整栏是一个 flex-col：
              内容区独立滚动，操作 footer shrink-0 钉在本栏底部、不随内容滚动，方便随时
              删除。窄屏由外层 grid 单一滚动，footer 自然流在内容之后。
              重试解析已迁到左栏，本行只承载「删除资料」——它是唯一按钮，
              ml-auto 恒靠右（与迁移前观感一致：即使没有重试按钮也稳定停在右侧）。 */}
          <div data-testid="meta-pane" className="flex min-h-0 flex-col border-t border-black/10 md:border-l md:border-t-0">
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

              {!detail?.content_md && status !== "failed" && (
                <p className="flex items-center gap-2 text-sm text-ink-soft">
                  <FileText className="h-4 w-4" aria-hidden />
                  正在解析，稍后可查看全文
                </p>
              )}
            </div>

            {/* 删除操作 footer：钉在右栏底部、不随内容滚动。重试错误提示已随按钮迁到
                左栏，这里只展示删除相关错误。 */}
            <div className="shrink-0 border-t border-black/10 px-6 py-4">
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
