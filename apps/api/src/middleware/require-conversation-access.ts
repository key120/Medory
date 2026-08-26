import type { MiddlewareHandler } from "hono";
import type { AppEnv } from "../types";

// 第 3 道隔离防线（会话侧）：conversationId 只能来自 URL 参数，且必须同时属于当前 memberId + userId。
// memberId 来自 requireMemberAccess 写入的可信上下文，userId 来自 requireAuth。
// 只信资源 id 不够——三条件缺一就可能拿别的成员/用户的会话 id 够到本成员路径下；
// 不属于或不存在一律 404（不泄露"存在但无权"），并把可信 conversationId 写入 context。
export const requireConversationAccess: MiddlewareHandler<AppEnv> = async (c, next) => {
  const memberId = c.get("memberId");
  const conversationId = c.req.param("conversationId");
  if (!conversationId) return c.json({ error: "NOT_FOUND" }, 404);

  const row = await c.env.DB.prepare(
    "SELECT id FROM conversations WHERE id = ? AND member_id = ? AND user_id = ?"
  )
    .bind(conversationId, memberId, c.get("userId"))
    .first();

  if (!row) return c.json({ error: "NOT_FOUND" }, 404);
  c.set("conversationId", conversationId);
  await next();
};
