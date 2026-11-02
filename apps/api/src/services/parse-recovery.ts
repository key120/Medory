import type { ParseStatus } from "@medory/shared";

// Queue 单次执行最多 15 分钟；留出余量，避免旧 consumer 仍运行时抢占并重建同名向量。
export const PARSE_RECOVERY_TIMEOUT_MS = 20 * 60 * 1000;

export interface ParseRecoveryState {
  parse_status: ParseStatus;
  parse_started_at: number | null;
  deletion_requested: number;
}

export function canReparseDocument(row: ParseRecoveryState, now: number): boolean {
  if (row.deletion_requested !== 0) return false;
  if (row.parse_status === "failed" || row.parse_status === "partial" || row.parse_status === "done") return true;
  return row.parse_status === "processing"
    && row.parse_started_at !== null
    && Number.isSafeInteger(row.parse_started_at)
    && row.parse_started_at >= 0
    && row.parse_started_at <= now - PARSE_RECOVERY_TIMEOUT_MS;
}
