import { env, applyD1Migrations } from "cloudflare:test";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { app } from "../../src/index";
import { createMemberFor, registerUser } from "../helpers";

beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
});
beforeEach(async () => {
  // 子→父顺序清表：messages → conversations → document_facts/chunks → documents → members → users。
  await env.DB.exec(
    "DELETE FROM messages;\nDELETE FROM conversations;\nDELETE FROM document_facts;\nDELETE FROM chunks;\nDELETE FROM documents;\nDELETE FROM members;\nDELETE FROM users;"
  );
});

// ---- 本文件内的小工具 ----

// 直接落一条会话行（绕过 POST），用于控制标题关键词。
async function seedConversation(args: {
  id: string;
  memberId: string;
  userId: string;
  title: string;
}): Promise<void> {
  const now = Date.now();
  await env.DB.prepare(
    `INSERT INTO conversations (id, member_id, user_id, title, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?)`
  )
    .bind(args.id, args.memberId, args.userId, args.title, now, now)
    .run();
}

// 直接落一条文档行（绕过 presign），用于控制 file_name 与 content_md。
// content_md 用来验证「全文不参与搜索」。
async function seedDocument(args: {
  id: string;
  memberId: string;
  userId: string;
  fileName: string;
  contentMd?: string;
}): Promise<void> {
  const now = Date.now();
  await env.DB.prepare(
    `INSERT INTO documents
      (id, member_id, user_id, r2_key, file_name, mime_type, size_bytes, sha256, parse_status, content_md, created_at)
     VALUES (?, ?, ?, ?, ?, 'application/pdf', 4, ?, 'done', ?, ?)`
  )
    .bind(
      args.id,
      args.memberId,
      args.userId,
      `users/${args.userId}/members/${args.memberId}/${args.id}.pdf`,
      args.fileName,
      `sha-${args.id}`,
      args.contentMd ?? null,
      now
    )
    .run();
}

// 直接落一条成员行，用于大批量（每组分页上限）播种。
async function seedMember(id: string, userId: string, name: string): Promise<void> {
  const now = Date.now();
  await env.DB.prepare(
    "INSERT INTO members (id, user_id, name, created_at, updated_at) VALUES (?, ?, ?, ?, ?)"
  )
    .bind(id, userId, name, now, now)
    .run();
}

async function searchAs(cookie: string, q: string) {
  const res = await app.request(
    `/api/search?q=${encodeURIComponent(q)}`,
    { method: "GET", headers: { cookie } },
    env
  );
  return res;
}

// ============ 路由装配：未登录一律 401 ============
describe("搜索端点未登录一律 401", () => {
  it("GET /api/search 未带 cookie 返回 401 UNAUTHORIZED", async () => {
    const res = await app.request("/api/search?q=%E5%A6%88%E5%A6%88", { method: "GET" }, env);
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: "UNAUTHORIZED" });
  });
});

// ============ 校验 ============
describe("q 校验", () => {
  it("q 缺失 / 纯空白 / 超过 100 字符 → 400 VALIDATION", async () => {
    const u = await registerUser(app, env, "search-validate@example.com");

    const missing = await app.request("/api/search", { method: "GET", headers: { cookie: u.cookie } }, env);
    expect(missing.status).toBe(400);
    expect(await missing.json()).toEqual({ error: "VALIDATION" });

    for (const q of ["", "   "]) {
      const res = await searchAs(u.cookie, q);
      expect(res.status, JSON.stringify(q)).toBe(400);
      expect(await res.json(), JSON.stringify(q)).toEqual({ error: "VALIDATION" });
    }

    const tooLong = await searchAs(u.cookie, "好".repeat(101));
    expect(tooLong.status).toBe(400);
    expect(await tooLong.json()).toEqual({ error: "VALIDATION" });
  });

  it("恰好 100 字符是合法边界", async () => {
    const u = await registerUser(app, env, "search-boundary@example.com");
    const res = await searchAs(u.cookie, "好".repeat(100));
    expect(res.status).toBe(200);
  });
});

// ============ 基础检索 ============
describe("元数据搜索", () => {
  it("中文关键词命中三组，conversations/documents 带 member_id 与 member_name", async () => {
    const u = await registerUser(app, env, "search-chinese@example.com");
    const memberA = await createMemberFor(app, env, u.cookie, "妈妈");
    await seedConversation({ id: "conv-1", memberId: memberA, userId: u.userId, title: "与妈妈的会话" });
    await seedDocument({ id: "doc-1", memberId: memberA, userId: u.userId, fileName: "妈妈体检报告.pdf" });

    const res = await searchAs(u.cookie, "妈妈");
    expect(res.status).toBe(200);
    const body = await res.json<{
      members: { id: string; name: string }[];
      conversations: { id: string; member_id: string; member_name: string; title: string }[];
      documents: { id: string; member_id: string; member_name: string; file_name: string }[];
    }>();

    expect(body.members).toEqual([{ id: memberA, name: "妈妈" }]);
    expect(body.conversations).toEqual([
      { id: "conv-1", member_id: memberA, member_name: "妈妈", title: "与妈妈的会话" },
    ]);
    expect(body.documents).toEqual([
      { id: "doc-1", member_id: memberA, member_name: "妈妈", file_name: "妈妈体检报告.pdf" },
    ]);
  });

  it("无结果时三组都是空数组（不是 404）", async () => {
    const u = await registerUser(app, env, "search-empty@example.com");
    await createMemberFor(app, env, u.cookie, "妈妈");

    const res = await searchAs(u.cookie, "不存在的关键词");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ members: [], conversations: [], documents: [] });
  });
});

// ============ 作用域 ============
describe("搜索作用域", () => {
  it("同用户跨成员的会话/资料各带自己的 member_id 与 member_name", async () => {
    const u = await registerUser(app, env, "search-cross-member@example.com");
    const mom = await createMemberFor(app, env, u.cookie, "妈妈");
    const aunt = await createMemberFor(app, env, u.cookie, "大妈");
    await seedConversation({ id: "conv-mom", memberId: mom, userId: u.userId, title: "妈妈血糖咨询" });
    await seedConversation({ id: "conv-aunt", memberId: aunt, userId: u.userId, title: "大妈复查" });
    await seedDocument({ id: "doc-mom", memberId: mom, userId: u.userId, fileName: "妈妈化验单.pdf" });
    await seedDocument({ id: "doc-aunt", memberId: aunt, userId: u.userId, fileName: "大妈CT报告.pdf" });

    const body = await (await searchAs(u.cookie, "妈")).json<{
      members: { id: string }[];
      conversations: { id: string; member_id: string; member_name: string }[];
      documents: { id: string; member_id: string; member_name: string }[];
    }>();

    expect(body.members.map((m) => m.id).sort()).toEqual([aunt, mom].sort());
    expect(body.conversations.map((c) => [c.id, c.member_id, c.member_name]).sort()).toEqual(
      [
        ["conv-aunt", aunt, "大妈"],
        ["conv-mom", mom, "妈妈"],
      ].sort()
    );
    expect(body.documents.map((d) => [d.id, d.member_id, d.member_name]).sort()).toEqual(
      [
        ["doc-aunt", aunt, "大妈"],
        ["doc-mom", mom, "妈妈"],
      ].sort()
    );
  });

  it("跨用户排除：两个用户播种相同关键词，只返回当前用户的行", async () => {
    const userA = await registerUser(app, env, "search-owner@example.com");
    const userB = await registerUser(app, env, "search-other@example.com");

    const memberA = await createMemberFor(app, env, userA.cookie, "妈妈");
    const memberB = await createMemberFor(app, env, userB.cookie, "妈妈");
    await seedConversation({ id: "conv-a", memberId: memberA, userId: userA.userId, title: "妈妈的会话" });
    await seedConversation({ id: "conv-b", memberId: memberB, userId: userB.userId, title: "妈妈的会话" });
    await seedDocument({ id: "doc-a", memberId: memberA, userId: userA.userId, fileName: "妈妈的报告.pdf" });
    await seedDocument({ id: "doc-b", memberId: memberB, userId: userB.userId, fileName: "妈妈的报告.pdf" });

    const body = await (await searchAs(userA.cookie, "妈妈")).json<{
      members: { id: string }[];
      conversations: { id: string }[];
      documents: { id: string }[];
    }>();

    expect(body.members.map((m) => m.id)).toEqual([memberA]);
    expect(body.conversations.map((c) => c.id)).toEqual(["conv-a"]);
    expect(body.documents.map((d) => d.id)).toEqual(["doc-a"]);
  });

  it("绝不搜索正文：关键词只出现在消息正文或文档 content_md 时三组皆空", async () => {
    const u = await registerUser(app, env, "search-content@example.com");
    const member = await createMemberFor(app, env, u.cookie, "妈妈");
    await seedConversation({ id: "conv-x", memberId: member, userId: u.userId, title: "日常咨询" });
    await env.DB.prepare(
      `INSERT INTO messages (id, conversation_id, member_id, role, content, citations, created_at)
       VALUES ('msg-1', 'conv-x', ?, 'user', '我的秘密关键词是紫杉醇', '[]', ?)`
    )
      .bind(member, Date.now())
      .run();
    await seedDocument({
      id: "doc-x",
      memberId: member,
      userId: u.userId,
      fileName: "出院小结.pdf",
      contentMd: "全文里提到紫杉醇",
    });

    const body = await (await searchAs(u.cookie, "紫杉醇")).json<{
      members: unknown[];
      conversations: unknown[];
      documents: unknown[];
    }>();

    expect(body.members).toEqual([]);
    expect(body.conversations).toEqual([]);
    expect(body.documents).toEqual([]);
  });
});

// ============ LIKE 语义 ============
describe("LIKE 通配符按字面匹配", () => {
  it("q 中的 % 与 _ 不当通配符用", async () => {
    const u = await registerUser(app, env, "search-like@example.com");
    await seedMember("m-pct", u.userId, "存活率50%");
    await seedMember("m-any", u.userId, "存活率50x");
    await seedMember("m-under", u.userId, "指标_a");
    await seedMember("m-under-any", u.userId, "指标ab");

    const pct = await (await searchAs(u.cookie, "50%")).json<{ members: { id: string }[] }>();
    expect(pct.members.map((m) => m.id)).toEqual(["m-pct"]);

    const under = await (await searchAs(u.cookie, "指标_")).json<{ members: { id: string }[] }>();
    expect(under.members.map((m) => m.id)).toEqual(["m-under"]);
  });

  it("q 中的反斜杠也按字面匹配（转义三元组 \\ % _ 缺一不可）", async () => {
    const u = await registerUser(app, env, "search-like-backslash@example.com");
    await seedMember("m-esc", u.userId, "指标\\_a"); // 名字里真的含反斜杠
    await seedMember("m-plain", u.userId, "指标_a"); // 只有下划线，没有反斜杠
    await seedMember("m-wild", u.userId, "指标\\Xa"); // 反斜杠 + 任意字符
    await seedMember("m-pct", u.userId, "存活率50%");

    // 少转义 \ 时，用户输入的反斜杠会与转义器给 _ 添加的反斜杠配对成字面反斜杠，
    // 反把 _ 释放成单字符通配 → m-wild 一起被错误命中。
    const escaped = await (await searchAs(u.cookie, "指标\\_a")).json<{ members: { id: string }[] }>();
    expect(escaped.members.map((m) => m.id)).toEqual(["m-esc"]);

    // 孤立反斜杠更刁：正确转义时它就是字面反斜杠，命中全部含反斜杠的名字；
    // 少转义时 "%\%" 的 "\%" 变成字面百分号，命中会整体翻到 m-pct。
    const lone = await (await searchAs(u.cookie, "\\")).json<{ members: { id: string }[] }>();
    expect(lone.members.map((m) => m.id)).toEqual(["m-esc", "m-wild"]);
  });
});

// ============ 分页与排序 ============
describe("每组至多 20 行并按稳定 id 排序", () => {
  it("25 个命中成员只返回前 20 个，id 升序", async () => {
    const u = await registerUser(app, env, "search-limit@example.com");
    for (let i = 1; i <= 25; i++) {
      const seq = String(i).padStart(2, "0");
      await seedMember(`mem-${seq}`, u.userId, `重复档案${seq}`);
    }

    const body = await (await searchAs(u.cookie, "重复档案")).json<{ members: { id: string }[] }>();

    expect(body.members).toHaveLength(20);
    expect(body.members.map((m) => m.id)).toEqual(
      Array.from({ length: 20 }, (_, i) => `mem-${String(i + 1).padStart(2, "0")}`)
    );
  });
});
