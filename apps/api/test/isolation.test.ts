import { env, applyD1Migrations } from "cloudflare:test";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import app from "../src/index";
import { registerUser } from "./helpers";

beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
});
beforeEach(async () => {
  // D1 exec 要求每条语句单独一行；先删 members 再删 users，遵守 user_id 外键顺序。
  await env.DB.exec("DELETE FROM members;\nDELETE FROM users;");
});

async function createMemberFor(cookie: string, name: string): Promise<string> {
  const res = await app.request(
    "/api/members",
    {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({ name }),
    },
    env
  );
  // 断言创建成功：否则 body.id 为 undefined，红线用例会因错误的原因变绿
  expect(res.status).toBe(201);
  const body = await res.json<{ id: string }>();
  return body.id;
}

describe("成员隔离红线", () => {
  it("红线1：用户 B 无法读取用户 A 的档案（404，不泄露存在性）", async () => {
    const a = await registerUser(app, env, "alice@example.com");
    const b = await registerUser(app, env, "bob@example.com");
    const aMember = await createMemberFor(a.cookie, "A的妈妈");

    const res = await app.request(`/api/members/${aMember}`, { headers: { cookie: b.cookie } }, env);
    expect(res.status).toBe(404);
    // 错误体也不得泄露存在性（不带 message/id 等细节）
    expect(await res.json()).toEqual({ error: "NOT_FOUND" });
  });

  it("红线1b：用户 B 无法 PATCH/DELETE 用户 A 的档案（均 404）", async () => {
    const a = await registerUser(app, env, "alice2@example.com");
    const b = await registerUser(app, env, "bob2@example.com");
    const aMember = await createMemberFor(a.cookie, "A的爸爸");

    const patch = await app.request(
      `/api/members/${aMember}`,
      {
        method: "PATCH",
        headers: { "content-type": "application/json", cookie: b.cookie },
        body: JSON.stringify({ name: "被B篡改" }),
      },
      env
    );
    expect(patch.status).toBe(404);
    expect(await patch.json()).toEqual({ error: "NOT_FOUND" });

    const del = await app.request(
      `/api/members/${aMember}`,
      { method: "DELETE", headers: { cookie: b.cookie } },
      env
    );
    expect(del.status).toBe(404);
    expect(await del.json()).toEqual({ error: "NOT_FOUND" });

    // A 的档案未被改动
    const check = await app.request(`/api/members/${aMember}`, { headers: { cookie: a.cookie } }, env);
    const body = await check.json<{ name: string }>();
    expect(body.name).toBe("A的爸爸");
  });

  it("红线2：列表绝不跨用户泄露——B 的列表不含 A 的档案", async () => {
    const a = await registerUser(app, env, "alice3@example.com");
    const b = await registerUser(app, env, "bob3@example.com");
    await createMemberFor(a.cookie, "A档案");
    await createMemberFor(b.cookie, "B档案");

    const res = await app.request("/api/members", { headers: { cookie: b.cookie } }, env);
    const body = await res.json<{ name: string }[]>();
    expect(body).toHaveLength(1);
    expect(body[0].name).toBe("B档案");
  });

  it("红线3：伪造 body/query 的 memberId 不生效（只认 URL 经中间件校验的值）", async () => {
    const a = await registerUser(app, env, "alice4@example.com");
    const b = await registerUser(app, env, "bob4@example.com");
    const aMember = await createMemberFor(a.cookie, "A隐私档案");

    // 其一：URL 的 :memberId 是 A 的，B 无权 → 中间件直接 404
    const res404 = await app.request(
      `/api/members/${aMember}?memberId=${aMember}`,
      {
        method: "PATCH",
        headers: { "content-type": "application/json", cookie: b.cookie },
        body: JSON.stringify({ memberId: aMember, name: "越权尝试" }),
      },
      env
    );
    expect(res404.status).toBe(404);

    // 其二（真正的判别性断言）：B 用**自己**的 URL，中间件放行，
    // 但 body/query 里塞 A 的 id 企图把修改落到 A 头上。
    // 若 handler 误信 body/query 的 memberId，A 的档案就会被改 —— 这正是本红线要挡住的。
    const bMember = await createMemberFor(b.cookie, "B自己的档案");
    const res200 = await app.request(
      `/api/members/${bMember}?memberId=${aMember}`,
      {
        method: "PATCH",
        headers: { "content-type": "application/json", cookie: b.cookie },
        body: JSON.stringify({ memberId: aMember, name: "B改自己的" }),
      },
      env
    );
    expect(res200.status).toBe(200);

    // 伪造的 memberId 未生效：A 的档案分毫未动
    const aCheck = await app.request(`/api/members/${aMember}`, { headers: { cookie: a.cookie } }, env);
    expect((await aCheck.json<{ name: string }>()).name).toBe("A隐私档案");
  });

  it("红线4：所有成员端点未登录一律 401", async () => {
    const paths: [string, string][] = [
      ["GET", "/api/members"],
      ["POST", "/api/members"],
      ["GET", "/api/members/some-id"],
      ["PATCH", "/api/members/some-id"],
      ["DELETE", "/api/members/some-id"],
    ];
    for (const [method, path] of paths) {
      const res = await app.request(path, { method }, env);
      expect(res.status, `${method} ${path}`).toBe(401);
      expect(await res.json(), `${method} ${path}`).toEqual({ error: "UNAUTHORIZED" });
    }
  });
});
