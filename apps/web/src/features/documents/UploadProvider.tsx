import { createContext, useContext, useMemo, useState, type ReactNode } from "react";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { UploadDropzone } from "./UploadDropzone";
import { UploadQueueList } from "./UploadQueueList";
import { useUploadQueue, type UploadQueueItem } from "./useUploadQueue";

interface UploadContextValue {
  enqueue: (files: File[]) => void;
  retry: (localId: string) => void;
  items: UploadQueueItem[];
  isUploading: boolean;
  /** 打开上传对话框（AppShell 工具带按钮与各视图的紧凑按钮共用同一个）。 */
  openUploadDialog: () => void;
}

const UploadContext = createContext<UploadContextValue | null>(null);

/**
 * 单一上传队列的持有者。AppShell 在 memberId 层级挂载它，工具带按钮、成员页、
 * 资料页共享同一份队列状态与同一个对话框 —— 绝不复制第二套 queue。
 * 切换成员时由调用方以 key={memberId} 强制重建，避免上一位成员的队列串味。
 */
export function UploadProvider({ memberId, children }: { memberId: string | undefined; children: ReactNode }) {
  const queue = useUploadQueue(memberId);
  const [open, setOpen] = useState(false);

  const value = useMemo<UploadContextValue>(
    () => ({
      enqueue: queue.enqueue,
      retry: queue.retry,
      items: queue.items,
      isUploading: queue.isUploading,
      openUploadDialog: () => {
        // 每次打开都重置：避免上一批已完成/失败的进度行残留在弹窗里
        queue.reset();
        setOpen(true);
      },
    }),
    [queue.enqueue, queue.retry, queue.reset, queue.items, queue.isUploading]
  );

  return (
    <UploadContext.Provider value={value}>
      {children}
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-w-2xl">
          <DialogHeader>
            <DialogTitle>上传医疗资料</DialogTitle>
            <DialogDescription>化验单、影像报告、处方、病历都可以上传</DialogDescription>
          </DialogHeader>
          <UploadDropzone onFiles={queue.enqueue} disabled={!memberId} />
          <UploadQueueList items={queue.items} onRetry={queue.retry} />
        </DialogContent>
      </Dialog>
    </UploadContext.Provider>
  );
}

export function useUpload(): UploadContextValue {
  const value = useContext(UploadContext);
  if (!value) throw new Error("useUpload 必须在 UploadProvider 内使用");
  return value;
}
