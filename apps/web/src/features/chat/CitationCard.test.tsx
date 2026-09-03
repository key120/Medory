import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { Citation } from "@medory/shared";
import { CitationCard, CitationList, groupCitationsByDocument } from "./CitationCard";

afterEach(cleanup);

const citation: Citation = {
  doc_id: "doc-1",
  chunk_id: "doc-1:0",
  doc_name: "化验单.pdf",
  doc_date: "2026-03-14",
  quote: "空腹血糖 6.1 mmol/L",
  char_start: 0,
  char_end: 12,
};

/** 同一份资料的第二处引用（chunk 不同，doc 相同） */
const sameDoc: Citation = { ...citation, chunk_id: "doc-1:7", quote: "总胆固醇 6.18 mmol/L" };
const otherDoc: Citation = {
  ...citation,
  doc_id: "doc-2",
  chunk_id: "doc-2:0",
  doc_name: "门诊病历.png",
  doc_date: "2026-05-02",
};

describe("groupCitationsByDocument", () => {
  it("按 doc_id 归并并保持首次出现顺序", () => {
    const groups = groupCitationsByDocument([citation, otherDoc, sameDoc]);

    expect(groups.map((group) => group.docId)).toEqual(["doc-1", "doc-2"]);
    expect(groups[0].citations.map((c) => c.chunk_id)).toEqual(["doc-1:0", "doc-1:7"]);
    expect(groups[1].citations).toHaveLength(1);
  });

  it("空数组归并成空数组", () => {
    expect(groupCitationsByDocument([])).toEqual([]);
  });
});

describe("CitationCard", () => {
  it("只展示文件名与就诊日期，不展示原文摘录；点击回调携带整组引用", async () => {
    const onOpen = vi.fn();
    const user = userEvent.setup();
    render(<CitationCard citations={[citation]} onOpen={onOpen} />);

    expect(screen.getByText("化验单.pdf")).toBeTruthy();
    expect(screen.getByText("2026-03-14")).toBeTruthy();
    // 原文只在预览抽屉里给：卡片上不能出现 quote（带引号或不带都不行）
    expect(screen.queryByText(/空腹血糖/)).toBeNull();
    expect(screen.getByTestId("citation-card").textContent).not.toContain(citation.quote);

    await user.click(screen.getByTestId("citation-card"));
    expect(onOpen).toHaveBeenCalledTimes(1);
    expect(onOpen).toHaveBeenCalledWith([citation]);
  });

  it("单处引用不显示处数；多处才显示，且点击带上全部引用", async () => {
    const onOpen = vi.fn();
    const user = userEvent.setup();
    const single = render(<CitationCard citations={[citation]} onOpen={vi.fn()} />);
    expect(screen.queryByText(/处引用/)).toBeNull();
    single.unmount();

    render(<CitationCard citations={[citation, sameDoc]} onOpen={onOpen} />);
    expect(screen.getByText(/2 处引用/)).toBeTruthy();

    await user.click(screen.getByTestId("citation-card"));
    expect(onOpen).toHaveBeenCalledWith([citation, sameDoc]);
  });

  it("doc_date 为 null 时正常渲染文档名（契约容忍）", () => {
    render(<CitationCard citations={[{ ...citation, doc_date: null }]} onOpen={vi.fn()} />);

    expect(screen.getByText("化验单.pdf")).toBeTruthy();
    expect(screen.queryByText("2026-03-14")).toBeNull();
  });
});

describe("CitationList", () => {
  it("同一份资料被引用多处时只出一张卡", () => {
    render(<CitationList citations={[citation, sameDoc]} onOpen={vi.fn()} />);

    expect(screen.getAllByTestId("citation-card")).toHaveLength(1);
    expect(screen.getAllByText("化验单.pdf")).toHaveLength(1);
    expect(screen.getByText(/2 处引用/)).toBeTruthy();
  });

  it("引用了多份资料时每份各出一张卡", () => {
    render(<CitationList citations={[citation, otherDoc, sameDoc]} onOpen={vi.fn()} />);

    expect(screen.getAllByTestId("citation-card")).toHaveLength(2);
    expect(screen.getByText("化验单.pdf")).toBeTruthy();
    expect(screen.getByText("门诊病历.png")).toBeTruthy();
  });

  it("空引用数组不渲染任何卡片", () => {
    render(<CitationList citations={[]} onOpen={vi.fn()} />);

    expect(screen.queryByTestId("citation-card")).toBeNull();
  });
});
