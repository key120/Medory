import type { Context } from "hono";
import { setCookie, deleteCookie } from "hono/cookie";
import type { AppEnv } from "../types";

/**
 * __Host- 前缀（2026-10-23）：要求 Secure + Path=/ + 无 Domain，现状三要件全部满足。
 * 加前缀可防子域覆盖注入（攻击者无法在兄弟子域上伪造同名 cookie）。
 * 一次性代价：改名后全站已登录用户需重新登录一次（旧 token 失效）。
 */
export const SESSION_COOKIE = "__Host-medory_session";

/** 改名前的旧 cookie 名，登录/登出时清理，避免升级用户残留的失效会话。 */
const LEGACY_SESSION_COOKIE = "medory_session";

const SEVEN_DAYS_SECONDS = 7 * 24 * 60 * 60;

export function setSessionCookie(c: Context<AppEnv>, token: string): void {
  setCookie(c, SESSION_COOKIE, token, {
    httpOnly: true,
    secure: true,
    sameSite: "Lax",
    path: "/",
    maxAge: SEVEN_DAYS_SECONDS,
  });
  // 一次性清理旧名 cookie（老会话的 medory_session 在新命名下会残留到 7 天过期）
  deleteCookie(c, LEGACY_SESSION_COOKIE, { path: "/" });
}

export function clearSessionCookie(c: Context<AppEnv>): void {
  // deleteCookie 对 __Host- 前缀 cookie 序列化时校验 Secure 属性，必须显式传入，
  // 否则清 cookie 的 Set-Cookie 会因缺 Secure 抛 "must have Secure attributes" → 500。
  deleteCookie(c, SESSION_COOKIE, { path: "/", secure: true });
  deleteCookie(c, LEGACY_SESSION_COOKIE, { path: "/" });
}
