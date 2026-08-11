import type { MiddlewareHandler } from "hono";
import type { AppEnv } from "../types";

// 第 2 道隔离防线：memberId 只能来自 URL 参数，且必须属于当前 user。
// 不属于或不存在一律 404（不泄露"存在但无权"）。
export const requireMemberAccess: MiddlewareHandler<AppEnv> = async (c, next) => {
  const userId = c.get("userId"); // 来自 requireAuth
  const memberId = c.req.param("memberId");
  if (!memberId) return c.json({ error: "NOT_FOUND" }, 404);
  const row = await c.env.DB.prepare(
    "SELECT id FROM members WHERE id = ? AND user_id = ?"
  )
    .bind(memberId, userId)
    .first();
  if (!row) return c.json({ error: "NOT_FOUND" }, 404);
  c.set("memberId", memberId); // 下游只能从这里取
  await next();
};
