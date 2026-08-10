import { sign, verify } from "hono/jwt";

const SEVEN_DAYS_SECONDS = 7 * 24 * 60 * 60;

export interface SessionPayload {
  sub: string; // userId
}

export async function signSession(payload: SessionPayload, secret: string): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  return sign(
    { sub: payload.sub, iat: now, exp: now + SEVEN_DAYS_SECONDS },
    secret,
    "HS256"
  );
}

export async function verifySession(token: string, secret: string): Promise<SessionPayload | null> {
  try {
    const decoded = (await verify(token, secret, "HS256")) as { sub?: unknown };
    if (typeof decoded.sub !== "string") return null;
    return { sub: decoded.sub };
  } catch {
    return null; // 过期/篡改/格式错误一律视为无会话
  }
}
