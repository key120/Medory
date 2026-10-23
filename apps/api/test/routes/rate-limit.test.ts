import { env, applyD1Migrations } from "cloudflare:test";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { app } from "../../src/index";
import { registerUser, createMemberFor } from "../helpers";
import type { RateLimit } from "../../src/types";

// 限流（Rate Limiting binding，依赖注入）：auth 的 login/register 与 chat 的
// /messages 入口必须过限流。测试注入 fake limiter——miniflare 3 的 ratelimits
// 本地模拟行为不可控（可能连网络），与 CHAT_ROUTE_DEPS 同模式的 Object.assign 注入。

/** 可切换成功/失败的 fake limiter：success 走放行，false 走 429 拒绝。 */
class FakeLimiter implements RateLimit {
  outcomes: boolean[] = [];
  keys: string[] = [];
  calls = 0;
  constructor(private success = true) {}
  async limit(options: { key: string }): Promise<{ success: boolean }> {
    this.keys.push(options.key);
    this.calls += 1;
    return { success: this.outcomes.length > 0 ? this.outcomes.shift()! : this.success };
  }
}

let limiter: FakeLimiter;

beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
});

function installLimiter(fake: FakeLimiter): void {
  limiter = fake;
  Object.assign(env, { RATE_LIMITER: fake });
}

beforeEach(async () => {
  await env.DB.exec("DELETE FROM members;\nDELETE FROM users;");
  // 默认注入放行 limiter：其他测试文件不配 RATE_LIMITER 时 fail-open，本文件显式控制
  installLimiter(new FakeLimiter(true));
});

describe("rate limiting on auth", () => {
  it("login passes when limiter succeeds", async () => {
    await registerUser(app, env, "rl-pass@example.com");
    const res = await app.request(
      "/api/auth/login",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email: "rl-pass@example.com", password: "hunter2pass" }),
      },
      env
    );
    expect(res.status).toBe(200);
    expect(limiter.calls).toBeGreaterThan(0);
  });

  it("login returns 429 RATE_LIMITED when limiter fails, without leaking existence", async () => {
    const fake = new FakeLimiter(false);
    installLimiter(fake);
    const res = await app.request(
      "/api/auth/login",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email: "rl-block@example.com", password: "wrongpass" }),
      },
      env
    );
    expect(res.status).toBe(429);
    expect(await res.json()).toEqual({ error: "RATE_LIMITED" });
    expect(fake.calls).toBe(1);
    // 限流 key 含 IP，不含账号 → 不泄露账号是否存在
    expect(fake.keys[0]).toContain("login");
  });

  it("register also goes through the rate limiter", async () => {
    const fake = new FakeLimiter(false);
    installLimiter(fake);
    const res = await app.request(
      "/api/auth/register",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email: "rl-reg@example.com", password: "hunter2pass" }),
      },
      env
    );
    expect(res.status).toBe(429);
    expect(await res.json()).toEqual({ error: "RATE_LIMITED" });
  });

  it("me endpoint is not rate limited", async () => {
    // 用放行 limiter 完成 register+login（registerUser 内部会打 register/login，不能用拒绝态）
    const { cookie } = await registerUser(app, env, "rl-me@example.com");
    // 换成拒绝 limiter，确认 me 完全不经过它
    installLimiter(new FakeLimiter(false));
    const res = await app.request("/api/auth/me", { headers: { cookie } }, env);
    expect(res.status).toBe(200);
    // me 只读当前会话，不耗模型/密码哈希，无需限流
    expect(limiter.calls).toBe(0);
  });
});

describe("rate limiting on chat messages", () => {
  async function seedConversation(id: string, memberId: string, userId: string): Promise<void> {
    const now = Date.now();
    await env.DB.prepare(
      `INSERT INTO conversations (id, member_id, user_id, title, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)`
    )
      .bind(id, memberId, userId, "限流测试会话", now, now)
      .run();
  }

  it("POST /:conversationId/messages returns 429 when rate limited, before any model call", async () => {
    const { userId, cookie } = await registerUser(app, env, "rl-chat@example.com");
    const memberId = await createMemberFor(app, env, cookie, "成员");
    await seedConversation("conv-rl", memberId, userId);

    const fake = new FakeLimiter(false);
    installLimiter(fake);
    const res = await app.request(
      `/api/members/${memberId}/conversations/conv-rl/messages`,
      {
        method: "POST",
        headers: { cookie, "content-type": "application/json" },
        body: JSON.stringify({ content: "你好" }),
      },
      env
    );
    expect(res.status).toBe(429);
    expect(await res.json()).toEqual({ error: "RATE_LIMITED" });
    // 限流 key 用 message scope，不含会话/成员内容
    expect(fake.keys[0]).toContain("message");
  });
});
