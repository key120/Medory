import {
  ACCEPTED_MIME_TYPES,
  docTypePayloadSchemas,
  extractedFactSchema,
  normalizeDocType,
  structureShellSchema,
  transcribeEnvelopeSchema,
  transcribeResultSchema,
  type DocType,
  type ExtractedFact,
  type TranscribeResult,
} from "@medory/shared";
import { normalizeMedicalTerm } from "../config/medical-terms";
import { buildStructurePrompt } from "../prompts/structure";
import { buildPdfEnvelopePrompt, buildTranscribePrompt } from "../prompts/transcribe";
import type { LLMMessage, LLMProvider } from "./llm/types";

// 从 shared 的受理清单派生，避免第二份 MIME 副本随时间漂移
const IMAGE_MIME_TYPES = new Set<string>(ACCEPTED_MIME_TYPES.filter((mime) => mime.startsWith("image/")));

export type ParseStage =
  | "pdf-extract"
  | "transcription"
  | "index"
  | "index-read"
  | "index-delete"
  | "index-embed"
  | "index-db-batch"
  | "index-vector-upsert"
  | "finalize"
  | "unknown";

export class ParseError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly diagnosticCode?: string,
    public readonly stage: ParseStage = "unknown",
  ) {
    super(message);
    this.name = "ParseError";
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

export interface ParseInput {
  bytes: ArrayBuffer;
  mimeType: string;
  extractedPdfText?: string | null;
  /** 仅由服务端在归属、大小及哈希校验后签发，不接受客户端自报。 */
  imageUrl?: string;
}

export interface ProcessedFact extends ExtractedFact {
  name_norm: string | null;
  fact_date: string;
  char_start: number;
  char_end: number;
}

export interface ParsedDocument extends TranscribeResult {
  doc_type: DocType;
  payload: unknown;
  facts: ProcessedFact[];
  status: "done" | "partial";
  structure_error: string | null;
}

interface ValidationIssue {
  path: PropertyKey[];
  message: string;
}

/** 给模型看的完整 issue 描述：用于重试提示，不落库、不进日志。 */
function issueDetails(issues: ValidationIssue[]): string {
  return issues
    .map((issue) => {
      const path = issue.path.length > 0 ? issue.path.map(String).join(".") : "(root)";
      return `${path}: ${issue.message}`;
    })
    .join("; ");
}

/**
 * 落库用的失败摘要：只保留 schema 字段路径。
 * Zod 的 message 会带上「received '张小美'」这类模型输出片段，而 parse_error /
 * structure_error 会写进 D1 并随 Queue 重试暴露，故一律不带模型内容。
 */
function issuePathSummary(issues: ValidationIssue[]): string {
  const paths = [
    ...new Set(issues.map((issue) => (issue.path.length > 0 ? issue.path.map(String).join(".") : "(root)"))),
  ];
  return paths.join(", ");
}

/** 上一轮失败的性质：决定重试提示怎么写（网络异常时模型无从修正，不该谎称 Zod 报错）。 */
type RetryHint =
  | { kind: "schema"; issues: ValidationIssue[] }
  | { kind: "json" }
  | { kind: "call" };

function safeJsonParse(raw: string): unknown {
  return JSON.parse(raw) as unknown;
}

function diagnosticCode(error: unknown): string | undefined {
  const message = error instanceof Error ? error.message : "";
  if (/^LLM_HTTP_[0-9]{3}$/.test(message) || message === "LLM_RESPONSE_INVALID") return message;
  return undefined;
}

function structureMessages(docType: DocType, content: string, hint?: RetryHint): LLMMessage[] {
  const system = buildStructurePrompt(docType);
  let retry = "";
  if (hint?.kind === "schema") {
    retry = `\n上一次输出未通过 Zod 校验。请严格修正以下 issues 后重新输出完整 JSON object：\n${issueDetails(hint.issues)}`;
  } else if (hint?.kind === "json") {
    // 与转录阶段的修正提示同一纪律（0441f8a）：只给编码规则，不回灌模型输出或原始异常；
    // 结构化失败的输出可能带患者原文片段，更不允许进提示。
    retry = [
      "\n上一次输出不是合法 JSON。请重新输出完整且可被 JSON.parse 解析的 JSON object，不要输出 code fence 或额外说明。",
      "重点检查字符串转义：",
      String.raw`- 换行用 \n、双引号用 \"、原文反斜杠用 \\；解码后必须还原原文。`,
      String.raw`- 数值、单位与 Markdown 中的 *、^、_ 无需额外转义，禁止 \*、\^、\_ 等非法 JSON 转义。`,
    ].join("\n");
  }
  // kind === "call"：上一次是调用/网络异常，模型没收到过输出，不加任何修正提示
  return [
    { role: "system", content: `${system}${retry}` },
    { role: "user", content: `转录全文如下：\n\n${content}` },
  ];
}

function pdfEnvelopeMessages(content: string): LLMMessage[] {
  return [
    { role: "system", content: buildPdfEnvelopePrompt() },
    { role: "user", content: `PDF 文本层原文：\n\n${content}` },
  ];
}

async function transcribeImage(provider: LLMProvider, input: ParseInput): Promise<TranscribeResult> {
  let failure = "TRANSCRIPTION_FAILED";
  let diagnostic: string | undefined;
  let retryHint = "";
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const raw = await provider.vision({
        ...(input.imageUrl !== undefined
          ? { url: input.imageUrl }
          : { bytes: input.bytes, mimeType: input.mimeType }),
        prompt: `${buildTranscribePrompt()}${retryHint}`,
      });
      const parsed = transcribeResultSchema.safeParse(safeJsonParse(raw));
      if (parsed.success) return parsed.data;
      failure = `TRANSCRIPTION_SCHEMA_INVALID(${issuePathSummary(parsed.error.issues)})`;
    } catch (error) {
      // 只记失败性质，绝不把模型输出（可能含姓名等原文片段）写进 message
      diagnostic = diagnosticCode(error);
      const jsonInvalid = error instanceof SyntaxError;
      failure = jsonInvalid ? "TRANSCRIPTION_JSON_INVALID" : "TRANSCRIPTION_CALL_FAILED";
      // 不回灌原始异常或非法输出；调用失败时也不谎称模型输出有语法错误。
      retryHint = jsonInvalid
        ? "\n上一次输出不是合法 JSON。请重新查看同一张图片，检查字符串的换行、双引号和反斜杠转义，重新输出完整且可被 JSON.parse 解析的 JSON object，不要输出 code fence 或额外说明。"
        : "";
    }
  }
  // diagnosticCode 优先用下游 HTTP 码；无 HTTP 码时回落到安全的失败子类型
  // （TRANSCRIPTION_JSON_INVALID / SCHEMA_INVALID(字段路径) / CALL_FAILED），
  // 供 Queue 诊断日志区分「非 JSON / schema 不符 / 调用异常」，均不含模型输出。
  throw new ParseError("TRANSCRIPTION_FAILED", failure, diagnostic ?? failure, "transcription");
}

/**
 * 文本层 PDF：正文恒取 unpdf 抽出的原文，模型只补信封元数据。
 * 这样模型即便截断或改写也不会污染 content_md —— 它是 Vectorize 的最终兜底，
 * 必须完整入库（见 CLAUDE.md 平台约束）。
 */
async function transcribePdf(provider: LLMProvider, extractedText: string): Promise<TranscribeResult> {
  const messages = pdfEnvelopeMessages(extractedText);
  let failure = "TRANSCRIPTION_FAILED";
  let diagnostic: string | undefined;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const raw = await provider.chat(messages, { responseFormat: "json_object", temperature: 0 });
      const parsed = transcribeEnvelopeSchema.safeParse(safeJsonParse(raw));
      if (parsed.success) return { ...parsed.data, content_md: extractedText };
      failure = `TRANSCRIPTION_SCHEMA_INVALID(${issuePathSummary(parsed.error.issues)})`;
    } catch (error) {
      diagnostic = diagnosticCode(error);
      failure = error instanceof SyntaxError ? "TRANSCRIPTION_JSON_INVALID" : "TRANSCRIPTION_CALL_FAILED";
    }
  }
  // diagnosticCode 优先用下游 HTTP 码；无 HTTP 码时回落到安全的失败子类型
  // （TRANSCRIPTION_JSON_INVALID / SCHEMA_INVALID(字段路径) / CALL_FAILED），
  // 供 Queue 诊断日志区分「非 JSON / schema 不符 / 调用异常」，均不含模型输出。
  throw new ParseError("TRANSCRIPTION_FAILED", failure, diagnostic ?? failure, "transcription");
}

async function structureDocument(
  provider: LLMProvider,
  envelope: TranscribeResult,
  docType: DocType
): Promise<{ payload: unknown; facts: ProcessedFact[]; status: "done" | "partial"; structure_error: string | null }> {
  let hint: RetryHint | undefined;
  let failure = "STRUCTURE_FAILED";

  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const raw = await provider.chat(structureMessages(docType, envelope.content_md, hint), {
        responseFormat: "json_object",
        temperature: 0,
      });
      const parsedJson = safeJsonParse(raw);
      // 松壳：facts 只校验「是数组」，逐条容错留给 processFacts，
      // 一条畸形 fact 不该连坐 payload 与同轮其他合法 fact
      const shell = structureShellSchema.safeParse(parsedJson);
      if (!shell.success) {
        hint = { kind: "schema", issues: shell.error.issues };
        failure = `STRUCTURE_SCHEMA_INVALID(${issuePathSummary(shell.error.issues)})`;
        continue;
      }

      const payloadSchema = docTypePayloadSchemas[docType];
      const payload = payloadSchema.safeParse(shell.data.payload);
      if (!payload.success) {
        hint = { kind: "schema", issues: payload.error.issues };
        failure = `STRUCTURE_SCHEMA_INVALID(${issuePathSummary(payload.error.issues)})`;
        continue;
      }

      return {
        payload: payload.data,
        facts: processFacts(shell.data.facts, envelope.content_md, envelope.doc_date),
        status: "done",
        structure_error: null,
      };
    } catch (error) {
      if (error instanceof SyntaxError) {
        hint = { kind: "json" };
        failure = "STRUCTURE_JSON_INVALID";
      } else {
        hint = { kind: "call" };
        failure = "STRUCTURE_CALL_FAILED";
      }
    }
  }

  return { payload: {}, facts: [], status: "partial", structure_error: failure };
}

/**
 * facts 逐条处理，坏的丢、好的留：
 * - 未通过 extractedFactSchema 的丢弃（模型自造 category / 缺 name 等）
 * - fact_date 缺失回落信封日期，都没有则丢弃
 * - source_quote 无法在 content_md 定位则丢弃（引用溯源必须可验证）
 * - name_norm 一律由词典归一，忽略模型自带值
 */
function processFacts(facts: unknown[], content: string, envelopeDate: string | null | undefined): ProcessedFact[] {
  const processed: ProcessedFact[] = [];
  for (const fact of facts) {
    const validated = extractedFactSchema.safeParse(fact);
    if (!validated.success) continue;

    const factDate = validated.data.fact_date ?? envelopeDate;
    if (!factDate) continue;

    const charStart = content.indexOf(validated.data.source_quote);
    if (charStart < 0) continue;

    processed.push({
      ...validated.data,
      name_norm: normalizeMedicalTerm(validated.data.name),
      fact_date: factDate,
      char_start: charStart,
      char_end: charStart + validated.data.source_quote.length,
    });
  }
  return processed;
}

export async function parseDocument(provider: LLMProvider, input: ParseInput): Promise<ParsedDocument> {
  let envelope: TranscribeResult;
  if (input.mimeType === "application/pdf") {
    if (input.extractedPdfText == null) {
      throw new ParseError("SCANNED_PDF_UNSUPPORTED", "PDF 没有可用文本层，扫描件暂不支持");
    }
    envelope = await transcribePdf(provider, input.extractedPdfText);
  } else if (IMAGE_MIME_TYPES.has(input.mimeType)) {
    envelope = await transcribeImage(provider, input);
  } else {
    throw new ParseError("UNSUPPORTED_MIME_TYPE", `不支持的文档类型：${input.mimeType}`);
  }

  const docType = normalizeDocType(envelope.doc_type);
  const structured = await structureDocument(provider, envelope, docType);
  return {
    ...envelope,
    doc_type: docType,
    ...structured,
  };
}
