import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { Citation } from "@medory/shared";
import { CitationCard, CitationList } from "./CitationCard";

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

describe("CitationCard", () => {
  it("展示文档名、日期与引文，点击回调携带该引用", async () => {
    const onOpen = vi.fn();
    const user = userEvent.setup();
    render(<CitationCard citation={citation} onOpen={onOpen} />);

    expect(screen.getByText("化验单.pdf")).toBeTruthy();
    expect(screen.getByText("2026-03-14")).toBeTruthy();
    expect(screen.getByText(/空腹血糖 6\.1/)).toBeTruthy();

    await user.click(screen.getByTestId("citation-card"));
    expect(onOpen).toHaveBeenCalledTimes(1);
    expect(onOpen).toHaveBeenCalledWith(citation);
  });

  it("doc_date 为 null 时正常渲染文档名（契约容忍）", () => {
    render(<CitationCard citation={{ ...citation, doc_date: null }} onOpen={vi.fn()} />);

    expect(screen.getByText("化验单.pdf")).toBeTruthy();
    expect(screen.queryByText("2026-03-14")).toBeNull();
  });
});

describe("CitationList", () => {
  it("逐条渲染引用卡", () => {
    render(
      <CitationList
        citations={[
          citation,
          { ...citation, doc_id: "doc-2", chunk_id: "doc-2:0", doc_name: "门诊病历.png" },
        ]}
        onOpen={vi.fn()}
      />
    );

    expect(screen.getAllByTestId("citation-card")).toHaveLength(2);
    expect(screen.getByText("门诊病历.png")).toBeTruthy();
  });

  it("空引用数组不渲染任何卡片", () => {
    render(<CitationList citations={[]} onOpen={vi.fn()} />);

    expect(screen.queryByTestId("citation-card")).toBeNull();
  });
});
