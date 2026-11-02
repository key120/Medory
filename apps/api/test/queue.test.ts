import { env, applyD1Migrations, createExecutionContext, createMessageBatch, getQueueResult } from "cloudflare:test";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { FakeLLMProvider, createFakeVectorIndex } from "./fakes";
import { handleParseBatch, handleParseQueue, processDocument, type QueueDeps } from "../src/queue";
import { computeSha256Hex } from "../src/services/storage";
import type { ParseMessage } from "../src/types";
import type { VectorIndex } from "../src/services/vector-index";

// PDF fixtures：纯 ASCII，Vite ?raw 以 UTF-8 往返字节。
// @ts-expect-error Vite raw asset import
import scannedPdfRaw from "./fixtures/scanned.pdf?raw";

beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
});
beforeEach(async () => {
  await env.DB.exec(
    "DELETE FROM document_facts;\nDELETE FROM chunks;\nDELETE FROM documents;\nDELETE FROM members;\nDELETE FROM users;"
  );
  let cursor: string | undefined;
  do {
    const page = await env.BUCKET.list({ cursor });
    if (page.objects.length) await env.BUCKET.delete(page.objects.map((item) => item.key));
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const USER = "user-1";
const MEMBER = "member-1";
const DOC = "doc-1";

// 落 user→member→document(processing) 链并把内容写入 R2；返回 r2_key。
// sha256 默认按真实字节计算（consumer 会校验对象内容与声明哈希一致）。
async function seedProcessing(options: {
  mime?: string;
  bytes?: Uint8Array;
  generation?: number;
  sha256?: string;
  sizeBytes?: number;
} = {}): Promise<string> {
  const mime = options.mime ?? "image/jpeg";
  const bytes = options.bytes ?? new TextEncoder().encode("图片字节");
  const generation = options.generation ?? 1;
  const ext = mime === "application/pdf" ? "pdf" : "jpg";
  const r2Key = `users/${USER}/members/${MEMBER}/${DOC}.${ext}`;
  const sha256 =
    options.sha256 ?? (await computeSha256Hex(bytes.buffer.slice(0, bytes.byteLength) as ArrayBuffer));

  await env.DB.prepare("INSERT INTO users (id, email, created_at) VALUES (?, ?, ?)")
    .bind(USER, "u@example.com", Date.now())
    .run();
  await env.DB.prepare("INSERT INTO members (id, user_id, name, created_at, updated_at) VALUES (?, ?, ?, ?, ?)")
    .bind(MEMBER, USER, "妈妈", Date.now(), Date.now())
    .run();
  await env.DB.prepare(
    `INSERT INTO documents
      (id, member_id, user_id, r2_key, file_name, mime_type, size_bytes, sha256,
       parse_status, parse_attempts, parse_generation, parse_claimed, deletion_requested, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'processing', 0, ?, 0, 0, ?)`
  )
    .bind(DOC, MEMBER, USER, r2Key, "报告." + ext, mime, options.sizeBytes ?? bytes.byteLength, sha256, generation, Date.now())
    .run();
  await env.BUCKET.put(r2Key, bytes);
  return r2Key;
}

async function statusOf(docId: string) {
  return env.DB.prepare(
    "SELECT parse_status, parse_attempts, parse_error, parse_claimed, parse_generation, deletion_requested, parse_started_at FROM documents WHERE id = ?"
  )
    .bind(docId)
    .first<{
      parse_status: string;
      parse_attempts: number;
      parse_error: string | null;
      parse_claimed: number;
      parse_generation: number;
      deletion_requested: number;
      parse_started_at: number | null;
    }>();
}

// createMessageBatch<ParseMessage> 会按 ServiceBindingQueueMessage<ParseMessage> 结构校验此返回值。
function message(docId: string, attempts: number, overrides: Partial<ParseMessage> = {}) {
  const body: ParseMessage = {
    document_id: docId,
    member_id: MEMBER,
    user_id: USER,
    parse_generation: 1,
    ...overrides,
  };
  return { id: `msg-${docId}`, timestamp: new Date(0), attempts, body };
}

function createDeps(overrides: Partial<QueueDeps> = {}): QueueDeps {
  return {
    db: env.DB,
    bucket: env.BUCKET,
    index: createFakeVectorIndex(),
    provider: new FakeLLMProvider(),
    ...overrides,
  };
}

const validEnvelope = JSON.stringify({ doc_type: "lab_report", doc_date: "2026-03-14", content_md: "空腹血糖 8.9" });

describe("handleParseBatch / processDocument", () => {
  it("成功解析置 done 并 ack", async () => {
    await seedProcessing();
    const provider = new FakeLLMProvider();
    provider.visionResults.push(validEnvelope);
    const deps = createDeps({ provider });
    const batch = createMessageBatch<ParseMessage>("medory-parse", [message(DOC, 1)]);
    const ctx = createExecutionContext();

    await handleParseBatch(batch, deps, ctx);

    const result = await getQueueResult(batch, ctx);
    expect(result.explicitAcks).toEqual(["msg-doc-1"]);
    expect(result.retryMessages).toEqual([]);
    const status = await statusOf(DOC);
    expect(status).toMatchObject({ parse_status: "done", parse_attempts: 1, parse_error: null, parse_claimed: 0 });
  });

  it("图片校验通过后才签名，并以 URL 调用 vision", async () => {
    const key = await seedProcessing();
    const provider = new FakeLLMProvider();
    const url = "https://storage.example.invalid/image.jpg?signature=private";
    const getImageUrl = vi.fn().mockResolvedValue(url);

    await processDocument(createDeps({ provider, getImageUrl }), message(DOC, 1).body);

    expect(getImageUrl).toHaveBeenCalledTimes(1);
    expect(getImageUrl).toHaveBeenCalledWith(key);
    expect(provider.visionCalls).toHaveLength(1);
    expect(provider.visionCalls[0]).toMatchObject({ url });
    expect(provider.visionCalls[0].bytes).toBeUndefined();
    expect((await statusOf(DOC))?.parse_status).toBe("done");
  });

  it("原件 hash 失配时拒绝签名和模型调用", async () => {
    const key = await seedProcessing();
    await env.BUCKET.put(key, new TextEncoder().encode("篡改字节"));
    const provider = new FakeLLMProvider();
    const getImageUrl = vi.fn();

    await expect(processDocument(createDeps({ provider, getImageUrl }), message(DOC, 1).body)).rejects.toMatchObject({ code: "R2_HASH_MISMATCH" });
    expect(getImageUrl).not.toHaveBeenCalled();
    expect(provider.visionCalls).toHaveLength(0);
  });

  it("归属正确但 R2 key 被改指其他成员时拒绝读取和签名", async () => {
    await seedProcessing();
    const otherKey = "users/user-2/members/member-2/other.jpg";
    await env.BUCKET.put(otherKey, new TextEncoder().encode("图片字节"));
    await env.DB.prepare("UPDATE documents SET r2_key=? WHERE id=?").bind(otherKey, DOC).run();
    const provider = new FakeLLMProvider();
    const getImageUrl = vi.fn();
    const get = vi.spyOn(env.BUCKET, "get");

    await expect(processDocument(createDeps({ provider, getImageUrl }), message(DOC, 1).body)).rejects.toMatchObject({ code: "R2_KEY_MISMATCH" });
    expect(get).not.toHaveBeenCalled();
    expect(getImageUrl).not.toHaveBeenCalled();
    expect(provider.visionCalls).toHaveLength(0);
  });

  it("URL 签名失败只记稳定诊断，不回退字节或回显签名信息", async () => {
    await seedProcessing();
    const provider = new FakeLLMProvider();
    const getImageUrl = vi.fn().mockRejectedValue(new Error("https://private.invalid/?signature=secret"));
    const diagnostics: unknown[] = [];
    const batch = createMessageBatch<ParseMessage>("medory-parse", [message(DOC, 3)]);
    await handleParseBatch(batch, createDeps({ provider, getImageUrl, logger: (entry) => diagnostics.push(entry) }), createExecutionContext());

    expect((await statusOf(DOC))?.parse_error).toBe("IMAGE_URL_SIGN_FAILED");
    expect(provider.visionCalls).toHaveLength(0);
    expect(diagnostics).toEqual([expect.objectContaining({ error_code: "IMAGE_URL_SIGN_FAILED" })]);
    expect(JSON.stringify(diagnostics)).not.toContain("secret");
  });

  it("生产 Queue 入口实际装配签名能力，图片请求不再携带 base64", async () => {
    await seedProcessing();
    const originalIndex = env.VECTORIZE;
    Object.assign(env, { VECTORIZE: createFakeVectorIndex() });
    const requests: Record<string, any>[] = [];
    vi.stubGlobal("fetch", vi.fn(async (_url, init) => {
      const body = JSON.parse(String(init.body));
      requests.push(body);
      if (Array.isArray(body.input)) return Response.json({ data: body.input.map(() => ({ embedding: [1, 2, 3, 4] })) });
      return Response.json({ choices: [{ message: { content: body.messages[0].content instanceof Array ? validEnvelope : '{"payload":{"items":[]},"facts":[]}' } }] });
    }));
    try {
      await handleParseQueue(createMessageBatch<ParseMessage>("medory-parse", [message(DOC, 1)]), env, createExecutionContext());
      expect((await statusOf(DOC))?.parse_status).toBe("done");
      const vision = requests.find((body) => Array.isArray(body.messages?.[0]?.content));
      expect(vision).toBeDefined();
      const url = new URL(vision!.messages[0].content[1].image_url.url);
      expect(url.protocol).toBe("https:");
      expect(url.pathname).toContain(`/users/${USER}/members/${MEMBER}/${DOC}.jpg`);
      expect(url.searchParams.get("X-Amz-Expires")).toBe("600");
      expect(JSON.stringify(vision)).not.toContain("base64");
    } finally {
      Object.assign(env, { VECTORIZE: originalIndex });
    }
  });

  it("claim 刷新实际开始时间，重试再次刷新，成功后清除", async () => {
    let now = 1_800_000_000_000;
    vi.spyOn(Date, "now").mockImplementation(() => now);
    await seedProcessing();
    await env.DB.prepare("UPDATE documents SET parse_started_at=? WHERE id=?").bind(now - 1200000, DOC).run();
    const provider = new FakeLLMProvider();
    provider.visionResults.push(new Error("LLM_HTTP_503"), new Error("LLM_HTTP_503"));
    await handleParseBatch(createMessageBatch<ParseMessage>("medory-parse", [message(DOC, 1)]), createDeps({ provider }), createExecutionContext());
    expect(await statusOf(DOC)).toMatchObject({ parse_status: "processing", parse_claimed: 0, parse_started_at: now });

    now += 60_000;
    provider.visionResults.push(validEnvelope);
    await processDocument(createDeps({ provider, onBeforeFinalize: async () => {
      expect(await statusOf(DOC)).toMatchObject({ parse_claimed: 1, parse_started_at: now });
    } }), message(DOC, 2).body);
    expect(await statusOf(DOC)).toMatchObject({ parse_status: "done", parse_claimed: 0, parse_started_at: null });
  });

  it("终态失败清除解析开始时间，不留下正在工作的认领", async () => {
    await seedProcessing();
    await env.DB.prepare("UPDATE documents SET parse_started_at=123 WHERE id=?").bind(DOC).run();
    const provider = new FakeLLMProvider();
    provider.visionResults.push(new Error("LLM_HTTP_503"), new Error("LLM_HTTP_503"));
    await handleParseBatch(createMessageBatch<ParseMessage>("medory-parse", [message(DOC, 3)]), createDeps({ provider }), createExecutionContext());
    expect(await statusOf(DOC)).toMatchObject({ parse_status: "failed", parse_claimed: 0, parse_started_at: null });
  });

  it("结构化失败仍索引全文，置 partial 并 ack", async () => {
    await seedProcessing();
    const provider = new FakeLLMProvider();
    provider.visionResults.push(validEnvelope);
    provider.chatResults.push("invalid", "still invalid");
    const index = createFakeVectorIndex();
    const deps = createDeps({ provider, index });
    const batch = createMessageBatch<ParseMessage>("medory-parse", [message(DOC, 1)]);
    const ctx = createExecutionContext();

    await handleParseBatch(batch, deps, ctx);

    expect((await statusOf(DOC))?.parse_status).toBe("partial");
    expect(index.vectors.size).toBeGreaterThan(0);
    expect((await getQueueResult(batch, ctx)).explicitAcks).toEqual(["msg-doc-1"]);
  });

  it("可重试失败在 attempts<3 时 retry，状态保持 processing 且释放 claim", async () => {
    await seedProcessing();
    const provider = new FakeLLMProvider();
    // 两次转录都失败 → TRANSCRIPTION_FAILED（可重试）
    provider.visionResults.push(new Error("LLM_HTTP_503"), new Error("LLM_HTTP_503"));
    const deps = createDeps({ provider });
    const batch = createMessageBatch<ParseMessage>("medory-parse", [message(DOC, 1)]);
    const ctx = createExecutionContext();

    await handleParseBatch(batch, deps, ctx);

    const result = await getQueueResult(batch, ctx);
    expect(result.retryMessages.map((item: { msgId: string }) => item.msgId)).toContain("msg-doc-1");
    expect(result.explicitAcks).toEqual([]);
    const status = await statusOf(DOC);
    // 保持 processing（不是 pending）：下一次 Queue delivery 的 claim CAS 要求 status='processing'
    expect(status).toMatchObject({ parse_status: "processing", parse_claimed: 0, parse_attempts: 1 });
    expect(status?.parse_error).toBe("TRANSCRIPTION_FAILED");
  });

  it("第三次仍失败置 failed 并 ack，避免第四次重复计费", async () => {
    await seedProcessing();
    const provider = new FakeLLMProvider();
    provider.visionResults.push(new Error("LLM_HTTP_503"), new Error("LLM_HTTP_503"));
    const deps = createDeps({ provider });
    const batch = createMessageBatch<ParseMessage>("medory-parse", [message(DOC, 3)]);
    const ctx = createExecutionContext();

    await handleParseBatch(batch, deps, ctx);

    const result = await getQueueResult(batch, ctx);
    expect(result.explicitAcks).toContain("msg-doc-1");
    expect(result.retryMessages).toEqual([]);
    const status = await statusOf(DOC);
    expect(status?.parse_status).toBe("failed");
    expect(status?.parse_error).toBe("TRANSCRIPTION_FAILED");
  });

  it("扫描件 PDF 第一次即 failed 并 ack（不可重试业务错误）", async () => {
    await seedProcessing({ mime: "application/pdf", bytes: new TextEncoder().encode(scannedPdfRaw as string) });
    const provider = new FakeLLMProvider();
    const deps = createDeps({ provider });
    const batch = createMessageBatch<ParseMessage>("medory-parse", [message(DOC, 1)]);
    const ctx = createExecutionContext();

    await handleParseBatch(batch, deps, ctx);

    const result = await getQueueResult(batch, ctx);
    expect(result.explicitAcks).toContain("msg-doc-1");
    expect(result.retryMessages).toEqual([]);
    expect((await statusOf(DOC))?.parse_error).toBe("SCANNED_PDF_UNSUPPORTED");
    expect((await statusOf(DOC))?.parse_status).toBe("failed");
    // 扫描件不进模型
    expect(provider.visionCalls).toHaveLength(0);
    expect(provider.chatCalls).toHaveLength(0);
  });

  it("平台级 handler 异常不 ack，交给 Queue 重试/DLQ", async () => {
    await seedProcessing();
    const brokenDeps = createDeps({
      db: {
        prepare() {
          throw new Error("HANDLER_CRASH");
        },
      } as unknown as D1Database,
    });
    const batch = createMessageBatch<ParseMessage>("medory-parse", [message(DOC, 1)]);
    const ctx = createExecutionContext();

    await expect(handleParseBatch(batch, brokenDeps, ctx)).rejects.toThrow("HANDLER_CRASH");

    const result = await getQueueResult(batch, ctx);
    expect(result.explicitAcks).toEqual([]);
    expect(result.retryMessages).toEqual([]);
  });

  it("解析失败只记录稳定错误码和文档元数据，不记录模型响应", async () => {
    await seedProcessing();
    const diagnostics: unknown[] = [];
    const provider = new FakeLLMProvider();
    provider.visionResults.push(new Error("LLM_HTTP_401"), new Error("LLM_HTTP_401"));
    const deps = createDeps({ provider, logger: (entry) => diagnostics.push(entry) });
    const batch = createMessageBatch<ParseMessage>("medory-parse", [message(DOC, 3)]);
    const ctx = createExecutionContext();

    await handleParseBatch(batch, deps, ctx);

    expect(diagnostics).toEqual([{
      document_id: DOC,
      member_id: MEMBER,
      mime_type: "image/jpeg",
      parse_generation: 1,
      stage: "transcription",
      error_code: "LLM_HTTP_401",
      attempt: 3,
    }]);
    expect(JSON.stringify(diagnostics)).not.toContain("secret response body");
  });

  it("PDF 抽取异常记录 pdf-extract 阶段的稳定错误码", async () => {
    await seedProcessing({ mime: "application/pdf", bytes: new TextEncoder().encode("not a PDF") });
    const diagnostics: unknown[] = [];
    const deps = createDeps({ logger: (entry) => diagnostics.push(entry) });
    const batch = createMessageBatch<ParseMessage>("medory-parse", [message(DOC, 3)]);

    await handleParseBatch(batch, deps, createExecutionContext());

    expect(diagnostics).toEqual([expect.objectContaining({
      stage: "pdf-extract",
      error_code: "PDF_EXTRACT_FAILED",
      attempt: 3,
    })]);
  });

  it("索引异常记录 index 阶段的稳定错误码", async () => {
    await seedProcessing();
    const provider = new FakeLLMProvider();
    provider.visionResults.push(validEnvelope);
    const index = createFakeVectorIndex();
    index.upsert = async () => { throw new Error("provider response contains private data"); };
    const diagnostics: unknown[] = [];
    const deps = createDeps({ provider, index, logger: (entry) => diagnostics.push(entry) });
    const batch = createMessageBatch<ParseMessage>("medory-parse", [message(DOC, 3)]);

    await handleParseBatch(batch, deps, createExecutionContext());

    expect(diagnostics).toEqual([expect.objectContaining({
      stage: "index-vector-upsert",
      error_code: "INDEX_VECTOR_UPSERT_FAILED",
      attempt: 3,
    })]);
    expect(JSON.stringify(diagnostics)).not.toContain("private data");
  });

  it("embedding HTTP 错误记录 index-embed 阶段和稳定状态码", async () => {
    await seedProcessing();
    const provider = new FakeLLMProvider();
    provider.visionResults.push(validEnvelope);
    provider.embed = async () => { throw new Error("LLM_HTTP_400"); };
    const diagnostics: unknown[] = [];
    const deps = createDeps({ provider, logger: (entry) => diagnostics.push(entry) });
    const batch = createMessageBatch<ParseMessage>("medory-parse", [message(DOC, 3)]);

    await handleParseBatch(batch, deps, createExecutionContext());

    expect(diagnostics).toEqual([expect.objectContaining({
      stage: "index-embed",
      error_code: "LLM_HTTP_400",
      attempt: 3,
    })]);
  });

  it("旧向量删除异常记录 index-delete 阶段", async () => {
    await seedProcessing();
    await env.DB.prepare(
      "INSERT INTO chunks (id, document_id, member_id, seq, text, char_start, char_end) VALUES (?, ?, ?, ?, ?, ?, ?)"
    ).bind("doc-1:0", DOC, MEMBER, 0, "旧内容", 0, 3).run();
    const provider = new FakeLLMProvider();
    provider.visionResults.push(validEnvelope);
    const index = createFakeVectorIndex();
    index.deleteByIds = async () => { throw new Error("delete response contains private data"); };
    const diagnostics: unknown[] = [];
    const deps = createDeps({ provider, index, logger: (entry) => diagnostics.push(entry) });
    const batch = createMessageBatch<ParseMessage>("medory-parse", [message(DOC, 3)]);

    await handleParseBatch(batch, deps, createExecutionContext());

    expect(diagnostics).toEqual([expect.objectContaining({
      stage: "index-delete",
      error_code: "INDEX_DELETE_FAILED",
      attempt: 3,
    })]);
    expect(JSON.stringify(diagnostics)).not.toContain("private data");
  });

  it("旧 generation 消息只抛 STALE，不访问 R2 或模型", async () => {
    await seedProcessing({ generation: 2 });
    const provider = new FakeLLMProvider();
    const deps = createDeps({ provider });
    // 消息 generation=1，文档已在 generation=2
    const stale: ParseMessage = { document_id: DOC, member_id: MEMBER, user_id: USER, parse_generation: 1 };

    await expect(processDocument(deps, stale)).rejects.toMatchObject({ code: "STALE_QUEUE_MESSAGE" });
    expect(provider.visionCalls).toHaveLength(0);
  });

  it("消息 member_id 与文档不符时 fail closed，不调用模型", async () => {
    await seedProcessing();
    const provider = new FakeLLMProvider();
    const deps = createDeps({ provider });
    const forged: ParseMessage = { document_id: DOC, member_id: "member-B", user_id: USER, parse_generation: 1 };

    await expect(processDocument(deps, forged)).rejects.toMatchObject({ code: "CROSS_MEMBER_MESSAGE" });
    expect(provider.visionCalls).toHaveLength(0);
    // 真实文档（member-1）不被误标 failed
    expect((await statusOf(DOC))?.parse_status).toBe("processing");
  });

  it("CROSS_MEMBER_MESSAGE 经 handler 记录后 ack，且不把真实文档写成 failed", async () => {
    await seedProcessing();
    const deps = createDeps();
    const batch = createMessageBatch<ParseMessage>("medory-parse", [message(DOC, 1, { member_id: "member-B" })]);
    const ctx = createExecutionContext();

    await handleParseBatch(batch, deps, ctx);

    const result = await getQueueResult(batch, ctx);
    expect(result.explicitAcks).toContain("msg-doc-1");
    expect((await statusOf(DOC))?.parse_status).toBe("processing");
  });

  it("同 generation 并发重复投递只有一个 consumer 调用模型", async () => {
    await seedProcessing();
    const provider = new FakeLLMProvider();
    provider.visionResults.push(validEnvelope);
    const deps = createDeps({ provider });
    const current: ParseMessage = { document_id: DOC, member_id: MEMBER, user_id: USER, parse_generation: 1 };

    const first = processDocument(deps, current);
    const second = processDocument(deps, current);
    await expect(second).rejects.toMatchObject({ code: "DUPLICATE_QUEUE_DELIVERY" });
    await first;

    expect(provider.visionCalls).toHaveLength(1);
  });

  it("删除请求赢得终态 CAS 时补偿本次已写向量", async () => {
    await seedProcessing();
    const provider = new FakeLLMProvider();
    provider.visionResults.push(validEnvelope);
    const index: VectorIndex & { vectors: Map<string, unknown> } = createFakeVectorIndex();
    // 在 indexer 完成、finalize CAS 之前，模拟用户删除赢得竞态：置 deletion_requested + 失效 generation
    const deps = createDeps({
      provider,
      index,
      onBeforeFinalize: async () => {
        // 钩子执行点在索引之后：先证明本轮**确实写过**向量。否则末尾的 toEqual([]) 会在
        // 「压根没索引」时真空为真，补偿逻辑（或索引本身）被摘掉都照样绿。
        expect([...index.vectors.keys()].filter((id) => id.startsWith("doc-1:")).length).toBeGreaterThan(0);
        await env.DB.prepare(
          "UPDATE documents SET deletion_requested=1, parse_generation=parse_generation+1 WHERE id=?"
        )
          .bind(DOC)
          .run();
      },
    });
    const current: ParseMessage = { document_id: DOC, member_id: MEMBER, user_id: USER, parse_generation: 1 };

    await expect(processDocument(deps, current)).rejects.toMatchObject({ code: "STALE_QUEUE_MESSAGE" });
    // 本次已写入的向量必须被补偿删除，绝不留孤儿
    expect([...index.vectors.keys()].filter((id) => id.startsWith("doc-1:"))).toEqual([]);
  });

  // ---- 消费端内容校验（P1 修复）：complete 校验后对象仍可能被有效期内 URL 覆盖 ----
  it("对象被替换为相同大小、不同内容：解析前拒绝（R2_HASH_MISMATCH），不调模型不索引", async () => {
    // 声明哈希按原始字节落库；R2 里的对象被换成同大小的篡改内容（模拟覆盖攻击的残留）
    const original = new TextEncoder().encode("原始图片字节!!");
    const tampered = new TextEncoder().encode("篡改图片字节!!");
    await seedProcessing({ bytes: original });
    await env.BUCKET.put(`users/${USER}/members/${MEMBER}/${DOC}.jpg`, tampered);
    const provider = new FakeLLMProvider();
    const index: VectorIndex & { vectors: Map<string, unknown> } = createFakeVectorIndex();
    const deps = createDeps({ provider, index });

    await expect(processDocument(deps, message(DOC, 1).body)).rejects.toMatchObject({
      code: "R2_HASH_MISMATCH",
    });
    expect(provider.visionCalls).toHaveLength(0); // 任何模型调用之前失败
    expect([...index.vectors.keys()]).toEqual([]); // 未索引
  });

  it("对象被替换为超大内容：读 body 前按 size 拒绝（R2_SIZE_MISMATCH），不缓冲不调模型", async () => {
    const original = new TextEncoder().encode("原始图片字节!!");
    await seedProcessing({ bytes: original });
    const huge = new Uint8Array(11 * 1024 * 1024); // 11MB > MAX_FILE_BYTES(10MB)
    await env.BUCKET.put(`users/${USER}/members/${MEMBER}/${DOC}.jpg`, huge);
    const provider = new FakeLLMProvider();
    const deps = createDeps({ provider });

    await expect(processDocument(deps, message(DOC, 1).body)).rejects.toMatchObject({
      code: "R2_SIZE_MISMATCH",
    });
    expect(provider.visionCalls).toHaveLength(0);
  });

  it("对象大小与声明一致且哈希匹配：正常解析（校验不误伤正常链路）", async () => {
    await seedProcessing();
    const provider = new FakeLLMProvider();
    provider.visionResults.push(validEnvelope);
    const deps = createDeps({ provider });

    await processDocument(deps, message(DOC, 1).body);

    expect(provider.visionCalls).toHaveLength(1);
    expect((await statusOf(DOC))?.parse_status).toBe("done");
  });
});
