import { FileText, MessagesSquare, ShieldCheck } from "lucide-react";

const FEATURES = [
  { icon: FileText, title: "集中建档", desc: "为每位家人建立独立健康档案，资料井井有条。" },
  { icon: MessagesSquare, title: "AI 咨询", desc: "结合该成员的资料，给出有引用、可溯源的回答。" },
  { icon: ShieldCheck, title: "严格隔离", desc: "档案之间数据互不可见，隐私是第一性约束。" },
];

export function EmptyState({ onCreate }: { onCreate: () => void }) {
  return (
    <div className="grid h-full place-items-center px-6 py-16">
      <div className="max-w-lg text-center">
        <h1 className="text-3xl font-bold text-brand">Medory</h1>
        <p className="mt-2 text-ink-soft">家庭健康档案与 AI 医疗咨询</p>
        <div className="mt-10 grid gap-4 text-left sm:grid-cols-3">
          {FEATURES.map((f) => (
            <div key={f.title} className="rounded-card bg-card p-4 shadow-card">
              <f.icon className="h-6 w-6 text-accent" />
              <h3 className="mt-3 font-semibold text-ink">{f.title}</h3>
              <p className="mt-1 text-sm text-ink-soft">{f.desc}</p>
            </div>
          ))}
        </div>
        <button
          onClick={onCreate}
          className="mt-10 rounded-pill bg-accent px-6 py-3 font-medium text-white transition-transform hover:bg-accent/90 active:scale-95"
        >
          创建第一个档案
        </button>
      </div>
    </div>
  );
}
