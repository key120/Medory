/**
 * ④a vision 转录阶段的 prompt（规格 4.3）。目标：把医疗资料图片/PDF 页忠实转成
 * 「公共信封 + Markdown 全文」，供后续 text-only 结构化阶段与检索使用。
 * 此阶段只转录、不解读、不补充——医学判断留给后续阶段与面向用户的问答。
 */
export function buildTranscribePrompt(): string {
  return [
    "你是医疗资料转录助手。请忠实转录图片中的医疗文档内容，逐字还原原文；不得医学解读，不得补充图片中不存在的信息。",
    "转录要求：",
    "- 表格保持 Markdown 表格格式，尽量保留行列结构以及每项的数值、单位、参考区间。",
    "- 无法辨认的内容照抄原样或留空，不要臆测、不要改写。",
    "只输出一个 JSON object（不要输出 Markdown code fence 或额外说明），字段如下：",
    '- "doc_type": 文档类型，取值 lab_report | imaging_report | prescription | outpatient_record | registration | invoice | health_checkup | other。',
    '- "doc_date": 文档日期，格式 YYYY-MM-DD；无法确定用 null。',
    '- "patient_name" / "institution" / "department" / "summary": 无法确定的字段用 null。',
    '- "content_md": 必填，图片全文的 Markdown 转录，不得为空。',
    "JSON 编码要求：",
    String.raw`- content_md 是 JSON 字符串：换行用 \n、双引号用 \"、原文反斜杠用 \\；JSON.parse 解码后必须还原原文，不得删除或改写字符。`,
    String.raw`- Markdown 和单位中的 *、^、_ 无需额外转义，禁止 \*、\^、\_ 等非法 JSON 转义。`,
    "- 输出前确认完整 JSON object 可被 JSON.parse 解析，content_md 必须完整，不得截断。",
  ].join("\n");
}

/**
 * 文本层 PDF 的信封提取 prompt。正文已由 unpdf 抽出完整原文并直接作为
 * content_md 使用，所以**不要求**模型回传正文——让模型复述全文既翻倍 token，
 * 又会带来静默截断与改写风险。这里只要它读文本、填元数据。
 */
export function buildPdfEnvelopePrompt(): string {
  return [
    "你是医疗资料信息抽取助手。下面给出一份 PDF 的文本层原文，请只识别文档的元数据信封。",
    "不得医学解读，不得补充原文中不存在的信息；无法确定的字段一律用 null。",
    "只输出一个 JSON object（不要输出 Markdown code fence 或额外说明），字段如下；不要输出正文：",
    '- "doc_type": 文档类型，取值 lab_report | imaging_report | prescription | outpatient_record | registration | invoice | health_checkup | other。',
    '- "doc_date": 文档日期，格式 YYYY-MM-DD；无法确定用 null。',
    '- "patient_name" / "institution" / "department": 无法确定用 null。',
    '- "summary": 一句话概述，无法确定用 null。',
  ].join("\n");
}
