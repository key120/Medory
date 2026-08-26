import { env, applyD1Migrations } from "cloudflare:test";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { app } from "../src/index";
import { registerUser, seedPendingDocument } from "./helpers";
import { FakeLLMProvider, createFakeVectorIndex, type FakeVectorIndex } from "./fakes";
import { CrossMemberLeakError, retrieve } from "../src/services/retrieval";

beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
});
beforeEach(async () => {
  // 子→父顺序清 D1（document_facts/chunks → documents → members → users），并整桶清空 R2；
  // 否则文档类用例重复执行会互相污染。D1 exec 要求每条语句单独一行。
  await env.DB.exec(
    "DELETE FROM document_facts;\nDELETE FROM chunks;\nDELETE FROM documents;\nDELETE FROM members;\nDELETE FROM users;",
  );
  let cursor: string | undefined;
  do {
    const page = await env.BUCKET.list({ cursor });
    if (page.objects.length) await env.BUCKET.delete(page.objects.map((item) => item.key));
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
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
    await seedDocumentWithStatus({ id: "doc-b", memberId: b, userId: user.userId, parseStatus: "done", sha256: "f".repeat(64) });
    await seedChunk("doc-b", b, 0, "B 的血压 160/100");
    const deps = retrievalDeps();
    // metadata 自称成员 A，运行时归属断言无从发现（自称与期望一致）；
    // 只有 chunks.member_id / documents.member_id 两个 D1 谓词能挡住 —— 本红线专钉这一层。
    deps.index.queryMatches = [
      { id: "doc-b:0", score: 1, metadata: { member_id: a, document_id: "doc-b", doc_date: "2026-03-01" } },
    ];

    const result = await retrieve({ db: env.DB, ...deps, memberId: a, userId: user.userId, question: "检查" });

    expect(result.chunks).toEqual([]);
    expect(result.hasPersonalData).toBe(false);
    expect(JSON.stringify(result)).not.toContain("160/100");
  });
});
