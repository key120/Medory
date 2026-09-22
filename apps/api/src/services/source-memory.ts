import type { Message } from "@medory/shared";
import { RETRIEVABLE_PARSE_STATUSES } from "@medory/shared";
import { CrossMemberLeakError, type RetrievalChunk } from "./retrieval";

// 会话级来源记忆：把本会话此前轮次已引用过的 chunk 重新送进下一轮 prompt，
// 使模型不会因本轮语义检索未再次命中而推翻先前已溯源的结论。
//
// 隔离（规格 3.2）由 loadHistoricalSources（Task 3）把守：本文件只负责从
// **内存里已读到的完整历史**中取 chunk_id 集合，chunk_id 本身不可信、不可
// 直接作为归属依据。memberId / userId 只能由调用方从 context 传入。

/**
 * 历史来源 chunk 数上限。超限时按「最近被引用」保留，老的丢弃：
 * 长会话里最新引用与当前话题最相关，且这条上限同时是 token 与 D1 IN
 * 子句规模的唯一闸门。调小它比改回「只取窗口内历史」更可控。
 */
export const SESSION_SOURCE_LIMIT = 12;

/**
 * 收集整会话引用过的 chunk_id：按「最后被引用的时刻」去重排序，再截到
 * SESSION_SOURCE_LIMIT。
 *
 * 刻意用最后引用时刻而非首次：一个 chunk 若在近期轮次又被引用，说明它仍
 * 与当前话题相关，应比「很老、之后再没出现」的 chunk 更该留下。
 *
 * 纯函数：不查库、不调模型。history 应为整会话历史（runChatTurn 读的 SQL
 * 无 LIMIT），不受 buildChatPrompt 的 HISTORY_MESSAGE_LIMIT 约束——
 * 这正是「突破 10 轮窗口」的实现点。
 */
export function collectSessionChunkIds(history: Message[]): string[] {
  // 单调递增的「被引用次序」计数器（globalCitationOrder）：每遇到一条 citation
  // 就自增，作为 lastSeen 的次序键。**刻意不用 message 的数组下标**——同一轮
  // 回答里的多条引用会共享同一个下标，倒序排序（稳定）时它们相对顺序不变、
  // 位置相同，截断 slice 会留下先出现的那些，与「保留最近被引用」相悖。计数器
  // 按引用粒度推进，天然表达「第几次被引用」的单调序。
  //
  // history 已由 runChatTurn 按 `created_at, id` 读入，故遍历顺序即引用时序，
  // 无需再读 created_at。
  //
  // 注：曾试过用 created_at 作时间戳以表达「按最后引用时刻淘汰」，并用四组构造
  // 验证能否用单轮截断用例区分两种口径——结论是不能：只要 chunk 出现第二次，
  // 次序键口径下它的位置同样后移，两种口径的存活集恒等。因此取更简单的次序键
  // 口径，不为不可观测的差异付复杂度（YAGNI）。
  const lastSeen = new Map<string, number>();
  let globalCitationOrder = 0;
  for (const message of history) {
    for (const citation of message.citations ?? []) {
      lastSeen.set(citation.chunk_id, globalCitationOrder++);
    }
  }

  return [...lastSeen.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, SESSION_SOURCE_LIMIT)
    .sort((a, b) => a[1] - b[1])
    .map(([chunkId]) => chunkId);
}

/** loadHistoricalSources 的 D1 行形状：chunks 自身列 + JOIN 出来的 documents 归属与展示列。 */
interface HistoricalChunkRow {
  id: string;
  document_id: string;
  member_id: string;
  text: string;
  char_start: number;
  char_end: number;
  /** JOIN 出来的 documents.member_id，与 chunks.member_id 做交叉断言。 */
  doc_member_id: string;
  file_name: string;
  doc_date: string | null;
}

function placeholders(count: number): string {
  return Array.from({ length: count }, () => "?").join(", ");
}

/**
 * 按 chunk_id 回查历史来源的**当前真值**：chunks JOIN documents，谓词与
 * retrieval.ts 的 retrieveChunks 完全对齐（`c.id IN (...)` + `c.member_id` +
 * `d.member_id` + `d.user_id` + 可检索状态），返回行再逐行做归属断言。
 *
 * 为什么不信 messages.citations 里存的 quote/偏移：那是写入时快照，文档可能
 * 已被 reparse（chunk 文本变了、char 偏移错位）或删除。拿不到当前真值就等于
 * 「这个历史来源已失效」，静默跳过它——绝不把陈旧快照当现状喂给模型。
 *
 * **为什么 chunkIds 不可信**：它来自 messages.citations 这个 JSON 快照，
 * 不受成员隔离规则约束（脏数据、历史 bug、轮内被删除的文档都可能写入他人
 * chunk_id）。所以谓词一项都不能少：`c.member_id` 挡 chunks 冗余列，
 * `d.member_id` 与 `d.user_id` 挡 JOIN 回来的文档归属（后者只有谓词能挡，
 * 运行时断言只比较 member_id），`d.parse_status` 挡不可检索文档。
 * 即便如此仍要逐行断言——谓词是编译期写死的唯一防线，一旦被改错/绕过就得 fail
 * closed，绝不能把归属不符的行返回给调用方（第一性约束：宁可报错，不可串档）。
 *
 * 缺行不是越界（与 retrieval.ts 同一判据）：chunk_id 查不到只说明来源已失效
 * （文档已删、状态不可检索、reparse 后 seq 变化），静默跳过即可；越界只由
 * 「返回了归属不符的行」定义。
 *
 * 输出保持调用方给的 chunkIds 顺序——该顺序即 collectSessionChunkIds 产出的
 * 「较新引用优先」，本函数只做真值回填，不重排、不排序、不做相关度判断
 * （故 score 恒 0）。
 *
 * **契约：调用方保证 chunkIds 已去重**。collectSessionChunkIds 天然去重故当前
 * 不可达，但本函数的输出循环按入参逐个 push，重复入参会输出重复 chunk。刻意
 * 不在这里去重：去重会掩盖调用方违规，且让「输出与入参一一对应」这条可断言
 * 的关系变模糊。
 */
export async function loadHistoricalSources(
  db: D1Database,
  memberId: string,
  userId: string,
  chunkIds: string[],
): Promise<RetrievalChunk[]> {
  // 空集合直接返回：既避免拼出 `IN ()` 这种非法 SQL，也省掉一次没有意义的往返。
  if (chunkIds.length === 0) return [];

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
    .all<HistoricalChunkRow>();

  const byId = new Map<string, HistoricalChunkRow>();
  for (const row of rows.results) {
    // chunks.member_id 与 documents.member_id 都必须与期望成员一致，任一不符立即抛错，
    // 不静默过滤、不降级、不继续往下走。
    if (row.member_id !== memberId) throw new CrossMemberLeakError(memberId, row.member_id);
    if (row.doc_member_id !== memberId) throw new CrossMemberLeakError(memberId, row.doc_member_id);
    byId.set(row.id, row);
  }

  // 按调用方给的 chunkIds 顺序输出，保留「较新引用优先」的语义；
  // 查不到的（已删/不可检索/seq 变化）跳过。
  const chunks: RetrievalChunk[] = [];
  for (const chunkId of chunkIds) {
    const row = byId.get(chunkId);
    if (!row) continue;
    chunks.push({
      chunk_id: row.id,
      document_id: row.document_id,
      member_id: row.member_id,
      text: row.text,
      doc_name: row.file_name,
      // doc_date 取 D1 真值，不读 citations 快照（与 retrieval.ts 同一纪律）。
      doc_date: row.doc_date,
      char_start: row.char_start,
      char_end: row.char_end,
      // 历史来源不参与相关度排序，score 恒 0 以示区分。
      score: 0,
    });
  }
  return chunks;
}
