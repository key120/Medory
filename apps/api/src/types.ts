import type { UserPublic } from "@medory/shared";

/** Queue 消息契约：只带服务端已验证过的可信 id。 */
export interface ParseMessage {
  document_id: string;
  member_id: string;
  user_id: string;
  parse_generation: number;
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
