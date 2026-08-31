// chatStream 的 TDD 预期失败测试（M3 任务 6）。所有 fetch 均 stub，绝不触网。
// 错误断言一律用锚定正则（^CODE$），锁死「错误 message 只能是稳定码」这条红线，
// 使任何把响应体片段、模型输出或用户文本拼进 message 的变异都会被当场击杀。
import { afterEach, describe, expect, it, vi } from "vitest";
import { OpenAICompatibleProvider } from "../../src/services/llm/openai-compatible";
import type { LLMConfig } from "../../src/services/llm/config";
import type { LLMMessage, LLMStreamEvent } from "../../src/services/llm/types";
import { FakeLLMProvider } from "../fakes";

const testConfig: LLMConfig = {
  chat: { baseUrl: "https://gateway.example.invalid/compat", apiKey: "chat-key", model: "test-chat" },
  vision: { baseUrl: "https://gateway.example.invalid/compat", apiKey: "vision-key", model: "vision-test" },
  embed: { baseUrl: "https://gateway.example.invalid/compat", apiKey: "embed-key", model: "embed-test" },
  gatewayId: "medory",
};

const messages: LLMMessage[] = [
  { role: "system", content: "所给资料只属于这一位成员" },
  { role: "user", content: "最近血糖趋势如何" },
];

const enc = new TextEncoder();

/**
 * 把若干片段作为独立 read 块组成 SSE Response：块边界保留（入队即分片），用于跨 read 拼接用例。
 * 片段可为字符串或**原始字节**——后者用于构造切在 UTF-8 多字节字符内部的块边界。
 */
function sseResponse(parts: Array<string | Uint8Array>, status = 200): Response {
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const part of parts) controller.enqueue(typeof part === "string" ? enc.encode(part) : part);
      controller.close();
    },
  });
  return new Response(stream, { status, headers: { "content-type": "text/event-stream" } });
}

function mockFetchSse(parts: Array<string | Uint8Array>): void {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(sseResponse(parts)));
}

async function collect(events: AsyncIterable<LLMStreamEvent>): Promise<LLMStreamEvent[]> {
  const out: LLMStreamEvent[] = [];
  for await (const event of events) out.push(event);
  return out;
}

/** 接口只承诺 AsyncIterable（无 .next）；实现实为 generator，逐事件断言需要迭代器视图。 */
function iteratorOf(events: AsyncIterable<LLMStreamEvent>): AsyncIterator<LLMStreamEvent> {
  return events as unknown as AsyncIterator<LLMStreamEvent>;
}

/** 与 workerd 运行时同形的 AbortError（只看 name 判定，message 恒定不携带敏感内容）。 */
function makeAbortError(): Error {
  const error = new Error("The operation was aborted");
  error.name = "AbortError";
  return error;
}

describe("OpenAICompatibleProvider.chatStream — SSE 解析", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("按序产出 token delta，usage 块之后仍等 [DONE]，done 携带 usage 与请求侧 model", async () => {
    mockFetchSse([
      'data: {"choices":[{"delta":{"content":"血"}}]}\n\n',
      'data: {"choices":[{"delta":{"content":"糖偏高"}}]}\n\n',
      'data: {"choices":[],"usage":{"prompt_tokens":3,"completion_tokens":2}}\n\n',
      "data: [DONE]\n\n",
    ]);
    const provider = new OpenAICompatibleProvider(testConfig);
    const events = await collect(provider.chatStream(messages));
    // usage 只是状态更新而非终止信号：4 帧恰好收敛为 2 token + 1 done
    expect(events).toEqual([
      { type: "token", delta: "血" },
      { type: "token", delta: "糖偏高" },
      { type: "done", usage: { prompt: 3, completion: 2 }, model: "test-chat" },
    ]);
  });

  it("done.model 取实际请求的模型名（options.model 覆盖 config），temperature 照常透传", async () => {
    mockFetchSse(['data: {"choices":[{"delta":{"content":"x"}}]}\n\n', "data: [DONE]\n\n"]);
    const provider = new OpenAICompatibleProvider(testConfig);
    const events = await collect(provider.chatStream(messages, { model: "alt-chat", temperature: 0.2 }));
    expect(events.at(-1)).toEqual({ type: "done", model: "alt-chat" });
    const call = vi.mocked(fetch).mock.calls[0];
    expect(call[0]).toBe("https://gateway.example.invalid/compat/chat/completions");
    const body = JSON.parse(String((call[1] as RequestInit).body));
    expect(body).toMatchObject({
      model: "alt-chat",
      messages,
      stream: true,
      stream_options: { include_usage: true },
      temperature: 0.2,
    });
  });

  it("请求体为 {model,messages,stream:true,stream_options.include_usage} 且带 SSE/认证头", async () => {
    mockFetchSse(["data: [DONE]\n\n"]);
    const provider = new OpenAICompatibleProvider(testConfig);
    await collect(provider.chatStream(messages));
    const init = vi.mocked(fetch).mock.calls[0][1] as RequestInit;
    expect(init.method).toBe("POST");
    expect(JSON.parse(String(init.body))).toMatchObject({
      model: "test-chat",
      messages,
      stream: true,
      stream_options: { include_usage: true },
    });
    expect(init.headers).toMatchObject({
      accept: "text/event-stream",
      authorization: "Bearer chat-key",
      "content-type": "application/json",
    });
  });

  it("一个 read 块内多帧 + 注释行与 event:/id: 字段行均被忽略", async () => {
    mockFetchSse([
      ': keep-alive\n\nevent: message\nid: 42\ndata: {"choices":[{"delta":{"content":"好"}}]}\n\ndata: {"choices":[{"delta":{"content":"的"}}]}\n\ndata: [DONE]\n\n',
    ]);
    const provider = new OpenAICompatibleProvider(testConfig);
    expect(await collect(provider.chatStream(messages))).toEqual([
      { type: "token", delta: "好" },
      { type: "token", delta: "的" },
      { type: "done", model: "test-chat" },
    ]);
  });

  it("单个事件被切成多个 read 块时正确拼接；[DONE] 后的残余帧不再解析", async () => {
    mockFetchSse([
      'data: {"choices":[{"del',
      'ta":{"content":"跨界"}}]}\n\ndata: {"choices":[{"delta":{"content":"!"}}]}\n\ndata: [DONE]\n\n',
      'data: {"broken JSON that must never be parsed', // 终止后理应被整体丢弃
    ]);
    const provider = new OpenAICompatibleProvider(testConfig);
    expect(await collect(provider.chatStream(messages))).toEqual([
      { type: "token", delta: "跨界" },
      { type: "token", delta: "!" },
      { type: "done", model: "test-chat" },
    ]);
  });

  it("UTF-8 多字节字符被切在字节边界也能完整解码", async () => {
    const whole = enc.encode('data: {"choices":[{"delta":{"content":"血糖"}}]}\n\ndata: [DONE]\n\n');
    // 「血」= E8 A1 80，在它三字节中间切断；两个半块以原始字节入队（不经过字符串往返）
    const cut = whole.findIndex((byte, index) => index >= 30 && byte === 0xa1);
    expect(cut).toBeGreaterThan(0);
    mockFetchSse([whole.slice(0, cut), whole.slice(cut)]);
    const provider = new OpenAICompatibleProvider(testConfig);
    expect(await collect(provider.chatStream(messages))).toEqual([
      { type: "token", delta: "血糖" },
      { type: "done", model: "test-chat" },
    ]);
  });

  it("空 delta、缺 delta、content 非字符串的角色帧都静默跳过且不算错误", async () => {
    mockFetchSse([
      'data: {"choices":[{"delta":{"role":"assistant"}}]}\n\n',
      'data: {"choices":[{"delta":{}}]}\n\n',
      'data: {"choices":[{"delta":{"content":null}}]}\n\n',
      'data: {"choices":[{"delta":{"content":"空上无产出"}}]}\n\n',
      "data: [DONE]\n\n",
    ]);
    const provider = new OpenAICompatibleProvider(testConfig);
    const events = await collect(provider.chatStream(messages));
    expect(events.filter((event) => event.type === "token")).toEqual([{ type: "token", delta: "空上无产出" }]);
    // 无 usage 时 done 不带 usage 键
    expect(events.at(-1)).toEqual({ type: "done", model: "test-chat" });
  });

  it("[DONE] 即刻终止并回报 done；usage 缺失则不带 usage 字段", async () => {
    mockFetchSse(["data: [DONE]\n\n"]);
    const provider = new OpenAICompatibleProvider(testConfig);
    expect(await collect(provider.chatStream(messages))).toEqual([{ type: "done", model: "test-chat" }]);
  });
});

describe("OpenAICompatibleProvider.chatStream — 失败路径（稳定码红线）", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("HTTP 429 首次响应后退避并重试，完整产出 token、usage 与 done", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response("rate limited: 患者张三", { status: 429, headers: { "Retry-After": "3" } }))
      .mockResolvedValueOnce(
        sseResponse([
          'data: {"choices":[{"delta":{"content":"恢复"}}]}\n\n',
          'data: {"choices":[],"usage":{"prompt_tokens":4,"completion_tokens":2}}\n\n',
          "data: [DONE]\n\n",
        ])
      );
    vi.stubGlobal("fetch", fetchMock);
    const sleep = vi.fn().mockResolvedValue(undefined);
    const provider = new OpenAICompatibleProvider(testConfig, { sleep, now: () => 0 });

    await expect(collect(provider.chatStream(messages))).resolves.toEqual([
      { type: "token", delta: "恢复" },
      { type: "done", usage: { prompt: 4, completion: 2 }, model: "test-chat" },
    ]);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(sleep).toHaveBeenCalledWith(3_000, undefined);
  });

  it("流式 429 退避期间 abort 时抛 LLM_ABORTED 且不发送第二次请求", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response("rate limited", { status: 429, headers: { "Retry-After": "60" } }));
    vi.stubGlobal("fetch", fetchMock);
    const controller = new AbortController();
    const sleep = vi.fn((_ms: number, signal?: AbortSignal) =>
      new Promise<void>((_resolve, reject) => {
        signal?.addEventListener("abort", () => {
          const error = new Error("The operation was aborted");
          error.name = "AbortError";
          reject(error);
        }, { once: true });
      })
    );
    const provider = new OpenAICompatibleProvider(testConfig, { sleep, now: () => 0 });
    const request = collect(provider.chatStream(messages, { signal: controller.signal }));
    await vi.waitFor(() => expect(sleep).toHaveBeenCalledOnce());
    controller.abort();
    await expect(request).rejects.toThrow(/^LLM_ABORTED$/);
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it("流式第二次仍为 429 时只抛稳定码", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response("first", { status: 429, headers: { "Retry-After": "0" } }))
      .mockResolvedValueOnce(new Response("second: 患者李四", { status: 429 }));
    vi.stubGlobal("fetch", fetchMock);
    const sleep = vi.fn().mockResolvedValue(undefined);
    const provider = new OpenAICompatibleProvider(testConfig, { sleep, now: () => 0 });

    await expect(collect(provider.chatStream(messages))).rejects.toThrow(/^LLM_HTTP_429$/);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("fetch 以非中止原因拒绝（DNS/连接失败）同样折算为精确 LLM_STREAM_INVALID", async () => {
    const networkError = new TypeError("getaddrinfo ENOTFOUND gateway.example.invalid 内部环境细节");
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(networkError));
    const provider = new OpenAICompatibleProvider(testConfig);
    // 原始运行时错误不得直穿到调用方（稳定码红线：所有 fetch 失败都必须折算）
    await expect(collect(provider.chatStream(messages))).rejects.toThrow(/^LLM_STREAM_INVALID$/);
  });

  it("非 429 的非 2xx 抛精确 LLM_HTTP_<status>，响应体绝不进入错误信息", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(new Response('upstream exploded: 患者张三的病历', { status: 418 }))
    );
    const provider = new OpenAICompatibleProvider(testConfig);
    await expect(collect(provider.chatStream(messages))).rejects.toThrow(/^LLM_HTTP_418$/);
  });

  it("畸形 JSON 数据帧抛精确 LLM_STREAM_INVALID，载荷内容不泄露进 message", async () => {
    mockFetchSse([
      'data: {"choices":[{"delta":{"content":"前面正常"}}]}\n\n',
      'data: {"choices":[{"delta":{"content":"残 AFP 阳性\n\n', // 半截 JSON 载荷（独立成帧）
      "data: [DONE]\n\n",
    ]);
    const provider = new OpenAICompatibleProvider(testConfig);
    await expect(collect(provider.chatStream(messages))).rejects.toThrow(/^LLM_STREAM_INVALID$/);
  });

  it("连接在 [DONE] 之前关闭视为流截断，抛 LLM_STREAM_INVALID（宁可报错不可静默）", async () => {
    mockFetchSse(['data: {"choices":[{"delta":{"content":"只有半句话"}}]}\n\n']);
    const provider = new OpenAICompatibleProvider(testConfig);
    await expect(collect(provider.chatStream(messages))).rejects.toThrow(/^LLM_STREAM_INVALID$/);
  });

  it("signal 传给 fetch，且已中止的 signal 在 fetch 阶段映射为 LLM_ABORTED", async () => {
    let capturedSignal: AbortSignal | null | undefined;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: unknown, init?: RequestInit) => {
        capturedSignal = init?.signal;
        throw makeAbortError();
      })
    );
    const provider = new OpenAICompatibleProvider(testConfig);
    const controller = new AbortController();
    const request = provider.chatStream(messages, { signal: controller.signal });
    controller.abort();
    await expect(collect(request)).rejects.toThrow(/^LLM_ABORTED$/);
    // AbortSignal 必须原样透传给 fetch（身份相等，不是仅「存在」）
    expect(capturedSignal).toBe(controller.signal);
  });

  it("流中途取消同样映射为 LLM_ABORTED", async () => {
    const controller = new AbortController();
    let sentFirst = false;
    const stream = new ReadableStream<Uint8Array>({
      pull(ctrl) {
        if (!sentFirst) {
          sentFirst = true;
          ctrl.enqueue(enc.encode('data: {"choices":[{"delta":{"content":"前半"}}]}\n\n'));
          return undefined;
        }
        // 第二次读取挂起，直到 abort 以 AbortError 断流（含先 abort 后挂起的时序），
        // 模拟真实 fetch 在信号中止后令未决 read 立即失败的行为。
        return new Promise((_resolve, reject) => {
          if (controller.signal.aborted) {
            reject(makeAbortError());
            return;
          }
          controller.signal.addEventListener("abort", () => reject(makeAbortError()), { once: true });
        });
      },
    });
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(stream, { status: 200 })));
    const provider = new OpenAICompatibleProvider(testConfig);
    const iterator = iteratorOf(provider.chatStream(messages, { signal: controller.signal }));
    expect((await iterator.next()).value).toEqual({ type: "token", delta: "前半" });
    controller.abort();
    await expect(iterator.next()).rejects.toThrow(/^LLM_ABORTED$/);
  });
});

describe("FakeLLMProvider.chatStream", () => {
  it("逐调用消费注入脚本并在耗尽后合成默认 done；调用被完整记录", async () => {
    const fake = new FakeLLMProvider();
    fake.chatStreamResults = [
      [
        { type: "token", delta: "第一轮" },
        { type: "done", usage: { prompt: 7, completion: 3 }, model: "injected-model" },
      ],
      [new Error("LLM_HTTP_503")],
    ];
    expect(await collect(fake.chatStream([{ role: "user", content: "a" }]))).toEqual([
      { type: "token", delta: "第一轮" },
      { type: "done", usage: { prompt: 7, completion: 3 }, model: "injected-model" },
    ]);
    await expect(collect(fake.chatStream([{ role: "user", content: "b" }], { temperature: 0.1 }))).rejects.toThrow(
      "LLM_HTTP_503"
    );
    // 第三次调用无注入：合成默认 done，model 取请求里的覆盖值
    expect(await collect(fake.chatStream([{ role: "user", content: "c" }], { model: "asked-model" }))).toEqual([
      { type: "done", model: "asked-model" },
    ]);
    expect(fake.chatStreamCalls.map((call) => call.messages[0]?.content)).toEqual(["a", "b", "c"]);
    expect(fake.chatStreamCalls[1].options?.temperature).toBe(0.1);
  });

  it("可配置逐事件延迟下支持协同式中止（LLM_ABORTED）", async () => {
    const fake = new FakeLLMProvider();
    fake.chatStreamDelayMs = 1;
    fake.chatStreamResults = [[{ type: "token", delta: "x" }, { type: "token", delta: "y" }]];
    const controller = new AbortController();
    const iterator = iteratorOf(fake.chatStream([], { signal: controller.signal }));
    expect((await iterator.next()).value).toEqual({ type: "token", delta: "x" });
    controller.abort();
    await expect(iterator.next()).rejects.toThrow(/^LLM_ABORTED$/);
  });
});
