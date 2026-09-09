import { useCallback, useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { ParseStatus } from "@medory/shared";
import { invalidateDocumentQueries } from "./useDocuments";
import { uploadFile, type UploadPhase } from "./uploadFile";

/** 并发上限：同时 3 个直传，避免慢网下把浏览器连接数打满。 */
const MAX_CONCURRENT = 3;

export interface UploadQueueItem {
  /** 稳定本地 id。绝不用文件名作 key——同名文件会互相覆盖状态。 */
  localId: string;
  fileName: string;
  phase: UploadPhase | "error";
  percent: number;
  documentId: string | null;
  error: string | null;
}

interface QueueTask {
  localId: string;
  file: File;
}

const PARSE_TERMINAL: ReadonlySet<ParseStatus> = new Set<ParseStatus>(["done", "partial", "failed"]);

/**
 * 挑出「已上传（有 documentId）且其文档已进入解析终态」的项的 localId。
 * 上传失败项 documentId 为 null，天然不入选（保留带重试）；文档尚未出现在 map 中
 * （刚上传、列表未重取）也不入选（仍进行中）。纯函数，供 UploadProvider 的移除 effect 使用。
 */
export function completedLocalIds(
  items: UploadQueueItem[],
  parseStatusByDocId: Map<string, ParseStatus>,
): string[] {
  const out: string[] = [];
  for (const item of items) {
    if (item.documentId === null) continue;
    const status = parseStatusByDocId.get(item.documentId);
    if (status !== undefined && PARSE_TERMINAL.has(status)) out.push(item.localId);
  }
  return out;
}

export function useUploadQueue(memberId: string | undefined) {
  const qc = useQueryClient();
  const [items, setItems] = useState<UploadQueueItem[]>([]);
  const [activeCount, setActiveCount] = useState(0);
  // localId → 原始 File：重试要复用同一份字节，不能要求用户重新选文件
  const filesRef = useRef(new Map<string, File>());

  // 组件卸载后禁止 setState：上传是长任务，用户很可能在中途切走
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const patchItem = useCallback((localId: string, patch: Partial<UploadQueueItem>) => {
    if (!mounted.current) return;
    setItems((current) => current.map((item) => (item.localId === localId ? { ...item, ...patch } : item)));
  }, []);

  /** 跑单个任务：阶段推进 → 失败兜底 → 结束时失效查询并释放并发槽。 */
  const runTask = useCallback(
    async (task: QueueTask, currentMemberId: string) => {
      try {
        const result = await uploadFile(currentMemberId, task.file, (phase, percent) =>
          patchItem(task.localId, { phase, percent })
        );
        patchItem(task.localId, { documentId: result.documentId, error: null });
      } catch (error) {
        patchItem(task.localId, {
          phase: "error",
          error: error instanceof Error ? error.message : "UPLOAD_FAILED",
        });
      } finally {
        // 成功与失败都失效：失败也可能已在服务端留下 pending/failed 行，列表要能看到
        await invalidateDocumentQueries(qc, currentMemberId);
        if (mounted.current) setActiveCount((count) => count - 1);
      }
    },
    [patchItem, qc]
  );

  const enqueue = useCallback(
    (files: File[]) => {
      if (!memberId || files.length === 0) return;

      const tasks: QueueTask[] = files.map((file) => ({ localId: crypto.randomUUID(), file }));
      for (const task of tasks) filesRef.current.set(task.localId, task.file);

      setItems((current) => [
        ...current,
        ...tasks.map((task) => ({
          localId: task.localId,
          fileName: task.file.name,
          phase: "preparing" as const,
          percent: 0,
          documentId: null,
          error: null,
        })),
      ]);
      setActiveCount((count) => count + tasks.length);

      // worker pool：MAX_CONCURRENT 个 runner 从共享游标递增取任务
      let cursor = 0;
      const runner = async () => {
        for (;;) {
          const index = cursor++;
          if (index >= tasks.length) return;
          await runTask(tasks[index], memberId);
        }
      };

      void Promise.all(Array.from({ length: Math.min(MAX_CONCURRENT, tasks.length) }, runner));
    },
    [memberId, runTask]
  );

  /**
   * 重试单个失败行：复用原 File 与同一 localId（不新增行）。presign 会命中既有
   * pending 行并重新签名，因此不会产生重复文档。
   */
  const retry = useCallback(
    (localId: string) => {
      if (!memberId) return;
      const file = filesRef.current.get(localId);
      if (!file) return;

      patchItem(localId, { phase: "preparing", percent: 0, error: null, documentId: null });
      setActiveCount((count) => count + 1);
      void runTask({ localId, file }, memberId);
    },
    [memberId, patchItem, runTask]
  );

  /** 移除单行并清掉其 File 缓存（解析终态由 UploadProvider 检测后调用）。未知 localId 安全 no-op。 */
  const removeItem = useCallback((localId: string) => {
    if (!mounted.current) return;
    filesRef.current.delete(localId);
    setItems((current) => current.filter((item) => item.localId !== localId));
  }, []);

  /**
   * 清空队列展示项（含 retry 用的 File 缓存）。上传对话框每次打开时调用，
   * 使其只显示本次拖入的一批，不再堆积历史已完成/失败行。在途上传不受影响：
   * runTask 闭包持有各自的 File，且 patchItem 以 localId 匹配、行被清后静默 no-op。
   */
  const reset = useCallback(() => {
    setItems([]);
    filesRef.current.clear();
  }, []);

  return { enqueue, retry, reset, removeItem, items, isUploading: activeCount > 0 };
}
