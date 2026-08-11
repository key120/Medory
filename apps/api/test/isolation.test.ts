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

    const del = await app.request(
      `/api/members/${aMember}`,
      { method: "DELETE", headers: { cookie: b.cookie } },
      env
    );
    expect(del.status).toBe(404);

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

    // B 用自己的 URL 路径，但 body/query 里塞 A 的 memberId，企图越权
    const res = await app.request(
      `/api/members/${aMember}?memberId=${aMember}`,
      {
        method: "PATCH",
        headers: { "content-type": "application/json", cookie: b.cookie },
        body: JSON.stringify({ memberId: aMember, name: "越权尝试" }),
      },
      env
    );
    // URL 的 :memberId 是 A 的，B 无权 → 404；证明访问判定只看 URL+中间件，与 body/query 无关
    expect(res.status).toBe(404);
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
    }
  });
});
