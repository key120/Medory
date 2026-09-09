import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createElement, type ReactNode } from "react";

// uploadFile 是被编排的单元，此处只验证队列行为（并发上限、状态机、失效）。
const uploadFileMock = vi.hoisted(() => vi.fn());
vi.mock("./uploadFile", () => ({ uploadFile: uploadFileMock }));

import { useUploadQueue } from "./useUploadQueue";
import { completedLocalIds } from "./useUploadQueue";
import type { UploadQueueItem } from "./useUploadQueue";

function wrapper(queryClient: QueryClient) {
  return ({ children }: { children: ReactNode }) =>
    createElement(QueryClientProvider, { client: queryClient }, children);
}

function fileOf(name: string): File {
  return new File(["内容"], name, { type: "image/jpeg" });
}

// 可控闭合的 deferred，用于观察并发窗口
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

beforeEach(() => {
  uploadFileMock.mockReset();
});

describe("useUploadQueue", () => {
  it("并发数从未超过 3", async () => {
    const gates = Array.from({ length: 7 }, () => deferred<unknown>());
    let inFlight = 0;
    let peak = 0;
    let started = 0;
    uploadFileMock.mockImplementation(async () => {
      const index = started++;
      inFlight += 1;
      peak = Math.max(peak, inFlight);
      await gates[index].promise;
      inFlight -= 1;
      return { documentId: `doc-${index}`, duplicate: false, duplicateStatus: null };
    });

    const qc = new QueryClient();
    const { result } = renderHook(() => useUploadQueue("member-1"), { wrapper: wrapper(qc) });

    await act(async () => {
      result.current.enqueue(Array.from({ length: 7 }, (_v, i) => fileOf(`f${i}.jpg`)));
    });

    // 只有 3 个 runner 起跑，其余排队
    await waitFor(() => expect(started).toBe(3));
    expect(peak).toBe(3);

    // 逐个放行，peak 始终不越界
    for (const gate of gates) {
      await act(async () => {
        gate.resolve(undefined);
        await Promise.resolve();
      });
    }
    await waitFor(() => expect(result.current.isUploading).toBe(false));
    expect(peak).toBe(3);
    expect(started).toBe(7);
  });

  it("成功后 item 记录 documentId 与 queued 阶段", async () => {
    uploadFileMock.mockImplementation(async (_memberId, file, onProgress) => {
      onProgress("preparing", 0);
      onProgress("queued", 100);
      return { documentId: `doc-${file.name}`, duplicate: false, duplicateStatus: null };
    });

    const qc = new QueryClient();
    const { result } = renderHook(() => useUploadQueue("member-1"), { wrapper: wrapper(qc) });

    await act(async () => {
      result.current.enqueue([fileOf("a.jpg")]);
    });
    await waitFor(() => expect(result.current.isUploading).toBe(false));

    expect(result.current.items).toHaveLength(1);
    expect(result.current.items[0]).toMatchObject({
      fileName: "a.jpg",
      phase: "queued",
      percent: 100,
      documentId: "doc-a.jpg",
      error: null,
    });
  });

  it("单个失败不影响同批其他文件，错误落在该 item 上", async () => {
    uploadFileMock.mockImplementation(async (_memberId, file) => {
      if (file.name === "bad.jpg") throw new Error("R2_UPLOAD_403");
      return { documentId: `doc-${file.name}`, duplicate: false, duplicateStatus: null };
    });

    const qc = new QueryClient();
    const { result } = renderHook(() => useUploadQueue("member-1"), { wrapper: wrapper(qc) });

    await act(async () => {
      result.current.enqueue([fileOf("good.jpg"), fileOf("bad.jpg")]);
    });
    await waitFor(() => expect(result.current.isUploading).toBe(false));

    const good = result.current.items.find((item) => item.fileName === "good.jpg");
    const bad = result.current.items.find((item) => item.fileName === "bad.jpg");
    expect(good).toMatchObject({ documentId: "doc-good.jpg", error: null });
    expect(bad).toMatchObject({ phase: "error", error: "R2_UPLOAD_403", documentId: null });
  });

  it("每个 item 有稳定唯一 localId（同名文件不串味）", async () => {
    uploadFileMock.mockResolvedValue({ documentId: "doc-x", duplicate: false, duplicateStatus: null });
    const qc = new QueryClient();
    const { result } = renderHook(() => useUploadQueue("member-1"), { wrapper: wrapper(qc) });

    await act(async () => {
      result.current.enqueue([fileOf("同名.jpg"), fileOf("同名.jpg")]);
    });
    await waitFor(() => expect(result.current.isUploading).toBe(false));

    const ids = result.current.items.map((item) => item.localId);
    expect(new Set(ids).size).toBe(2);
  });

  it("每个任务结束后都失效 documents 与 members（成功与失败都失效）", async () => {
    uploadFileMock.mockImplementation(async (_memberId, file) => {
      if (file.name === "bad.jpg") throw new Error("R2_UPLOAD_403");
      return { documentId: "doc-ok", duplicate: false, duplicateStatus: null };
    });
    const qc = new QueryClient();
    const invalidateSpy = vi.spyOn(qc, "invalidateQueries");
    const { result } = renderHook(() => useUploadQueue("member-1"), { wrapper: wrapper(qc) });

    await act(async () => {
      result.current.enqueue([fileOf("ok.jpg"), fileOf("bad.jpg")]);
    });
    await waitFor(() => expect(result.current.isUploading).toBe(false));

    const keys = invalidateSpy.mock.calls.map((call) => JSON.stringify(call[0]?.queryKey));
    expect(keys.filter((key) => key === JSON.stringify(["documents", "member-1"])).length).toBeGreaterThanOrEqual(2);
    expect(keys).toContain(JSON.stringify(["members"]));
  });

  it("memberId 缺失时 enqueue 不做任何事", async () => {
    const qc = new QueryClient();
    const { result } = renderHook(() => useUploadQueue(undefined), { wrapper: wrapper(qc) });

    await act(async () => {
      result.current.enqueue([fileOf("a.jpg")]);
    });

    expect(uploadFileMock).not.toHaveBeenCalled();
    expect(result.current.items).toHaveLength(0);
  });

  it("retry 用原始 File 重新上传，并复用同一行", async () => {
    uploadFileMock.mockRejectedValueOnce(new Error("R2_UPLOAD_403"));
    const qc = new QueryClient();
    const { result } = renderHook(() => useUploadQueue("member-1"), { wrapper: wrapper(qc) });

    await act(async () => {
      result.current.enqueue([fileOf("待重试.jpg")]);
    });
    await waitFor(() => expect(result.current.items[0].phase).toBe("error"));
    const localId = result.current.items[0].localId;

    uploadFileMock.mockResolvedValueOnce({ documentId: "doc-retry", duplicate: false, duplicateStatus: null });
    await act(async () => {
      result.current.retry(localId);
    });
    await waitFor(() => expect(result.current.items[0].phase).not.toBe("error"));

    // 仍是同一行（不新增），且用的是原 File
    expect(result.current.items).toHaveLength(1);
    expect(result.current.items[0].localId).toBe(localId);
    expect(result.current.items[0].documentId).toBe("doc-retry");
    expect(result.current.items[0].error).toBeNull();
    expect(uploadFileMock).toHaveBeenCalledTimes(2);
    expect((uploadFileMock.mock.calls[1][1] as File).name).toBe("待重试.jpg");
  });

  it("retry 未知 localId 时安全无操作", async () => {
    const qc = new QueryClient();
    const { result } = renderHook(() => useUploadQueue("member-1"), { wrapper: wrapper(qc) });

    await act(async () => {
      result.current.retry("不存在");
    });

    expect(uploadFileMock).not.toHaveBeenCalled();
  });

  it("reset 清空全部展示项（打开上传对话框时用于避免历史行残留）", async () => {
    uploadFileMock.mockResolvedValue({ documentId: "doc-x", duplicate: false, duplicateStatus: null });
    const qc = new QueryClient();
    const { result } = renderHook(() => useUploadQueue("member-1"), { wrapper: wrapper(qc) });

    await act(async () => {
      result.current.enqueue([fileOf("a.jpg"), fileOf("b.jpg")]);
    });
    await waitFor(() => expect(result.current.isUploading).toBe(false));
    expect(result.current.items).toHaveLength(2);

    act(() => {
      result.current.reset();
    });
    expect(result.current.items).toHaveLength(0);
  });

  it("reset 后旧 localId 无法再 retry（File 缓存一并清空）", async () => {
    uploadFileMock.mockRejectedValueOnce(new Error("R2_UPLOAD_403"));
    const qc = new QueryClient();
    const { result } = renderHook(() => useUploadQueue("member-1"), { wrapper: wrapper(qc) });

    await act(async () => {
      result.current.enqueue([fileOf("待重试.jpg")]);
    });
    await waitFor(() => expect(result.current.items[0].phase).toBe("error"));
    const localId = result.current.items[0].localId;

    act(() => {
      result.current.reset();
    });
    expect(result.current.items).toHaveLength(0);

    uploadFileMock.mockClear();
    await act(async () => {
      result.current.retry(localId);
    });
    // 行与 File 都已清除，retry 静默无操作，不再触发上传
    expect(uploadFileMock).not.toHaveBeenCalled();
  });

  it("removeItem 删除该行并清掉其 File 缓存（删后无法再 retry）", async () => {
    uploadFileMock.mockResolvedValue({ documentId: "doc-x", duplicate: false, duplicateStatus: null });
    const qc = new QueryClient();
    const { result } = renderHook(() => useUploadQueue("member-1"), { wrapper: wrapper(qc) });

    await act(async () => {
      result.current.enqueue([fileOf("a.jpg"), fileOf("b.jpg")]);
    });
    await waitFor(() => expect(result.current.items).toHaveLength(2));
    const target = result.current.items[0].localId;

    await act(async () => {
      result.current.removeItem(target);
    });
    expect(result.current.items).toHaveLength(1);
    expect(result.current.items.find((i) => i.localId === target)).toBeUndefined();

    // File 缓存已清 ⇒ retry 该 localId 静默无操作，不再触发上传
    uploadFileMock.mockClear();
    await act(async () => {
      result.current.removeItem("不存在"); // 未知 id 安全 no-op
      result.current.retry(target);
    });
    expect(result.current.items).toHaveLength(1);
    expect(uploadFileMock).not.toHaveBeenCalled();
  });

  it("completedLocalIds 只挑出文档已进终态的项", () => {
    const mk = (localId: string, documentId: string | null): UploadQueueItem => ({
      localId,
      fileName: `${localId}.jpg`,
      phase: documentId ? "queued" : "uploading",
      percent: documentId ? 100 : 40,
      documentId,
      error: null,
    });
    const items = [mk("l1", "d1"), mk("l2", "d2"), mk("l3", "d3"), mk("l4", "d4"), mk("l5", null), mk("l6", "d6")];
    const map = new Map<string, import("@medory/shared").ParseStatus>([
      ["d1", "done"],
      ["d2", "partial"],
      ["d3", "failed"],
      ["d4", "processing"],
      // d6 刻意不放入 map（模拟已删/列表未重取）——l6 的 documentId 非空但查不到状态
    ]);
    // done/partial/failed → 入选；processing → 不选；无 documentId（l5）→ 不选；documentId 非空但不在 map（l6，如已删）→ 不选
    expect(completedLocalIds(items, map).sort()).toEqual(["l1", "l2", "l3"]);
    expect(completedLocalIds([], map)).toEqual([]);
  });
});
