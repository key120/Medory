import { describe, expect, it } from "vitest";
import { QueryClient } from "@tanstack/react-query";
import {
  documentQueryKey,
  documentsQueryKey,
  invalidateDocumentQueries,
  removeDeletedDocumentQuery,
} from "./useDocuments";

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
