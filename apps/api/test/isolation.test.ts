import { env, applyD1Migrations } from "cloudflare:test";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { app } from "../src/index";
import type { ChatStreamEvent } from "@medory/shared";
import { registerUser, seedPendingDocument } from "./helpers";
import { FakeLLMProvider, createFakeVectorIndex, type FakeVectorIndex } from "./fakes";
import { CrossMemberLeakError, retrieve } from "../src/services/retrieval";
import { loadHistoricalSources } from "../src/services/source-memory";
import { runChatTurn } from "../src/routes/chat";
import type { ChatTurnSink } from "../src/routes/chat";
import type { ChatRouteDeps } from "../src/types";

beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
});

// 会话/消息红线（15–17）的公共依赖：离线 fake，绝不真实外呼。每条用例前重建保证互不串扰。
let redLineProvider: FakeLLMProvider;
let redLineIndex: FakeVectorIndex;
function injectChatDeps(): ChatRouteDeps {
  const deps: ChatRouteDeps = {
    db: env.DB,
    index: redLineIndex,
    provider: redLineProvider,
    clock: () => Date.now(),
  };
  Object.assign(env, { CHAT_ROUTE_DEPS: deps });
  return deps;
}

beforeEach(async () => {
  // 子→父顺序清 D1：messages/conversations 显式清（会话表的级联清理不作为其他用例的
  // 隐含前置），再 document_facts/chunks → documents → members → users；并整桶清空 R2；
  // 否则文档类用例重复执行会互相污染。D1 exec 要求每条语句单独一行。
  await env.DB.exec(
    "DELETE FROM messages;\nDELETE FROM conversations;\nDELETE FROM document_facts;\nDELETE FROM chunks;\nDELETE FROM documents;\nDELETE FROM members;\nDELETE FROM users;",
  );
  let cursor: string | undefined;
  do {
    const page = await env.BUCKET.list({ cursor });
    if (page.objects.length) await env.BUCKET.delete(page.objects.map((item) => item.key));
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
  redLineProvider = new FakeLLMProvider();
  redLineIndex = createFakeVectorIndex();
  injectChatDeps();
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

// 直接落一条 chunk 行。id 遵循确定性 `${documentId}:${seq}` 方案，同时是 Vectorize 的向量 id。
// finalizeDeletion 从 chunks 表推导待删向量 id，红线8 必须先种它，否则 deleteByIds 收到空列表。
async function seedChunk(documentId: string, memberId: string, seq: number, text = "chunk"): Promise<string> {
  const id = `${documentId}:${seq}`;
  await env.DB.prepare(
    `INSERT INTO chunks (id, document_id, member_id, seq, text, char_start, char_end)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(id, documentId, memberId, seq, text, 0, 5)
    .run();
  return id;
}

// 直接落一份指定解析状态的文档（seedPendingDocument 只产 pending，检索红线需要 done/partial/failed…）。
// sha256 由调用方保证同成员内唯一（documents 有 (member_id, sha256) 唯一索引）。
async function seedDocumentWithStatus(args: {
  id: string;
  memberId: string;
  userId: string;
  parseStatus: string;
  sha256: string;
  fileName?: string;
}): Promise<void> {
  await env.DB.prepare(
    `INSERT INTO documents
      (id, member_id, user_id, r2_key, file_name, mime_type, size_bytes, sha256, doc_date, parse_status, created_at)
     VALUES (?, ?, ?, ?, ?, 'image/jpeg', 4, ?, '2026-03-01', ?, ?)`,
  )
    .bind(
      args.id,
      args.memberId,
      args.userId,
      `users/${args.userId}/members/${args.memberId}/${args.id}.jpg`,
      args.fileName ?? "化验单.jpg",
      args.sha256,
      args.parseStatus,
      Date.now(),
    )
    .run();
}

// 直接落一条 fact 行（趋势层的确定性数据源）。
async function seedFact(args: {
  id: string;
  documentId: string;
  memberId: string;
  factDate: string;
  valueNum: number;
}): Promise<void> {
  await env.DB.prepare(
    `INSERT INTO document_facts
      (id, document_id, member_id, category, name, name_norm, value_num, fact_date, source_quote, char_start, char_end)
     VALUES (?, ?, ?, 'lab', '空腹血糖', 'glucose_fasting', ?, ?, ?, 0, 8)`,
  )
    .bind(args.id, args.documentId, args.memberId, args.valueNum, args.factDate, `空腹血糖 ${args.valueNum}`)
    .run();
}

// 检索红线的公共依赖：离线 fake 索引 + 离线 fake 模型（绝不访问真实外部服务）。
function retrievalDeps(): { index: FakeVectorIndex; provider: FakeLLMProvider } {
  return { index: createFakeVectorIndex(), provider: new FakeLLMProvider() };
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

describe("文档与外部资源隔离红线", () => {
  it("红线5：同一用户用成员 B URL 访问成员 A docId 返回 404", async () => {
    const user = await registerUser(app, env, "same-user@example.com");
    const a = await createMemberFor(user.cookie, "成员A");
    const b = await createMemberFor(user.cookie, "成员B");
    await seedPendingDocument(env, user.userId, a, "doc-a", "e".repeat(64));

    // requireAuth 与 requireMemberAccess 对当前用户的成员 B 均放行；只有 requireDocumentAccess
    // 的 `AND member_id = ?` 能挡住「拿成员 B 的 URL 去够成员 A 的 docId」。五个方法逐一必须 404。
    for (const [method, suffix] of [
      ["GET", ""], ["GET", "/file"], ["POST", "/complete"],
      ["POST", "/reparse"], ["DELETE", ""],
    ] as const) {
      const response = await app.request(
        `/api/members/${b}/documents/doc-a${suffix}`,
        { method, headers: { cookie: user.cookie } }, env,
      );
      expect(response.status, `${method} ${suffix}`).toBe(404);
      expect(await response.json(), `${method} ${suffix}`).toEqual({ error: "NOT_FOUND" });
    }
  });

  it("红线6：成员 A 文档列表与详情绝不返回成员 B 数据", async () => {
    const user = await registerUser(app, env, "list-isolation@example.com");
    const a = await createMemberFor(user.cookie, "成员A");
    const b = await createMemberFor(user.cookie, "成员B");
    await seedPendingDocument(env, user.userId, a, "doc-a", "f".repeat(64));
    await seedPendingDocument(env, user.userId, b, "doc-b", "1".repeat(64));

    const response = await app.request(`/api/members/${a}/documents`, {
      headers: { cookie: user.cookie },
    }, env);
    expect(response.status).toBe(200);
    const body = await response.json<Array<{ id: string; member_id: string }>>();
    expect(body).toEqual([expect.objectContaining({ id: "doc-a", member_id: a })]);
    expect(body.some((item) => item.id === "doc-b")).toBe(false);
  });

  it("红线7：伪造 body/query member_id 无效，落库只认可信 context", async () => {
    const user = await registerUser(app, env, "forge-member@example.com");
    const a = await createMemberFor(user.cookie, "成员A");
    const b = await createMemberFor(user.cookie, "成员B");

    // 请求打在成员 B 的 presign 上，但 body 与 query 都塞成员 A 的 id 企图越权落库。
    const response = await app.request(
      `/api/members/${b}/documents/presign?member_id=${a}`,
      {
        method: "POST",
        headers: { "content-type": "application/json", cookie: user.cookie },
        body: JSON.stringify({
          member_id: a,
          file_name: "报告.jpg",
          mime_type: "image/jpeg",
          size_bytes: 4,
          sha256: "7".repeat(64),
        }),
      },
      env,
    );
    expect(response.status).toBe(201);

    const row = await env.DB.prepare(
      "SELECT member_id, user_id, r2_key FROM documents WHERE sha256 = ?",
    )
      .bind("7".repeat(64))
      .first<{ member_id: string; user_id: string; r2_key: string }>();
    // 可信身份全部来自 URL 经中间件校验的成员 B；伪造的成员 A 完全无效。
    expect(row).toMatchObject({ member_id: b, user_id: user.userId });
    expect(row?.r2_key).toContain(`/members/${b}/`);
    expect(row?.r2_key).not.toContain(`/members/${a}/`);
  });

  it("红线8：删除成员只清自己的 D1/R2/向量 id，绝不动其他成员", async () => {
    const user = await registerUser(app, env, "member-delete-isolation@example.com");
    const a = await createMemberFor(user.cookie, "成员A");
    const b = await createMemberFor(user.cookie, "成员B");
    await seedPendingDocument(env, user.userId, a, "doc-a", "a".repeat(64));
    await seedPendingDocument(env, user.userId, b, "doc-b", "b".repeat(64));
    // 待删向量 id 由 D1 chunks 表推导（finalizeDeletion 的 SELECT id FROM chunks），而非索引本身；
    // 不种 chunks 行则 deleteByIds 收到空列表、doc-a:0 存活、用例假绿。id 用确定性 `${docId}:${seq}`。
    await seedChunk("doc-a", a, 0);
    await seedChunk("doc-b", b, 0);

    const fake = createFakeVectorIndex();
    Object.assign(env, { VECTORIZE: fake });
    await fake.upsert([
      { id: "doc-a:0", values: [1], metadata: { member_id: a, document_id: "doc-a", doc_date: "2026-01-01" } },
      { id: "doc-b:0", values: [1], metadata: { member_id: b, document_id: "doc-b", doc_date: "2026-01-01" } },
    ]);

    const response = await app.request(
      `/api/members/${a}`,
      { method: "DELETE", headers: { cookie: user.cookie } },
      env,
    );
    expect(response.status).toBe(200);
    // 成员 A 的向量 / R2 / D1 全清；成员 B 的向量与 R2 分毫不动。
    expect(fake.vectors.has("doc-a:0")).toBe(false);
    expect(fake.vectors.has("doc-b:0")).toBe(true);
    expect(await env.BUCKET.head(`users/${user.userId}/members/${a}/doc-a.jpg`)).toBeNull();
    expect(await env.BUCKET.head(`users/${user.userId}/members/${b}/doc-b.jpg`)).not.toBeNull();
  });
});

// 第 3 道防线（规格 3.2）：Vectorize member_id filter + D1 二次过滤 + 运行时越界断言。
// 检索服务此时还没有 HTTP 入口（会话问答在任务 7），故这几条红线直接对 retrieve() 下断言；
// 任务 7 上线 /messages 后仍要保留——它们锁的是检索层本身，不是某个路由。
describe("检索隔离红线", () => {
  it("红线9：facts 趋势层只返回当前成员的事实，绝不掺入另一成员", async () => {
    const user = await registerUser(app, env, "retrieval-facts@example.com");
    const a = await createMemberFor(user.cookie, "成员A");
    const b = await createMemberFor(user.cookie, "成员B");
    await seedDocumentWithStatus({ id: "doc-a", memberId: a, userId: user.userId, parseStatus: "done", sha256: "a".repeat(64) });
    await seedDocumentWithStatus({ id: "doc-b", memberId: b, userId: user.userId, parseStatus: "done", sha256: "b".repeat(64) });
    await seedFact({ id: "f-a", documentId: "doc-a", memberId: a, factDate: "2026-03-01", valueNum: 6.1 });
    await seedFact({ id: "f-b", documentId: "doc-b", memberId: b, factDate: "2026-02-01", valueNum: 19.9 });

    const result = await retrieve({
      db: env.DB,
      ...retrievalDeps(),
      memberId: a,
      userId: user.userId,
      question: "最近血糖变化",
    });

    expect(result.facts.map((fact) => fact.id)).toEqual(["f-a"]);
    expect(result.facts.every((fact) => fact.member_id === a)).toBe(true);
    expect(JSON.stringify(result)).not.toContain("19.9");
  });

  it("红线10：语义层只返回当前成员的片段，另一成员的向量与原文都不出现", async () => {
    const user = await registerUser(app, env, "retrieval-chunks@example.com");
    const a = await createMemberFor(user.cookie, "成员A");
    const b = await createMemberFor(user.cookie, "成员B");
    await seedDocumentWithStatus({ id: "doc-a", memberId: a, userId: user.userId, parseStatus: "done", sha256: "c".repeat(64) });
    await seedDocumentWithStatus({ id: "doc-b", memberId: b, userId: user.userId, parseStatus: "done", sha256: "d".repeat(64) });
    const chunkA = await seedChunk("doc-a", a, 0, "A 的空腹血糖 6.1");
    const chunkB = await seedChunk("doc-b", b, 0, "B 的血压 160/100");
    const deps = retrievalDeps();
    await deps.index.upsert([
      { id: chunkA, values: [1, 2, 3, 4], metadata: { member_id: a, document_id: "doc-a", doc_date: "2026-03-01" } },
      { id: chunkB, values: [1, 2, 3, 4], metadata: { member_id: b, document_id: "doc-b", doc_date: "2026-03-01" } },
    ]);

    const result = await retrieve({ db: env.DB, ...deps, memberId: a, userId: user.userId, question: "最近的检查结论" });

    expect(result.chunks.map((chunk) => chunk.chunk_id)).toEqual([chunkA]);
    expect(result.chunks.every((chunk) => chunk.member_id === a)).toBe(true);
    expect(JSON.stringify(result)).not.toContain("160/100");
  });

  it("红线11：failed/pending/processing/deleting 文档绝不进检索结果", async () => {
    const user = await registerUser(app, env, "retrieval-status@example.com");
    const a = await createMemberFor(user.cookie, "成员A");
    const deps = retrievalDeps();
    const statuses = ["done", "partial", "failed", "pending", "processing", "deleting"];
    for (const [i, status] of statuses.entries()) {
      const documentId = `doc-${status}`;
      await seedDocumentWithStatus({
        id: documentId,
        memberId: a,
        userId: user.userId,
        parseStatus: status,
        sha256: String(i).repeat(64),
      });
      const chunkId = await seedChunk(documentId, a, 0, `${status} 的片段`);
      await seedFact({ id: `f-${status}`, documentId, memberId: a, factDate: "2026-03-01", valueNum: 7 + i });
      await deps.index.upsert([
        { id: chunkId, values: [1, 2, 3, 4], metadata: { member_id: a, document_id: documentId, doc_date: "2026-03-01" } },
      ]);
    }

    const result = await retrieve({ db: env.DB, ...deps, memberId: a, userId: user.userId, question: "最近血糖变化" });

    expect(result.facts.map((fact) => fact.id).sort()).toEqual(["f-done", "f-partial"]);
    expect(result.chunks.map((chunk) => chunk.document_id).sort()).toEqual(["doc-done", "doc-partial"]);
  });

  it("红线12：语义检索必须带 member_id filter——缺失即 MEMBER_FILTER_REQUIRED", async () => {
    const user = await registerUser(app, env, "retrieval-filter@example.com");
    const a = await createMemberFor(user.cookie, "成员A");
    const deps = retrievalDeps();

    // 其一：索引侧强制要求 filter，缺失一律抛错（fake 契约，锁死「无范围查询」这类变异）
    await expect(deps.index.query([1, 2, 3, 4], { topK: 8, returnMetadata: "all" })).rejects.toThrow(
      "MEMBER_FILTER_REQUIRED",
    );

    // 其二：retrieve 实际发出的 query 必带当前成员 filter，故不会触发上面的守卫
    const seen: Array<{ member_id?: string }> = [];
    const spied: FakeVectorIndex = {
      ...deps.index,
      async query(vector, options) {
        seen.push({ member_id: options.filter?.member_id });
        return deps.index.query(vector, options);
      },
    };
    await retrieve({ db: env.DB, index: spied, provider: deps.provider, memberId: a, userId: user.userId, question: "检查" });
    expect(seen).toEqual([{ member_id: a }]);
  });

  it("红线13：向量 metadata 指向另一成员时抛 CrossMemberLeakError，不静默过滤也不返回数据", async () => {
    const user = await registerUser(app, env, "retrieval-leak@example.com");
    const a = await createMemberFor(user.cookie, "成员A");
    const b = await createMemberFor(user.cookie, "成员B");
    await seedDocumentWithStatus({ id: "doc-b", memberId: b, userId: user.userId, parseStatus: "done", sha256: "e".repeat(64) });
    await seedChunk("doc-b", b, 0, "B 的血压 160/100");
    const deps = retrievalDeps();
    deps.index.queryMatches = [
      { id: "doc-b:0", score: 1, metadata: { member_id: b, document_id: "doc-b", doc_date: "2026-03-01" } },
    ];

    const promise = retrieve({ db: env.DB, ...deps, memberId: a, userId: user.userId, question: "检查" });

    await expect(promise).rejects.toBeInstanceOf(CrossMemberLeakError);
    await expect(promise).rejects.toMatchObject({
      code: "CROSS_MEMBER_LEAK",
      expectedMemberId: a,
      actualMemberId: b,
    });
    // 越界即失败：绝不降级成「过滤掉越界命中后继续回答」
    expect(deps.provider.chatCalls).toEqual([]);
  });

  it("红线14：向量 metadata 谎称本成员时，D1 二次过滤仍挡住另一成员的片段", async () => {
    const user = await registerUser(app, env, "retrieval-second-filter@example.com");
    const a = await createMemberFor(user.cookie, "成员A");
    const b = await createMemberFor(user.cookie, "成员B");
    // 正对照：成员 A 自己的一条干净片段。只断言「结果为空」无法区分
    // 「越界行被 D1 谓词挡住」与「语义层压根没查 D1」——后者会让本红线假绿。
    await seedDocumentWithStatus({ id: "doc-a", memberId: a, userId: user.userId, parseStatus: "done", sha256: "9".repeat(64) });
    const cleanChunk = await seedChunk("doc-a", a, 0, "A 的空腹血糖 6.1");
    await seedDocumentWithStatus({ id: "doc-b", memberId: b, userId: user.userId, parseStatus: "done", sha256: "f".repeat(64) });
    await seedChunk("doc-b", b, 0, "B 的血压 160/100");
    const deps = retrievalDeps();
    // metadata 自称成员 A，运行时归属断言无从发现（自称与期望一致）；
    // 只有 chunks.member_id / documents.member_id 两个 D1 谓词能挡住 —— 本红线专钉这一层。
    // 越界行分数更高：谓词一旦失效它就排在首位，期望集合立刻不等。
    deps.index.queryMatches = [
      { id: "doc-b:0", score: 1, metadata: { member_id: a, document_id: "doc-b", doc_date: "2026-03-01" } },
      { id: cleanChunk, score: 0.5, metadata: { member_id: a, document_id: "doc-a", doc_date: "2026-03-01" } },
    ];

    const result = await retrieve({ db: env.DB, ...deps, memberId: a, userId: user.userId, question: "检查" });

    expect(result.chunks.map((chunk) => chunk.chunk_id)).toEqual([cleanChunk]);
    expect(result.hasPersonalData).toBe(true);
    expect(JSON.stringify(result)).not.toContain("160/100");
  });
});

// 第 2 道防线的会话延伸 + assistant 写入侧的最终成员谓词钉子（任务 7）。
// HTTP 层的守卫冗余会掩盖守卫自身失效（CLAUDE.md「静默盲区」），因此除路由级用例外，
// 红线16 直接以 mismatched 入参调用 runChatTurn——模拟上层全部失守时最后一道谓词仍 fail closed。
describe("会话问答隔离红线（任务 7）", () => {
  /** 收集事件的最小 sink；Service 级用例直接喂数组。 */
  function collectingSink(events: ChatStreamEvent[]): ChatTurnSink {
    return async (event) => {
      events.push(event);
    };
  }

  async function messageCount(memberId: string): Promise<number> {
    const row = await env.DB.prepare("SELECT COUNT(*) AS n FROM messages WHERE member_id = ?")
      .bind(memberId)
      .first<{ n: number }>();
    return row?.n ?? -1;
  }

  async function assistantCount(memberId: string): Promise<number> {
    const row = await env.DB
      .prepare("SELECT COUNT(*) AS n FROM messages WHERE member_id = ? AND role = 'assistant'")
      .bind(memberId)
      .first<{ n: number }>();
    return row?.n ?? -1;
  }

  it("红线15：同一用户拿成员 B 的 URL 够成员 A 的会话 → 404，检索与模型零调用、零行写入", async () => {
    const user = await registerUser(app, env, "chat-cross-member@example.com");
    const a = await createMemberFor(user.cookie, "成员A");
    const b = await createMemberFor(user.cookie, "成员B");
    await env.DB.prepare(
      "INSERT INTO conversations (id, member_id, user_id, title, created_at, updated_at) VALUES ('conv-a', ?, ?, '标题', 1, 1)"
    )
      .bind(a, user.userId)
      .run();

    const res = await app.request(
      `/api/members/${b}/conversations/conv-a/messages`,
      {
        method: "POST",
        headers: { "content-type": "application/json", cookie: user.cookie },
        body: JSON.stringify({ content: "问题" }),
      },
      env
    );
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "NOT_FOUND" }); // 404 是普通 JSON：json() 即完整消费

    // 守卫在流启动之前拦截：无 embedding、无对话补全、任何成员名下都没有新消息行
    expect(redLineProvider.embedCalls).toEqual([]);
    expect(redLineProvider.chatStreamCalls).toEqual([]);
    expect(await messageCount(a)).toBe(0);
    expect(await messageCount(b)).toBe(0);
  });

  it("红线16：memberId/conversationId 归属错位直入编排（上层全失守的模拟）→ CONVERSATION_GONE，绝不产生脏 assistant/user 行，绝不调模型", async () => {
    const user = await registerUser(app, env, "chat-service-mismatch@example.com");
    const a = await createMemberFor(user.cookie, "成员A");
    const b = await createMemberFor(user.cookie, "成员B");
    // 会话真实属于成员 A（user_id 正确）；调用方却声明自己在为成员 B 服务。
    const seededUpdatedAt = 12345;
    await env.DB.prepare(
      "INSERT INTO conversations (id, member_id, user_id, title, created_at, updated_at) VALUES ('conv-of-a', ?, ?, '标题', 1, ?)"
    )
      .bind(a, user.userId, seededUpdatedAt)
      .run();
    redLineProvider.chatStreamResults = [[{ type: "done", model: "fake-chat" }]];

    const events: ChatStreamEvent[] = [];
    await runChatTurn(injectChatDeps(), {
      memberId: b,
      userId: user.userId,
      conversationId: "conv-of-a",
      question: "检查",
    }, collectingSink(events));

    // 最终 UPDATE（id+member_id+user_id 三条件）必须 0 命中：只发错误事件收流。
    expect(events.at(-1)).toEqual({ type: "error", code: "CONVERSATION_GONE" });
    expect(events.some((e) => e.type === "message-complete")).toBe(false);
    // 成员 A 的会话原封不动（updated_at 未被错位刷新），成员 B 名下没有凭空出现的消息，
    // A 的会话里更没有挂着 B 名义（或 A 名义）的脏行——三条断言共同杀死「移除最终成员谓词」变异。
    const convRow = await env.DB
      .prepare("SELECT member_id, user_id, updated_at FROM conversations WHERE id = 'conv-of-a'")
      .first<{ member_id: string; user_id: string; updated_at: number }>();
    expect(convRow?.updated_at).toBe(seededUpdatedAt);
    expect(convRow?.member_id).toBe(a);
    expect(await messageCount(b)).toBe(0);
    expect(await messageCount(a)).toBe(0);
    // 隔离失败发生在所有模型调用之前：一次 embedding、一次补全都不得发生
    expect(redLineProvider.embedCalls).toEqual([]);
    expect(redLineProvider.chatStreamCalls).toEqual([]);
  });

  it("红线17：流中途会话成员被改指他人（脏行注入模拟）→ finalize 三条件不命中，绝不写 assistant", async () => {
    // 杀手用例：对应「移除 finalize UPDATE 的成员谓词」变异。touch 与 finalize 同谓词，
    // 单看任何一处的先前命中都无法暴露另一处——只有让归属在两处之间被掉包，成员谓词才可观测。
    const user = await registerUser(app, env, "chat-finalize-predicate@example.com");
    const a = await createMemberFor(user.cookie, "成员A");
    const b = await createMemberFor(user.cookie, "成员B");
    await env.DB.prepare(
      "INSERT INTO conversations (id, member_id, user_id, title, created_at, updated_at) VALUES ('conv-steal', ?, ?, '标题', 1, 1)"
    )
      .bind(a, user.userId)
      .run();
    redLineProvider.chatStreamResults = [
      [
        { type: "token", delta: "片段1" },
        { type: "token", delta: "片段2" },
        { type: "done", model: "fake-chat" },
      ],
    ];

    const events: ChatStreamEvent[] = [];
    let stoleOwnership = false;
    await runChatTurn(injectChatDeps(), {
      memberId: a,
      userId: user.userId,
      conversationId: "conv-steal",
      question: "检查",
    }, async (event) => {
      // 第一个 token 到达时尚未 finalize：此刻把会话偷渡给成员 B（直接 SQL 模拟无法经 API 制造的脏状态）
      if (!stoleOwnership && event.type === "token") {
        stoleOwnership = true;
        await env.DB.prepare("UPDATE conversations SET member_id = ? WHERE id = 'conv-steal'").bind(b).run();
      }
      events.push(event);
    });
    expect(stoleOwnership).toBe(true); // 手术必须真的发生，否则杀手本身失效

    expect(events.at(-1)).toEqual({ type: "error", code: "CONVERSATION_GONE" });
    expect(events.some((e) => e.type === "message-complete")).toBe(false);
    // 任一成员名下都绝不残留 assistant 行；A 名下只允许流开始前合法写入的那条 user 行。
    // （变异下的错误结局：assistant 以 A 的名义写进已被改指 B 的会话 → complete 出现且计数翻倍。）
    expect(await assistantCount(a)).toBe(0);
    expect(await assistantCount(b)).toBe(0);
    expect(await messageCount(a)).toBe(1); // 仅 user 行
    expect(await messageCount(b)).toBe(0);
    const row = await env.DB
      .prepare("SELECT member_id FROM conversations WHERE id = 'conv-steal'")
      .first<{ member_id: string }>();
    expect(row?.member_id).toBe(b); // 掉包确实生效过——不是靠没写成而假绿
  });

  it("红线18：用户 B 拿自己的 cookie 走用户 A 的消息端点 → 404，模型零调用、库零变化", async () => {
    const owner = await registerUser(app, env, "chat-owner@example.com");
    const intruder = await registerUser(app, env, "chat-intruder@example.com");
    const ownerMember = await createMemberFor(owner.cookie, "A的妈妈");
    await env.DB.prepare(
      "INSERT INTO conversations (id, member_id, user_id, title, created_at, updated_at) VALUES ('conv-x', ?, ?, '标题', 1, 1)"
    )
      .bind(ownerMember, owner.userId)
      .run();

    const res = await app.request(
      `/api/members/${ownerMember}/conversations/conv-x/messages`,
      {
        method: "POST",
        headers: { "content-type": "application/json", cookie: intruder.cookie },
        body: JSON.stringify({ content: "问题" }),
      },
      env
    );
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "NOT_FOUND" });

    expect(redLineProvider.embedCalls).toEqual([]);
    expect(redLineProvider.chatStreamCalls).toEqual([]);
    const row = await env.DB.prepare("SELECT updated_at FROM conversations WHERE id = 'conv-x'").first<{ updated_at: number }>();
    expect(row?.updated_at).toBe(1); // 连活跃时间都没被触碰
  });

  it("红线19：检索期检出越界，经消息端点全链路以 CROSS_MEMBER_LEAK 中断——不调补全、不写 assistant、不外泄成员 id 与他人正文", async () => {
    // 红线13 只钉 retrieve() 本身；本条补上「从 HTTP 消息端点进入」的全链路口径：
    // 稳定码必须原样出到 SSE，且错误载荷只能是 code——CrossMemberLeakError 的 expected/actual
    // 成员 id 是可枚举 own props，一旦有人 JSON.stringify(err) 就会把成员 id 送到客户端。
    const user = await registerUser(app, env, "chat-route-leak@example.com");
    const a = await createMemberFor(user.cookie, "成员A");
    const b = await createMemberFor(user.cookie, "成员B");
    await env.DB.prepare(
      "INSERT INTO conversations (id, member_id, user_id, title, created_at, updated_at) VALUES ('conv-leak', ?, ?, '标题', 1, 1)"
    )
      .bind(a, user.userId)
      .run();
    // 成员 B 的真实可检索资料：越界一旦被降级成「过滤后继续回答」，这段正文就会进上下文
    await seedDocumentWithStatus({ id: "doc-b", memberId: b, userId: user.userId, parseStatus: "done", sha256: "b".repeat(64) });
    await seedChunk("doc-b", b, 0, "B 的血压 160/100");
    redLineIndex.queryMatches = [
      { id: "doc-b:0", score: 1, metadata: { member_id: b, document_id: "doc-b", doc_date: "2026-03-01" } },
    ];
    redLineProvider.chatStreamResults = [[{ type: "token", delta: "不该出现的回答" }, { type: "done", model: "fake-chat" }]];

    const res = await app.request(
      `/api/members/${a}/conversations/conv-leak/messages`,
      {
        method: "POST",
        headers: { "content-type": "application/json", cookie: user.cookie },
        body: JSON.stringify({ content: "最近的检查结论" }),
      },
      env
    );
    expect(res.status).toBe(200); // 守卫放行（会话确属该成员）：越界只可能在检索期被检出
    const text = await res.text(); // SSE 必须完整消费

    // 出口只有稳定码，且整条流里不得出现成员 B 的 id 或正文；complete 一律不发
    expect(text).toContain('"code":"CROSS_MEMBER_LEAK"');
    expect(text).not.toContain("message-complete");
    expect(text).not.toContain(b);
    expect(text).not.toContain("160/100");
    // 越界检出发生在补全之前：embedding 已发生一次（证明确实走到了语义层，不是提前 bail 的假绿），
    // 但一次 chatStream 都没有——绝不带着越界数据调模型。
    expect(redLineProvider.embedCalls).toHaveLength(1);
    expect(redLineProvider.chatStreamCalls).toEqual([]);
    // 落库：只有编排步骤 ② 合法写下的那条 user 行，任何成员名下都没有 assistant
    expect(await messageCount(a)).toBe(1);
    expect(await messageCount(b)).toBe(0);
    expect(await assistantCount(a)).toBe(0);
    expect(await assistantCount(b)).toBe(0);
  });
});

// D1 探针：只对本文件关心的那条 JOIN 查询返回伪造行，其余语句照实转发。
// 与 Task 3 `source-memory.test.ts` 里的手法一致（该文件不导出它，这里照抄）。
// 用途是单独证伪「返回行逐行断言」这道第二道防线——真实 D1 上 SQL 谓词已把
// 越界行挡在外面，断言路径不可达（见红线 21 注释）。
function createDbProbe(
  base: D1Database,
  overrides: Array<{ match: string; results: unknown[] }> = []
): { db: D1Database; statements: string[] } {
  const statements: string[] = [];
  const db = {
    prepare(sql: string) {
      statements.push(sql);
      const override = overrides.find((item) => sql.includes(item.match));
      if (!override) return base.prepare(sql);
      const stub = {
        bind: () => stub,
        all: async () => ({ results: override.results, success: true, meta: {} }),
        first: async () => override.results[0] ?? null,
        run: async () => ({ success: true, meta: {} }),
        raw: async () => [],
      };
      return stub;
    },
  } as unknown as D1Database;
  return { db, statements };
}

// 直接伪造一条 assistant 消息的 citations 行（JSON 快照，不受 SQL 谓词约束），
// 模拟「会话历史里引用了一个本不该被引用的 chunk_id」。
async function seedAssistantMessageWithCitations(args: {
  conversationId: string;
  memberId: string;
  citations: string;
}): Promise<void> {
  await env.DB.prepare(
    `INSERT INTO messages (id, conversation_id, member_id, role, content, citations, created_at)
     VALUES (?, ?, ?, 'assistant', '回答', ?, ?)`
  )
    .bind(crypto.randomUUID(), args.conversationId, args.memberId, args.citations, Date.now())
    .run();
}

describe("历史来源回查的成员隔离（红线 20–21）", () => {
  it("红线 20：A 的会话 citations 混入 B 的 chunk_id 时该 chunk 被 SQL 谓词挡掉，绝不进 A 的来源集", async () => {
    // 两个用户各有一位成员；B 有一份可检索文档 + chunk。
    const aUser = await registerUser(app, env, "src-mem-a@example.com");
    const bUser = await registerUser(app, env, "src-mem-b@example.com");
    const memberA = await createMemberFor(aUser.cookie, "A的妈妈");
    const memberB = await createMemberFor(bUser.cookie, "B的爸爸");

    // B 的文档（done 状态，可检索）与其 chunk doc-b:0
    await seedDocumentWithStatus({ id: "doc-b", memberId: memberB, userId: bUser.userId, parseStatus: "done", sha256: "b".repeat(64) });
    const bChunk = await seedChunk("doc-b", memberB, 0, "B 的血压 160/100");

    // 会话 conv-a 属 A；伪造其 assistant 消息的 citations 混入 B 的 chunk id
    // （chunk_id 来自 JSON 快照，不受 SQL 谓词约束——这是本红线的攻击面）。
    await env.DB.prepare(
      "INSERT INTO conversations (id, member_id, user_id, title, created_at, updated_at) VALUES (?, ?, ?, '标题', 1, 1)"
    ).bind("conv-a", memberA, aUser.userId).run();
    await seedAssistantMessageWithCitations({
      conversationId: "conv-a",
      memberId: memberA,
      citations: `[{"doc_id":"doc-b","chunk_id":"${bChunk}","doc_name":"B 的化验单.jpg","doc_date":"2026-03-01","quote":"B 的血压","char_start":0,"char_end":10}]`,
    });

    // 正对照：B 自己能取到自己的 chunk（确认 seed 成功、避免「返回空」是 seed 失败造成的假绿）
    const ownSources = await loadHistoricalSources(env.DB, memberB, bUser.userId, [bChunk]);
    expect(ownSources).toHaveLength(1);
    expect(ownSources[0].chunk_id).toBe(bChunk);

    // A 的来源集里绝不能出现 B 的 chunk：SQL 成员谓词（c.member_id/d.member_id/d.user_id）挡住，
    // 缺行是「来源失效」不是越界——静默返回空，绝不抛错、绝不把 B 的正文喂给 A。
    const aSources = await loadHistoricalSources(env.DB, memberA, aUser.userId, [bChunk]);
    expect(aSources).toEqual([]);
    expect(JSON.stringify(aSources)).not.toContain("160/100");
  });

  it("红线 21：绕过谓词的伪造行触发 CrossMemberLeakError（fail closed 第二道防线）", async () => {
    // 真实 D1 上 SQL 谓词已挡住越界行，行级断言不可达（与 Task 3 同款结论）。
    // 用 createDbProbe 伪造「谓词被绕过」的返回行，钉住逐行断言仍 fail closed。
    const bUser = await registerUser(app, env, "src-mem-c@example.com");
    const memberB = await createMemberFor(bUser.cookie, "B的爸爸");
    await seedDocumentWithStatus({ id: "doc-b", memberId: memberB, userId: bUser.userId, parseStatus: "done", sha256: "b".repeat(64) });
    const bChunk = await seedChunk("doc-b", memberB, 0, "B 的血压 160/100");

    // 探针：JOIN 查询返回一条 member_id 越界（指向 B）的伪造行；
    // 若谓词被绕过且逐行断言缺失，loadHistoricalSources 会静默放行 B 的正文——本红线要防的就是这个。
    const probe = createDbProbe(env.DB, [
      {
        match: "FROM chunks c",
        results: [
          {
            id: bChunk,
            document_id: "doc-b",
            member_id: memberB, // 伪造：chunks 侧越界（与调用方声明的 member-a 不符）
            text: "B 的血压 160/100",
            char_start: 0,
            char_end: 10,
            doc_member_id: memberB,
            file_name: "B 的化验单.jpg",
            doc_date: "2026-03-01",
          },
        ],
      },
    ]);
    await expect(
      loadHistoricalSources(probe.db, "member-a", "user-a", [bChunk])
    ).rejects.toBeInstanceOf(CrossMemberLeakError);
  });
});
