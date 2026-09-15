import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import type { DocumentSummary } from "@medory/shared";
import { DocumentGrid } from "./DocumentGrid";

afterEach(() => cleanup());

// 批量管理要用 useReparseDocument / useDeleteDocument / useBatchDownloadDocuments
// 三个 mutation hooks，渲染必须包 QueryClientProvider（retry:false，防止挂起重试）。
// 用 wrapper 选项而非直接包 JSX：这样 rerender(ui) 也会自动套上 Provider。
function renderWithClient(ui: ReactNode) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(ui, {
    wrapper: ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    ),
  });
}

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
// 那会把排序 segmented control 的按钮也算进去，索引全偏移。
function renderedNames(): string[] {
  return [...screen.getAllByTestId("doc-grid")].flatMap((grid) =>
    [...grid.querySelectorAll("article")].map((card) => card.querySelector("h3")?.textContent ?? "")
  );
}

function groupLabels(): string[] {
  return [...screen.getAllByTestId("document-group")].map(
    (group) => group.textContent?.split("收起")[0].split("展开")[0].trim() ?? ""
  );
}

function groupByLabel(label: string): HTMLElement {
  return [...screen.getAllByTestId("document-group")].find(
    (candidate) => candidate.textContent?.split("收起")[0].split("展开")[0].trim() === label
  ) as HTMLElement;
}

describe("DocumentGrid", () => {
  it("默认按创建时间倒序展示", () => {
    renderWithClient(<DocumentGrid documents={docs} memberId="member-1" onOpen={vi.fn()} />);

    // created_at: d=5, a=3, b=2, c=1
    expect(renderedNames()).toEqual(["d.jpg", "a.jpg", "b.jpg", "c.jpg"]);
  });

  it("排序切换只有三个选项，不再提供单独的机构排序", () => {
    renderWithClient(<DocumentGrid documents={docs} memberId="member-1" onOpen={vi.fn()} />);

    expect(screen.queryByRole("button", { name: "按机构排序" })).toBeNull();
    const group = screen.getByRole("group", { name: "资料排序方式" });
    expect(group.querySelectorAll("button")).toHaveLength(3);
  });

  it("按就诊日期倒序分组，并将未知日期置底", async () => {
    const user = userEvent.setup();
    renderWithClient(<DocumentGrid documents={docs} memberId="member-1" onOpen={vi.fn()} />);

    await user.click(screen.getByRole("button", { name: "按就诊时间排序" }));

    expect(screen.getAllByTestId("document-group")[0].getAttribute("data-group-key")).toBe("2026-03");
    expect(screen.getAllByTestId("document-group")[0].textContent).toContain("2026年03月");
    expect(screen.getAllByTestId("document-group")[1].textContent).toContain("2026年02月");
    expect(screen.getAllByTestId("document-group")[2].textContent).toContain("2026年01月");
    expect(screen.getAllByTestId("document-group")[3].textContent).toContain("就诊日期未知");
    expect([...screen.getAllByTestId("document-group")].map((group) => group.getAttribute("data-group-key"))).toEqual([
      "2026-03",
      "2026-02",
      "2026-01",
      "unknown-date",
    ]);
  });

  it("同一就诊月份内按具体就诊日期倒序，再按上传时间倒序", async () => {
    const user = userEvent.setup();
    const monthDocs = [
      doc("doc-old-date", { file_name: "old-date.jpg", doc_date: "2026-03-01", created_at: 9 }),
      doc("doc-new-date", { file_name: "new-date.jpg", doc_date: "2026-03-28", created_at: 1 }),
      doc("doc-same-date-new-upload", { file_name: "same-date-new-upload.jpg", doc_date: "2026-03-28", created_at: 10 }),
    ];
    renderWithClient(<DocumentGrid documents={monthDocs} memberId="member-1" onOpen={vi.fn()} />);

    await user.click(screen.getByRole("button", { name: "按就诊时间排序" }));

    const group = screen.getByTestId("document-group");
    expect([...group.querySelectorAll("article")].map((card) => card.querySelector("h3")?.textContent)).toEqual([
      "same-date-new-upload.jpg",
      "new-date.jpg",
      "old-date.jpg",
    ]);
  });

  it("就诊日期未知组内按上传时间倒序", async () => {
    const user = userEvent.setup();
    const unknownDocs = [
      doc("old-no-date", { created_at: 1, doc_date: null, institution: "浙一医院", file_name: "old-no-date.jpg" }),
      doc("new-no-date", { created_at: 9, doc_date: null, institution: "浙一医院", file_name: "new-no-date.jpg" }),
    ];
    renderWithClient(<DocumentGrid documents={unknownDocs} memberId="member-1" onOpen={vi.fn()} />);

    await user.click(screen.getByRole("button", { name: "按就诊时间排序" }));
    const unknownDateGroup = [...screen.getAllByTestId("document-group")].find(
      (candidate) => candidate.getAttribute("data-group-key") === "unknown-date"
    ) as HTMLElement;
    expect([...unknownDateGroup.querySelectorAll("article")].map((card) => card.querySelector("h3")?.textContent)).toEqual([
      "new-no-date.jpg",
      "old-no-date.jpg",
    ]);
  });

  it("机构&就诊时间：就诊年月倒序优先，同年月内机构名升序，缺失值各自置底", async () => {
    const user = userEvent.setup();
    const mixedDocs = [
      doc("doc-1", { created_at: 3, doc_date: "2026-03-14", institution: "浙一医院", file_name: "a.jpg" }),
      doc("doc-2", { created_at: 2, doc_date: "2026-02-01", institution: "市二医院", file_name: "b.jpg" }),
      doc("doc-3", { created_at: 1, doc_date: null, institution: null, file_name: "c.jpg" }),
      doc("doc-4", { created_at: 5, doc_date: "2026-01-10", institution: "浙一医院", file_name: "d.jpg" }),
      // 同年月内机构排序：03 月有「浙一医院」与「市二医院」两机构，市二应排浙一前
      doc("doc-5", { created_at: 4, doc_date: "2026-03-20", institution: "市二医院", file_name: "e.jpg" }),
      // 03 月内机构未知组：同年月内排最后
      doc("doc-6", { created_at: 6, doc_date: "2026-03-25", institution: null, file_name: "f.jpg" }),
      // 就诊日期未知但机构已知：应与双未知组一起垫底，机构名升序
      doc("doc-7", { created_at: 7, doc_date: null, institution: "市二医院", file_name: "g.jpg" }),
    ];
    renderWithClient(<DocumentGrid documents={mixedDocs} memberId="member-1" onOpen={vi.fn()} />);

    await user.click(screen.getByRole("button", { name: "按机构&就诊时间排序" }));

    expect(groupLabels()).toEqual([
      "市二医院 2026年03月",
      "浙一医院 2026年03月",
      "机构未知 2026年03月",
      "市二医院 2026年02月",
      "浙一医院 2026年01月",
      "市二医院 就诊日期未知",
      "机构未知 就诊日期未知",
    ]);
  });

  it("机构&就诊时间：组内按就诊日期倒序，同日期按上传时间倒序", async () => {
    const user = userEvent.setup();
    const groupDocs = [
      doc("doc-old-date", { file_name: "old-date.jpg", doc_date: "2026-03-01", created_at: 9, institution: "市二医院" }),
      doc("doc-new-date", { file_name: "new-date.jpg", doc_date: "2026-03-28", created_at: 1, institution: "市二医院" }),
      doc("doc-same-date-new-upload", { file_name: "same-date-new-upload.jpg", doc_date: "2026-03-28", created_at: 10, institution: "市二医院" }),
    ];
    renderWithClient(<DocumentGrid documents={groupDocs} memberId="member-1" onOpen={vi.fn()} />);

    await user.click(screen.getByRole("button", { name: "按机构&就诊时间排序" }));

    const group = groupByLabel("市二医院 2026年03月");
    expect([...group.querySelectorAll("article")].map((card) => card.querySelector("h3")?.textContent)).toEqual([
      "same-date-new-upload.jpg",
      "new-date.jpg",
      "old-date.jpg",
    ]);
  });

  it("机构&就诊时间：机构未知组内与就诊日期未知组内均按上传时间倒序", async () => {
    const user = userEvent.setup();
    const unknownDocs = [
      doc("old-no-inst", { created_at: 1, doc_date: "2026-03-14", institution: null, file_name: "old-no-inst.jpg" }),
      doc("new-no-inst", { created_at: 9, doc_date: "2026-03-14", institution: null, file_name: "new-no-inst.jpg" }),
      doc("old-no-date", { created_at: 1, doc_date: null, institution: "浙一医院", file_name: "old-no-date.jpg" }),
      doc("new-no-date", { created_at: 9, doc_date: null, institution: "浙一医院", file_name: "new-no-date.jpg" }),
    ];
    renderWithClient(<DocumentGrid documents={unknownDocs} memberId="member-1" onOpen={vi.fn()} />);

    await user.click(screen.getByRole("button", { name: "按机构&就诊时间排序" }));
    const unknownInstitutionGroup = groupByLabel("机构未知 2026年03月");
    expect([...unknownInstitutionGroup.querySelectorAll("article")].map((card) => card.querySelector("h3")?.textContent)).toEqual([
      "new-no-inst.jpg",
      "old-no-inst.jpg",
    ]);

    const unknownDateGroup = groupByLabel("浙一医院 就诊日期未知");
    expect([...unknownDateGroup.querySelectorAll("article")].map((card) => card.querySelector("h3")?.textContent)).toEqual([
      "new-no-date.jpg",
      "old-no-date.jpg",
    ]);
  });

  it("分组默认展开并可独立收起和展开", async () => {
    const user = userEvent.setup();
    renderWithClient(<DocumentGrid documents={docs} memberId="member-1" onOpen={vi.fn()} />);

    await user.click(screen.getByRole("button", { name: "按就诊时间排序" }));
    const group = [...screen.getAllByTestId("document-group")].find(
      (candidate) => candidate.getAttribute("data-group-key") === "2026-03"
    ) as HTMLElement;
    const toggle = group.querySelector("button") as HTMLButtonElement;

    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(group.querySelector('[data-testid="doc-grid"]')).toBeTruthy();

    await user.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(group.querySelector('[data-testid="doc-grid"]')).toBeNull();

    await user.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(group.querySelector('[data-testid="doc-grid"]')).toBeTruthy();
  });

  it("没有资料时显示无边框空态，不渲染网格", () => {
    const { container } = renderWithClient(<DocumentGrid documents={[]} memberId="member-1" onOpen={vi.fn()} />);

    expect(container.querySelector('[data-testid="doc-grid"]')).toBeNull();
    expect(screen.getByText("还没有医疗资料")).toBeTruthy();
  });

  it("切换排序不影响成员隔离（URL 始终带当前成员）", async () => {
    const user = userEvent.setup();
    const { rerender } = renderWithClient(<DocumentGrid documents={docs} memberId="member-1" onOpen={vi.fn()} />);

    await user.click(screen.getByRole("button", { name: "按就诊时间排序" }));
    rerender(<DocumentGrid documents={docs} memberId="member-1" onOpen={vi.fn()} />);

    const img = screen.getAllByRole("img", { name: /缩略图/ })[0] as HTMLImageElement;
    expect(img.getAttribute("src")).toContain("/api/members/member-1/");
  });

  it("勾选批量管理后隐藏排序组，显示解析/下载/删除三个操作按钮", async () => {
    const user = userEvent.setup();
    renderWithClient(<DocumentGrid documents={docs} memberId="member-1" onOpen={vi.fn()} />);

    await user.click(screen.getByRole("checkbox", { name: "批量管理" }));

    expect(screen.queryByRole("button", { name: "按上传时间排序" })).toBeNull();
    expect(screen.getByRole("button", { name: "解析" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "下载" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "删除" })).toBeTruthy();
    // 退出开关保留，可退回
    expect(screen.getByRole("checkbox", { name: "批量管理" })).toBeTruthy();
  });

  it("空选时点操作按钮提示先勾选资料，不触发任何请求", async () => {
    const user = userEvent.setup();
    renderWithClient(<DocumentGrid documents={docs} memberId="member-1" onOpen={vi.fn()} />);

    await user.click(screen.getByRole("checkbox", { name: "批量管理" }));
    await user.click(screen.getByRole("button", { name: "下载" }));

    expect(screen.getByText("请先勾选资料文件")).toBeTruthy();
  });

  it("勾选卡片后计数更新，退出再进入批量管理时选择被清空", async () => {
    const user = userEvent.setup();
    renderWithClient(<DocumentGrid documents={docs} memberId="member-1" onOpen={vi.fn()} />);

    await user.click(screen.getByRole("checkbox", { name: "批量管理" }));
    // upload-time 平铺模式：匹配 /选择/ 的只有卡片 checkbox（批量管理/全选的 name 均不带「选择」前缀）
    const cardCheckbox = screen.getAllByRole("checkbox", { name: /选择/ })[0];
    await user.click(cardCheckbox);

    expect(screen.getByText(/已选 1 份/)).toBeTruthy();

    await user.click(screen.getByRole("checkbox", { name: "批量管理" }));

    // 退出后回到「共 N 份资料」文案，不再出现已选计数
    expect(screen.queryByText(/已选/)).toBeNull();

    // 重新进入：选择已被清空，计数归零
    await user.click(screen.getByRole("checkbox", { name: "批量管理" }));
    expect(screen.getByText(/已选 0 份/)).toBeTruthy();
  });

  it("分组模式下组标题的全选 checkbox 可勾选整组文档", async () => {
    const user = userEvent.setup();
    renderWithClient(<DocumentGrid documents={docs} memberId="member-1" onOpen={vi.fn()} />);

    await user.click(screen.getByRole("button", { name: "按就诊时间排序" }));
    await user.click(screen.getByRole("checkbox", { name: "批量管理" }));

    const group = [...screen.getAllByTestId("document-group")].find(
      (candidate) => candidate.getAttribute("data-group-key") === "2026-03"
    ) as HTMLElement;
    const groupCheckbox = group.querySelector('input[type="checkbox"]') as HTMLInputElement;
    await user.click(groupCheckbox);

    const checked = [...group.querySelectorAll('[data-testid="doc-grid"] input[type="checkbox"]')].filter(
      (input) => (input as HTMLInputElement).checked
    );
    expect(checked.length).toBeGreaterThan(0);
    expect(
      [...group.querySelectorAll('[data-testid="doc-grid"] input[type="checkbox"]')].every(
        (input) => (input as HTMLInputElement).checked
      )
    ).toBe(true);
    expect(screen.getByText(/已选 1 份/)).toBeTruthy();
  });
});
