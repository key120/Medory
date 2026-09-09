import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MAX_FILE_BYTES } from "@medory/shared";

// pdfjs-dist 是浏览器库（依赖真实 canvas 渲染），jsdom 下不可真跑：整体 mock，
// 只验证 expandPdfFiles 的编排（路由/文本检测/命名/失败语义）。worker 的 ?url 子路径一并 mock。
const getDocumentMock = vi.hoisted(() => vi.fn());
vi.mock("pdfjs-dist", () => ({
  GlobalWorkerOptions: {},
  getDocument: getDocumentMock,
}));
vi.mock("pdfjs-dist/build/pdf.worker.min.mjs?url", () => ({ default: "pdf.worker.mjs" }));

import { expandPdfFiles } from "./expandPdf";

/** 造一个 pdf.js 文档替身：每页文本相同；renderThrowsOnPage 指定的那页 render 抛错。 */
function fakeDoc(opts: { numPages: number; textPerPage: string; renderThrowsOnPage?: number }) {
  return {
    numPages: opts.numPages,
    getPage: vi.fn(async (n: number) => ({
      getTextContent: async () => ({ items: [{ str: opts.textPerPage }] }),
      getViewport: () => ({ width: 100, height: 200 }),
      render: () => ({
        promise:
          opts.renderThrowsOnPage === n
            ? Promise.reject(new Error("render boom"))
            : Promise.resolve(),
      }),
    })),
  };
}

const pdfFile = (name = "report.pdf") =>
  new File([new Uint8Array([1, 2, 3])], name, { type: "application/pdf" });
const jpg = (name = "a.jpg") => new File(["x"], name, { type: "image/jpeg" });

beforeEach(() => {
  getDocumentMock.mockReset();
  // jsdom 不实现 canvas 的 getContext/toBlob：打桩。render 已被 mock，不真正用 ctx。
  HTMLCanvasElement.prototype.getContext = vi.fn(() => ({})) as unknown as HTMLCanvasElement["getContext"];
  HTMLCanvasElement.prototype.toBlob = function (cb: BlobCallback) {
    cb(new Blob(["img"], { type: "image/jpeg" }));
  };
});
afterEach(() => vi.restoreAllMocks());

describe("expandPdfFiles", () => {
  it("非 PDF 原样进 files、failures 为空、不加载 pdfjs", async () => {
    const a = jpg("a.jpg");
    const res = await expandPdfFiles([a]);
    expect(res.files).toEqual([a]);
    expect(res.failures).toEqual([]);
    expect(getDocumentMock).not.toHaveBeenCalled();
  });

  it("文字版 PDF（文本 > 200）原样进 files", async () => {
    getDocumentMock.mockReturnValue({
      promise: Promise.resolve(fakeDoc({ numPages: 2, textPerPage: "字".repeat(300) })),
    });
    const f = pdfFile("text.pdf");
    const res = await expandPdfFiles([f]);
    expect(res.files).toEqual([f]);
    expect(res.failures).toEqual([]);
  });

  it("图片型 PDF（无文本）→ 每页一个 image/jpeg，命名带页码", async () => {
    getDocumentMock.mockReturnValue({
      promise: Promise.resolve(fakeDoc({ numPages: 3, textPerPage: "" })),
    });
    const res = await expandPdfFiles([pdfFile("体检.pdf")]);
    expect(res.failures).toEqual([]);
    expect(res.files.map((f) => f.name)).toEqual([
      "体检 · 第1页.jpg",
      "体检 · 第2页.jpg",
      "体检 · 第3页.jpg",
    ]);
    expect(res.files.every((f) => f.type === "image/jpeg")).toBe(true);
  });

  it("某页渲染失败 → 整份进 failures、其页不入 files", async () => {
    getDocumentMock.mockReturnValue({
      promise: Promise.resolve(fakeDoc({ numPages: 3, textPerPage: "", renderThrowsOnPage: 2 })),
    });
    const res = await expandPdfFiles([pdfFile("坏.pdf")]);
    expect(res.files).toEqual([]);
    expect(res.failures).toHaveLength(1);
    expect(res.failures[0].fileName).toBe("坏.pdf");
  });

  it("渲染后体积超过上限 → 整份进 failures、其页不入 files", async () => {
    getDocumentMock.mockReturnValue({
      promise: Promise.resolve(fakeDoc({ numPages: 2, textPerPage: "" })),
    });
    // 桩：toBlob 返回一个 size 超过上限的假 blob，模拟高清渲染后 jpeg 体积过大。
    HTMLCanvasElement.prototype.toBlob = function (cb: BlobCallback) {
      const blob = new Blob(["img"], { type: "image/jpeg" });
      Object.defineProperty(blob, "size", { value: MAX_FILE_BYTES + 1 });
      cb(blob);
    };
    const res = await expandPdfFiles([pdfFile("大图.pdf")]);
    expect(res.files).toEqual([]);
    expect(res.failures).toHaveLength(1);
    expect(res.failures[0].fileName).toBe("大图.pdf");
  });

  it("pdf.js 打不开 → 回退原样进 files", async () => {
    getDocumentMock.mockReturnValue({ promise: Promise.reject(new Error("bad pdf")) });
    const f = pdfFile("打不开.pdf");
    const res = await expandPdfFiles([f]);
    expect(res.files).toEqual([f]);
    expect(res.failures).toEqual([]);
  });

  it("混合批次保持顺序：图片型 PDF 展开 + 其余原样", async () => {
    getDocumentMock.mockReturnValue({
      promise: Promise.resolve(fakeDoc({ numPages: 2, textPerPage: "" })),
    });
    const res = await expandPdfFiles([jpg("a.jpg"), pdfFile("p.pdf"), jpg("b.jpg")]);
    expect(res.files.map((f) => f.name)).toEqual([
      "a.jpg",
      "p · 第1页.jpg",
      "p · 第2页.jpg",
      "b.jpg",
    ]);
  });
});
