import { Hono } from "hono";
import { streamSSE } from "hono/streaming";
import { normalizeDocType, type ParseEventPayload } from "@medory/shared";
import type { AppEnv } from "../types";
import { requireMemberAccess } from "../middleware/require-member-access";

export const documentEvents = new Hono<AppEnv>();

// 终态：不再产生新状态，无需继续轮询。
const TERMINAL = new Set(["done", "partial", "failed"]);
const POLL_MS = 2_000;
const MAX_STREAM_MS = 5 * 60_000;

interface StatusRow {
  document_id: string;
  parse_status: string;
  doc_type: string | null;
  summary: string | null;
  parse_error: string | null;
}

/**
 * 解析状态 SSE。MVP 不用 Durable Objects：Queue consumer 与本请求是两次独立 Worker
 * invocation，无共享内存或发布订阅，故每 POLL_MS 轮询 D1 且只推变化过的行。
 * 查询恒带 member_id + user_id 双重过滤，绝不推送其他成员的文档。
 */
documentEvents.get("/events", requireMemberAccess, async (c) => {
  const memberId = c.get("memberId");
  const userId = c.get("userId");
  // once=1 只在测试环境生效：不以 query 自身作开关，防生产用户绕过流式行为。
  const snapshotOnly = c.env.ENVIRONMENT === "test" && c.req.query("once") === "1";

  return streamSSE(c, async (stream) => {
    const seen = new Map<string, string>();
    const started = Date.now();
    do {
      const rows = await c.env.DB.prepare(
        `SELECT id AS document_id, parse_status, doc_type, summary, parse_error
         FROM documents WHERE member_id = ? AND user_id = ? ORDER BY created_at`
      )
        .bind(memberId, userId)
        .all<StatusRow>();

      for (const row of rows.results) {
        const payload: ParseEventPayload = {
          document_id: row.document_id,
          parse_status: row.parse_status as ParseEventPayload["parse_status"],
          doc_type: row.doc_type ? normalizeDocType(row.doc_type) : null,
          summary: row.summary,
          parse_error: row.parse_error,
        };
        const signature = JSON.stringify(payload);
        if (seen.get(row.document_id) !== signature) {
          seen.set(row.document_id, signature);
          await stream.writeSSE({ event: "document-status", data: signature, id: row.document_id });
        }
      }

      if (snapshotOnly) return;
      // 无进行中文档即收流：客户端 hook 在出现新 pending 时会重新连接。
      const active = rows.results.some((row) => !TERMINAL.has(row.parse_status));
      if (!active) return;
      await stream.writeSSE({ event: "heartbeat", data: String(Date.now()) });
      await stream.sleep(POLL_MS);
    } while (Date.now() - started < MAX_STREAM_MS);
  });
});
