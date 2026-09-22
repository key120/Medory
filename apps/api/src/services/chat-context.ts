import type { MemberDetail, Message } from "@medory/shared";
import { buildSystemPrompt, type PromptFactGroup } from "../prompts/chat";
import { buildCitationSources, findCitableChunkId, type CitationSource } from "./citations";
import type { LLMMessage } from "./llm/types";
import { CrossMemberLeakError, type RetrievalChunk, type RetrievalFact, type RetrievalResult } from "./retrieval";

// 聊天上下文组装（规格 5.2）：把三层检索结果 + 完整历史压成一次模型调用的 messages，
// 并给出本轮允许引用的来源白名单。纯函数：不查库、不调模型、不认识 body/query——
// memberId 只能来自调用方经守卫校验后的 c.get("memberId")。

/**
 * 每个指标最多注入的最近条数。**必须按指标分组各取 N 条**：retrieve() 返回的 facts 无行数
 * 上界且按 `fact_date DESC, id` 跨全部 name_norm 排序，对全部 facts 做一次全局截断会在
 * 多指标趋势问题（「最近血糖和尿酸变化」）里静默吃掉某个指标的整段序列，恰好破坏用户要看的趋势。
 */
const FACTS_PER_METRIC = 10;

/** 进入模型上下文的历史轮数（user + assistant 记 1 轮，规格 5.2）；UI 侧仍显示全部历史。 */
const HISTORY_TURNS = 10;
const HISTORY_MESSAGE_LIMIT = HISTORY_TURNS * 2;

export type ChatPromptContext = {
  messages: LLMMessage[];
  /** 本轮允许引用的来源，键为 chunk_id；交给 parseCitationMarkers 做白名单校验。 */
  sources: Map<string, CitationSource>;
  hasPersonalData: boolean;
};

export interface BuildChatPromptInput {
  member: MemberDetail;
  retrieval: RetrievalResult;
  /** 会话的完整历史（存储与 UI 不截断）；模型上下文只取最近 HISTORY_MESSAGE_LIMIT 条。 */
  history: Message[];
  question: string;
  /** 本会话此前轮次引用过、仍有效的来源（整会话并集，突破 HISTORY_MESSAGE_LIMIT）。 */
  historicalSources?: RetrievalChunk[];
}

/**
 * 组装前的运行时归属断言：画像、facts、片段与全部历史消息都必须属于当前成员。
 * 检索层已断言过一轮，这里是独立的第二道——任何一条越界就抛错，不静默过滤、不降级。
 * 历史消息连窗口外的也校验：一条越界历史意味着调用方的会话归属已被绕过。
 */
function assertMemberScope(memberId: string, retrieval: RetrievalResult, history: Message[]): void {
  if (retrieval.member.id !== memberId) throw new CrossMemberLeakError(memberId, retrieval.member.id);
  for (const fact of retrieval.facts) {
    if (fact.member_id !== memberId) throw new CrossMemberLeakError(memberId, fact.member_id);
  }
  for (const chunk of retrieval.chunks) {
    if (chunk.member_id !== memberId) throw new CrossMemberLeakError(memberId, chunk.member_id);
  }
  for (const message of history) {
    if (message.member_id !== memberId) throw new CrossMemberLeakError(memberId, message.member_id);
  }
}

/**
 * 按指标分组，组内先按 `fact_date` 降序（同日按 id 升序稳定）再各取最近 FACTS_PER_METRIC 条。
 * 排序在本模块内自己做：不依赖 retrieve() 的 `ORDER BY f.fact_date DESC, f.id`——否则那条
 * ORDER BY 一变，「取最近 N 条」就静默退化成「取任意 N 条」，而本模块和它的测试都不会变红。
 * 分组键优先用 name_norm；词表未覆盖（name_norm 为 null）时退化为原始 name，避免不同指标
 * 挤进同一个「null 组」互相截断。
 */
function groupFacts(facts: RetrievalFact[], citableChunks: RetrievalChunk[]): PromptFactGroup[] {
  const buckets = new Map<string, { name: string; nameNorm: string | null; facts: RetrievalFact[] }>();
  for (const fact of facts) {
    const key = fact.name_norm ?? `raw:${fact.name}`;
    let bucket = buckets.get(key);
    if (!bucket) {
      bucket = { name: fact.name, nameNorm: fact.name_norm, facts: [] };
      buckets.set(key, bucket);
    }
    bucket.facts.push(fact);
  }

  const groups: PromptFactGroup[] = [];
  for (const bucket of buckets.values()) {
    const recent = [...bucket.facts].sort(compareFactsRecentFirst).slice(0, FACTS_PER_METRIC);
    groups.push({
      name: bucket.name,
      nameNorm: bucket.nameNorm,
      entries: recent.map((fact) => ({ fact, citeId: findCitableChunkId(fact, citableChunks) })),
    });
  }
  return groups;
}

/** fact_date 是 `YYYY-MM-DD`，字典序即时间序；同日用 id 兜底保证输出确定。 */
function compareFactsRecentFirst(a: RetrievalFact, b: RetrievalFact): number {
  if (a.fact_date !== b.fact_date) return a.fact_date < b.fact_date ? 1 : -1;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/**
 * 组装一次问答的模型上下文：唯一一条 system message（身份 + 边界 + 画像 + 检索资料）→
 * 最近 10 轮历史 → 当前问题。返回的 sources 是本轮引用白名单。
 */
export function buildChatPrompt(input: BuildChatPromptInput): ChatPromptContext {
  const { member, retrieval, history, question, historicalSources = [] } = input;
  assertMemberScope(member.id, retrieval, history);

  // 白名单合并：本轮命中优先。历史来源里与本轮 chunk_id 重叠的丢弃——
  // 本轮的 score 与元数据是最新检索结果，且该 chunk 只应在【资料片段】出现一次。
  const currentIds = new Set(retrieval.chunks.map((chunk) => chunk.chunk_id));
  const historicalOnly = historicalSources.filter((chunk) => !currentIds.has(chunk.chunk_id));
  const merged = [...retrieval.chunks, ...historicalOnly];

  const sources = buildCitationSources(member.id, merged);
  // prompt 只公布真正可引用的片段 id：不给模型看它无法合法引用的来源。
  const citableChunks = merged.filter((chunk) => sources.has(chunk.chunk_id));
  const factGroups = groupFacts(retrieval.facts, citableChunks);
  // 「参考了个人档案」以真正进入 prompt 的资料为准：本轮命中为空但会话此前引用过
  // 有效来源时仍算有资料，否则模型会在明明看过档案的情况下声明「未检索到资料」。
  const historicalCitable = historicalOnly.filter((chunk) => sources.has(chunk.chunk_id));
  // 「参考了个人档案」以真正进入 prompt 的资料为准。刻意用「或」而不是
  // `retrieval.hasPersonalData && (...)`：本轮检索为空但会话此前引用过有效来源时，
  // 模型确实看过档案，此时若以 retrieval.hasPersonalData 为准就会声明「未检索到资料」——
  // 那是假的。反向（本轮有命中却 retrieval.hasPersonalData=false）不可能发生，
  // 因为 retrieval 的 hasPersonalData 定义就是 facts/chunks 非空。
  const hasPersonalData = factGroups.length > 0 || citableChunks.length > 0 || historicalCitable.length > 0;

  const messages: LLMMessage[] = [
    {
      role: "system",
      content: buildSystemPrompt({
        member,
        factGroups,
        // 只把本轮命中的那些交给【资料片段】：历史来源单独占一节，避免同一 chunk 重复出现。
        chunks: citableChunks.filter((chunk) => currentIds.has(chunk.chunk_id)),
        hasPersonalData,
        historicalSources: historicalCitable,
      }),
    },
  ];
  // slice 不改动入参：历史的存储与 UI 展示始终是完整的（规格 5.2「UI 显示 ≠ 模型上下文」）。
  for (const message of history.slice(-HISTORY_MESSAGE_LIMIT)) {
    messages.push({ role: message.role, content: message.content });
  }
  messages.push({ role: "user", content: question });

  return { messages, sources, hasPersonalData };
}
