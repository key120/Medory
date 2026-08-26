import { env, applyD1Migrations } from "cloudflare:test";
import { beforeAll, beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import { Hono } from "hono";
import { app } from "../../src/index";
import type { AppEnv } from "../../src/types";
import { requireAuth } from "../../src/middleware/require-auth";
import { requireMemberAccess } from "../../src/middleware/require-member-access";
import { requireConversationAccess } from "../../src/middleware/require-conversation-access";
import { createMemberFor, registerUser } from "../helpers";

beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
});
beforeEach(async () => {
  // 子→父顺序清表：messages → conversations → document_facts/chunks → documents → members → users。
  // D1 exec 要求每条语句单独一行。
  await env.DB.exec(
    "DELETE FROM messages;\nDELETE FROM conversations;\nDELETE FROM document_facts;\nDELETE FROM chunks;\nDELETE FROM documents;\nDELETE FROM members;\nDELETE FROM users;"
  );
});
afterEach(() => {
  vi.useRealTimers();
});

// ---- 本文件内的小工具（app/env 在此作用域内可用）----

function convBase(memberId: string): string {
  return `/api/members/${memberId}/conversations`;
}

// 直接落一条会话行（绕过 POST），用于守卫/列表/详情/删除类测试。
async function seedConversation(args: {
  id: string;
  memberId: string;
  userId: string;
  title: string;
  createdAt?: number;
  updatedAt?: number;
}): Promise<string> {
  const now = Date.now();
  await env.DB.prepare(
    `INSERT INTO conversations (id, member_id, user_id, title, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?)`
  )
    .bind(
      args.id,
      args.memberId,
      args.userId,
      args.title,
      args.createdAt ?? now,
      args.updatedAt ?? args.createdAt ?? now
    )
    .run();
  return args.id;
}

// 直接落一条消息行。member_id 可与会话的 member_id 故意不一致，用于验证冗余列参与二次过滤。
async function seedMessage(args: {
  id: string;
  conversationId: string;
  memberId: string;
  role: "user" | "assistant";
  content: string;
  createdAt: number;
  citations?: string;
  model?: string | null;
  tokenUsage?: string | null;
}): Promise<string> {
  await env.DB.prepare(
    `INSERT INTO messages
       (id, conversation_id, member_id, role, content, citations, model, token_usage, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  )
    .bind(
      args.id,
      args.conversationId,
      args.memberId,
      args.role,
      args.content,
      args.citations ?? "[]",
      args.model ?? null,
      args.tokenUsage ?? null,
      args.createdAt
    )
    .run();
  return args.id;
}

async function convRowById(id: string) {
  return env.DB.prepare(
    "SELECT id, member_id, user_id, title, created_at, updated_at FROM conversations WHERE id = ?"
  )
    .bind(id)
    .first<{
      id: string;
      member_id: string;
      user_id: string;
      title: string;
      created_at: number;
      updated_at: number;
    }>();
}

async function countConversations(memberId: string): Promise<number> {
  const row = await env.DB.prepare(
    "SELECT COUNT(*) AS n FROM conversations WHERE member_id = ?"
  )
    .bind(memberId)
    .first<{ n: number }>();
  return row?.n ?? -1;
}

async function countMessages(conversationId: string): Promise<number> {
  const row = await env.DB.prepare(
    "SELECT COUNT(*) AS n FROM messages WHERE conversation_id = ?"
  )
    .bind(conversationId)
    .first<{ n: number }>();
  return row?.n ?? -1;
}

// ============ 路由装配：未登录一律 401 ============
describe("会话端点未登录一律 401（挂载前缀正确）", () => {
  it("五个端点均返回 401 UNAUTHORIZED", async () => {
    const cases: [string, string][] = [
      ["GET", convBase("m1")],
      ["POST", convBase("m1")],
      ["GET", `${convBase("m1")}/c1`],
      ["PATCH", `${convBase("m1")}/c1`],
      ["DELETE", `${convBase("m1")}/c1`],
    ];
    for (const [method, path] of cases) {
      const res = await app.request(path, { method }, env);
      expect(res.status, `${method} ${path}`).toBe(401);
      expect(await res.json(), `${method} ${path}`).toEqual({ error: "UNAUTHORIZED" });
    }
  });
});

// ============ 创建 ============
describe("创建会话", () => {
  it("body 为 {} 时生成默认标题「与{成员名}的会话 · YYYY-MM-DD」并返回 201", async () => {
    const u = await registerUser(app, env, "conv-create-1@example.com");
    const m = await createMemberFor(app, env, u.cookie, "妈妈");

    const res = await app.request(
      convBase(m),
      {
        method: "POST",
        headers: { cookie: u.cookie, "content-type": "application/json" },
        body: "{}",
      },
      env
    );

    expect(res.status).toBe(201);
    const body = await res.json<{
      id: string;
      member_id: string;
      title: string;
      created_at: number;
      updated_at: number;
      message_count: number;
    }>();
    expect(body.title).toMatch(/^与妈妈的会话 · \d{4}-\d{2}-\d{2}$/);
    expect(body.member_id).toBe(m);
    expect(body.message_count).toBe(0);

    const row = await convRowById(body.id);
    expect(row?.member_id).toBe(m);
    expect(row?.user_id).toBe(u.userId);
    expect(row?.title).toBe(body.title);
  });

  // 前端 api.post(url) 在 body === undefined 时既不发 body 也不发 content-type
  // （apps/web/src/lib/api.ts），任务 9 的「新建会话」按钮走的正是这条路径。
  it("完全不带 body 的 POST 仍返回 201 与默认标题（前端 api.post(url) 的真实形态）", async () => {
    const u = await registerUser(app, env, "conv-create-nobody@example.com");
    const m = await createMemberFor(app, env, u.cookie, "妈妈");

    const res = await app.request(convBase(m), { method: "POST", headers: { cookie: u.cookie } }, env);

    expect(res.status).toBe(201);
    const body = await res.json<{ id: string; title: string; message_count: number }>();
    expect(body.title).toMatch(/^与妈妈的会话 · \d{4}-\d{2}-\d{2}$/);
    expect(body.message_count).toBe(0);
    expect((await convRowById(body.id))?.title).toBe(body.title);
    expect(await countConversations(m)).toBe(1);
  });

  it("畸形 body 仍返回 400 VALIDATION（不能与「无 body」混为一谈）", async () => {
    const u = await registerUser(app, env, "conv-create-badbody@example.com");
    const m = await createMemberFor(app, env, u.cookie, "妈妈");

    const res = await app.request(
      convBase(m),
      {
        method: "POST",
        headers: { cookie: u.cookie, "content-type": "application/json" },
        body: "not json",
      },
      env
    );
    expect(res.status).toBe(400);
    expect((await res.json<{ error: string }>()).error).toBe("VALIDATION");
    expect(await countConversations(m)).toBe(0);
  });

  it("默认标题用 Asia/Shanghai 日历日（UTC 前一日的 CST 清晨仍取当日）", async () => {
    // 2026-08-25T17:30Z = 2026-08-26 01:30 CST。按 UTC 取日期会得到 08-25（错），
    // 按固定 +08:00 偏移取日期得到 08-26（对）。只伪造 Date，不动其他定时器。
    // 必须在注册前就把钟拨好：JWT 带 iat，先用真实时间签发再回拨会被判为「未来签发」→ 401。
    vi.useFakeTimers({ toFake: ["Date"], now: Date.UTC(2026, 7, 25, 17, 30) });
    const u = await registerUser(app, env, "conv-create-tz@example.com");
    const m = await createMemberFor(app, env, u.cookie, "妈妈");

    const res = await app.request(convBase(m), { method: "POST", headers: { cookie: u.cookie } }, env);

    expect(res.status).toBe(201);
    expect((await res.json<{ title: string }>()).title).toBe("与妈妈的会话 · 2026-08-26");
  });

  it("传入 title 时按 trim 后的值落库", async () => {
    const u = await registerUser(app, env, "conv-create-2@example.com");
    const m = await createMemberFor(app, env, u.cookie, "爸爸");

    const res = await app.request(
      convBase(m),
      {
        method: "POST",
        headers: { cookie: u.cookie, "content-type": "application/json" },
        body: JSON.stringify({ title: "  血糖复查  " }),
      },
      env
    );
    expect(res.status).toBe(201);
    const body = await res.json<{ id: string; title: string }>();
    expect(body.title).toBe("血糖复查");
    expect((await convRowById(body.id))?.title).toBe("血糖复查");
  });

  it("非法 title 返回 400 VALIDATION", async () => {
    const u = await registerUser(app, env, "conv-create-3@example.com");
    const m = await createMemberFor(app, env, u.cookie, "妈妈");

    const res = await app.request(
      convBase(m),
      {
        method: "POST",
        headers: { cookie: u.cookie, "content-type": "application/json" },
        body: JSON.stringify({ title: "   " }),
      },
      env
    );
    expect(res.status).toBe(400);
    const body = await res.json<{ error: string; details: unknown }>();
    expect(body.error).toBe("VALIDATION");
    expect(body.details).toBeDefined();
    expect(await countConversations(m)).toBe(0);
  });

  it("body/query 伪造 member_id 不生效，落库只认 URL 可信成员", async () => {
    const u = await registerUser(app, env, "conv-forge@example.com");
    const a = await createMemberFor(app, env, u.cookie, "成员A");
    const b = await createMemberFor(app, env, u.cookie, "成员B");

    const res = await app.request(
      `${convBase(b)}?member_id=${a}`,
      {
        method: "POST",
        headers: { cookie: u.cookie, "content-type": "application/json" },
        body: JSON.stringify({ member_id: a, memberId: a, title: "越权尝试" }),
      },
      env
    );
    expect(res.status).toBe(201);
    const body = await res.json<{ id: string; member_id: string }>();

    // 判别性断言：检查落库行，而不只看状态码。
    const row = await convRowById(body.id);
    expect(row?.member_id).toBe(b);
    expect(row?.user_id).toBe(u.userId);
    expect(body.member_id).toBe(b);
    // 成员 A 名下会话数不变
    expect(await countConversations(a)).toBe(0);
    expect(await countConversations(b)).toBe(1);
  });
});

// ============ 守卫：同用户跨成员 / 跨用户 ============
describe("会话资源守卫", () => {
  it.each(["GET", "PATCH", "DELETE"] as const)(
    "同一用户用成员 B 的 URL 访问成员 A 的会话返回 404（%s）",
    async (method) => {
      const u = await registerUser(app, env, `conv-cross-${method}@example.com`);
      const a = await createMemberFor(app, env, u.cookie, "成员A");
      const b = await createMemberFor(app, env, u.cookie, "成员B");
      await seedConversation({ id: "conv-a", memberId: a, userId: u.userId, title: "A的会话" });

      const res = await app.request(
        `${convBase(b)}/conv-a`,
        {
          method,
          headers: { cookie: u.cookie, "content-type": "application/json" },
          body: method === "PATCH" ? JSON.stringify({ title: "被改" }) : undefined,
        },
        env
      );
      expect(res.status, method).toBe(404);
      expect(await res.json(), method).toEqual({ error: "NOT_FOUND" });

      // A 的会话未被改动也未被删除
      const row = await convRowById("conv-a");
      expect(row?.title).toBe("A的会话");
    }
  );

  it.each(["GET", "PATCH", "DELETE"] as const)(
    "用户 B 访问用户 A 的会话返回 404（%s）",
    async (method) => {
      const a = await registerUser(app, env, `conv-owner-${method}@example.com`);
      const other = await registerUser(app, env, `conv-intruder-${method}@example.com`);
      const aMember = await createMemberFor(app, env, a.cookie, "A的妈妈");
      await seedConversation({ id: "conv-x", memberId: aMember, userId: a.userId, title: "A的会话" });

      const res = await app.request(
        `${convBase(aMember)}/conv-x`,
        {
          method,
          headers: { cookie: other.cookie, "content-type": "application/json" },
          body: method === "PATCH" ? JSON.stringify({ title: "被改" }) : undefined,
        },
        env
      );
      expect(res.status, method).toBe(404);
      expect(await res.json(), method).toEqual({ error: "NOT_FOUND" });
      expect((await convRowById("conv-x"))?.title).toBe("A的会话");
    }
  );

  it("不存在的 conversationId 返回 404（与越权同形）", async () => {
    const u = await registerUser(app, env, "conv-missing@example.com");
    const m = await createMemberFor(app, env, u.cookie, "妈妈");
    const res = await app.request(`${convBase(m)}/nope`, { headers: { cookie: u.cookie } }, env);
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "NOT_FOUND" });
  });

  // 判别性用例：脏行的 member_id 指向本用户的成员，但 user_id 属于另一个用户。
  // member_id 谓词此时**放行**，只有 user_id 谓词能挡住——守卫层与路由层的 user_id
  // 条件因此被真正钉死（去掉任一处，本用例即失败）。这个状态无法经由 API 制造，只能直接播种。
  it.each(["GET", "PATCH", "DELETE"] as const)(
    "member_id 匹配但 user_id 属于他人的脏会话行返回 404 且不被改动（%s）",
    async (method) => {
      const u = await registerUser(app, env, `conv-dirty-user-${method}@example.com`);
      const other = await registerUser(app, env, `conv-dirty-owner-${method}@example.com`);
      const m = await createMemberFor(app, env, u.cookie, "妈妈");
      // member_id = u 的成员（有 FK，必须真实存在），user_id = 另一个用户（无 FK，可任意）
      await seedConversation({ id: "dirty", memberId: m, userId: other.userId, title: "脏行" });

      const res = await app.request(
        `${convBase(m)}/dirty`,
        {
          method,
          headers: { cookie: u.cookie, "content-type": "application/json" },
          body: method === "PATCH" ? JSON.stringify({ title: "被改" }) : undefined,
        },
        env
      );
      expect(res.status, method).toBe(404);
      expect(await res.json(), method).toEqual({ error: "NOT_FOUND" });

      // 脏行在库中存活且未被改动（DELETE 没删掉它，PATCH 没改掉它）
      const row = await convRowById("dirty");
      expect(row, method).not.toBeNull();
      expect(row?.title, method).toBe("脏行");
      expect(row?.user_id, method).toBe(other.userId);
    }
  );

  it("脏会话行不出现在本成员的会话列表里", async () => {
    const u = await registerUser(app, env, "conv-dirty-list@example.com");
    const other = await registerUser(app, env, "conv-dirty-list-owner@example.com");
    const m = await createMemberFor(app, env, u.cookie, "妈妈");
    await seedConversation({ id: "dirty", memberId: m, userId: other.userId, title: "脏行" });
    await seedConversation({ id: "mine", memberId: m, userId: u.userId, title: "我的" });

    const res = await app.request(convBase(m), { headers: { cookie: u.cookie } }, env);
    expect(res.status).toBe(200);
    const list = await res.json<{ id: string }[]>();
    expect(list.map((x) => x.id)).toEqual(["mine"]);
  });
});

// ============ 守卫单测：与路由层的冗余谓词解耦 ============
// 探针应用的 handler 自身不做任何 D1 查询，只回显守卫写入的 conversationId。
// 因此本组用例的结果**只**由 requireConversationAccess 的三个谓词决定——
// 真实路由里那层同样带 member_id/user_id 的查询无法替它兜底。
// 规格 3.2 要求四道防线「逐层独立」，这组用例就是守卫这一层的独立证据。
const probe = new Hono<AppEnv>();
probe.use("/api/members/*", requireAuth);
probe.get(
  "/api/members/:memberId/conversations/:conversationId",
  requireMemberAccess,
  requireConversationAccess,
  (c) => c.json({ ok: true, conversation_id: c.get("conversationId") }, 200)
);

describe("requireConversationAccess 守卫（探针应用，无路由层二次查询）", () => {
  it("三条件全部匹配时放行并写入可信 conversationId", async () => {
    const u = await registerUser(app, env, "guard-ok@example.com");
    const m = await createMemberFor(app, env, u.cookie, "妈妈");
    await seedConversation({ id: "good", memberId: m, userId: u.userId, title: "自己的" });

    const res = await probe.request(`${convBase(m)}/good`, { headers: { cookie: u.cookie } }, env);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, conversation_id: "good" });
  });

  it("member_id 匹配但 user_id 属于他人 → 守卫自身 404（钉住 user_id 谓词）", async () => {
    const u = await registerUser(app, env, "guard-dirty-user@example.com");
    const other = await registerUser(app, env, "guard-dirty-owner@example.com");
    const m = await createMemberFor(app, env, u.cookie, "妈妈");
    await seedConversation({ id: "dirty", memberId: m, userId: other.userId, title: "脏行" });

    const res = await probe.request(`${convBase(m)}/dirty`, { headers: { cookie: u.cookie } }, env);
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "NOT_FOUND" });
  });

  it("user_id 匹配但会话属于另一个成员 → 守卫自身 404（钉住 member_id 谓词）", async () => {
    const u = await registerUser(app, env, "guard-cross-member@example.com");
    const a = await createMemberFor(app, env, u.cookie, "成员A");
    const b = await createMemberFor(app, env, u.cookie, "成员B");
    await seedConversation({ id: "conv-a", memberId: a, userId: u.userId, title: "A的" });

    const res = await probe.request(`${convBase(b)}/conv-a`, { headers: { cookie: u.cookie } }, env);
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "NOT_FOUND" });
  });

  it("conversationId 不存在 → 守卫自身 404（钉住 id 谓词）", async () => {
    const u = await registerUser(app, env, "guard-missing@example.com");
    const m = await createMemberFor(app, env, u.cookie, "妈妈");

    const res = await probe.request(`${convBase(m)}/nope`, { headers: { cookie: u.cookie } }, env);
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "NOT_FOUND" });
  });
});

// ============ 列表 ============
describe("会话列表", () => {
  it("只返回当前成员的会话，按 updated_at 倒序，message_count 正确且不跨成员计数", async () => {
    const u = await registerUser(app, env, "conv-list-1@example.com");
    const other = await registerUser(app, env, "conv-list-2@example.com");
    const a = await createMemberFor(app, env, u.cookie, "成员A");
    const b = await createMemberFor(app, env, u.cookie, "成员B");
    const otherMember = await createMemberFor(app, env, other.cookie, "别人的成员");

    await seedConversation({ id: "c-old", memberId: a, userId: u.userId, title: "旧会话", createdAt: 1000, updatedAt: 1000 });
    await seedConversation({ id: "c-new", memberId: a, userId: u.userId, title: "新会话", createdAt: 2000, updatedAt: 3000 });
    await seedConversation({ id: "c-b", memberId: b, userId: u.userId, title: "成员B会话", createdAt: 2500, updatedAt: 2500 });
    await seedConversation({ id: "c-other", memberId: otherMember, userId: other.userId, title: "别人的会话", createdAt: 2600, updatedAt: 2600 });

    await seedMessage({ id: "m1", conversationId: "c-old", memberId: a, role: "user", content: "问", createdAt: 1001 });
    await seedMessage({ id: "m2", conversationId: "c-old", memberId: a, role: "assistant", content: "答", createdAt: 1002 });
    // 脏行：conversation_id 指向 c-old，但 member_id 是成员 B。冗余列二次过滤必须把它排除。
    await seedMessage({ id: "m3", conversationId: "c-old", memberId: b, role: "user", content: "串档", createdAt: 1003 });

    const res = await app.request(convBase(a), { headers: { cookie: u.cookie } }, env);
    expect(res.status).toBe(200);
    const list = await res.json<
      { id: string; member_id: string; title: string; message_count: number }[]
    >();

    expect(list.map((x) => x.id)).toEqual(["c-new", "c-old"]);
    for (const item of list) expect(item.member_id).toBe(a);
    expect(list.find((x) => x.id === "c-old")?.message_count).toBe(2);
    expect(list.find((x) => x.id === "c-new")?.message_count).toBe(0);
  });

  it("跨用户访问他人成员的会话列表返回 404", async () => {
    const a = await registerUser(app, env, "conv-list-3@example.com");
    const other = await registerUser(app, env, "conv-list-4@example.com");
    const aMember = await createMemberFor(app, env, a.cookie, "A的妈妈");
    await seedConversation({ id: "c-a", memberId: aMember, userId: a.userId, title: "A的会话" });

    const res = await app.request(convBase(aMember), { headers: { cookie: other.cookie } }, env);
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "NOT_FOUND" });
  });
});

// ============ 详情 ============
describe("会话详情", () => {
  it("返回全部消息且按时间序，不做 10 轮切片", async () => {
    const u = await registerUser(app, env, "conv-detail-1@example.com");
    const m = await createMemberFor(app, env, u.cookie, "妈妈");
    await seedConversation({ id: "c-hist", memberId: m, userId: u.userId, title: "长会话", createdAt: 1 });

    // 11 轮 user/assistant = 22 条消息
    const rounds = 11;
    for (let i = 0; i < rounds; i += 1) {
      await seedMessage({
        id: `u-${String(i).padStart(2, "0")}`,
        conversationId: "c-hist",
        memberId: m,
        role: "user",
        content: `问题 ${i}`,
        createdAt: 1000 + i * 10,
      });
      await seedMessage({
        id: `a-${String(i).padStart(2, "0")}`,
        conversationId: "c-hist",
        memberId: m,
        role: "assistant",
        content: `回答 ${i}`,
        createdAt: 1000 + i * 10 + 1,
      });
    }

    // 脏消息行：conversation_id 正确，但 member_id 指向另一个成员。detail 的
    // `AND member_id = ?` 二次过滤必须把它排除——否则会把别的成员的内容读进本会话。
    const otherMember = await createMemberFor(app, env, u.cookie, "另一个成员");
    await seedMessage({
      id: "z-dirty",
      conversationId: "c-hist",
      memberId: otherMember,
      role: "assistant",
      content: "串档内容",
      createdAt: 99999,
    });

    const res = await app.request(`${convBase(m)}/c-hist`, { headers: { cookie: u.cookie } }, env);
    expect(res.status).toBe(200);
    const body = await res.json<{
      id: string;
      member_id: string;
      title: string;
      message_count: number;
      messages: {
        id: string;
        conversation_id: string;
        member_id: string;
        role: string;
        content: string;
        citations: unknown[];
        created_at: number;
      }[];
    }>();

    expect(body.id).toBe("c-hist");
    expect(body.member_id).toBe(m);
    expect(body.message_count).toBe(rounds * 2);
    expect(body.messages).toHaveLength(rounds * 2);
    // 脏消息既不出现在 messages 里，也不被 message_count 计入——两处口径一致。
    expect(body.messages.some((x) => x.id === "z-dirty")).toBe(false);
    expect(body.messages).toHaveLength(body.message_count);
    expect(body.messages[0].content).toBe("问题 0");
    expect(body.messages[body.messages.length - 1].content).toBe(`回答 ${rounds - 1}`);
    // 严格按 created_at 升序
    const times = body.messages.map((x) => x.created_at);
    expect(times).toEqual([...times].sort((x, y) => x - y));
    for (const message of body.messages) {
      expect(message.conversation_id).toBe("c-hist");
      expect(message.member_id).toBe(m);
      expect(message.citations).toEqual([]);
    }
  });

  it("citations 为畸形 JSON / 非数组 / 元素不合法时解析为 []，不抛错也不透传畸形数据", async () => {
    const u = await registerUser(app, env, "conv-detail-2@example.com");
    const m = await createMemberFor(app, env, u.cookie, "妈妈");
    await seedConversation({ id: "c-bad", memberId: m, userId: u.userId, title: "畸形引用" });
    await seedMessage({
      id: "bad-1",
      conversationId: "c-bad",
      memberId: m,
      role: "assistant",
      content: "答",
      createdAt: 10,
      citations: "{not json",
      tokenUsage: "{oops",
    });
    await seedMessage({
      id: "bad-2",
      conversationId: "c-bad",
      memberId: m,
      role: "assistant",
      content: "答2",
      createdAt: 20,
      citations: JSON.stringify({ doc_id: "x" }), // 合法 JSON 但不是数组
    });
    await seedMessage({
      id: "bad-3",
      conversationId: "c-bad",
      memberId: m,
      role: "assistant",
      content: "答3",
      createdAt: 30,
      // 合法 JSON 数组，但元素缺字段：也不得透传给前端
      citations: JSON.stringify([{ doc_id: "x" }]),
    });

    const res = await app.request(`${convBase(m)}/c-bad`, { headers: { cookie: u.cookie } }, env);
    expect(res.status).toBe(200);
    const body = await res.json<{
      messages: { id: string; citations: unknown[]; token_usage: unknown }[];
    }>();
    expect(body.messages.map((x) => x.id)).toEqual(["bad-1", "bad-2", "bad-3"]);
    for (const message of body.messages) expect(message.citations).toEqual([]);
    expect(body.messages[0].token_usage).toBeNull();
  });

  it("合法 citations 与 token_usage 原样返回", async () => {
    const u = await registerUser(app, env, "conv-detail-3@example.com");
    const m = await createMemberFor(app, env, u.cookie, "妈妈");
    await seedConversation({ id: "c-ok", memberId: m, userId: u.userId, title: "正常引用" });
    const citation = {
      doc_id: "doc-1",
      chunk_id: "doc-1:0",
      doc_name: "报告.jpg",
      doc_date: "2026-01-01",
      quote: "空腹血糖 6.1",
      char_start: 0,
      char_end: 8,
    };
    await seedMessage({
      id: "ok-1",
      conversationId: "c-ok",
      memberId: m,
      role: "assistant",
      content: "答",
      createdAt: 10,
      citations: JSON.stringify([citation]),
      model: "test-chat-model",
      tokenUsage: JSON.stringify({ prompt: 12, completion: 34 }),
    });

    const res = await app.request(`${convBase(m)}/c-ok`, { headers: { cookie: u.cookie } }, env);
    expect(res.status).toBe(200);
    const body = await res.json<{
      messages: { citations: unknown[]; model: string | null; token_usage: unknown }[];
    }>();
    expect(body.messages[0].citations).toEqual([citation]);
    expect(body.messages[0].model).toBe("test-chat-model");
    expect(body.messages[0].token_usage).toEqual({ prompt: 12, completion: 34 });
  });

  it("详情绝不返回其他会话的消息", async () => {
    const u = await registerUser(app, env, "conv-detail-4@example.com");
    const m = await createMemberFor(app, env, u.cookie, "妈妈");
    await seedConversation({ id: "c-1", memberId: m, userId: u.userId, title: "会话1" });
    await seedConversation({ id: "c-2", memberId: m, userId: u.userId, title: "会话2" });
    await seedMessage({ id: "s1", conversationId: "c-1", memberId: m, role: "user", content: "属于1", createdAt: 1 });
    await seedMessage({ id: "s2", conversationId: "c-2", memberId: m, role: "user", content: "属于2", createdAt: 2 });

    const res = await app.request(`${convBase(m)}/c-1`, { headers: { cookie: u.cookie } }, env);
    const body = await res.json<{ messages: { id: string }[] }>();
    expect(body.messages.map((x) => x.id)).toEqual(["s1"]);
  });
});

// ============ 重命名 ============
describe("重命名会话", () => {
  it("PATCH 更新标题并返回摘要", async () => {
    const u = await registerUser(app, env, "conv-rename-1@example.com");
    const m = await createMemberFor(app, env, u.cookie, "妈妈");
    await seedConversation({ id: "c-r", memberId: m, userId: u.userId, title: "旧标题", createdAt: 100, updatedAt: 100 });

    const res = await app.request(
      `${convBase(m)}/c-r`,
      {
        method: "PATCH",
        headers: { cookie: u.cookie, "content-type": "application/json" },
        body: JSON.stringify({ title: "  新标题  " }),
      },
      env
    );
    expect(res.status).toBe(200);
    const body = await res.json<{ id: string; title: string; updated_at: number }>();
    expect(body.title).toBe("新标题");
    const row = await convRowById("c-r");
    expect(row?.title).toBe("新标题");
    expect(row?.created_at).toBe(100);
  });

  // updated_at 的语义是「最后活跃时间」（0004 列注释：每次追加消息后刷新，列表按它倒序），
  // 不是「最后修改时间」。重命名一个陈旧会话不得把它顶到活跃会话之前。
  it("重命名不刷新 updated_at，因此不改变列表顺序", async () => {
    const u = await registerUser(app, env, "conv-rename-3@example.com");
    const m = await createMemberFor(app, env, u.cookie, "妈妈");
    await seedConversation({ id: "c-stale", memberId: m, userId: u.userId, title: "三个月前", createdAt: 1000, updatedAt: 1000 });
    await seedConversation({ id: "c-active", memberId: m, userId: u.userId, title: "今天活跃", createdAt: 2000, updatedAt: 9000 });

    const before = await app.request(convBase(m), { headers: { cookie: u.cookie } }, env);
    expect((await before.json<{ id: string }[]>()).map((x) => x.id)).toEqual(["c-active", "c-stale"]);

    const patch = await app.request(
      `${convBase(m)}/c-stale`,
      {
        method: "PATCH",
        headers: { cookie: u.cookie, "content-type": "application/json" },
        body: JSON.stringify({ title: "改了个名" }),
      },
      env
    );
    expect(patch.status).toBe(200);
    expect((await patch.json<{ updated_at: number }>()).updated_at).toBe(1000);

    // updated_at 未被刷新 → 列表顺序不变，陈旧会话没有跳到最前
    expect((await convRowById("c-stale"))?.updated_at).toBe(1000);
    const after = await app.request(convBase(m), { headers: { cookie: u.cookie } }, env);
    expect((await after.json<{ id: string; title: string }[]>()).map((x) => x.id)).toEqual([
      "c-active",
      "c-stale",
    ]);
  });

  it("空标题返回 400 VALIDATION 且不改动落库标题", async () => {
    const u = await registerUser(app, env, "conv-rename-2@example.com");
    const m = await createMemberFor(app, env, u.cookie, "妈妈");
    await seedConversation({ id: "c-r2", memberId: m, userId: u.userId, title: "原标题" });

    const res = await app.request(
      `${convBase(m)}/c-r2`,
      {
        method: "PATCH",
        headers: { cookie: u.cookie, "content-type": "application/json" },
        body: JSON.stringify({ title: "   " }),
      },
      env
    );
    expect(res.status).toBe(400);
    const body = await res.json<{ error: string; details: unknown }>();
    expect(body.error).toBe("VALIDATION");
    expect(body.details).toBeDefined();
    expect((await convRowById("c-r2"))?.title).toBe("原标题");
  });
});

// ============ 删除 ============
describe("删除会话", () => {
  it("删除后会话行消失、消息级联清除，其他会话不受影响", async () => {
    const u = await registerUser(app, env, "conv-delete-1@example.com");
    const m = await createMemberFor(app, env, u.cookie, "妈妈");
    await seedConversation({ id: "c-del", memberId: m, userId: u.userId, title: "待删" });
    await seedConversation({ id: "c-keep", memberId: m, userId: u.userId, title: "保留" });
    await seedMessage({ id: "d1", conversationId: "c-del", memberId: m, role: "user", content: "问", createdAt: 1 });
    await seedMessage({ id: "d2", conversationId: "c-del", memberId: m, role: "assistant", content: "答", createdAt: 2 });
    await seedMessage({ id: "k1", conversationId: "c-keep", memberId: m, role: "user", content: "留", createdAt: 3 });
    expect(await countMessages("c-del")).toBe(2);

    const res = await app.request(
      `${convBase(m)}/c-del`,
      { method: "DELETE", headers: { cookie: u.cookie } },
      env
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });

    expect(await convRowById("c-del")).toBeNull();
    expect(await countMessages("c-del")).toBe(0);
    expect(await convRowById("c-keep")).not.toBeNull();
    expect(await countMessages("c-keep")).toBe(1);
  });

  it("删除成员级联清除其会话与消息", async () => {
    const u = await registerUser(app, env, "conv-delete-2@example.com");
    const m = await createMemberFor(app, env, u.cookie, "待整体删除");
    await seedConversation({ id: "c-mem", memberId: m, userId: u.userId, title: "会话" });
    await seedMessage({ id: "mm1", conversationId: "c-mem", memberId: m, role: "user", content: "问", createdAt: 1 });

    const res = await app.request(
      `/api/members/${m}`,
      { method: "DELETE", headers: { cookie: u.cookie } },
      env
    );
    expect(res.status).toBe(200);
    expect(await convRowById("c-mem")).toBeNull();
    expect(await countMessages("c-mem")).toBe(0);
  });
});

// ============ 成员列表 conversation_count ============
describe("成员列表 conversation_count", () => {
  it("反映真实会话数，不跨成员/用户泄露", async () => {
    const u = await registerUser(app, env, "conv-count-1@example.com");
    const other = await registerUser(app, env, "conv-count-2@example.com");
    const a = await createMemberFor(app, env, u.cookie, "有会话");
    const empty = await createMemberFor(app, env, u.cookie, "无会话");
    const otherMember = await createMemberFor(app, env, other.cookie, "别人的");

    await app.request(
      convBase(a),
      { method: "POST", headers: { cookie: u.cookie, "content-type": "application/json" }, body: "{}" },
      env
    );
    await app.request(
      convBase(a),
      { method: "POST", headers: { cookie: u.cookie, "content-type": "application/json" }, body: "{}" },
      env
    );
    await app.request(
      convBase(otherMember),
      { method: "POST", headers: { cookie: other.cookie, "content-type": "application/json" }, body: "{}" },
      env
    );

    const res = await app.request("/api/members", { headers: { cookie: u.cookie } }, env);
    const list = await res.json<{ id: string; conversation_count: number }[]>();
    expect(list.map((x) => x.id).sort()).toEqual([a, empty].sort());
    expect(list.find((x) => x.id === a)?.conversation_count).toBe(2);
    expect(list.find((x) => x.id === empty)?.conversation_count).toBe(0);
  });
});
