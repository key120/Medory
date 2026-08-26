import { Hono } from "hono";
import type { AppEnv } from "../types";
import type { MemberDetail, MemberSummary } from "@medory/shared";
import { createMemberSchema, updateMemberSchema } from "@medory/shared";
import { requireMemberAccess } from "../middleware/require-member-access";
import { finalizeDeletion } from "./documents";
import { deleteByPrefix } from "../services/storage";

// D1 行 → MemberDetail（JSON string 字段 parse 为数组）
interface MemberRow {
  id: string;
  name: string;
  gender: string | null;
  birth_date: string | null;
  height_cm: number | null;
  weight_kg: number | null;
  blood_type: string | null;
  chronic_conditions: string | null;
  allergies: string | null;
  long_term_meds: string | null;
  notes: string | null;
  created_at: number;
  updated_at: number;
}

function parseJsonArray(s: string | null): string[] {
  if (!s) return [];
  try {
    const v = JSON.parse(s);
    return Array.isArray(v) ? v.map(String) : [];
  } catch {
    return [];
  }
}

function rowToDetail(r: MemberRow): MemberDetail {
  return {
    id: r.id,
    name: r.name,
    gender: r.gender as MemberDetail["gender"],
    birth_date: r.birth_date,
    height_cm: r.height_cm,
    weight_kg: r.weight_kg,
    blood_type: r.blood_type as MemberDetail["blood_type"],
    chronic_conditions: parseJsonArray(r.chronic_conditions),
    allergies: parseJsonArray(r.allergies),
    long_term_meds: parseJsonArray(r.long_term_meds),
    notes: r.notes,
    created_at: r.created_at,
    updated_at: r.updated_at,
  };
}

const SELECT_COLS =
  "id, name, gender, birth_date, height_cm, weight_kg, blood_type, chronic_conditions, allergies, long_term_meds, notes, created_at, updated_at";

// 列表查询：文档与会话计数都用相关子查询（仍以 user_id 为外层边界）。两个子查询都带
// user_id 条件，冗余列因此参与二次过滤——脏行或跨用户行一律不计入。
const memberListSelect = `
  SELECT ${SELECT_COLS.split(", ")
    .map((column) => `m.${column}`)
    .join(", ")},
         (SELECT COUNT(*) FROM documents d
          WHERE d.member_id = m.id AND d.user_id = m.user_id) AS document_count,
         (SELECT COUNT(*) FROM conversations c
          WHERE c.member_id = m.id AND c.user_id = m.user_id) AS conversation_count
  FROM members m
  WHERE m.user_id = ?
  ORDER BY m.created_at DESC`;

// 列表行：基础画像列 + 直接读出的计数。
interface MemberListRow extends MemberRow {
  document_count: number;
  conversation_count: number;
}

export const members = new Hono<AppEnv>();

// 列表：当前用户全部档案 + 真实文档与会话计数
members.get("/", async (c) => {
  const userId = c.get("userId");
  const rows = await c.env.DB.prepare(memberListSelect).bind(userId).all<MemberListRow>();
  const list: MemberSummary[] = rows.results.map((r) => ({
    ...rowToDetail(r),
    document_count: r.document_count,
    conversation_count: r.conversation_count,
  }));
  return c.json(list, 200);
});

// 创建
members.post("/", async (c) => {
  const parsed = createMemberSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: "VALIDATION", details: parsed.error.flatten() }, 400);
  const d = parsed.data;
  const id = crypto.randomUUID();
  const now = Date.now();
  await c.env.DB.prepare(
    `INSERT INTO members
       (id, user_id, name, gender, birth_date, height_cm, weight_kg, blood_type,
        chronic_conditions, allergies, long_term_meds, notes, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  )
    .bind(
      id,
      c.get("userId"),
      d.name,
      d.gender ?? null,
      d.birth_date ?? null,
      d.height_cm ?? null,
      d.weight_kg ?? null,
      d.blood_type ?? null,
      JSON.stringify(d.chronic_conditions ?? []),
      JSON.stringify(d.allergies ?? []),
      JSON.stringify(d.long_term_meds ?? []),
      d.notes ?? null,
      now,
      now
    )
    .run();
  const row = await c.env.DB.prepare(`SELECT ${SELECT_COLS} FROM members WHERE id = ?`)
    .bind(id)
    .first<MemberRow>();
  // 新建档案必然还没有文档与会话，两个计数直接给 0——不要在这里补子查询。
  const summary: MemberSummary = { ...rowToDetail(row!), document_count: 0, conversation_count: 0 };
  return c.json(summary, 201);
});

// 以下端点叠加 requireMemberAccess（第 2 道防线完整形态）
members.get("/:memberId", requireMemberAccess, async (c) => {
  const row = await c.env.DB.prepare(`SELECT ${SELECT_COLS} FROM members WHERE id = ?`)
    .bind(c.get("memberId"))
    .first<MemberRow>();
  return c.json(rowToDetail(row!), 200);
});

members.patch("/:memberId", requireMemberAccess, async (c) => {
  const parsed = updateMemberSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: "VALIDATION", details: parsed.error.flatten() }, 400);
  const d = parsed.data;

  // 动态拼装 SET 子句，只更新出现的字段
  const sets: string[] = [];
  const vals: unknown[] = [];
  const scalar: (keyof typeof d)[] = ["name", "gender", "birth_date", "height_cm", "weight_kg", "blood_type", "notes"];
  for (const k of scalar) {
    if (d[k] !== undefined) { sets.push(`${k} = ?`); vals.push(d[k]); }
  }
  const arrayFields: (keyof typeof d)[] = ["chronic_conditions", "allergies", "long_term_meds"];
  for (const k of arrayFields) {
    if (d[k] !== undefined) { sets.push(`${k} = ?`); vals.push(JSON.stringify(d[k])); }
  }
  sets.push("updated_at = ?");
  vals.push(Date.now());
  vals.push(c.get("memberId"));

  await c.env.DB.prepare(`UPDATE members SET ${sets.join(", ")} WHERE id = ?`).bind(...vals).run();
  const row = await c.env.DB.prepare(`SELECT ${SELECT_COLS} FROM members WHERE id = ?`)
    .bind(c.get("memberId"))
    .first<MemberRow>();
  return c.json(rowToDetail(row!), 200);
});

members.delete("/:memberId", requireMemberAccess, async (c) => {
  const memberId = c.get("memberId");
  const userId = c.get("userId");
  // 逐文档复用同一 finalizeDeletion：先标记 deleting 满足其 deletion_requested=1 前置，
  // 再清各文档的 Vectorize 向量与 R2 原件，最后删 D1 行。
  const docs = await c.env.DB.prepare(
    "SELECT id, r2_key FROM documents WHERE member_id = ? AND user_id = ?"
  )
    .bind(memberId, userId)
    .all<{ id: string; r2_key: string }>();
  for (const doc of docs.results) {
    await c.env.DB.prepare(
      "UPDATE documents SET deletion_requested=1, parse_status='deleting' WHERE id=? AND member_id=? AND user_id=?"
    )
      .bind(doc.id, memberId, userId)
      .run();
    await finalizeDeletion(c.env, { documentId: doc.id, memberId, userId, r2Key: doc.r2_key });
  }
  // 兜底清整个成员前缀（含解析产出的孤儿对象）。尾斜杠必需：deleteByPrefix 是裸字符串前缀匹配，
  // 无尾斜杠会误伤兄弟成员（如 m1 命中 m10/...）。
  await deleteByPrefix(c.env, `users/${userId}/members/${memberId}/`);
  await c.env.DB.prepare("DELETE FROM members WHERE id = ? AND user_id = ?").bind(memberId, userId).run();
  return c.json({ ok: true }, 200);
});
