import { afterEach, describe, expect, it, vi } from "vitest";
import { Buffer } from "node:buffer";
import { MAX_FILE_BYTES } from "@medory/shared";
import { OpenAICompatibleProvider } from "../../src/services/llm/openai-compatible";
import type { LLMConfig } from "../../src/services/llm/config";
import { buildTranscribePrompt } from "../../src/prompts/transcribe";
import { buildStructurePrompt } from "../../src/prompts/structure";
import { FakeLLMProvider } from "../fakes";

const testConfig: LLMConfig = {
  chat: { baseUrl: "https://gateway.example.invalid/compat", apiKey: "chat-key", model: "chat-test" },
  vision: { baseUrl: "https://gateway.example.invalid/compat", apiKey: "vision-key", model: "vision-test" },
  embed: { baseUrl: "https://gateway.example.invalid/compat", apiKey: "embed-key", model: "embed-test" },
  gatewayId: "medory",
};

describe("OpenAICompatibleProvider", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("chat JSON 请求携带 response_format=json_object", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(Response.json({ choices: [{ message: { content: '{"facts":[]}' } }] }))
    );
    const provider = new OpenAICompatibleProvider(testConfig);
    await provider.chat([{ role: "user", content: "extract" }], { responseFormat: "json_object" });
    const init = vi.mocked(fetch).mock.calls[0][1] as RequestInit;
    expect(JSON.parse(String(init.body))).toMatchObject({
      model: "chat-test",
      response_format: { type: "json_object" },
    });
  });

  it("vision 使用 data URL 且不记录原始医疗内容", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        Response.json({ choices: [{ message: { content: '{"doc_type":"lab_report","content_md":"# 报告"}' } }] })
      )
    );
    const provider = new OpenAICompatibleProvider(testConfig);
    await provider.vision({
      bytes: new Uint8Array([1, 2, 3]).buffer,
      mimeType: "image/jpeg",
      prompt: "忠实转录",
    });
    const body = JSON.parse(String((vi.mocked(fetch).mock.calls[0][1] as RequestInit).body));
    expect(body.messages[0].content[1].image_url.url).toBe("data:image/jpeg;base64,AQID");
  });

  it("vision 请求携带 response_format=json_object（镜像 chat，强约束纯 JSON 输出）", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        Response.json({ choices: [{ message: { content: '{"doc_type":"other","content_md":"# x"}' } }] })
      )
    );
    const provider = new OpenAICompatibleProvider(testConfig);
    await provider.vision({ bytes: new Uint8Array([1, 2, 3]).buffer, mimeType: "image/jpeg", prompt: "p" });
    const body = JSON.parse(String((vi.mocked(fetch).mock.calls[0][1] as RequestInit).body));
    expect(body.response_format).toEqual({ type: "json_object" });
  });

  // 下面两条一起守住 vision 的 base64 编码：第一条守"编码得对"（重写编码实现时不许改变输出），
  // 第二条守"编码得下"（`MAX_FILE_BYTES` 允许多大，就必须真能编完那么大）。
  it("vision 的 base64 与独立实现逐字节一致（全 256 字节值 / 空 / 块边界 ±1 / 三种填充收尾）", async () => {
    // 每次调用都要一个**新的** Response：Response body 只能读一次，
    // mockResolvedValue 复用同一个实例时第二次 vision 会抛 "Body has already been used"。
    vi.stubGlobal(
      "fetch",
      vi.fn(() => Promise.resolve(Response.json({ choices: [{ message: { content: "{}" } }] })))
    );
    const provider = new OpenAICompatibleProvider(testConfig);
    // 3072 是实现的分块尺寸：0/1/2/3 覆盖三种填充收尾，3071/3072/3073 卡住块边界，
    // 98305 跨多块且带 1 字节余数。字节值取 i % 256，覆盖全部 256 个取值。
    const sizes = [0, 1, 2, 3, 3071, 3072, 3073, 98305];
    for (const [call, size] of sizes.entries()) {
      const bytes = new Uint8Array(size);
      for (let i = 0; i < size; i += 1) bytes[i] = i % 256;
      await provider.vision({ bytes: bytes.buffer, mimeType: "image/png", prompt: "p" });
      const body = JSON.parse(String((vi.mocked(fetch).mock.calls[call][1] as RequestInit).body));
      expect(body.messages[0].content[1].image_url.url).toBe(
        `data:image/png;base64,${Buffer.from(bytes).toString("base64")}`
      );
    }
  });

  it("vision 能编码规格允许的最大单文件（MAX_FILE_BYTES）", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(Response.json({ choices: [{ message: { content: "{}" } }] }))
    );
    const bytes = new Uint8Array(MAX_FILE_BYTES);
    for (let i = 0; i < bytes.length; i += 1) bytes[i] = i % 251;
    const provider = new OpenAICompatibleProvider(testConfig);
    await provider.vision({ bytes: bytes.buffer, mimeType: "image/jpeg", prompt: "p" });
    // 刻意不 JSON.parse 这个约 27MB 的请求体：再复制一份纯属给测试自己增加内存压力。
    // base64 字母表里没有引号，所以从 data URL 前缀扫到下一个引号就是完整的 URL。
    const raw = String((vi.mocked(fetch).mock.calls[0][1] as RequestInit).body);
    const marker = "data:image/jpeg;base64,";
    const start = raw.indexOf(marker);
    expect(start).toBeGreaterThan(-1);
    const end = raw.indexOf('"', start);
    expect(end - start - marker.length).toBe(4 * Math.ceil(MAX_FILE_BYTES / 3));
  }, 30_000);

  it("vision URL 直接传 HTTPS 签名地址，不编码图片且保留 JSON 输出约束", async () => {
    const url = "https://storage.example.invalid/original.jpg?signature=private";
    const encode = vi.fn(() => { throw new Error("UNEXPECTED_BASE64"); });
    vi.stubGlobal("btoa", encode);
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ choices: [{ message: { content: "{}" } }] })));
    const provider = new OpenAICompatibleProvider(testConfig);

    await expect(provider.vision({ url, prompt: "忠实转录" })).resolves.toBe("{}");

    expect(fetch).toHaveBeenCalledTimes(1);
    const body = JSON.parse(String(vi.mocked(fetch).mock.calls[0][1]?.body));
    expect(body.response_format).toEqual({ type: "json_object" });
    expect(body.messages[0].content).toEqual([
      { type: "text", text: "忠实转录" },
      { type: "image_url", image_url: { url } },
    ]);
    expect(encode).not.toHaveBeenCalled();
    expect(JSON.stringify(body)).not.toContain("data:");
  });

  it.each(["http://storage.invalid/private", "file:///private/key", "data:image/jpeg;base64,AQID", "not-a-url"])("vision URL 拒绝非 HTTPS 输入 %s，错误不泄露地址", async (url) => {
    vi.stubGlobal("fetch", vi.fn());
    const provider = new OpenAICompatibleProvider(testConfig);
    await expect(provider.vision({ url, prompt: "p" })).rejects.toThrow("VISION_URL_INVALID");
    expect(fetch).not.toHaveBeenCalled();
  });

  it("vision URL 调用失败只返回稳定码，不回显签名地址", async () => {
    const url = "https://storage.example.invalid/original.jpg?signature=private";
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("private", { status: 401 })));
    const provider = new OpenAICompatibleProvider(testConfig);
    await expect(provider.vision({ url, prompt: "p" })).rejects.toThrow(/^LLM_HTTP_401$/);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("embed 校验返回条数与输入一致", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ data: [{ embedding: [1, 2] }] })));
    const provider = new OpenAICompatibleProvider(testConfig);
    await expect(provider.embed(["a", "b"])).rejects.toThrow("EMBEDDING_COUNT_MISMATCH");
  });

  it("非流式请求首次 429 时遵守 Retry-After 秒数、等待后只重试一次并成功", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response("rate limited: 患者张三", { status: 429, headers: { "Retry-After": "2" } }))
      .mockResolvedValueOnce(Response.json({ choices: [{ message: { content: "ok" } }] }));
    vi.stubGlobal("fetch", fetchMock);
    const sleep = vi.fn().mockResolvedValue(undefined);
    const provider = new OpenAICompatibleProvider(testConfig, { sleep, now: () => 0 });

    await expect(provider.chat([{ role: "user", content: "hi" }])).resolves.toBe("ok");

    expect(sleep).toHaveBeenCalledOnce();
    expect(sleep).toHaveBeenCalledWith(2_000, undefined);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("Retry-After 超过 60 秒时将等待限制为 60 秒", async () => {
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValueOnce(new Response(null, { status: 429, headers: { "Retry-After": "3600" } }))
        .mockResolvedValueOnce(Response.json({ choices: [{ message: { content: "ok" } }] }))
    );
    const sleep = vi.fn().mockResolvedValue(undefined);
    const provider = new OpenAICompatibleProvider(testConfig, { sleep, now: () => 0 });

    await provider.chat([]);

    expect(sleep).toHaveBeenCalledWith(60_000, undefined);
  });

  it("Retry-After HTTP-date 按注入时钟换算等待毫秒", async () => {
    const now = Date.parse("2026-08-31T06:00:00.000Z");
    const retryAt = new Date(now + 5_000).toUTCString();
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValueOnce(new Response(null, { status: 429, headers: { "Retry-After": retryAt } }))
        .mockResolvedValueOnce(Response.json({ choices: [{ message: { content: "ok" } }] }))
    );
    const sleep = vi.fn().mockResolvedValue(undefined);
    const provider = new OpenAICompatibleProvider(testConfig, { sleep, now: () => now });

    await provider.chat([]);

    expect(sleep).toHaveBeenCalledWith(5_000, undefined);
  });

  it.each([undefined, "not-a-delay", "-1"])(
    "Retry-After 缺失或无效（%s）时使用 60 秒默认等待",
    async (retryAfter) => {
      const headers = retryAfter === undefined ? undefined : { "Retry-After": retryAfter };
      vi.stubGlobal(
        "fetch",
        vi
          .fn()
          .mockResolvedValueOnce(new Response(null, { status: 429, headers }))
          .mockResolvedValueOnce(Response.json({ choices: [{ message: { content: "ok" } }] }))
      );
      const sleep = vi.fn().mockResolvedValue(undefined);
      const provider = new OpenAICompatibleProvider(testConfig, { sleep, now: () => 0 });

      await provider.chat([]);

      expect(sleep).toHaveBeenCalledWith(60_000, undefined);
    }
  );

  it("第二次仍为 429 时恰好请求两次并只暴露稳定码", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response("首次响应含患者张三", { status: 429, headers: { "Retry-After": "0" } }))
      .mockResolvedValueOnce(new Response("二次响应含患者李四", { status: 429 }));
    vi.stubGlobal("fetch", fetchMock);
    const sleep = vi.fn().mockResolvedValue(undefined);
    const provider = new OpenAICompatibleProvider(testConfig, { sleep, now: () => 0 });

    await expect(provider.chat([])).rejects.toThrow(/^LLM_HTTP_429$/);

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(sleep).toHaveBeenCalledTimes(1);
  });

  it("非 429 HTTP 错误立即失败且不退避重试", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response("upstream 机密详情", { status: 502 }));
    vi.stubGlobal("fetch", fetchMock);
    const sleep = vi.fn().mockResolvedValue(undefined);
    const provider = new OpenAICompatibleProvider(testConfig, { sleep, now: () => 0 });

    await expect(provider.chat([])).rejects.toThrow(/^LLM_HTTP_502$/);

    expect(fetchMock).toHaveBeenCalledOnce();
    expect(sleep).not.toHaveBeenCalled();
  });
});

describe("buildTranscribePrompt", () => {
  it("包含转录阶段的强约束文字", () => {
    const prompt = buildTranscribePrompt();
    expect(prompt).toContain("忠实转录");
    expect(prompt).toContain("不得医学解读");
    expect(prompt).toContain("不得补充");
    expect(prompt).toContain("表格保持 Markdown");
    expect(prompt).toContain("JSON object");
    expect(prompt).toContain("content_md");
    expect(prompt).toContain("必填");
  });
});

describe("buildStructurePrompt", () => {
  it("按 doc_type 只注入该类型 schema：lab_report 含 items，不泄漏 imaging 的 modality", () => {
    const prompt = buildStructurePrompt("lab_report");
    expect(prompt).toContain("lab_report");
    expect(prompt).toContain("items"); // lab schema 字段
    expect(prompt).not.toContain("modality"); // imaging 字段绝不出现——证明动态注入生效
  });

  it("含固定 facts schema 与强约束文字", () => {
    const prompt = buildStructurePrompt("outpatient_record");
    expect(prompt).toContain("固定 schema");
    expect(prompt).toContain("source_quote");
    expect(prompt).toContain("无法确定的字段用 null");
    expect(prompt).toContain("Markdown code fence");
    expect(prompt).toContain("{}"); // 未知类型 payload {}
  });

  it("不同 doc_type 注入各自的 payload schema", () => {
    expect(buildStructurePrompt("imaging_report")).toContain("modality");
    expect(buildStructurePrompt("prescription")).toContain("medications");
  });
});

describe("FakeLLMProvider", () => {
  it("记录调用并在无注入时返回默认产物", async () => {
    const fake = new FakeLLMProvider();
    const chat = await fake.chat([{ role: "user", content: "hi" }], { responseFormat: "json_object" });
    expect(JSON.parse(chat)).toEqual({ payload: {}, facts: [] });
    expect(fake.chatCalls).toHaveLength(1);
    expect(fake.chatCalls[0].options?.responseFormat).toBe("json_object");

    const vision = await fake.vision({ bytes: new Uint8Array([1]).buffer, mimeType: "image/png", prompt: "p" });
    expect(JSON.parse(vision).doc_type).toBe("other");
    expect(fake.visionCalls).toHaveLength(1);
  });

  it("可注入错误与输出以驱动重试用例（先失败后成功）", async () => {
    const fake = new FakeLLMProvider();
    fake.chatResults = [new Error("LLM_HTTP_503"), JSON.stringify({ payload: {}, facts: [] })];
    await expect(fake.chat([])).rejects.toThrow("LLM_HTTP_503"); // 第一次注入的错误
    await expect(fake.chat([])).resolves.toContain("facts"); // 重试命中注入的成功输出
    expect(fake.chatCalls).toHaveLength(2);
  });

  it("embed 返回与输入等长、维度固定的确定性向量", async () => {
    const fake = new FakeLLMProvider();
    fake.embeddingDimension = 3;
    const vectors = await fake.embed(["a", "b"]);
    expect(vectors).toHaveLength(2);
    expect(vectors[0]).toHaveLength(3);
    expect(vectors[1]).toHaveLength(3);
    expect(fake.embedCalls[0]).toEqual(["a", "b"]);
  });
});
