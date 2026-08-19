import type { Hono } from "hono";
import { expect } from "vitest";
import { SESSION_COOKIE } from "../src/lib/cookies";

// 从 Set-Cookie 响应头提取会话 cookie 的 "name=value" 片段
export function extractSessionCookie(res: Response): string {
  const setCookie = res.headers.get("set-cookie") ?? "";
  const match = setCookie.match(new RegExp(`${SESSION_COOKIE}=[^;]+`));
  if (!match) throw new Error("response did not set a session cookie");
  return match[0];
}

// 注册并登录一个用户，返回可用于后续请求的 cookie 与 userId
export async function registerUser(
  app: Hono<any>,
  env: any,
  email: string,
  password = "hunter2pass"
): Promise<{ userId: string; cookie: string }> {
  const reg = await app.request(
    "/api/auth/register",
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email, password }),
    },
    env
  );
  if (reg.status !== 201) throw new Error(`register failed: ${reg.status}`);
  const login = await app.request(
    "/api/auth/login",
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email, password }),
    },
    env
  );
  const cookie = extractSessionCookie(login);
  const body = await login.json<{ user: { id: string } }>();
  return { userId: body.user.id, cookie };
}

// 创建一个属于该 cookie 用户的成员档案，返回其 id。
// 与 registerUser 一致，app/env 作为参数传入（helpers 不做模块级绑定）。
export async function createMemberFor(
  app: Hono<any>,
  env: any,
  cookie: string,
  name: string
): Promise<string> {
  const response = await app.request(
    "/api/members",
    {
      method: "POST",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({ name }),
    },
    env
  );
  expect(response.status).toBe(201);
  return (await response.json<{ id: string }>()).id;
}

// 直接在 D1 + R2 里落一份 pending 文档（绕过 presign），用于访问/列表/删除类测试。
// r2_key 与 buildR2Key(image/jpeg) 的产物一致，sha256 由调用方指定以控制去重行为。
export async function seedPendingDocument(
  env: any,
  userId: string,
  memberId: string,
  id: string,
  sha256: string
): Promise<{ id: string; r2Key: string }> {
  const r2Key = `users/${userId}/members/${memberId}/${id}.jpg`;
  await env.BUCKET.put(r2Key, "data");
  await env.DB.prepare(
    `INSERT INTO documents
      (id, member_id, user_id, r2_key, file_name, mime_type, size_bytes, sha256, parse_status, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?)`
  )
    .bind(id, memberId, userId, r2Key, "报告.jpg", "image/jpeg", 4, sha256, Date.now())
    .run();
  return { id, r2Key };
}
