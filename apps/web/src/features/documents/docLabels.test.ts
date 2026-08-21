import { describe, expect, it } from "vitest";
import { DOC_TYPES, PARSE_STATUSES } from "@medory/shared";
import { PARSE_STATUS_LABELS, docTypeLabel, isActiveParseStatus, parseStatusLabel } from "./docLabels";

describe("docLabels", () => {
  it("每个 DocType 都有中文标签", () => {
    for (const docType of DOC_TYPES) {
      expect(docTypeLabel(docType)).toBeTruthy();
    }
  });

  it("doc_type 为 null 时给出待解析占位而非空白", () => {
    expect(docTypeLabel(null)).toBe("待识别");
  });

  it("每个 ParseStatus 都有中文标签", () => {
    for (const status of PARSE_STATUSES) {
      expect(PARSE_STATUS_LABELS[status]).toBeTruthy();
      expect(parseStatusLabel(status)).toBe(PARSE_STATUS_LABELS[status]);
    }
  });

  it("只有 pending/processing 算进行中（决定 SSE 是否连接）", () => {
    expect(isActiveParseStatus("pending")).toBe(true);
    expect(isActiveParseStatus("processing")).toBe(true);
    expect(isActiveParseStatus("done")).toBe(false);
    expect(isActiveParseStatus("partial")).toBe(false);
    expect(isActiveParseStatus("failed")).toBe(false);
    expect(isActiveParseStatus("deleting")).toBe(false);
  });
});
