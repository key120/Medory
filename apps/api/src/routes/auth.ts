import { Hono } from "hono";
import type { AppEnv } from "../types";
import type { MeResponse, UserPublic } from "@medory/shared";
import { registerSchema, loginSchema } from "@medory/shared";
import { hashPassword, verifyPassword } from "../lib/password";
import { signSession } from "../lib/jwt";
import { setSessionCookie, clearSessionCookie } from "../lib/cookies";
import { requireAuth } from "../middleware/require-auth";
import { enforceRateLimit } from "../services/rate-limit";

export const auth = new Hono<AppEnv>();

auth.post("/register", async (c) => {
  const limited = await enforceRateLimit(c, "register");
  if (limited) return limited;

  const parsed = registerSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: "VALIDATION", details: parsed.error.flatten() }, 400);

  const email = parsed.data.email.toLowerCase();
  const existing = await c.env.DB.prepare("SELECT id FROM users WHERE email = ?")
    .bind(email)
    .first();
  if (existing) return c.json({ error: "EMAIL_TAKEN" }, 409);

  const id = crypto.randomUUID();
  const now = Date.now();
  const passwordHash = await hashPassword(parsed.data.password);
  await c.env.DB.prepare(
    "INSERT INTO users (id, email, password_hash, created_at) VALUES (?, ?, ?, ?)"
  )
    .bind(id, email, passwordHash, now)
    .run();

  const user: UserPublic = { id, email, created_at: now };
  return c.json({ user } satisfies MeResponse, 201);
});

auth.post("/login", async (c) => {
  const limited = await enforceRateLimit(c, "login");
  if (limited) return limited;

  const parsed = loginSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: "VALIDATION" }, 400);

  const email = parsed.data.email.toLowerCase();
  const row = await c.env.DB.prepare(
    "SELECT id, email, password_hash, created_at FROM users WHERE email = ?"
  )
    .bind(email)
    .first<UserPublic & { password_hash: string | null }>();
  // 用户不存在或无密码：返回与密码错误相同的 401（不泄露账号是否存在）
  if (!row || !row.password_hash) return c.json({ error: "INVALID_CREDENTIALS" }, 401);

  const ok = await verifyPassword(parsed.data.password, row.password_hash);
  if (!ok) return c.json({ error: "INVALID_CREDENTIALS" }, 401);

  const token = await signSession({ sub: row.id }, c.env.JWT_SECRET);
  setSessionCookie(c, token);
  const user: UserPublic = { id: row.id, email: row.email, created_at: row.created_at };
  return c.json({ user } satisfies MeResponse, 200);
});

auth.post("/logout", (c) => {
  clearSessionCookie(c);
  return c.json({ ok: true }, 200);
});

auth.get("/me", requireAuth, (c) => {
  return c.json({ user: c.get("user") } satisfies MeResponse, 200);
});
