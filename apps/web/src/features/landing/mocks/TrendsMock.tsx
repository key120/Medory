import { TrendingUp } from "lucide-react";

// 血糖（绿）与尿酸（深灰）两条示意折线；坐标仅示意，非真实数据
const GLUCOSE = "0,20 20,16 40,18 60,10 80,12 100,8";
const URIC = "0,26 20,24 40,22 60,20 80,18 100,16";

export function TrendsMock() {
  return (
    <div className="w-[380px] max-w-full rounded-card bg-card p-4 shadow-soft">
      <div className="mb-3 flex items-center justify-between px-1">
        <span className="text-sm font-semibold text-brand">指标趋势</span>
        <span className="text-xs text-ink-soft">近 6 次</span>
      </div>
      <svg viewBox="0 0 100 30" className="h-24 w-full" preserveAspectRatio="none">
        <polyline points={URIC} fill="none" stroke="rgba(0,0,0,0.28)" strokeWidth="1.5" />
        <polyline points={GLUCOSE} fill="none" stroke="#00754A" strokeWidth="1.5" />
      </svg>
      <div className="mt-1 flex gap-4 text-xs text-ink-soft">
        <span className="flex items-center gap-1"><span className="h-2 w-2 rounded-full" style={{ background: "#00754A" }} /> 血糖</span>
        <span className="flex items-center gap-1"><span className="h-2 w-2 rounded-full" style={{ background: "rgba(0,0,0,0.15)" }} /> 尿酸</span>
      </div>
      <div className="mt-3 flex items-center gap-2 rounded-lg bg-black/5 px-3 py-2 text-sm text-ink">
        <TrendingUp className="h-4 w-4 text-accent" />
        血尿酸 486 <span className="text-brand">↑ 偏高</span>
      </div>
    </div>
  );
}
