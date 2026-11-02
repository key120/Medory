// LLM 能力的 provider 无关契约（规格 9.1「模型访问统一收敛点」）。
// 业务层只依赖这四个能力名；具体 provider 通过 createLLMProvider 组装，
// 单测注入 FakeLLMProvider，绝不直连真实模型。

export interface LLMMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

export interface ChatOptions {
  model?: string;
  responseFormat?: "text" | "json_object";
  temperature?: number;
}

export type VisionInput = { prompt: string } & (
  | { bytes: ArrayBuffer; mimeType: string; url?: never }
  | { url: string; bytes?: never; mimeType?: never }
);

/** chatStream 的选项：在 ChatOptions 基础上仅追加 AbortSignal（流式响应可被消费方随时取消）。 */
export interface ChatStreamOptions extends ChatOptions {
  signal?: AbortSignal;
}

/**
 * chatStream 的增量事件：token 为逐段正文增量；done 终止本轮，model 是实际请求的
 * 模型名（options?.model ?? 配置值，不从响应推断），usage 仅在 provider 回传了
 * 数字型 prompt/completion token 数时出现。usage 也可能在 done 之前到达（视为状态更新）。
 */
export type LLMStreamEvent =
  | { type: "token"; delta: string }
  | { type: "done"; usage?: { prompt: number; completion: number }; model?: string };

export interface LLMProvider {
  chat(messages: LLMMessage[], options?: ChatOptions): Promise<string>;
  /**
   * M3 面向用户的增量流式问答（OpenAI 兼容 SSE 解析）。错误契约：只抛稳定码——
   * 取消映射 LLM_ABORTED、非 2xx 映射 LLM_HTTP_<status>、畸形载荷或截断映射
   * LLM_STREAM_INVALID；错误信息绝不包含响应体片段、模型输出或患者文本。
   */
  chatStream(messages: LLMMessage[], options?: ChatStreamOptions): AsyncIterable<LLMStreamEvent>;
  vision(input: VisionInput): Promise<string>;
  embed(texts: string[]): Promise<number[][]>;
}
