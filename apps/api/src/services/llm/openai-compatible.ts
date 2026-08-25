import type { CapabilityConfig, LLMConfig } from "./config";
import type { ChatOptions, LLMMessage, LLMProvider, VisionInput } from "./types";

/**
 * OpenAI 兼容协议适配层（规格 9.1）：只做协议转换，不读环境、不拼 provider 直连 URL。
 * base URL 固定取 AI Gateway 的 {.../compat} 统一端点；model 用 {provider}/{model} 形式。
 * 安全红线：不得把 API key、图片 base64、完整医疗文本写日志。
 */
export class OpenAICompatibleProvider implements LLMProvider {
  constructor(private readonly config: LLMConfig) {}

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

  async vision(input: VisionInput): Promise<string> {
    const dataUrl = `data:${input.mimeType};base64,${arrayBufferToBase64(input.bytes)}`;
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
            { type: "image_url", image_url: { url: dataUrl } },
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
    const response = await fetch(`${capability.baseUrl}${path}`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${capability.apiKey}`,
        "content-type": "application/json",
      },
      body: JSON.stringify(body),
    });
    if (!response.ok) throw new Error(`LLM_HTTP_${response.status}`);
    return response.json();
  }
}

/** 从 OpenAI chat/completions 响应取 choices[0].message.content；缺失即抛 LLM_RESPONSE_INVALID。 */
function extractMessageContent(data: unknown): string {
  const content = (data as { choices?: Array<{ message?: { content?: unknown } }> })?.choices?.[0]?.message?.content;
  if (typeof content !== "string") throw new Error("LLM_RESPONSE_INVALID");
  return content;
}

/** ArrayBuffer → base64（用于 vision 的 data URL）。btoa 在 Workers 运行时可用。 */
function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}
