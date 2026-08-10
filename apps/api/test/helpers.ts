import type { Hono } from "hono";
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
