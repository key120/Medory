import { env, applyD1Migrations } from "cloudflare:test";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { app } from "../../src/index";
import { registerUser } from "../helpers";

beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
});
beforeEach(async () => {
  // D1 exec requires newline-separated statements (one statement per line).
  await env.DB.exec("DELETE FROM members;\nDELETE FROM users;");
});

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
