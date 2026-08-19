import type { DocType } from "@medory/shared";

/**
 * 给模型看的紧凑 payload 字段说明（规格 3.4），按 doc_type 注入到结构化 prompt。
 *
 * 注意：这不是校验逻辑。字段校验的单一数据源是 shared 的 docTypePayloadSchemas（Zod）；
 * 此处只是把「模型该输出什么形状」用一行 JSON 描述出来供 prompt 使用，故与 Zod schema
 * 分离、不复制验证规则。类型键复用 shared 的 DocType，不在此重新声明联合类型。
 */
export const DOC_TYPE_PROMPT_SCHEMAS: Record<DocType, string> = {
  lab_report: `{ "items": [{ "name": string, "value": number|string|null, "unit": string|null, "ref_low": number|null, "ref_high": number|null, "abnormal": "high"|"low"|"normal"|null }] }`,
  imaging_report: `{ "modality": string|null, "site": string|null, "findings": string|null, "impression": string|null }`,
  prescription: `{ "medications": [{ "name": string, "dose": string|null, "freq": string|null, "duration": string|null, "quantity": string|null }] }`,
  outpatient_record: `{ "chief_complaint": string|null, "diagnosis": string|null, "treatment_plan": string|null }`,
  registration: `{ "visit_time": string|null, "doctor": string|null, "specialty": string|null, "fee": number|null }`,
  invoice: `{ "total": number|null, "items": [{ "name": string, "amount": number|null }], "insurance_coverage": number|null }`,
  health_checkup: `{ "sections": [{ "category": string, "items": [{ "name": string, "value": number|string|null, "unit": string|null, "abnormal": "high"|"low"|"normal"|null }] }] }`,
  other: `{}`,
};
