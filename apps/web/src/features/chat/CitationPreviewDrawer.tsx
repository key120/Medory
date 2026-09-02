import { FileText } from "lucide-react";
import type { Citation } from "@medory/shared";
import { useDocument } from "@/features/documents/useDocuments";
import { docTypeLabel } from "@/features/documents/docLabels";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";

/** 引文窗口前后各保留的上下文字符数 */
const CONTEXT_CHARS = 80;

export interface CitationWindow {
  before: string;
  marked: string;
  after: string;
  startEllipsis: boolean;
  endEllipsis: boolean;
}

/**
 * 有界偏移窗口：在 content_md 上按 char_start/char_end 截取引用范围，前后各留
 * 少量上下文。偏移缺失/非整数/倒置/越界一律返回 null（fail closed）——调用方
 * 转而展示落库时已存好的 quote，绝不渲染空高亮或猜出来的范围。
 */
export function citationWindow(
  content: string | null | undefined,
  citation: Citation,
  contextChars: number = CONTEXT_CHARS
): CitationWindow | null {
  if (!content) return null;
  const { char_start: start, char_end: end } = citation;
  if (start === null || end === null) return null;
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end)) return null;
  if (start < 0 || end > content.length || end <= start) return null;
  const windowStart = Math.max(0, start - contextChars);
  const windowEnd = Math.min(content.length, end + contextChars);
  return {
    before: content.slice(windowStart, start),
    marked: content.slice(start, end),
    after: content.slice(end, windowEnd),
    startEllipsis: windowStart > 0,
    endEllipsis: windowEnd < content.length,
  };
}

interface CitationPreviewDrawerProps {
  /** 只能来自 URL 参数（useParams），抽屉内的详情 query 与原件 URL 都以它为唯一来源 */
  memberId: string | undefined;
  citation: Citation | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

/**
 * 引用原件预览抽屉。文档可能在落库后被删除（citations 是检索快照），所以
 * useDocument 404/出错时展示可读的「原件暂不可用」，引文仍来自 citation 本身。
 * 布局：面板 flex-col 不滚动，正文区（SheetContent 内 min-h-0 flex-1 overflow-y-auto）
 * 是唯一的纵向滚动容器——390px 窄屏下禁止再嵌套受限滚动子容器。
 * 详情 query 挂在 DrawerBody（Radix 只在 open 时挂载 Content）——关闭的抽屉
 * 绝不建立任何 query，也不要求宿主页面必须包着 QueryClientProvider。
 */
export function CitationPreviewDrawer({ memberId, citation, open, onOpenChange }: CitationPreviewDrawerProps) {
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent className="p-0">
        <SheetHeader className="shrink-0 border-b border-black/10 px-5 py-4">
          <SheetTitle className="min-w-0 truncate pr-8 text-base">
            {citation?.doc_name ?? "引用来源"}
          </SheetTitle>
          <SheetDescription>{citation?.doc_date ?? "回答中引用的原文片段"}</SheetDescription>
        </SheetHeader>
        {open && citation && <DrawerBody memberId={memberId} citation={citation} />}
      </SheetContent>
    </Sheet>
  );
}

function DrawerBody({ memberId, citation }: { memberId: string | undefined; citation: Citation }) {
  const { data: detail, isLoading, isError } = useDocument(memberId, citation.doc_id);
  // 引文窗口依赖详情里的全文；详情不可用或偏移失效时统一走降级引文
  const contentWindow = detail?.content_md ? citationWindow(detail.content_md, citation) : null;

  return (
    <div data-testid="citation-drawer-body" className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
      {isError ? (
        <p
          role="note"
          data-testid="citation-unavailable"
          className="rounded-card bg-red-50 p-3 text-sm leading-relaxed text-danger"
        >
          原件暂不可用：这份资料可能已被删除或正在处理，下方引文来自回答生成时的检索快照。
        </p>
      ) : isLoading || !detail ? (
        <p className="flex items-center gap-2 text-sm text-ink-soft">
          <FileText className="h-4 w-4" aria-hidden />
          加载原件…
        </p>
      ) : (
        <>
          {/* 原件。图片 contain 完整可见；PDF 交给浏览器内置查看器（iframe 非滚动容器） */}
          <OriginalPreview
            fileUrl={`/api/members/${memberId}/documents/${detail.id}/file`}
            fileName={detail.file_name}
            mimeType={detail.mime_type}
          />
          <dl className="mt-4 grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-2 text-sm">
            <Meta label="类型" value={docTypeLabel(detail.doc_type)} />
            <Meta label="就诊日期" value={detail.doc_date ?? "—"} />
            <Meta label="机构" value={detail.institution ?? "—"} />
            <Meta label="科室" value={detail.department ?? "—"} />
          </dl>
        </>
      )}

      {/* 引文：来自落库的 citation（检索快照），独立于原件可用性 */}
      <div className="mt-4">
        <h3 className="text-sm font-semibold text-ink">原文引文</h3>
        {contentWindow ? (
          <p
            data-testid="citation-quote-window"
            className="mt-1 whitespace-pre-wrap break-words rounded-card bg-black/5 p-3 text-sm leading-relaxed text-ink-soft"
          >
            {contentWindow.startEllipsis && <span aria-hidden>…</span>}
            {contentWindow.before}
            {/* mark：既有 token 绿底高亮引用范围，不用浏览器默认黄 */}
            <mark data-testid="citation-highlight" className="rounded bg-green-light px-0.5 text-ink">
              {contentWindow.marked}
            </mark>
            {contentWindow.after}
            {contentWindow.endEllipsis && <span aria-hidden>…</span>}
          </p>
        ) : (
          <div data-testid="citation-quote-fallback">
            <p className="mt-1 whitespace-pre-wrap break-words rounded-card bg-black/5 p-3 text-sm leading-relaxed text-ink-soft">
              {citation.quote}
            </p>
            <p className="mt-1 text-xs text-ink-soft">无法定位原文片段</p>
          </div>
        )}
      </div>
    </div>
  );
}

function OriginalPreview({
  fileUrl,
  fileName,
  mimeType,
}: {
  fileUrl: string;
  fileName: string;
  mimeType: string;
}) {
  // 同源成员嵌套路由，浏览器自动跟随 302 到短时签名 URL；绝不接受外部 URL
  if (mimeType.startsWith("image/")) {
    return <img src={fileUrl} alt={`${fileName} 原件`} className="max-h-80 w-full rounded-card bg-black/5 object-contain" />;
  }
  return (
    <iframe
      src={fileUrl}
      title={`${fileName} 原件`}
      className="h-80 w-full rounded-card border border-black/10"
    />
  );
}

function Meta({ label, value }: { label: string; value: string }) {
  return (
    <>
      <dt className="text-ink-soft">{label}</dt>
      <dd className="min-w-0 truncate text-ink">{value}</dd>
    </>
  );
}
