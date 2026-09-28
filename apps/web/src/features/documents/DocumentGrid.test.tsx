import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import type { DocumentSummary } from "@medory/shared";
import { api } from "@/lib/api";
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

  it("批量删除弹二次确认，确认后逐个调 DELETE", async () => {
    const user = userEvent.setup();
    renderWithClient(<DocumentGrid documents={docs} memberId="member-1" onOpen={vi.fn()} />);

    const delSpy = vi.spyOn(api, "del").mockResolvedValue({} as unknown as never);

    await user.click(screen.getByRole("checkbox", { name: "批量管理" }));
    // 默认按创建时间倒序：d.jpg(5) 在前，a.jpg(3) 次之
    await user.click(screen.getAllByRole("checkbox", { name: /选择/ })[0]);
    await user.click(screen.getAllByRole("checkbox", { name: /选择/ })[1]);
    expect(screen.getByText(/已选 2 份/)).toBeTruthy();

    // 点删除先出确认框，此时仍未发请求
    await user.click(screen.getByRole("button", { name: "删除" }));
    expect(screen.getByText(/确认删除/)).toBeTruthy();
    expect(screen.getByText(/原件与解析结果将一并移除/)).toBeTruthy();
    expect(delSpy).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "确认删除" }));
    expect(delSpy).toHaveBeenCalledTimes(2);

    // 成功：勾选被清空、无汇总提示、确认框关闭
    expect(screen.queryByText(/已删除/)).toBeNull();
    expect(screen.queryByText(/原件与解析结果将一并移除/)).toBeNull();
  });

  it("批量删除部分失败：失败项保留勾选并汇总提示", async () => {
    const user = userEvent.setup();
    renderWithClient(<DocumentGrid documents={docs} memberId="member-1" onOpen={vi.fn()} />);

    const delSpy = vi.spyOn(api, "del").mockImplementation(async (path: string) => {
      // doc-1 成功，其余失败；逐个调用不整批 abort
      if (path.includes("doc-1")) return {} as never;
      throw new Error("HTTP 500");
    });

    await user.click(screen.getByRole("checkbox", { name: "批量管理" }));
    const checkboxes = screen.getAllByRole("checkbox", { name: /选择/ });
    await user.click(checkboxes[0]);
    await user.click(checkboxes[1]);
    await user.click(checkboxes[2]);

    await user.click(screen.getByRole("button", { name: "删除" }));
    await user.click(screen.getByRole("button", { name: "确认删除" }));

    // 3 次调用、恰好 1 次成功 → 汇总 1 份成功 2 份失败，失败项保留勾选
    await waitFor(() =>
      expect(screen.getByText(/已删除 1 份，2 份删除失败/)).toBeTruthy()
    );
    expect(delSpy).toHaveBeenCalledTimes(3);
    expect(screen.getByText(/已选 2 份/)).toBeTruthy();
  });

  it("批量删除可取消：不请求、保留勾选", async () => {
    const user = userEvent.setup();
    renderWithClient(<DocumentGrid documents={docs} memberId="member-1" onOpen={vi.fn()} />);

    const delSpy = vi.spyOn(api, "del").mockResolvedValue({} as unknown as never);

    await user.click(screen.getByRole("checkbox", { name: "批量管理" }));
    await user.click(screen.getAllByRole("checkbox", { name: /选择/ })[0]);
    await user.click(screen.getByRole("button", { name: "删除" }));
    await user.click(screen.getByRole("button", { name: "取消" }));

    expect(delSpy).not.toHaveBeenCalled();
    // 取消后勾选保留，批量管理态不退出
    expect(screen.getByText(/已选 1 份/)).toBeTruthy();
    expect(screen.getByRole("checkbox", { name: "批量管理" })).toBeTruthy();
  });

  it("批量解析逐个调用 reparse 且 409 视为跳过（有界失败不计入汇总）", async () => {
    const user = userEvent.setup();
    renderWithClient(<DocumentGrid documents={docs} memberId="member-1" onOpen={vi.fn()} />);

    const reparseSpy = vi.spyOn(api, "post").mockImplementation(async (path: string) => {
      if (path.includes("doc-4")) throw new Error("HTTP 409");
      return {} as never;
    });

    await user.click(screen.getByRole("checkbox", { name: "批量管理" }));
    const checkboxes = screen.getAllByRole("checkbox", { name: /选择/ });
    await user.click(checkboxes[0]);
    await user.click(checkboxes[1]);

    await user.click(screen.getByRole("button", { name: "解析" }));

    await waitFor(() => expect(reparseSpy).toHaveBeenCalledTimes(2));
    // 1 成功 + 1 个有界失败（409 跳过）→ 汇总按「已重新解析」计数，不提示失败
    expect(screen.queryByText(/已重新解析/)).toBeTruthy();
    expect(screen.queryByText(/份失败/)).toBeNull();
  });

  it("批量下载失败汇总提示", async () => {
    const user = userEvent.setup();
    renderWithClient(<DocumentGrid documents={docs} memberId="member-1" onOpen={vi.fn()} />);

    const postForBlobSpy = vi
      .spyOn(api, "postForBlob")
      .mockRejectedValue(new Error("HTTP 500"));

    await user.click(screen.getByRole("checkbox", { name: "批量管理" }));
    await user.click(screen.getAllByRole("checkbox", { name: /选择/ })[0]);
    await user.click(screen.getByRole("button", { name: "下载" }));

    await waitFor(() => expect(screen.getByText(/下载失败，请重试/)).toBeTruthy());
    expect(postForBlobSpy).toHaveBeenCalledTimes(1);
  });

  it("在途操作时按钮禁用，防止双击并发", async () => {
    const user = userEvent.setup();
    renderWithClient(<DocumentGrid documents={docs} memberId="member-1" onOpen={vi.fn()} />);

    let releaseReparse: () => void = () => {};
    vi.spyOn(api, "post").mockImplementation(
      () =>
        new Promise<never>((resolve, reject) => {
          releaseReparse = () => {
            resolve({} as never);
          };
          void reject;
        })
    );

    await user.click(screen.getByRole("checkbox", { name: "批量管理" }));
    await user.click(screen.getAllByRole("checkbox", { name: /选择/ })[0]);

    await user.click(screen.getByRole("button", { name: "解析" }));

    // 解析在途：三个按钮全禁用
    const reparseBtn = screen.getByRole("button", { name: "解析" }) as HTMLButtonElement;
    const downloadBtn = screen.getByRole("button", { name: "下载" }) as HTMLButtonElement;
    const deleteBtn = screen.getByRole("button", { name: "删除" }) as HTMLButtonElement;
    expect(reparseBtn.disabled).toBe(true);
    expect(downloadBtn.disabled).toBe(true);
    expect(deleteBtn.disabled).toBe(true);

    // 放一个成功的 reparse 落地（doc-1 会成功）
    releaseReparse();
    await waitFor(() => expect(reparseBtn.disabled).toBe(false));
  });

  it("下载在途时按钮内显示 loading 旋转图标，落地后图标消失、按钮恢复", async () => {
    const user = userEvent.setup();
    renderWithClient(<DocumentGrid documents={docs} memberId="member-1" onOpen={vi.fn()} />);

    let releaseDownload: () => void = () => {};
    vi.spyOn(api, "postForBlob").mockImplementation(
      () =>
        new Promise<Blob>((resolve) => {
          releaseDownload = () => resolve(new Blob(["zip"], { type: "application/zip" }));
        })
    );
    // jsdom 不实现 URL.createObjectURL（无从 spyOn），直接赋 mock；只在本文件用、无副作用泄漏
    URL.createObjectURL = vi.fn(() => "blob:mock") as unknown as typeof URL.createObjectURL;
    URL.revokeObjectURL = vi.fn() as unknown as typeof URL.revokeObjectURL;

    await user.click(screen.getByRole("checkbox", { name: "批量管理" }));
    await user.click(screen.getAllByRole("checkbox", { name: /选择/ })[0]);
    await user.click(screen.getByRole("button", { name: "下载" }));

    // 图标是 aria-hidden ⇒ 可访问名仍为「下载」，查询在在途态也成立
    const downloadBtn = screen.getByRole("button", { name: "下载" }) as HTMLButtonElement;
    // 在途：按钮禁用且内含旋转图标
    expect(downloadBtn.disabled).toBe(true);
    expect(downloadBtn.querySelector(".animate-spin")).not.toBeNull();

    // 落地：图标消失、按钮恢复可用（其它两个按钮不受影响不在此断言）
    releaseDownload();
    await waitFor(() => expect(downloadBtn.querySelector(".animate-spin")).toBeNull());
    expect(downloadBtn.disabled).toBe(false);
  });
});

describe("DocumentGrid 批量管理工具栏（2026-09-21 细化）", () => {
  /** 取批量管理态工具栏容器，避免顺着 parentElement 爬 DOM。 */
  function batchActions(): HTMLElement {
    return screen.getByTestId("batch-actions");
  }

  function actionButton(name: string): HTMLButtonElement {
    return screen.getByRole("button", { name }) as HTMLButtonElement;
  }

  it("三个操作按钮高 32px（h-8），与排序切换组件对齐", async () => {
    const user = userEvent.setup();
    renderWithClient(<DocumentGrid documents={docs} memberId="member-1" onOpen={vi.fn()} />);
    await user.click(screen.getByRole("checkbox", { name: "批量管理" }));

    for (const name of ["解析", "下载", "删除"]) {
      const className = actionButton(name).className;
      expect(className).toContain("h-8");
      // h-10 是 buttonVariants 默认档；twMerge 必须真的把它顶掉，
      // 否则两个高度类并存、结果取决于 CSS 顺序而非代码意图。
      expect(className).not.toContain("h-10");
    }
  });

  it("解析/下载/删除三个按钮均为白填充 + 浅灰边框，仅删除文字为红", async () => {
    const user = userEvent.setup();
    renderWithClient(<DocumentGrid documents={docs} memberId="member-1" onOpen={vi.fn()} />);
    await user.click(screen.getByRole("checkbox", { name: "批量管理" }));

    for (const name of ["解析", "下载", "删除"]) {
      const className = actionButton(name).className;
      expect(className).toContain("bg-card");
      expect(className).toContain("border-black/15");
      // outline 变体自带绿色描边与绿字，必须已被覆盖掉
      expect(className).not.toContain("border-accent");
      expect(className).not.toContain("text-accent");
    }

    // 删除仍是红字，且 hover 不能被 outline 的 hover:text-white 翻成白字
    const remove = actionButton("删除").className;
    expect(remove).toContain("text-danger");
    expect(remove).toContain("hover:text-danger");
    expect(remove).not.toContain("text-ink");
    expect(actionButton("解析").className).toContain("text-ink");
  });

  it("三个操作按钮间距 10px（gap-2.5）", async () => {
    const user = userEvent.setup();
    renderWithClient(<DocumentGrid documents={docs} memberId="member-1" onOpen={vi.fn()} />);
    await user.click(screen.getByRole("checkbox", { name: "批量管理" }));

    expect(batchActions().className).toContain("gap-2.5");
  });

  it("批量管理开关为 16×16 且勾选填充 accent 主题色", () => {
    renderWithClient(<DocumentGrid documents={docs} memberId="member-1" onOpen={vi.fn()} />);

    // 无需交互：这个 checkbox 在批量态与非批量态都渲染，静态即可量
    const toggle = screen.getByRole("checkbox", { name: "批量管理" }) as HTMLInputElement;
    expect(toggle.className).toContain("h-4");
    expect(toggle.className).toContain("w-4");
    expect(toggle.className).toContain("accent-accent");
  });

  it("全选 checkbox 带可见名称，且钉在「已选 N 份」文案左侧", async () => {
    const user = userEvent.setup();
    renderWithClient(<DocumentGrid documents={docs} memberId="member-1" onOpen={vi.fn()} />);
    await user.click(screen.getByRole("checkbox", { name: "批量管理" }));

    const selectAll = screen.getByRole("checkbox", { name: "全选" }) as HTMLInputElement;
    const count = screen.getByText(/已选 \d+ 份/);

    // 可见文字「全选」必须在 DOM 里，不能只有 aria-label（截图里的缺失项）
    expect(screen.getByText("全选")).toBeTruthy();
    expect(selectAll.closest("label")?.textContent).toContain("全选");

    // 位置：checkbox 必须排在计数文案之前（用户痛点=勾选资料时元素来回移动）
    expect(selectAll.compareDocumentPosition(count)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    // 两者同属一个左对齐容器：文案右移时不带动 checkbox
    expect(selectAll.closest("div")).toBe(count.closest("div"));
  });

  it("分组模式组标题全选 checkbox 同为 16×16 + accent 填充", async () => {
    const user = userEvent.setup();
    renderWithClient(<DocumentGrid documents={docs} memberId="member-1" onOpen={vi.fn()} />);
    await user.click(screen.getByRole("button", { name: "按就诊时间排序" }));
    await user.click(screen.getByRole("checkbox", { name: "批量管理" }));

    const group = [...screen.getAllByTestId("document-group")].find(
      (candidate) => candidate.getAttribute("data-group-key") === "2026-03"
    ) as HTMLElement;
    const groupCheckbox = group.querySelector('input[type="checkbox"]') as HTMLInputElement;
    expect(groupCheckbox.className).toContain("h-4");
    expect(groupCheckbox.className).toContain("w-4");
    expect(groupCheckbox.className).toContain("accent-accent");
  });

  it("非批量态不渲染「全选」，进入批量态后出现", async () => {
    const user = userEvent.setup();
    renderWithClient(<DocumentGrid documents={docs} memberId="member-1" onOpen={vi.fn()} />);

    expect(screen.queryByRole("checkbox", { name: "全选" })).toBeNull();

    await user.click(screen.getByRole("checkbox", { name: "批量管理" }));
    const selectAll = screen.getByRole("checkbox", { name: "全选" }) as HTMLInputElement;
    expect(selectAll.className).toContain("h-4");
    expect(selectAll.className).toContain("w-4");
    expect(selectAll.className).toContain("accent-accent");

    // 退出批量态：随工具栏一起消失，不是 disabled 隐藏
    await user.click(screen.getByRole("checkbox", { name: "批量管理" }));
    expect(screen.queryByRole("checkbox", { name: "全选" })).toBeNull();
  });

  it("一键全选默认不勾选，勾上后选中全部资料（含折叠组内的）", async () => {
    const user = userEvent.setup();
    renderWithClient(<DocumentGrid documents={docs} memberId="member-1" onOpen={vi.fn()} />);
    await user.click(screen.getByRole("button", { name: "按就诊时间排序" }));
    await user.click(screen.getByRole("checkbox", { name: "批量管理" }));

    const selectAll = screen.getByRole("checkbox", { name: "全选" }) as HTMLInputElement;
    expect(selectAll.checked).toBe(false);
    expect(selectAll.indeterminate).toBe(false);
    expect(screen.getByText(/已选 0 份/)).toBeTruthy();

    // 先收起 2026-02 组（其网格根本不进 DOM），再一键全选：折叠组内那份也必须选中。
    // 顺序刻意如此——先选后收的话，「只选当前可见文档」的实现同样能过。
    const collapsed = [...screen.getAllByTestId("document-group")].find(
      (candidate) => candidate.getAttribute("data-group-key") === "2026-02"
    ) as HTMLElement;
    const collapsedToggle = collapsed.querySelector("button") as HTMLButtonElement;
    await user.click(collapsedToggle);
    expect(collapsedToggle.getAttribute("aria-expanded")).toBe("false");
    expect(collapsed.querySelector('[data-testid="doc-grid"]')).toBeNull();

    await user.click(selectAll);

    // 4 份而非 3 份：折叠组内那份计入了 ⇒ 语义是「全部资料」，不是「当前可见」
    expect(screen.getByText(`已选 ${docs.length} 份`)).toBeTruthy();
    expect((screen.getByRole("checkbox", { name: "全选" }) as HTMLInputElement).checked).toBe(true);

    await user.click(collapsedToggle);
    const collapsedInputs = [...collapsed.querySelectorAll('[data-testid="doc-grid"] input[type="checkbox"]')];
    expect(collapsedInputs.length).toBeGreaterThan(0);
    expect(collapsedInputs.every((input) => (input as HTMLInputElement).checked)).toBe(true);
  });

  it("一键全选为三态：部分勾选时半选，再点它补全整批", async () => {
    const user = userEvent.setup();
    renderWithClient(<DocumentGrid documents={docs} memberId="member-1" onOpen={vi.fn()} />);
    await user.click(screen.getByRole("checkbox", { name: "批量管理" }));
    await user.click(screen.getAllByRole("checkbox", { name: /选择/ })[0]);

    const selectAll = screen.getByRole("checkbox", { name: "全选" }) as HTMLInputElement;
    expect(selectAll.checked).toBe(false);
    // 半选是 ref + useEffect 设的，点选后已过一个 effect 周期
    expect(selectAll.indeterminate).toBe(true);

    await user.click(selectAll);
    expect(screen.getByText(`已选 ${docs.length} 份`)).toBeTruthy();
    expect((screen.getByRole("checkbox", { name: "全选" }) as HTMLInputElement).indeterminate).toBe(false);

    // 再点一次回到全不选
    await user.click(screen.getByRole("checkbox", { name: "全选" }));
    expect(screen.getByText(/已选 0 份/)).toBeTruthy();
  });

  it("一键全选与卡片逐个勾选双向一致：全勾后取消一张卡回到半选", async () => {
    const user = userEvent.setup();
    renderWithClient(<DocumentGrid documents={docs} memberId="member-1" onOpen={vi.fn()} />);
    await user.click(screen.getByRole("checkbox", { name: "批量管理" }));

    await user.click(screen.getByRole("checkbox", { name: "全选" }));
    expect(screen.getByText(`已选 ${docs.length} 份`)).toBeTruthy();

    // 从卡片上取消一张：总数少 1，一键全选退回半选而非未勾
    await user.click(screen.getAllByRole("checkbox", { name: /选择/ })[0]);
    expect(screen.getByText(`已选 ${docs.length - 1} 份`)).toBeTruthy();
    const selectAll = screen.getByRole("checkbox", { name: "全选" }) as HTMLInputElement;
    expect(selectAll.checked).toBe(false);
    expect(selectAll.indeterminate).toBe(true);
  });
});
