import { afterEach, describe, expect, it, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createElement, type ReactNode } from "react";
import {
  documentQueryKey,
  documentsQueryKey,
  invalidateDocumentQueries,
  removeDeletedDocumentQuery,
  useBatchDownloadDocuments,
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

describe("useBatchDownloadDocuments", () => {
  afterEach(() => {
    // jsdom 不提供 Blob URL API，本组用例直接给 URL 赋桩函数；收尾删除以免泄漏。
    // （vite.config test 段的 restoreMocks 只还原 vi.spyOn，不管直接赋值。）
    delete (URL as { createObjectURL?: unknown }).createObjectURL;
    delete (URL as { revokeObjectURL?: unknown }).revokeObjectURL;
  });

  it("POST 到成员批量下载端点，把返回的 zip blob 存成「健康资料.zip」", async () => {
    const zipBlob = new Blob(["zip-bytes"], { type: "application/zip" });
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(new Response(zipBlob, { status: 200 }));

    // 只拦截 <a>，其余标签回退真实 createElement，避免干扰 React 渲染。
    const clickSpy = vi.fn();
    const fakeAnchor = { href: "", download: "", click: clickSpy } as unknown as HTMLAnchorElement;
    const realCreate = document.createElement.bind(document);
    vi.spyOn(document, "createElement").mockImplementation(
      ((tag: string) => (tag === "a" ? fakeAnchor : realCreate(tag))) as typeof document.createElement
    );

    const createObjectURL = vi.fn(() => "blob:medory-zip");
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
    // 拿到的确实是 blob，并且用后即释放 object URL。
    expect(createObjectURL).toHaveBeenCalledWith(expect.any(Blob));
    expect(revokeObjectURL).toHaveBeenCalledWith("blob:medory-zip");
  });
});
