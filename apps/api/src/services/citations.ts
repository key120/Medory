import { citationSchema, type Citation } from "@medory/shared";
import { CrossMemberLeakError, type RetrievalChunk, type RetrievalFact } from "./retrieval";

// 引用来源白名单与标记解析（规格 5.3）。模型只能引用本轮真实检索到的、属于当前成员的片段：
// 未知 id、来源 metadata 自相矛盾或来源集合掺入其他成员，一律拒绝整轮引用。
// **宁可报错，不可串档**——这里不做「过滤掉不认识的标记后照常返回」的降级。

/**
 * 一条可引用来源。`citation` 是最终写入 messages.citations 的成品（已过 citationSchema）；
 * 其余三个字段是冗余归属列，用于解析时的防御性二次校验（规格 3.2 第 3 道防线的同一思路）。
 */
export type CitationSource = {
  citation: Citation;
  member_id: string;
  document_id: string;
  chunk_id: string;
};

export type CitationErrorCode = "CITATION_NOT_ALLOWED";

/**
 * 引用不合法时抛出。message 恒等于稳定错误码：诊断绝不能带上模型原始输出、成员数据
 * 或越界 id（可能是另一成员的 chunk id），否则日志本身就成了泄漏面。
 */
export class CitationError extends Error {
  constructor(public readonly code: CitationErrorCode) {
    super(code);
    this.name = "CitationError";
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

/** 只接受这一种精确形态；任何变体（单引号、多空格、闭合标签、大写）都不算合法标记。 */
const CITE_MARKER_SOURCE = '<cite id="([^"]*)"/>';

function citeMarkerPattern(): RegExp {
  // 每次调用新建实例：全局正则的 lastIndex 是可变状态，共享实例会让并发/连续调用互相影响。
  return new RegExp(CITE_MARKER_SOURCE, "g");
}

/**
 * 剥离合法标记后仍残留的「近似 cite 标记」探针（`<cite id="x" />`、`<cite id='x'/>`、
 * `<cite id="x"></cite>` 等）。放过它们会导致同类偏差结局相反：多一个空格的变体会被原样
 * 落进 messages.content，下一轮又作为历史回灌给模型（强化坏格式），且答案保留论断却丢掉出处；
 * 而照抄 prompt 占位的 `id="chunkId"` 则因未知 id 硬失败。统一抛同一个错，fail closed。
 */
const CITE_LOOKALIKE_PATTERN = /<cite\b[^>]*id\s*=/i;

/**
 * 用检索命中的片段构建可引用来源集合，键为 chunk_id（即向量 id `${documentId}:${seq}`）。
 * 片段归属另一成员时抛 CrossMemberLeakError：本模块与 chat-context 的断言各自独立成层，
 * 任一层单独失效都不串档。
 *
 * quote 取片段原文（chunks.text 存的是与 content_md 偏移对齐的 source_text），
 * 因此 `quote === content_md.slice(char_start, char_end)` 的溯源不变式成立；展示层的长度
 * 裁剪属前端职责，后端不截断以免引用卡片给出被砍断的数值。
 */
export function buildCitationSources(memberId: string, chunks: RetrievalChunk[]): Map<string, CitationSource> {
  const sources = new Map<string, CitationSource>();
  for (const chunk of chunks) {
    if (chunk.member_id !== memberId) throw new CrossMemberLeakError(memberId, chunk.member_id);
    const citation: Citation = {
      doc_id: chunk.document_id,
      chunk_id: chunk.chunk_id,
      doc_name: chunk.doc_name,
      // doc_date / char_* 一律写值或 null，绝不省略字段：读取侧是全有全无校验。
      doc_date: chunk.doc_date,
      quote: chunk.text,
      char_start: chunk.char_start,
      char_end: chunk.char_end,
    };
    // 构不成合法 citation 的片段（空正文、空文件名）不进白名单：与其让整轮引用在读取侧
    // 静默变空，不如一开始就不把这个 id 交给模型（调用方据此也不在 prompt 里公布它）。
    if (!citationSchema.safeParse(citation).success) continue;
    sources.set(chunk.chunk_id, {
      citation,
      member_id: chunk.member_id,
      document_id: chunk.document_id,
      chunk_id: chunk.chunk_id,
    });
  }
  return sources;
}

/**
 * fact 自身没有 chunk_id，只能按「同一文档 + 偏移被片段区间包含」映射到本轮命中的片段；
 * 映射不到（偏移缺失、跨越片段边界、所属文档没被命中）时返回 null —— 该 fact 仍作为上下文
 * 注入 prompt，但不可引用。命中列表按相关度降序，重叠区间取第一个，保证结果确定。
 */
export function findCitableChunkId(
  fact: Pick<RetrievalFact, "document_id" | "char_start" | "char_end">,
  chunks: RetrievalChunk[],
): string | null {
  if (fact.char_start === null || fact.char_end === null) return null;
  for (const chunk of chunks) {
    if (chunk.document_id !== fact.document_id) continue;
    if (fact.char_start >= chunk.char_start && fact.char_end <= chunk.char_end) return chunk.chunk_id;
  }
  return null;
}

/**
 * 来源集合只能属于同一位成员。掺入第二个 member_id 说明调用方的隔离已被绕过，
 * 此时无论模型这一轮有没有输出标记，整轮都终止——不做「只用本成员那部分」的降级。
 */
function assertSingleMemberSources(sources: Map<string, CitationSource>): void {
  let owner: string | null = null;
  for (const source of sources.values()) {
    if (owner === null) owner = source.member_id;
    else if (source.member_id !== owner) throw new CitationError("CITATION_NOT_ALLOWED");
  }
}

/** 被引用来源的自洽校验：键、冗余归属列与 citation 三者必须一致，且 citation 过 schema。 */
function assertSourceIntegrity(id: string, source: CitationSource): void {
  if (source.chunk_id !== id) throw new CitationError("CITATION_NOT_ALLOWED");
  if (source.member_id.length === 0 || source.document_id.length === 0) {
    throw new CitationError("CITATION_NOT_ALLOWED");
  }
  const { citation } = source;
  if (citation.chunk_id !== id || citation.doc_id !== source.document_id) {
    throw new CitationError("CITATION_NOT_ALLOWED");
  }
  if (!citationSchema.safeParse(citation).success) throw new CitationError("CITATION_NOT_ALLOWED");
}

/**
 * 解析模型回答里的引用标记：只接受白名单内的 id，按首次出现顺序去重返回 citation，
 * 并把已接受的标记从展示正文中移除（只删标记本身，两侧空白与换行原样保留）。
 * 未知 id、来源不自洽，以及剥离后仍残留的近似 cite 标记，都抛 CITATION_NOT_ALLOWED ——
 * 先全部校验通过再产出结果，不会返回「半套已清洗内容」，也不会把坏格式静默落库。
 */
export function parseCitationMarkers(
  text: string,
  sources: Map<string, CitationSource>,
): { content: string; citations: Citation[] } {
  assertSingleMemberSources(sources);

  const citations: Citation[] = [];
  const seen = new Set<string>();
  for (const match of text.matchAll(citeMarkerPattern())) {
    const id = match[1];
    // 本轮零可引用来源时的空/空白 id：模型噪声，剥离即可，不算引用违规。
    // 判据是「此时压根没有出处可丢」——fail closed 的立论是"答案保留论断却丢了出处"，
    // 而零来源轮次的论断本就基于通用医学知识（prompt 已要求声明未参考个人资料）。
    // 空白 id 也不可能指向任何 chunk（chunk id 形如 `${documentId}:${seq}`）⇒ 无串档风险。
    // 有来源时的空 id 必须继续拒绝：那种场景下论断本该有出处，放过会留下无出处的论断。
    if (sources.size === 0 && id.trim().length === 0) continue;
    const source = sources.get(id);
    if (!source) throw new CitationError("CITATION_NOT_ALLOWED");
    assertSourceIntegrity(id, source);
    if (seen.has(id)) continue;
    seen.add(id);
    citations.push(source.citation);
  }

  const content = text.replace(citeMarkerPattern(), "");
  // 探针只对剥离后的正文生效：合法标记此时已不在正文里，命中即说明还有近似形态残留。
  if (CITE_LOOKALIKE_PATTERN.test(content)) throw new CitationError("CITATION_NOT_ALLOWED");

  return { content, citations };
}
