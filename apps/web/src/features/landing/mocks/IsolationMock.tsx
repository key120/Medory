import { ShieldCheck, EyeOff, Lock } from "lucide-react";

export function IsolationMock() {
  return (
    <div className="w-[540px] max-w-full rounded-card bg-card p-5 shadow-soft">
      <div className="mb-4 px-1 text-base font-semibold text-brand">成员隔离</div>
      <div className="grid grid-cols-2 gap-3">
        {[{ n: "张伟", d: "12 份" }, { n: "李娜", d: "7 份" }].map((p, i) => (
          <div key={p.n} className="rounded-lg bg-black/5 p-4 text-center">
            <div className="text-sm font-semibold text-ink">{p.n}</div>
            <div className="text-xs text-ink-soft">{p.d} 份</div>
            {i === 0 && (
              <div className="mt-2 flex items-center justify-center gap-1 text-xs text-brand">
                <EyeOff className="h-4 w-4" /> 看不到李娜
              </div>
            )}
          </div>
        ))}
      </div>
      {/* 四道防线明细：把「隔离」从口号落到机制 */}
      <div className="mt-4 space-y-1.5">
        <div className="flex items-center gap-2 rounded-lg bg-black/5 px-4 py-2.5 text-xs text-ink">
          <Lock className="h-4 w-4 shrink-0 text-accent" /> 路由 · 访问守卫 · 检索双过滤 · Prompt 显式声明
        </div>
      </div>
      <div className="mt-3 flex items-center gap-2 rounded-lg bg-black/5 px-4 py-3 text-sm text-ink">
        <ShieldCheck className="h-4 w-4 text-accent" /> 四道防线 · 严格成员隔离，宁可报错也不串档
      </div>
    </div>
  );
}
