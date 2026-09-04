import { useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { ChevronLeft, MessageSquarePlus, Upload } from "lucide-react";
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
import { isActiveParseStatus } from "@/features/documents/docLabels";
import { useCreateConversation } from "@/features/chat/useConversations";

export function MemberDocumentsView() {
  const { memberId } = useParams();
  const navigate = useNavigate();
  const { data: member, isLoading, isError } = useMember(memberId);
  const { data: documents = [], isLoading: documentsLoading } = useDocuments(memberId);
  const upload = useUpload();
  const createConversation = useCreateConversation(memberId);
  const [preview, setPreview] = useState<DocumentSummary | null>(null);
  const [createError, setCreateError] = useState(false);

  // 与 MemberView 相同：本页只建一个 EventSource，路由切换会卸载前一个，不会双订阅
  useParseEvents(memberId, documents);

  if (isLoading) return <div className="grid h-full place-items-center text-ink-soft">加载档案…</div>;
  if (isError || !member)
    return <div className="grid h-full place-items-center text-danger">档案不存在或无权访问</div>;

  // 只作状态展示，不阻止上传或新建会话
  const activeParseCount = documents.filter((document) => isActiveParseStatus(document.parse_status)).length;

  async function handleCreateConversation() {
    if (!memberId) return;
    setCreateError(false);
    try {
      const conversation = await createConversation.mutateAsync();
      navigate(`/members/${memberId}/conversations/${conversation.id}`);
    } catch {
      setCreateError(true);
    }
  }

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
        <div className="flex flex-wrap items-center gap-3">
          {activeParseCount > 0 && (
            <span data-testid="active-parse-count" className="text-sm text-ink-soft">
              {activeParseCount} 份解析中
            </span>
          )}
          {createError && (
            <p role="alert" className="text-sm text-danger">
              新建会话失败，请重试
            </p>
          )}
          <Button variant="outline" size="sm" onClick={handleCreateConversation} disabled={createConversation.isPending}>
            {/* 不加 mr-*：Button base 已有 gap-2，叠加会变成 16px 的过宽间距 */}
            <MessageSquarePlus aria-hidden />
            新建会话
          </Button>
          <Button variant="outline" size="sm" onClick={upload.openUploadDialog}>
            <Upload aria-hidden />
            上传资料
          </Button>
        </div>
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
