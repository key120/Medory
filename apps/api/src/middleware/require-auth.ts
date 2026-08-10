import type { MiddlewareHandler } from "hono";
import { getCookie } from "hono/cookie";
import type { AppEnv } from "../types";
import type { UserPublic } from "@medory/shared";
import { SESSION_COOKIE } from "../lib/cookies";
import { verifySession } from "../lib/jwt";

export const requireAuth: MiddlewareHandler<AppEnv> = async (c, next) => {
  const token = getCookie(c, SESSION_COOKIE);
  if (!token) return c.json({ error: "UNAUTHORIZED" }, 401);

  const payload = await verifySession(token, c.env.JWT_SECRET);
  if (!payload) return c.json({ error: "UNAUTHORIZED" }, 401);

  const row = await c.env.DB.prepare(
    "SELECT id, email, created_at FROM users WHERE id = ?"
  )
    .bind(payload.sub)
    .first<UserPublic>();
  if (!row) return c.json({ error: "UNAUTHORIZED" }, 401);

  c.set("userId", row.id);
  c.set("user", row);
  await next();
};
