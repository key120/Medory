import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import type { Citation, DocumentDetail } from "@medory/shared";
import { CitationPreviewDrawer, citationWindow } from "./CitationPreviewDrawer";
import { useDocument } from "@/features/documents/useDocuments";

vi.mock("@/features/documents/useDocuments", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/features/documents/useDocuments")>();
  return { ...actual, useDocument: vi.fn() };
});

afterEach(cleanup);

const QUOTE = "空腹血糖 6.1 mmol/L，属轻度升高";
const CONTENT_BEFORE = "这是某医院检验报告单的正文前文，包含患者基本信息与送检科室说明。";
const CONTENT_AFTER = "其余指标大致正常，建议规律复查并记录饮食情况。";
const CONTENT_MD = CONTENT_BEFORE + QUOTE + CONTENT_AFTER;

// 用 slice 反推偏移，保证 char_start/char_end 与 content_md 严格对应
const char_start = CONTENT_BEFORE.length;
const char_end = char_start + QUOTE.length;

const citation: Citation = {
  doc_id: "doc-1",
  chunk_id: "doc-1:3",
  doc_name: "化验单.jpg",
  doc_date: "2026-03-14",
  quote: QUOTE,
  char_start,
  char_end,
};

function detail(overrides: Partial<DocumentDetail> = {}): DocumentDetail {
  return {
    id: "doc-1",
    member_id: "member-1",
    file_name: "化验单.jpg",
    mime_type: "image/jpeg",
    size_bytes: 10,
    doc_type: "lab_report",
    doc_date: "2026-03-14",
    institution: "浙一医院",
    department: null,
    summary: "血常规 + 空腹血糖",
    parse_status: "done",
    parse_error: null,
    created_at: 1,
    patient_name: null,
    content_md: CONTENT_MD,
    payload: {},
    facts: [],
    ...overrides,
  };
}

function mockDocument(overrides: Record<string, unknown>) {
  vi.mocked(useDocument).mockReturnValue({
    data: undefined,
    isLoading: false,
    isError: false,
    ...overrides,
  } as never);
}

describe("citationWindow（有界偏移窗口，fail closed）", () => {
  it("有效偏移：返回前后各留上下文的窗口，marked 恰为引文范围", () => {
    const win = citationWindow(CONTENT_MD, citation, 10);

    expect(win).not.toBeNull();
    expect(win!.marked).toBe(QUOTE);
    expect(win!.before.length).toBe(10);
    expect(win!.after.length).toBe(10);
    expect(win!.startEllipsis).toBe(true);
    expect(win!.endEllipsis).toBe(true);
  });

  it("偏移为 null 时返回 null", () => {
    expect(citationWindow(CONTENT_MD, { ...citation, char_start: null, char_end: null })).toBeNull();
  });

  it("偏移倒置（char_end <= char_start）或越界时返回 null", () => {
    expect(citationWindow(CONTENT_MD, { ...citation, char_end: char_start })).toBeNull();
    expect(citationWindow(CONTENT_MD, { ...citation, char_end: CONTENT_MD.length + 5 })).toBeNull();
    expect(citationWindow(CONTENT_MD, { ...citation, char_start: -1 })).toBeNull();
  });

  it("content_md 缺失时返回 null（无文本可定位）", () => {
    expect(citationWindow(null as unknown as string, citation)).toBeNull();
  });
});

describe("CitationPreviewDrawer", () => {
  beforeEach(() => {
    mockDocument({ data: detail() });
  });

  it("抽屉标题为引用文档名，原件走成员作用域 file 路径", async () => {
    render(<CitationPreviewDrawer memberId="member-1" citation={citation} open onOpenChange={vi.fn()} />);

    expect(await screen.findByText("化验单.jpg")).toBeTruthy();
    const img = screen.getByRole("img", { name: /原件/ });
    expect(img.getAttribute("src")).toBe("/api/members/member-1/documents/doc-1/file");
    // 详情 query 也必须以 (memberId, docId) 双 id 发起
    expect(vi.mocked(useDocument)).toHaveBeenCalledWith("member-1", "doc-1");
  });

  it("有效偏移：mark 高亮引用范围并带上下文，不出空高亮", async () => {
    render(<CitationPreviewDrawer memberId="member-1" citation={citation} open onOpenChange={vi.fn()} />);

    const mark = await screen.findByTestId("citation-highlight");
    expect(mark.textContent).toBe(QUOTE);
    // 窗口包含引用前后的上下文文字
    expect(mark.parentElement?.textContent).toContain("正文前文");
    expect(mark.parentElement?.textContent).toContain("建议规律复查");
  });

  it("偏移为 null：显示已存引文与「无法定位原文片段」，不渲染空 mark", async () => {
    render(
      <CitationPreviewDrawer
        memberId="member-1"
        citation={{ ...citation, char_start: null, char_end: null }}
        open
        onOpenChange={vi.fn()}
      />
    );

    expect(await screen.findByTestId("citation-quote-fallback").then((el) => el.textContent)).toContain(QUOTE);
    expect(screen.getByText("无法定位原文片段")).toBeTruthy();
    expect(screen.queryByTestId("citation-highlight")).toBeNull();
  });

  it("偏移越界（文档已更新等）：同样降级为引文 + 提示，不出空 mark", async () => {
    mockDocument({ data: detail({ content_md: "比引文快照短得多的新正文" }) });
    render(<CitationPreviewDrawer memberId="member-1" citation={citation} open onOpenChange={vi.fn()} />);

    expect(await screen.findByText("无法定位原文片段")).toBeTruthy();
    expect(screen.getByTestId("citation-quote-fallback").textContent).toContain(QUOTE);
    expect(screen.queryByTestId("citation-highlight")).toBeNull();
  });

  it("原件不可用（404）：显示「原件暂不可用」，引文仍可读，不白屏不出错", async () => {
    mockDocument({ data: undefined, isError: true });
    render(<CitationPreviewDrawer memberId="member-1" citation={citation} open onOpenChange={vi.fn()} />);

    expect(await screen.findByText(/原件暂不可用/)).toBeTruthy();
    // 引文来自检索快照，不依赖详情行
    expect(screen.getByTestId("citation-quote-fallback").textContent).toContain(QUOTE);
    // 不渲染任何原件媒体
    expect(screen.queryByRole("img")).toBeNull();
  });

  it("原件加载中显示过渡态而不是空白抽屉", async () => {
    mockDocument({ data: undefined, isLoading: true });
    render(<CitationPreviewDrawer memberId="member-1" citation={citation} open onOpenChange={vi.fn()} />);

    expect(await screen.findByText(/加载原件/)).toBeTruthy();
    expect(screen.getByTestId("citation-quote-fallback").textContent).toContain(QUOTE);
  });
});
