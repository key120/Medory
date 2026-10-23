import { Hono } from "hono";
import type { AppEnv, Env, ParseMessage } from "./types";
import { health } from "./routes/health";
import { auth } from "./routes/auth";
import { members } from "./routes/members";
import { documents } from "./routes/documents";
import { documentEvents } from "./routes/document-events";
import { conversations } from "./routes/conversations";
import { chat } from "./routes/chat";
import { search } from "./routes/search";
import { requireAuth } from "./middleware/require-auth";
import { securityHeaders } from "./middleware/security-headers";
import { handleParseQueue } from "./queue";

// 具名导出，供测试直接 app.request(...)；默认导出是 { fetch, queue } 的 Worker handler。
export const app = new Hono<AppEnv>();

// 全局安全响应头：先于所有路由注册，对每个已生成响应补安全头 + 默认 no-store。
// await next() 之后补头 ⇒ 路由自身显式设的缓存头（缩略图 private）不被覆盖。
app.use("*", securityHeaders());

// 所有 API 挂在 /api 前缀下（同域部署，前端以 /api/* 调用）
app.route("/api/health", health);
app.route("/api/auth", auth);

// 成员相关全部需要登录（requireAuth）；:memberId 子资源再叠加 requireMemberAccess（见 members.ts）
// 注：无尾斜杠的列表/创建路径与子资源路径都要挂 requireAuth，确保二者均过认证。
app.use("/api/members/*", requireAuth);
app.use("/api/members", requireAuth);
app.route("/api/members", members);

// 文档子应用挂在成员之下：requireAuth（上面的 /api/members/* 已覆盖）→
// documents 各路由首层 requireMemberAccess → 需要 :docId 的再叠加 requireDocumentAccess。
// 路径均相对成员（/presign、/、/:docId/complete 等），memberId 由挂载前缀注入。
// SSE 必须先注册：否则 /events 会被 documents 的 /:docId 通配详情路由吞掉（docId="events" → 404）。
app.route("/api/members/:memberId/documents", documentEvents);
app.route("/api/members/:memberId/documents", documents);

// 会话子应用同样挂在成员之下：requireAuth（/api/members/* 已覆盖）→
// conversations 各路由首层 requireMemberAccess → 需要 :conversationId 的再叠加
// requireConversationAccess。路径均相对成员（/、/:conversationId），memberId 由挂载前缀注入。
// 消息 SSE（chat.ts，三段式 /:conversationId/messages）按装配纪律注册在会话 CRUD 之前，
// 与 documentEvents 先于 documents 同一原则：静态子路径绝不落在通配路由之后。
app.route("/api/members/:memberId/conversations", chat);
app.route("/api/members/:memberId/conversations", conversations);

// 元数据搜索：独立前缀 /api/search，与 /api/members 的 :memberId 通配互不重叠。
// 与 members 同一「双保险」写法：根路径与子路径各自覆盖 requireAuth——当前只有
// GET /，但未来若加子路径，通配守卫已经就位，不会出现漏认证的列表式路径。
app.use("/api/search", requireAuth);
app.use("/api/search/*", requireAuth);
app.route("/api/search", search);

// 统一 404：未知 /api 路径返回 JSON `{ error: "NOT_FOUND" }` 而非 Hono 默认纯文本，
// 对 agent/skill 封装（docs/medory-agent-api.md）友好——避免 HTTP 200 的 SPA HTML 吞掉
// 无尾斜杠的 /api，也避免纯文本 404 被客户端误当成功体。
app.notFound((c) => {
  return c.json({ error: "NOT_FOUND" }, 404);
});

// 同一个 Worker 既是 HTTP 入口也是 Queue consumer。app.fetch 本身即合法 handler，
// 不要 .bind(app)（Hono 官方组合示例即 fetch: app.fetch）。route/use 全部装配完毕后再建对象。
const worker = {
  fetch: app.fetch,
  queue: handleParseQueue,
} satisfies ExportedHandler<Env, ParseMessage>;

export default worker;
