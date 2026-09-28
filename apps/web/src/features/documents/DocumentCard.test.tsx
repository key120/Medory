import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { DocumentSummary } from "@medory/shared";
import { DocumentCard } from "./DocumentCard";

afterEach(() => cleanup());

function doc(overrides: Partial<DocumentSummary> = {}): DocumentSummary {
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

describe("DocumentCard", () => {
  it("图片缩略图使用带 memberId/docId 的同源缩略图 API URL", () => {
    render(<DocumentCard document={doc()} memberId="member-1" onOpen={vi.fn()} />);

    const img = screen.getByRole("img", { name: "化验单.jpg 缩略图" }) as HTMLImageElement;
    // 必须是相对同源的缩略图端点，绝不接受外部 URL；服务端命中缩略图则回小图、否则回退原件。
    expect(img.getAttribute("src")).toBe("/api/members/member-1/documents/doc-1/thumb");
  });

  it("PDF 不渲染 img，用文档图标占位", () => {
    render(
      <DocumentCard
        document={doc({ mime_type: "application/pdf", file_name: "报告.pdf" })}
        memberId="member-1"
        onOpen={vi.fn()}
      />
    );

    expect(screen.queryByRole("img")).toBeNull();
    expect(screen.getByText("报告.pdf")).toBeTruthy();
  });

  it("点击卡片回传该文档", async () => {
    const onOpen = vi.fn();
    const user = userEvent.setup();
    const document = doc();
    render(<DocumentCard document={document} memberId="member-1" onOpen={onOpen} />);

    await user.click(screen.getByRole("button", { name: /化验单\.jpg/ }));

    expect(onOpen).toHaveBeenCalledWith(document);
  });

  it("显示状态徽标文案", () => {
    render(<DocumentCard document={doc({ parse_status: "partial" })} memberId="member-1" onOpen={vi.fn()} />);

    expect(screen.getByText("部分完成")).toBeTruthy();
  });

  it("没有摘要时回落展示文档类型标签", () => {
    render(<DocumentCard document={doc({ summary: null })} memberId="member-1" onOpen={vi.fn()} />);

    expect(screen.getByText("化验单")).toBeTruthy();
  });

  it("processing→done 不改变缩略图区域的宽高比类（避免布局跳动）", () => {
    const { container: processingBox } = render(
      <DocumentCard document={doc({ parse_status: "processing" })} memberId="member-1" onOpen={vi.fn()} />
    );
    const processingRatio = processingBox.querySelector('[data-testid="doc-thumb"]')?.className;
    cleanup();
    const { container: doneBox } = render(
      <DocumentCard document={doc({ parse_status: "done" })} memberId="member-1" onOpen={vi.fn()} />
    );
    const doneRatio = doneBox.querySelector('[data-testid="doc-thumb"]')?.className;

    expect(processingRatio).toBe(doneRatio);
    expect(processingRatio).toContain("aspect-[4/3]");
  });

  it("状态徽标与摘要区域高度固定，状态变化不改变卡片结构类", () => {
    const { container: a } = render(
      <DocumentCard document={doc({ parse_status: "processing", summary: null })} memberId="member-1" onOpen={vi.fn()} />
    );
    const summaryA = a.querySelector('[data-testid="doc-summary"]')?.className;
    cleanup();
    const { container: b } = render(
      <DocumentCard
        document={doc({ parse_status: "done", summary: "很长的摘要".repeat(20) })}
        memberId="member-1"
        onOpen={vi.fn()}
      />
    );
    const summaryB = b.querySelector('[data-testid="doc-summary"]')?.className;

    expect(summaryA).toBe(summaryB);
    // 固定最小高度 + 行数截断，否则摘要出现时卡片会长高
    expect(summaryA).toContain("min-h-10");
    expect(summaryA).toContain("line-clamp-2");
  });
});

describe("DocumentCard 选择态", () => {
  it("不传 selectable 时不渲染 checkbox", () => {
    render(<DocumentCard document={doc()} memberId="m1" onOpen={vi.fn()} />);
    expect(screen.queryByRole("checkbox")).toBeNull();
  });

  it("selectable 时渲染 checkbox，点选触发 onToggleSelect 且不打开预览", async () => {
    const user = userEvent.setup();
    const onOpen = vi.fn();
    const onToggleSelect = vi.fn();
    render(
      <DocumentCard document={doc()} memberId="m1" onOpen={onOpen}
        selectable selected={false} onToggleSelect={onToggleSelect} />
    );
    await user.click(screen.getByRole("checkbox"));
    expect(onToggleSelect).toHaveBeenCalledWith("doc-1");
    expect(onOpen).not.toHaveBeenCalled();
  });

  it("selected=true 时 checkbox 勾选", () => {
    render(
      <DocumentCard document={doc()} memberId="m1" onOpen={vi.fn()}
        selectable selected onToggleSelect={vi.fn()} />
    );
    expect((screen.getByRole("checkbox") as HTMLInputElement).checked).toBe(true);
  });
});
