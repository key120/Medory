import { Hono } from "hono";
import type { AppEnv } from "../types";
import type {
  Citation,
  ConversationDetail,
  ConversationSummary,
  Message,
  TokenUsage,
} from "@medory/shared";
import {
  citationSchema,
  createConversationSchema,
  renameConversationSchema,
  tokenUsageSchema,
} from "@medory/shared";
import { requireMemberAccess } from "../middleware/require-member-access";
import { requireConversationAccess } from "../middleware/require-conversation-access";

export const conversations = new Hono<AppEnv>();

// message_count 没有存储列，只能派生。子查询同时比对 conversation_id 与冗余 member_id：
// 冗余列因此参与二次过滤——脏行或跨成员消息一律不计入（与 members.ts 的计数子查询同构）。
const CONV_SELECT = `c.id, c.member_id, c.title, c.created_at, c.updated_at,
  (SELECT COUNT(*) FROM messages m
   WHERE m.conversation_id = c.id AND m.member_id = c.member_id) AS message_count`;

interface ConversationRow {
  id: string;
  member_id: string;
  title: string;
  created_at: number;
  updated_at: number;
  message_count: number;
}

interface MessageRow {
  id: string;
  conversation_id: string;
  member_id: string;
  role: Message["role"];
  content: string;
  citations: string | null;
  model: string | null;
  token_usage: string | null;
  created_at: number;
}

function rowToSummary(row: ConversationRow): ConversationSummary {
  return {
    id: row.id,
    member_id: row.member_id,
    title: row.title,
    created_at: row.created_at,
    updated_at: row.updated_at,
    message_count: row.message_count,
  };
}

// citations / token_usage 是自由文本列（NULL、旧格式、写入中断都可能留下畸形值）。
// 一律先 JSON.parse 再逐元素过共享 schema：任一步失败就整体退回安全缺省，
// 绝不把畸形结构（或半截数组）透给前端。api 不直接依赖 zod，故不用 z.array 包装。
function parseCitations(raw: string | null): Citation[] {
  if (!raw) return [];
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(value)) return [];
  const citations: Citation[] = [];
  for (const item of value) {
    const parsed = citationSchema.safeParse(item);
    if (!parsed.success) return [];
    citations.push(parsed.data);
  }
  return citations;
}

function parseTokenUsage(raw: string | null): TokenUsage | null {
  if (!raw) return null;
  try {
    const parsed = tokenUsageSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

function rowToMessage(row: MessageRow): Message {
  return {
    id: row.id,
    conversation_id: row.conversation_id,
    member_id: row.member_id,
    role: row.role,
    content: row.content,
    citations: parseCitations(row.citations),
    model: row.model,
    token_usage: parseTokenUsage(row.token_usage),
    created_at: row.created_at,
  };
}

// 默认标题的日期部分：Worker 请求时刻的 UTC 日历日（YYYY-MM-DD）。
function todayIso(): string {
  return new Date().toISOString().slice(0, 10);
}

// ---- 列表：仅当前成员，按 updated_at 倒序（对应 idx_conversations_member）----
// id 作为末位 tiebreaker：同毫秒 updated_at 下保持稳定次序。
conversations.get("/", requireMemberAccess, async (c) => {
  const rows = await c.env.DB.prepare(
    `SELECT ${CONV_SELECT} FROM conversations c
     WHERE c.member_id = ? AND c.user_id = ?
     ORDER BY c.updated_at DESC, c.id DESC`
  )
    .bind(c.get("memberId"), c.get("userId"))
    .all<ConversationRow>();
  return c.json(rows.results.map(rowToSummary), 200);
});

// ---- 创建：只从 body 读 title；成员身份全部来自可信 context ----
conversations.post("/", requireMemberAccess, async (c) => {
  const parsed = createConversationSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: "VALIDATION", details: parsed.error.flatten() }, 400);

  const memberId = c.get("memberId");
  const userId = c.get("userId");

  // 成员名只用于默认标题。查询仍带全部可用 id，查不到就 fail closed（不猜、不用占位名）。
  const member = await c.env.DB.prepare("SELECT name FROM members WHERE id = ? AND user_id = ?")
    .bind(memberId, userId)
    .first<{ name: string }>();
  if (!member) return c.json({ error: "NOT_FOUND" }, 404);

  // conversations.title 是 NOT NULL，而 createConversationSchema.title 可选 → 缺省必须在这里补齐。
  const title = parsed.data.title ?? `与${member.name}的会话 · ${todayIso()}`;
  const id = crypto.randomUUID();
  const now = Date.now();
  await c.env.DB.prepare(
    `INSERT INTO conversations (id, member_id, user_id, title, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?)`
  )
    .bind(id, memberId, userId, title, now, now)
    .run();

  // 新建会话必然还没有消息，message_count 直接给 0——不要在这里补子查询。
  return c.json(
    {
      id,
      member_id: memberId,
      title,
      created_at: now,
      updated_at: now,
      message_count: 0,
    } satisfies ConversationSummary,
    201
  );
});

// 静态子路径必须注册在 /:conversationId 之前（任务 7 会加 /:conversationId/messages，
// 但那是 :conversationId 的子路径、不与本段冲突）。以下三个端点叠加 requireConversationAccess。

// ---- 详情：会话摘要 + 全部消息（按 created_at, id 升序，不做 10 轮切片）----
conversations.get("/:conversationId", requireMemberAccess, requireConversationAccess, async (c) => {
  const conversationId = c.get("conversationId");
  const memberId = c.get("memberId");
  const row = await c.env.DB.prepare(
    `SELECT ${CONV_SELECT} FROM conversations c
     WHERE c.id = ? AND c.member_id = ? AND c.user_id = ?`
  )
    .bind(conversationId, memberId, c.get("userId"))
    .first<ConversationRow>();
  if (!row) return c.json({ error: "NOT_FOUND" }, 404);

  // 完整历史（UI 侧要能翻到全部记录）；10 轮上下文窗口只在 chat 编排里裁剪，不在这里。
  // 查询同时带冗余 member_id：与守卫独立的一道二次过滤。
  const messages = await c.env.DB.prepare(
    `SELECT id, conversation_id, member_id, role, content, citations, model, token_usage, created_at
     FROM messages WHERE conversation_id = ? AND member_id = ?
     ORDER BY created_at, id`
  )
    .bind(conversationId, memberId)
    .all<MessageRow>();

  return c.json(
    {
      ...rowToSummary(row),
      messages: messages.results.map(rowToMessage),
    } satisfies ConversationDetail,
    200
  );
});

// ---- 重命名：只改 title；updated_at 同步刷新（行发生了变更）----
conversations.patch("/:conversationId", requireMemberAccess, requireConversationAccess, async (c) => {
  const parsed = renameConversationSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: "VALIDATION", details: parsed.error.flatten() }, 400);

  const conversationId = c.get("conversationId");
  const memberId = c.get("memberId");
  const userId = c.get("userId");
  const updated = await c.env.DB.prepare(
    `UPDATE conversations SET title = ?, updated_at = ?
     WHERE id = ? AND member_id = ? AND user_id = ?`
  )
    .bind(parsed.data.title, Date.now(), conversationId, memberId, userId)
    .run();
  // 守卫已确认归属；这里再确认确实命中一行，否则 fail closed 而不是假成功。
  if (!updated.meta.changes) return c.json({ error: "NOT_FOUND" }, 404);

  const row = await c.env.DB.prepare(
    `SELECT ${CONV_SELECT} FROM conversations c
     WHERE c.id = ? AND c.member_id = ? AND c.user_id = ?`
  )
    .bind(conversationId, memberId, userId)
    .first<ConversationRow>();
  if (!row) return c.json({ error: "NOT_FOUND" }, 404);
  return c.json(rowToSummary(row), 200);
});

// ---- 删除：三条件删会话行，消息靠 0004 的 ON DELETE CASCADE 清除 ----
conversations.delete("/:conversationId", requireMemberAccess, requireConversationAccess, async (c) => {
  const deleted = await c.env.DB.prepare(
    "DELETE FROM conversations WHERE id = ? AND member_id = ? AND user_id = ?"
  )
    .bind(c.get("conversationId"), c.get("memberId"), c.get("userId"))
    .run();
  // 守卫已确认归属；这里再确认确实删掉一行，否则 fail closed——绝不为 0 行删除报成功。
  if (!deleted.meta.changes) return c.json({ error: "NOT_FOUND" }, 404);
  return c.json({ ok: true }, 200);
});
