import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ACCEPTED_MIME_TYPES, MAX_FILES_PER_BATCH, MAX_FILE_BYTES } from "@medory/shared";

// expandPdf 依赖 pdfjs（浏览器库），此处只验证 UploadDropzone 的接线：mock 成可控替身。
const expandPdfFilesMock = vi.hoisted(() => vi.fn());
vi.mock("./expandPdf", () => ({ expandPdfFiles: expandPdfFilesMock }));

import { UploadDropzone } from "./UploadDropzone";

afterEach(() => cleanup());

function fileOf(name: string, type = "image/jpeg"): File {
  return new File(["内容"], name, { type });
}

function fileInput(): HTMLInputElement {
  return screen.getByLabelText("选择医疗资料文件", { selector: "input" }) as HTMLInputElement;
}

describe("UploadDropzone", () => {
  beforeEach(() => {
    expandPdfFilesMock.mockReset();
    expandPdfFilesMock.mockImplementation(async (files: File[]) => ({ files, failures: [] }));
  });

  it("accept 与 shared 的受理 MIME 清单一致", () => {
    render(<UploadDropzone onFiles={vi.fn()} />);

    expect(fileInput().accept).toBe(ACCEPTED_MIME_TYPES.join(","));
    expect(fileInput().multiple).toBe(true);
  });

  it("选择文件后回调收到文件数组", async () => {
    const onFiles = vi.fn();
    const user = userEvent.setup();
    render(<UploadDropzone onFiles={onFiles} />);

    await user.upload(fileInput(), [fileOf("a.jpg"), fileOf("b.jpg")]);

    await waitFor(() => expect(onFiles).toHaveBeenCalledTimes(1));
    expect(onFiles.mock.calls[0][0].map((file: File) => file.name)).toEqual(["a.jpg", "b.jpg"]);
  });

  it("拖入文件触发回调", async () => {
    const onFiles = vi.fn();
    render(<UploadDropzone onFiles={onFiles} />);

    fireEvent.drop(screen.getByTestId("upload-dropzone"), {
      dataTransfer: { files: [fileOf("拖入.jpg")], types: ["Files"] },
    });

    await waitFor(() => expect(onFiles).toHaveBeenCalledTimes(1));
    expect(onFiles.mock.calls[0][0][0].name).toBe("拖入.jpg");
  });

  it("超过单批上限时不回调并显示错误", async () => {
    const onFiles = vi.fn();
    const user = userEvent.setup();
    render(<UploadDropzone onFiles={onFiles} />);

    await user.upload(
      fileInput(),
      Array.from({ length: MAX_FILES_PER_BATCH + 1 }, (_v, i) => fileOf(`f${i}.jpg`))
    );

    expect(onFiles).not.toHaveBeenCalled();
    expect(screen.getByRole("alert").textContent).toContain(String(MAX_FILES_PER_BATCH));
  });

  it("不支持的类型逐文件报错，合法文件仍然提交", async () => {
    const onFiles = vi.fn();
    // applyAccept:false —— accept 属性只是浏览器的建议，用户可在选择器里切到「所有文件」，
    // 拖入更不受它约束。必须验证组件自己也挡得住。
    const user = userEvent.setup({ applyAccept: false });
    render(<UploadDropzone onFiles={onFiles} />);

    await user.upload(fileInput(), [fileOf("好.jpg"), fileOf("坏.txt", "text/plain")]);

    await waitFor(() => {
      expect(onFiles).toHaveBeenCalledTimes(1);
      expect(onFiles.mock.calls[0][0].map((file: File) => file.name)).toEqual(["好.jpg"]);
      expect(screen.getByRole("alert").textContent).toContain("坏.txt");
    });
  });

  it("PDF 转换失败并入错误列表，且不阻断其余文件入队", async () => {
    expandPdfFilesMock.mockResolvedValue({
      files: [fileOf("好.jpg")],
      failures: [{ fileName: "坏.pdf", reason: "第 2 页渲染失败" }],
    });
    const onFiles = vi.fn();
    const user = userEvent.setup();
    render(<UploadDropzone onFiles={onFiles} />);

    await user.upload(fileInput(), [fileOf("好.jpg"), fileOf("坏.pdf", "application/pdf")]);

    await waitFor(() => expect(onFiles).toHaveBeenCalledTimes(1));
    expect(onFiles.mock.calls[0][0].map((f: File) => f.name)).toEqual(["好.jpg"]);
    expect(screen.getByRole("alert").textContent).toContain("坏.pdf");
    expect(screen.getByRole("alert").textContent).toContain("第 2 页渲染失败");
  });

  it("转换 PDF 期间禁用文件选择，完成后恢复", async () => {
    // 用可控 deferred 卡住 expandPdfFiles：converting 期间不能再触发一次并发 submit。
    let resolveExpand!: (value: { files: File[]; failures: never[] }) => void;
    const deferred = new Promise<{ files: File[]; failures: never[] }>((resolve) => {
      resolveExpand = resolve;
    });
    expandPdfFilesMock.mockReturnValue(deferred);
    const user = userEvent.setup();
    render(<UploadDropzone onFiles={vi.fn()} />);

    await user.upload(fileInput(), [fileOf("a.jpg")]);

    await waitFor(() => expect(fileInput().disabled).toBe(true));

    resolveExpand({ files: [fileOf("a.jpg")], failures: [] });

    await waitFor(() => expect(fileInput().disabled).toBe(false));
  });

  it("转换在途时拖放不启动第二次并发提交", async () => {
    // input disabled 挡不住拖放（drop 在 label 上，与 input 无关）；submit 里的 converting
    // 早退才是唯一挡住拖放路径的关卡。用可控 deferred 卡住转换，验证第二次 drop 被早退。
    let resolveExpand!: (value: { files: File[]; failures: never[] }) => void;
    const deferred = new Promise<{ files: File[]; failures: never[] }>((resolve) => {
      resolveExpand = resolve;
    });
    expandPdfFilesMock.mockReturnValue(deferred);
    render(<UploadDropzone onFiles={vi.fn()} />);
    const zone = screen.getByTestId("upload-dropzone");

    // 第一次拖入 → 进入 converting（expandPdfFiles 被卡住），调用一次
    fireEvent.drop(zone, { dataTransfer: { files: [fileOf("a.jpg")], types: ["Files"] } });
    await waitFor(() => expect(fileInput().disabled).toBe(true));
    expect(expandPdfFilesMock).toHaveBeenCalledTimes(1);

    // 转换在途时再拖入 → 被 converting 早退挡下，不得再触发一次并发转换
    fireEvent.drop(zone, { dataTransfer: { files: [fileOf("b.jpg")], types: ["Files"] } });
    expect(expandPdfFilesMock).toHaveBeenCalledTimes(1);

    resolveExpand({ files: [fileOf("a.jpg")], failures: [] });
    await waitFor(() => expect(fileInput().disabled).toBe(false));
  });

  it("全部文件都不合法时不回调", async () => {
    const onFiles = vi.fn();
    const user = userEvent.setup({ applyAccept: false });
    render(<UploadDropzone onFiles={onFiles} />);

    await user.upload(fileInput(), [fileOf("坏.txt", "text/plain")]);

    expect(onFiles).not.toHaveBeenCalled();
    expect(screen.getByRole("alert").textContent).toContain("坏.txt");
  });

  it("超过单文件上限的文件被拒绝并提示体积", async () => {
    const onFiles = vi.fn();
    const user = userEvent.setup();
    render(<UploadDropzone onFiles={onFiles} />);
    const huge = fileOf("大.jpg");
    // 用常量推导而不是写死字节数：上限调整时这条用例要跟着动，不能因为写死而变成真空通过。
    Object.defineProperty(huge, "size", { value: MAX_FILE_BYTES + 1 });

    await user.upload(fileInput(), [huge]);

    expect(onFiles).not.toHaveBeenCalled();
    expect(screen.getByRole("alert").textContent).toContain("大.jpg");
    expect(screen.getByRole("alert").textContent).toContain("10MB");
  });

  it("界面不暴露实现细节（并发/SSE/vision）", () => {
    render(<UploadDropzone onFiles={vi.fn()} />);

    const text = screen.getByTestId("upload-dropzone").textContent ?? "";
    expect(text).not.toMatch(/并发|SSE|vision|队列/i);
    expect(text).toContain("10MB");
  });

  it("拖拽经过时只切换视觉状态，不改变尺寸类", () => {
    render(<UploadDropzone onFiles={vi.fn()} />);
    const zone = screen.getByTestId("upload-dropzone");
    const before = zone.className;

    fireEvent.dragOver(zone, { dataTransfer: { files: [], types: ["Files"] } });

    const after = zone.className;
    expect(after).not.toBe(before);
    // 尺寸相关类必须两态一致，否则拖入时整块跳动
    for (const sizing of ["min-h-40", "px-6", "py-8"]) {
      expect(before.includes(sizing)).toBe(true);
      expect(after.includes(sizing)).toBe(true);
    }
  });

  it("disabled 时不接受拖入", () => {
    const onFiles = vi.fn();
    render(<UploadDropzone onFiles={onFiles} disabled />);

    fireEvent.drop(screen.getByTestId("upload-dropzone"), {
      dataTransfer: { files: [fileOf("a.jpg")], types: ["Files"] },
    });

    expect(onFiles).not.toHaveBeenCalled();
  });
});
