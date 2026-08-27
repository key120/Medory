import type { Env } from "../../types";
import type { LLMProvider } from "./types";
import { OpenAICompatibleProvider } from "./openai-compatible";

/** 单个能力（chat/vision/embed）的解析后配置：base URL 已去尾斜杠，apiKey 已完成回落。 */
export interface CapabilityConfig {
  baseUrl: string;
  apiKey: string;
  model: string;
}

/** 三能力配置 + AI Gateway 路由 id。这是模型层配置的唯一收敛点（规格 9.1）。 */
export interface LLMConfig {
  chat: CapabilityConfig;
  vision: CapabilityConfig;
  embed: CapabilityConfig;
  gatewayId: string;
}

/**
 * 从 Env 读取模型层配置：chat/vision/embed 各读对应的 *_GATEWAY_BASE_URL 与可选
 * *_API_KEY；缺专用 key 时回落 LLM_API_KEY。缺公共 key 或 base URL/model 直接抛
 * LLM_CONFIG_MISSING（宁可失败也不发无凭证请求）。业务层不在别处拼 provider URL。
 */
export function readLLMConfig(env: Env): LLMConfig {
  if (!env.LLM_API_KEY || !env.AI_GATEWAY_ID) throw new Error("LLM_CONFIG_MISSING");
  const capability = (baseUrl: string, apiKey: string | undefined, model: string): CapabilityConfig => {
    if (!baseUrl || !model) throw new Error("LLM_CONFIG_MISSING");
    return { baseUrl: baseUrl.replace(/\/$/, ""), apiKey: apiKey || env.LLM_API_KEY, model };
  };
  return {
    chat: capability(env.CHAT_GATEWAY_BASE_URL, env.CHAT_API_KEY, env.CHAT_MODEL),
    vision: capability(env.VISION_GATEWAY_BASE_URL, env.VISION_API_KEY, env.VISION_MODEL),
    embed: capability(env.EMBED_GATEWAY_BASE_URL, env.EMBED_API_KEY, env.EMBED_MODEL),
    gatewayId: env.AI_GATEWAY_ID,
  };
}

/**
 * 唯一生产构造入口。chat/chatStream/vision 走 OpenAI 兼容 Gateway；embed 若模型是
 * @cf/ 前缀（Workers AI，如 bge-m3）则改走 env.AI.run 经 Gateway，并强制
 * truncate_inputs 以满足 512 token 上限（超长以截断降级，不抛错）；否则回落到
 * OpenAI 兼容 embed。两条 embed 路径都校验返回条数与输入一致，否则抛
 * EMBEDDING_COUNT_MISMATCH。流式无独立配置项：chatStream 复用 chat 能力配置。
 */
export function createLLMProvider(env: Env): LLMProvider {
  const external = new OpenAICompatibleProvider(readLLMConfig(env));
  return {
    chat: external.chat.bind(external),
    chatStream: external.chatStream.bind(external),
    vision: external.vision.bind(external),
    embed: env.EMBED_MODEL.startsWith("@cf/")
      ? async (texts) => {
          const result = (await env.AI.run(
            env.EMBED_MODEL as keyof AiModels,
            { text: texts, truncate_inputs: true },
            { gateway: { id: env.AI_GATEWAY_ID, skipCache: true } }
          )) as { data?: number[][] };
          if (!result.data || result.data.length !== texts.length) throw new Error("EMBEDDING_COUNT_MISMATCH");
          return result.data;
        }
      : external.embed.bind(external),
  };
}
