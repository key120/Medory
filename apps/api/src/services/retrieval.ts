import { RETRIEVABLE_PARSE_STATUSES, type MemberDetail } from "@medory/shared";
import { normalizeMedicalTerm } from "../config/medical-terms";
import type { LLMProvider } from "./llm/types";
import type { QueriedVectorMetadata, VectorIndex } from "./vector-index";

// 三层混合检索（规格 5.1）：① 成员画像每次必读 → ② 指标/趋势问题走 document_facts 精确查询
// → ③ Vectorize 语义片段兜底。三层全部以经守卫校验过的 memberId 为唯一边界。
//
// 第一性约束（规格 3.2 第 3 道防线）：本模块的每条 SQL 都带全部可用 id，且对返回行做运行时
// 归属断言。**宁可报错，不可串档**——检测到越界一律抛 CrossMemberLeakError，不静默过滤、
// 不降级、不继续调模型。memberId / userId 只能由调用方从 context 传入（`c.get("memberId")`），
// 本模块不认识 body / query。

/** 语义层每次检索的向量命中上限（规格 5.1「topK=8」）。 */
const SEMANTIC_TOP_K = 8;

/** 趋势词白名单（规格 5.1 查询路由规则 1）。只认这四个明确词，不做同义扩展或模糊猜测。 */
const TREND_KEYWORDS = ["变化", "趋势", "对比", "最近"] as const;

/**
 * 从问题里截取指标别名候选的最大窗口长度。词典里最长别名是 10 个字符
 * （"天门冬氨酸氨基转移酶" / "游离三碘甲状腺原氨酸"），留 2 字符余量。
 * 若 `config/medical-terms.ts` 新增更长别名，需同步调大此常量。
 */
const MAX_TERM_WINDOW = 12;

/** 候选词切分：中文无分词空格，先按「非字母数字连字符」切段，再在段内滑窗。 */
const TERM_SEGMENT_PATTERN = /[\p{L}\p{N}-]+/gu;
/** 纯 ASCII 缩写候选（TC / LDL-C / HbA1c…），需额外的词边界校验。 */
const ASCII_TERM_PATTERN = /^[A-Za-z0-9-]+$/;
const ASCII_WORD_CHAR_PATTERN = /[A-Za-z0-9]/;

/** 成员画像列（与 routes/members.ts 的读模型一致，供 rowToMemberDetail 使用）。 */
const MEMBER_COLUMNS =
  "id, name, gender, birth_date, height_cm, weight_kg, blood_type, chronic_conditions, allergies, long_term_meds, notes, created_at, updated_at";

/**
 * 检测到成员边界被跨越时抛出：向量 metadata、D1 行或画像行的归属与期望成员不一致。
 * 调用方（任务 7 的消息路由）必须把它当终止条件，只回 `{ type: "error", code: "CROSS_MEMBER_LEAK" }`，
 * 绝不把「过滤掉越界数据后继续回答」当降级方案。
 */
export class CrossMemberLeakError extends Error {
  readonly code = "CROSS_MEMBER_LEAK";
  constructor(
    public readonly expectedMemberId: string,
    public readonly actualMemberId: string,
  ) {
    super("CROSS_MEMBER_LEAK");
    this.name = "CrossMemberLeakError";
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

/** 检索自身的稳定错误码（非越界类）。诊断只含稳定码，不含成员数据或模型响应。 */
export type RetrievalErrorCode = "MEMBER_NOT_FOUND" | "QUESTION_EMBEDDING_FAILED";

export class RetrievalError extends Error {
  constructor(public readonly code: RetrievalErrorCode) {
    super(code);
    this.name = "RetrievalError";
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

export type RetrievalChunk = {
  chunk_id: string;
  document_id: string;
  member_id: string;
  text: string;
  doc_name: string;
  doc_date: string | null;
  char_start: number;
  char_end: number;
  score: number;
};

export type RetrievalFact = {
  id: string;
  document_id: string;
  member_id: string;
  name: string;
  name_norm: string | null;
  value_num: number | null;
  value_text: string | null;
  unit: string | null;
  fact_date: string;
  source_quote: string;
  char_start: number | null;
  char_end: number | null;
};

export type RetrievalResult = {
  member: MemberDetail;
  facts: RetrievalFact[];
  chunks: RetrievalChunk[];
  /** 本次是否检索到该成员的个人资料；false 时任务 5 切换到「无资料对话」的 system prompt（规格 5.1）。 */
  hasPersonalData: boolean;
};

export interface RetrieveInput {
  db: D1Database;
  index: VectorIndex;
  provider: Pick<LLMProvider, "embed">;
  /** 只能来自 requireMemberAccess 写入的 `c.get("memberId")`。 */
  memberId: string;
  /** 只能来自 requireAuth 写入的 `c.get("userId")`。 */
  userId: string;
  question: string;
}

interface MemberProfileRow {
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

interface FactRow {
  id: string;
  document_id: string;
  member_id: string;
  name: string;
  name_norm: string | null;
  value_num: number | null;
  value_text: string | null;
  unit: string | null;
  fact_date: string;
  source_quote: string;
  char_start: number | null;
  char_end: number | null;
  /** JOIN 出来的 documents.member_id，用于与 facts.member_id 交叉断言。 */
  doc_member_id: string;
}

interface ChunkRow {
  id: string;
  document_id: string;
  member_id: string;
  text: string;
  char_start: number;
  char_end: number;
  /** JOIN 出来的 documents.member_id，用于与 chunks.member_id + 向量 metadata 三方交叉断言。 */
  doc_member_id: string;
  file_name: string;
  doc_date: string | null;
}

/** 经运行时断言后可信的一条向量命中。 */
interface ValidatedMatch {
  chunkId: string;
  documentId: string;
  score: number;
}

/**
 * D1 里数组字段存的是 JSON string，坏值一律退化成空数组（与 routes/members.ts 的
 * parseJsonArray 语义一致）。此处刻意在 service 内独立实现：service 不得反向依赖 route 层，
 * 两份实现若要合并应下沉到 lib，而不是跨层 import。
 */
function parseJsonArray(value: string | null): string[] {
  if (!value) return [];
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed.map(String) : [];
  } catch {
    return [];
  }
}

function rowToMemberDetail(row: MemberProfileRow): MemberDetail {
  return {
    id: row.id,
    name: row.name,
    gender: row.gender as MemberDetail["gender"],
    birth_date: row.birth_date,
    height_cm: row.height_cm,
    weight_kg: row.weight_kg,
    blood_type: row.blood_type as MemberDetail["blood_type"],
    chronic_conditions: parseJsonArray(row.chronic_conditions),
    allergies: parseJsonArray(row.allergies),
    long_term_meds: parseJsonArray(row.long_term_meds),
    notes: row.notes,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

function placeholders(count: number): string {
  return Array.from({ length: count }, () => "?").join(", ");
}

/** 段内某个 ASCII 候选两侧都不是 ASCII 字母数字：避免 "watch" 里的 "tc" 被当成指标 TC。 */
function hasAsciiWordBoundary(segment: string, start: number, end: number): boolean {
  const before = start > 0 ? segment[start - 1] : "";
  const after = end < segment.length ? segment[end] : "";
  return !ASCII_WORD_CHAR_PATTERN.test(before) && !ASCII_WORD_CHAR_PATTERN.test(after);
}

/**
 * 收集问题里命中的指标规范键。中文没有分词空格，故先切段再在段内滑窗，
 * 每个候选**必须整体**通过 normalizeMedicalTerm 的精确查表（中文精确、ASCII 大小写不敏感）——
 * 归一化环节没有任何模糊/前缀/子串放宽，未命中的候选直接丢弃。
 */
function collectMetricKeys(question: string): string[] {
  const keys = new Set<string>();
  for (const segment of question.match(TERM_SEGMENT_PATTERN) ?? []) {
    for (let start = 0; start < segment.length; start += 1) {
      const limit = Math.min(MAX_TERM_WINDOW, segment.length - start);
      for (let size = 1; size <= limit; size += 1) {
        const candidate = segment.slice(start, start + size);
        const canonical = normalizeMedicalTerm(candidate);
        if (!canonical) continue;
        if (ASCII_TERM_PATTERN.test(candidate) && !hasAsciiWordBoundary(segment, start, start + size)) continue;
        keys.add(canonical);
      }
    }
  }
  return [...keys];
}

function hasTrendKeyword(question: string): boolean {
  return TREND_KEYWORDS.some((keyword) => question.includes(keyword));
}

/**
 * 第 1 层：成员画像，每次必读且不受路由规则影响（规格 5.1 ③）。
 * 查询同时带 id + user_id，查不到就 fail closed（不降级成只按主键查），
 * 且必须发生在任何模型调用之前——不存在的成员绝不该产生一次 embedding 计费。
 */
async function loadMemberProfile(db: D1Database, memberId: string, userId: string): Promise<MemberDetail> {
  const row = await db
    .prepare(`SELECT ${MEMBER_COLUMNS} FROM members WHERE id = ? AND user_id = ?`)
    .bind(memberId, userId)
    .first<MemberProfileRow>();
  if (!row) throw new RetrievalError("MEMBER_NOT_FOUND");
  // 防御性断言：SQL 已按 id 过滤，若返回行仍不是本成员说明存储层被绕过。
  if (row.id !== memberId) throw new CrossMemberLeakError(memberId, row.id);
  return rowToMemberDetail(row);
}

/**
 * 第 2 层：facts 趋势层。只在「问题精确命中已配置指标别名」且「含明确趋势词」时启用；
 * 其余问题一律返回空，交给语义层（规格 5.1 查询路由规则 1/2）。
 */
async function retrieveFacts(
  db: D1Database,
  memberId: string,
  userId: string,
  nameNorms: string[],
): Promise<RetrievalFact[]> {
  if (nameNorms.length === 0) return [];
  const statuses = [...RETRIEVABLE_PARSE_STATUSES];
  const rows = await db
    .prepare(
      `SELECT f.id, f.document_id, f.member_id, f.name, f.name_norm, f.value_num, f.value_text, f.unit,
              f.fact_date, f.source_quote, f.char_start, f.char_end, d.member_id AS doc_member_id
         FROM document_facts f
         JOIN documents d ON d.id = f.document_id
        WHERE f.member_id = ?
          AND f.name_norm IN (${placeholders(nameNorms.length)})
          AND d.member_id = ?
          AND d.user_id = ?
          AND d.parse_status IN (${placeholders(statuses.length)})
        ORDER BY f.fact_date DESC, f.id`,
    )
    .bind(memberId, ...nameNorms, memberId, userId, ...statuses)
    .all<FactRow>();

  return rows.results.map((row) => {
    // 冗余列 + JOIN 出的文档归属都要与期望成员一致，任一不符即越界（不静默过滤）。
    if (row.member_id !== memberId) throw new CrossMemberLeakError(memberId, row.member_id);
    if (row.doc_member_id !== memberId) throw new CrossMemberLeakError(memberId, row.doc_member_id);
    return {
      id: row.id,
      document_id: row.document_id,
      member_id: row.member_id,
      name: row.name,
      name_norm: row.name_norm,
      value_num: row.value_num,
      value_text: row.value_text,
      unit: row.unit,
      fact_date: row.fact_date,
      source_quote: row.source_quote,
      char_start: row.char_start,
      char_end: row.char_end,
    };
  });
}

/**
 * 校验向量命中的 metadata，**必须在读 D1 之前**执行：不可信的命中不该有机会变成一条查询条件。
 * member_id 不等于期望值即越界；document_id 缺失或空串意味着这条命中无法归属到任何文档，
 * 同样按不一致处理（fail closed）。同时按 chunk id 去重保留最高分，并按分数降序。
 */
function validateMatches(
  matches: Array<{ id: string; score: number; metadata: QueriedVectorMetadata }>,
  memberId: string,
): ValidatedMatch[] {
  const best = new Map<string, ValidatedMatch>();
  for (const match of matches) {
    const metadataMemberId = match.metadata?.member_id ?? "";
    if (metadataMemberId !== memberId) throw new CrossMemberLeakError(memberId, metadataMemberId);
    const documentId = match.metadata?.document_id ?? "";
    // 无法归属的命中：actual 只能报 metadata 自称的成员（此处与期望相同），错误语义仍是「归属不可信」。
    if (!documentId) throw new CrossMemberLeakError(memberId, metadataMemberId);
    const existing = best.get(match.id);
    if (!existing || match.score > existing.score) {
      best.set(match.id, { chunkId: match.id, documentId, score: match.score });
    }
  }
  return [...best.values()].sort((a, b) => b.score - a.score);
}

/**
 * 第 3 层：语义片段。只对问题做一次 embedding；Vectorize 带 member_id filter 后，命中 id 仍要过
 * D1 二次过滤（chunks + documents 双成员谓词 + user_id + 可检索状态），最后再做三方归属断言。
 */
async function retrieveChunks(
  db: D1Database,
  index: VectorIndex,
  provider: Pick<LLMProvider, "embed">,
  memberId: string,
  userId: string,
  question: string,
): Promise<RetrievalChunk[]> {
  const embeddings = await provider.embed([question]);
  const queryVector = embeddings[0];
  if (!queryVector || queryVector.length === 0) throw new RetrievalError("QUESTION_EMBEDDING_FAILED");

  const hits = await index.query(queryVector, {
    topK: SEMANTIC_TOP_K,
    filter: { member_id: memberId },
    returnMetadata: "all",
  });
  const validated = validateMatches(hits.matches, memberId);
  // 空命中直接返回：绝不拼出 `IN ()` 这种非法 SQL，也不做一次无意义的 D1 往返。
  if (validated.length === 0) return [];

  const chunkIds = validated.map((match) => match.chunkId);
  const statuses = [...RETRIEVABLE_PARSE_STATUSES];
  const rows = await db
    .prepare(
      `SELECT c.id, c.document_id, c.member_id, c.text, c.char_start, c.char_end,
              d.member_id AS doc_member_id, d.file_name, d.doc_date
         FROM chunks c
         JOIN documents d ON d.id = c.document_id
        WHERE c.id IN (${placeholders(chunkIds.length)})
          AND c.member_id = ?
          AND d.member_id = ?
          AND d.user_id = ?
          AND d.parse_status IN (${placeholders(statuses.length)})`,
    )
    .bind(...chunkIds, memberId, memberId, userId, ...statuses)
    .all<ChunkRow>();

  const byId = new Map<string, ChunkRow>();
  for (const row of rows.results) {
    // chunks.member_id、documents.member_id 与向量 metadata（已断言等于 memberId）三者必须一致；
    // 任一不符立即抛错，不静默过滤、不降级。
    if (row.member_id !== memberId) throw new CrossMemberLeakError(memberId, row.member_id);
    if (row.doc_member_id !== memberId) throw new CrossMemberLeakError(memberId, row.doc_member_id);
    byId.set(row.id, row);
  }

  // 未返回的命中是被 SQL 谓词正当排除的（不可检索状态、已删除、归属不符），跳过即可——
  // 缺行不是越界，越界只由「返回了归属不符的行」定义。
  const chunks: RetrievalChunk[] = [];
  for (const match of validated) {
    const row = byId.get(match.chunkId);
    if (!row) continue;
    chunks.push({
      chunk_id: row.id,
      document_id: row.document_id,
      member_id: row.member_id,
      text: row.text,
      doc_name: row.file_name,
      // doc_date 取 D1 的真值：向量 metadata 里无日期时是空字符串占位（indexer.ts），不能外泄。
      doc_date: row.doc_date,
      char_start: row.char_start,
      char_end: row.char_end,
      score: match.score,
    });
  }
  return chunks;
}

/**
 * 三层检索入口。顺序固定：画像（含 fail closed 的存在性校验）→ facts 趋势层 → 语义层。
 * 画像与 facts 的越界断言都在唯一一次 embedding 之前，因此任何隔离故障都不会先产生模型调用。
 */
export async function retrieve(input: RetrieveInput): Promise<RetrievalResult> {
  const { db, index, provider, memberId, userId, question } = input;

  const member = await loadMemberProfile(db, memberId, userId);

  const metricKeys = hasTrendKeyword(question) ? collectMetricKeys(question) : [];
  const facts = await retrieveFacts(db, memberId, userId, metricKeys);

  const chunks = await retrieveChunks(db, index, provider, memberId, userId, question);

  return { member, facts, chunks, hasPersonalData: facts.length > 0 || chunks.length > 0 };
}
