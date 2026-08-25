import type { DocType } from "@medory/shared";
import { chunkMarkdown, type ChunkContext } from "./chunking";
import type { LLMProvider } from "./llm/types";
import { ParseError, type ProcessedFact } from "./parser";
import type { StoredVector, VectorIndex } from "./vector-index";

// 每次 embedding 最多 100 条；Vectorize upsert/delete 每批最多 1000。
const EMBED_BATCH = 100;
const VECTOR_MUTATION_BATCH = 1000;

export interface IndexerDeps {
  db: D1Database;
  index: VectorIndex;
  provider: Pick<LLMProvider, "embed">;
}

/**
 * 索引器输入：只含重建索引真正需要的字段。payload / patient_name / summary 等由
 * processDocument 的 finalize CAS 写进 documents 行，索引器不消费，故不列入本接口。
 */
export interface IndexDocumentInput {
  documentId: string;
  memberId: string;
  memberName: string;
  docType: DocType;
  docDate: string | null;
  institution: string | null;
  department: string | null;
  contentMd: string;
  facts: ProcessedFact[];
}

function batches<T>(items: T[], size: number): T[][] {
  const output: T[][] = [];
  for (let i = 0; i < items.length; i += size) output.push(items.slice(i, i + size));
  return output;
}

/**
 * 重建单个文档的检索索引，顺序固定为「删旧向量 → 内存组装新向量 → 一次 DB.batch 重写
 * chunks/facts → upsert 新向量」，任一步失败都不留半套状态，且下一次重试因确定性
 * `${documentId}:${seq}` id 而幂等。返回本次 chunk 数，供删除竞态补偿反查向量 id。
 */
export async function indexParsedDocument(
  deps: IndexerDeps,
  input: IndexDocumentInput
): Promise<{ chunkCount: number }> {
  const { db, index, provider } = deps;
  const { documentId, memberId } = input;

  // 1) 读旧 chunk id（同时是待删向量 id）。
  let oldRows: { results: Array<{ id: string }> };
  try {
    oldRows = await db
      .prepare("SELECT id FROM chunks WHERE document_id = ? AND member_id = ?")
      .bind(documentId, memberId)
      .all<{ id: string }>();
  } catch (_error) {
    throw new ParseError("INDEX_READ_FAILED", "读取旧索引失败", undefined, "index-read");
  }
  const oldIds = oldRows.results.map((r) => r.id);

  // 2) 先删旧向量（每批 ≤1000）。全部成功后才触碰 D1；此步失败即抛出，D1 旧行
  //    原样保留，下一次重试再次 deleteByIds 幂等，不会失去清理清单。
  for (const group of batches(oldIds, VECTOR_MUTATION_BATCH)) {
    try {
      await index.deleteByIds(group);
    } catch (_error) {
      throw new ParseError("INDEX_DELETE_FAILED", "VECTOR_DELETE_FAILED: 删除旧向量失败", undefined, "index-delete");
    }
  }

  // 3) 分块 + embedding，全部在内存组装；embedding 失败时绝不改 D1。
  const context: ChunkContext = {
    memberName: input.memberName,
    docDate: input.docDate,
    institution: input.institution,
    department: input.department,
    docType: input.docType,
  };
  const drafts = chunkMarkdown(input.contentMd, context);

  const vectors: StoredVector[] = [];
  for (const group of batches(drafts, EMBED_BATCH)) {
    let embeddings: number[][];
    try {
      embeddings = await provider.embed(group.map((draft) => draft.text));
    } catch (error) {
      const message = error instanceof Error ? error.message : "";
      const code = /^LLM_HTTP_[0-9]{3}$/.test(message) || message === "LLM_RESPONSE_INVALID" ? message : "EMBEDDING_FAILED";
      throw new ParseError(code, "embedding 调用失败", undefined, "index-embed");
    }
    if (embeddings.length !== group.length) throw new ParseError("EMBEDDING_COUNT_MISMATCH", "embedding 数量不匹配", undefined, "index-embed");
    group.forEach((draft, i) => {
      vectors.push({
        id: `${documentId}:${draft.seq}`,
        values: embeddings[i],
        // doc_date 无值时用空字符串占位而非省略字段：Vectorize metadata 过滤依赖字段恒存在。
        metadata: { member_id: memberId, document_id: documentId, doc_date: input.docDate ?? "" },
      });
    });
  }

  // 4) 维度一致性断言：同批每向量长度相同且 >0，否则拒绝入库。
  if (vectors.length > 0) {
    const dimension = vectors[0].values.length;
    if (dimension === 0 || vectors.some((vector) => vector.values.length !== dimension)) {
      throw new ParseError("EMBEDDING_DIMENSION_MISMATCH", "EMBEDDING_DIMENSION_MISMATCH: embedding 维度不匹配", undefined, "index-embed");
    }
  }

  // 5) 一次 DB.batch 原子重写：删旧 facts/chunks → 插新 chunks/facts。所有 SQL 带
  //    document_id + member_id。chunks.text 存 source_text（展示引用用，与 content_md
  //    偏移对齐），带上下文头的 draft.text 只进 embedding。
  const statements: D1PreparedStatement[] = [
    db.prepare("DELETE FROM document_facts WHERE document_id = ? AND member_id = ?").bind(documentId, memberId),
    db.prepare("DELETE FROM chunks WHERE document_id = ? AND member_id = ?").bind(documentId, memberId),
  ];
  for (const draft of drafts) {
    statements.push(
      db
        .prepare(
          "INSERT INTO chunks (id, document_id, member_id, seq, text, char_start, char_end) VALUES (?, ?, ?, ?, ?, ?, ?)"
        )
        .bind(`${documentId}:${draft.seq}`, documentId, memberId, draft.seq, draft.source_text, draft.char_start, draft.char_end)
    );
  }
  for (const fact of input.facts) {
    statements.push(
      db
        .prepare(
          `INSERT INTO document_facts
            (id, document_id, member_id, category, name, name_norm, value_num, value_text, unit,
             ref_low, ref_high, abnormal_flag, fact_date, source_quote, char_start, char_end)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .bind(
          crypto.randomUUID(),
          documentId,
          memberId,
          fact.category,
          fact.name,
          fact.name_norm,
          fact.value_num ?? null,
          fact.value_text ?? null,
          fact.unit ?? null,
          fact.ref_low ?? null,
          fact.ref_high ?? null,
          fact.abnormal_flag ?? null,
          fact.fact_date,
          fact.source_quote,
          fact.char_start,
          fact.char_end
        )
    );
  }
  try {
    await db.batch(statements);
  } catch (_error) {
    throw new ParseError("INDEX_DB_BATCH_FAILED", "写入文档索引失败", undefined, "index-db-batch");
  }

  // 6) D1 成功后再 upsert 向量（每批 ≤1000）。此步失败即抛出让 Queue 重试；确定性 id
  //    使重试幂等，且此时状态不写 done。
  for (const group of batches(vectors, VECTOR_MUTATION_BATCH)) {
    try {
      await index.upsert(group);
    } catch (_error) {
      throw new ParseError("INDEX_VECTOR_UPSERT_FAILED", "VECTOR_UPSERT_FAILED: 写入向量索引失败", undefined, "index-vector-upsert");
    }
  }

  return { chunkCount: drafts.length };
}
