import { Hono } from "hono";
import type { Context } from "hono";
import { Zip, ZipPassThrough } from "fflate";
import type { AppEnv, Env } from "../types";
import type {
  CompleteResponse,
  DocumentDetail,
  DocumentFact,
  DocumentSummary,
  ParseStatus,
  PresignResponse,
} from "@medory/shared";
import {
  batchDownloadRequestSchema,
  normalizeDocType,
  presignRequestSchema,
  sha256HexToChecksumBase64,
  updateDocumentRequestSchema,
} from "@medory/shared";
import {
  buildLegacyThumbKey,
  buildR2Key,
  buildThumbKey,
  computeSha256Hex,
  LEGACY_THUMBNAIL_MIME,
  presignGet,
  presignPut,
  THUMBNAIL_MIME,
} from "../services/storage";
import { requireMemberAccess } from "../middleware/require-member-access";
import { requireDocumentAccess } from "../middleware/require-document-access";
import { canReparseDocument, PARSE_RECOVERY_TIMEOUT_MS, type ParseRecoveryState } from "../services/parse-recovery";

export const documents = new Hono<AppEnv>();

const DOC_SELECT = `id, member_id, file_name, mime_type, size_bytes, doc_type,
  doc_date, institution, department, summary, parse_status, parse_error, created_at`;

type DocumentRow = {
  id: string;
  member_id: string;
  file_name: string;
  mime_type: string;
  size_bytes: number;
  doc_type: string | null;
  doc_date: string | null;
  institution: string | null;
  department: string | null;
  summary: string | null;
  parse_status: ParseStatus;
  parse_error: string | null;
  created_at: number;
};

function rowToSummary(row: DocumentRow): DocumentSummary {
  return {
    ...row,
    doc_type: row.doc_type ? normalizeDocType(row.doc_type) : null,
  };
}

// 命中同成员同 sha256 时可能查到的既有行（含恢复判断所需字段）。
type DuplicateRow = {
  id: string;
  parse_status: ParseStatus;
  parse_error: string | null;
  r2_key: string;
  sha256: string;
  size_bytes: number;
  mime_type: string;
  file_name: string;
};

function findBySha(c: Context<AppEnv>, memberId: string, userId: string, sha256: string) {
  // user_id 谓词与恢复 UPDATE 的三重作用域同源：脏数据可能让 member_id 命中、
  // user_id 指向他人（手工迁移/历史 bug 的形态），绝不把他人行当自己的可恢复上传。
  return c.env.DB.prepare(
    "SELECT id, parse_status, parse_error, r2_key, sha256, size_bytes, mime_type, file_name FROM documents WHERE member_id = ? AND user_id = ? AND sha256 = ?"
  )
    .bind(memberId, userId, sha256)
    .first<DuplicateRow>();
}

// D1 唯一约束冲突（并发相同 sha256 抢先入库）。miniflare/生产均为
// "... UNIQUE constraint failed: ..."，据此判定而非返回 500。
function isUniqueConstraintError(error: unknown): boolean {
  const parts: string[] = [];
  if (error instanceof Error) {
    parts.push(error.message);
    const cause = (error as { cause?: unknown }).cause;
    if (cause) parts.push(cause instanceof Error ? cause.message : String(cause));
  } else {
    parts.push(String(error));
  }
  return parts.some((p) => /unique constraint failed/i.test(p));
}

// 图片类文档才签缩略图 PUT（image/jpeg）；非图片返回 null。
// 缩略图键由服务端可信上下文派生（buildThumbKey），绝不接受客户端传键。
async function thumbUploadUrlFor(
  c: Context<AppEnv>,
  userId: string,
  memberId: string,
  documentId: string,
  mimeType: string
): Promise<string | null> {
  if (!mimeType.startsWith("image/")) return null;
  return presignPut(c.env, buildThumbKey(userId, memberId, documentId), THUMBNAIL_MIME);
}

// 既有同 sha 文档的响应：pending 或 UPLOAD_ 失败可恢复（复用同一 id + r2_key 重新签名），
// 其余状态视为真正重复，不再签名。
async function respondForDuplicate(
  c: Context<AppEnv>,
  memberId: string,
  userId: string,
  duplicate: DuplicateRow
): Promise<Response> {
  const uploadRecoverable =
    duplicate.parse_status === "pending" ||
    (duplicate.parse_status === "failed" && (duplicate.parse_error?.startsWith("UPLOAD_") ?? false));
  if (uploadRecoverable) {
    // 状态 CAS + 归属复核缺一不可：
    // 1) 只把仍是 pending / UPLOAD_ failed 的行重置回 pending——查找与更新之间行可能被
    //    并发 complete 推进到 processing（P2 竞态的兜底，此处先挡状态回退）；
    // 2) r2_key 必须与可信身份派生路径一致——错位行（key 属于他人前缀）绝不重新签名，
    //    否则签出的 PUT URL 允许覆盖他人对象；
    // 3) meta.changes === 0 一律 fail closed（404），绝不只凭读取快照继续签名。
    if (duplicate.r2_key !== buildR2Key(userId, memberId, duplicate.id, duplicate.mime_type)) {
      return c.json({ error: "NOT_FOUND" }, 404);
    }
    const recovered = await c.env.DB.prepare(
      `UPDATE documents SET parse_status='pending', parse_error=NULL
       WHERE id=? AND member_id=? AND user_id=? AND deletion_requested=0
         AND (parse_status='pending' OR (parse_status='failed' AND parse_error LIKE 'UPLOAD_%'))`
    )
      .bind(duplicate.id, memberId, userId)
      .run();
    if (recovered.meta.changes !== 1) return c.json({ error: "NOT_FOUND" }, 404);
    // 恢复签名同样绑定声明的 sha256：重试上传的仍是当初那份字节（同 sha 才会命中此行）。
    const retryUrl = await presignPut(
      c.env,
      duplicate.r2_key,
      duplicate.mime_type,
      sha256HexToChecksumBase64(duplicate.sha256)
    );
    const thumbUrl = await thumbUploadUrlFor(c, userId, memberId, duplicate.id, duplicate.mime_type);
    return c.json(
      {
        document_id: duplicate.id,
        upload_url: retryUrl,
        thumb_upload_url: thumbUrl,
        duplicate: false,
        duplicate_parse_status: null,
      } satisfies PresignResponse,
      200
    );
  }

  return c.json(
    {
      document_id: duplicate.id,
      upload_url: null,
      thumb_upload_url: null,
      duplicate: true,
      duplicate_parse_status: duplicate.parse_status,
    } satisfies PresignResponse,
    200
  );
}

// ---- presign：签发直传 URL，落 pending 行 ----
documents.post("/presign", requireMemberAccess, async (c) => {
  const parsed = presignRequestSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: "VALIDATION", details: parsed.error.flatten() }, 400);

  const memberId = c.get("memberId");
  const userId = c.get("userId");
  const input = parsed.data;

  const duplicate = await findBySha(c, memberId, userId, input.sha256);
  if (duplicate) return respondForDuplicate(c, memberId, userId, duplicate);

  const documentId = crypto.randomUUID();
  const key = buildR2Key(userId, memberId, documentId, input.mime_type);
  // 原件签名绑定声明 sha256：URL 有效期内只能提交这份字节，校验通过后不可被覆盖。
  const uploadUrl = await presignPut(
    c.env,
    key,
    input.mime_type,
    sha256HexToChecksumBase64(input.sha256)
  );
  const thumbUrl = await thumbUploadUrlFor(c, userId, memberId, documentId, input.mime_type);
  try {
    await c.env.DB.prepare(
      `INSERT INTO documents
         (id, member_id, user_id, r2_key, file_name, mime_type, size_bytes, sha256,
          parse_status, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?)`
    )
      .bind(
        documentId,
        memberId,
        userId,
        key,
        input.file_name,
        input.mime_type,
        input.size_bytes,
        input.sha256,
        Date.now()
      )
      .run();
  } catch (error) {
    // 并发下另一个请求已抢先插入同 (member_id, sha256)。重查既有行并复用，
    // 绝不产生第二行，也绝不把唯一约束冲突暴露为 500。
    if (isUniqueConstraintError(error)) {
      const existing = await findBySha(c, memberId, userId, input.sha256);
      if (existing) return respondForDuplicate(c, memberId, userId, existing);
      // 冲突但查不到本人行：槽位被归属错位的脏行占着（member_id 命中、user_id 他人），
      // 或抢先插入的行已被并发删除。统一 404——既不泄露他人行存在，也不暴露唯一索引细节。
      return c.json({ error: "NOT_FOUND" }, 404);
    }
    throw error;
  }

  return c.json(
    {
      document_id: documentId,
      upload_url: uploadUrl,
      thumb_upload_url: thumbUrl,
      duplicate: false,
      duplicate_parse_status: null,
    } satisfies PresignResponse,
    201
  );
});

// ---- complete：R2 head + 服务端 sha256 校验，通过后原子占用并入队 ----
async function readObjectBytes(object: R2ObjectBody): Promise<ArrayBuffer> {
  return object.arrayBuffer();
}

documents.post("/:docId/complete", requireMemberAccess, requireDocumentAccess, async (c) => {
  const documentId = c.get("docId");
  const memberId = c.get("memberId");
  const userId = c.get("userId");
  const row = await c.env.DB.prepare(
    "SELECT r2_key, size_bytes, sha256, parse_status FROM documents WHERE id = ? AND member_id = ? AND user_id = ?"
  )
    .bind(documentId, memberId, userId)
    .first<{
      r2_key: string;
      size_bytes: number;
      sha256: string;
      parse_status: ParseStatus;
    }>();
  if (!row) return c.json({ error: "NOT_FOUND" }, 404);
  if (row.parse_status !== "pending") {
    return c.json({ document_id: documentId, parse_status: row.parse_status } satisfies CompleteResponse, 200);
  }

  // 先用 head() 做存在性 + 大小校验（廉价元数据，不打开 body 流）：presignPut 只签
  // Content-Type、不约束 Content-Length，客户端可上传远超声明 size_bytes 的对象；必须在读取
  // body 之前用 head() 拦截，避免把超大对象整段缓冲进内存（Worker OOM）。head() 无 body，
  // 也顺带规避了 vitest 隔离存储对未消费流的 teardown 报错。
  const head = await c.env.BUCKET.head(row.r2_key);
  if (!head || head.size !== row.size_bytes) {
    await c.env.DB.prepare(
      "UPDATE documents SET parse_status = 'failed', parse_error = ? WHERE id = ? AND member_id = ? AND user_id = ?"
    )
      .bind("UPLOAD_SIZE_MISMATCH", documentId, memberId, userId)
      .run();
    return c.json({ error: "UPLOAD_INVALID" }, 409);
  }

  // 仅在对象存在且大小相符时才读 body 重算 sha256；arrayBuffer() 完整消费流，保持隔离存储回收干净。
  const object = await c.env.BUCKET.get(row.r2_key);
  if (!object || object.size !== row.size_bytes) {
    // get() 拿到的对象也复核大小：head 与 get 之间对象可能被有效期内 URL 覆盖成另一份
    //（大小不同）。此时取消流不读 body（防超大对象缓冲），按同一稳定码拒绝。
    if (object) object.body.cancel().catch(() => undefined);
    await c.env.DB.prepare(
      "UPDATE documents SET parse_status = 'failed', parse_error = ? WHERE id = ? AND member_id = ? AND user_id = ?"
    )
      .bind("UPLOAD_SIZE_MISMATCH", documentId, memberId, userId)
      .run();
    return c.json({ error: "UPLOAD_INVALID" }, 409);
  }

  const actualSha256 = await computeSha256Hex(await readObjectBytes(object));
  if (actualSha256 !== row.sha256) {
    await c.env.DB.prepare(
      "UPDATE documents SET parse_status = 'failed', parse_error = ? WHERE id = ? AND member_id = ? AND user_id = ?"
    )
      .bind("UPLOAD_HASH_MISMATCH", documentId, memberId, userId)
      .run();
    return c.json({ error: "UPLOAD_INVALID" }, 409);
  }

  const claimed = await c.env.DB.prepare(
    `UPDATE documents
     SET parse_status='processing', parse_error=NULL, parse_generation=parse_generation+1, parse_started_at=?
     WHERE id=? AND member_id=? AND user_id=? AND parse_status='pending' AND deletion_requested=0
     RETURNING parse_generation`
  )
    .bind(Date.now(), documentId, memberId, userId)
    .first<{ parse_generation: number }>();
  if (!claimed) {
    const current = await c.env.DB.prepare(
      "SELECT parse_status FROM documents WHERE id=? AND member_id=? AND user_id=?"
    )
      .bind(documentId, memberId, userId)
      .first<{ parse_status: ParseStatus }>();
    return c.json(
      { document_id: documentId, parse_status: current?.parse_status ?? row.parse_status } satisfies CompleteResponse,
      200
    );
  }
  try {
    await c.env.PARSE_QUEUE.send({
      document_id: documentId,
      member_id: memberId,
      user_id: userId,
      parse_generation: claimed.parse_generation,
    });
  } catch (error) {
    await c.env.DB.prepare(
      "UPDATE documents SET parse_status='pending', parse_error=?, parse_started_at=NULL WHERE id=? AND member_id=? AND user_id=? AND parse_status='processing' AND parse_generation=? AND parse_claimed=0"
    )
      .bind("QUEUE_SEND_FAILED", documentId, memberId, userId, claimed.parse_generation)
      .run();
    throw error;
  }
  return c.json({ document_id: documentId, parse_status: "processing" } satisfies CompleteResponse, 202);
});

// ---- 列表：仅当前成员，按创建时间倒序 ----
documents.get("/", requireMemberAccess, async (c) => {
  const rows = await c.env.DB.prepare(
    `SELECT ${DOC_SELECT} FROM documents
     WHERE member_id = ? AND user_id = ? ORDER BY created_at DESC`
  )
    .bind(c.get("memberId"), c.get("userId"))
    .all<DocumentRow>();
  return c.json(rows.results.map(rowToSummary), 200);
});

// ---- 批量下载：把所选文档打包成 zip。逐个三重作用域取 r2_key，越界 id 跳过（fail-closed）。 ----
// 注册在 GET "/" 之后、GET "/:docId" 之前——否则 POST "/download" 的路径段会被通配详情吞掉。
const BATCH_DOWNLOAD_MAX_BYTES = 100 * 1024 * 1024; // 100MB：Worker 128MB 上限下的保守预算

documents.post("/download", requireMemberAccess, async (c) => {
  const parsed = batchDownloadRequestSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: "VALIDATION", details: parsed.error.flatten() }, 400);

  const memberId = c.get("memberId");
  const userId = c.get("userId");

  type Row = { r2_key: string; file_name: string; size_bytes: number };
  const rows: Row[] = [];
  let totalBytes = 0;
  for (const id of parsed.data.document_ids) {
    const row = await c.env.DB.prepare(
      "SELECT r2_key, file_name, size_bytes FROM documents WHERE id=? AND member_id=? AND user_id=?"
    )
      .bind(id, memberId, userId)
      .first<Row>();
    if (!row) continue; // 越界/不存在的 id：静默跳过，绝不泄露他人文件
    totalBytes += row.size_bytes;
    if (totalBytes > BATCH_DOWNLOAD_MAX_BYTES) return c.json({ error: "BATCH_TOO_LARGE" }, 400);
    rows.push(row);
  }
  if (rows.length === 0) return c.json({ error: "NOT_FOUND" }, 404);

  // 流式打包 + store（level 0，不压缩）：原件多为已压缩图片，对其再跑 DEFLATE 只烧 CPU、
  // 几乎不减小体积（曾导致 Worker exceededCpu）。逐个从 R2 取、推进 zip、把 zip 字节即时流给
  // 客户端，一次只在内存里握一份文件（≤MAX_FILE_BYTES），不再把全部原件 + 整个 zip 同时缓冲。
  const seen = new Map<string, number>();
  let resumePull: (() => void) | null = null;
  let cancelled = false;
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const zip = new Zip((err, chunk, final) => {
        if (err) {
          controller.error(err);
          return;
        }
        if (chunk.length > 0) controller.enqueue(chunk);
        if (final) controller.close();
      });
      const run = async () => {
        for (const row of rows) {
          if (cancelled) return; // 客户端已取消下载：别再白取 R2
          const object = await c.env.BUCKET.get(row.r2_key);
          if (!object) continue; // R2 缺件（删除竞态等）：跳过，不让整批失败
          // zip 内文件名去重：同名追加 -2/-3…（两份 "报告.jpg" ⇒ 报告.jpg + 报告-2.jpg）。
          let name = row.file_name;
          const prior = seen.get(row.file_name);
          if (prior) {
            const dot = row.file_name.lastIndexOf(".");
            const stem = dot > 0 ? row.file_name.slice(0, dot) : row.file_name;
            const ext = dot > 0 ? row.file_name.slice(dot) : "";
            name = `${stem}-${prior + 1}${ext}`;
            seen.set(row.file_name, prior + 1);
          } else {
            seen.set(row.file_name, 1);
          }
          const entry = new ZipPassThrough(name);
          zip.add(entry);
          entry.push(new Uint8Array(await object.arrayBuffer()), true); // 整份推入并结束该条目
          // 背压：消费者（浏览器）来不及读时暂停，避免 zip 输出块在内存里无界堆积。
          while (!cancelled && (controller.desiredSize ?? 1) <= 0) {
            await new Promise<void>((resolve) => {
              resumePull = resolve;
            });
          }
        }
        if (!cancelled) zip.end(); // 触发 final 回调 → controller.close()
      };
      run().catch((err) => controller.error(err));
    },
    pull() {
      const resume = resumePull;
      resumePull = null;
      resume?.();
    },
    cancel() {
      // 客户端断开/取消：解除背压等待，让 run 尽快退出，别继续拉 R2。
      cancelled = true;
      const resume = resumePull;
      resumePull = null;
      resume?.();
    },
  });

  return new Response(stream, {
    status: 200,
    headers: {
      "content-type": "application/zip",
      "content-disposition": `attachment; filename="download.zip"; filename*=UTF-8''${encodeURIComponent("健康资料.zip")}`,
    },
  });
});

// ---- 详情：概要 + 全文 + payload + facts ----
documents.get("/:docId", requireMemberAccess, requireDocumentAccess, async (c) => {
  const row = await c.env.DB.prepare(
    `SELECT ${DOC_SELECT}, patient_name, content_md, payload, parse_started_at, deletion_requested
     FROM documents WHERE id = ? AND member_id = ? AND user_id = ?`
  )
    .bind(c.get("docId"), c.get("memberId"), c.get("userId"))
    .first<
      DocumentRow & ParseRecoveryState & {
        patient_name: string | null;
        content_md: string | null;
        payload: string | null;
      }
    >();
  if (!row) return c.json({ error: "NOT_FOUND" }, 404);
  const facts = await c.env.DB.prepare(
    `SELECT id, category, name, name_norm, value_num, value_text, unit,
      ref_low, ref_high, abnormal_flag, fact_date, source_quote
     FROM document_facts WHERE document_id = ? AND member_id = ? ORDER BY fact_date DESC`
  )
    .bind(c.get("docId"), c.get("memberId"))
    .all<DocumentFact>();
  const { parse_started_at, deletion_requested, ...detailRow } = row;
  return c.json(
    {
      ...rowToSummary(detailRow),
      reparse_allowed: canReparseDocument({ parse_status: row.parse_status, parse_started_at, deletion_requested }, Date.now()),
      patient_name: row.patient_name,
      content_md: row.content_md,
      payload: row.payload ? JSON.parse(row.payload) : {},
      facts: facts.results,
    } satisfies DocumentDetail,
    200
  );
});

// ---- 更新元数据：手动修正 doc_date 和 institution ----
documents.patch("/:docId", requireMemberAccess, requireDocumentAccess, async (c) => {
  const parsed = updateDocumentRequestSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: "VALIDATION", details: parsed.error.flatten() }, 400);

  const documentId = c.get("docId");
  const memberId = c.get("memberId");
  const userId = c.get("userId");
  const { doc_date, institution } = parsed.data;

  // 至少提供一个字段
  if (doc_date === undefined && institution === undefined) {
    return c.json({ error: "VALIDATION", details: { _errors: ["至少提供一个字段"] } }, 400);
  }

  // 构建动态 UPDATE 语句
  const updates: string[] = [];
  const binds: (string | null)[] = [];

  if (doc_date !== undefined) {
    updates.push("doc_date = ?");
    binds.push(doc_date);
  }
  if (institution !== undefined) {
    updates.push("institution = ?");
    binds.push(institution);
  }

  const result = await c.env.DB.prepare(
    `UPDATE documents SET ${updates.join(", ")} WHERE id = ? AND member_id = ? AND user_id = ?`
  )
    .bind(...binds, documentId, memberId, userId)
    .run();

  // 三重作用域：0 行说明文档不存在或不属于当前用户
  if (result.meta.changes === 0) {
    return c.json({ error: "NOT_FOUND" }, 404);
  }

  return c.json({ ok: true }, 200);
});

// ---- 原件：302 到短时签名的 GET URL（键含当前成员前缀）----
documents.get("/:docId/file", requireMemberAccess, requireDocumentAccess, async (c) => {
  const row = await c.env.DB.prepare(
    "SELECT r2_key FROM documents WHERE id = ? AND member_id = ? AND user_id = ?"
  )
    .bind(c.get("docId"), c.get("memberId"), c.get("userId"))
    .first<{ r2_key: string }>();
  if (!row) return c.json({ error: "NOT_FOUND" }, 404);
  return c.redirect(await presignGet(c.env, row.r2_key), 302);
});

// ---- 缩略图：卡片专用。命中则经 Worker 流式回源并给可缓存头；未命中回退原件 302。----
// 与 /file 一样过双守卫；键由可信上下文派生。老文档/生成失败没有缩略图对象 ⇒ 回退原件，行为等同旧 /file，不回归。
documents.get("/:docId/thumb", requireMemberAccess, requireDocumentAccess, async (c) => {
  const userId = c.get("userId");
  const memberId = c.get("memberId");
  const docId = c.get("docId");
  // 三重作用域查一次：既确认行存在，又拿到原件键用于回退（越界/不存在 → 404，不泄露）。
  const row = await c.env.DB.prepare(
    "SELECT r2_key FROM documents WHERE id = ? AND member_id = ? AND user_id = ?"
  )
    .bind(docId, memberId, userId)
    .first<{ r2_key: string }>();
  if (!row) return c.json({ error: "NOT_FOUND" }, 404);

  // 新格式（JPEG）优先；未命中则回源迁移期存量的旧格式（WebP）——存量文档的缩略图不能因
  // 改键而失效，否则卡片退回拉 4MB 原件。
  const candidates: Array<{ key: string; mime: string }> = [
    { key: buildThumbKey(userId, memberId, docId), mime: THUMBNAIL_MIME },
    { key: buildLegacyThumbKey(userId, memberId, docId), mime: LEGACY_THUMBNAIL_MIME },
  ];
  for (const candidate of candidates) {
    const thumb = await c.env.BUCKET.get(candidate.key);
    if (!thumb) continue;
    // 直接把 R2 body 流式转发，绝不 arrayBuffer() 整段缓冲（内存红线）。
    // private：仅浏览器缓存、不进 Cloudflare 边缘共享缓存 ⇒ 无跨用户边缘泄漏；URL 稳定 ⇒ 重复打开命中缓存瞬显。
    return new Response(thumb.body, {
      status: 200,
      headers: {
        "content-type": candidate.mime,
        "cache-control": "private, max-age=86400",
      },
    });
  }
  return c.redirect(await presignGet(c.env, row.r2_key), 302);
});

// ---- reparse：三个终态或已超时 processing 可重解析；许可由服务端时间与 CAS 决定 ----
documents.post("/:docId/reparse", requireMemberAccess, requireDocumentAccess, async (c) => {
  const documentId = c.get("docId");
  const memberId = c.get("memberId");
  const userId = c.get("userId");
  const row = await c.env.DB.prepare(
    "SELECT parse_status, parse_started_at, deletion_requested, parse_generation FROM documents WHERE id = ? AND member_id = ? AND user_id = ?"
  )
    .bind(documentId, memberId, userId)
    .first<ParseRecoveryState & { parse_generation: number }>();
  if (!row) return c.json({ error: "NOT_FOUND" }, 404);
  const now = Date.now();
  if (!canReparseDocument(row, now)) return c.json({ error: "REPARSE_NOT_ALLOWED" }, 409);

  // 必须在 UPDATE 重验时间：SELECT 后旧排队消息可能刚被 claim，不能抢占活跃 consumer。
  const claimed = await c.env.DB.prepare(
    `UPDATE documents
     SET parse_status = 'processing', parse_error = NULL, parse_generation=parse_generation+1,
         parse_claimed=0, parse_started_at=?
     WHERE id = ? AND member_id = ? AND user_id = ? AND deletion_requested=0 AND parse_generation=?
       AND (parse_status IN ('failed', 'partial', 'done')
         OR (parse_status='processing' AND parse_started_at >= 0 AND parse_started_at <= ?))
     RETURNING parse_generation`
  )
    .bind(now, documentId, memberId, userId, row.parse_generation, now - PARSE_RECOVERY_TIMEOUT_MS)
    .first<{ parse_generation: number }>();
  if (!claimed) return c.json({ error: "REPARSE_ALREADY_QUEUED" }, 409);
  try {
    await c.env.PARSE_QUEUE.send({
      document_id: documentId,
      member_id: memberId,
      user_id: userId,
      parse_generation: claimed.parse_generation,
    });
  } catch (error) {
    // 过期任务恢复入队失败后保留可重试 failed，而非恢复一个无人处理的 processing。
    // 若发送确认丢失但 consumer 已认领，则保留它的实际状态/时钟，不抢占在途任务。
    await c.env.DB.prepare(
      `UPDATE documents SET parse_status = ?, parse_error = ?, parse_claimed=0, parse_started_at=NULL
       WHERE id = ? AND member_id = ? AND user_id = ? AND parse_generation = ?
         AND parse_status='processing' AND parse_claimed=0 AND deletion_requested=0`
    )
      .bind(row.parse_status === "processing" ? "failed" : row.parse_status,
        "QUEUE_SEND_FAILED", documentId, memberId, userId, claimed.parse_generation)
      .run();
    throw error;
  }
  return c.json({ document_id: documentId, parse_status: "processing" } satisfies CompleteResponse, 202);
});

// ---- delete：原子标记 deleting + 失效在途 generation，然后无条件同步清理三处存储 ----
// 允许对已卡在 deleting 的行再次进入（幂等恢复）：CAS 不再要求 deletion_requested=0。
// 历史 bug：被 consumer claim 的删除只标记 + 202，交给 consumer 补偿，但 consumer 见
// deletion_requested=1 只 ack 或至多删自己写的向量、从不清 R2/D1 ⇒ 行永久卡在 deleting、
// 用户零恢复路径。现改为无条件同步 finalizeDeletion：parse_generation+1 使任何在途 consumer 的
// finalize CAS 必失败（不会写终态），R2/D1 由此处权威清理；finalizeDeletion 幂等 ⇒ 中途失败
// 再点一次删除即自愈。
documents.delete("/:docId", requireMemberAccess, requireDocumentAccess, async (c) => {
  const docId = c.get("docId");
  const memberId = c.get("memberId");
  const userId = c.get("userId");
  const marked = await c.env.DB.prepare(
    `UPDATE documents SET deletion_requested=1, parse_status='deleting', parse_generation=parse_generation+1
     WHERE id=? AND member_id=? AND user_id=?
     RETURNING r2_key`
  )
    .bind(docId, memberId, userId)
    .first<{ r2_key: string }>();
  // 到这里守卫已确认归属；查不到只可能是与另一次删除竞态、行已消失 ⇒ 统一 404，不泄露存在性。
  if (!marked) return c.json({ error: "NOT_FOUND" }, 404);

  await finalizeDeletion(c.env, { documentId: docId, memberId, userId, r2Key: marked.r2_key });
  return c.json({ ok: true }, 200);
});

// Vectorize deleteByIds 单批上限保守取 1000。
const VECTORIZE_DELETE_BATCH = 1000;

/**
 * 唯一允许真正删除文档的函数。顺序固定为 Vectorize → R2 → D1：
 * 只有外部资源清理成功后，才删除 D1 行（且必须仍是 deletion_requested=1）。
 * 任一步失败即抛出，保留 deleting 行与其 chunk 行，交由后续 reaper/retry 继续，
 * 绝不先删 D1、也绝不据此返回成功。chunks 无 generation 列，取该文档全部向量 id。
 */
export async function finalizeDeletion(
  env: Env,
  args: { documentId: string; memberId: string; userId: string; r2Key: string }
): Promise<void> {
  const { documentId, memberId, userId, r2Key } = args;

  const chunkRows = await env.DB.prepare(
    "SELECT id FROM chunks WHERE document_id = ? AND member_id = ?"
  )
    .bind(documentId, memberId)
    .all<{ id: string }>();
  const ids = chunkRows.results.map((r) => r.id);

  // 1) 先清 Vectorize（每批 ≤1000）。无 chunk 时不触碰绑定。
  for (let i = 0; i < ids.length; i += VECTORIZE_DELETE_BATCH) {
    await env.VECTORIZE.deleteByIds(ids.slice(i, i + VECTORIZE_DELETE_BATCH));
  }

  // 2) 再删 R2 原件与缩略图（单文档：删精确 key）。缩略图可能不存在（非图片/老文档），
  //    R2 delete 对不存在的键是幂等 no-op，无需先探测。
  //    新旧两种格式都删：迁移期存量 .thumb.webp 若不清，会留下永远无人访问的孤儿对象。
  await env.BUCKET.delete(r2Key);
  await env.BUCKET.delete(buildThumbKey(userId, memberId, documentId));
  await env.BUCKET.delete(buildLegacyThumbKey(userId, memberId, documentId));

  // 3) 最后删 D1 行（仅当仍处于 deletion_requested=1）；级联清除 chunks / facts。
  await env.DB.prepare(
    "DELETE FROM documents WHERE id = ? AND member_id = ? AND user_id = ? AND deletion_requested = 1"
  )
    .bind(documentId, memberId, userId)
    .run();
}
