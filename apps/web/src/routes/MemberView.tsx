import { useParams } from "react-router-dom";
import { useMember } from "@/features/members/useMembers";

export function MemberView() {
  const { memberId } = useParams();
  const { data: member, isLoading, isError } = useMember(memberId);

  if (isLoading) return <div className="grid h-full place-items-center text-ink-soft">加载档案…</div>;
  if (isError || !member)
    return <div className="grid h-full place-items-center text-danger">档案不存在或无权访问</div>;

  return (
    <div className="mx-auto max-w-3xl px-8 py-10">
      <h1 className="text-2xl font-bold text-ink">{member.name}</h1>
      <div className="mt-6 grid gap-4 sm:grid-cols-2">
        <InfoCard label="性别" value={genderLabel(member.gender)} />
        <InfoCard label="出生日期" value={member.birth_date ?? "—"} />
        <InfoCard label="身高" value={member.height_cm ? `${member.height_cm} cm` : "—"} />
        <InfoCard label="体重" value={member.weight_kg ? `${member.weight_kg} kg` : "—"} />
        <InfoCard label="血型" value={member.blood_type ?? "—"} />
        <InfoCard label="慢性病" value={member.chronic_conditions.join("、") || "—"} />
      </div>

      {/* M2/M3 将在此接入资料上传与 AI 会话 */}
      <div className="mt-8 rounded-card border border-dashed border-black/10 bg-card/50 p-6 text-center text-sm text-ink-soft">
        资料上传与 AI 咨询即将上线（M2 / M3）
      </div>
    </div>
  );
}

function InfoCard({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-card bg-card p-4 shadow-card">
      <div className="text-xs text-ink-soft">{label}</div>
      <div className="mt-1 text-ink">{value}</div>
    </div>
  );
}

function genderLabel(g: string | null): string {
  return g === "male" ? "男" : g === "female" ? "女" : g === "other" ? "其他" : "—";
}
