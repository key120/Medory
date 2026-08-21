import { useState } from "react";
import { Link, useParams } from "react-router-dom";
import { ChevronLeft, Upload } from "lucide-react";
import type { DocumentSummary } from "@medory/shared";
import { Button } from "@/components/ui/button";
import { useMember } from "@/features/members/useMembers";
import { DocumentGrid } from "@/features/documents/DocumentGrid";
import { DocumentPreviewDialog } from "@/features/documents/DocumentPreviewDialog";
import { UploadDropzone } from "@/features/documents/UploadDropzone";
import { UploadQueueList } from "@/features/documents/UploadQueueList";
import { useUpload } from "@/features/documents/UploadProvider";
import { useDocuments } from "@/features/documents/useDocuments";
import { useParseEvents } from "@/features/documents/useParseEvents";

export function MemberDocumentsView() {
  const { memberId } = useParams();
  const { data: member, isLoading, isError } = useMember(memberId);
  const { data: documents = [], isLoading: documentsLoading } = useDocuments(memberId);
  const upload = useUpload();
  const [preview, setPreview] = useState<DocumentSummary | null>(null);

  // 与 MemberView 相同：本页只建一个 EventSource，路由切换会卸载前一个，不会双订阅
  useParseEvents(memberId, documents);

  if (isLoading) return <div className="grid h-full place-items-center text-ink-soft">加载档案…</div>;
  if (isError || !member)
    return <div className="grid h-full place-items-center text-danger">档案不存在或无权访问</div>;

  return (
    <div className="mx-auto max-w-6xl px-8 py-10">
      <Link
        to={`/members/${member.id}`}
        className="inline-flex items-center gap-1 text-sm text-accent hover:underline"
      >
        <ChevronLeft className="h-4 w-4" aria-hidden />
        返回 {member.name} 的档案
      </Link>

      <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-bold text-ink">{member.name} · 健康资料</h1>
        <Button variant="outline" size="sm" onClick={upload.openUploadDialog}>
          <Upload className="mr-2 h-4 w-4" aria-hidden />
          上传资料
        </Button>
      </div>

      <div className="mt-6">
        {documentsLoading ? (
          <p className="py-16 text-center text-sm text-ink-soft">加载资料…</p>
        ) : (
          <DocumentGrid documents={documents} memberId={member.id} onOpen={setPreview} />
        )}
      </div>

      {/* 空列表时把 Dropzone 直接摊在页面上，省掉一次「开对话框」的点击 */}
      {!documentsLoading && documents.length === 0 && (
        <div className="mt-2">
          <UploadDropzone onFiles={upload.enqueue} disabled={!memberId} />
        </div>
      )}

      <UploadQueueList items={upload.items} onRetry={upload.retry} />

      <DocumentPreviewDialog
        document={preview}
        memberId={member.id}
        open={preview !== null}
        onOpenChange={(open) => !open && setPreview(null)}
      />
    </div>
  );
}
