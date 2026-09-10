import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ParseStatus } from "@medory/shared";
import { UploadQueueList } from "./UploadQueueList";
import type { UploadQueueItem } from "./useUploadQueue";

afterEach(() => cleanup());

function item(overrides: Partial<UploadQueueItem> = {}): UploadQueueItem {
  return {
    localId: "local-1",
    fileName: "报告.jpg",
    phase: "uploading",
    percent: 40,
    documentId: null,
    error: null,
    ...overrides,
  };
}

describe("UploadQueueList", () => {
  it("没有条目时不渲染任何内容", () => {
    const { container } = render(<UploadQueueList items={[]} onRetry={vi.fn()} />);
    expect(container.firstChild).toBeNull();
  });

  it("展示文件名与阶段文案", () => {
    render(<UploadQueueList items={[item()]} onRetry={vi.fn()} />);

    expect(screen.getByText("报告.jpg")).toBeTruthy();
    expect(screen.getByText("上传中")).toBeTruthy();
  });

  it("进度条按百分比设置 aria 值，可被读屏理解", () => {
    render(<UploadQueueList items={[item({ percent: 65 })]} onRetry={vi.fn()} />);

    const bar = screen.getByRole("progressbar", { name: "报告.jpg 上传进度" });
    expect(bar.getAttribute("aria-valuenow")).toBe("65");
    expect(bar.getAttribute("aria-valuemin")).toBe("0");
    expect(bar.getAttribute("aria-valuemax")).toBe("100");
  });

  it("摘要用 aria-live=polite，单行不重复播报", () => {
    render(<UploadQueueList items={[item(), item({ localId: "local-2", fileName: "b.jpg" })]} onRetry={vi.fn()} />);

    const live = screen.getByTestId("upload-queue-summary");
    expect(live.getAttribute("aria-live")).toBe("polite");
    // 两个 uploading 项：反映实时集合，不再显示「已提交 0 份」
    expect(live.textContent).toContain("共 2 份");
    expect(live.textContent).toContain("上传中 2");
    // 每行不得各自带 live region
    expect(document.querySelectorAll("[aria-live]").length).toBe(1);
  });

  it("已上传项处于解析中时不显示解析状态", () => {
    const map = new Map<string, ParseStatus>([["doc-1", "processing"]]);
    render(
      <UploadQueueList
        items={[item({ phase: "queued", percent: 100, documentId: "doc-1" })]}
        onRetry={vi.fn()}
        parseStatusByDocId={map}
      />,
    );
    expect(screen.queryByText("解析中")).toBeNull();
    expect(screen.getByTestId("upload-queue-summary").textContent).not.toContain("解析中");
  });

  it("已上传项在 map 里为 pending 时显示等待解析", () => {
    const map = new Map<string, ParseStatus>([["doc-2", "pending"]]);
    render(
      <UploadQueueList
        items={[item({ phase: "queued", percent: 100, documentId: "doc-2" })]}
        onRetry={vi.fn()}
        parseStatusByDocId={map}
      />,
    );
    expect(screen.getByText("等待解析")).toBeTruthy();
  });

  it("deleting 状态不计入「等待解析」", () => {
    const map = new Map<string, ParseStatus>([["doc-3", "deleting"]]);
    render(
      <UploadQueueList
        items={[item({ phase: "queued", percent: 100, documentId: "doc-3" })]}
        onRetry={vi.fn()}
        parseStatusByDocId={map}
      />,
    );
    const live = screen.getByTestId("upload-queue-summary");
    expect(live.textContent).toContain("共 1 份");
    expect(live.textContent).not.toContain("等待解析");
  });

  it("失败行提供重试按钮并回传 localId", async () => {
    const onRetry = vi.fn();
    const user = userEvent.setup();
    render(
      <UploadQueueList
        items={[item({ phase: "error", error: "R2_UPLOAD_403", localId: "bad-1", fileName: "坏.jpg" })]}
        onRetry={onRetry}
      />
    );

    await user.click(screen.getByRole("button", { name: "重新上传 坏.jpg" }));

    expect(onRetry).toHaveBeenCalledWith("bad-1");
  });

  it("失败行显示错误码，成功行没有重试按钮", () => {
    render(
      <UploadQueueList
        items={[item({ phase: "error", error: "R2_UPLOAD_403" }), item({ localId: "ok", phase: "queued", percent: 100 })]}
        onRetry={vi.fn()}
      />
    );

    expect(screen.getByText(/R2_UPLOAD_403/)).toBeTruthy();
    expect(screen.getAllByRole("button", { name: /重新上传/ })).toHaveLength(1);
  });

  it("duplicate 阶段有专门文案，让用户知道未重复入库", () => {
    render(<UploadQueueList items={[item({ phase: "duplicate", percent: 100 })]} onRetry={vi.fn()} />);

    expect(screen.getByText("已存在，未重复上传")).toBeTruthy();
  });

  it("每行有固定宽度的进度槽（避免文件名长度改变导致列错位）", () => {
    render(<UploadQueueList items={[item({ fileName: "很长很长很长很长很长很长的文件名.jpg" })]} onRetry={vi.fn()} />);

    const row = screen.getByTestId("upload-queue-row-local-1");
    // 文件名单元格必须可截断，否则长名会把进度槽挤出行外
    expect(row.querySelector(".truncate")).toBeTruthy();
  });
});
