import { useState } from "react";
import { Link, useParams } from "react-router-dom";
import { Upload } from "lucide-react";
import type { DocumentSummary } from "@medory/shared";
import { Button } from "@/components/ui/button";
import { useMember } from "@/features/members/useMembers";
import { DocumentCard } from "@/features/documents/DocumentCard";
import { DocumentPreviewDialog } from "@/features/documents/DocumentPreviewDialog";
import { UploadDropzone } from "@/features/documents/UploadDropzone";
import { UploadQueueList } from "@/features/documents/UploadQueueList";
import { useUpload } from "@/features/documents/UploadProvider";
import { useDocuments } from "@/features/documents/useDocuments";
import { useParseEvents } from "@/features/documents/useParseEvents";

const RECENT_LIMIT = 6;

export function MemberView() {
  const { memberId } = useParams();
  const { data: member, isLoading, isError } = useMember(memberId);
  const { data: documents = [] } = useDocuments(memberId);
  const upload = useUpload();
  const [preview, setPreview] = useState<DocumentSummary | null>(null);

  // 只在本页建立一个 EventSource；路由切走时随组件卸载断开
  useParseEvents(memberId, documents);

  if (isLoading) return <div className="grid h-full place-items-center text-ink-soft">加载档案…</div>;
  if (isError || !member)
    return <div className="grid h-full place-items-center text-danger">档案不存在或无权访问</div>;

  const recent = [...documents].sort((a, b) => b.created_at - a.created_at).slice(0, RECENT_LIMIT);

  return (
    <div className="mx-auto max-w-5xl px-8 py-10">
      <h1 className="text-2xl font-bold text-ink">{member.name}</h1>
      <div className="mt-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        <InfoCard label="性别" value={genderLabel(member.gender)} />
        <InfoCard label="出生日期" value={member.birth_date ?? "—"} />
        <InfoCard label="身高" value={member.height_cm ? `${member.height_cm} cm` : "—"} />
        <InfoCard label="体重" value={member.weight_kg ? `${member.weight_kg} kg` : "—"} />
        <InfoCard label="血型" value={member.blood_type ?? "—"} />
        <InfoCard label="慢性病" value={member.chronic_conditions.join("、") || "—"} />
      </div>

      <section className="mt-10">
        {documents.length === 0 ? (
          <>
            <h2 className="text-lg font-semibold text-ink">上传第一份医疗资料</h2>
            <p className="mt-1 text-sm text-ink-soft">
              上传后会自动识别文档类型、就诊日期与关键指标，之后可按时间或机构查阅。
            </p>
            <div className="mt-4">
              <UploadDropzone onFiles={upload.enqueue} disabled={!memberId} />
            </div>
          </>
        ) : (
          <>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h2 className="text-lg font-semibold text-ink">最近资料</h2>
              <div className="flex items-center gap-3">
                <Link
                  to={`/members/${member.id}/documents`}
                  className="text-sm font-semibold text-accent hover:underline"
                >
                  查看全部（{documents.length}）
                </Link>
                <Button variant="outline" size="sm" onClick={upload.openUploadDialog}>
                  <Upload className="mr-2 h-4 w-4" aria-hidden />
                  上传
                </Button>
              </div>
            </div>
            <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {recent.map((document) => (
                <DocumentCard
                  key={document.id}
                  document={document}
                  memberId={member.id}
                  onOpen={setPreview}
                />
              ))}
            </div>
          </>
        )}
        <UploadQueueList items={upload.items} onRetry={upload.retry} />
      </section>

      <DocumentPreviewDialog
        document={preview}
        memberId={member.id}
        open={preview !== null}
        onOpenChange={(open) => !open && setPreview(null)}
      />
    </div>
  );
}

function InfoCard({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-card bg-card p-4 shadow-card">
      <div className="text-xs text-ink-soft">{label}</div>
      <div className="mt-1 truncate text-ink" title={value}>
        {value}
      </div>
    </div>
  );
}

function genderLabel(g: string | null): string {
  return g === "male" ? "男" : g === "female" ? "女" : g === "other" ? "其他" : "—";
}
