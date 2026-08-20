import { env, applyD1Migrations } from "cloudflare:test";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { FakeLLMProvider, createFakeVectorIndex } from "../fakes";
import { indexParsedDocument, type IndexDocumentInput, type IndexerDeps } from "../../src/services/indexer";
import type { ProcessedFact } from "../../src/services/parser";

beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
});
beforeEach(async () => {
  await env.DB.exec(
    "DELETE FROM document_facts;\nDELETE FROM chunks;\nDELETE FROM documents;\nDELETE FROM members;\nDELETE FROM users;"
  );
});

// 直接落 user→member→document 链，满足 chunks/document_facts 的外键约束。
async function seedDocChain(userId: string, memberId: string, documentId: string): Promise<void> {
  await env.DB.prepare("INSERT INTO users (id, email, created_at) VALUES (?, ?, ?)")
    .bind(userId, `${userId}@example.com`, Date.now())
    .run();
  await env.DB.prepare(
    "INSERT INTO members (id, user_id, name, created_at, updated_at) VALUES (?, ?, ?, ?, ?)"
  )
    .bind(memberId, userId, "妈妈", Date.now(), Date.now())
    .run();
  await env.DB.prepare(
    `INSERT INTO documents
      (id, member_id, user_id, r2_key, file_name, mime_type, size_bytes, sha256, parse_status, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'processing', ?)`
  )
    .bind(documentId, memberId, userId, `users/${userId}/members/${memberId}/${documentId}.jpg`, "报告.jpg", "image/jpeg", 4, "f".repeat(64), Date.now())
    .run();
}

async function seedChunkRow(id: string, documentId: string, memberId: string, seq: number): Promise<void> {
  await env.DB.prepare(
    "INSERT INTO chunks (id, document_id, member_id, seq, text, char_start, char_end) VALUES (?, ?, ?, ?, ?, ?, ?)"
  )
    .bind(id, documentId, memberId, seq, "旧内容", 0, 3)
    .run();
}

function baseInput(overrides: Partial<IndexDocumentInput> = {}): IndexDocumentInput {
  return {
    documentId: "doc-1",
    memberId: "member-1",
    memberName: "妈妈",
    docType: "lab_report",
    docDate: "2026-03-14",
    institution: "浙一医院",
    department: "内分泌科",
    contentMd: "空腹血糖 8.9 mmol/L 偏高",
    facts: [],
    ...overrides,
  };
}

describe("indexParsedDocument", () => {
  it("chunk/vector id 为 documentId:seq 且 metadata 三字段完整", async () => {
    await seedDocChain("user-1", "member-1", "doc-1");
    const fakeIndex = createFakeVectorIndex();
    const deps: IndexerDeps = { db: env.DB, index: fakeIndex, provider: new FakeLLMProvider() };

    const { chunkCount } = await indexParsedDocument(deps, baseInput());

    expect(chunkCount).toBe(1);
    expect([...fakeIndex.vectors.values()]).toEqual([
      expect.objectContaining({
        id: "doc-1:0",
        metadata: { member_id: "member-1", document_id: "doc-1", doc_date: "2026-03-14" },
      }),
    ]);
    const row = await env.DB.prepare("SELECT id, member_id, seq FROM chunks WHERE document_id = ?")
      .bind("doc-1")
      .first();
    expect(row).toEqual({ id: "doc-1:0", member_id: "member-1", seq: 0 });
  });

  it("chunks.text 存 source_text（无上下文头），上下文头只进 embedding 文本", async () => {
    await seedDocChain("user-1", "member-1", "doc-1");
    const fakeIndex = createFakeVectorIndex();
    const provider = new FakeLLMProvider();
    const deps: IndexerDeps = { db: env.DB, index: fakeIndex, provider };

    await indexParsedDocument(deps, baseInput());

    const row = await env.DB.prepare("SELECT text, char_start, char_end FROM chunks WHERE id = 'doc-1:0'")
      .first<{ text: string; char_start: number; char_end: number }>();
    // 存原文用于展示引用：与 content_md 的偏移严格对齐，绝不含 [成员 · …] 上下文头
    expect(row?.text).toBe("空腹血糖 8.9 mmol/L 偏高");
    expect(row?.char_start).toBe(0);
    expect(row?.char_end).toBe("空腹血糖 8.9 mmol/L 偏高".length);
    // embedding 输入才带上下文头
    expect(provider.embedCalls).toHaveLength(1);
    expect(provider.embedCalls[0][0]).toContain("[妈妈 · 2026-03-14 · 浙一医院 内分泌科 · 化验单]");
    expect(provider.embedCalls[0][0]).toContain("空腹血糖 8.9 mmol/L 偏高");
  });

  it("重解析先删旧向量，再清 D1 旧 chunk，再 upsert 新向量", async () => {
    await seedDocChain("user-1", "member-1", "doc-1");
    await seedChunkRow("doc-1:99", "doc-1", "member-1", 99);
    const fakeIndex = createFakeVectorIndex();
    await fakeIndex.upsert([
      { id: "doc-1:99", values: [9, 9, 9, 9], metadata: { member_id: "member-1", document_id: "doc-1", doc_date: "2026-01-01" } },
    ]);
    const deps: IndexerDeps = { db: env.DB, index: fakeIndex, provider: new FakeLLMProvider() };

    await indexParsedDocument(deps, baseInput());

    expect(fakeIndex.vectors.has("doc-1:99")).toBe(false);
    expect(fakeIndex.vectors.has("doc-1:0")).toBe(true);
    const old = await env.DB.prepare("SELECT id FROM chunks WHERE id = ?").bind("doc-1:99").first();
    expect(old).toBeNull();
  });

  it("旧向量删除失败时不清 D1，保留可重试的 chunk id 清单", async () => {
    await seedDocChain("user-1", "member-1", "doc-1");
    await seedChunkRow("doc-1:99", "doc-1", "member-1", 99);
    const fakeIndex = createFakeVectorIndex();
    fakeIndex.deleteByIds = async () => {
      throw new Error("VECTOR_DELETE_FAILED");
    };
    const deps: IndexerDeps = { db: env.DB, index: fakeIndex, provider: new FakeLLMProvider() };

    await expect(indexParsedDocument(deps, baseInput())).rejects.toThrow("VECTOR_DELETE_FAILED");

    const old = await env.DB.prepare("SELECT id FROM chunks WHERE id = 'doc-1:99'").first();
    expect(old).not.toBeNull();
  });

  it("D1 写成功后才 upsert：upsert 失败时 chunk 已落库，交由 Queue 重试幂等修复", async () => {
    await seedDocChain("user-1", "member-1", "doc-1");
    const fakeIndex = createFakeVectorIndex();
    fakeIndex.upsert = async () => {
      throw new Error("VECTOR_UPSERT_FAILED");
    };
    const deps: IndexerDeps = { db: env.DB, index: fakeIndex, provider: new FakeLLMProvider() };

    await expect(indexParsedDocument(deps, baseInput())).rejects.toThrow("VECTOR_UPSERT_FAILED");

    const row = await env.DB.prepare("SELECT id FROM chunks WHERE id = 'doc-1:0'").first();
    expect(row).not.toBeNull();
  });

  it("facts 逐条落库，带 char 偏移与隔离冗余字段", async () => {
    await seedDocChain("user-1", "member-1", "doc-1");
    const fakeIndex = createFakeVectorIndex();
    const fact: ProcessedFact = {
      category: "lab",
      name: "空腹血糖",
      name_norm: "glucose_fasting",
      value_num: 8.9,
      source_quote: "空腹血糖 8.9",
      fact_date: "2026-03-14",
      char_start: 0,
      char_end: 8,
    };
    const deps: IndexerDeps = { db: env.DB, index: fakeIndex, provider: new FakeLLMProvider() };

    await indexParsedDocument(deps, baseInput({ facts: [fact] }));

    const row = await env.DB.prepare(
      "SELECT document_id, member_id, category, name, name_norm, value_num, fact_date, source_quote, char_start, char_end FROM document_facts WHERE document_id = 'doc-1'"
    ).first();
    expect(row).toMatchObject({
      document_id: "doc-1",
      member_id: "member-1",
      category: "lab",
      name: "空腹血糖",
      name_norm: "glucose_fasting",
      value_num: 8.9,
      fact_date: "2026-03-14",
      source_quote: "空腹血糖 8.9",
      char_start: 0,
      char_end: 8,
    });
  });

  it("doc_date 为 null 时 metadata 用空字符串而非省略字段", async () => {
    await seedDocChain("user-1", "member-1", "doc-1");
    const fakeIndex = createFakeVectorIndex();
    const deps: IndexerDeps = { db: env.DB, index: fakeIndex, provider: new FakeLLMProvider() };

    await indexParsedDocument(deps, baseInput({ docDate: null }));

    const vector = [...fakeIndex.vectors.values()][0];
    expect(vector.metadata.doc_date).toBe("");
  });

  it("各向量维度不一致时抛 EMBEDDING_DIMENSION_MISMATCH，不写 D1", async () => {
    await seedDocChain("user-1", "member-1", "doc-1");
    const fakeIndex = createFakeVectorIndex();
    const provider = new FakeLLMProvider();
    // 同一批内不同块返回不同维度（首块 4 维、其余 2 维），模拟 embedding 返回不一致
    provider.embed = async (texts) => texts.map((_text, i) => (i === 0 ? [1, 2, 3, 4] : [1, 2]));
    const deps: IndexerDeps = { db: env.DB, index: fakeIndex, provider };
    // 构造两块：超过 TARGET 且有句末标点切点
    const contentMd = "## 化验\n\n" + "空腹血糖偏高。".repeat(150);

    await expect(indexParsedDocument(deps, baseInput({ contentMd }))).rejects.toThrow(
      "EMBEDDING_DIMENSION_MISMATCH"
    );
    const chunks = await env.DB.prepare("SELECT COUNT(*) AS n FROM chunks WHERE document_id = 'doc-1'").first<{ n: number }>();
    expect(chunks?.n).toBe(0);
  });
});
