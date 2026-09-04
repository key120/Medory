import { useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { MessageSquarePlus, Upload } from "lucide-react";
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
import { isActiveParseStatus } from "@/features/documents/docLabels";
import { useCreateConversation } from "@/features/chat/useConversations";

// 4 列 × 2 行：网格与「健康资料」页同断点，所以取 8 条才刚好铺满两整行
const RECENT_LIMIT = 8;

export function MemberView() {
  const { memberId } = useParams();
  const navigate = useNavigate();
  const { data: member, isLoading, isError } = useMember(memberId);
  const { data: documents = [] } = useDocuments(memberId);
  const upload = useUpload();
  const createConversation = useCreateConversation(memberId);
  const [preview, setPreview] = useState<DocumentSummary | null>(null);
  const [createError, setCreateError] = useState(false);

  // 只在本页建立一个 EventSource；路由切走时随组件卸载断开
  useParseEvents(memberId, documents);

  if (isLoading) return <div className="grid h-full place-items-center text-ink-soft">加载档案…</div>;
  if (isError || !member)
    return <div className="grid h-full place-items-center text-danger">档案不存在或无权访问</div>;

  const recent = [...documents].sort((a, b) => b.created_at - a.created_at).slice(0, RECENT_LIMIT);
  // 「活跃解析」= 待处理/进行中；只作状态展示，绝不阻止新建会话或上传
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
    // max-w-6xl 与「健康资料」页同宽：两页同一成员上下切换，可视区宽度不该跳一下
    <div className="mx-auto max-w-6xl px-8 py-10">
      {/* 标题行右侧挂「新建会话」，与「健康资料」页的 header 同结构（那里是
          标题 + 解析计数 + 两个线框按钮）。此前它单独占一行且是实心按钮，
          在两页之间来回切时位置和权重都会跳。 */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-bold text-ink">{member.name}</h1>
        <div className="flex flex-wrap items-center gap-3">
          {activeParseCount > 0 && (
            <span data-testid="active-parse-count" className="text-sm text-ink-soft">
              {activeParseCount} 份资料解析中
            </span>
          )}
          {createError && (
            <p role="alert" className="text-sm text-danger">
              新建会话失败，请重试
            </p>
          )}
          <Button
            variant="outline"
            size="sm"
            onClick={handleCreateConversation}
            disabled={createConversation.isPending}
          >
            {/* 图标不再带 mr-2：Button 的 base 已有 gap-2，两者叠加会变成 16px
                的过宽间距；尺寸也由 base 的 [&_svg]:size-4 统一，不必重复写 */}
            <MessageSquarePlus aria-hidden />
            新建会话
          </Button>
        </div>
      </div>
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
              <h2 className="text-lg font-semibold text-ink">
                最近资料
                {/* 只在真被截断时才挂后缀：资料不足上限时全部都在这一页，
                    再写「最近 8 份」反而误导。浅灰 + 不加粗，与标题分出层次。 */}
                {documents.length > RECENT_LIMIT && (
                  <span className="ml-1 text-sm font-normal text-ink-soft">
                    （最近 {RECENT_LIMIT} 份）
                  </span>
                )}
              </h2>
              <div className="flex items-center gap-3">
                <Link
                  to={`/members/${member.id}/documents`}
                  className="text-sm font-semibold text-accent hover:underline"
                >
                  查看全部（{documents.length}）
                </Link>
                <Button variant="outline" size="sm" onClick={upload.openUploadDialog}>
                  <Upload aria-hidden />
                  上传资料
                </Button>
              </div>
            </div>
            {/* 断点与 DocumentGrid 完全一致，两页的卡片列数因此在任何宽度下都相同 */}
            <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4">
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
    <div className="rounded-card bg-card p-4 shadow-soft">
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
