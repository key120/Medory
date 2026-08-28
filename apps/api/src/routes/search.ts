import { Hono } from "hono";
import type { AppEnv } from "../types";
import type { SearchResults } from "@medory/shared";
import { searchQuerySchema } from "@medory/shared";

export const search = new Hono<AppEnv>();

// 每组命中行数上限；同时 ORDER BY id 保证分页裁剪稳定可复现。
const GROUP_LIMIT = 20;

// LIKE 通配符按字面匹配：\ % _ 三个字符一律前缀转义，配合 ESCAPE '\' 子句。
// 不转义的话用户输入 "50%" 会命中一切以 50 开头的名字，搜索语义变成前缀扫描。
function escapeLikePattern(input: string): string {
  return input.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

interface MemberHitRow {
  id: string;
  name: string;
}

interface ConversationHitRow {
  id: string;
  member_id: string;
  member_name: string;
  title: string;
}

interface DocumentHitRow {
  id: string;
  member_id: string;
  member_name: string;
  file_name: string;
}

// 元数据搜索：只搜 members.name / conversations.title / documents.file_name，
// 绝不触 content_md、document_facts、chunks、messages（正文不进本端点）。
// 三个查询都以 user_id 为外层边界；conversations/documents 再叠 JOIN members
// （限定 members.user_id = ?）取 member_name——成员行本身就是归属证明，
// 冗余 user_id 列与 JOIN 谓词共同把守，脏行或跨用户行一律不出现。
search.get("/", async (c) => {
  const parsed = searchQuerySchema.safeParse({ q: c.req.query("q") ?? "" });
  if (!parsed.success) return c.json({ error: "VALIDATION" }, 400);

  const userId = c.get("userId");
  const pattern = `%${escapeLikePattern(parsed.data.q)}%`;

  const memberHits = await c.env.DB.prepare(
    `SELECT id, name FROM members
     WHERE user_id = ? AND name LIKE ? ESCAPE '\\'
     ORDER BY id LIMIT ${GROUP_LIMIT}`
  )
    .bind(userId, pattern)
    .all<MemberHitRow>();

  const conversationHits = await c.env.DB.prepare(
    `SELECT c.id, c.member_id, c.title, m.name AS member_name
     FROM conversations c
     JOIN members m ON m.id = c.member_id AND m.user_id = ?
     WHERE c.user_id = ? AND c.title LIKE ? ESCAPE '\\'
     ORDER BY c.id LIMIT ${GROUP_LIMIT}`
  )
    .bind(userId, userId, pattern)
    .all<ConversationHitRow>();

  const documentHits = await c.env.DB.prepare(
    `SELECT d.id, d.member_id, d.file_name, m.name AS member_name
     FROM documents d
     JOIN members m ON m.id = d.member_id AND m.user_id = ?
     WHERE d.user_id = ? AND d.file_name LIKE ? ESCAPE '\\'
       AND d.member_id IN (SELECT id FROM members WHERE user_id = ?)
     ORDER BY d.id LIMIT ${GROUP_LIMIT}`
  )
    .bind(userId, userId, pattern, userId)
    .all<DocumentHitRow>();

  const results: SearchResults = {
    members: memberHits.results,
    conversations: conversationHits.results,
    documents: documentHits.results,
  };
  return c.json(results, 200);
});
