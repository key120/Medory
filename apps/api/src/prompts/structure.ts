import type { DocType } from "@medory/shared";
import { DOC_TYPE_PROMPT_SCHEMAS } from "../config/doc-type-schemas";

/**
 * ④b text-only 结构化阶段的 prompt（规格 4.3 / 3.4）。基于转录全文抽取两层数据：
 * 1) payload —— 只注入当前 doc_type 对应的 schema，避免模型串用其他类型字段；
 * 2) facts —— 固定 schema 的兜底，逐条抽取可核对的关键事实，每条必须带原文出处。
 * 动态注入是隔离/准确性的一部分：不给模型看别的类型 schema，就不会跨类型臆造字段。
 */
export function buildStructurePrompt(docType: DocType): string {
  return [
    `当前文档的 doc_type 是「${docType}」。请仅依据下方转录全文抽取结构化数据。`,
    "只输出一个 JSON object（不要输出 Markdown code fence 或额外说明），包含 payload 与 facts 两个字段。",
    `payload —— 严格按当前 doc_type「${docType}」的 schema 填写；未知类型（other）的 payload 用 {}：`,
    DOC_TYPE_PROMPT_SCHEMAS[docType],
    "facts —— 固定 schema，逐条抽取可核对的关键事实（数值、诊断、用药、费用、预约等）：",
    '{ "category": "lab"|"vital"|"diagnosis"|"medication"|"procedure"|"cost"|"appointment"|"other", "name": string, "value_num": number|null, "value_text": string|null, "unit": string|null, "ref_low": number|null, "ref_high": number|null, "abnormal_flag": "high"|"low"|"normal"|null, "fact_date": "YYYY-MM-DD"|null, "source_quote": string }',
    "约束：",
    "- 每条 fact 必须有 source_quote，逐字引用全文中的原始出处，不得杜撰。",
    "- 无法确定的字段用 null，不要臆测。",
    "- 只依据给定全文，不得补充文中不存在的信息。",
    "JSON 编码要求（与转录阶段同一纪律，2026-10-30 起结构化环节也适用）：",
    String.raw`- 所有字符串字段（source_quote / value_text 等）：换行用 \n、双引号用 \"、原文反斜杠用 \\；JSON.parse 解码后必须还原原文。`,
    String.raw`- 数值、单位、Markdown 中的 *、^、_ 无需额外转义，禁止 \*、\^、\_ 等非法 JSON 转义。`,
    "- 输出前确认完整 JSON object 可被 JSON.parse 解析，payload 与 facts 均不得截断。",
  ].join("\n");
}
