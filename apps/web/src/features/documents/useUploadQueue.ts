import { useCallback, useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { MAX_FILES_PER_BATCH } from "@medory/shared";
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

export function useUploadQueue(memberId: string | undefined) {
  const qc = useQueryClient();
  const [items, setItems] = useState<UploadQueueItem[]>([]);
  const [activeCount, setActiveCount] = useState(0);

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

  const enqueue = useCallback(
    (files: File[]) => {
      if (!memberId || files.length === 0) return;
      if (files.length > MAX_FILES_PER_BATCH) throw new Error("TOO_MANY_FILES");

      const tasks: QueueTask[] = files.map((file) => ({ localId: crypto.randomUUID(), file }));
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
          const task = tasks[index];
          try {
            const result = await uploadFile(memberId, task.file, (phase, percent) =>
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
            await invalidateDocumentQueries(qc, memberId);
            if (mounted.current) setActiveCount((count) => count - 1);
          }
        }
      };

      void Promise.all(Array.from({ length: Math.min(MAX_CONCURRENT, tasks.length) }, runner));
    },
    [memberId, patchItem, qc]
  );

  return { enqueue, items, isUploading: activeCount > 0 };
}
