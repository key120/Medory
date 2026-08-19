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
  ].join("\n");
}
