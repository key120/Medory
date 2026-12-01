import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { DocumentDetail, DocumentSummary } from "@medory/shared";
import { createElement, type ReactNode } from "react";
import { api } from "@/lib/api";
import { clearAuthenticatedQueries } from "@/features/auth/useAuth";
import {
  batchDeleteMutationKey,
  documentQueryKey,
  documentsQueryKey,
  invalidateDocumentQueries,
  removeDeletedDocumentQuery,
  useBatchDeleteDocuments,
  useBatchDownloadDocuments,
  useDocuments,
  usePendingBatchDeleteIds,
  type BatchDeleteResult,
} from "./useDocuments";

function wrapper(queryClient: QueryClient) {
  return ({ children }: { children: ReactNode }) =>
    createElement(QueryClientProvider, { client: queryClient }, children);
}

describe("documents query keys", () => {
  it("列表与详情 key 按成员/文档隔离", () => {
    expect(documentsQueryKey("member-a")).toEqual(["documents", "member-a"]);
    expect(documentQueryKey("member-a", "doc-1")).toEqual(["document", "member-a", "doc-1"]);
  });
});

describe("invalidateDocumentQueries", () => {
  it("失效当前成员的列表、该文档详情与成员列表", async () => {
    const qc = new QueryClient();
    qc.setQueryData(["documents", "member-a"], [{ id: "doc-1" }]);
    qc.setQueryData(["document", "member-a", "doc-1"], { id: "doc-1" });
    qc.setQueryData(["members"], [{ id: "member-a" }]);

    await invalidateDocumentQueries(qc, "member-a", "doc-1");

    // invalidate 保留数据但标记 stale
    expect(qc.getQueryState(["documents", "member-a"])?.isInvalidated).toBe(true);
    expect(qc.getQueryState(["document", "member-a", "doc-1"])?.isInvalidated).toBe(true);
    expect(qc.getQueryState(["members"])?.isInvalidated).toBe(true);
  });

  it("不失效其他成员的文档列表", async () => {
    const qc = new QueryClient();
    qc.setQueryData(["documents", "member-a"], [{ id: "doc-1" }]);
    qc.setQueryData(["documents", "member-b"], [{ id: "doc-2" }]);

    await invalidateDocumentQueries(qc, "member-a");

    expect(qc.getQueryState(["documents", "member-a"])?.isInvalidated).toBe(true);
    expect(qc.getQueryState(["documents", "member-b"])?.isInvalidated).toBe(false);
  });
});

describe("removeDeletedDocumentQuery", () => {
  it("只移除目标文档详情缓存", () => {
    const qc = new QueryClient();
    qc.setQueryData(["document", "member-a", "doc-1"], { id: "doc-1" });
    qc.setQueryData(["document", "member-a", "doc-2"], { id: "doc-2" });

    removeDeletedDocumentQuery(qc, "member-a", "doc-1");

    expect(qc.getQueryData(["document", "member-a", "doc-1"])).toBeUndefined();
    expect(qc.getQueryData(["document", "member-a", "doc-2"])).toEqual({ id: "doc-2" });
  });
});

// 完整读模型：缓存合并断言既看 ID，也看更新后的字段，不能靠空集合通过。
function summary(id: string, memberId = "member-a", fileName = `${id}.jpg`): DocumentSummary {
  return {
    id,
    member_id: memberId,
    file_name: fileName,
    mime_type: "image/jpeg",
    size_bytes: 1024,
    doc_type: "lab_report",
    doc_date: "2026-10-28",
    institution: "测试医院",
    department: "检验科",
    summary: "测试资料",
    parse_status: "done",
    parse_error: null,
    created_at: 1,
  };
}

function detail(row: DocumentSummary): DocumentDetail {
  return { ...row, patient_name: "测试成员", content_md: "测试原文", payload: {}, facts: [] };
}

// 收尾必须释放所有外部 promise；pending mutation 不得逃逸到下一个用例。
let releaseDeferred: (() => void)[] = [];
function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  releaseDeferred.push(() => resolve(undefined as T));
  return { promise, resolve, reject };
}

describe("useBatchDeleteDocuments", () => {
  let qc: QueryClient;
  let batches: Promise<unknown>[];
  const aKey = documentsQueryKey("member-a");
  const bKey = documentsQueryKey("member-b");
  const original = [summary("d1"), summary("d2"), summary("d3")];
  const otherMember = [summary("d1", "member-b"), summary("d2", "member-b")];

  beforeEach(() => {
    releaseDeferred = [];
    batches = [];
    qc = new QueryClient({
      defaultOptions: {
        queries: { retry: false, staleTime: Infinity },
        mutations: { retry: false },
      },
    });
    qc.setQueryData(aKey, original);
    qc.setQueryData(bKey, otherMember);
    for (const row of [...original, ...otherMember]) {
      qc.setQueryData(documentQueryKey(row.member_id, row.id), detail(row));
    }
    qc.setQueryData(["members"], [{ id: "member-a", document_count: 3 }]);
    // 所有外部请求均离线；每条测试单独控制 DELETE/GET 的完成顺序。
    vi.spyOn(api, "get").mockRejectedValue(new Error("unexpected GET"));
    vi.spyOn(api, "del").mockRejectedValue(new Error("unexpected DELETE"));
  });

  afterEach(async () => {
    cleanup();
    for (const release of releaseDeferred) release();
    await Promise.allSettled(batches);
    qc.clear();
    vi.restoreAllMocks();
  });

  function mount(memberId: string | undefined = "member-a") {
    return renderHook(() => useBatchDeleteDocuments(memberId), { wrapper: wrapper(qc) });
  }

  function start(mutateAsync: (ids: string[]) => Promise<BatchDeleteResult>, ids: string[]) {
    let pending!: Promise<BatchDeleteResult>;
    act(() => { pending = mutateAsync(ids); });
    // 立即挂 catch，缺成员与编排异常都由用例自身断言，不产生 unhandled rejection。
    batches.push(pending.catch(() => undefined));
    return pending;
  }

  function requests(ids: string[]) {
    const pending = new Map(ids.map((id) => [id, deferred<void>()]));
    vi.mocked(api.del).mockImplementation((path) => {
      const id = path.split("/").at(-1)!;
      const request = pending.get(id);
      if (!request) throw new Error(`unexpected document ${id}`);
      return request.promise as Promise<never>;
    });
    return pending;
  }

  function cachedIds() {
    return qc.getQueryData<DocumentSummary[]>(aKey)?.map((row) => row.id);
  }

  // 删除开始前不取消/先写缓存、过早移除详情，都会被本用例证伪。
  it("确认后先取消列表查询再乐观移除，详情暂不删除", async () => {
    requests(["d1", "d2"]);
    const cancel = vi.spyOn(qc, "cancelQueries");
    const write = vi.spyOn(qc, "setQueryData");
    const { result } = mount();
    start(result.current.mutateAsync, ["d1", "d2"]);
    await waitFor(() => expect(api.del).toHaveBeenCalledTimes(2));

    expect(cachedIds()).toEqual(["d3"]);
    expect(qc.getQueryData(documentQueryKey("member-a", "d1"))).toEqual(detail(original[0]));
    expect(qc.getQueryData(documentQueryKey("member-a", "d2"))).toEqual(detail(original[1]));
    expect(cancel).toHaveBeenCalledWith({ queryKey: aKey, exact: true });
    expect(cancel.mock.invocationCallOrder[0]).toBeLessThan(write.mock.invocationCallOrder[0]);
    expect(qc.getQueryData(["members"])).toEqual([{ id: "member-a", document_count: 3 }]);
  });

  // 不是滑动窗口：前六份全部 settled 后才能启动下一片，不得提前补位。
  it("六份并发，第七份等前批完成后才发出", async () => {
    const ids = ["d1", "d2", "d3", "d4", "d5", "d6", "d7"];
    const pending = new Map(ids.map((id) => [id, deferred<void>()]));
    let active = 0;
    let peak = 0;
    vi.mocked(api.del).mockImplementation((path) => {
      active++;
      peak = Math.max(peak, active);
      return pending.get(path.split("/").at(-1)!)!.promise.finally(() => { active--; }) as Promise<never>;
    });
    const { result } = mount();
    const outcome = start(result.current.mutateAsync, ids);
    await waitFor(() => expect(api.del).toHaveBeenCalledTimes(6));
    expect(active).toBe(6);
    await act(async () => {
      for (const id of ids.slice(0, 5)) pending.get(id)!.resolve();
      await Promise.all(ids.slice(0, 5).map((id) => pending.get(id)!.promise));
    });
    expect(api.del).toHaveBeenCalledTimes(6);
    expect(active).toBe(1);
    await act(async () => { pending.get("d6")!.resolve(); });
    await waitFor(() => expect(api.del).toHaveBeenCalledTimes(7));
    expect(active).toBe(1);
    let final!: BatchDeleteResult;
    await act(async () => {
      pending.get("d7")!.resolve();
      final = await outcome;
    });
    expect(final).toEqual({ succeeded: ids, failed: [] });
    expect(peak).toBe(6);
    expect(active).toBe(0);
  });

  it("重复ID只删一次且空输入不发请求", async () => {
    vi.mocked(api.del).mockResolvedValue(undefined);
    const invalidate = vi.spyOn(qc, "invalidateQueries");
    const write = vi.spyOn(qc, "setQueryData");
    const { result } = mount();
    let empty!: BatchDeleteResult;
    await act(async () => { empty = await result.current.mutateAsync([]); });
    expect(empty).toEqual({ succeeded: [], failed: [] });
    expect(api.del).not.toHaveBeenCalled();
    expect(write).not.toHaveBeenCalled();
    expect(invalidate).not.toHaveBeenCalled();
    expect(cachedIds()).toEqual(["d1", "d2", "d3"]);
    let outcome!: BatchDeleteResult;
    await act(async () => { outcome = await result.current.mutateAsync(["d1", "d1", "d2"]); });
    expect(api.del).toHaveBeenCalledTimes(2);
    expect(vi.mocked(api.del).mock.calls.map(([path]) => path)).toEqual([
      "/api/members/member-a/documents/d1", "/api/members/member-a/documents/d2",
    ]);
    expect(outcome).toEqual({ succeeded: ["d1", "d2"], failed: [] });
    expect(cachedIds()).toEqual(["d3"]);
  });

  it("成功只移除成功详情，整批只失效一次", async () => {
    const pending = requests(["d1", "d2"]);
    const invalidate = vi.spyOn(qc, "invalidateQueries");
    const { result } = mount();
    const outcome = start(result.current.mutateAsync, ["d1", "d2"]);
    await waitFor(() => expect(api.del).toHaveBeenCalledTimes(2));
    await act(async () => { pending.get("d1")!.resolve(); });
    expect(invalidate).not.toHaveBeenCalled();
    expect(qc.getQueryData(documentQueryKey("member-a", "d1"))).toEqual(detail(original[0]));
    let final!: BatchDeleteResult;
    await act(async () => {
      pending.get("d2")!.reject(new Error("delete failed"));
      final = await outcome;
    });
    expect(final).toEqual({ succeeded: ["d1"], failed: ["d2"] });
    expect(qc.getQueryData(documentQueryKey("member-a", "d1"))).toBeUndefined();
    expect(qc.getQueryData(documentQueryKey("member-a", "d2"))).toEqual(detail(original[1]));
    expect(qc.getQueryData(documentQueryKey("member-a", "d3"))).toEqual(detail(original[2]));
    expect(qc.getQueryData(documentQueryKey("member-b", "d1"))).toEqual(detail(otherMember[0]));
    expect(qc.getQueryData(documentQueryKey("member-b", "d2"))).toEqual(detail(otherMember[1]));
    const listInvalidations = invalidate.mock.calls.filter(([f]) => JSON.stringify(f?.queryKey) === JSON.stringify(aKey));
    const memberInvalidations = invalidate.mock.calls.filter(([f]) => JSON.stringify(f?.queryKey) === '["members"]');
    expect(listInvalidations).toHaveLength(1);
    expect(listInvalidations[0][0]).toEqual({ queryKey: aKey, exact: true });
    expect(memberInvalidations).toHaveLength(1);
    expect(invalidate.mock.calls.some(([f]) => JSON.stringify(f?.queryKey) === '["document","member-a","d1"]')).toBe(false);
    expect(qc.getQueryData(bKey)).toEqual(otherMember);
  });

  it.each([true, false])("失败合并保留新上传和当前新值（失败行已存在=%s）", async (failedRowExists) => {
    const pending = requests(["d1", "d2"]);
    const { result } = mount();
    const outcome = start(result.current.mutateAsync, ["d1", "d2"]);
    await waitFor(() => expect(api.del).toHaveBeenCalledTimes(2));
    const d2New = summary("d2", "member-a", "d2新版.jpg");
    const d3New = summary("d3", "member-a", "d3新版.jpg");
    const d4 = summary("d4", "member-a", "d4新上传.jpg");
    act(() => qc.setQueryData(aKey, failedRowExists ? [d2New, d3New, d4] : [d3New, d4]));
    await act(async () => {
      pending.get("d1")!.resolve();
      pending.get("d2")!.reject(new Error("delete failed"));
      await outcome;
    });
    const current = qc.getQueryData<DocumentSummary[]>(aKey)!;
    expect(current.map((row) => row.id).sort()).toEqual(["d2", "d3", "d4"]);
    expect(current.find((row) => row.id === "d2")).toEqual(failedRowExists ? d2New : original[1]);
    expect(current.find((row) => row.id === "d3")).toEqual(d3New);
    expect(current.find((row) => row.id === "d4")).toEqual(d4);
  });

  it("所有请求失败也返回全部failed并恢复列表", async () => {
    const pending = requests(["d1", "d2"]);
    const { result } = mount();
    const outcome = start(result.current.mutateAsync, ["d1", "d2"]);
    await waitFor(() => expect(api.del).toHaveBeenCalledTimes(2));
    expect(cachedIds()).toEqual(["d3"]);
    let final!: BatchDeleteResult;
    await act(async () => {
      pending.get("d1")!.reject(new Error("network offline"));
      pending.get("d2")!.reject(new Error("network offline"));
      final = await outcome;
    });
    expect(final).toEqual({ succeeded: [], failed: ["d1", "d2"] });
    expect(cachedIds()?.sort()).toEqual(["d1", "d2", "d3"]);
  });

  // 开始时的 cancel 不足以防重取/重挂，必须有 MutationCache 共享的成员级遮罩。
  it("新列表重取和重挂不让删除项复现", async () => {
    const pending = requests(["d1", "d2"]);
    const deleteHook = mount();
    const outcome = start(deleteHook.result.current.mutateAsync, ["d1", "d2"]);
    await waitFor(() => expect(api.del).toHaveBeenCalledTimes(2));
    const d4 = summary("d4");
    vi.mocked(api.get).mockResolvedValue([...original, d4]);
    const list = renderHook(() => ({ rows: useDocuments("member-a").data, ids: usePendingBatchDeleteIds("member-a") }), { wrapper: wrapper(qc) });
    await act(async () => { await qc.refetchQueries({ queryKey: aKey, exact: true }); });
    await waitFor(() => expect(list.result.current.rows?.map((row) => row.id)).toEqual(["d3", "d4"]));
    expect(list.result.current.ids).toEqual(["d1", "d2"]);
    expect(qc.getQueryData<DocumentSummary[]>(aKey)?.map((row) => row.id)).toEqual(["d1", "d2", "d3", "d4"]);
    list.unmount();
    deleteHook.unmount();
    const remount = renderHook(() => ({ a: useDocuments("member-a").data, b: useDocuments("member-b").data, ids: usePendingBatchDeleteIds("member-a") }), { wrapper: wrapper(qc) });
    expect(remount.result.current.a?.map((row) => row.id)).toEqual(["d3", "d4"]);
    expect(remount.result.current.b).toEqual(otherMember);
    expect(remount.result.current.ids).toEqual(["d1", "d2"]);
    vi.mocked(api.get).mockResolvedValue([original[2], d4]);
    await act(async () => {
      pending.get("d1")!.resolve();
      pending.get("d2")!.resolve();
      await outcome;
    });
    await waitFor(() => expect(remount.result.current.ids).toEqual([]));
    expect(remount.result.current.a?.map((row) => row.id)).toEqual(["d3", "d4"]);
  });

  it("结算等待真值重取后才释放pending", async () => {
    const pending = requests(["d1", "d2"]);
    const finalGet = deferred<DocumentSummary[]>();
    vi.mocked(api.get).mockImplementation(() => finalGet.promise as Promise<never>);
    const { result } = renderHook(() => ({ mutation: useBatchDeleteDocuments("member-a"), list: useDocuments("member-a"), ids: usePendingBatchDeleteIds("member-a") }), { wrapper: wrapper(qc) });
    const outcome = start(result.current.mutation.mutateAsync, ["d1", "d2"]);
    await waitFor(() => expect(api.del).toHaveBeenCalledTimes(2));
    let settled = false;
    void outcome.then(() => { settled = true; });
    await act(async () => {
      pending.get("d1")!.resolve();
      pending.get("d2")!.reject(new Error("delete failed"));
    });
    await waitFor(() => expect(api.get).toHaveBeenCalledTimes(1));
    expect(result.current.mutation.isPending).toBe(true);
    expect(settled).toBe(false);
    expect(result.current.ids).toEqual(["d1", "d2"]);
    expect(result.current.list.data?.map((row) => row.id)).toEqual(["d3"]);
    await act(async () => { finalGet.resolve([original[1], original[2]]); await outcome; });
    await waitFor(() => expect(result.current.mutation.isPending).toBe(false));
    expect(result.current.ids).toEqual([]);
    expect(result.current.list.data?.map((row) => row.id)).toEqual(["d2", "d3"]);
  });

  it("最终重取失败也不复现成功卡片或重放DELETE", async () => {
    const pending = requests(["d1", "d2"]);
    const finalGet = deferred<DocumentSummary[]>();
    vi.mocked(api.get).mockImplementation(() => finalGet.promise as Promise<never>);
    const { result } = renderHook(() => ({ mutation: useBatchDeleteDocuments("member-a"), list: useDocuments("member-a"), ids: usePendingBatchDeleteIds("member-a") }), { wrapper: wrapper(qc) });
    const outcome = start(result.current.mutation.mutateAsync, ["d1", "d2"]);
    await waitFor(() => expect(api.del).toHaveBeenCalledTimes(2));
    act(() => qc.setQueryData(aKey, original));
    let final!: BatchDeleteResult;
    await act(async () => { pending.get("d1")!.resolve(); pending.get("d2")!.reject(new Error("delete failed")); });
    await waitFor(() => expect(api.get).toHaveBeenCalledTimes(1));
    await act(async () => { finalGet.reject(new Error("GET offline")); final = await outcome; });
    expect(final).toEqual({ succeeded: ["d1"], failed: ["d2"] });
    await waitFor(() => expect(result.current.mutation.isPending).toBe(false));
    expect(result.current.ids).toEqual([]);
    expect(cachedIds()).toEqual(["d2", "d3"]);
    expect(result.current.list.data?.map((row) => row.id)).toEqual(["d2", "d3"]);
    expect(result.current.list.isError).toBe(true);
    expect(api.del).toHaveBeenCalledTimes(2);
  });

  it.each([false, true])("清理认证缓存后失败不能回填旧资料（同key新Query=%s）", async (recreate) => {
    const pending = requests(["d1", "d2"]);
    const { result } = mount();
    const outcome = start(result.current.mutateAsync, ["d1", "d2"]);
    await waitFor(() => expect(api.del).toHaveBeenCalledTimes(2));
    const oldQuery = qc.getQueryCache().find({ queryKey: aKey, exact: true });
    const newRows = [summary("d4", "member-a", "新账号资料.jpg")];
    act(() => {
      clearAuthenticatedQueries(qc);
      if (recreate) qc.setQueryData(aKey, newRows);
    });
    expect(qc.getQueryCache().find({ queryKey: aKey, exact: true })).not.toBe(oldQuery);
    await act(async () => {
      pending.get("d1")!.reject(new Error("delete failed"));
      pending.get("d2")!.reject(new Error("delete failed"));
      await outcome;
    });
    expect(qc.getQueryData(aKey)).toEqual(recreate ? newRows : undefined);
    expect(qc.getQueryCache().find({ queryKey: aKey, exact: true })).not.toBe(oldQuery);
    expect(qc.getQueryData(documentQueryKey("member-a", "d1"))).toBeUndefined();
    expect(qc.getQueryData(documentQueryKey("member-a", "d2"))).toBeUndefined();
    expect(api.get).not.toHaveBeenCalled();
  });

  it("重叠批次失败快照不能复现另一批已成功删除的资料", async () => {
    // 两个 DELETE 完全独立，不能像遮罩测试共用同一个同成同败的 deferred。
    const olderDelete = deferred<void>();
    const newerDelete = deferred<void>();
    const staleGet = deferred<DocumentSummary[]>();
    const successGet = deferred<DocumentSummary[]>();
    const failedGet = deferred<DocumentSummary[]>();
    vi.mocked(api.del)
      .mockImplementationOnce(() => olderDelete.promise as Promise<never>)
      .mockImplementationOnce(() => newerDelete.promise as Promise<never>);
    vi.mocked(api.get)
      .mockImplementationOnce(() => staleGet.promise as Promise<never>)
      .mockImplementationOnce(() => successGet.promise as Promise<never>)
      .mockImplementationOnce(() => failedGet.promise as Promise<never>);
    const older = mount();
    const newer = mount();
    const view = renderHook(() => ({ list: useDocuments("member-a"), ids: usePendingBatchDeleteIds("member-a") }), { wrapper: wrapper(qc) });
    const listQuery = qc.getQueryCache().find({ queryKey: aKey, exact: true });
    const olderOutcome = start(older.result.current.mutateAsync, ["d1"]);
    await waitFor(() => expect(api.del).toHaveBeenCalledTimes(1));
    expect(cachedIds()).toEqual(["d2", "d3"]);

    let refetch!: Promise<void>;
    act(() => { refetch = qc.refetchQueries({ queryKey: aKey, exact: true }); });
    batches.push(refetch);
    await waitFor(() => expect(api.get).toHaveBeenCalledTimes(1));
    await act(async () => { staleGet.resolve(original); await refetch; });
    expect(cachedIds()).toEqual(["d1", "d2", "d3"]);
    expect(view.result.current.list.data?.map((row) => row.id)).toEqual(["d2", "d3"]);

    const newerOutcome = start(newer.result.current.mutateAsync, ["d1"]);
    await waitFor(() => expect(api.del).toHaveBeenCalledTimes(2));
    await act(async () => { newerDelete.resolve(); });
    await waitFor(() => expect(api.get).toHaveBeenCalledTimes(2));
    let newerFinal!: BatchDeleteResult;
    await act(async () => { successGet.resolve([original[1], original[2]]); newerFinal = await newerOutcome; });
    expect(newerFinal).toEqual({ succeeded: ["d1"], failed: [] });
    expect(qc.getQueryData(documentQueryKey("member-a", "d1"))).toBeUndefined();
    expect(cachedIds()).toEqual(["d2", "d3"]);
    expect(view.result.current.ids).toEqual(["d1"]);

    await act(async () => { olderDelete.reject(new Error("older DELETE failed")); });
    await waitFor(() => expect(api.get).toHaveBeenCalledTimes(3));
    let olderFinal!: BatchDeleteResult;
    await act(async () => { failedGet.reject(new Error("final GET failed")); olderFinal = await olderOutcome; });
    await waitFor(() => expect(view.result.current.ids).toEqual([]));
    expect(olderFinal).toEqual({ succeeded: [], failed: ["d1"] });
    expect(qc.getQueryCache().find({ queryKey: aKey, exact: true })).toBe(listQuery);
    expect(cachedIds()).toEqual(["d2", "d3"]);
    expect(view.result.current.list.data?.map((row) => row.id)).toEqual(["d2", "d3"]);
    expect(qc.getQueryData(documentQueryKey("member-a", "d1"))).toBeUndefined();
    expect(api.del).toHaveBeenCalledTimes(2);
    expect(vi.mocked(api.del).mock.calls.map(([path]) => path)).toEqual([
      "/api/members/member-a/documents/d1", "/api/members/member-a/documents/d1",
    ]);
  });

  it.each(["其他成员", "同成员新Query"])("成功协调不影响%s的失败恢复", async (boundary) => {
    const oldDelete = deferred<void>();
    const successDelete = deferred<void>();
    vi.mocked(api.del)
      .mockImplementationOnce(() => oldDelete.promise as Promise<never>)
      .mockImplementationOnce(() => successDelete.promise as Promise<never>);
    const restoreMemberId = boundary === "其他成员" ? "member-b" : "member-a";
    const restoreKey = documentsQueryKey(restoreMemberId);
    const originalRestoreRow = summary("d1", restoreMemberId);
    const earlier = mount(restoreMemberId);
    const earlierOutcome = start(earlier.result.current.mutateAsync, ["d1"]);
    await waitFor(() => expect(api.del).toHaveBeenCalledTimes(1));
    if (boundary === "同成员新Query") {
      act(() => {
        qc.removeQueries({ queryKey: aKey, exact: true });
        qc.setQueryData(aKey, original);
      });
    }
    const later = mount();
    const laterOutcome = start(later.result.current.mutateAsync, ["d1"]);
    await waitFor(() => expect(api.del).toHaveBeenCalledTimes(2));
    await act(async () => { successDelete.resolve(); await laterOutcome; });
    await act(async () => { oldDelete.reject(new Error("earlier DELETE failed")); await earlierOutcome; });
    if (boundary === "其他成员") {
      const current = qc.getQueryData<DocumentSummary[]>(restoreKey)!;
      expect(current.map((row) => row.id).sort()).toEqual(["d1", "d2"]);
      expect(current.find((row) => row.id === "d1")).toEqual(originalRestoreRow);
    } else {
      // 新 Query 不允许旧快照回填；成功清理的新 Query 也不被旧批次污染。
      expect(cachedIds()).toEqual(["d2", "d3"]);
    }
    expect(api.del).toHaveBeenCalledTimes(2);
  });

  it("多个pending批次共享去重遮罩，切换成员立即改用该成员遮罩", async () => {
    const pending = requests(["d1", "d2", "d3"]);
    const first = mount();
    const second = mount();
    const other = mount("member-b");
    const p1 = start(first.result.current.mutateAsync, ["d1", "d2"]);
    const p2 = start(second.result.current.mutateAsync, ["d2", "d3"]);
    const pb = start(other.result.current.mutateAsync, ["d2"]);
    await waitFor(() => expect(api.del).toHaveBeenCalledTimes(5));
    const view = renderHook(({ memberId }) => ({ ids: usePendingBatchDeleteIds(memberId), rows: useDocuments(memberId).data }), { initialProps: { memberId: "member-a" }, wrapper: wrapper(qc) });
    expect(view.result.current.ids).toEqual(["d1", "d2", "d3"]);
    expect(view.result.current.rows).toEqual([]);
    view.rerender({ memberId: "member-b" });
    expect(view.result.current.ids).toEqual(["d2"]);
    expect(view.result.current.rows).toEqual([otherMember[0]]);
    view.rerender({ memberId: "member-a" });
    expect(view.result.current.ids).toEqual(["d1", "d2", "d3"]);
    await act(async () => { pending.get("d1")!.resolve(); pending.get("d2")!.resolve(); await p1; await pb; });
    await waitFor(() => expect(view.result.current.ids).toEqual(["d2", "d3"]));
    await act(async () => { pending.get("d3")!.resolve(); await p2; });
    await waitFor(() => expect(view.result.current.ids).toEqual([]));
  });

  it("没有列表快照时失败不创建资料Query", async () => {
    qc.removeQueries({ queryKey: aKey, exact: true });
    const pending = requests(["d1"]);
    const { result } = mount();
    const outcome = start(result.current.mutateAsync, ["d1"]);
    await waitFor(() => expect(api.del).toHaveBeenCalledTimes(1));
    let final!: BatchDeleteResult;
    await act(async () => { pending.get("d1")!.reject(new Error("delete failed")); final = await outcome; });
    expect(final).toEqual({ succeeded: [], failed: ["d1"] });
    expect(qc.getQueryCache().find({ queryKey: aKey, exact: true })).toBeUndefined();
    expect(qc.getQueryData(documentQueryKey("member-a", "d1"))).toEqual(detail(original[0]));
  });

  it("结算取消期间新起的旧GET，晚到响应不能覆盖真值", async () => {
    const pending = requests(["d1"]);
    const staleGet = deferred<DocumentSummary[]>();
    const finalGet = deferred<DocumentSummary[]>();
    vi.mocked(api.get)
      .mockImplementationOnce(() => staleGet.promise as Promise<never>)
      .mockImplementationOnce(() => finalGet.promise as Promise<never>);
    const cancel = vi.spyOn(qc, "cancelQueries");
    const { result } = renderHook(() => ({ mutation: useBatchDeleteDocuments("member-a"), list: useDocuments("member-a") }), { wrapper: wrapper(qc) });
    const outcome = start(result.current.mutation.mutateAsync, ["d1"]);
    await waitFor(() => expect(api.del).toHaveBeenCalledTimes(1));
    let staleRefetch!: Promise<void>;
    act(() => { staleRefetch = qc.refetchQueries({ queryKey: aKey, exact: true }); });
    batches.push(staleRefetch);
    await waitFor(() => expect(api.get).toHaveBeenCalledTimes(1));
    await act(async () => { pending.get("d1")!.resolve(); });
    await waitFor(() => expect(api.get).toHaveBeenCalledTimes(2));
    expect(cancel.mock.calls.filter(([f]) => JSON.stringify(f?.queryKey) === JSON.stringify(aKey))).toHaveLength(2);
    await act(async () => {
      finalGet.resolve([original[1], original[2]]);
      await outcome;
      staleGet.resolve(original);
      await staleRefetch;
    });
    expect(cachedIds()).toEqual(["d2", "d3"]);
    expect(result.current.list.data?.map((row) => row.id)).toEqual(["d2", "d3"]);
  });

  it("成员缺失拒绝请求，切换成员不改旧请求归属", async () => {
    const missing = renderHook(() => useBatchDeleteDocuments(undefined), { wrapper: wrapper(qc) });
    await act(async () => { await expect(missing.result.current.mutateAsync(["d1"])).rejects.toThrow(); });
    expect(api.del).not.toHaveBeenCalled();
    expect(cachedIds()).toEqual(["d1", "d2", "d3"]);
    const pending = requests(["d1", "d2", "d3", "d4", "d5", "d6", "d7"]);
    const invalidate = vi.spyOn(qc, "invalidateQueries");
    const { result, rerender } = renderHook(({ memberId }) => useBatchDeleteDocuments(memberId), { initialProps: { memberId: "member-a" }, wrapper: wrapper(qc) });
    const outcome = start(result.current.mutateAsync, ["d1", "d2", "d3", "d4", "d5", "d6", "d7"]);
    await waitFor(() => expect(api.del).toHaveBeenCalledTimes(6));
    rerender({ memberId: "member-b" });
    expect(qc.getMutationCache().findAll({ mutationKey: batchDeleteMutationKey("member-a"), exact: true, status: "pending" })).toHaveLength(1);
    await act(async () => { for (const id of ["d1", "d2", "d3", "d4", "d5", "d6"]) pending.get(id)!.resolve(); });
    await waitFor(() => expect(api.del).toHaveBeenCalledTimes(7));
    await act(async () => { pending.get("d7")!.reject(new Error("delete failed")); await outcome; });
    expect(vi.mocked(api.del).mock.calls.map(([path]) => path)).toEqual([
      "/api/members/member-a/documents/d1", "/api/members/member-a/documents/d2", "/api/members/member-a/documents/d3",
      "/api/members/member-a/documents/d4", "/api/members/member-a/documents/d5", "/api/members/member-a/documents/d6", "/api/members/member-a/documents/d7",
    ]);
    expect(cachedIds()).toEqual([]);
    expect(qc.getQueryData(bKey)).toEqual(otherMember);
    expect(invalidate.mock.calls.filter(([f]) => JSON.stringify(f?.queryKey) === JSON.stringify(bKey))).toHaveLength(0);
    expect(invalidate.mock.calls.filter(([f]) => JSON.stringify(f?.queryKey) === JSON.stringify(aKey))).toHaveLength(1);
  });
});

describe("useBatchDownloadDocuments", () => {
  afterEach(() => {
    // jsdom 不提供 Blob URL API，本组用例直接给 URL 赋桩函数；收尾删除以免泄漏。
    // （vite.config test 段的 restoreMocks 只还原 vi.spyOn，不管直接赋值。）
    delete (URL as { createObjectURL?: unknown }).createObjectURL;
    delete (URL as { revokeObjectURL?: unknown }).revokeObjectURL;
  });

  it("POST 到成员批量下载端点，把返回的 zip blob 存成「健康资料.zip」", async () => {
    // 用手写字节而不是 jsdom 的 Blob 构造 Response：jsdom Blob 没有 stream()，
    // Node 22 的 undici 会在 Response 构造时直接抛 "object.stream is not a function"
    // （本地 Node 26 的 undici 恰好兼容，切到 Node 22 的 CI 才暴露）。
    const zipBytes = new TextEncoder().encode("zip-bytes");
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(
        new Response(zipBytes, {
          status: 200,
          headers: { "content-type": "application/zip" },
        })
      );

    // 只拦截 <a>，其余标签回退真实 createElement，避免干扰 React 渲染。
    const clickSpy = vi.fn();
    const fakeAnchor = { href: "", download: "", click: clickSpy } as unknown as HTMLAnchorElement;
    const realCreate = document.createElement.bind(document);
    vi.spyOn(document, "createElement").mockImplementation(
      ((tag: string) => (tag === "a" ? fakeAnchor : realCreate(tag))) as typeof document.createElement
    );

    const createObjectURL = vi.fn((_blob: Blob) => "blob:medory-zip");
    const revokeObjectURL = vi.fn();
    (URL as { createObjectURL: unknown }).createObjectURL = createObjectURL;
    (URL as { revokeObjectURL: unknown }).revokeObjectURL = revokeObjectURL;

    const qc = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });
    const { result } = renderHook(() => useBatchDownloadDocuments("m1"), { wrapper: wrapper(qc) });

    await act(async () => {
      await result.current.mutateAsync(["d1", "d2"]);
    });

    // 1) 命中成员嵌套的批量下载端点，body 携带 document_ids，且带同域凭证。
    expect(fetchSpy).toHaveBeenCalledWith(
      "/api/members/m1/documents/download",
      expect.objectContaining({
        method: "POST",
        credentials: "include",
        body: JSON.stringify({ document_ids: ["d1", "d2"] }),
      })
    );
    // 2) 触发下载的 anchor 文件名固定为「健康资料.zip」。
    expect(fakeAnchor.download).toBe("健康资料.zip");
    expect(fakeAnchor.href).toBe("blob:medory-zip");
    expect(clickSpy).toHaveBeenCalledTimes(1);
    // 拿到的确实是 zip 字节（按内容断言，不依赖 jsdom/undici 的 Blob 类身份），用后即释放 object URL。
    const downloaded = createObjectURL.mock.calls[0][0] as Blob;
    expect(downloaded.type).toBe("application/zip");
    expect(await downloaded.text()).toBe("zip-bytes");
    expect(revokeObjectURL).toHaveBeenCalledWith("blob:medory-zip");
  });
});
