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

export interface QuoteSegment {
  text: string;
  marked: boolean;
}

export interface QuoteWindow {
  segments: QuoteSegment[];
  startEllipsis: boolean;
  endEllipsis: boolean;
}

export interface CitationWindows {
  windows: QuoteWindow[];
  /** 偏移不可用、只能退回已存 quote 的引用 */
  unlocatable: Citation[];
}

interface Range {
  start: number;
  end: number;
}

/**
 * 单条引用的偏移校验：缺失/非整数/倒置/越界一律判为不可定位（fail closed）。
 * 此外核对偏移切出的文字与落库 quote **逐字一致**：文档 reparse 后同一位置可能
 * 已是不同内容（数值更新、前插页），偏移虽合法但高亮新值等于把新数据伪装成旧
 * 回答的证据——同样退回已存 quote，绝不猜近似位置。
 * 调用方转而展示落库时已存好的 quote，绝不渲染空高亮或猜出来的范围。
 */
function validRange(content: string, citation: Citation): Range | null {
  const { char_start: start, char_end: end, quote } = citation;
  if (start === null || end === null) return null;
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end)) return null;
  if (start < 0 || end > content.length || end <= start) return null;
  if (content.slice(start, end) !== quote) return null;
  return { start, end };
}

/**
 * 一份资料内**多条**引用的有界窗口。一轮回答常在同一份资料里引用多处，抽屉要把
 * 这些位置逐段标出来，而不是只标第一处。
 *
 * - 逐条校验偏移，任何可疑的进 `unlocatable`（调用方退回已存 quote）；
 * - 有效范围按 start 排序后，**上下文会相接的相邻范围合并成一个窗口**（间隔 ≤
 *   2×contextChars），窗口内每处引用各自带 marked ⇒ 相邻两处显示为一段连续原文里
 *   的两处高亮，而不是把几乎相同的上下文重复贴两遍；
 * - 范围自身重叠时只标一次，绝不重复输出同一段文字。
 */
export function citationWindows(
  content: string | null | undefined,
  citations: Citation[],
  contextChars: number = CONTEXT_CHARS
): CitationWindows {
  if (!content) return { windows: [], unlocatable: [...citations] };

  const unlocatable: Citation[] = [];
  const ranges: Range[] = [];
  for (const citation of citations) {
    const range = validRange(content, citation);
    if (range) ranges.push(range);
    else unlocatable.push(citation);
  }
  if (ranges.length === 0) return { windows: [], unlocatable };

  ranges.sort((a, b) => a.start - b.start || a.end - b.end);

  const groups: Range[][] = [];
  let current: Range[] = [];
  let currentEnd = 0;
  for (const range of ranges) {
    if (current.length > 0 && range.start - currentEnd > contextChars * 2) {
      groups.push(current);
      current = [];
    }
    current.push(range);
    currentEnd = current.length === 1 ? range.end : Math.max(currentEnd, range.end);
  }
  if (current.length > 0) groups.push(current);

  const windows = groups.map((group) => {
    const groupStart = group.reduce((acc, range) => Math.min(acc, range.start), content.length);
    const groupEnd = group.reduce((acc, range) => Math.max(acc, range.end), 0);
    const windowStart = Math.max(0, groupStart - contextChars);
    const windowEnd = Math.min(content.length, groupEnd + contextChars);
    const segments: QuoteSegment[] = [];
    let cursor = windowStart;
    for (const range of group) {
      if (range.end <= cursor) continue;
      const start = Math.max(range.start, cursor);
      if (start > cursor) segments.push({ text: content.slice(cursor, start), marked: false });
      segments.push({ text: content.slice(start, range.end), marked: true });
      cursor = range.end;
    }
    if (cursor < windowEnd) segments.push({ text: content.slice(cursor, windowEnd), marked: false });
    return {
      segments,
      startEllipsis: windowStart > 0,
      endEllipsis: windowEnd < content.length,
    };
  });

  return { windows, unlocatable };
}

interface CitationPreviewDrawerProps {
  /** 只能来自 URL 参数（useParams），抽屉内的详情 query 与原件 URL 都以它为唯一来源 */
  memberId: string | undefined;
  /** 同一份资料在本轮回答里的全部引用；null = 抽屉关着 */
  citations: Citation[] | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

/**
 * 引用原件预览抽屉。一次打开对应**一份资料**：卡片按 doc_id 归并后点开，这里把该
 * 资料在本轮被引用的每一处都在原文里标出来。文档可能在落库后被删除（citations 是
 * 检索快照），所以 useDocument 404/出错时展示可读的「原件暂不可用」，引文仍来自
 * citation 本身。
 * 布局：面板 flex-col 不滚动，正文区（SheetContent 内 min-h-0 flex-1 overflow-y-auto）
 * 是唯一的纵向滚动容器——390px 窄屏下禁止再嵌套受限滚动子容器。
 * 详情 query 挂在 DrawerBody（Radix 只在 open 时挂载 Content）——关闭的抽屉
 * 绝不建立任何 query，也不要求宿主页面必须包着 QueryClientProvider。
 */
export function CitationPreviewDrawer({ memberId, citations, open, onOpenChange }: CitationPreviewDrawerProps) {
  const first = citations?.[0] ?? null;
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent className="p-0">
        <SheetHeader className="shrink-0 border-b border-black/10 px-5 py-4">
          <SheetTitle className="min-w-0 truncate pr-8 text-base">{first?.doc_name ?? "引用来源"}</SheetTitle>
          <SheetDescription>{first?.doc_date ?? "回答中引用的原文片段"}</SheetDescription>
        </SheetHeader>
        {open && citations && citations.length > 0 && (
          <DrawerBody memberId={memberId} citations={citations} />
        )}
      </SheetContent>
    </Sheet>
  );
}

function DrawerBody({ memberId, citations }: { memberId: string | undefined; citations: Citation[] }) {
  const docId = citations[0].doc_id;
  const { data: detail, isLoading, isError } = useDocument(memberId, docId);
  // 引文窗口依赖详情里的全文；详情不可用或偏移失效时统一走降级引文
  const { windows, unlocatable } = citationWindows(detail?.content_md, citations);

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

      {/* 引文：来自落库的 citation（检索快照），独立于原件可用性。
          被引用多处时逐段列出，每段里的高亮可能不止一处（上下文相接的会合并）。 */}
      <div className="mt-4">
        <h3 className="text-sm font-semibold text-ink">
          原文引文
          {citations.length > 1 && (
            <span className="ml-2 font-normal text-ink-soft">本轮引用 {citations.length} 处</span>
          )}
        </h3>
        {windows.map((quoteWindow, index) => (
          <p
            key={index}
            data-testid="citation-quote-window"
            className="mt-1 whitespace-pre-wrap break-words rounded-card bg-black/5 p-3 text-sm leading-relaxed text-ink-soft"
          >
            {quoteWindow.startEllipsis && <span aria-hidden>…</span>}
            {quoteWindow.segments.map((segment, segmentIndex) =>
              segment.marked ? (
                // mark：既有 token 绿底高亮引用范围，不用浏览器默认黄
                <mark
                  key={segmentIndex}
                  data-testid="citation-highlight"
                  className="rounded bg-green-light px-0.5 text-ink"
                >
                  {segment.text}
                </mark>
              ) : (
                <span key={segmentIndex}>{segment.text}</span>
              )
            )}
            {quoteWindow.endEllipsis && <span aria-hidden>…</span>}
          </p>
        ))}
        {unlocatable.length > 0 && (
          <div data-testid="citation-quote-fallback">
            {unlocatable.map((citation, index) => (
              <p
                key={index}
                className="mt-1 whitespace-pre-wrap break-words rounded-card bg-black/5 p-3 text-sm leading-relaxed text-ink-soft"
              >
                {citation.quote}
              </p>
            ))}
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
