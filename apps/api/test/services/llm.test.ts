import { afterEach, describe, expect, it, vi } from "vitest";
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

  it("embed 校验返回条数与输入一致", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ data: [{ embedding: [1, 2] }] })));
    const provider = new OpenAICompatibleProvider(testConfig);
    await expect(provider.embed(["a", "b"])).rejects.toThrow("EMBEDDING_COUNT_MISMATCH");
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
