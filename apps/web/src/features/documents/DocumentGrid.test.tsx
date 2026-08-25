import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { DocumentSummary } from "@medory/shared";
import { DocumentGrid } from "./DocumentGrid";

afterEach(() => cleanup());

function doc(id: string, overrides: Partial<DocumentSummary> = {}): DocumentSummary {
  return {
    id,
    member_id: "member-1",
    file_name: `${id}.jpg`,
    mime_type: "image/jpeg",
    size_bytes: 10,
    doc_type: "lab_report",
    doc_date: "2026-03-14",
    institution: "浙一医院",
    department: "内分泌科",
    summary: "摘要",
    parse_status: "done",
    parse_error: null,
    created_at: 1,
    ...overrides,
  };
}

const docs = [
  doc("doc-1", { created_at: 3, doc_date: "2026-03-14", institution: "浙一医院", file_name: "a.jpg" }),
  doc("doc-2", { created_at: 2, doc_date: "2026-02-01", institution: "市二医院", file_name: "b.jpg" }),
  doc("doc-3", { created_at: 1, doc_date: null, institution: null, file_name: "c.jpg" }),
  doc("doc-4", { created_at: 5, doc_date: "2026-01-10", institution: "浙一医院", file_name: "d.jpg" }),
];

// 只取网格内卡片的文件名，按 DOM 顺序——不能用 getAllByRole("button")，
// 那会把排序 segmented control 的两个按钮也算进去，索引全偏移。
function renderedNames(): string[] {
  const grid = screen.getByTestId("doc-grid");
  return [...grid.querySelectorAll("article")].map((card) => card.querySelector("h3")?.textContent ?? "");
}

describe("DocumentGrid", () => {
  it("默认按创建时间倒序展示", () => {
    render(<DocumentGrid documents={docs} memberId="member-1" onOpen={vi.fn()} />);

    // created_at: d=5, a=3, b=2, c=1
    expect(renderedNames()).toEqual(["d.jpg", "a.jpg", "b.jpg", "c.jpg"]);
  });

  it("按医院分组排序：机构未知归最后，组内时间倒序", async () => {
    const user = userEvent.setup();
    render(<DocumentGrid documents={docs} memberId="member-1" onOpen={vi.fn()} />);

    await user.click(screen.getByRole("button", { name: "按机构排序" }));

    // 市二医院(b) < 浙一医院(d 新, a 旧) 按名称排序；机构未知(c)恒最后
    const names = renderedNames();
    expect(names.at(-1)).toBe("c.jpg");
    expect(names.indexOf("d.jpg")).toBeLessThan(names.indexOf("a.jpg"));
    expect(new Set(names)).toEqual(new Set(["a.jpg", "b.jpg", "c.jpg", "d.jpg"]));
  });

  it("机构未知按创建时间倒序", async () => {
    const user = userEvent.setup();
    render(
      <DocumentGrid
        documents={[doc("doc-3", { created_at: 1, institution: null, file_name: "old.jpg" }), doc("doc-5", { created_at: 9, institution: null, file_name: "new.jpg" })]}
        memberId="member-1"
        onOpen={vi.fn()}
      />
    );

    await user.click(screen.getByRole("button", { name: "按机构排序" }));

    expect(renderedNames()).toEqual(["new.jpg", "old.jpg"]);
  });

  it("没有资料时显示无边框空态，不渲染网格", () => {
    const { container } = render(<DocumentGrid documents={[]} memberId="member-1" onOpen={vi.fn()} />);

    expect(container.querySelector('[data-testid="doc-grid"]')).toBeNull();
    expect(screen.getByText("还没有医疗资料")).toBeTruthy();
  });

  it("切换排序不影响成员隔离（URL 始终带当前成员）", async () => {
    const user = userEvent.setup();
    const { rerender } = render(<DocumentGrid documents={docs} memberId="member-1" onOpen={vi.fn()} />);

    await user.click(screen.getByRole("button", { name: "按机构排序" }));
    rerender(<DocumentGrid documents={docs} memberId="member-1" onOpen={vi.fn()} />);

    const img = screen.getAllByRole("img", { name: /缩略图/ })[0] as HTMLImageElement;
    expect(img.getAttribute("src")).toContain("/api/members/member-1/");
  });
});
