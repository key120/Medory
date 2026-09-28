import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { makeThumbnail } from "./makeThumbnail";

// jsdom 无 createImageBitmap，canvas.getContext 也返回 null。这里按需注入受控 fake，
// 以驱动 makeThumbnail 的成功/降级各分支。

function imageFile(type = "image/jpeg"): File {
  return new File(["fake-image-bytes"], "photo.jpg", { type });
}

// 捕获缩放后写入 canvas 的尺寸，用于断言「按最长边等比缩放」。
let capturedCanvasSize: { width: number; height: number } | null = null;
let toBlobType = "image/webp";

function stubCanvas() {
  capturedCanvasSize = null;
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
    drawImage: vi.fn(),
  } as unknown as CanvasRenderingContext2D);
  vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation(function (
    this: HTMLCanvasElement,
    cb: BlobCallback,
  ) {
    capturedCanvasSize = { width: this.width, height: this.height };
    cb(new Blob(["webp-bytes"], { type: toBlobType }));
  } as HTMLCanvasElement["toBlob"]);
}

beforeEach(() => {
  toBlobType = "image/webp";
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("makeThumbnail", () => {
  it("图片文件生成 image/webp 缩略图 Blob，并按最长边等比缩放到 ≤800", async () => {
    // 源图 1600×1200，最长边 1600 > 800 ⇒ scale 0.5 ⇒ 800×600
    const close = vi.fn();
    vi.stubGlobal(
      "createImageBitmap",
      vi.fn(async () => ({ width: 1600, height: 1200, close })),
    );
    stubCanvas();

    const blob = await makeThumbnail(imageFile());

    expect(blob).not.toBeNull();
    expect(blob?.type).toBe("image/webp");
    expect(capturedCanvasSize).toEqual({ width: 800, height: 600 });
    // 用完必须释放位图，避免大图内存驻留
    expect(close).toHaveBeenCalledTimes(1);
  });

  it("小于上限的图不放大（只缩不放）", async () => {
    vi.stubGlobal(
      "createImageBitmap",
      vi.fn(async () => ({ width: 400, height: 300, close: vi.fn() })),
    );
    stubCanvas();

    await makeThumbnail(imageFile());

    expect(capturedCanvasSize).toEqual({ width: 400, height: 300 });
  });

  it("非图片文件直接返回 null，不触发解码", async () => {
    const decode = vi.fn();
    vi.stubGlobal("createImageBitmap", decode);

    expect(await makeThumbnail(new File(["x"], "a.pdf", { type: "application/pdf" }))).toBeNull();
    expect(decode).not.toHaveBeenCalled();
  });

  it("解码抛错时降级返回 null（尽力而为，绝不抛出）", async () => {
    vi.stubGlobal(
      "createImageBitmap",
      vi.fn(async () => {
        throw new Error("decode failed");
      }),
    );

    await expect(makeThumbnail(imageFile())).resolves.toBeNull();
  });

  it("浏览器不支持 webp 编码（toBlob 退化成 png）时返回 null", async () => {
    vi.stubGlobal(
      "createImageBitmap",
      vi.fn(async () => ({ width: 100, height: 100, close: vi.fn() })),
    );
    stubCanvas();
    toBlobType = "image/png"; // 只接受真正的 webp

    expect(await makeThumbnail(imageFile())).toBeNull();
  });

  it("环境无 createImageBitmap 时返回 null", async () => {
    vi.stubGlobal("createImageBitmap", undefined);
    expect(await makeThumbnail(imageFile())).toBeNull();
  });
});
