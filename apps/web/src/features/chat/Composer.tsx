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
  // 的高度，否则删行时高度只会涨不会降。清空（发送后）也走这条路径回到默认高度。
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
    // relative：发送按钮绝对定位进输入框**内部**右下角，于是输入框独占整行——
    // 它现在的宽度正好等于过去「输入框 + 间距 + 按钮」三者相加的宽度。
    // 此处不加 border-t——顶部分割线由身份条的底边承担，输入框上方不再重复一条。
    <div className="relative pt-3">
      <textarea
        ref={textareaRef}
        aria-label="输入健康问题"
        value={value}
        disabled={disabled}
        placeholder={placeholder}
        rows={1}
        onChange={(event) => setValue(event.target.value)}
        onKeyDown={handleKeyDown}
        // 默认高度 56px = leading-6(24) + py-[15px]×2(30) + border(2)。这三者是一套，
        // 改任一个都要重算：高度由自动增高的 scrollHeight 决定，min-h-14 只是量不到时的
        // 兜底，若内边距与它对不上，首帧就会先按兜底高度画一遍再跳到实测高度。
        // 圆角 28px = 56 / 2 ⇒ 单行时左右两端正好是完整半圆（视觉等同全圆角 pill）。
        // 不用 rounded-full / rounded-pill(50px)：那两个的半径随高度一起长，加高到两三行
        // 后两端会鼓成夸张的大半圆；28px 是定值，多行时仍是克制的大圆角。
        // 28px 还让发送按钮与右端半圆**同心**（按钮四周均留 6px，圆心都在 x=宽-28、
        // y=高-28），所以按钮嵌在圆角里四周间距一致——改圆角或按钮间距会破坏这个巧合。
        // pr-14（56px）给按钮让位：按钮 44 + 右侧 6，再留 6 的字距，文字绝不钻到按钮下面。
        // `block` 不是可省的样式：textarea 默认 inline-block，会在容器里带出一个行盒，
        // 容器因此比输入框高出约 6px 的基线下沉空间——绝对定位的按钮以容器底边为基准，
        // 于是恰好被这段空隙推到贴着输入框下边缘（实测按钮底与框底间隙从 6px 变 0）。
        style={{ maxHeight: MAX_HEIGHT }}
        className="block min-h-14 w-full resize-none overflow-y-auto rounded-[28px] border border-black/15 bg-card py-[15px] pl-4 pr-14 text-base leading-6 text-ink placeholder:text-ink-soft focus:border-accent focus:outline-none disabled:opacity-50"
      />
      <button
        type="button"
        aria-label="发送"
        onClick={submit}
        disabled={disabled || !value.trim()}
        // 钉在底部而不是垂直居中：输入框增高时按钮必须**原地不动**，居中会让它随高度
        // 往上飘、鼠标得追着它跑。6px =（56 - 44）/ 2，所以单行时它看着仍是居中的。
        className="absolute bottom-1.5 right-1.5 flex h-11 w-11 items-center justify-center rounded-full bg-accent text-white transition-all duration-200 hover:bg-accent/90 active:scale-95 disabled:pointer-events-none disabled:opacity-50"
      >
        <Send className="h-4 w-4" aria-hidden />
      </button>
    </div>
  );
}
