import { DOC_TYPE_LABELS, type DocType, type ParseStatus } from "@medory/shared";

/**
 * doc_type 的展示标签。null 表示尚未解析出类型（pending/processing 或解析失败），
 * 给出明确占位而不是空白，避免网格里出现无名卡片。
 */
export function docTypeLabel(docType: DocType | null): string {
  return docType ? DOC_TYPE_LABELS[docType] : "待识别";
}

export const PARSE_STATUS_LABELS: Record<ParseStatus, string> = {
  pending: "等待解析",
  processing: "解析中",
  done: "已完成",
  partial: "部分完成",
  failed: "解析失败",
  deleting: "正在删除",
};

/**
 * 徽标配色。徽标固定高度（见 StatusBadge），避免「解析中」变「部分完成」时卡片跳动。
 * 全部来自 DESIGN.md 的既有角色色，不引入新色。
 */
export const PARSE_STATUS_CLASSES: Record<ParseStatus, string> = {
  pending: "bg-black/5 text-ink-soft",
  processing: "bg-green-light text-house",
  done: "bg-accent text-white",
  partial: "bg-amber-100 text-amber-900",
  failed: "bg-red-50 text-danger",
  deleting: "bg-black/5 text-ink-soft",
};

export function parseStatusLabel(status: ParseStatus): string {
  return PARSE_STATUS_LABELS[status];
}

/**
 * 是否仍在流水线中。只有这两个状态需要 SSE 订阅；其余（含 deleting）都不会再由
 * consumer 推进，继续连接只会让 EventSource 在服务端 5 分钟收流后无限重连。
 */
export function isActiveParseStatus(status: ParseStatus): boolean {
  return status === "pending" || status === "processing";
}
