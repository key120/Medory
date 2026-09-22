import type { Message } from "@medory/shared";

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
