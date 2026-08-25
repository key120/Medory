import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createElement, type ReactNode } from "react";
import type { DocumentSummary, ParseEventPayload } from "@medory/shared";
import { useParseEvents } from "./useParseEvents";

// jsdom 没有 EventSource：注入可控假实现，断言连接生命周期与 cache 更新。
interface FakeSource {
  url: string;
  withCredentials: boolean;
  closed: boolean;
  listeners: Map<string, EventListener>;
  emit(event: string, data: string): void;
}

const sources: FakeSource[] = [];

class FakeEventSource implements FakeSource {
  url: string;
  withCredentials: boolean;
  closed = false;
  listeners = new Map<string, EventListener>();

  constructor(url: string, init?: { withCredentials?: boolean }) {
    this.url = url;
    this.withCredentials = init?.withCredentials ?? false;
    sources.push(this);
  }
  addEventListener(type: string, listener: EventListener) {
    this.listeners.set(type, listener);
  }
  removeEventListener(type: string) {
    this.listeners.delete(type);
  }
  close() {
    this.closed = true;
  }
  emit(event: string, data: string) {
    this.listeners.get(event)?.({ data } as unknown as Event);
  }
}

function wrapper(queryClient: QueryClient) {
  return ({ children }: { children: ReactNode }) =>
    createElement(QueryClientProvider, { client: queryClient }, children);
}

function summary(id: string, status: DocumentSummary["parse_status"]): DocumentSummary {
  return {
    id,
    member_id: "member-1",
    file_name: `${id}.jpg`,
    mime_type: "image/jpeg",
    size_bytes: 10,
    doc_type: null,
    doc_date: null,
    institution: null,
    department: null,
    summary: null,
    parse_status: status,
    parse_error: null,
    created_at: 1,
  };
}

function payload(overrides: Partial<ParseEventPayload> = {}): ParseEventPayload {
  return {
    document_id: "doc-1",
    parse_status: "done",
    doc_type: "lab_report",
    summary: "化验单摘要",
    parse_error: null,
    ...overrides,
  };
}

beforeEach(() => {
  sources.length = 0;
  vi.stubGlobal("EventSource", FakeEventSource);
});

describe("useParseEvents", () => {
  it("有进行中文档时连接当前成员的 SSE 端点", async () => {
    const qc = new QueryClient();
    renderHook(() => useParseEvents("member-1", [summary("doc-1", "processing")]), { wrapper: wrapper(qc) });

    await waitFor(() => expect(sources).toHaveLength(1));
    expect(sources[0].url).toBe("/api/members/member-1/documents/events");
    expect(sources[0].withCredentials).toBe(true);
  });

  it("无进行中文档时不建立连接", async () => {
    const qc = new QueryClient();
    renderHook(() => useParseEvents("member-1", [summary("doc-1", "done")]), { wrapper: wrapper(qc) });

    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(sources).toHaveLength(0);
  });

  it("memberId 缺失时不连接", async () => {
    const qc = new QueryClient();
    renderHook(() => useParseEvents(undefined, [summary("doc-1", "pending")]), { wrapper: wrapper(qc) });

    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(sources).toHaveLength(0);
  });

  it("收到事件只更新匹配 docId 的那一行", async () => {
    const qc = new QueryClient();
    qc.setQueryData(["documents", "member-1"], [summary("doc-1", "processing"), summary("doc-2", "processing")]);
    renderHook(
      () => useParseEvents("member-1", [summary("doc-1", "processing"), summary("doc-2", "processing")]),
      { wrapper: wrapper(qc) }
    );
    await waitFor(() => expect(sources).toHaveLength(1));

    sources[0].emit("document-status", JSON.stringify(payload()));

    const list = qc.getQueryData<DocumentSummary[]>(["documents", "member-1"]);
    expect(list?.find((doc) => doc.id === "doc-1")).toMatchObject({
      parse_status: "done",
      doc_type: "lab_report",
      summary: "化验单摘要",
    });
    // 另一份文档分毫不动
    expect(list?.find((doc) => doc.id === "doc-2")).toMatchObject({ parse_status: "processing", doc_type: null });
  });

  it("不把事件写进其他成员的列表缓存", async () => {
    const qc = new QueryClient();
    qc.setQueryData(["documents", "member-1"], [summary("doc-1", "processing")]);
    qc.setQueryData(["documents", "member-2"], [summary("doc-1", "processing")]);
    renderHook(() => useParseEvents("member-1", [summary("doc-1", "processing")]), { wrapper: wrapper(qc) });
    await waitFor(() => expect(sources).toHaveLength(1));

    sources[0].emit("document-status", JSON.stringify(payload()));

    expect(qc.getQueryData<DocumentSummary[]>(["documents", "member-2"])?.[0].parse_status).toBe("processing");
  });

  it("卸载时关闭连接", async () => {
    const qc = new QueryClient();
    const { unmount } = renderHook(() => useParseEvents("member-1", [summary("doc-1", "pending")]), {
      wrapper: wrapper(qc),
    });
    await waitFor(() => expect(sources).toHaveLength(1));

    unmount();

    expect(sources[0].closed).toBe(true);
  });

  it("最后一份文档进入终态后关闭连接", async () => {
    const qc = new QueryClient();
    const { rerender } = renderHook(({ docs }: { docs: DocumentSummary[] }) => useParseEvents("member-1", docs), {
      wrapper: wrapper(qc),
      initialProps: { docs: [summary("doc-1", "processing")] },
    });
    await waitFor(() => expect(sources).toHaveLength(1));

    rerender({ docs: [summary("doc-1", "done")] });

    await waitFor(() => expect(sources[0].closed).toBe(true));
    // 不应为终态列表再开新连接
    expect(sources).toHaveLength(1);
  });

  it("状态事件失效该文档详情，但不失效成员列表（避免连接瞬间按文档数刷 /api/members）", async () => {
    const qc = new QueryClient();
    qc.setQueryData(["documents", "member-1"], [summary("doc-1", "processing")]);
    const invalidateSpy = vi.spyOn(qc, "invalidateQueries");
    renderHook(() => useParseEvents("member-1", [summary("doc-1", "processing")]), { wrapper: wrapper(qc) });
    await waitFor(() => expect(sources).toHaveLength(1));

    sources[0].emit("document-status", JSON.stringify(payload()));

    const keys = invalidateSpy.mock.calls.map((call) => JSON.stringify(call[0]?.queryKey));
    // 详情失效保留：事件不含 content_md/facts，打开预览需重取
    expect(keys.some((key) => key?.includes("doc-1"))).toBe(true);
    // 成员列表不因解析状态变化而失效：document_count 统计所有状态，计数不变
    expect(keys.some((key) => key === JSON.stringify(["members"]))).toBe(false);
  });

  it("畸形事件载荷不抛错、不破坏缓存", async () => {
    const qc = new QueryClient();
    qc.setQueryData(["documents", "member-1"], [summary("doc-1", "processing")]);
    renderHook(() => useParseEvents("member-1", [summary("doc-1", "processing")]), { wrapper: wrapper(qc) });
    await waitFor(() => expect(sources).toHaveLength(1));

    expect(() => sources[0].emit("document-status", "not json")).not.toThrow();
    expect(qc.getQueryData<DocumentSummary[]>(["documents", "member-1"])?.[0].parse_status).toBe("processing");
  });
});
