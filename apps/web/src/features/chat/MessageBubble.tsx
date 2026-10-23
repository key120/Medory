import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import type { Citation, Message } from "@medory/shared";
import { cn } from "@/lib/utils";
import { CitationList } from "./CitationCard";
import { stripCiteMarkers } from "./citeMarkers";

/**
 * Markdown 图片降级为纯文本图说。安全约束（P1 修复）：模型输出可能被资料里的
 * 恶意指令诱导，把健康信息拼进 `![…](https://…)` 的 URL；浏览器渲染 img 即自动
 * 发出请求，流式阶段就泄露、事后引用校验无法撤回。禁用 raw HTML 不覆盖 Markdown
 * 图片语法，故在组件层拦截：不产出任何 img（也杜绝 video/iframe/资源地址），
 * 只保留 alt 文本。原件查看走受控的 /file 预览，与这里无关。
 */
function SafeImage({ alt }: { alt?: string; node?: unknown }) {
  return <span data-testid="markdown-image-placeholder">{alt ?? "图片"}</span>;
}

export interface MessageBubbleProps {
  role: Message["role"];
  content: string;
  /**
   * 引用列表：只来自后端 message.citations（服务端已剥离正文里的 cite 标记并校验
   * chunk 归属），前端绝不从正文文本构造引用。react-markdown 默认不渲染原始 HTML
   * （没有 rehype-raw），天然满足「不渲染原始 HTML」的约束。
   */
  citations?: Citation[];
  /**
   * 点击引用卡时回调，参数是**该份资料在本轮的全部引用**（抽屉由持有 memberId 的
   * 父级渲染）；未传时卡片点击为空操作。
   */
  onCitationOpen?: (citations: Citation[]) => void;
  /**
   * 本条正文是否为「可能截在标记中间」的本地流式草稿。只影响 cite 标记的尾部剥离
   * （见 citeMarkers.ts），服务端定稿正文必须保持 false。
   */
  streaming?: boolean;
}

export function MessageBubble({
  role,
  content,
  citations = [],
  onCitationOpen,
  streaming = false,
}: MessageBubbleProps) {
  const isUser = role === "user";
  // cite 标记是模型与后端之间的协议，对用户没有意义：出处已经以引用卡的形式单独
  // 呈现（citations 由服务端校验后下发）。展示层统一抹掉标记，所以流式期间的回答
  // 从第一个字起就是干净的，不会先摊一屏 `<cite id="…"/>` 再几秒后变整齐。
  // 提问气泡同样过一遍：用户自己不会写这种标记，但正文一律不该出现 cite 语法。
  const text = stripCiteMarkers(content, { streaming });
  return (
    <div className={cn("flex w-full", isUser ? "justify-end" : "justify-start")}>
      <div
        className={cn(
          "px-4 py-3 text-base leading-relaxed",
          isUser
            // 提问气泡：浅绿底 + 大圆角、无阴影。green-light 直接铺满偏重，取它 50%
            // 压在近白 canvas 上（≈ #e8f2ed）——仍是同一枚绿 token，不新增颜色。
            // 底色从 accent 深绿换成浅绿后，文字必须一并从 text-white 改回 text-ink，
            // 否则浅底白字读不出来。
            ? "max-w-[85%] rounded-3xl bg-green-light/50 text-ink sm:max-w-[75%]"
            // 回答不再是一张卡：整宽 + 与页面同底（canvas）+ 无阴影 ⇒ 视觉上没有卡片边界。
            // 这是唯一一处 bg-canvas 用在非页面外壳的地方，就是为了"消掉卡片"。
            : "w-full bg-canvas text-ink"
        )}
      >
        <div className="break-words [&_a]:text-accent [&_a]:underline [&_blockquote]:border-l-2 [&_blockquote]:border-black/15 [&_blockquote]:pl-3 [&_code]:text-xs [&_li]:ml-1 [&_ol]:list-decimal [&_ol]:pl-5 [&_p]:my-2 [&_pre]:overflow-x-auto [&_strong]:font-semibold [&_table]:my-2 [&_table]:w-full [&_table]:text-xs [&_td]:border [&_td]:border-black/10 [&_td]:px-2 [&_td]:py-1 [&_th]:border [&_th]:border-black/10 [&_th]:px-2 [&_th]:py-1 [&_ul]:list-disc [&_ul]:pl-5">
          <ReactMarkdown remarkPlugins={[remarkGfm]} components={{ img: SafeImage }}>
            {text}
          </ReactMarkdown>
        </div>
        {citations.length > 0 && <CitationList citations={citations} onOpen={onCitationOpen ?? (() => {})} />}
      </div>
    </div>
  );
}
