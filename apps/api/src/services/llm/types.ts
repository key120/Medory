// LLM 能力的 provider 无关契约（规格 9.1「模型访问统一收敛点」）。
// 业务层只依赖这三个能力名；具体 provider 通过 createLLMProvider 组装，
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

export interface VisionInput {
  bytes: ArrayBuffer;
  mimeType: string;
  prompt: string;
}

// M2 的 chat 是非流式：只用于后台结构化 JSON。
// M3 面向用户的 SSE 会在不破坏这三个能力名的前提下增加 chatStream，此处不提前实现。
export interface LLMProvider {
  chat(messages: LLMMessage[], options?: ChatOptions): Promise<string>;
  vision(input: VisionInput): Promise<string>;
  embed(texts: string[]): Promise<number[][]>;
}
