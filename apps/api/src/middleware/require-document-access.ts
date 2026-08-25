import type { MiddlewareHandler } from "hono";
import type { AppEnv } from "../types";

// 第 3 道隔离防线：docId 只能来自 URL 参数，且必须同时属于当前 memberId + userId。
// memberId 来自 requireMemberAccess 写入的可信上下文，userId 来自 requireAuth。
// 不属于或不存在一律 404（不泄露"存在但无权"），并把可信 docId 写入 context。
export const requireDocumentAccess: MiddlewareHandler<AppEnv> = async (c, next) => {
  const memberId = c.get("memberId");
  const docId = c.req.param("docId");
  if (!docId) return c.json({ error: "NOT_FOUND" }, 404);

  const row = await c.env.DB.prepare(
    "SELECT id FROM documents WHERE id = ? AND member_id = ? AND user_id = ?"
  )
    .bind(docId, memberId, c.get("userId"))
    .first();

  if (!row) return c.json({ error: "NOT_FOUND" }, 404);
  c.set("docId", docId);
  await next();
};
