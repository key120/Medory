import type { CapabilityConfig, LLMConfig } from "./config";
import type { ChatOptions, ChatStreamOptions, LLMMessage, LLMProvider, LLMStreamEvent, VisionInput } from "./types";

/** OpenAI 流式 chunk 中本协议层关心的字段（其余字段一律不读，防御性 unknown）。 */
type StreamChunk = {
  choices?: Array<{ delta?: { content?: unknown } }>;
  usage?: { prompt_tokens?: unknown; completion_tokens?: unknown };
};

export interface OpenAICompatibleRuntime {
  sleep: (ms: number, signal?: AbortSignal) => Promise<void>;
  now: () => number;
}

const DEFAULT_RETRY_AFTER_MS = 60_000;
// Provider 层只补一次退避；parser/Queue 仍有各自的重试语义，不能在这里再叠加指数重试次数，
// 否则一个 429 会被多个层级放大成请求风暴。Retry-After 是上游窗口的等待提示，
// 但 Queue consumer 会在等待期间持有解析租约，因此 retryAfterMs 还要限制最大等待时间。
const MAX_HTTP_ATTEMPTS = 2;
// vision 的 base64 分块尺寸（字节）。必须是 3 的倍数，理由见 arrayBufferToBase64。
// 同时它也是一次 String.fromCharCode 展开的实参个数，取 3072 远低于 V8 的实参上限。
const BASE64_CHUNK_BYTES = 3072;

const defaultRuntime: OpenAICompatibleRuntime = {
  sleep: (ms, signal) =>
    new Promise<void>((resolve, reject) => {
      const abortError = () => {
        const error = new Error("The operation was aborted");
        error.name = "AbortError";
        return error;
      };
      if (signal?.aborted) {
        reject(abortError());
        return;
      }
      const onAbort = () => {
        clearTimeout(timer);
        reject(abortError());
      };
      const timer = setTimeout(() => {
        signal?.removeEventListener("abort", onAbort);
        resolve();
      }, ms);
      signal?.addEventListener("abort", onAbort, { once: true });
    }),
  now: () => Date.now(),
};

function retryAfterMs(response: Response, now: number): number {
  const value = response.headers.get("Retry-After");
  if (!value) return DEFAULT_RETRY_AFTER_MS;
  const seconds = Number(value);
  if (Number.isFinite(seconds)) return Math.min(DEFAULT_RETRY_AFTER_MS, seconds >= 0 ? seconds * 1_000 : DEFAULT_RETRY_AFTER_MS);
  const date = Date.parse(value);
  if (Number.isFinite(date)) return Math.min(DEFAULT_RETRY_AFTER_MS, Math.max(0, date - now));
  return DEFAULT_RETRY_AFTER_MS;
}

/**
 * OpenAI 兼容协议适配层（规格 9.1）：只做协议转换，不读环境、不拼 provider 直连 URL。
 * base URL 固定取 AI Gateway 的 {.../compat} 统一端点；model 用 {provider}/{model} 形式。
 * 安全红线：不得把 API key、图片 base64、完整医疗文本写日志；错误信息只能是稳定码。
 */
export class OpenAICompatibleProvider implements LLMProvider {
  constructor(
    private readonly config: LLMConfig,
    private readonly runtime: OpenAICompatibleRuntime = defaultRuntime
  ) {}

  async chat(messages: LLMMessage[], options?: ChatOptions): Promise<string> {
    const body: Record<string, unknown> = {
      model: options?.model ?? this.config.chat.model,
      messages,
    };
    if (options?.responseFormat) body.response_format = { type: options.responseFormat };
    if (options?.temperature !== undefined) body.temperature = options.temperature;
    const data = await this.post(this.config.chat, "/chat/completions", body);
    return extractMessageContent(data);
  }

  /**
   * 增量流式 chat：POST stream=true + include_usage 到 chat 能力端点，解析 OpenAI 兼容 SSE。
   * 缓冲到空行事件边界；忽略 keep-alive 注释、event:/id: 等字段行与空 delta；
   * usage 块只更新状态、仍等 [DONE] 终止；[DONE] 后残余帧不再解析。
   * 错误契约（稳定码红线）：取消 → LLM_ABORTED；非 2xx → LLM_HTTP_<status>；
   * 畸形载荷 / [DONE] 前断流 / 其余链路失败 → LLM_STREAM_INVALID。
   * 绝不把响应体片段、模型输出或用户文本写进错误信息，也不产生任何日志。
   */
  async *chatStream(messages: LLMMessage[], options?: ChatStreamOptions): AsyncIterable<LLMStreamEvent> {
    const model = options?.model ?? this.config.chat.model;
    const body: Record<string, unknown> = {
      model,
      messages,
      stream: true,
      stream_options: { include_usage: true },
    };
    if (options?.responseFormat) body.response_format = { type: options.responseFormat };
    if (options?.temperature !== undefined) body.temperature = options.temperature;

    const response = await this.openEventStream(this.config.chat, "/chat/completions", body, options?.signal);
    if (!response.body) throw new Error("LLM_STREAM_INVALID");

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    let usage: { prompt: number; completion: number } | undefined;
    const emitDone = (): LLMStreamEvent => ({ type: "done", ...(usage ? { usage } : {}), model });

    // 单个完整 SSE 帧 → token 增量事件；返回是否遇到终止帧 [DONE]。
    // 多个 data 行按 SSE 规范以 \n 连接成载荷；空 data 心跳与纯注释/字段帧静默忽略。
    const consumeFrame = function* (frame: string): Generator<LLMStreamEvent, boolean> {
      const dataLines: string[] = [];
      for (const line of frame.split("\n")) {
        if (line.startsWith(":")) continue; // keep-alive 注释
        if (!line.startsWith("data:")) continue; // event:/id:/retry: 等字段行
        const value = line.slice("data:".length);
        dataLines.push(value.startsWith(" ") ? value.slice(1) : value);
      }
      if (dataLines.length === 0) return false;
      const payload = dataLines.join("\n");
      if (payload.trim().length === 0) return false;
      if (payload === "[DONE]") return true;

      let chunk: unknown;
      try {
        chunk = JSON.parse(payload);
      } catch {
        throw new Error("LLM_STREAM_INVALID");
      }
      if (typeof chunk !== "object" || chunk === null) throw new Error("LLM_STREAM_INVALID");
      const parsed = chunk as StreamChunk;
      for (const choice of parsed.choices ?? []) {
        const delta = choice?.delta?.content;
        // 空 delta（缺失或 content 非字符串）不算错误，静默跳过
        if (typeof delta === "string" && delta.length > 0) yield { type: "token", delta };
      }
      if (typeof parsed.usage?.prompt_tokens === "number" && typeof parsed.usage?.completion_tokens === "number") {
        usage = { prompt: parsed.usage.prompt_tokens, completion: parsed.usage.completion_tokens };
      }
      return false;
    };

    try {
      let terminated = false;
      while (!terminated) {
        const { done, value } = await reader.read();
        if (value && value.byteLength > 0) {
          // 每轮整段归一化 CRLF：跨 read 边界拆开的 \r\n 序列也能被合并
          buffer += decoder.decode(value, { stream: true });
          buffer = buffer.replace(/\r\n/g, "\n");
          for (;;) {
            const boundary = buffer.indexOf("\n\n");
            if (boundary === -1) break;
            terminated = yield* consumeFrame(buffer.slice(0, boundary));
            buffer = buffer.slice(boundary + 2);
            if (terminated) break;
          }
        }
        if (done) break;
      }
      if (!terminated) {
        // 流自然收尾：冲刷解码器，并容忍缺失结尾空行的最后一帧
        buffer += decoder.decode();
        buffer = buffer.replace(/\r\n/g, "\n");
        if (buffer.length > 0) terminated = yield* consumeFrame(buffer);
      }
      // [DONE] 前连接关闭 = 截断：宁可报错也不静默当作完整回答
      if (!terminated) throw new Error("LLM_STREAM_INVALID");
      yield emitDone();
    } catch (error) {
      // 取消统一映射 LLM_ABORTED；其余 fetch/read/载荷失败一律折算为唯一稳定码
      // LLM_STREAM_INVALID——该分支绝不可能携带响应体内容，红线由此由构造保证。
      if (isAbortError(error)) throw new Error("LLM_ABORTED");
      throw new Error("LLM_STREAM_INVALID");
    } finally {
      void reader.cancel().catch(() => {});
    }
  }

  async vision(input: VisionInput): Promise<string> {
    let imageUrl: string;
    if (input.url !== undefined) {
      // URL 由服务端校验原件后签发；不编码图片，也不把短期凭证带进错误信息。
      try {
        if (new URL(input.url).protocol !== "https:") throw new Error();
      } catch {
        throw new Error("VISION_URL_INVALID");
      }
      imageUrl = input.url;
    } else {
      imageUrl = `data:${input.mimeType};base64,${arrayBufferToBase64(input.bytes)}`;
    }
    const body = {
      model: this.config.vision.model,
      // 与 chat 一致：协议层强约束纯 JSON 输出。仅靠 prompt 文字要求时，视觉模型
      // 常把 JSON 包在 code fence 或加解释文字，导致下游 JSON.parse 失败。
      response_format: { type: "json_object" },
      messages: [
        {
          role: "user",
          content: [
            { type: "text", text: input.prompt },
            { type: "image_url", image_url: { url: imageUrl } },
          ],
        },
      ],
    };
    const data = await this.post(this.config.vision, "/chat/completions", body);
    return extractMessageContent(data);
  }

  async embed(texts: string[]): Promise<number[][]> {
    const data = (await this.post(this.config.embed, "/embeddings", {
      model: this.config.embed.model,
      input: texts,
    })) as { data?: Array<{ embedding: number[] }> };
    if (!data.data || data.data.length !== texts.length) throw new Error("EMBEDDING_COUNT_MISMATCH");
    return data.data.map((item) => item.embedding);
  }

  private async post(capability: CapabilityConfig, path: string, body: unknown): Promise<unknown> {
    for (let attempt = 0; attempt < MAX_HTTP_ATTEMPTS; attempt += 1) {
      const response = await fetch(`${capability.baseUrl}${path}`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${capability.apiKey}`,
          "content-type": "application/json",
        },
        body: JSON.stringify(body),
      });
      if (response.ok) return response.json();
      if (response.status !== 429 || attempt + 1 === MAX_HTTP_ATTEMPTS) {
        throw new Error(`LLM_HTTP_${response.status}`);
      }
      await this.runtime.sleep(retryAfterMs(response, this.runtime.now()), undefined);
    }
    throw new Error("LLM_HTTP_429");
  }

  /**
   * 打开一个 SSE 响应（供 chatStream 使用）：与 post 同样的认证头，另带
   * Accept: text/event-stream，并把 AbortSignal 透传给 fetch。
   * 错误在此处全部收敛为稳定码：取消 → LLM_ABORTED；非 2xx → LLM_HTTP_<status>
   * （只读状态码，不消费响应体）；其余 fetch 失败（DNS/连接等运行时错误）→
   * LLM_STREAM_INVALID——必须在 await 的原地折算，因为调用点位于 chatStream
   * 方法级 try/catch 之前，原始错误一旦外抛即绕过稳定码边界。
   */
  private async openEventStream(
    capability: CapabilityConfig,
    path: string,
    body: unknown,
    signal?: AbortSignal
  ): Promise<Response> {
    try {
      for (let attempt = 0; attempt < MAX_HTTP_ATTEMPTS; attempt += 1) {
        const response = await fetch(`${capability.baseUrl}${path}`, {
          method: "POST",
          headers: {
            accept: "text/event-stream",
            authorization: `Bearer ${capability.apiKey}`,
            "content-type": "application/json",
          },
          body: JSON.stringify(body),
          signal,
        });
        if (response.ok) return response;
        if (response.status !== 429 || attempt + 1 === MAX_HTTP_ATTEMPTS) {
          throw new Error(`LLM_HTTP_${response.status}`);
        }
        await this.runtime.sleep(retryAfterMs(response, this.runtime.now()), signal);
      }
    } catch (error) {
      if (isAbortError(error)) throw new Error("LLM_ABORTED");
      if (error instanceof Error && /^LLM_HTTP_[0-9]{3}$/.test(error.message)) throw error;
      throw new Error("LLM_STREAM_INVALID");
    }
    throw new Error("LLM_HTTP_429");
  }
}

/** 从 OpenAI chat/completions 响应取 choices[0].message.content；缺失即抛 LLM_RESPONSE_INVALID。 */
function extractMessageContent(data: unknown): string {
  const content = (data as { choices?: Array<{ message?: { content?: unknown } }> })?.choices?.[0]?.message?.content;
  if (typeof content !== "string") throw new Error("LLM_RESPONSE_INVALID");
  return content;
}

/** 判定请求取消：workerd 以 name === "AbortError" 标识（DOMException 或普通 Error 皆有可能）。 */
function isAbortError(error: unknown): boolean {
  return typeof error === "object" && error !== null && (error as { name?: unknown }).name === "AbortError";
}

/**
 * ArrayBuffer → base64（用于 vision 的 data URL）。btoa 在 Workers 运行时可用。
 *
 * 逐 3072 字节分块 btoa 再拼接。**块大小必须是 3 的倍数**：base64 以 3 字节为一组独立
 * 编码、只在整个输入的末尾补 `=`，所以除末块外都对齐到 3 的倍数时，分块结果与整体编码
 * 逐字节相同（用例覆盖了空/1/2/3 字节与块边界 ±1）。
 *
 * **绝不要改回逐字节 `binary += String.fromCharCode(byte)`**：那种写法每拼一次就在 V8 里
 * 挂一个 rope 节点，实测堆峰值约为输入的 33 倍（2.2MB→73.9MB，4.0MB→131.7MB），而
 * Workers isolate 只有 128MB ⇒ 一张 4MB 图片单独就能把 Queue consumer 的 isolate 打死，
 * 并发 3 份 2.5MB 的更是必爆。而 OOM 不是可 catch 的异常：consumer 在 claim CAS 之后被
 * 杀，`markFailed`/`markForRetry` 都跑不到，文档行永久停在 processing 且用户侧无恢复路径
 * （2026-09-04 线上真实发生过，6 份 2.3–4.2MB 的 jpg 全部卡死）。
 * 也不要图省事写成一次性 `String.fromCharCode(...bytes)`：实参个数等于字节数，`MAX_FILE_BYTES`
 * 尺寸的文件会直接 `RangeError: Maximum call stack size exceeded`（有用例钉住）。
 */
function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  const parts: string[] = [];
  for (let offset = 0; offset < bytes.length; offset += BASE64_CHUNK_BYTES) {
    parts.push(btoa(String.fromCharCode(...bytes.subarray(offset, offset + BASE64_CHUNK_BYTES))));
  }
  return parts.join("");
}
