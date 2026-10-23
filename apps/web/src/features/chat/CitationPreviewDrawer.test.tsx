import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import type { Citation, DocumentDetail } from "@medory/shared";
import { CitationPreviewDrawer, citationWindows } from "./CitationPreviewDrawer";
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

describe("citationWindows（多引用有界窗口，fail closed）", () => {
  it("单条有效偏移：marked 段恰为引文，前后各留上下文", () => {
    const { windows, unlocatable } = citationWindows(CONTENT_MD, [citation], 10);

    expect(unlocatable).toEqual([]);
    expect(windows).toHaveLength(1);
    const { segments, startEllipsis, endEllipsis } = windows[0];
    expect(segments.filter((s) => s.marked).map((s) => s.text)).toEqual([QUOTE]);
    expect(segments[0].text.length).toBe(10);
    expect(segments[segments.length - 1].text.length).toBe(10);
    expect(startEllipsis).toBe(true);
    expect(endEllipsis).toBe(true);
  });

  it("偏移缺失/倒置/越界、以及无正文：一律进 unlocatable 且不产出窗口", () => {
    const cases: Citation[] = [
      { ...citation, char_start: null, char_end: null },
      { ...citation, char_end: char_start },
      { ...citation, char_end: CONTENT_MD.length + 5 },
      { ...citation, char_start: -1 },
    ];
    for (const bad of cases) {
      const result = citationWindows(CONTENT_MD, [bad]);
      expect(result.windows).toEqual([]);
      expect(result.unlocatable).toEqual([bad]);
    }

    const noContent = citationWindows(null, [citation]);
    expect(noContent.windows).toEqual([]);
    expect(noContent.unlocatable).toEqual([citation]);
  });

  it("有效与无效混在一起：有效的出窗口，无效的单独退回", () => {
    const bad = { ...citation, chunk_id: "doc-1:9", char_start: null, char_end: null };
    const { windows, unlocatable } = citationWindows(CONTENT_MD, [citation, bad], 10);

    expect(windows).toHaveLength(1);
    expect(unlocatable).toEqual([bad]);
  });

  it("上下文相接的两处引用合并成一个窗口里的两处高亮，不重复贴上下文", () => {
    const secondText = "建议规律复查";
    const secondStart = CONTENT_MD.indexOf(secondText);
    const second: Citation = {
      ...citation,
      chunk_id: "doc-1:9",
      char_start: secondStart,
      char_end: secondStart + secondText.length,
      quote: secondText,
    };

    const { windows } = citationWindows(CONTENT_MD, [citation, second], 10);

    expect(windows).toHaveLength(1);
    expect(windows[0].segments.filter((s) => s.marked).map((s) => s.text)).toEqual([QUOTE, secondText]);
    // 窗口文字是原文的一段连续切片：合并后没有把同一段上下文贴两遍
    const joined = windows[0].segments.map((s) => s.text).join("");
    expect(CONTENT_MD).toContain(joined);
    expect(joined.split(QUOTE)).toHaveLength(2);
  });

  it("相距很远的两处各自成窗，且与传入顺序无关", () => {
    const content = `${"A".repeat(3)}${"-".repeat(300)}${"B".repeat(3)}`;
    const first: Citation = { ...citation, chunk_id: "c1", char_start: 0, char_end: 3, quote: "AAA" };
    const far: Citation = { ...citation, chunk_id: "c2", char_start: 303, char_end: 306, quote: "BBB" };

    const { windows } = citationWindows(content, [far, first], 10);

    expect(windows).toHaveLength(2);
    expect(windows[0].segments.filter((s) => s.marked).map((s) => s.text)).toEqual(["AAA"]);
    expect(windows[1].segments.filter((s) => s.marked).map((s) => s.text)).toEqual(["BBB"]);
    expect(windows[0].startEllipsis).toBe(false);
    expect(windows[1].endEllipsis).toBe(false);
  });

  it("范围自身重叠时只标一次，绝不重复输出同一段文字", () => {
    const content = "0123456789";
    const a: Citation = { ...citation, chunk_id: "c1", char_start: 0, char_end: 5, quote: "01234" };
    const b: Citation = { ...citation, chunk_id: "c2", char_start: 3, char_end: 8, quote: "34567" };

    const { windows } = citationWindows(content, [a, b], 2);

    expect(windows).toHaveLength(1);
    const segments = windows[0].segments;
    expect(segments.map((s) => s.text).join("")).toBe(content);
    expect(
      segments
        .filter((s) => s.marked)
        .map((s) => s.text)
        .join("")
    ).toBe("01234567");
  });
});

describe("CitationPreviewDrawer", () => {
  beforeEach(() => {
    mockDocument({ data: detail() });
  });

  it("抽屉标题为引用文档名，原件走成员作用域 file 路径", async () => {
    render(<CitationPreviewDrawer memberId="member-1" citations={[citation]} open onOpenChange={vi.fn()} />);

    expect(await screen.findByText("化验单.jpg")).toBeTruthy();
    const img = screen.getByRole("img", { name: /原件/ });
    expect(img.getAttribute("src")).toBe("/api/members/member-1/documents/doc-1/file");
    // 详情 query 也必须以 (memberId, docId) 双 id 发起
    expect(vi.mocked(useDocument)).toHaveBeenCalledWith("member-1", "doc-1");
  });

  it("有效偏移：mark 高亮引用范围并带上下文，不出空高亮", async () => {
    render(<CitationPreviewDrawer memberId="member-1" citations={[citation]} open onOpenChange={vi.fn()} />);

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
        citations={[{ ...citation, char_start: null, char_end: null }]}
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
    render(<CitationPreviewDrawer memberId="member-1" citations={[citation]} open onOpenChange={vi.fn()} />);

    expect(await screen.findByText("无法定位原文片段")).toBeTruthy();
    expect(screen.getByTestId("citation-quote-fallback").textContent).toContain(QUOTE);
    expect(screen.queryByTestId("citation-highlight")).toBeNull();
  });

  it("重解析后正文变化（偏移仍合法但文字不同）：降级为引文快照，不把新数据当旧证据", async () => {
    // 场景：旧回答引用「血糖 6.1」，文档重解析后同一位置变成「血糖 9.9」——
    // 偏移不越界，但高亮新值等于伪造旧回答的证据。必须退回落库 quote。
    const changed = CONTENT_MD.replace(QUOTE, "空腹血糖 9.9 mmol/L，属明显升高");
    mockDocument({ data: detail({ content_md: changed }) });
    render(<CitationPreviewDrawer memberId="member-1" citations={[citation]} open onOpenChange={vi.fn()} />);

    expect(await screen.findByText("无法定位原文片段")).toBeTruthy();
    expect(screen.getByTestId("citation-quote-fallback").textContent).toContain(QUOTE);
    // 旧 quote 完整展示，而 9.9 只出现在正文预览里、绝不进高亮
    expect(screen.queryByTestId("citation-highlight")).toBeNull();
    expect(screen.getByTestId("citation-quote-fallback").textContent).not.toContain("9.9");
  });

  it("正文前插内容导致范围平移（文字恰好仍对不上）：同样降级，不猜近似位置", async () => {
    // 前插 40 字 ⇒ 旧偏移切到的是别的内容，一律退回引文，不做「搜索附近」的猜测
    const shifted = "（2026 年复查新增页）检验报告续页说明与备注栏。" + CONTENT_MD;
    mockDocument({ data: detail({ content_md: shifted }) });
    render(<CitationPreviewDrawer memberId="member-1" citations={[citation]} open onOpenChange={vi.fn()} />);

    expect(await screen.findByText("无法定位原文片段")).toBeTruthy();
    expect(screen.queryByTestId("citation-highlight")).toBeNull();
  });

  it("同组一条失配一条一致：失配的单独退回，有效的照常高亮（不连累）", async () => {
    const secondText = "建议规律复查";
    const secondStart = CONTENT_MD.indexOf(secondText);
    const second: Citation = {
      ...citation,
      chunk_id: "doc-1:9",
      char_start: secondStart,
      char_end: secondStart + secondText.length,
      quote: secondText,
    };
    // 第一条引用的 quote 与正文不一致（模拟部分内容被改写），第二条仍一致
    const tampered: Citation = { ...citation, quote: "已被改写的旧文字" };

    render(
      <CitationPreviewDrawer
        memberId="member-1"
        citations={[tampered, second]}
        open
        onOpenChange={vi.fn()}
      />
    );

    const marks = await screen.findAllByTestId("citation-highlight");
    expect(marks.map((m) => m.textContent)).toEqual([secondText]);
    expect(screen.getByTestId("citation-quote-fallback").textContent).toContain("已被改写的旧文字");
    expect(screen.getByText("无法定位原文片段")).toBeTruthy();
  });

  it("原件不可用（404）：显示「原件暂不可用」，引文仍可读，不白屏不出错", async () => {
    mockDocument({ data: undefined, isError: true });
    render(<CitationPreviewDrawer memberId="member-1" citations={[citation]} open onOpenChange={vi.fn()} />);

    expect(await screen.findByText(/原件暂不可用/)).toBeTruthy();
    // 引文来自检索快照，不依赖详情行
    expect(screen.getByTestId("citation-quote-fallback").textContent).toContain(QUOTE);
    // 不渲染任何原件媒体
    expect(screen.queryByRole("img")).toBeNull();
  });

  it("原件加载中显示过渡态而不是空白抽屉", async () => {
    mockDocument({ data: undefined, isLoading: true });
    render(<CitationPreviewDrawer memberId="member-1" citations={[citation]} open onOpenChange={vi.fn()} />);

    expect(await screen.findByText(/加载原件/)).toBeTruthy();
    expect(screen.getByTestId("citation-quote-fallback").textContent).toContain(QUOTE);
  });

  it("同一份资料被引用多处：一次打开、逐处标注，原件只加载一次", async () => {
    const secondText = "建议规律复查";
    const secondStart = CONTENT_MD.indexOf(secondText);
    const second: Citation = {
      ...citation,
      chunk_id: "doc-1:9",
      char_start: secondStart,
      char_end: secondStart + secondText.length,
      quote: secondText,
    };

    render(
      <CitationPreviewDrawer
        memberId="member-1"
        citations={[citation, second]}
        open
        onOpenChange={vi.fn()}
      />
    );

    const marks = await screen.findAllByTestId("citation-highlight");
    expect(marks.map((mark) => mark.textContent)).toEqual([QUOTE, secondText]);
    expect(screen.getByText(/本轮引用 2 处/)).toBeTruthy();
    // 两处引用属于同一份资料 ⇒ 只有一份原件、一次详情查询
    expect(screen.getAllByRole("img", { name: /原件/ })).toHaveLength(1);
    expect(vi.mocked(useDocument)).toHaveBeenCalledWith("member-1", "doc-1");
  });

  it("多处引用里只有一处偏移失效：有效的照常高亮，失效的单独退回引文", async () => {
    render(
      <CitationPreviewDrawer
        memberId="member-1"
        citations={[citation, { ...citation, chunk_id: "doc-1:9", char_start: null, char_end: null }]}
        open
        onOpenChange={vi.fn()}
      />
    );

    expect((await screen.findAllByTestId("citation-highlight")).map((m) => m.textContent)).toEqual([QUOTE]);
    expect(screen.getByTestId("citation-quote-fallback").textContent).toContain(QUOTE);
    expect(screen.getByText("无法定位原文片段")).toBeTruthy();
  });
});
