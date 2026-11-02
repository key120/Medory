import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import type { ParseStatus } from "@medory/shared";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { UploadDropzone } from "./UploadDropzone";
import { UploadQueueList } from "./UploadQueueList";
import { useDocuments } from "./useDocuments";
import { completedLocalIds, useUploadQueue, type UploadQueueItem } from "./useUploadQueue";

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

  // 共享同一份文档列表（成员页/资料页已在订阅），派生 docId → parse_status 映射，
  // 供「进入解析终态即从上传队列移除」判定。documents 引用稳定时 map 不重算。
  const { data: documents = [] } = useDocuments(memberId);
  const parseStatusByDocId = useMemo(
    () => new Map<string, ParseStatus>(documents.map((doc) => [doc.id, doc.parse_status])),
    [documents],
  );
  // 某项对应文档一旦进入解析阶段（processing）或任一终态（done/partial/failed）即移除
  // （先完成先消失）——「解析中」进度归资料卡片，不在上传弹窗里占位；仅 pending 仍留在弹窗。
  // removeItem 稳定；items 或 map 变化时重算并逐个移除。
  useEffect(() => {
    for (const localId of completedLocalIds(queue.items, parseStatusByDocId)) {
      queue.removeItem(localId);
    }
  }, [parseStatusByDocId, queue.items, queue.removeItem]);

  const value = useMemo<UploadContextValue>(
    () => ({
      enqueue: (files) => {
        if (!memberId || files.length === 0) return;
        // 空资料页的内嵌 Dropzone 不经过「打开弹窗」按钮，入队时一并展示共享上传进度。
        setOpen(true);
        queue.enqueue(files);
      },
      retry: queue.retry,
      items: queue.items,
      isUploading: queue.isUploading,
      openUploadDialog: () => {
        // 不再清空：持久显示在途项，跨关闭/打开保留；进入解析终态的项由上面的 effect 自动移除。
        setOpen(true);
      },
    }),
    [memberId, queue.enqueue, queue.retry, queue.items, queue.isUploading]
  );

  return (
    <UploadContext.Provider value={value}>
      {children}
      <Dialog
        open={open}
        // 上传在途时挡住 Radix 的自动关闭：Escape / 点外侧 / 右上角 X。
        // 历史缺陷：选完文件后队列项被 SSE 推进到终态、弹窗内容变化时，
        // Radix 在「点外侧」的判定上偶发把文件选择器返回视为关闭事件，弹窗立即消失、
        // 进度无从可见。在途拦截后这些路径都关不掉，用户必须显式点 X/取消或等上传完成。
        // 遮罩判据用在途项而非 isUploading：第一个文件从 presign 到「准备中」入队之间
        // 有一个没有 active 任务但文件已在途的窗口，isUploading 为 false 挡不住。
        onOpenChange={(next) => {
          if (!next && (queue.isUploading || queue.items.length > 0)) return;
          setOpen(next);
        }}
      >
        <DialogContent className="max-w-2xl">
          <DialogHeader>
            <DialogTitle>上传医疗资料</DialogTitle>
            <DialogDescription>化验单、影像报告、处方、病历都可以上传</DialogDescription>
          </DialogHeader>
          <UploadDropzone onFiles={queue.enqueue} disabled={!memberId} />
          <UploadQueueList items={queue.items} onRetry={queue.retry} parseStatusByDocId={parseStatusByDocId} />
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
