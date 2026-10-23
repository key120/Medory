import { env, applyD1Migrations } from "cloudflare:test";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { app } from "../../src/index";
import { registerUser, createMemberFor, seedPendingDocument } from "../helpers";
import { SESSION_COOKIE } from "../../src/lib/cookies";

// 安全响应头 + 统一 404 + __Host- cookie 的行为断言。
// 判据：API 响应必须带齐全套安全头；未知 /api 路径返回 JSON 404 而非纯文本；
// 登录 Set-Cookie 是 __Host- 前缀且无 Domain。

beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
});
beforeEach(async () => {
  await env.DB.exec(
    "DELETE FROM messages;\nDELETE FROM conversations;\nDELETE FROM document_facts;\nDELETE FROM chunks;\nDELETE FROM documents;\nDELETE FROM members;\nDELETE FROM users;"
  );
  let cursor: string | undefined;
  do {
    const page = await env.BUCKET.list({ cursor });
    if (page.objects.length) await env.BUCKET.delete(page.objects.map((item) => item.key));
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
});

const REQUIRED_SECURITY_HEADERS = [
  "x-content-type-options",
  "x-frame-options",
  "referrer-policy",
  "permissions-policy",
  "content-security-policy",
];

describe("security headers", () => {
  it("GET /api/health carries the full security header set", async () => {
    const res = await app.request("/api/health", {}, env);
    expect(res.status).toBe(200);
    for (const header of REQUIRED_SECURITY_HEADERS) {
      expect(res.headers.get(header), `missing ${header}`).not.toBeNull();
    }
  });

  it("404 from unknown /api path returns JSON body with security headers, not plain text", async () => {
    const res = await app.request("/api/nonexistent", {}, env);
    expect(res.status).toBe(404);
    expect(res.headers.get("content-type")).toContain("application/json");
    const body = await res.json<{ error: string }>();
    expect(body.error).toBe("NOT_FOUND");
    for (const header of REQUIRED_SECURITY_HEADERS) {
      expect(res.headers.get(header), `missing ${header}`).not.toBeNull();
    }
  });

  it("authenticated API responses also carry security headers and no-store cache-control", async () => {
    const { cookie } = await registerUser(app, env, "sec@example.com");
    const res = await app.request("/api/members", { headers: { cookie } }, env);
    expect(res.status).toBe(200);
    for (const header of REQUIRED_SECURITY_HEADERS) {
      expect(res.headers.get(header), `missing ${header}`).not.toBeNull();
    }
    expect(res.headers.get("cache-control")).toContain("no-store");
  });

  it("thumb endpoint keeps its image caching instead of no-store (route override)", async () => {
    const { userId, cookie } = await registerUser(app, env, "thumb-sec@example.com");
    const memberId = await createMemberFor(app, env, cookie, "成员");
    const { id } = await seedPendingDocument(env, userId, memberId, "thumb-sec-1", "ab".padEnd(64, "0"));
    // thumb 端点命中缩略图分支需要真实缩略图对象（.thumb.webp），否则 302 回退原件。
    await env.BUCKET.put(
      `users/${userId}/members/${memberId}/${id}.thumb.webp`,
      "webp-bytes",
      { httpMetadata: { contentType: "image/webp" } }
    );
    const res = await app.request(
      `/api/members/${memberId}/documents/${id}/thumb`,
      { headers: { cookie } },
      env
    );
    // thumb 是 R2 流式回源 body：必须完整消费，否则 isolated storage 栈弹不出报 teardown 错误
    await res.arrayBuffer();
    expect(res.status).toBe(200);
    // 缩略图是展示旁路：即使全局安全中间件挂了 no-store，路由自身的 private 缓存头必须保留
    expect(res.headers.get("cache-control")).toContain("max-age=86400");
    for (const header of REQUIRED_SECURITY_HEADERS) {
      expect(res.headers.get(header), `missing ${header}`).not.toBeNull();
    }
  });
});

describe("__Host- session cookie", () => {
  it("login sets __Host- prefixed cookie without Domain attribute", async () => {
    const { userId } = await registerUser(app, env, "host@example.com");
    expect(userId).toBeTruthy();
    // registerUser 内部已 login 并取 cookie；这里重新 login 拿原始 Set-Cookie 头断言形状
    const login = await app.request(
      "/api/auth/login",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email: "host@example.com", password: "hunter2pass" }),
      },
      env
    );
    expect(login.status).toBe(200);
    const setCookie = login.headers.get("set-cookie") ?? "";
    expect(setCookie).toContain(`${SESSION_COOKIE}=`);
    expect(SESSION_COOKIE).toMatch(/^__Host-/);
    // __Host- 前缀要求：Secure + Path=/ + 无 Domain
    expect(setCookie).toContain("Secure");
    expect(setCookie).toContain("Path=/");
    expect(setCookie.toLowerCase()).not.toContain("domain=");
  });

  it("session cookie name is exactly __Host-medory_session", () => {
    expect(SESSION_COOKIE).toBe("__Host-medory_session");
  });
});
