import type { Env, ParseMessage } from "./types";
import type { LLMProvider } from "./services/llm/types";
import type { VectorIndex } from "./services/vector-index";
import { MAX_FILE_BYTES } from "@medory/shared";
import { createLLMProvider } from "./services/llm/config";
import { buildR2Key, computeSha256Hex, presignGet } from "./services/storage";
import { extractPdfText } from "./services/pdf";
import { ParseError, parseDocument, type ParseInput, type ParseStage } from "./services/parser";
import { indexParsedDocument } from "./services/indexer";

const VECTOR_MUTATION_BATCH = 1000;
const MAX_ATTEMPTS = 3;

// consumer 一次读取的文档行（三重 id 校验 + 成员名 + 声明大小/哈希）。
interface DocRow {
  r2_key: string;
  mime_type: string;
  size_bytes: number;
  sha256: string;
  member_name: string;
}

export interface QueueDiagnostic {
  document_id: string;
  member_id: string;
  mime_type: string;
  parse_generation: number;
  error_code: string;
  stage: ParseStage;
  attempt: number;
}

export interface QueueDeps {
  db: D1Database;
  bucket: R2Bucket;
  index: VectorIndex;
  provider: LLMProvider;
  /** 生产图片走短时签名 URL，避免 base64/大 JSON 的 CPU 开销；离线调用可保留字节路径。 */
  getImageUrl?: (key: string) => Promise<string>;
  /** 仅接收稳定错误码和文档元数据；不得记录原始异常、模型响应或文档内容。 */
  logger?: (entry: QueueDiagnostic) => void;
  /** 测试注入点：在 indexer 完成、finalize CAS 之前触发，用于驱动删除竞态补偿路径。 */
  onBeforeFinalize?: () => Promise<void>;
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
       SET parse_attempts = parse_attempts + 1, parse_error = NULL, parse_claimed = 1, parse_started_at = ?
       WHERE id = ? AND member_id = ? AND user_id = ? AND parse_status = 'processing'
         AND parse_generation = ? AND deletion_requested = 0 AND parse_claimed = 0`
    )
    .bind(Date.now(), message.document_id, message.member_id, message.user_id, message.parse_generation)
    .run();
  if (claimed.meta.changes !== 1) {
    await classifyClaimFailure(db, message);
  }

  // 2) 三重 id 载入 + 成员名 + 声明的大小与哈希。查不到即跨成员/竞态，fail closed
  //    （不降级成只按 doc id 查）。
  const doc = await db
    .prepare(
      `SELECT d.r2_key AS r2_key, d.mime_type AS mime_type, d.size_bytes AS size_bytes, d.sha256 AS sha256, m.name AS member_name
       FROM documents d JOIN members m ON m.id = d.member_id
       WHERE d.id = ? AND d.member_id = ? AND d.user_id = ? AND m.user_id = ?`
    )
    .bind(message.document_id, message.member_id, message.user_id, message.user_id)
    .first<DocRow>();
  if (!doc) throw new ParseError("CROSS_MEMBER_MESSAGE", "文档归属校验失败");
  if (doc.r2_key !== buildR2Key(message.user_id, message.member_id, message.document_id, doc.mime_type)) {
    throw new ParseError("R2_KEY_MISMATCH", "原件路径与文档归属不符");
  }

  // 3) 取 R2 原件。**读 body 前先按元数据校验**（P1 修复：complete 校验通过后，
  //    对象仍可能被有效期内的同一 presigned PUT 覆盖——签名校验头挡新上传，但已签出
  //    的旧 URL 无法追溯撤销）。大小超限（10MB 门禁）或与声明不符，在缓冲任何字节、
  //    调任何模型之前拒绝；随后读体重算 sha256 双重核对。无 body 的 head() 不吃隔离
  //    存储的流回收问题。
  const object = await bucket.get(doc.r2_key);
  if (!object) throw new ParseError("R2_OBJECT_MISSING", "原件对象缺失");
  if (object.size > MAX_FILE_BYTES || object.size !== doc.size_bytes) {
    object.body.cancel().catch(() => undefined); // 释放流，不留悬空读
    throw new ParseError("R2_SIZE_MISMATCH", "对象大小与声明不符或超上限");
  }
  const bytes = await object.arrayBuffer();
  const actualSha = await computeSha256Hex(bytes);
  if (actualSha !== doc.sha256) {
    throw new ParseError("R2_HASH_MISMATCH", "对象内容与声明哈希不符");
  }

  // 4) 解析：图片直接 vision；PDF 抽文本层，不足则 parseDocument 抛 SCANNED_PDF_UNSUPPORTED。
  const input: ParseInput = { bytes, mimeType: doc.mime_type };
  if (doc.mime_type.startsWith("image/") && deps.getImageUrl) {
    try {
      const url = await deps.getImageUrl(doc.r2_key);
      if (!url) throw new Error();
      input.imageUrl = url;
    } catch {
      throw new ParseError("IMAGE_URL_SIGN_FAILED", "原件读取授权失败", undefined, "transcription");
    }
  }
  if (doc.mime_type === "application/pdf") {
    try {
      const extracted = await extractPdfText(bytes);
      input.extractedPdfText = extracted.sufficient ? extracted.content : null;
    } catch (_error) {
      throw new ParseError("PDF_EXTRACT_FAILED", "PDF 文本抽取失败", undefined, "pdf-extract");
    }
  }
  const parsed = await parseDocument(provider, input);

  // 5) 索引：done 与 partial 都索引全文（content_md 是检索最终兜底）。
  const { chunkCount } = await indexWithDiagnostics(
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
         content_md = ?, payload = ?, parse_status = ?, parse_error = ?, parse_claimed = 0, parse_started_at = NULL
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

function diagnosticCode(error: unknown): string {
  if (error instanceof ParseError && error.diagnosticCode) return error.diagnosticCode;
  return errorCode(error);
}

async function readDiagnosticMimeType(db: D1Database, message: ParseMessage): Promise<string> {
  const row = await db
    .prepare("SELECT mime_type FROM documents WHERE id = ? AND member_id = ? AND user_id = ?")
    .bind(message.document_id, message.member_id, message.user_id)
    .first<{ mime_type: string }>();
  return row?.mime_type ?? "unknown";
}

async function indexWithDiagnostics(
  deps: Pick<QueueDeps, "db" | "index" | "provider">,
  input: Parameters<typeof indexParsedDocument>[1],
): Promise<{ chunkCount: number }> {
  try {
    return await indexParsedDocument(deps, input);
  } catch (error) {
    if (error instanceof ParseError) throw error;
    throw new ParseError("INDEX_FAILED", "INDEX_FAILED", undefined, "index");
  }
}

async function logDiagnostic(deps: QueueDeps, message: ParseMessage, error: unknown, attempt: number): Promise<void> {
  if (!deps.logger) return;
  deps.logger({
    document_id: message.document_id,
    member_id: message.member_id,
    mime_type: await readDiagnosticMimeType(deps.db, message),
    parse_generation: message.parse_generation,
    stage: error instanceof ParseError ? error.stage : "unknown",
    error_code: diagnosticCode(error),
    attempt,
  });
}

async function markFailed(db: D1Database, message: ParseMessage, error: unknown): Promise<void> {
  await db
    .prepare(
      `UPDATE documents SET parse_status = 'failed', parse_error = ?, parse_claimed = 0, parse_started_at = NULL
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
        if (!noStateWrite) {
          await markFailed(deps.db, message.body, error);
          await logDiagnostic(deps, message.body, error, message.attempts);
        }
        message.ack();
      } else {
        await markForRetry(deps.db, message.body, error);
        await logDiagnostic(deps, message.body, error, message.attempts);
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
    getImageUrl: (key) => presignGet(env, key),
    logger: (entry) => console.warn("medory-parse diagnostic", entry),
  };
  return handleParseBatch(batch, deps, ctx);
}
