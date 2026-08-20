import {
  docTypePayloadSchemas,
  extractedFactSchema,
  normalizeDocType,
  structureResultSchema,
  transcribeResultSchema,
  type DocType,
  type ExtractedFact,
  type TranscribeResult,
} from "@medory/shared";
import { normalizeMedicalTerm } from "../config/medical-terms";
import { buildStructurePrompt } from "../prompts/structure";
import { buildTranscribePrompt } from "../prompts/transcribe";
import type { LLMMessage, LLMProvider } from "./llm/types";

const IMAGE_MIME_TYPES = new Set(["image/jpeg", "image/png", "image/webp", "image/heic"]);

export class ParseError extends Error {
  constructor(public code: string, message: string) {
    super(message);
    this.name = "ParseError";
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

export interface ParseInput {
  bytes: ArrayBuffer;
  mimeType: string;
  extractedPdfText?: string | null;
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

function issueDetails(issues: ValidationIssue[]): string {
  return issues
    .map((issue) => {
      const path = issue.path.length > 0 ? issue.path.map(String).join(".") : "(root)";
      return `${path}: ${issue.message}`;
    })
    .join("; ");
}

function safeJsonParse(raw: string): unknown {
  return JSON.parse(raw) as unknown;
}

function structureMessages(docType: DocType, content: string, retryIssues?: ValidationIssue[]): LLMMessage[] {
  const system = buildStructurePrompt(docType);
  const retry = retryIssues && retryIssues.length > 0
    ? `\n上一次输出未通过 Zod 校验。请严格修正以下 issues 后重新输出完整 JSON object：\n${issueDetails(retryIssues)}`
    : "";
  return [
    { role: "system", content: `${system}${retry}` },
    { role: "user", content: `转录全文如下：\n\n${content}` },
  ];
}

function pdfTranscriptionMessages(content: string): LLMMessage[] {
  return [
    {
      role: "system",
      content: [
        "你是医疗资料文本转录助手。请把给定的 PDF 文本层原样整理为公共 JSON 信封。",
        "不得增加、删除、改写或医学解读任何文本内容；只补充可从文本本身明确识别的 envelope 字段。",
        "只输出一个 JSON object（不要输出 Markdown code fence 或额外说明），字段为 doc_type、doc_date、patient_name、institution、department、summary、content_md。",
        "content_md 必须完整保留输入文本，不能省略任何字符。",
      ].join("\n"),
    },
    { role: "user", content: `PDF 文本层（必须完整保留）：\n\n${content}` },
  ];
}

async function transcribeImage(provider: LLMProvider, input: ParseInput): Promise<TranscribeResult> {
  let lastError: unknown;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const raw = await provider.vision({
        bytes: input.bytes,
        mimeType: input.mimeType,
        prompt: buildTranscribePrompt(),
      });
      const parsed = transcribeResultSchema.safeParse(safeJsonParse(raw));
      if (parsed.success) return parsed.data;
      lastError = new Error(issueDetails(parsed.error.issues));
    } catch (error) {
      lastError = error;
    }
  }
  throw new ParseError("TRANSCRIPTION_FAILED", `转录失败：${lastError instanceof Error ? lastError.message : "invalid output"}`);
}

async function transcribePdf(provider: LLMProvider, content: string): Promise<TranscribeResult> {
  let lastError: unknown;
  const messages = pdfTranscriptionMessages(content);
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const raw = await provider.chat(messages, { responseFormat: "json_object", temperature: 0 });
      const parsed = transcribeResultSchema.safeParse(safeJsonParse(raw));
      if (parsed.success) return parsed.data;
      lastError = new Error(issueDetails(parsed.error.issues));
    } catch (error) {
      lastError = error;
    }
  }
  throw new ParseError("TRANSCRIPTION_FAILED", `转录失败：${lastError instanceof Error ? lastError.message : "invalid output"}`);
}

async function structureDocument(
  provider: LLMProvider,
  envelope: TranscribeResult,
  docType: DocType
): Promise<{ payload: unknown; facts: ProcessedFact[]; status: "done" | "partial"; structure_error: string | null }> {
  let issues: ValidationIssue[] = [];
  let lastError = "STRUCTURE_FAILED";

  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const raw = await provider.chat(
        structureMessages(docType, envelope.content_md, attempt === 0 ? undefined : issues),
        { responseFormat: "json_object", temperature: 0 }
      );
      const parsedJson = safeJsonParse(raw);
      const structure = structureResultSchema.safeParse(parsedJson);
      if (!structure.success) {
        issues = structure.error.issues;
        lastError = issueDetails(issues);
        continue;
      }

      const payloadSchema = docTypePayloadSchemas[docType];
      const payload = payloadSchema.safeParse(structure.data.payload);
      if (!payload.success) {
        issues = payload.error.issues;
        lastError = issueDetails(issues);
        continue;
      }

      return {
        payload: payload.data,
        facts: processFacts(structure.data.facts, envelope.content_md, envelope.doc_date),
        status: "done",
        structure_error: null,
      };
    } catch (error) {
      if (error instanceof SyntaxError) {
        issues = [{ path: [], message: "输出不是合法 JSON" }];
        lastError = issueDetails(issues);
      } else {
        issues = [{ path: [], message: error instanceof Error ? error.message : "结构化调用失败" }];
        lastError = issueDetails(issues);
      }
    }
  }

  return { payload: {}, facts: [], status: "partial", structure_error: `${lastError}` };
}

function processFacts(facts: ExtractedFact[], content: string, envelopeDate: string | null | undefined): ProcessedFact[] {
  const processed: ProcessedFact[] = [];
  for (const fact of facts) {
    const factDate = fact.fact_date ?? envelopeDate;
    if (!factDate) continue;

    const charStart = content.indexOf(fact.source_quote);
    if (charStart < 0) continue;

    const validated = extractedFactSchema.safeParse(fact);
    if (!validated.success) continue;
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
    throw new ParseError("TRANSCRIPTION_FAILED", `不支持的文档类型：${input.mimeType}`);
  }

  const docType = normalizeDocType(envelope.doc_type);
  const structured = await structureDocument(provider, envelope, docType);
  return {
    ...envelope,
    doc_type: docType,
    ...structured,
  };
}
