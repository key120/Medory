import { MessageCircle, Quote, AlertTriangle } from "lucide-react";

// 血糖（绿）与尿酸（深灰）两条示意折线；坐标仅示意，非真实数据
const GLUCOSE = "0,20 20,16 40,18 60,10 80,12 100,8";
const URIC = "0,26 20,24 40,22 60,20 80,18 100,16";

export function ChatMock() {
  return (
    <div className="w-[540px] max-w-full rounded-card bg-card p-5 shadow-soft">
      <div className="mb-4 px-1 text-base font-semibold text-brand">AI 咨询 · 带引用可溯源</div>
      <div className="space-y-3">
        <div className="ml-auto max-w-[85%] rounded-card rounded-tr-none bg-black/5 px-4 py-2.5 text-sm text-ink">
          我最近的血尿酸高吗？血糖最近有什么变化？
        </div>
        <div className="max-w-[95%] rounded-card rounded-tl-none bg-card p-4 text-sm text-ink shadow-soft">
          你 8 月复查血尿酸 <strong>486</strong>，高于参考区间（&lt;420）；血糖近半年整体平稳，
          但最近两次呈上升趋势，建议结合饮食复查。

          {/* 并入原趋势页：指标趋势 + 异常识别 */}
          <div className="mt-3 rounded-lg bg-black/5 p-3">
            <div className="mb-1.5 flex items-center justify-between text-xs text-ink-soft">
              <span>近 6 次趋势</span>
              <span className="flex items-center gap-2">
                <span className="flex items-center gap-1"><span className="h-2 w-2 rounded-full" style={{ background: "#00754A" }} /> 血糖</span>
                <span className="flex items-center gap-1"><span className="h-2 w-2 rounded-full" style={{ background: "rgba(0,0,0,0.28)" }} /> 尿酸</span>
              </span>
            </div>
            <svg viewBox="0 0 100 30" className="h-16 w-full" preserveAspectRatio="none">
              <polyline points={URIC} fill="none" stroke="rgba(0,0,0,0.28)" strokeWidth="1.5" />
              <polyline points={GLUCOSE} fill="none" stroke="#00754A" strokeWidth="1.5" />
            </svg>
            <div className="mt-2 flex items-center gap-2 rounded-lg bg-card px-3 py-2 text-sm text-ink">
              <AlertTriangle className="h-4 w-4 text-accent" />
              血尿酸 486 <span className="text-brand">↑ 偏高</span> · 自动识别
            </div>
          </div>

          {/* 两条引用卡：结论可回溯到原文 */}
          <div className="mt-3 space-y-2">
            <div className="flex items-start gap-2 rounded-lg bg-black/5 p-3 text-xs">
              <Quote className="mt-0.5 h-4 w-4 shrink-0 text-accent" />
              <div>
                <div className="font-semibold text-brand">2025体检报告.pdf</div>
                <div className="text-ink-soft">「血尿酸 486 µmol/L ↑」· 第 2 页 · 2 处引用</div>
              </div>
            </div>
            <div className="flex items-start gap-2 rounded-lg bg-black/5 p-3 text-xs">
              <Quote className="mt-0.5 h-4 w-4 shrink-0 text-accent" />
              <div>
                <div className="font-semibold text-brand">空腹血糖_07月.png</div>
                <div className="text-ink-soft">「空腹血糖 6.2 mmol/L」· 第 1 页</div>
              </div>
            </div>
          </div>
        </div>
      </div>
      <div className="mt-3 flex items-center gap-1.5 px-1 text-xs text-ink-soft">
        <MessageCircle className="h-4 w-4" /> 回答带引用、可溯源，指标趋势与异常一并给出
      </div>
    </div>
  );
}
