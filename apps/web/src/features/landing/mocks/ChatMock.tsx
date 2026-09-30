import { MessageCircle, Quote } from "lucide-react";

export function ChatMock() {
  return (
    <div className="w-[380px] max-w-full rounded-card bg-card p-4 shadow-soft">
      <div className="mb-3 px-1 text-sm font-semibold text-brand">AI 咨询</div>
      <div className="space-y-3">
        <div className="ml-auto max-w-[80%] rounded-card rounded-tr-none bg-black/5 px-3 py-2 text-sm text-ink">
          我最近的血尿酸高吗？
        </div>
        <div className="max-w-[90%] rounded-card rounded-tl-none bg-card p-3 text-sm text-ink shadow-soft">
          你 8 月复查血尿酸 <strong>486</strong>，高于参考区间（&lt;420）…
          <div className="mt-2 flex items-start gap-2 rounded-lg bg-black/5 p-2 text-xs">
            <Quote className="mt-0.5 h-3.5 w-3.5 shrink-0 text-accent" />
            <div>
              <div className="font-semibold text-brand">2025体检报告.pdf</div>
              <div className="text-ink-soft">「血尿酸 486 µmol/L ↑」高亮第 2 页</div>
            </div>
          </div>
        </div>
      </div>
      <div className="mt-3 flex items-center gap-1 text-xs text-ink-soft">
        <MessageCircle className="h-3.5 w-3.5" /> 回答带引用、可溯源
      </div>
    </div>
  );
}
