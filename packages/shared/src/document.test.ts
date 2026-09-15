import { describe, expect, it } from "vitest";
import {
  presignRequestSchema,
  transcribeResultSchema,
  transcribeEnvelopeSchema,
  structureResultSchema,
  structureShellSchema,
  docTypePayloadSchemas,
  normalizeDocType,
  MAX_FILE_BYTES,
  batchDownloadRequestSchema,
} from "./document";

describe("presignRequestSchema", () => {
  const valid = {
    file_name: "化验单.jpg",
    mime_type: "image/jpeg" as const,
    size_bytes: 1024,
    sha256: "a".repeat(64),
  };

  it("接受合法请求", () => {
    expect(presignRequestSchema.parse(valid)).toEqual(valid);
  });

  // 10MB 不是随手定的数：Workers isolate 只有 128MB 且并发调用共享它，而 vision 要为
  // 同一份文件同时留下原始字节、base64（4/3 倍）和 JSON 请求体三份。上限每往上调一档都
  // 得重新算这笔账，所以钉死在用例里，别当成可以顺手改的配置。
  it("单文件上限锁定在 10MB（受 Workers isolate 的 128MB 内存约束）", () => {
    expect(MAX_FILE_BYTES).toBe(10 * 1024 * 1024);
  });

  it("拒绝超过上限的文件", () => {
    const res = presignRequestSchema.safeParse({ ...valid, size_bytes: MAX_FILE_BYTES + 1 });
    expect(res.success).toBe(false);
  });

  it("超限报错文案报的是当前上限，不是写死的数字", () => {
    const res = presignRequestSchema.safeParse({ ...valid, size_bytes: MAX_FILE_BYTES + 1 });
    expect(res.success).toBe(false);
    if (!res.success) expect(res.error.issues[0].message).toBe("单文件不得超过 10MB");
  });

  it("拒绝不支持的 MIME", () => {
    const res = presignRequestSchema.safeParse({ ...valid, mime_type: "application/zip" });
    expect(res.success).toBe(false);
  });

  it("拒绝非 64 位小写 hex 的 sha256", () => {
    expect(presignRequestSchema.safeParse({ ...valid, sha256: "A".repeat(64) }).success).toBe(false);
    expect(presignRequestSchema.safeParse({ ...valid, sha256: "a".repeat(63) }).success).toBe(false);
  });
});

describe("transcribeResultSchema", () => {
  it("content_md 为空串时失败（对应 parse_status=failed）", () => {
    const res = transcribeResultSchema.safeParse({ doc_type: "lab_report", content_md: "" });
    expect(res.success).toBe(false);
  });

  it("信封字段缺失时容忍，只要 doc_type 与 content_md 在", () => {
    const res = transcribeResultSchema.safeParse({ doc_type: "other", content_md: "# 报告" });
    expect(res.success).toBe(true);
  });
});

describe("transcribeEnvelopeSchema", () => {
  it("不要求 content_md：正文另有可信来源（PDF 文本层）时只取信封字段", () => {
    const res = transcribeEnvelopeSchema.safeParse({
      doc_type: "lab_report",
      doc_date: "2026-03-14",
      institution: "浙一医院",
    });
    expect(res.success).toBe(true);
    expect(res.success && "content_md" in res.data).toBe(false);
  });

  it("仍校验信封字段格式", () => {
    const res = transcribeEnvelopeSchema.safeParse({ doc_type: "lab_report", doc_date: "2026/03/14" });
    expect(res.success).toBe(false);
  });
});

describe("structureResultSchema", () => {
  it("facts 缺失时默认为空数组", () => {
    expect(structureResultSchema.parse({}).facts).toEqual([]);
  });

  it("fact 缺 source_quote 时该条不合法", () => {
    const res = structureResultSchema.safeParse({
      facts: [{ category: "lab", name: "空腹血糖", value_num: 8.9 }],
    });
    expect(res.success).toBe(false);
  });
});

describe("structureShellSchema", () => {
  it("facts 逐条不校验，交由调用方丢坏留好", () => {
    const res = structureShellSchema.safeParse({
      payload: { items: [] },
      facts: [{ category: "血糖类" }, { category: "lab", name: "总胆固醇", source_quote: "总胆固醇 5.2" }],
    });
    expect(res.success).toBe(true);
    expect(res.success && res.data.facts).toHaveLength(2);
  });

  it("facts 不是数组时整体失败", () => {
    expect(structureShellSchema.safeParse({ facts: "两条" }).success).toBe(false);
  });

  it("facts 缺失时默认为空数组", () => {
    expect(structureShellSchema.parse({}).facts).toEqual([]);
  });
});

describe("docTypePayloadSchemas", () => {
  it("lab_report 缺 items 时默认空数组", () => {
    expect(docTypePayloadSchemas.lab_report.parse({})).toEqual({ items: [] });
  });

  it("lab_report 容忍 value 为字符串（如 '阴性'）", () => {
    const parsed = docTypePayloadSchemas.lab_report.parse({
      items: [{ name: "尿蛋白", value: "阴性" }],
    });
    expect(parsed.items[0].value).toBe("阴性");
  });

  it("每个 DocType 都有对应 schema", () => {
    expect(Object.keys(docTypePayloadSchemas).sort()).toEqual(
      [
        "health_checkup",
        "imaging_report",
        "invoice",
        "lab_report",
        "other",
        "outpatient_record",
        "prescription",
        "registration",
      ].sort()
    );
  });
});

describe("normalizeDocType", () => {
  it("预设类型原样返回", () => {
    expect(normalizeDocType("lab_report")).toBe("lab_report");
  });

  it("模型自造类型归为 other", () => {
    expect(normalizeDocType("vaccination_record")).toBe("other");
  });

  it("null/undefined 归为 other", () => {
    expect(normalizeDocType(null)).toBe("other");
    expect(normalizeDocType(undefined)).toBe("other");
  });
});

describe("batchDownloadRequestSchema", () => {
  it("接受非空 document_ids 数组", () => {
    const parsed = batchDownloadRequestSchema.parse({ document_ids: ["a", "b"] });
    expect(parsed.document_ids).toEqual(["a", "b"]);
  });

  it("空数组被拒绝", () => {
    expect(batchDownloadRequestSchema.safeParse({ document_ids: [] }).success).toBe(false);
  });

  it("超过 100 项被拒绝", () => {
    const ids = Array.from({ length: 101 }, (_, i) => `id-${i}`);
    expect(batchDownloadRequestSchema.safeParse({ document_ids: ids }).success).toBe(false);
  });

  it("含空字符串项被拒绝", () => {
    expect(batchDownloadRequestSchema.safeParse({ document_ids: ["a", ""] }).success).toBe(false);
  });
});
