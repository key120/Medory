import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { makeThumbnail, THUMBNAIL_MAX_EDGE } from "./makeThumbnail";

// jsdom 无 createImageBitmap，canvas.getContext 也返回 null。这里按需注入受控 fake，
// 以驱动 makeThumbnail 的成功/降级各分支。

function imageFile(type = "image/jpeg"): File {
  return new File(["fake-image-bytes"], "photo.jpg", { type });
}

// 捕获缩放后写入 canvas 的尺寸，用于断言「按最长边等比缩放」。
let capturedCanvasSize: { width: number; height: number } | null = null;
let toBlobType = "image/jpeg";
/** toBlob 收到的编码参数（type + quality）。 */
let capturedToBlobArgs: { type: string; quality: number | undefined } | null = null;
/** 画布 fillRect 调用序列，用于断言「先铺白底再画图」。 */
let fillCalls: Array<{ fillStyle: string; width: number; height: number }> = [];

function stubCanvas() {
  capturedCanvasSize = null;
  capturedToBlobArgs = null;
  fillCalls = [];
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
    drawImage: vi.fn(),
    fillStyle: "",
    // 必须是普通函数：箭头函数的 this 不绑定到调用方，取不到 ctx 上被赋值的 fillStyle
    fillRect: vi.fn(function (this: CanvasRenderingContext2D, _x: number, _y: number, width: number, height: number) {
      fillCalls.push({ fillStyle: this.fillStyle as string, width, height });
    }),
  } as unknown as CanvasRenderingContext2D);
  vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation(function (
    this: HTMLCanvasElement,
    cb: BlobCallback,
    type?: string,
    quality?: number,
  ) {
    capturedCanvasSize = { width: this.width, height: this.height };
    capturedToBlobArgs = { type: type ?? "", quality };
    cb(new Blob(["jpeg-bytes"], { type: toBlobType }));
  } as HTMLCanvasElement["toBlob"]);
}

beforeEach(() => {
  toBlobType = "image/jpeg";
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("makeThumbnail", () => {
  it("图片文件生成 image/jpeg 缩略图 Blob，并按最长边等比缩放到 ≤600", async () => {
    // 源图 1600×1200，最长边 1600 > 600 ⇒ scale 0.375 ⇒ 600×450
    const close = vi.fn();
    vi.stubGlobal(
      "createImageBitmap",
      vi.fn(async () => ({ width: 1600, height: 1200, close })),
    );
    stubCanvas();

    const blob = await makeThumbnail(imageFile());

    expect(blob).not.toBeNull();
    expect(blob?.type).toBe("image/jpeg");
    expect(capturedCanvasSize).toEqual({ width: 600, height: 450 });
    // 用完必须释放位图，避免大图内存驻留
    expect(close).toHaveBeenCalledTimes(1);
  });

  it("向 canvas 请求 JPEG 编码（Safari/WebKit 没有 WebP 编码器，必须用 JPEG）", async () => {
    vi.stubGlobal(
      "createImageBitmap",
      vi.fn(async () => ({ width: 100, height: 100, close: vi.fn() })),
    );
    stubCanvas();

    await makeThumbnail(imageFile());

    expect(capturedToBlobArgs?.type).toBe("image/jpeg");
    // 质量参数必须是 0–1 的小数（不是百分数）
    expect(capturedToBlobArgs?.quality).toBeGreaterThan(0);
    expect(capturedToBlobArgs?.quality).toBeLessThanOrEqual(1);
  });

  it("先铺白底再画图（JPEG 无 alpha 通道，PNG 透明区会变黑底）", async () => {
    vi.stubGlobal(
      "createImageBitmap",
      vi.fn(async () => ({ width: 100, height: 100, close: vi.fn() })),
    );
    stubCanvas();

    await makeThumbnail(imageFile());

    expect(fillCalls).toHaveLength(1);
    expect(fillCalls[0].fillStyle).toBe("#ffffff");
    // 白底必须覆盖整个画布
    expect(fillCalls[0].width).toBe(100);
    expect(fillCalls[0].height).toBe(100);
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

  it("浏览器编码结果不是 JPEG（toBlob 退化成 png）时返回 null", async () => {
    vi.stubGlobal(
      "createImageBitmap",
      vi.fn(async () => ({ width: 100, height: 100, close: vi.fn() })),
    );
    stubCanvas();
    toBlobType = "image/png"; // 只接受真正的 jpeg

    expect(await makeThumbnail(imageFile())).toBeNull();
  });

  it("环境无 createImageBitmap 时返回 null", async () => {
    vi.stubGlobal("createImageBitmap", undefined);
    expect(await makeThumbnail(imageFile())).toBeNull();
  });

  it("最长边上限导出为常量，便于调用方与测试共用", () => {
    expect(THUMBNAIL_MAX_EDGE).toBe(600);
  });
});
