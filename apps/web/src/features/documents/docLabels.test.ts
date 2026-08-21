import { describe, expect, it } from "vitest";
import { DOC_TYPES, PARSE_STATUSES } from "@medory/shared";
import {
  PARSE_STATUS_CLASSES,
  PARSE_STATUS_LABELS,
  docTypeLabel,
  isActiveParseStatus,
  parseStatusLabel,
} from "./docLabels";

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

  it("状态文案与用户可读措辞一致", () => {
    expect(PARSE_STATUS_LABELS.pending).toBe("等待解析");
    expect(PARSE_STATUS_LABELS.processing).toBe("解析中");
    expect(PARSE_STATUS_LABELS.done).toBe("已完成");
    expect(PARSE_STATUS_LABELS.partial).toBe("部分完成");
    expect(PARSE_STATUS_LABELS.failed).toBe("解析失败");
    expect(PARSE_STATUS_LABELS.deleting).toBe("正在删除");
  });

  it("每个 ParseStatus 都有徽标配色（缺一个会让徽标裸奔）", () => {
    for (const status of PARSE_STATUSES) {
      expect(PARSE_STATUS_CLASSES[status]).toBeTruthy();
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
