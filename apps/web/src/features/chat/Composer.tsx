import { useEffect, useRef, useState } from "react";
import type { KeyboardEvent } from "react";
import { Send } from "lucide-react";

/** 自动增高的上限（px）。超过它才交给内部滚动——不设上限时粘贴长文会把消息区整个挤出视口。 */
const MAX_HEIGHT = 160;

export function Composer({
  onSend,
  disabled = false,
  placeholder = "输入健康问题，Enter 发送",
}: {
  onSend: (content: string) => void | Promise<void>;
  disabled?: boolean;
  placeholder?: string;
}) {
  const [value, setValue] = useState("");
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  // 自动增高：内容每变一次就按 scrollHeight 重量一遍。必须先置 auto 才量得到"缩回去"
  // 的高度，否则删行时高度只会涨不会降。清空（发送后）也走这条路径回到一行高。
  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = "auto";
    // border-box 下 height 含 border，而 scrollHeight 不含 ⇒ 得把 border 补回去，
    // 少了这 2px 内容区就装不下，又会冒出一条内部滚动条。
    const borderY = el.offsetHeight - el.clientHeight;
    el.style.height = `${el.scrollHeight + borderY}px`;
  }, [value]);

  function submit() {
    const trimmed = value.trim();
    if (!trimmed || disabled) return;
    void onSend(trimmed);
    setValue("");
  }

  function handleKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key !== "Enter") return;
    // Shift+Enter 换行；输入法组词中的 Enter 是确认候选词，绝不能当成发送
    if (event.shiftKey || event.nativeEvent.isComposing) return;
    event.preventDefault();
    submit();
  }

  return (
    // min-w-0 + flex-1：窄屏下 textarea 收缩不出横向滚动条。
    // items-center 而非 items-end：发送按钮与输入框垂直居中对齐（增高后也保持居中）。
    // 此处不加 border-t——顶部分割线由身份条的底边承担，输入框上方不再重复一条。
    <div className="flex items-center gap-2 pt-3">
      <textarea
        ref={textareaRef}
        aria-label="输入健康问题"
        value={value}
        disabled={disabled}
        placeholder={placeholder}
        rows={1}
        onChange={(event) => setValue(event.target.value)}
        onKeyDown={handleKeyDown}
        // min-h-11 与右侧按钮的 h-11 同高：空输入时两者严格等高（rows=1 的固有高度
        // 比 44px 矮，靠 min-height 补齐，也兜住 scrollHeight 量不到时不塌陷）。
        // 换行时由上面的 effect 直接改 height 顶开，只有超过 maxHeight 才出内部滚动条。
        // 圆角取 rounded-3xl（24px）与提问气泡同档：比 rounded-pill 稳——增高到两三行后
        // 整圆的两端会鼓成半圆，24px 在任何高度下都成立。
        style={{ maxHeight: MAX_HEIGHT }}
        className="min-h-11 w-full min-w-0 flex-1 resize-none overflow-y-auto rounded-3xl border border-black/15 bg-card px-4 py-2 text-base text-ink placeholder:text-ink-soft focus:border-accent focus:outline-none disabled:opacity-50"
      />
      <button
        type="button"
        aria-label="发送"
        onClick={submit}
        disabled={disabled || !value.trim()}
        className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-accent text-white transition-all duration-200 hover:bg-accent/90 active:scale-95 disabled:pointer-events-none disabled:opacity-50"
      >
        <Send className="h-4 w-4" aria-hidden />
      </button>
    </div>
  );
}
