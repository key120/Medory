import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import type { Citation, Message } from "@medory/shared";
import { cn } from "@/lib/utils";
import { CitationList } from "./CitationCard";

export interface MessageBubbleProps {
  role: Message["role"];
  content: string;
  /**
   * 引用列表：只来自后端 message.citations（服务端已剥离正文里的 cite 标记并校验
   * chunk 归属），前端绝不从正文文本构造引用。react-markdown 默认不渲染原始 HTML
   * （没有 rehype-raw），天然满足「不渲染原始 HTML」的约束。
   */
  citations?: Citation[];
  /** 点击引用卡时回调（抽屉由持有 memberId 的父级渲染）；未传时卡片点击为空操作 */
  onCitationOpen?: (citation: Citation) => void;
}

export function MessageBubble({ role, content, citations = [], onCitationOpen }: MessageBubbleProps) {
  const isUser = role === "user";
  return (
    <div className={cn("flex w-full", isUser ? "justify-end" : "justify-start")}>
      <div
        className={cn(
          "max-w-[85%] rounded-card px-4 py-3 text-sm leading-relaxed shadow-card sm:max-w-[75%]",
          isUser ? "bg-accent text-white" : "bg-card text-ink"
        )}
      >
        <div className="break-words [&_a]:text-accent [&_a]:underline [&_blockquote]:border-l-2 [&_blockquote]:border-black/15 [&_blockquote]:pl-3 [&_code]:text-xs [&_li]:ml-1 [&_ol]:list-decimal [&_ol]:pl-5 [&_p]:my-2 [&_pre]:overflow-x-auto [&_strong]:font-semibold [&_table]:my-2 [&_table]:w-full [&_table]:text-xs [&_td]:border [&_td]:border-black/10 [&_td]:px-2 [&_td]:py-1 [&_th]:border [&_th]:border-black/10 [&_th]:px-2 [&_th]:py-1 [&_ul]:list-disc [&_ul]:pl-5">
          <ReactMarkdown remarkPlugins={[remarkGfm]}>{content}</ReactMarkdown>
        </div>
        {citations.length > 0 && <CitationList citations={citations} onOpen={onCitationOpen ?? (() => {})} />}
      </div>
    </div>
  );
}
