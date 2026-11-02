import { z } from "zod";

// ============ 上传限制（规格 4.1）============
/**
 * 单文件上限。**10MB 是被 Workers 的内存上限反推出来的，不是产品口味**：isolate 只有
 * 128MB 且并发调用共享它，而 vision 一份文件要同时占住原始字节、base64（4/3 倍）与
 * JSON 请求体三份。原本是 20MB，2026-09-04 因一批 2.3–4.2MB 的图把 Queue consumer
 * 的 isolate 打死而下调（当时的编码实现还有 33 倍内存放大，已在 `fcb2eb4` 修掉）。
 * 往上调之前必须重算「峰值 × `max_concurrency`」是否仍低于 128MB，`document.test.ts`
 * 有用例把这个值钉住。
 */
export const MAX_FILE_BYTES = 10 * 1024 * 1024;
/** 单次批量上限 20 个文件 */
export const MAX_FILES_PER_BATCH = 20;
/** 允许的 MIME。HEIC 由前端 heic2any 转 JPEG 后再上传，故服务端也接受 heic 以兼容直传兜底 */
export const ACCEPTED_MIME_TYPES = [
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/heic",
  "application/pdf",
] as const;
export type AcceptedMimeType = (typeof ACCEPTED_MIME_TYPES)[number];

// ============ 文档类型（规格 3.4）============
export const DOC_TYPES = [
  "lab_report",
  "imaging_report",
  "prescription",
  "outpatient_record",
  "registration",
  "invoice",
  "health_checkup",
  "other",
] as const;
export type DocType = (typeof DOC_TYPES)[number];

export const DOC_TYPE_LABELS: Record<DocType, string> = {
  lab_report: "化验单",
  imaging_report: "影像报告",
  prescription: "处方",
  outpatient_record: "门诊病历",
  registration: "挂号单",
  invoice: "缴费单据",
  health_checkup: "体检报告",
  other: "其他",
};

// ============ 解析状态（规格 4.5）============
export const PARSE_STATUSES = ["pending", "processing", "done", "partial", "failed", "deleting"] as const;
export type ParseStatus = (typeof PARSE_STATUSES)[number];

/** 参与检索的状态：done + partial（failed 完全排除，规格 4.5） */
export const RETRIEVABLE_PARSE_STATUSES: readonly ParseStatus[] = ["done", "partial"];

// ============ 通用事实分类（规格 3.1 document_facts.category）============
export const FACT_CATEGORIES = [
  "lab",
  "vital",
  "diagnosis",
  "medication",
  "procedure",
  "cost",
  "appointment",
  "other",
] as const;
export type FactCategory = (typeof FACT_CATEGORIES)[number];

// ============ presign / complete 契约（规格 4.1、7）============
export const presignRequestSchema = z.object({
  file_name: z.string().min(1, "文件名必填").max(255, "文件名过长"),
  mime_type: z.enum(ACCEPTED_MIME_TYPES),
  // 文案从常量推导，避免改了上限忘了改提示（历史上这两处就是分开写死的）
  size_bytes: z
    .number()
    .int()
    .positive()
    .max(MAX_FILE_BYTES, `单文件不得超过 ${MAX_FILE_BYTES / (1024 * 1024)}MB`),
  sha256: z
    .string()
    .regex(/^[0-9a-f]{64}$/, "sha256 必须是 64 位小写十六进制"),
});
export type PresignRequest = z.infer<typeof presignRequestSchema>;

export interface PresignResponse {
  /** 要上传的（或已存在的）文档 id */
  document_id: string;
  /** R2 presigned PUT URL，短时有效；duplicate 为 true 时为 null（无需再传） */
  upload_url: string | null;
  /**
   * 图片类文档的缩略图 presigned PUT URL（image/jpeg）；非图片或 duplicate 时为 null。
   * 缩略图是尽力而为的派生对象：前端生成失败或不上传都不影响正文，取图端点会回退原件。
   *
   * MIME 是 JPEG 而非 WebP：Safari/WebKit 全系没有 canvas WebP 编码器，客户端根本产不出
   * WebP 缩略图（详见 apps/web/src/features/documents/makeThumbnail.ts）。
   */
  thumb_upload_url: string | null;
  /** 同成员内已存在相同 sha256：不重复入库，document_id 即既有文档 */
  duplicate: boolean;
  /** 既有文档的解析状态，前端据此决定「查看」还是「重试解析」；非重复时为 null */
  duplicate_parse_status: ParseStatus | null;
}

export interface CompleteResponse {
  document_id: string;
  parse_status: ParseStatus;
}

// ============ 文档读模型 ============
export interface DocumentSummary {
  id: string;
  member_id: string;
  file_name: string;
  mime_type: string;
  size_bytes: number;
  doc_type: DocType | null;
  doc_date: string | null;
  institution: string | null;
  department: string | null;
  summary: string | null;
  parse_status: ParseStatus;
  parse_error: string | null;
  created_at: number;
}

export interface DocumentFact {
  id: string;
  category: FactCategory;
  name: string;
  name_norm: string | null;
  value_num: number | null;
  value_text: string | null;
  unit: string | null;
  ref_low: number | null;
  ref_high: number | null;
  abnormal_flag: "high" | "low" | "normal" | null;
  fact_date: string;
  source_quote: string;
}

export interface DocumentDetail extends DocumentSummary {
  /** 服务端计算的重解析许可，含已超时的 processing；可选以兼容旧响应。 */
  reparse_allowed?: boolean;
  patient_name: string | null;
  content_md: string | null;
  /** 按 doc_type 动态；消费端用 docTypePayloadSchemas[doc_type] 窄化 */
  payload: unknown;
  facts: DocumentFact[];
}

/** SSE 解析状态事件（规格 4.1 步骤 5） */
export interface ParseEventPayload {
  document_id: string;
  parse_status: ParseStatus;
  doc_type: DocType | null;
  summary: string | null;
  parse_error: string | null;
}

// ============ 第 2 层：类型专属 payload schema（规格 3.4）============
// 全部字段 nullable + optional：模型漏字段时容忍（规格 4.3「字段缺失容忍（设 null）」），
// 不因单个字段缺失把整份文档判为失败。

const labItemSchema = z.object({
  name: z.string(),
  value: z.union([z.number(), z.string()]).nullable().optional(),
  unit: z.string().nullable().optional(),
  ref_low: z.number().nullable().optional(),
  ref_high: z.number().nullable().optional(),
  abnormal: z.enum(["high", "low", "normal"]).nullable().optional(),
});

const medicationSchema = z.object({
  name: z.string(),
  dose: z.string().nullable().optional(),
  freq: z.string().nullable().optional(),
  duration: z.string().nullable().optional(),
  quantity: z.string().nullable().optional(),
});

const checkupItemSchema = z.object({
  name: z.string(),
  value: z.union([z.number(), z.string()]).nullable().optional(),
  unit: z.string().nullable().optional(),
  abnormal: z.enum(["high", "low", "normal"]).nullable().optional(),
});

export const labReportPayloadSchema = z.object({
  items: z.array(labItemSchema).default([]),
});

export const imagingReportPayloadSchema = z.object({
  modality: z.string().nullable().optional(),
  site: z.string().nullable().optional(),
  findings: z.string().nullable().optional(),
  impression: z.string().nullable().optional(),
});

export const prescriptionPayloadSchema = z.object({
  medications: z.array(medicationSchema).default([]),
});

export const outpatientRecordPayloadSchema = z.object({
  chief_complaint: z.string().nullable().optional(),
  diagnosis: z.string().nullable().optional(),
  treatment_plan: z.string().nullable().optional(),
});

export const registrationPayloadSchema = z.object({
  visit_time: z.string().nullable().optional(),
  doctor: z.string().nullable().optional(),
  specialty: z.string().nullable().optional(),
  fee: z.number().nullable().optional(),
});

export const invoicePayloadSchema = z.object({
  total: z.number().nullable().optional(),
  items: z.array(z.object({ name: z.string(), amount: z.number().nullable().optional() })).default([]),
  insurance_coverage: z.number().nullable().optional(),
});

export const healthCheckupPayloadSchema = z.object({
  sections: z
    .array(
      z.object({
        category: z.string(),
        items: z.array(checkupItemSchema).default([]),
      })
    )
    .default([]),
});

/** 未命中类型：payload 为 {}，但 facts 照常提取（规格 3.4） */
export const otherPayloadSchema = z.object({}).passthrough();

export const docTypePayloadSchemas = {
  lab_report: labReportPayloadSchema,
  imaging_report: imagingReportPayloadSchema,
  prescription: prescriptionPayloadSchema,
  outpatient_record: outpatientRecordPayloadSchema,
  registration: registrationPayloadSchema,
  invoice: invoicePayloadSchema,
  health_checkup: healthCheckupPayloadSchema,
  other: otherPayloadSchema,
} as const satisfies Record<DocType, z.ZodTypeAny>;

// ============ 解析产物契约（规格 4.3）============

/** ④a vision 阶段输出：公共信封 + 全文 */
export const transcribeResultSchema = z.object({
  doc_type: z.string().min(1),
  doc_date: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .nullable()
    .optional(),
  patient_name: z.string().nullable().optional(),
  institution: z.string().nullable().optional(),
  department: z.string().nullable().optional(),
  summary: z.string().nullable().optional(),
  content_md: z.string().min(1, "content_md 不得为空"),
});
export type TranscribeResult = z.infer<typeof transcribeResultSchema>;

/**
 * 只含信封元数据的转录结果：正文另有可信来源时使用。
 * PDF 文本层已由 unpdf 抽出完整原文，正文不再经模型往返（避免静默截断/改写），
 * 模型只补 doc_type/doc_date/机构等可从文本本身识别的字段。
 */
export const transcribeEnvelopeSchema = transcribeResultSchema.omit({ content_md: true });
export type TranscribeEnvelope = z.infer<typeof transcribeEnvelopeSchema>;

/** 第 3 层：facts 兜底（规格 3.4） */
export const extractedFactSchema = z.object({
  category: z.enum(FACT_CATEGORIES),
  name: z.string().min(1),
  value_num: z.number().nullable().optional(),
  value_text: z.string().nullable().optional(),
  unit: z.string().nullable().optional(),
  ref_low: z.number().nullable().optional(),
  ref_high: z.number().nullable().optional(),
  abnormal_flag: z.enum(["high", "low", "normal"]).nullable().optional(),
  fact_date: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .nullable()
    .optional(),
  source_quote: z.string().min(1),
});
export type ExtractedFact = z.infer<typeof extractedFactSchema>;

/** ④b text-only 阶段输出：payload + facts */
export const structureResultSchema = z.object({
  payload: z.unknown().optional(),
  facts: z.array(extractedFactSchema).default([]),
});
export type StructureResult = z.infer<typeof structureResultSchema>;

/**
 * ④b 的解析松壳：payload 仍按类型校验，但 facts 只校验「是数组」。
 * facts 是逐条可丢弃的兜底数据，用全有或全无的 z.array(extractedFactSchema)
 * 会让一条畸形 fact 连坐 payload 与同轮其他合法 fact；调用方改为逐条
 * extractedFactSchema.safeParse 丢坏留好。strict 的 structureResultSchema
 * 仍是「一次完全合规输出」的契约描述。
 */
export const structureShellSchema = structureResultSchema.extend({
  facts: z.array(z.unknown()).default([]),
});
export type StructureShell = z.infer<typeof structureShellSchema>;

/** 把模型自造的 doc_type 收敛到预设枚举，未命中归 other（规格 3.4） */
export function normalizeDocType(raw: string | null | undefined): DocType {
  if (!raw) return "other";
  const hit = (DOC_TYPES as readonly string[]).includes(raw);
  return hit ? (raw as DocType) : "other";
}

/** 批量下载请求：一组文档 id，服务端打包成 zip。上限 100 防滥用。 */
export const batchDownloadRequestSchema = z.object({
  document_ids: z.array(z.string().min(1)).min(1).max(100),
});
export type BatchDownloadRequest = z.infer<typeof batchDownloadRequestSchema>;

/** 文档元数据更新请求：手动修正 doc_date 和 institution */
export const updateDocumentRequestSchema = z.object({
  doc_date: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, "日期格式必须为 YYYY-MM-DD")
    .nullable()
    .optional(),
  institution: z.string().max(255).nullable().optional(),
});
export type UpdateDocumentRequest = z.infer<typeof updateDocumentRequestSchema>;
