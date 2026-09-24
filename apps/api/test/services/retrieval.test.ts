import { env, applyD1Migrations } from "cloudflare:test";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { FakeLLMProvider, createFakeVectorIndex, type FakeVectorIndex } from "../fakes";
import { CrossMemberLeakError, RetrievalError, retrieve } from "../../src/services/retrieval";

beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
});
beforeEach(async () => {
  // 子→父顺序清表（document_facts/chunks → documents → members → users）；
  // D1 exec 要求每条语句单独一行。本文件不建会话/消息，故不涉及 0004 两表。
  await env.DB.exec(
    "DELETE FROM document_facts;\nDELETE FROM chunks;\nDELETE FROM documents;\nDELETE FROM members;\nDELETE FROM users;"
  );
  sha256Counter = 0;
});

const USER = "user-1";
const OTHER_USER = "user-2";
const MEMBER_A = "member-a";
const MEMBER_B = "member-b";

// 同成员 sha256 唯一索引要求每份文档 sha 不同；用计数器派生稳定的 64 位十六进制。
let sha256Counter = 0;
function nextSha256(): string {
  sha256Counter += 1;
  return sha256Counter.toString(16).padStart(64, "0");
}

async function seedUser(userId: string): Promise<void> {
  await env.DB.prepare("INSERT INTO users (id, email, created_at) VALUES (?, ?, ?)")
    .bind(userId, `${userId}@example.com`, Date.now())
    .run();
}

async function seedMember(args: {
  id: string;
  userId: string;
  name: string;
  chronicConditions?: string[];
  allergies?: string[];
  longTermMeds?: string[];
}): Promise<void> {
  await env.DB.prepare(
    `INSERT INTO members
       (id, user_id, name, gender, birth_date, chronic_conditions, allergies, long_term_meds, notes, created_at, updated_at)
     VALUES (?, ?, ?, 'female', '1968-05-02', ?, ?, ?, '备注', ?, ?)`
  )
    .bind(
      args.id,
      args.userId,
      args.name,
      JSON.stringify(args.chronicConditions ?? []),
      JSON.stringify(args.allergies ?? []),
      JSON.stringify(args.longTermMeds ?? []),
      Date.now(),
      Date.now()
    )
    .run();
}

async function seedDocument(args: {
  id: string;
  memberId: string;
  userId: string;
  parseStatus: string;
  fileName?: string;
  docDate?: string | null;
}): Promise<void> {
  await env.DB.prepare(
    `INSERT INTO documents
       (id, member_id, user_id, r2_key, file_name, mime_type, size_bytes, sha256, doc_date, parse_status, created_at)
     VALUES (?, ?, ?, ?, ?, 'image/jpeg', 4, ?, ?, ?, ?)`
  )
    .bind(
      args.id,
      args.memberId,
      args.userId,
      `users/${args.userId}/members/${args.memberId}/${args.id}.jpg`,
      args.fileName ?? "化验单.jpg",
      nextSha256(),
      args.docDate === undefined ? "2026-03-01" : args.docDate,
      args.parseStatus,
      Date.now()
    )
    .run();
}

// chunk id 遵循确定性 `${documentId}:${seq}`（同时是向量 id）。member_id 可故意与文档不一致，
// 用于证明冗余列参与二次过滤。
async function seedChunk(args: {
  documentId: string;
  memberId: string;
  seq: number;
  text?: string;
  charStart?: number;
  charEnd?: number;
}): Promise<string> {
  const id = `${args.documentId}:${args.seq}`;
  await env.DB.prepare(
    "INSERT INTO chunks (id, document_id, member_id, seq, text, char_start, char_end) VALUES (?, ?, ?, ?, ?, ?, ?)"
  )
    .bind(id, args.documentId, args.memberId, args.seq, args.text ?? "空腹血糖 8.9 mmol/L", args.charStart ?? 0, args.charEnd ?? 18)
    .run();
  return id;
}

async function seedFact(args: {
  id: string;
  documentId: string;
  memberId: string;
  name?: string;
  nameNorm: string | null;
  valueNum?: number | null;
  abnormalFlag?: "high" | "low" | "normal" | null;
  factDate: string;
  sourceQuote?: string;
  charStart?: number | null;
  charEnd?: number | null;
}): Promise<void> {
  await env.DB.prepare(
    `INSERT INTO document_facts
       (id, document_id, member_id, category, name, name_norm, value_num, value_text, unit,
        ref_low, ref_high, abnormal_flag, fact_date, source_quote, char_start, char_end)
     VALUES (?, ?, ?, 'lab', ?, ?, ?, NULL, 'mmol/L', NULL, NULL, ?, ?, ?, ?, ?)`
  )
    .bind(
      args.id,
      args.documentId,
      args.memberId,
      args.name ?? "空腹血糖",
      args.nameNorm,
      args.valueNum ?? null,
      args.abnormalFlag ?? null,
      args.factDate,
      args.sourceQuote ?? "空腹血糖 8.9",
      args.charStart ?? 0,
      args.charEnd ?? 8
    )
    .run();
}

// 把一条 chunk 的向量放进 fake 索引（默认 query 路径按 metadata.member_id 过滤）。
async function seedVector(index: FakeVectorIndex, chunkId: string, memberId: string, documentId: string, docDate = "2026-03-01"): Promise<void> {
  await index.upsert([{ id: chunkId, values: [1, 2, 3, 4], metadata: { member_id: memberId, document_id: documentId, doc_date: docDate } }]);
}

/**
 * D1 探针：记录全部 prepare 的 SQL，可按 SQL 片段替换 `all()` 的返回行，并统计**实际生效**的
 * override 次数。
 *
 * 用途一（记录）：证明空命中时只发出了画像那一条查询，根本没有 chunks 往返（肯定式断言：
 * 语句数恰为 1 且就是画像查询——SQL 文本漂移时会变红，不会静默真空通过）。
 * 用途二（投毒）：SQL 双过滤在位时，越界行根本不会被返回，第 3 道防线的**运行时断言**
 * 因此无法被黑盒用例触达。探针直接喂入越界行，使「运行时断言」与「SQL 谓词」两层
 * 各自独立可证伪（同规格 3.2「逐层独立」，与 conversations.test.ts 的守卫探针同思路）。
 * 它只证明断言有效，**不**证明生产 SQL 真的带着谓词——后者由本文件的黑盒用例锁定。
 *
 * match 是对生产 SQL 文本的耦合（"FROM chunks" / "FROM document_facts"）。失配不会造成假绿：
 * 每个投毒用例都断言 `overrideHits()` 恰为 1，把「override 真的生效了」变成构造上的保证；
 * 且失配时查询会落到真实 D1、查不到越界行，`rejects` 断言随即响亮失败。
 */
function createDbProbe(
  base: D1Database,
  overrides: Array<{ match: string; results: unknown[] }> = []
): { db: D1Database; statements: string[]; overrideHits: () => number } {
  const statements: string[] = [];
  let overrideHits = 0;
  const db = {
    prepare(sql: string) {
      statements.push(sql);
      const override = overrides.find((item) => sql.includes(item.match));
      if (!override) return base.prepare(sql);
      overrideHits += 1;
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
  return { db, statements, overrideHits: () => overrideHits };
}

interface Deps {
  db: D1Database;
  index: FakeVectorIndex;
  provider: FakeLLMProvider;
}

function createDeps(db: D1Database = env.DB): Deps {
  return { db, index: createFakeVectorIndex(), provider: new FakeLLMProvider() };
}

// 两个成员 + 归属用户的最小画像，绝大多数用例的公共前置。
async function seedTwoMembers(): Promise<void> {
  await seedUser(USER);
  await seedMember({ id: MEMBER_A, userId: USER, name: "妈妈", chronicConditions: ["2型糖尿病"], allergies: ["青霉素"] });
  await seedMember({ id: MEMBER_B, userId: USER, name: "爸爸", chronicConditions: ["高血压"] });
}

describe("retrieve · 第 1 层成员画像", () => {
  it("每次必读当前成员画像，数组字段还原且绝不掺入另一成员", async () => {
    await seedTwoMembers();
    const deps = createDeps();

    const result = await retrieve({ ...deps, memberId: MEMBER_A, userId: USER, question: "你好" });

    expect(result.member.id).toBe(MEMBER_A);
    expect(result.member.name).toBe("妈妈");
    expect(result.member.name).not.toBe("爸爸");
    expect(result.member.chronic_conditions).toEqual(["2型糖尿病"]);
    expect(result.member.allergies).toEqual(["青霉素"]);
    expect(result.member.long_term_meds).toEqual([]);
    // 整个返回体不含另一成员的任何痕迹
    expect(JSON.stringify(result)).not.toContain("爸爸");
    expect(JSON.stringify(result)).not.toContain("高血压");
  });

  it("成员不存在时在任何模型调用之前抛错（embed 未被调用）", async () => {
    await seedTwoMembers();
    const deps = createDeps();

    await expect(
      retrieve({ ...deps, memberId: "member-missing", userId: USER, question: "最近血糖变化" })
    ).rejects.toBeInstanceOf(RetrievalError);
    expect(deps.provider.embedCalls).toEqual([]);
  });

  it("成员存在但属于他人时同样在 embed 之前抛错（fail closed，不降级为只按主键查）", async () => {
    await seedTwoMembers();
    await seedUser(OTHER_USER);
    const deps = createDeps();

    await expect(
      retrieve({ ...deps, memberId: MEMBER_A, userId: OTHER_USER, question: "最近血糖变化" })
    ).rejects.toMatchObject({ code: "MEMBER_NOT_FOUND" });
    expect(deps.provider.embedCalls).toEqual([]);
    expect(deps.provider.chatCalls).toEqual([]);
    expect(deps.provider.visionCalls).toEqual([]);
  });
});

describe("retrieve · 第 2 层 facts 趋势层", () => {
  it("趋势问题只返回当前成员的 facts，按 fact_date 倒序", async () => {
    await seedTwoMembers();
    await seedDocument({ id: "doc-a", memberId: MEMBER_A, userId: USER, parseStatus: "done" });
    await seedDocument({ id: "doc-b", memberId: MEMBER_B, userId: USER, parseStatus: "done" });
    await seedFact({ id: "f-a-old", documentId: "doc-a", memberId: MEMBER_A, nameNorm: "glucose_fasting", valueNum: 6.1, factDate: "2026-01-01" });
    await seedFact({ id: "f-a-new", documentId: "doc-a", memberId: MEMBER_A, nameNorm: "glucose_fasting", valueNum: 8.9, factDate: "2026-03-01" });
    await seedFact({ id: "f-b", documentId: "doc-b", memberId: MEMBER_B, nameNorm: "glucose_fasting", valueNum: 19.9, factDate: "2026-02-01" });
    const deps = createDeps();

    const result = await retrieve({ ...deps, memberId: MEMBER_A, userId: USER, question: "最近血糖变化大吗" });

    expect(result.facts.map((fact) => fact.id)).toEqual(["f-a-new", "f-a-old"]);
    expect(result.facts.every((fact) => fact.member_id === MEMBER_A)).toBe(true);
    expect(result.facts.some((fact) => fact.value_num === 19.9)).toBe(false);
    expect(result.facts[0]).toMatchObject({
      document_id: "doc-a",
      name: "空腹血糖",
      name_norm: "glucose_fasting",
      value_num: 8.9,
      unit: "mmol/L",
      fact_date: "2026-03-01",
      source_quote: "空腹血糖 8.9",
      char_start: 0,
      char_end: 8,
    });
    expect(result.hasPersonalData).toBe(true);
  });

  it("同日期 facts 按 id 稳定排序", async () => {
    await seedTwoMembers();
    await seedDocument({ id: "doc-a", memberId: MEMBER_A, userId: USER, parseStatus: "done" });
    await seedFact({ id: "f-b", documentId: "doc-a", memberId: MEMBER_A, nameNorm: "glucose_fasting", factDate: "2026-03-01" });
    await seedFact({ id: "f-a", documentId: "doc-a", memberId: MEMBER_A, nameNorm: "glucose_fasting", factDate: "2026-03-01" });
    const deps = createDeps();

    const result = await retrieve({ ...deps, memberId: MEMBER_A, userId: USER, question: "血糖趋势如何" });

    expect(result.facts.map((fact) => fact.id)).toEqual(["f-a", "f-b"]);
  });

  it("只有指标名、没有趋势词 → 不进 facts 层", async () => {
    await seedTwoMembers();
    await seedDocument({ id: "doc-a", memberId: MEMBER_A, userId: USER, parseStatus: "done" });
    await seedFact({ id: "f-a", documentId: "doc-a", memberId: MEMBER_A, nameNorm: "glucose_fasting", factDate: "2026-03-01" });
    const deps = createDeps();

    const result = await retrieve({ ...deps, memberId: MEMBER_A, userId: USER, question: "血糖高需要吃药吗" });

    expect(result.facts).toEqual([]);
  });

  it("只有趋势词、没有指标名 → 不进 facts 层", async () => {
    await seedTwoMembers();
    await seedDocument({ id: "doc-a", memberId: MEMBER_A, userId: USER, parseStatus: "done" });
    await seedFact({ id: "f-a", documentId: "doc-a", memberId: MEMBER_A, nameNorm: "glucose_fasting", factDate: "2026-03-01" });
    const deps = createDeps();

    const result = await retrieve({ ...deps, memberId: MEMBER_A, userId: USER, question: "最近的检查结论怎么样" });

    expect(result.facts).toEqual([]);
  });

  it("未配置的名称不触发 facts 层（normalizeMedicalTerm 精确匹配，不模糊猜）", async () => {
    await seedTwoMembers();
    await seedDocument({ id: "doc-a", memberId: MEMBER_A, userId: USER, parseStatus: "done" });
    await seedFact({ id: "f-a", documentId: "doc-a", memberId: MEMBER_A, nameNorm: "glucose_fasting", factDate: "2026-03-01" });
    const deps = createDeps();

    const result = await retrieve({ ...deps, memberId: MEMBER_A, userId: USER, question: "最近心情变化很大" });

    expect(result.facts).toEqual([]);
  });

  it("英文缩写别名要求词边界：watch 里的 tc 不算 TC，独立的 TC 才算", async () => {
    await seedTwoMembers();
    await seedDocument({ id: "doc-a", memberId: MEMBER_A, userId: USER, parseStatus: "done" });
    await seedFact({
      id: "f-tc",
      documentId: "doc-a",
      memberId: MEMBER_A,
      name: "总胆固醇",
      nameNorm: "cholesterol_total",
      factDate: "2026-03-01",
    });
    const deps = createDeps();

    const noise = await retrieve({ ...deps, memberId: MEMBER_A, userId: USER, question: "最近 watch 上的数据变化" });
    expect(noise.facts).toEqual([]);

    const hit = await retrieve({ ...deps, memberId: MEMBER_A, userId: USER, question: "TC 最近变化" });
    expect(hit.facts.map((fact) => fact.id)).toEqual(["f-tc"]);
  });

  it("facts 层排除不可检索状态文档（只留 done / partial）", async () => {
    await seedTwoMembers();
    for (const status of ["done", "partial", "failed", "pending", "processing", "deleting"]) {
      await seedDocument({ id: `doc-${status}`, memberId: MEMBER_A, userId: USER, parseStatus: status });
      await seedFact({
        id: `f-${status}`,
        documentId: `doc-${status}`,
        memberId: MEMBER_A,
        nameNorm: "glucose_fasting",
        factDate: "2026-03-01",
      });
    }
    const deps = createDeps();

    const result = await retrieve({ ...deps, memberId: MEMBER_A, userId: USER, question: "最近血糖变化" });

    expect(result.facts.map((fact) => fact.id).sort()).toEqual(["f-done", "f-partial"]);
  });

  it("文档 user_id 属他人的脏行不进 facts（钉住 documents.user_id 谓词）", async () => {
    await seedTwoMembers();
    await seedUser(OTHER_USER);
    // 正对照：同一成员的一条干净 fact。没有它，`toEqual([])` 就无法区分
    // 「脏行被谓词挡住」与「facts 层压根没查」——后者是假绿，谓词失效也照样通过。
    await seedDocument({ id: "doc-clean", memberId: MEMBER_A, userId: USER, parseStatus: "done" });
    await seedFact({ id: "f-clean", documentId: "doc-clean", memberId: MEMBER_A, nameNorm: "glucose_fasting", factDate: "2026-03-01" });
    // member_id 仍是本人成员，但文档的冗余 user_id 属于他人 —— 必须被二次过滤挡住。
    // 日期比干净行更新：谓词一旦失效，脏行会排在结果首位，与期望集合立刻不等。
    await seedDocument({ id: "doc-dirty", memberId: MEMBER_A, userId: OTHER_USER, parseStatus: "done" });
    await seedFact({ id: "f-dirty", documentId: "doc-dirty", memberId: MEMBER_A, nameNorm: "glucose_fasting", factDate: "2026-03-20" });
    const deps = createDeps();

    const result = await retrieve({ ...deps, memberId: MEMBER_A, userId: USER, question: "最近血糖变化" });

    expect(result.facts.map((fact) => fact.id)).toEqual(["f-clean"]);
    const alive = await env.DB.prepare("SELECT id FROM document_facts WHERE id = 'f-dirty'").first();
    expect(alive).not.toBeNull();
  });
});

describe("retrieve · 第 3 层 Vectorize 语义层", () => {
  it("查询参数固定为 topK=8 / member_id filter / returnMetadata=all，且只 embed 一次", async () => {
    await seedTwoMembers();
    const deps = createDeps();
    const querySpy = vi.spyOn(deps.index, "query");

    await retrieve({ ...deps, memberId: MEMBER_A, userId: USER, question: "最近的检查结论" });

    expect(querySpy).toHaveBeenCalledTimes(1);
    expect(querySpy).toHaveBeenCalledWith(
      expect.any(Array),
      expect.objectContaining({ topK: 8, filter: { member_id: MEMBER_A }, returnMetadata: "all" })
    );
    expect(deps.provider.embedCalls).toEqual([["最近的检查结论"]]);
  });

  it("命中映射 doc_name / doc_date / 偏移，按分数降序并按 chunk id 去重", async () => {
    await seedTwoMembers();
    await seedDocument({ id: "doc-a", memberId: MEMBER_A, userId: USER, parseStatus: "done", fileName: "化验单.pdf", docDate: "2026-03-01" });
    await seedChunk({ documentId: "doc-a", memberId: MEMBER_A, seq: 0, text: "空腹血糖 8.9 mmol/L", charStart: 0, charEnd: 18 });
    await seedChunk({ documentId: "doc-a", memberId: MEMBER_A, seq: 1, text: "血压 130/85 mmHg", charStart: 18, charEnd: 32 });
    const deps = createDeps();
    // 注入乱序 + 重复命中：实现必须按分数降序并保留最高分那条
    deps.index.queryMatches = [
      { id: "doc-a:1", score: 0.4, metadata: { member_id: MEMBER_A, document_id: "doc-a", doc_date: "2026-03-01" } },
      { id: "doc-a:0", score: 0.9, metadata: { member_id: MEMBER_A, document_id: "doc-a", doc_date: "2026-03-01" } },
      { id: "doc-a:0", score: 0.2, metadata: { member_id: MEMBER_A, document_id: "doc-a", doc_date: "2026-03-01" } },
    ];

    const result = await retrieve({ ...deps, memberId: MEMBER_A, userId: USER, question: "检查" });

    expect(result.chunks).toEqual([
      {
        chunk_id: "doc-a:0",
        document_id: "doc-a",
        member_id: MEMBER_A,
        text: "空腹血糖 8.9 mmol/L",
        doc_name: "化验单.pdf",
        doc_date: "2026-03-01",
        char_start: 0,
        char_end: 18,
        score: 0.9,
      },
      {
        chunk_id: "doc-a:1",
        document_id: "doc-a",
        member_id: MEMBER_A,
        text: "血压 130/85 mmHg",
        doc_name: "化验单.pdf",
        doc_date: "2026-03-01",
        char_start: 18,
        char_end: 32,
        score: 0.4,
      },
    ]);
    expect(result.hasPersonalData).toBe(true);
  });

  it("doc_date 为 null 的文档：chunk.doc_date 为 null，不外泄 metadata 的空串占位", async () => {
    await seedTwoMembers();
    await seedDocument({ id: "doc-a", memberId: MEMBER_A, userId: USER, parseStatus: "partial", docDate: null });
    const chunkId = await seedChunk({ documentId: "doc-a", memberId: MEMBER_A, seq: 0 });
    const deps = createDeps();
    // 索引侧无日期时存空字符串占位（indexer.ts），检索结果必须回到 D1 的 null
    await seedVector(deps.index, chunkId, MEMBER_A, "doc-a", "");

    const result = await retrieve({ ...deps, memberId: MEMBER_A, userId: USER, question: "检查" });

    expect(result.chunks).toHaveLength(1);
    expect(result.chunks[0].doc_date).toBeNull();
  });

  it("chunks 层排除不可检索状态文档（只留 done / partial）", async () => {
    await seedTwoMembers();
    const deps = createDeps();
    for (const status of ["done", "partial", "failed", "pending", "processing", "deleting"]) {
      const documentId = `doc-${status}`;
      await seedDocument({ id: documentId, memberId: MEMBER_A, userId: USER, parseStatus: status });
      const chunkId = await seedChunk({ documentId, memberId: MEMBER_A, seq: 0 });
      await seedVector(deps.index, chunkId, MEMBER_A, documentId);
    }

    const result = await retrieve({ ...deps, memberId: MEMBER_A, userId: USER, question: "检查结论" });

    expect(result.chunks.map((chunk) => chunk.document_id).sort()).toEqual(["doc-done", "doc-partial"]);
  });

  it("另一成员的向量不进本成员结果（默认 fake 路径按 member filter）", async () => {
    await seedTwoMembers();
    await seedDocument({ id: "doc-a", memberId: MEMBER_A, userId: USER, parseStatus: "done" });
    await seedDocument({ id: "doc-b", memberId: MEMBER_B, userId: USER, parseStatus: "done" });
    const chunkA = await seedChunk({ documentId: "doc-a", memberId: MEMBER_A, seq: 0, text: "A 的血糖" });
    const chunkB = await seedChunk({ documentId: "doc-b", memberId: MEMBER_B, seq: 0, text: "B 的血压" });
    const deps = createDeps();
    await seedVector(deps.index, chunkA, MEMBER_A, "doc-a");
    await seedVector(deps.index, chunkB, MEMBER_B, "doc-b");

    const result = await retrieve({ ...deps, memberId: MEMBER_A, userId: USER, question: "检查结论" });

    expect(result.chunks.map((chunk) => chunk.chunk_id)).toEqual([chunkA]);
    expect(JSON.stringify(result)).not.toContain("B 的血压");
  });

  it("向量 metadata 谎称本成员、id 却指向另一成员的 chunk → D1 二次过滤挡住，只留本成员的片段", async () => {
    await seedTwoMembers();
    // 正对照：成员 A 自己的一条干净片段。`toEqual([])` 无法区分「越界行被谓词挡住」与
    // 「语义层的 D1 读取压根没发生」，所以断言结果**恰好**只剩干净行。
    await seedDocument({ id: "doc-a", memberId: MEMBER_A, userId: USER, parseStatus: "done", fileName: "A的化验单.pdf" });
    const cleanChunk = await seedChunk({ documentId: "doc-a", memberId: MEMBER_A, seq: 0, text: "A 的空腹血糖 6.1" });
    await seedDocument({ id: "doc-b", memberId: MEMBER_B, userId: USER, parseStatus: "done", fileName: "B的化验单.pdf" });
    await seedChunk({ documentId: "doc-b", memberId: MEMBER_B, seq: 0, text: "B 的血压 160/100" });
    const deps = createDeps();
    // metadata 自称成员 A，归属断言无从发现；只有 chunks.member_id / documents.member_id
    // 两个谓词能挡住它。这是「D1 二次过滤」这一层唯一的黑盒证人。
    // 越界行分数更高：谓词失效时它会排在首位，与期望集合立刻不等。
    deps.index.queryMatches = [
      { id: "doc-b:0", score: 1, metadata: { member_id: MEMBER_A, document_id: "doc-b", doc_date: "2026-03-01" } },
      { id: cleanChunk, score: 0.5, metadata: { member_id: MEMBER_A, document_id: "doc-a", doc_date: "2026-03-01" } },
    ];

    const result = await retrieve({ ...deps, memberId: MEMBER_A, userId: USER, question: "检查" });

    expect(result.chunks.map((chunk) => chunk.chunk_id)).toEqual([cleanChunk]);
    expect(result.hasPersonalData).toBe(true);
    expect(JSON.stringify(result)).not.toContain("160/100");
  });

  it("文档 user_id 属他人的脏行不进 chunks（钉住 documents.user_id 谓词）", async () => {
    await seedTwoMembers();
    await seedUser(OTHER_USER);
    // 正对照：同一成员的一条干净 chunk。`toEqual([])` 无法区分「脏行被谓词挡住」与
    // 「语义层的 D1 读取压根没发生」，所以这里断言结果**恰好**等于干净行的集合。
    await seedDocument({ id: "doc-clean", memberId: MEMBER_A, userId: USER, parseStatus: "done" });
    const cleanChunk = await seedChunk({ documentId: "doc-clean", memberId: MEMBER_A, seq: 0, text: "干净的空腹血糖 6.1" });
    // member_id 仍是本人成员、状态可检索、向量 metadata 也如实指向成员 A——
    // 唯一的破绽是文档的冗余 user_id 属于他人。运行时断言只比较 member_id/doc_member_id，
    // 发现不了这种脏行，所以这条防线**只**由 `documents.user_id = ?` 谓词承担。
    // 删掉该谓词会让脏行的原文被返回给调用方（不是 fail-closed，而是静默泄露），故必须有本用例。
    await seedDocument({ id: "doc-dirty", memberId: MEMBER_A, userId: OTHER_USER, parseStatus: "done" });
    const dirtyChunk = await seedChunk({ documentId: "doc-dirty", memberId: MEMBER_A, seq: 0, text: "脏行的空腹血糖 12.3" });
    const deps = createDeps();
    // 脏行先入索引 ⇒ 分数更高。谓词一旦失效它会排在首位，与期望集合立刻不等。
    await seedVector(deps.index, dirtyChunk, MEMBER_A, "doc-dirty");
    await seedVector(deps.index, cleanChunk, MEMBER_A, "doc-clean");

    const result = await retrieve({ ...deps, memberId: MEMBER_A, userId: USER, question: "最近的检查结论" });

    expect(result.chunks.map((chunk) => chunk.chunk_id)).toEqual([cleanChunk]);
    expect(result.hasPersonalData).toBe(true);
    expect(JSON.stringify(result)).not.toContain("脏行的空腹血糖 12.3");
    // 脏行本身不被删改，只是不参与检索
    const alive = await env.DB.prepare("SELECT id FROM chunks WHERE id = ?").bind(dirtyChunk).first();
    expect(alive).not.toBeNull();
  });

  it("跨成员 metadata 命中立即抛 CrossMemberLeakError，且除 embed 外未调用任何模型能力", async () => {
    await seedTwoMembers();
    await seedDocument({ id: "doc-b", memberId: MEMBER_B, userId: USER, parseStatus: "done" });
    await seedChunk({ documentId: "doc-b", memberId: MEMBER_B, seq: 0 });
    const deps = createDeps();
    deps.index.queryMatches = [
      { id: "doc-b:0", score: 1, metadata: { member_id: MEMBER_B, document_id: "doc-b", doc_date: "2026-01-01" } },
    ];

    const promise = retrieve({ ...deps, memberId: MEMBER_A, userId: USER, question: "检查" });

    await expect(promise).rejects.toBeInstanceOf(CrossMemberLeakError);
    await expect(promise).rejects.toMatchObject({
      code: "CROSS_MEMBER_LEAK",
      expectedMemberId: MEMBER_A,
      actualMemberId: MEMBER_B,
    });
    expect(deps.provider.embedCalls).toHaveLength(1);
    expect(deps.provider.chatCalls).toEqual([]);
    expect(deps.provider.visionCalls).toEqual([]);
  });

  it("metadata 缺 document_id 或为空串同样视为不一致并抛错", async () => {
    await seedTwoMembers();
    const deps = createDeps();

    deps.index.queryMatches = [{ id: "doc-a:0", score: 1, metadata: { member_id: MEMBER_A } }];
    await expect(
      retrieve({ ...deps, memberId: MEMBER_A, userId: USER, question: "检查" })
    ).rejects.toBeInstanceOf(CrossMemberLeakError);

    deps.index.queryMatches = [{ id: "doc-a:0", score: 1, metadata: { member_id: MEMBER_A, document_id: "" } }];
    await expect(
      retrieve({ ...deps, memberId: MEMBER_A, userId: USER, question: "检查" })
    ).rejects.toBeInstanceOf(CrossMemberLeakError);
  });

  it("空命中：只发出画像那一条查询（不发 chunks 往返、无 IN () 之说），chunks 为空且 hasPersonalData 为 false", async () => {
    await seedTwoMembers();
    const probe = createDbProbe(env.DB);
    const deps = createDeps(probe.db);
    deps.index.queryMatches = [];

    const result = await retrieve({ ...deps, memberId: MEMBER_A, userId: USER, question: "你好" });

    expect(result.chunks).toEqual([]);
    expect(result.facts).toEqual([]);
    expect(result.hasPersonalData).toBe(false);
    // 肯定式断言：本次检索**总共只**准备了一条语句，且它就是第 1 层的画像查询。
    // 这同时覆盖「没发 chunks 查询」「没拼 IN () 非法 SQL」「没发无意义的 facts 往返」——
    // 且 SQL 文本一旦漂移会直接变红，不会像否定式 `some(...)===false` 那样真空通过。
    expect(probe.statements).toHaveLength(1);
    expect(probe.statements[0]).toMatch(/FROM\s+members/);
    expect(probe.statements[0]).toContain("user_id = ?");
  });

  it("facts 非空但 chunks 为空时 hasPersonalData 仍为 true", async () => {
    await seedTwoMembers();
    await seedDocument({ id: "doc-a", memberId: MEMBER_A, userId: USER, parseStatus: "done" });
    await seedFact({ id: "f-a", documentId: "doc-a", memberId: MEMBER_A, nameNorm: "glucose_fasting", factDate: "2026-03-01" });
    const deps = createDeps();

    const result = await retrieve({ ...deps, memberId: MEMBER_A, userId: USER, question: "最近血糖变化" });

    expect(result.facts).toHaveLength(1);
    expect(result.chunks).toEqual([]);
    expect(result.hasPersonalData).toBe(true);
  });

  it("索引 fake 契约：query 缺 filter.member_id 一律抛 MEMBER_FILTER_REQUIRED", async () => {
    const index = createFakeVectorIndex();
    index.queryMatches = [{ id: "doc-a:0", score: 1, metadata: { member_id: MEMBER_A, document_id: "doc-a", doc_date: "" } }];

    // 即使注入了命中队列，缺 member_id filter 也必须先抛错——否则「移除 filter」的变异检查会被掩盖。
    await expect(index.query([1, 2, 3, 4], { topK: 8, returnMetadata: "all" })).rejects.toThrow("MEMBER_FILTER_REQUIRED");
  });
});

describe("retrieve · 运行时越界断言（D1 探针，绕过 SQL 双过滤）", () => {
  it("chunks 行的 member_id 与期望不一致 → 抛错而非静默忽略", async () => {
    await seedTwoMembers();
    const probe = createDbProbe(env.DB, [
      {
        match: "FROM chunks",
        results: [
          {
            id: "doc-b:0",
            document_id: "doc-b",
            member_id: MEMBER_B,
            text: "B 的血压 160/100",
            char_start: 0,
            char_end: 12,
            doc_member_id: MEMBER_B,
            file_name: "B的化验单.pdf",
            doc_date: "2026-02-01",
          },
        ],
      },
    ]);
    const deps = createDeps(probe.db);
    deps.index.queryMatches = [
      { id: "doc-b:0", score: 1, metadata: { member_id: MEMBER_A, document_id: "doc-b", doc_date: "2026-02-01" } },
    ];

    await expect(
      retrieve({ ...deps, memberId: MEMBER_A, userId: USER, question: "检查" })
    ).rejects.toMatchObject({ code: "CROSS_MEMBER_LEAK", expectedMemberId: MEMBER_A, actualMemberId: MEMBER_B });
    // 构造性保证：override 确实生效过一次（若 SQL 文本漂移导致失配，此处立刻变红）
    expect(probe.overrideHits()).toBe(1);
  });

  it("chunks 行所属 documents.member_id 与期望不一致 → 抛错", async () => {
    await seedTwoMembers();
    const probe = createDbProbe(env.DB, [
      {
        match: "FROM chunks",
        results: [
          {
            id: "doc-b:0",
            document_id: "doc-b",
            member_id: MEMBER_A,
            text: "看似属于 A 的片段",
            char_start: 0,
            char_end: 9,
            doc_member_id: MEMBER_B,
            file_name: "B的化验单.pdf",
            doc_date: "2026-02-01",
          },
        ],
      },
    ]);
    const deps = createDeps(probe.db);
    deps.index.queryMatches = [
      { id: "doc-b:0", score: 1, metadata: { member_id: MEMBER_A, document_id: "doc-b", doc_date: "2026-02-01" } },
    ];

    await expect(
      retrieve({ ...deps, memberId: MEMBER_A, userId: USER, question: "检查" })
    ).rejects.toMatchObject({ code: "CROSS_MEMBER_LEAK", expectedMemberId: MEMBER_A, actualMemberId: MEMBER_B });
    expect(probe.overrideHits()).toBe(1);
  });

  it("facts 行的 member_id 与期望不一致 → 抛错而非静默忽略", async () => {
    await seedTwoMembers();
    const probe = createDbProbe(env.DB, [
      {
        match: "FROM document_facts",
        results: [
          {
            id: "f-b",
            document_id: "doc-b",
            member_id: MEMBER_B,
            name: "空腹血糖",
            name_norm: "glucose_fasting",
            value_num: 19.9,
            value_text: null,
            unit: "mmol/L",
            fact_date: "2026-02-01",
            source_quote: "空腹血糖 19.9",
            char_start: 0,
            char_end: 9,
            doc_member_id: MEMBER_B,
          },
        ],
      },
    ]);
    const deps = createDeps(probe.db);

    await expect(
      retrieve({ ...deps, memberId: MEMBER_A, userId: USER, question: "最近血糖变化" })
    ).rejects.toMatchObject({ code: "CROSS_MEMBER_LEAK", expectedMemberId: MEMBER_A, actualMemberId: MEMBER_B });
    expect(probe.overrideHits()).toBe(1);
    // 越界即抛，绝不继续走语义层
    expect(deps.provider.embedCalls).toEqual([]);
  });
});

describe("retrieve · 异常指标扫描（含异常意图的问题走 abnormal_flag 直取）", () => {
  it("含「异常」的问题直接返回 high/low 的 facts，排除 normal 与未标注", async () => {
    await seedTwoMembers();
    await seedDocument({ id: "doc-a", memberId: MEMBER_A, userId: USER, parseStatus: "done" });
    await seedFact({ id: "f-high", documentId: "doc-a", memberId: MEMBER_A, name: "超敏C反应蛋白", nameNorm: null, abnormalFlag: "high", factDate: "2026-09-20" });
    await seedFact({ id: "f-low", documentId: "doc-a", memberId: MEMBER_A, name: "血钾", nameNorm: null, abnormalFlag: "low", factDate: "2026-09-19" });
    await seedFact({ id: "f-normal", documentId: "doc-a", memberId: MEMBER_A, name: "白细胞", nameNorm: null, abnormalFlag: "normal", factDate: "2026-09-20" });
    await seedFact({ id: "f-null", documentId: "doc-a", memberId: MEMBER_A, name: "身高", nameNorm: null, abnormalFlag: null, factDate: "2026-09-20" });
    const deps = createDeps();

    const result = await retrieve({ ...deps, memberId: MEMBER_A, userId: USER, question: "这次化验单有没有异常" });

    expect(result.facts.map((f) => f.id).sort()).toEqual(["f-high", "f-low"]);
    expect(result.hasPersonalData).toBe(true);
  });

  it("没有异常意图（也无趋势/指标）的问题不触发 abnormal 扫描", async () => {
    await seedTwoMembers();
    await seedDocument({ id: "doc-a", memberId: MEMBER_A, userId: USER, parseStatus: "done" });
    await seedFact({ id: "f-high", documentId: "doc-a", memberId: MEMBER_A, nameNorm: null, abnormalFlag: "high", factDate: "2026-09-20" });
    const deps = createDeps();

    const result = await retrieve({ ...deps, memberId: MEMBER_A, userId: USER, question: "帮我介绍下这位成员" });

    expect(result.facts).toEqual([]);
  });

  it("abnormal 扫描只取可检索状态（done/partial）文档的 facts", async () => {
    await seedTwoMembers();
    for (const status of ["done", "partial", "failed", "pending", "processing", "deleting"]) {
      await seedDocument({ id: `doc-${status}`, memberId: MEMBER_A, userId: USER, parseStatus: status });
      await seedFact({ id: `f-${status}`, documentId: `doc-${status}`, memberId: MEMBER_A, nameNorm: null, abnormalFlag: "high", factDate: "2026-09-20" });
    }
    const deps = createDeps();

    const result = await retrieve({ ...deps, memberId: MEMBER_A, userId: USER, question: "哪些指标异常" });

    expect(result.facts.map((f) => f.id).sort()).toEqual(["f-done", "f-partial"]);
  });
  it("abnormal 扫描挡住 documents.user_id 属他人的脏行", async () => {
    await seedTwoMembers();
    await seedUser(OTHER_USER);
    // 正对照：本人一条干净的异常 fact。没有它，谓词失效也会「恰好」只剩脏行外的空集，无法区分。
    await seedDocument({ id: "doc-clean", memberId: MEMBER_A, userId: USER, parseStatus: "done" });
    await seedFact({ id: "f-clean", documentId: "doc-clean", memberId: MEMBER_A, nameNorm: null, abnormalFlag: "high", factDate: "2026-09-19" });
    // member_id 仍是本人，但文档冗余 user_id 属他人；日期更新，谓词失效时它会排到首位。
    await seedDocument({ id: "doc-dirty", memberId: MEMBER_A, userId: OTHER_USER, parseStatus: "done" });
    await seedFact({ id: "f-dirty", documentId: "doc-dirty", memberId: MEMBER_A, nameNorm: null, abnormalFlag: "high", factDate: "2026-09-25" });
    const deps = createDeps();

    const result = await retrieve({ ...deps, memberId: MEMBER_A, userId: USER, question: "有没有异常指标" });

    expect(result.facts.map((f) => f.id)).toEqual(["f-clean"]);
    const alive = await env.DB.prepare("SELECT id FROM document_facts WHERE id = 'f-dirty'").first();
    expect(alive).not.toBeNull();
  });

  it("abnormal facts 行 member_id 越界 → 抛 CrossMemberLeakError（运行时断言，绕过 SQL 谓词）", async () => {
    await seedTwoMembers();
    const probe = createDbProbe(env.DB, [
      {
        match: "FROM document_facts",
        results: [
          {
            id: "f-b",
            document_id: "doc-b",
            member_id: MEMBER_B,
            name: "超敏C反应蛋白",
            name_norm: null,
            value_num: 69.87,
            value_text: null,
            unit: "mg/L",
            fact_date: "2026-09-20",
            source_quote: "超敏C反应蛋白 69.87",
            char_start: 0,
            char_end: 9,
            doc_member_id: MEMBER_B,
          },
        ],
      },
    ]);
    const deps = createDeps(probe.db);

    // 问题只含异常意图、无趋势词/指标 ⇒ 趋势 facts 层不发查询，只有 abnormal 扫描命中探针。
    await expect(
      retrieve({ ...deps, memberId: MEMBER_A, userId: USER, question: "有没有异常" })
    ).rejects.toMatchObject({ code: "CROSS_MEMBER_LEAK", expectedMemberId: MEMBER_A, actualMemberId: MEMBER_B });
    expect(probe.overrideHits()).toBe(1);
    expect(deps.provider.embedCalls).toEqual([]);
  });
});
describe("retrieve · 命中文档的片段展开（小文档回带兄弟片段）", () => {
  it("命中小文档的一个片段时回带同文档全部片段（值表也随之带上）", async () => {
    await seedTwoMembers();
    await seedDocument({ id: "doc-a", memberId: MEMBER_A, userId: USER, parseStatus: "done", fileName: "化验单.jpg" });
    // seq0 表头（无数值）、seq1 数值表、seq2 页脚；只有表头有向量命中。
    await seedChunk({ documentId: "doc-a", memberId: MEMBER_A, seq: 0, text: "南京小行医院检验报告单 检查项目：血细胞分析", charStart: 0, charEnd: 22 });
    await seedChunk({ documentId: "doc-a", memberId: MEMBER_A, seq: 1, text: "超敏C反应蛋白 69.87 ↑ mg/L 0-10", charStart: 22, charEnd: 50 });
    await seedChunk({ documentId: "doc-a", memberId: MEMBER_A, seq: 2, text: "送检医师：黄静 采集时间：2026-09-20", charStart: 50, charEnd: 74 });
    const deps = createDeps();
    deps.index.queryMatches = [
      { id: "doc-a:0", score: 0.9, metadata: { member_id: MEMBER_A, document_id: "doc-a", doc_date: "2026-03-01" } },
    ];

    const result = await retrieve({ ...deps, memberId: MEMBER_A, userId: USER, question: "看下这份报告" });

    expect(result.chunks.map((c) => c.chunk_id)).toEqual(["doc-a:0", "doc-a:1", "doc-a:2"]);
    // 关键：值表片段（seq1）此前从未命中，靠展开被带上。
    expect(result.chunks.some((c) => c.text.includes("69.87"))).toBe(true);
  });

  it("大文档（片段数超过展开阈值）不展开，只保留命中片段", async () => {
    await seedTwoMembers();
    await seedDocument({ id: "doc-big", memberId: MEMBER_A, userId: USER, parseStatus: "done" });
    for (let seq = 0; seq < 7; seq += 1) {
      await seedChunk({ documentId: "doc-big", memberId: MEMBER_A, seq, text: `第 ${seq} 段`, charStart: seq * 10, charEnd: seq * 10 + 5 });
    }
    const deps = createDeps();
    deps.index.queryMatches = [
      { id: "doc-big:3", score: 0.9, metadata: { member_id: MEMBER_A, document_id: "doc-big", doc_date: "2026-03-01" } },
    ];

    const result = await retrieve({ ...deps, memberId: MEMBER_A, userId: USER, question: "检查" });

    expect(result.chunks.map((c) => c.chunk_id)).toEqual(["doc-big:3"]);
  });
  it("展开只在命中文档内，不波及未命中文档", async () => {
    await seedTwoMembers();
    await seedDocument({ id: "doc-a", memberId: MEMBER_A, userId: USER, parseStatus: "done" });
    await seedChunk({ documentId: "doc-a", memberId: MEMBER_A, seq: 0, text: "A 命中片段", charStart: 0, charEnd: 6 });
    await seedChunk({ documentId: "doc-a", memberId: MEMBER_A, seq: 1, text: "A 兄弟片段", charStart: 6, charEnd: 12 });
    await seedDocument({ id: "doc-c", memberId: MEMBER_A, userId: USER, parseStatus: "done" });
    await seedChunk({ documentId: "doc-c", memberId: MEMBER_A, seq: 0, text: "C 未命中片段", charStart: 0, charEnd: 7 });
    const deps = createDeps();
    deps.index.queryMatches = [
      { id: "doc-a:0", score: 0.9, metadata: { member_id: MEMBER_A, document_id: "doc-a", doc_date: "2026-03-01" } },
    ];

    const result = await retrieve({ ...deps, memberId: MEMBER_A, userId: USER, question: "检查" });

    expect(result.chunks.map((c) => c.chunk_id)).toEqual(["doc-a:0", "doc-a:1"]);
    expect(JSON.stringify(result)).not.toContain("C 未命中片段");
  });

  it("展开返回的兄弟片段 member_id 越界 → 抛 CrossMemberLeakError（断言覆盖全部返回行，不止命中行）", async () => {
    await seedTwoMembers();
    const probe = createDbProbe(env.DB, [
      {
        match: "FROM chunks",
        results: [
          { id: "doc-a:0", document_id: "doc-a", member_id: MEMBER_A, text: "A 的命中片段", char_start: 0, char_end: 6, doc_member_id: MEMBER_A, file_name: "A.jpg", doc_date: "2026-03-01" },
          { id: "doc-a:1", document_id: "doc-a", member_id: MEMBER_B, text: "越界兄弟片段", char_start: 6, char_end: 12, doc_member_id: MEMBER_B, file_name: "A.jpg", doc_date: "2026-03-01" },
        ],
      },
    ]);
    const deps = createDeps(probe.db);
    deps.index.queryMatches = [
      { id: "doc-a:0", score: 0.9, metadata: { member_id: MEMBER_A, document_id: "doc-a", doc_date: "2026-03-01" } },
    ];

    await expect(
      retrieve({ ...deps, memberId: MEMBER_A, userId: USER, question: "检查" })
    ).rejects.toMatchObject({ code: "CROSS_MEMBER_LEAK", expectedMemberId: MEMBER_A, actualMemberId: MEMBER_B });
    expect(probe.overrideHits()).toBe(1);
  });
});
