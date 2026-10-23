import { beforeEach, describe, expect, it, vi } from "vitest";
import { MAX_FILE_BYTES, sha256HexToChecksumBase64 } from "@medory/shared";

// heic2any 是浏览器专用库（依赖 canvas），jsdom 下不可真跑：mock 掉，只验证「先转码再算 hash」的次序。
const heic2anyMock = vi.hoisted(() => vi.fn());
vi.mock("heic2any", () => ({ default: heic2anyMock }));

// 缩略图生成本身在 makeThumbnail.test.ts 单独覆盖；这里 mock 掉，只验证 uploadFile 的编排
// （并行生成 → 原件 PUT → 补发缩略图 PUT → complete；各类失败降级）。
const makeThumbnailMock = vi.hoisted(() => vi.fn());
vi.mock("./makeThumbnail", () => ({ makeThumbnail: makeThumbnailMock }));

import { uploadFile, type UploadPhase } from "./uploadFile";

// ---- XMLHttpRequest 假实现：记录 open/header/send，可控成功或失败 ----
interface XhrRecord {
  method: string;
  url: string;
  headers: Record<string, string>;
  body: unknown;
}

const xhrCalls: XhrRecord[] = [];
let xhrStatus = 200;
let xhrShouldError = false;
// 让「URL 含此子串」的那次 XHR 触发网络错误——用于只让缩略图 PUT 失败、原件 PUT 成功。
let xhrFailUrlSubstring: string | null = null;

class FakeXhr {
  upload = { onprogress: null as ((event: ProgressEvent) => void) | null };
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  status = 0;
  private record: XhrRecord = { method: "", url: "", headers: {}, body: undefined };

  open(method: string, url: string) {
    this.record.method = method;
    this.record.url = url;
  }
  setRequestHeader(key: string, value: string) {
    this.record.headers[key] = value;
  }
  send(body: unknown) {
    this.record.body = body;
    xhrCalls.push(this.record);
    // 同步派发进度再结束，模拟浏览器行为
    this.upload.onprogress?.({ lengthComputable: true, loaded: 50, total: 100 } as ProgressEvent);
    this.upload.onprogress?.({ lengthComputable: true, loaded: 100, total: 100 } as ProgressEvent);
    if (xhrShouldError || (xhrFailUrlSubstring !== null && this.record.url.includes(xhrFailUrlSubstring))) {
      this.onerror?.();
      return;
    }
    this.status = xhrStatus;
    this.onload?.();
  }
}

function fileOf(name: string, type: string, content = "报告内容"): File {
  return new File([content], name, { type });
}

function collectPhases(): { onProgress: (phase: UploadPhase, percent: number) => void; phases: string[] } {
  const phases: string[] = [];
  return {
    phases,
    onProgress: (phase, percent) => phases.push(`${phase}:${percent}`),
  };
}

beforeEach(() => {
  xhrCalls.length = 0;
  xhrStatus = 200;
  xhrShouldError = false;
  xhrFailUrlSubstring = null;
  heic2anyMock.mockReset();
  makeThumbnailMock.mockReset();
  vi.stubGlobal("XMLHttpRequest", FakeXhr);
});

// 按调用顺序返回 presign / complete 响应
function stubFetch(responses: Array<{ status?: number; body: unknown }>) {
  const calls: Array<{ url: string; body: unknown }> = [];
  const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    calls.push({ url, body: init?.body ? JSON.parse(init.body as string) : undefined });
    const next = responses.shift() ?? { body: {} };
    return {
      ok: (next.status ?? 200) < 400,
      status: next.status ?? 200,
      json: async () => next.body,
    } as Response;
  });
  vi.stubGlobal("fetch", fetchMock);
  return calls;
}

describe("uploadFile", () => {
  it("走完 presign → PUT → complete，PUT 的 Content-Type 与校验头与签名一致", async () => {
    const calls = stubFetch([
      { status: 201, body: { document_id: "doc-1", upload_url: "https://r2.example/put?sig=1", duplicate: false, duplicate_parse_status: null } },
      { status: 202, body: { document_id: "doc-1", parse_status: "processing" } },
    ]);
    const { onProgress, phases } = collectPhases();

    const result = await uploadFile("member-1", fileOf("报告.jpg", "image/jpeg"), onProgress);

    expect(result).toEqual({ documentId: "doc-1", duplicate: false, duplicateStatus: null });
    expect(calls[0].url).toBe("/api/members/member-1/documents/presign");
    expect(calls[0].body).toMatchObject({ file_name: "报告.jpg", mime_type: "image/jpeg" });
    // complete 只在 PUT 成功后调用
    expect(calls[1].url).toBe("/api/members/member-1/documents/doc-1/complete");
    expect(xhrCalls).toHaveLength(1);
    expect(xhrCalls[0].method).toBe("PUT");
    expect(xhrCalls[0].url).toBe("https://r2.example/put?sig=1");
    // 签名只覆盖 Content-Type 与校验头：mime 必须与 presign 提交的一致……
    expect(xhrCalls[0].headers["Content-Type"]).toBe("image/jpeg");
    // ……校验头的值必须是 presign 提交的那份 sha256 的 Base64（内容被绑进签名）
    const declaredSha = (calls[0].body as { sha256: string }).sha256;
    expect(declaredSha).toMatch(/^[0-9a-f]{64}$/);
    expect(xhrCalls[0].headers["x-amz-checksum-sha256"]).toBe(sha256HexToChecksumBase64(declaredSha));
    expect(phases[0]).toBe("preparing:0");
    expect(phases.at(-1)).toBe("queued:100");
    expect(phases).toContain("uploading:50");
  });

  it("HEIC 先转 JPEG，再基于转码后的 Blob 算 size/hash，校验头跟着转码后的字节", async () => {
    const convertedBlob = new Blob(["转码后的 JPEG 字节，长度不同"], { type: "image/jpeg" });
    heic2anyMock.mockResolvedValue(convertedBlob);
    const calls = stubFetch([
      { status: 201, body: { document_id: "doc-2", upload_url: "https://r2.example/put", duplicate: false, duplicate_parse_status: null } },
      { status: 202, body: { document_id: "doc-2", parse_status: "processing" } },
    ]);
    const { onProgress } = collectPhases();

    await uploadFile("member-1", fileOf("照片.heic", "image/heic", "原始 HEIC 字节"), onProgress);

    expect(heic2anyMock).toHaveBeenCalledTimes(1);
    // 提交的是转码后的 mime / 文件名 / 大小
    expect(calls[0].body).toMatchObject({ mime_type: "image/jpeg", file_name: "照片.jpg" });
    expect((calls[0].body as { size_bytes: number }).size_bytes).toBe(convertedBlob.size);
    // 上传的字节也必须是转码后的那份，否则服务端重算 hash 必不一致
    expect((xhrCalls[0].body as File).type).toBe("image/jpeg");
    expect((xhrCalls[0].body as File).size).toBe(convertedBlob.size);
    // 校验头与转码后字节的哈希一致（与 presign 声明同源）
    const declaredSha = (calls[0].body as { sha256: string }).sha256;
    expect(xhrCalls[0].headers["x-amz-checksum-sha256"]).toBe(sha256HexToChecksumBase64(declaredSha));
  });

  it("duplicate 命中时不发 XHR，直接返回既有文档", async () => {
    stubFetch([
      { status: 200, body: { document_id: "doc-old", upload_url: null, duplicate: true, duplicate_parse_status: "done" } },
    ]);
    const { onProgress, phases } = collectPhases();

    const result = await uploadFile("member-1", fileOf("报告.jpg", "image/jpeg"), onProgress);

    expect(result).toEqual({ documentId: "doc-old", duplicate: true, duplicateStatus: "done" });
    expect(xhrCalls).toHaveLength(0);
    expect(phases.at(-1)).toBe("duplicate:100");
  });

  it("不支持的 MIME 在 presign 之前失败", async () => {
    const calls = stubFetch([]);
    const { onProgress } = collectPhases();

    await expect(uploadFile("member-1", fileOf("笔记.txt", "text/plain"), onProgress)).rejects.toThrow(
      "UNSUPPORTED_FILE_TYPE"
    );
    expect(calls).toHaveLength(0);
    expect(xhrCalls).toHaveLength(0);
  });

  it("空文件在 presign 之前失败", async () => {
    const calls = stubFetch([]);
    const { onProgress } = collectPhases();

    await expect(uploadFile("member-1", fileOf("空.jpg", "image/jpeg", ""), onProgress)).rejects.toThrow(
      "FILE_SIZE_INVALID"
    );
    expect(calls).toHaveLength(0);
  });

  it("超过单文件上限时在 presign 之前就失败", async () => {
    const calls = stubFetch([]);
    const { onProgress } = collectPhases();
    const huge = fileOf("大.jpg", "image/jpeg");
    // 从常量推导，别写死字节数：上限调整后写死的值可能仍然超限，用例会变成真空通过。
    Object.defineProperty(huge, "size", { value: MAX_FILE_BYTES + 1 });

    await expect(uploadFile("member-1", huge, onProgress)).rejects.toThrow("FILE_SIZE_INVALID");
    expect(calls).toHaveLength(0);
  });

  it("PUT 失败时不调用 complete，也不自动重试签名", async () => {
    xhrStatus = 403;
    const calls = stubFetch([
      { status: 201, body: { document_id: "doc-3", upload_url: "https://r2.example/put", duplicate: false, duplicate_parse_status: null } },
      { status: 202, body: { document_id: "doc-3", parse_status: "processing" } },
    ]);
    const { onProgress } = collectPhases();

    await expect(uploadFile("member-1", fileOf("报告.jpg", "image/jpeg"), onProgress)).rejects.toThrow("R2_UPLOAD_403");

    // 只有 presign 那一次 API 调用；complete 绝不能发
    expect(calls).toHaveLength(1);
    expect(xhrCalls).toHaveLength(1);
  });

  it("PUT 网络错误抛稳定错误码", async () => {
    xhrShouldError = true;
    stubFetch([
      { status: 201, body: { document_id: "doc-4", upload_url: "https://r2.example/put", duplicate: false, duplicate_parse_status: null } },
    ]);
    const { onProgress } = collectPhases();

    await expect(uploadFile("member-1", fileOf("报告.jpg", "image/jpeg"), onProgress)).rejects.toThrow(
      "R2_UPLOAD_NETWORK"
    );
  });

  it("按 .heic 扩展名识别（type 为空的系统导出文件）", async () => {
    const convertedBlob = new Blob(["jpeg"], { type: "image/jpeg" });
    heic2anyMock.mockResolvedValue(convertedBlob);
    const calls = stubFetch([
      { status: 201, body: { document_id: "doc-5", upload_url: "https://r2.example/put", duplicate: false, duplicate_parse_status: null } },
      { status: 202, body: { document_id: "doc-5", parse_status: "processing" } },
    ]);
    const { onProgress } = collectPhases();

    await uploadFile("member-1", fileOf("IMG_0001.HEIC", ""), onProgress);

    expect(heic2anyMock).toHaveBeenCalledTimes(1);
    expect(calls[0].body).toMatchObject({ mime_type: "image/jpeg", file_name: "IMG_0001.jpg" });
  });

  it("heic2any 返回数组时取第一张", async () => {
    heic2anyMock.mockResolvedValue([new Blob(["first"], { type: "image/jpeg" })]);
    const calls = stubFetch([
      { status: 201, body: { document_id: "doc-6", upload_url: "https://r2.example/put", duplicate: false, duplicate_parse_status: null } },
      { status: 202, body: { document_id: "doc-6", parse_status: "processing" } },
    ]);
    const { onProgress } = collectPhases();

    await uploadFile("member-1", fileOf("多帧.heic", "image/heic"), onProgress);

    expect((calls[0].body as { size_bytes: number }).size_bytes).toBe(5);
  });
});

describe("uploadFile 缩略图（Task 4：并行生成 + 热连接补传 + 失败降级）", () => {
  const thumbPresign = {
    status: 201,
    body: {
      document_id: "doc-t",
      upload_url: "https://r2.example/put?sig=1",
      thumb_upload_url: "https://r2.example/put-thumb?sig=2",
      duplicate: false,
      duplicate_parse_status: null,
    },
  };
  const thumbComplete = { status: 202, body: { document_id: "doc-t", parse_status: "processing" } };

  it("thumb_upload_url 非空时生成缩略图并补发 image/webp 的 PUT，complete 照常", async () => {
    makeThumbnailMock.mockResolvedValue(new Blob(["webp"], { type: "image/webp" }));
    const calls = stubFetch([thumbPresign, thumbComplete]);
    const { onProgress } = collectPhases();

    const result = await uploadFile("member-1", fileOf("报告.jpg", "image/jpeg"), onProgress);

    expect(makeThumbnailMock).toHaveBeenCalledTimes(1);
    // 原件 PUT + 缩略图 PUT 各一次
    expect(xhrCalls).toHaveLength(2);
    const thumbPut = xhrCalls.find((x) => x.url.includes("put-thumb"));
    expect(thumbPut?.method).toBe("PUT");
    // 缩略图 PUT 的 Content-Type 必须恰是签名覆盖的 image/webp
    expect(thumbPut?.headers["Content-Type"]).toBe("image/webp");
    // complete 仍照常发出
    expect(calls[1].url).toBe("/api/members/member-1/documents/doc-t/complete");
    expect(result.documentId).toBe("doc-t");
  });

  it("缩略图生成失败（返回 null）：不发缩略图 PUT，原件与 complete 不受影响", async () => {
    makeThumbnailMock.mockResolvedValue(null);
    const calls = stubFetch([thumbPresign, thumbComplete]);
    const { onProgress } = collectPhases();

    const result = await uploadFile("member-1", fileOf("报告.jpg", "image/jpeg"), onProgress);

    expect(makeThumbnailMock).toHaveBeenCalledTimes(1);
    expect(xhrCalls).toHaveLength(1); // 只有原件 PUT
    expect(calls[1].url).toBe("/api/members/member-1/documents/doc-t/complete");
    expect(result.documentId).toBe("doc-t");
  });

  it("缩略图 PUT 失败被吞掉，绝不阻断上传成功", async () => {
    makeThumbnailMock.mockResolvedValue(new Blob(["webp"], { type: "image/webp" }));
    xhrFailUrlSubstring = "put-thumb"; // 只让缩略图 PUT 失败，原件 PUT 成功
    const calls = stubFetch([thumbPresign, thumbComplete]);
    const { onProgress } = collectPhases();

    const result = await uploadFile("member-1", fileOf("报告.jpg", "image/jpeg"), onProgress);

    // 原件 PUT + 失败的缩略图 PUT 各记录一次
    expect(xhrCalls).toHaveLength(2);
    // complete 仍照常发出，上传视为成功
    expect(calls[1].url).toBe("/api/members/member-1/documents/doc-t/complete");
    expect(result.documentId).toBe("doc-t");
  });

  it("thumb_upload_url 为 null（非图片）时完全不触发生成", async () => {
    const calls = stubFetch([
      {
        status: 201,
        body: {
          document_id: "doc-pdf",
          upload_url: "https://r2.example/put",
          thumb_upload_url: null,
          duplicate: false,
          duplicate_parse_status: null,
        },
      },
      { status: 202, body: { document_id: "doc-pdf", parse_status: "processing" } },
    ]);
    const { onProgress } = collectPhases();

    await uploadFile("member-1", fileOf("报告.pdf", "application/pdf"), onProgress);

    expect(makeThumbnailMock).not.toHaveBeenCalled();
    expect(xhrCalls).toHaveLength(1);
    expect(calls[1].url).toBe("/api/members/member-1/documents/doc-pdf/complete");
  });
});
