import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { DocumentDetail, DocumentSummary } from "@medory/shared";
import { DocumentPreviewDialog } from "./DocumentPreviewDialog";
import { useDocument, useDeleteDocument, useReparseDocument, useUpdateDocument } from "./useDocuments";

vi.mock("./useDocuments", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./useDocuments")>();
  return {
    ...actual,
    useDocument: vi.fn(),
    useDeleteDocument: vi.fn(),
    useReparseDocument: vi.fn(),
    useUpdateDocument: vi.fn(),
  };
});

afterEach(() => cleanup());

const deleteMutate = vi.fn();
const reparseMutate = vi.fn();
const updateMutate = vi.fn();

function summary(overrides: Partial<DocumentSummary> = {}): DocumentSummary {
  return {
    id: "doc-1",
    member_id: "member-1",
    file_name: "化验单.jpg",
    mime_type: "image/jpeg",
    size_bytes: 1024,
    doc_type: "lab_report",
    doc_date: "2026-03-14",
    institution: "浙一医院",
    department: "内分泌科",
    summary: "空腹血糖偏高",
    parse_status: "done",
    parse_error: null,
    created_at: 1,
    ...overrides,
  };
}

function detail(overrides: Partial<DocumentDetail> = {}): DocumentDetail {
  return {
    ...summary(),
    patient_name: "张三",
    content_md: "## 检验报告\n空腹血糖 8.9 mmol/L",
    payload: { items: [] },
    facts: [],
    ...overrides,
  };
}

function setDetail(data: DocumentDetail | undefined, state: { isLoading?: boolean } = {}) {
  vi.mocked(useDocument).mockReturnValue({ data, isLoading: state.isLoading ?? false } as never);
}

function renderDialog(doc: DocumentSummary | null = summary()) {
  const qc = new QueryClient();
  return render(
    <QueryClientProvider client={qc}>
      <DocumentPreviewDialog document={doc} memberId="member-1" open={doc !== null} onOpenChange={vi.fn()} />
    </QueryClientProvider>
  );
}

beforeEach(() => {
  deleteMutate.mockReset();
  reparseMutate.mockReset();
  updateMutate.mockReset();
  vi.mocked(useDeleteDocument).mockReturnValue({ mutateAsync: deleteMutate, isPending: false } as never);
  vi.mocked(useReparseDocument).mockReturnValue({ mutateAsync: reparseMutate, isPending: false } as never);
  vi.mocked(useUpdateDocument).mockReturnValue({ mutateAsync: updateMutate, isPending: false } as never);
  setDetail(detail());
});

describe("DocumentPreviewDialog", () => {
  it("图片原件用带 memberId/docId 的同源 URL", () => {
    renderDialog();

    const img = screen.getByRole("img", { name: "化验单.jpg 原件" }) as HTMLImageElement;
    expect(img.getAttribute("src")).toBe("/api/members/member-1/documents/doc-1/file");
  });

  it("PDF 用 iframe 内嵌同源 URL，不用外部查看器", () => {
    setDetail(detail({ mime_type: "application/pdf", file_name: "报告.pdf" }));
    renderDialog(summary({ mime_type: "application/pdf", file_name: "报告.pdf" }));

    const frame = screen.getByTitle("报告.pdf 原件") as HTMLIFrameElement;
    expect(frame.getAttribute("src")).toBe("/api/members/member-1/documents/doc-1/file");
  });

  it("显示元数据：机构、科室、日期", () => {
    renderDialog();

    expect(screen.getByText("浙一医院")).toBeTruthy();
    expect(screen.getByText("内分泌科")).toBeTruthy();
    expect(screen.getByText("2026-03-14")).toBeTruthy();
  });

  it("done 状态展示 content_md 纯文本预览", () => {
    renderDialog();

    expect(screen.getByText(/空腹血糖 8\.9 mmol\/L/)).toBeTruthy();
  });

  it("partial 明确说明全文可检索、并给出补全途径", () => {
    setDetail(detail({ parse_status: "partial" }));
    renderDialog(summary({ parse_status: "partial" }));

    const notice = screen.getByRole("note").textContent ?? "";
    expect(notice).toContain("全文已保存");
    expect(notice).toContain("检索");
    expect(notice).toContain("重新解析");
  });

  it("重新解析与删除资料都渲染在右侧元数据区（meta-pane）底部，左栏（preview-pane）不承载按钮", () => {
    setDetail(detail({ parse_status: "failed", content_md: null }));
    renderDialog(summary({ parse_status: "failed" }));

    const reparseBtn = screen.getByRole("button", { name: "重新解析" });
    const deleteBtn = screen.getByRole("button", { name: "删除资料" });
    const metaPane = screen.getByTestId("meta-pane");
    expect(metaPane.contains(reparseBtn)).toBe(true);
    expect(metaPane.contains(deleteBtn)).toBe(true);
    // 左栏全部留给原件：不再承载重新解析按钮
    expect(screen.getByTestId("preview-pane").contains(reparseBtn)).toBe(false);
  });

  it("failed 提供重新解析按钮并调用 mutation", async () => {
    const user = userEvent.setup();
    setDetail(detail({ parse_status: "failed", content_md: null }));
    renderDialog(summary({ parse_status: "failed" }));

    await user.click(screen.getByRole("button", { name: "重新解析" }));

    expect(reparseMutate).toHaveBeenCalledWith("doc-1");
  });

  it("partial 也提供重新解析", () => {
    setDetail(detail({ parse_status: "partial" }));
    renderDialog(summary({ parse_status: "partial" }));

    expect(screen.getByRole("button", { name: "重新解析" })).toBeTruthy();
  });

  it("done 也常显示重新解析按钮，可在弹窗内直接重新解析", async () => {
    const user = userEvent.setup();
    renderDialog();

    await user.click(screen.getByRole("button", { name: "重新解析" }));
    expect(reparseMutate).toHaveBeenCalledWith("doc-1");
  });

  it("解析中（processing）时重新解析按钮可见但禁用，而不是隐藏", () => {
    setDetail(detail({ parse_status: "processing", content_md: null }));
    renderDialog(summary({ parse_status: "processing" }));

    const btn = screen.getByRole("button", { name: "重新解析" }) as HTMLButtonElement;
    expect(btn).toBeTruthy();
    expect(btn.disabled).toBe(true);
  });

  it("服务端允许的超时 processing 显示恢复提示并可重新解析", async () => {
    const user = userEvent.setup();
    setDetail(detail({ parse_status: "processing", content_md: null, reparse_allowed: true }));
    renderDialog(summary({ parse_status: "processing" }));

    expect(screen.getByRole("note").textContent).toContain("解析已超时，可重新解析");
    expect(screen.queryByText("正在解析，稍后可查看全文")).toBeNull();
    const button = screen.getByRole("button", { name: "重新解析" }) as HTMLButtonElement;
    expect(button.disabled).toBe(false);
    await user.click(button);
    expect(reparseMutate).toHaveBeenCalledTimes(1);
    expect(reparseMutate).toHaveBeenCalledWith("doc-1");
  });

  it("很早创建的文档也不能绕过服务端对活跃 processing 的拒绝", () => {
    setDetail(detail({ parse_status: "processing", content_md: null, reparse_allowed: false, created_at: 1 }));
    renderDialog(summary({ parse_status: "done", created_at: 1 }));
    expect((screen.getByRole("button", { name: "重新解析" }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.queryByText("解析已超时，可重新解析")).toBeNull();
  });

  it.each(["done", "partial", "failed"] as const)("%s 显式许可为 false 时不使用旧状态放行", (status) => {
    setDetail(detail({ parse_status: status, reparse_allowed: false }));
    renderDialog(summary({ parse_status: status }));
    expect((screen.getByRole("button", { name: "重新解析" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("pending 时重新解析按钮同样可见但禁用", () => {
    setDetail(detail({ parse_status: "pending", content_md: null }));
    renderDialog(summary({ parse_status: "pending" }));

    expect((screen.getByRole("button", { name: "重新解析" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("重新解析失败时错误提示就近显示在右栏元数据区（meta-pane）", async () => {
    const user = userEvent.setup();
    setDetail(detail({ parse_status: "failed", content_md: null }));
    renderDialog(summary({ parse_status: "failed" }));
    reparseMutate.mockRejectedValueOnce(new Error("LLM_HTTP_530"));

    await user.click(screen.getByRole("button", { name: "重新解析" }));

    const pane = screen.getByTestId("meta-pane");
    expect(pane.textContent).toContain("LLM_HTTP_530");
  });

  it("删除失败时错误提示就近显示在右栏元数据区（meta-pane）", async () => {
    const user = userEvent.setup();
    renderDialog();
    deleteMutate.mockRejectedValueOnce(new Error("删除失败"));

    await user.click(screen.getByRole("button", { name: "删除资料" }));
    await user.click(screen.getByRole("button", { name: "确认删除" }));

    const pane = screen.getByTestId("meta-pane");
    expect(pane.textContent).toContain("删除失败");
  });

  it("删除需二次确认，确认文案含文件名与不可恢复提醒", async () => {
    const user = userEvent.setup();
    renderDialog();

    await user.click(screen.getByRole("button", { name: "删除资料" }));

    const confirm = screen.getByTestId("delete-confirm").textContent ?? "";
    expect(confirm).toContain("化验单.jpg");
    expect(confirm).toContain("不可恢复");
    // 未确认前绝不发删除请求
    expect(deleteMutate).not.toHaveBeenCalled();
  });

  it("确认后调用删除并关闭 dialog", async () => {
    const user = userEvent.setup();
    const onOpenChange = vi.fn();
    const qc = new QueryClient();
    deleteMutate.mockResolvedValue(undefined);
    render(
      <QueryClientProvider client={qc}>
        <DocumentPreviewDialog document={summary()} memberId="member-1" open onOpenChange={onOpenChange} />
      </QueryClientProvider>
    );

    await user.click(screen.getByRole("button", { name: "删除资料" }));
    await user.click(screen.getByRole("button", { name: "确认删除" }));

    expect(deleteMutate).toHaveBeenCalledWith("doc-1");
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
  });

  it("可取消删除确认，不发请求", async () => {
    const user = userEvent.setup();
    renderDialog();

    await user.click(screen.getByRole("button", { name: "删除资料" }));
    await user.click(screen.getByRole("button", { name: "取消" }));

    expect(deleteMutate).not.toHaveBeenCalled();
    expect(screen.queryByTestId("delete-confirm")).toBeNull();
  });

  it("document 为 null 时不渲染", () => {
    const { container } = renderDialog(null);
    expect(container.textContent).toBe("");
  });

  it("解析失败时展示错误码，便于反馈问题", () => {
    setDetail(detail({ parse_status: "failed", parse_error: "SCANNED_PDF_UNSUPPORTED", content_md: null }));
    renderDialog(summary({ parse_status: "failed", parse_error: "SCANNED_PDF_UNSUPPORTED" }));

    expect(screen.getByText(/SCANNED_PDF_UNSUPPORTED/)).toBeTruthy();
  });

  it("双击就诊日期进入编辑模式", async () => {
    const user = userEvent.setup();
    renderDialog();

    const dateText = screen.getByText("2026-03-14");
    await user.dblClick(dateText);

    // 应该显示日期输入框
    const input = screen.getByDisplayValue("2026-03-14") as HTMLInputElement;
    expect(input).toBeTruthy();
    expect(input.type).toBe("date");
  });

  it("编辑就诊日期后按回车保存", async () => {
    const user = userEvent.setup();
    updateMutate.mockResolvedValue(undefined);
    renderDialog();

    const dateText = screen.getByText("2026-03-14");
    await user.dblClick(dateText);

    const input = screen.getByDisplayValue("2026-03-14") as HTMLInputElement;
    await user.clear(input);
    await user.type(input, "2026-03-20");
    await user.keyboard("{Enter}");

    expect(updateMutate).toHaveBeenCalledWith({
      docId: "doc-1",
      input: { doc_date: "2026-03-20" },
    });
  });

  it("编辑机构后失焦保存", async () => {
    const user = userEvent.setup();
    updateMutate.mockResolvedValue(undefined);
    renderDialog();

    const instText = screen.getByText("浙一医院");
    await user.dblClick(instText);

    const input = screen.getByDisplayValue("浙一医院") as HTMLInputElement;
    await user.clear(input);
    await user.type(input, "北京协和医院");
    // 点击弹窗内其他区域（标题）触发失焦，而非 body（Dialog 打开时 body 有 pointer-events: none）
    await user.click(screen.getByText("化验单.jpg"));

    expect(updateMutate).toHaveBeenCalledWith({
      docId: "doc-1",
      input: { institution: "北京协和医院" },
    });
  });

  it("点击编辑图标进入编辑模式", async () => {
    const user = userEvent.setup();
    renderDialog();

    // 悬浮在机构文本上显示图标
    const instText = screen.getByText("浙一医院");
    await user.hover(instText);

    // 点击机构的编辑图标（Pencil）
    const editButton = screen.getByTitle("编辑");
    await user.click(editButton);

    const input = screen.getByDisplayValue("浙一医院") as HTMLInputElement;
    expect(input).toBeTruthy();
  });

  it("点击日期图标进入编辑模式", async () => {
    const user = userEvent.setup();
    renderDialog();

    // 悬浮在日期文本上显示图标
    const dateText = screen.getByText("2026-03-14");
    await user.hover(dateText);

    // 点击日期图标
    const calendarButton = screen.getByTitle("编辑日期");
    await user.click(calendarButton);

    const input = screen.getByDisplayValue("2026-03-14") as HTMLInputElement;
    expect(input).toBeTruthy();
    expect(input.type).toBe("date");
  });

  it("空值显示为横线", () => {
    setDetail(detail({ doc_date: null, institution: null }));
    renderDialog(summary({ doc_date: null, institution: null }));

    // 查找所有横线
    const dashes = screen.getAllByText("—");
    expect(dashes.length).toBeGreaterThanOrEqual(2); // 至少就诊日期和机构都是横线
  });

  it("编辑时按 Escape 取消编辑", async () => {
    const user = userEvent.setup();
    renderDialog();

    const dateText = screen.getByText("2026-03-14");
    await user.dblClick(dateText);

    const input = screen.getByDisplayValue("2026-03-14") as HTMLInputElement;
    await user.clear(input);
    await user.type(input, "2026-03-20");
    await user.keyboard("{Escape}");

    // 不应该调用保存
    expect(updateMutate).not.toHaveBeenCalled();
    // 应该恢复显示原始值
    expect(screen.getByText("2026-03-14")).toBeTruthy();
  });

  it("解析中状态禁止编辑就诊日期和机构", async () => {
    setDetail(detail({ parse_status: "processing" }));
    renderDialog(summary({ parse_status: "processing" }));

    const dateText = screen.getByText("2026-03-14");
    const instText = screen.getByText("浙一医院");

    // 悬浮时不显示图标
    const user = userEvent.setup();
    await user.hover(dateText);
    await user.hover(instText);

    // 双击不进入编辑
    await user.dblClick(dateText);
    expect(screen.queryByDisplayValue("2026-03-14")).toBeNull();

    await user.dblClick(instText);
    expect(screen.queryByDisplayValue("浙一医院")).toBeNull();
  });

  // jsdom 不解析 Tailwind 的 class 语义，这里断言的是**类名本身**——它才是
  // 「黑色字体 + 常显虚下横线」这两个需求的唯一事实来源（视觉已由 chrome-devtools
  // 在真机核对：computed color = rgba(0,0,0,.87)、text-decoration-line = underline）。
  it("就诊日期与机构用黑色字体 + 常显虚下横线表示可编辑", () => {
    renderDialog();

    for (const text of ["2026-03-14", "浙一医院"]) {
      const span = screen.getByText(text);
      expect(span.className).toContain("text-ink");
      expect(span.className).toContain("underline");
      // 常显 ⇒ 不能挂在 hover: 上
      expect(span.className).not.toContain("hover:underline");
    }
  });

  it("就诊日期只挂日历图标，机构只挂铅笔图标", () => {
    renderDialog();

    // 日期行的图标容器只有 Calendar 一个按钮
    const dateIcons = screen.getByText("2026-03-14").parentElement!.querySelectorAll("button");
    expect(dateIcons).toHaveLength(1);
    expect(dateIcons[0].getAttribute("title")).toBe("编辑日期");

    // 机构行的图标容器只有 Pencil 一个按钮
    const instIcons = screen.getByText("浙一医院").parentElement!.querySelectorAll("button");
    expect(instIcons).toHaveLength(1);
    expect(instIcons[0].getAttribute("title")).toBe("编辑");
  });
});
