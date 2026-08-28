import { useState } from "react";
import type { KeyboardEvent } from "react";
import { Send } from "lucide-react";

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
    // min-w-0 + flex-1：窄屏下 textarea 收缩不出横向滚动条
    <div className="flex items-end gap-2 border-t border-black/10 pt-3">
      <textarea
        aria-label="输入健康问题"
        value={value}
        disabled={disabled}
        placeholder={placeholder}
        rows={2}
        onChange={(event) => setValue(event.target.value)}
        onKeyDown={handleKeyDown}
        className="min-h-11 w-full min-w-0 flex-1 resize-none rounded-card border border-black/15 bg-card px-4 py-3 text-sm text-ink placeholder:text-ink-soft focus:border-accent focus:outline-none disabled:opacity-50"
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
