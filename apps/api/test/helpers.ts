import type { Hono } from "hono";
import { SESSION_COOKIE } from "../src/lib/cookies";

// Extract the session cookie "name=value" segment from the Set-Cookie header.
export function extractSessionCookie(res: Response): string {
  const setCookie = res.headers.get("set-cookie") ?? "";
  const match = setCookie.match(new RegExp(`${SESSION_COOKIE}=[^;]+`));
  if (!match) throw new Error("response did not set a session cookie");
  return match[0];
}

// Register and log in a user, returning a cookie and userId for subsequent requests.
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
