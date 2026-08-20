import type { Env, ParseMessage } from "./types";
import type { LLMProvider } from "./services/llm/types";
import type { VectorIndex } from "./services/vector-index";
import { createLLMProvider } from "./services/llm/config";
import { extractPdfText } from "./services/pdf";
import { ParseError, parseDocument, type ParseInput } from "./services/parser";
import { indexParsedDocument } from "./services/indexer";

const VECTOR_MUTATION_BATCH = 1000;
const MAX_ATTEMPTS = 3;

export interface QueueDeps {
  db: D1Database;
  bucket: R2Bucket;
  index: VectorIndex;
  provider: LLMProvider;
  /** 测试注入点：在 indexer 完成、finalize CAS 之前触发，用于驱动删除竞态补偿路径。 */
  onBeforeFinalize?: () => Promise<void>;
}

// consumer 一次读取的文档行（三重 id 校验 + 成员名）。
interface DocRow {
  r2_key: string;
  mime_type: string;
  member_name: string;
}

function idsForDocument(documentId: string, chunkCount: number): string[] {
  return Array.from({ length: chunkCount }, (_v, seq) => `${documentId}:${seq}`);
}

async function deleteVectorsForDocument(index: VectorIndex, documentId: string, chunkCount: number): Promise<void> {
  const ids = idsForDocument(documentId, chunkCount);
  for (let i = 0; i < ids.length; i += VECTOR_MUTATION_BATCH) {
    await index.deleteByIds(ids.slice(i, i + VECTOR_MUTATION_BATCH));
  }
}

/**
 * claim CAS 失败后诊断原因。次序：先查跨成员伪造（安全告警），再区分同 generation 的
 * 重复投递与真正过期（generation 不符 / 已删除 / 已非 processing）。三者都必须 ack 且
 * 绝不把任何行改成 failed。
 */
async function classifyClaimFailure(db: D1Database, message: ParseMessage): Promise<never> {
  const row = await db
    .prepare(
      "SELECT member_id, parse_generation, parse_claimed, deletion_requested FROM documents WHERE id = ? AND user_id = ?"
    )
    .bind(message.document_id, message.user_id)
    .first<{ member_id: string; parse_generation: number; parse_claimed: number; deletion_requested: number }>();

  if (!row) throw new ParseError("STALE_QUEUE_MESSAGE", "文档不存在或已删除");
  if (row.member_id !== message.member_id) throw new ParseError("CROSS_MEMBER_MESSAGE", "消息成员与文档不符");
  if (row.parse_generation === message.parse_generation && row.parse_claimed === 1 && row.deletion_requested === 0) {
    throw new ParseError("DUPLICATE_QUEUE_DELIVERY", "同 generation 已被另一个 consumer 占用");
  }
  throw new ParseError("STALE_QUEUE_MESSAGE", "文档已不处于可处理状态");
}

/**
 * 单文档解析状态机。次序固定：claim CAS → 三重 id 载入 → 取 R2 → 解析（PDF 抽文本层）→
 * 索引（chunks/facts/vectors）→ finalize CAS。任何过期/重复/跨成员消息都以稳定错误码
 * 抛出（handler 据此 ack 不置 failed）；finalize 被删除或新 generation 抢占时补偿本次向量。
 */
export async function processDocument(deps: QueueDeps, message: ParseMessage): Promise<void> {
  const { db, bucket, index, provider } = deps;

  // 1) claim CAS：原子占用当前 generation。attempts 自增一次（重试上限以 Queue message.attempts
  //    为准，此处仅审计）。只有 processing + generation 匹配 + 未删除 + 未被占用才能认领。
  const claimed = await db
    .prepare(
      `UPDATE documents
       SET parse_attempts = parse_attempts + 1, parse_error = NULL, parse_claimed = 1
       WHERE id = ? AND member_id = ? AND user_id = ? AND parse_status = 'processing'
         AND parse_generation = ? AND deletion_requested = 0 AND parse_claimed = 0`
    )
    .bind(message.document_id, message.member_id, message.user_id, message.parse_generation)
    .run();
  if (claimed.meta.changes !== 1) {
    await classifyClaimFailure(db, message);
  }

  // 2) 三重 id 载入 + 成员名。查不到即跨成员/竞态，fail closed（不降级成只按 doc id 查）。
  const doc = await db
    .prepare(
      `SELECT d.r2_key AS r2_key, d.mime_type AS mime_type, m.name AS member_name
       FROM documents d JOIN members m ON m.id = d.member_id
       WHERE d.id = ? AND d.member_id = ? AND d.user_id = ? AND m.user_id = ?`
    )
    .bind(message.document_id, message.member_id, message.user_id, message.user_id)
    .first<DocRow>();
  if (!doc) throw new ParseError("CROSS_MEMBER_MESSAGE", "文档归属校验失败");

  // 3) 取 R2 原件。
  const object = await bucket.get(doc.r2_key);
  if (!object) throw new ParseError("R2_OBJECT_MISSING", "原件对象缺失");
  const bytes = await object.arrayBuffer();

  // 4) 解析：图片直接 vision；PDF 抽文本层，不足则 parseDocument 抛 SCANNED_PDF_UNSUPPORTED。
  const input: ParseInput = { bytes, mimeType: doc.mime_type };
  if (doc.mime_type === "application/pdf") {
    const extracted = await extractPdfText(bytes);
    input.extractedPdfText = extracted.sufficient ? extracted.content : null;
  }
  const parsed = await parseDocument(provider, input);

  // 5) 索引：done 与 partial 都索引全文（content_md 是检索最终兜底）。
  const { chunkCount } = await indexParsedDocument(
    { db, index, provider },
    {
      documentId: message.document_id,
      memberId: message.member_id,
      memberName: doc.member_name,
      docType: parsed.doc_type,
      docDate: parsed.doc_date ?? null,
      institution: parsed.institution ?? null,
      department: parsed.department ?? null,
      contentMd: parsed.content_md,
      facts: parsed.facts,
    }
  );

  if (deps.onBeforeFinalize) await deps.onBeforeFinalize();

  // 6) finalize CAS：仍是本 generation、未删除、仍 processing 才写终态并释放 claim。
  const finalized = await db
    .prepare(
      `UPDATE documents SET
         doc_type = ?, doc_date = ?, institution = ?, department = ?, patient_name = ?, summary = ?,
         content_md = ?, payload = ?, parse_status = ?, parse_error = ?, parse_claimed = 0
       WHERE id = ? AND member_id = ? AND user_id = ?
         AND parse_generation = ? AND deletion_requested = 0 AND parse_status = 'processing'`
    )
    .bind(
      parsed.doc_type,
      parsed.doc_date ?? null,
      parsed.institution ?? null,
      parsed.department ?? null,
      parsed.patient_name ?? null,
      parsed.summary ?? null,
      parsed.content_md,
      JSON.stringify(parsed.payload),
      parsed.status,
      parsed.structure_error,
      message.document_id,
      message.member_id,
      message.user_id,
      message.parse_generation
    )
    .run();

  if (finalized.meta.changes !== 1) {
    // 删除或新 generation 赢得竞态：补偿本次刚写入的向量，然后 ack stale，不写 done/partial。
    await deleteVectorsForDocument(index, message.document_id, chunkCount);
    throw new ParseError("STALE_QUEUE_MESSAGE", "终态写入被删除或新 generation 取消");
  }
}

// 只写错误码（绝不含模型输出/全文）；CAS 限定本 generation + 未删除 + 仍 processing。
function errorCode(error: unknown): string {
  return error instanceof ParseError ? error.code : "PARSE_UNEXPECTED_ERROR";
}

async function markFailed(db: D1Database, message: ParseMessage, error: unknown): Promise<void> {
  await db
    .prepare(
      `UPDATE documents SET parse_status = 'failed', parse_error = ?, parse_claimed = 0
       WHERE id = ? AND member_id = ? AND user_id = ? AND parse_generation = ?
         AND deletion_requested = 0 AND parse_status = 'processing'`
    )
    .bind(errorCode(error), message.document_id, message.member_id, message.user_id, message.parse_generation)
    .run();
}

async function markForRetry(db: D1Database, message: ParseMessage, error: unknown): Promise<void> {
  // 保持 processing、释放 claim：下一次 Queue delivery 的 claim CAS 才能再次认领。
  await db
    .prepare(
      `UPDATE documents SET parse_error = ?, parse_claimed = 0
       WHERE id = ? AND member_id = ? AND user_id = ? AND parse_generation = ?
         AND deletion_requested = 0 AND parse_status = 'processing'`
    )
    .bind(errorCode(error), message.document_id, message.member_id, message.user_id, message.parse_generation)
    .run();
}

/**
 * 逐消息 ack/retry。不用 batch.retryAll()：一条坏文档不得迫使同批其他成员文档重复解析计费。
 * STALE/DUPLICATE/CROSS_MEMBER 只 ack 不写状态；SCANNED_PDF_UNSUPPORTED 首次即 failed；
 * 其余错误在 attempts<3 时 retry、到 3 时 failed。deps 注入使离线测试可驱动全部分支。
 */
export async function handleParseBatch(
  batch: MessageBatch<ParseMessage>,
  deps: QueueDeps,
  _ctx: ExecutionContext
): Promise<void> {
  for (const message of batch.messages) {
    try {
      await processDocument(deps, message.body);
      message.ack();
    } catch (error) {
      const code = error instanceof ParseError ? error.code : null;
      const noStateWrite =
        code === "STALE_QUEUE_MESSAGE" || code === "DUPLICATE_QUEUE_DELIVERY" || code === "CROSS_MEMBER_MESSAGE";
      const terminal = noStateWrite || code === "SCANNED_PDF_UNSUPPORTED";
      if (terminal || message.attempts >= MAX_ATTEMPTS) {
        if (!noStateWrite) await markFailed(deps.db, message.body, error);
        message.ack();
      } else {
        await markForRetry(deps.db, message.body, error);
        message.retry({ delaySeconds: Math.min(60, 2 ** message.attempts) });
      }
    }
  }
}

/** 生产 Queue consumer 入口：从 Env 组装 deps，委派给逐消息处理。 */
export function handleParseQueue(
  batch: MessageBatch<ParseMessage>,
  env: Env,
  ctx: ExecutionContext
): Promise<void> {
  const deps: QueueDeps = {
    db: env.DB,
    bucket: env.BUCKET,
    index: env.VECTORIZE as unknown as VectorIndex,
    provider: createLLMProvider(env),
  };
  return handleParseBatch(batch, deps, ctx);
}
