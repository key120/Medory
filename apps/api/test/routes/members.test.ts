import { env, applyD1Migrations } from "cloudflare:test";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { app } from "../../src/index";
import { registerUser } from "../helpers";

beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
});
beforeEach(async () => {
  // D1 exec requires newline-separated statements (one statement per line).
  // 子表先于父表：messages → conversations → members。
  await env.DB.exec(
    "DELETE FROM messages;\nDELETE FROM conversations;\nDELETE FROM members;\nDELETE FROM users;"
  );
});

// 直接落一行会话（任务 2 尚无会话 CRUD 路由），用于验证列表计数按成员/用户收敛。
async function seedConversation(memberId: string, userId: string, id: string) {
  const now = Date.now();
  await env.DB.prepare(
    `INSERT INTO conversations (id, member_id, user_id, title, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?)`
  )
    .bind(id, memberId, userId, "血糖趋势", now, now)
    .run();
}

async function createMember(cookie: string, body: object) {
  return app.request(
    "/api/members",
    {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify(body),
    },
    env
  );
}

describe("成员 CRUD", () => {
  it("未登录访问 /api/members 返回 401", async () => {
    const res = await app.request("/api/members", {}, env);
    expect(res.status).toBe(401);
  });

  it("创建档案返回 201，含默认空数组与 0 计数", async () => {
    const { cookie } = await registerUser(app, env, "m1@example.com");
    const res = await createMember(cookie, { name: "妈妈-李楠", gender: "female" });
    expect(res.status).toBe(201);
    const body = await res.json<any>();
    expect(body.name).toBe("妈妈-李楠");
    expect(body.chronic_conditions).toEqual([]);
    expect(body.document_count).toBe(0);
    expect(body.conversation_count).toBe(0);
  });

  it("列表只返回当前用户的档案", async () => {
    const { cookie } = await registerUser(app, env, "m2@example.com");
    await createMember(cookie, { name: "甲" });
    await createMember(cookie, { name: "乙" });
    const res = await app.request("/api/members", { headers: { cookie } }, env);
    const body = await res.json<any[]>();
    expect(body).toHaveLength(2);
    expect(body.map((m) => m.name).sort()).toEqual(["乙", "甲"]);
  });

  it("数组字段往返正确（chronic_conditions/allergies/long_term_meds）", async () => {
    const { cookie } = await registerUser(app, env, "m3@example.com");
    const created = await createMember(cookie, {
      name: "带慢病",
      chronic_conditions: ["高血压", "2型糖尿病"],
      allergies: ["青霉素"],
    });
    const { id } = await created.json<any>();
    const res = await app.request(`/api/members/${id}`, { headers: { cookie } }, env);
    const body = await res.json<any>();
    expect(body.chronic_conditions).toEqual(["高血压", "2型糖尿病"]);
    expect(body.allergies).toEqual(["青霉素"]);
    expect(body.long_term_meds).toEqual([]);
  });

  it("PATCH 更新画像字段", async () => {
    const { cookie } = await registerUser(app, env, "m4@example.com");
    const created = await createMember(cookie, { name: "待改" });
    const { id } = await created.json<any>();
    const res = await app.request(
      `/api/members/${id}`,
      {
        method: "PATCH",
        headers: { "content-type": "application/json", cookie },
        body: JSON.stringify({ height_cm: 170, blood_type: "O" }),
      },
      env
    );
    expect(res.status).toBe(200);
    const body = await res.json<any>();
    expect(body.height_cm).toBe(170);
    expect(body.blood_type).toBe("O");
  });

  it("PATCH 可清空已有可选画像字段", async () => {
    const { cookie } = await registerUser(app, env, "m4-clear@example.com");
    const created = await createMember(cookie, {
      name: "待清空",
      gender: "female",
      birth_date: "1965-04-03",
      height_cm: 162,
      weight_kg: 55.5,
      blood_type: "O",
      chronic_conditions: ["高血压"],
      allergies: ["青霉素"],
      long_term_meds: ["二甲双胍"],
    });
    const { id } = await created.json<any>();

    const res = await app.request(
      `/api/members/${id}`,
      {
        method: "PATCH",
        headers: { "content-type": "application/json", cookie },
        body: JSON.stringify({
          gender: null,
          birth_date: null,
          height_cm: null,
          weight_kg: null,
          blood_type: null,
          chronic_conditions: [],
          allergies: [],
          long_term_meds: [],
        }),
      },
      env,
    );

    expect(res.status).toBe(200);
    const body = await res.json<any>();
    expect(body).toMatchObject({
      gender: null,
      birth_date: null,
      height_cm: null,
      weight_kg: null,
      blood_type: null,
      chronic_conditions: [],
      allergies: [],
      long_term_meds: [],
    });
  });

  it("DELETE 删除档案后详情 404", async () => {
    const { cookie } = await registerUser(app, env, "m5@example.com");
    const created = await createMember(cookie, { name: "待删" });
    const { id } = await created.json<any>();
    const del = await app.request(`/api/members/${id}`, { method: "DELETE", headers: { cookie } }, env);
    expect(del.status).toBe(200);
    const res = await app.request(`/api/members/${id}`, { headers: { cookie } }, env);
    expect(res.status).toBe(404);
  });

  it("非法 body（缺 name）返回 400", async () => {
    const { cookie } = await registerUser(app, env, "m6@example.com");
    const res = await createMember(cookie, { gender: "female" });
    expect(res.status).toBe(400);
  });
});

describe("成员列表 conversation_count", () => {
  it("按成员分别计数，不返回全局计数", async () => {
    const { cookie, userId } = await registerUser(app, env, "cc1@example.com");
    const first = await (await createMember(cookie, { name: "甲" })).json<any>();
    const second = await (await createMember(cookie, { name: "乙" })).json<any>();
    await seedConversation(first.id, userId, "cv-1");

    const res = await app.request("/api/members", { headers: { cookie } }, env);
    expect(res.status).toBe(200);
    const body = await res.json<any[]>();
    const byId = new Map(body.map((m) => [m.id, m.conversation_count]));
    expect(byId.get(first.id)).toBe(1);
    expect(byId.get(second.id)).toBe(0);
  });

  it("跨用户不串计数（另一用户的会话不计入本用户成员）", async () => {
    const a = await registerUser(app, env, "cc2a@example.com");
    const b = await registerUser(app, env, "cc2b@example.com");
    const memberA = await (await createMember(a.cookie, { name: "甲家成员" })).json<any>();
    const memberB = await (await createMember(b.cookie, { name: "乙家成员" })).json<any>();
    await seedConversation(memberA.id, a.userId, "cv-a1");
    await seedConversation(memberA.id, a.userId, "cv-a2");
    await seedConversation(memberB.id, b.userId, "cv-b1");

    const resA = await app.request("/api/members", { headers: { cookie: a.cookie } }, env);
    const bodyA = await resA.json<any[]>();
    expect(bodyA).toHaveLength(1);
    expect(bodyA[0].conversation_count).toBe(2);

    const resB = await app.request("/api/members", { headers: { cookie: b.cookie } }, env);
    const bodyB = await resB.json<any[]>();
    expect(bodyB).toHaveLength(1);
    expect(bodyB[0].conversation_count).toBe(1);
  });

  it("同用户下 user_id 不匹配的脏会话行不计入（冗余列二次过滤生效）", async () => {
    const { cookie, userId } = await registerUser(app, env, "cc3@example.com");
    const member = await (await createMember(cookie, { name: "甲" })).json<any>();
    await seedConversation(member.id, userId, "cv-ok");
    // user_id 与成员归属不一致：投影带 user_id 条件，应被排除
    await seedConversation(member.id, "u-other", "cv-dirty");

    const res = await app.request("/api/members", { headers: { cookie } }, env);
    const body = await res.json<any[]>();
    expect(body[0].conversation_count).toBe(1);
  });
});
