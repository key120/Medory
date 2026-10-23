import type { UserPublic } from "@medory/shared";
import type { VectorIndex } from "./services/vector-index";
import type { LLMProvider } from "./services/llm/types";

/** Cloudflare Rate Limiting binding（miniflare 3 / workers-types 平台类型）。 */
export interface RateLimit {
  limit(options: { key: string }): Promise<{ success: boolean }>;
}

/** Queue 消息契约：只带服务端已验证过的可信 id。 */
export interface ParseMessage {
  document_id: string;
  member_id: string;
  user_id: string;
  parse_generation: number;
}

/**
 * POST /:conversationId/messages 问答主链路的可注入依赖（brief 步骤 5）。
 * 生产装配走 createChatRouteDeps(env)；测试注入 fake provider/index 与可控 clock。
 * db/index/provider/clock 四者同层给出，路由与编排不得绕开它直连 env 其他绑定。
 */
export interface ChatRouteDeps {
  db: D1Database;
  index: VectorIndex;
  provider: LLMProvider;
  /** created_at / updated_at 的时间源；生产为 Date.now，测试固定或推进时钟。 */
  clock: () => number;
}

/** Worker 运行时绑定。业务代码只通过 Env 访问基础设施。 */
export interface Env {
  DB: D1Database;
  BUCKET: R2Bucket;
  VECTORIZE: VectorizeIndex;
  PARSE_QUEUE: Queue<ParseMessage>;
  AI: Ai;

  JWT_SECRET: string;

  /**
   * 运行环境。SSE 的 `once=1` 单次快照开关只在 "test" 下生效——不以 query 自身作为
   * 测试开关，防生产用户绕过流式行为。
   */
  ENVIRONMENT: "test" | "development" | "production";

  // R2 S3 API（presign 专用；R2 binding 本身无法签发 presigned URL）
  R2_ACCOUNT_ID: string;
  R2_BUCKET_NAME: string;
  R2_ACCESS_KEY_ID: string;
  R2_SECRET_ACCESS_KEY: string;

  // 模型层（规格 9.1「配置单一收敛点」）
  CHAT_GATEWAY_BASE_URL: string;
  VISION_GATEWAY_BASE_URL: string;
  EMBED_GATEWAY_BASE_URL: string;
  AI_GATEWAY_ID: string;
  CHAT_MODEL: string;
  VISION_MODEL: string;
  EMBED_MODEL: string;
  LLM_API_KEY: string;
  CHAT_API_KEY?: string;
  VISION_API_KEY?: string;
  EMBED_API_KEY?: string;

  /**
   * 会话问答路由的依赖注入点：生产为 undefined（路由用 createChatRouteDeps 自组装），
   * 测试通过 Object.assign(env, { CHAT_ROUTE_DEPS }) 覆盖为 fake——与既有 VECTORIZE
   * 绑定覆盖同一手法。绝不读取 body/query 之类的不可信来源构造依赖。
   */
  CHAT_ROUTE_DEPS?: ChatRouteDeps;

  /**
   * Rate Limiting binding（生产 wrangler.toml 配 [[ratelimits]]）。
   * 可选：测试环境默认不配 → 限流 fail-open（不拦测试请求）；
   * 要测限流分支就 Object.assign 注入 fake，与 CHAT_ROUTE_DEPS 同模式。
   * 绝不对不存在的 limiter 抛错——宁可放行也不让未配 binding 拖垮生产启动。
   */
  RATE_LIMITER?: RateLimit;
}

/** Hono context 变量：由中间件写入，下游只读取。 */
export interface AppVariables {
  userId: string;         // requireAuth 写入（来自 JWT sub）
  user: UserPublic;       // requireAuth 写入
  memberId: string;       // requireMemberAccess 写入（禁止从 body/query 取）
  docId: string;          // requireDocumentAccess 写入（同样禁止从 body/query 取）
  conversationId: string; // requireConversationAccess 写入（同样禁止从 body/query 取）
}

/** 全项目统一的 Hono 泛型参数 */
export type AppEnv = { Bindings: Env; Variables: AppVariables };
