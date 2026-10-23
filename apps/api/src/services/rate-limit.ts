import type { Context } from "hono";
import type { AppEnv } from "../types";
import type { RateLimit } from "../types";

/**
 * 限流 key 前缀：与路由动作一一对应，方便在 Cloudflare 面板按 key 前缀查调用。
 * key 只取 IP 派生（cf-connecting-ip），绝不包含 email/账号/成员 id——限流本身
 * 不得成为账号存在性泄露通道（与 auth 的「不存在/密码错统一 401」同一纪律）。
 */
export const RATE_LIMIT_SCOPES = {
  login: "medory:login",
  register: "medory:register",
  message: "medory:message",
} as const;

export type RateLimitScope = keyof typeof RATE_LIMIT_SCOPES;

/**
 * 对当前请求执行限流。limiter 未配置（测试/本地）→ fail-open 放行；
 * limiter 拒绝 → 返回 429 JSON，调用方直接 return 它。
 */
export async function enforceRateLimit(
  c: Context<AppEnv>,
  scope: RateLimitScope
): Promise<Response | null> {
  const limiter: RateLimit | undefined = c.env.RATE_LIMITER;
  if (!limiter) return null; // fail-open：未配 binding（本地 dev / 测试默认）不拦

  // cf-connecting-ip 是 Cloudflare 填充的客户端 IP；本地 dev 可能为空，用请求方兜底。
  const ip = c.req.header("cf-connecting-ip") ?? "local";
  const outcome = await limiter.limit({ key: `${RATE_LIMIT_SCOPES[scope]}:${ip}` });
  if (outcome.success) return null;
  return c.json({ error: "RATE_LIMITED" }, 429);
}