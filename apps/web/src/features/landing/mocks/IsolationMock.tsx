import { ShieldCheck, EyeOff } from "lucide-react";

export function IsolationMock() {
  return (
    <div className="w-[380px] max-w-full rounded-card bg-card p-4 shadow-soft">
      <div className="mb-3 px-1 text-sm font-semibold text-brand">成员隔离</div>
      <div className="grid grid-cols-2 gap-3">
        {[{ n: "张伟", d: "12 份" }, { n: "李娜", d: "7 份" }].map((p, i) => (
          <div key={p.n} className="rounded-lg bg-black/5 p-3 text-center">
            <div className="text-sm font-semibold text-ink">{p.n}</div>
            <div className="text-xs text-ink-soft">{p.d} 份</div>
            {i === 0 && (
              <div className="mt-2 flex items-center justify-center gap-1 text-xs text-brand">
                <EyeOff className="h-3.5 w-3.5" /> 看不到李娜
              </div>
            )}
          </div>
        ))}
      </div>
      <div className="mt-3 flex items-center gap-2 rounded-lg bg-black/5 px-3 py-2 text-sm text-ink">
        <ShieldCheck className="h-4 w-4 text-accent" /> 四道防线 · 严格成员隔离
      </div>
    </div>
  );
}
