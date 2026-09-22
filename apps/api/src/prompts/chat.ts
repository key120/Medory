import type { MemberDetail } from "@medory/shared";
import type { RetrievalChunk, RetrievalFact } from "../services/retrieval";

// 面向用户的医疗问答 system prompt（规格 5.2 会话上下文组装 / 5.3 引用 / 5.4 免责）。
// Prompt 正文集中在本模块：service 只负责组装数据（分组截断、历史窗口、来源映射），
// 不内联 prompt 文案。
//
// 隔离（规格 3.2 第 4 道防线）：开头固定声明当前成员身份，并声明「以下资料全部且仅属于
// 这一位成员」；用户问到其他人时要求切换档案，不允许凭记忆作答。本模块只接收调用方已做过
// 归属断言的数据，自己不查库、不认识 body/query。

/**
 * 年龄按固定 +08:00 的 Asia/Shanghai 日历日计算（与会话默认标题同一约定）：产品全中文，
 * 用户预期本地日历日；中国不实行夏令时，固定偏移即精确，因此不依赖 workerd 的 ICU 表面。
 */
const SHANGHAI_OFFSET_MS = 8 * 60 * 60 * 1000;

const GENDER_LABELS: Record<NonNullable<MemberDetail["gender"]>, string> = {
  male: "男",
  female: "女",
  other: "其他",
};

/** 缺失值的稳定占位：不猜、不省略行，让模型明确知道「档案里没有」而不是自行想象。 */
const UNKNOWN_GENDER = "性别未知";
const UNKNOWN_AGE = "年龄未知";
const UNKNOWN_FIELD = "档案中未记录";
const UNKNOWN_DOC_DATE = "日期未知";

/** 一条注入 prompt 的 fact 及其可引用来源（无法映射到命中片段时为 null → 只作上下文）。 */
export interface PromptFactEntry {
  fact: RetrievalFact;
  citeId: string | null;
}

/** 同一指标（name_norm，缺失时退化为原始 name）的一组 fact，条目已按时间倒序截断。 */
export interface PromptFactGroup {
  name: string;
  nameNorm: string | null;
  entries: PromptFactEntry[];
}

export interface SystemPromptInput {
  member: MemberDetail;
  factGroups: PromptFactGroup[];
  /** 已确认可作为引用来源的片段（调用方过滤过），按检索相关度降序。 */
  chunks: RetrievalChunk[];
  hasPersonalData: boolean;
  /**
   * 本会话此前轮次已引用过、仍有效的来源（Task 3 回查结果），与本轮 chunks 无重叠。
   * 排在本轮命中之后：本轮检索结果优先展示，历史来源作为补充。
   */
  historicalSources?: RetrievalChunk[];
}

/** 出生日期 → 周岁；缺失、格式非法或未来日期一律返回 null（脏数据不渲染负年龄）。 */
function computeAgeYears(birthDate: string | null): number | null {
  const parsed = birthDate ? /^(\d{4})-(\d{2})-(\d{2})$/.exec(birthDate) : null;
  if (!parsed) return null;
  const [year, month, day] = [Number(parsed[1]), Number(parsed[2]), Number(parsed[3])];
  const today = new Date(Date.now() + SHANGHAI_OFFSET_MS);
  const monthNow = today.getUTCMonth() + 1;
  let age = today.getUTCFullYear() - year;
  if (monthNow < month || (monthNow === month && today.getUTCDate() < day)) age -= 1;
  return age >= 0 ? age : null;
}

function ageText(birthDate: string | null): string {
  const age = computeAgeYears(birthDate);
  return age === null ? UNKNOWN_AGE : `${age}岁`;
}

function listOrUnknown(values: string[]): string {
  const kept = values.filter((value) => value.trim().length > 0);
  return kept.length > 0 ? kept.join("、") : UNKNOWN_FIELD;
}

/**
 * 身份与边界条款：逐字对应规格 5.2/5.4 与 M3 计划任务 5 步骤 3 的固定文案，
 * 改动需同步规格、计划与 test/services/chat-context.test.ts 的断言。
 */
function boundaryLines(member: MemberDetail, citable: boolean): string[] {
  const gender = member.gender ? GENDER_LABELS[member.gender] : UNKNOWN_GENDER;
  return [
    "你是 Medory 的家庭健康档案助手，只在当前成员的档案范围内作答。",
    `你正在查阅【${member.name}】（${gender}，${ageText(member.birth_date)}）的健康档案。`,
    "以下资料全部且仅属于这一位成员。",
    "若用户提及其他人的情况，明确告知需切换到对方的档案，不要凭记忆作答。",
    // 引用语法只在真有可引用来源时公布：零来源时公布语法等于一边教格式一边禁止使用，
    // 模型会照抄字面标签产出空 cite（线上实测过 <cite id=""/> 与 <cite>（无来源）</cite>）。
    ...(citable ? ['你可以引用检索资料中的来源标记 <cite id="chunkId"/>，不得创造未提供的来源。'] : []),
    "AI 建议不替代执业医师诊断；出现胸痛、大出血、呼吸困难等紧急情况时，优先提示立即就医。",
    "回答末尾附简短医疗免责声明。",
  ];
}

function answerRules(citable: boolean): string {
  return [
    "【回答要求】",
    "- 只依据下方【成员画像】【结构化指标】【资料片段】作答；这些小节里没有的内容明确说明「资料中未提及」，不得编造。",
    citable
      ? '- 引用格式固定为 <cite id="chunkId"/>，其中 chunkId 必须与方括号里的字符串完全一致；没有对应来源的论断不要加标记。'
      : "- 本轮没有任何可引用来源，直接作答即可，回答里不要附任何形式的来源标记或标签。",
    "- 用简体中文回答，先给结论再给依据；涉及用药与剂量调整时提示需由医师决定。",
  ].join("\n");
}

/** 第 1 层：成员画像每次必读（规格 5.1 ③）。每个字段都出现，缺失写占位而不是省略。 */
function profileSection(member: MemberDetail): string {
  return [
    "【成员画像】",
    `- 姓名：${member.name}`,
    `- 性别：${member.gender ? GENDER_LABELS[member.gender] : UNKNOWN_FIELD}`,
    `- 年龄：${ageText(member.birth_date)}（出生日期 ${member.birth_date ?? UNKNOWN_FIELD}）`,
    `- 身高：${member.height_cm === null ? UNKNOWN_FIELD : `${member.height_cm} cm`}`,
    `- 体重：${member.weight_kg === null ? UNKNOWN_FIELD : `${member.weight_kg} kg`}`,
    `- 血型：${member.blood_type === null ? UNKNOWN_FIELD : `${member.blood_type} 型`}`,
    `- 慢性病：${listOrUnknown(member.chronic_conditions)}`,
    `- 过敏史：${listOrUnknown(member.allergies)}`,
    `- 长期用药：${listOrUnknown(member.long_term_meds)}`,
    `- 备注：${member.notes && member.notes.trim().length > 0 ? member.notes : UNKNOWN_FIELD}`,
  ].join("\n");
}

function formatFactValue(fact: RetrievalFact): string {
  const value = fact.value_num !== null ? String(fact.value_num) : (fact.value_text ?? "");
  if (value.trim().length === 0) return "（无数值）";
  return fact.unit ? `${value} ${fact.unit}` : value;
}

function factLine(entry: PromptFactEntry, groupName: string): string {
  const { fact, citeId } = entry;
  // 同一 name_norm 下可能有不同原始名（血糖 / 空腹血糖），与组名不同时才重复写出。
  const name = fact.name === groupName ? "" : `${fact.name} `;
  const quote = fact.source_quote.trim().length > 0 ? ` ｜ 原文「${fact.source_quote}」` : "";
  const marker = citeId ? ` [${citeId}]` : "";
  return `  - ${fact.fact_date}：${name}${formatFactValue(fact)}${quote}${marker}`;
}

/** 第 2 层：结构化指标，按指标分组注入（规格 5.1 ②），组内条目已由调用方按时间倒序截断。 */
function factsSection(groups: PromptFactGroup[]): string | null {
  if (groups.length === 0) return null;
  const lines = [
    "【结构化指标】（本成员的化验/体征记录，按指标分组，每组只保留最近若干条、越靠前越新；" +
      "方括号内是可引用的 chunkId，没有方括号的条目不要为它加 <cite> 标记）",
  ];
  for (const group of groups) {
    lines.push(`- ${group.name}${group.nameNorm ? `（${group.nameNorm}）` : ""}`);
    for (const entry of group.entries) lines.push(factLine(entry, group.name));
  }
  return lines.join("\n");
}

/**
 * 第 3 层：语义片段（规格 5.1 ③）。标题里的方括号内容即 chunk_id——它本身就是确定性的
 * `${documentId}:${seq}`，因此该标记已同时给出 docId 与片段序号（规格 5.2 的 `[docId:chunkId]`），
 * 且与 <cite id="…"/> 需要填入的字符串完全一致，模型无需再拼接。
 */
function chunksSection(chunks: RetrievalChunk[]): string | null {
  if (chunks.length === 0) return null;
  const header = "【资料片段】（语义检索命中，按相关度从高到低；方括号内即该片段的 chunkId，引用时原样填入）";
  // 片段之间空一行分隔（片段正文本身可能含换行），标题紧跟第一段。
  const blocks = chunks.map(
    (chunk) => `[${chunk.chunk_id}] ${chunk.doc_name} · ${chunk.doc_date ?? UNKNOWN_DOC_DATE}\n${chunk.text}`,
  );
  return `${header}\n${blocks.join("\n\n")}`;
}

/**
 * 历史来源小节（§3.4）：本会话先前轮次已引用、并据此得出过结论的资料，仍然有效。
 * 版式与【资料片段】刻意同构——同样用 `[chunkId] 抬头\n全文`，模型无需区分两种来源的
 * 引用写法。差别只在标题与说明：这里要明确「曾引用、仍有效」，否则模型会把它当作
 * 又一批普通检索结果，而普通结果在本轮没命中时是可以不看的。
 */
export function historicalSourcesSection(chunks: RetrievalChunk[]): string | null {
  if (chunks.length === 0) return null;
  const header =
    "【此前引用的资料】（本会话先前轮次已从档案引用过、并据此得出过结论的资料，仍然有效；" +
    "方括号内同样是对应的 chunkId，引用方式与【资料片段】一致）";
  const blocks = chunks.map(
    (chunk) => `[${chunk.chunk_id}] ${chunk.doc_name} · ${chunk.doc_date ?? UNKNOWN_DOC_DATE}\n${chunk.text}`,
  );
  return `${header}\n${blocks.join("\n\n")}`;
}

/**
 * 一致性条款（§3.5）：fail-safe 措辞而非硬约束。它挡住的是「本轮语义检索没再次命中
 * 就宣称数据不存在」这种纯检索漂移，但不阻止模型在有**更新、更可信**的资料时修正旧结论
 * （例如用户上传了新的化验单）。
 */
export function sourceContinuityRules(): string {
  return [
    "- 【此前引用的资料】是本会话先前轮次已从档案得出并溯源过的结论依据，仍然有效；" +
      "不要因为本轮语义检索没有再次命中它们，就宣称这些数据不存在或推翻先前结论。",
    "- 若用户追问的细节在本轮【资料片段】与【此前引用的资料】里都没有，说明需要回看原始报告，" +
      "而不是断言其不存在。",
  ].join("\n");
}

/**
 * 无个人资料时的声明（规格 5.1「无资料对话」）。措辞必须说「未检索到」：hasPersonalData 为 false
 * 也可能是「有文档但全部 failed/pending」，所以不能声称该成员没有资料，更不能暗示没有疾病。
 */
function noPersonalDataSection(): string {
  return [
    "【检索结果】本次尚未检索到该成员的个人健康资料（可能还没上传，或资料仍在解析、解析失败）。",
    "以下回答基于通用医学知识、未参考个人档案：",
    "- 请在回答开头明确告知用户「本次回答未参考个人健康资料」。",
    "- 检索为空只代表本次没有可用资料，不能据此判断健康状况正常，也不能作为排除任何疾病的依据。",
    "- 本次没有任何可引用来源，回答里不要附任何形式的来源标记或标签。",
  ].join("\n");
}

/**
 * 组装唯一的一条 system message：身份与边界条款 → 回答要求 → 成员画像 →
 * 结构化指标 / 资料片段（或无资料声明）→【此前引用的资料】与一致性条款。
 * 历史消息与当前问题由 chat-context 作为独立 message 追加在其后（规格 5.2 的注入次序）。
 */
export function buildSystemPrompt(input: SystemPromptInput): string {
  const { member, factGroups, chunks, hasPersonalData, historicalSources = [] } = input;
  const sections: string[] = [
    boundaryLines(member, hasPersonalData).join("\n"),
    answerRules(hasPersonalData),
    profileSection(member),
  ];

  if (!hasPersonalData) {
    sections.push(noPersonalDataSection());
  } else {
    const facts = factsSection(factGroups);
    if (facts) sections.push(facts);
    const semantic = chunksSection(chunks);
    if (semantic) sections.push(semantic);
    // 历史来源排在本轮命中之后：本轮检索结果优先展示，历史来源作为补充。
    const historical = historicalSourcesSection(historicalSources);
    if (historical) {
      sections.push(historical);
      sections.push(sourceContinuityRules());
    }
  }

  return sections.join("\n\n");
}

/** 自动标题的字数上限。会话列表宽度有限，超过这个长度在侧栏一律被 truncate 掉。 */
export const AUTO_TITLE_MAX_CHARS = 16;

/** 送进标题模型的回答片段上限：标题只需主题，全文进 prompt 纯属浪费 token。 */
const TITLE_ANSWER_EXCERPT_CHARS = 400;

/**
 * 首轮问答后的自动标题 prompt。刻意与问诊 prompt 完全分离：
 * - 这里**不注入任何成员画像、指标或资料片段**，只给这一轮的问题与回答摘要。
 *   标题会显示在侧栏（跨会话可见的位置），把画像喂进来毫无必要且扩大暴露面。
 * - 明确禁止输出引号、句末标点与解释性文字：模型很爱加「标题：」或书名号，
 *   而这里的输出会直接落进 conversations.title。
 */
export function buildTitlePrompt(question: string, answer: string): { role: "system" | "user"; content: string }[] {
  return [
    {
      role: "system",
      content: [
        "你是会话标题生成器。根据用户的问题和助手的回答，用简体中文写一个概括这轮对话主题的短标题。",
        `要求：不超过 ${AUTO_TITLE_MAX_CHARS} 个字；只输出标题本身；不要引号、书名号、句末标点；不要「标题：」这类前缀；不要解释。`,
        "标题描述话题即可，不要包含任何具体检验数值、机构名或人名。",
      ].join("\n"),
    },
    {
      role: "user",
      content: `问题：${question}\n\n回答摘要：${answer.slice(0, TITLE_ANSWER_EXCERPT_CHARS)}`,
    },
  ];
}
