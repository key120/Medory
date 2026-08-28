import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createElement, type ReactNode } from "react";
import {
  conversationQueryKey,
  conversationsQueryKey,
  useConversation,
  useConversations,
} from "./useConversations";

function wrapper(queryClient: QueryClient) {
  return ({ children }: { children: ReactNode }) =>
    createElement(QueryClientProvider, { client: queryClient }, children);
}

describe("query key 工厂", () => {
  it("uses memberId and conversationId in every conversation query key", () => {
    expect(conversationsQueryKey("member-a")).toEqual(["conversations", "member-a"]);
    expect(conversationQueryKey("member-a", "conv-a")).toEqual(["conversation", "member-a", "conv-a"]);
  });

  it("id 缺失时以 undefined 占位，query 交给 enabled 跳过", () => {
    expect(conversationsQueryKey(undefined)).toEqual(["conversations", undefined]);
    expect(conversationQueryKey("member-a", undefined)).toEqual(["conversation", "member-a", undefined]);
  });
});

beforeEach(() => {
  vi.stubGlobal("fetch", vi.fn());
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("useConversations", () => {
  it("列表走成员嵌套端点并携带凭证", async () => {
    vi.mocked(fetch).mockResolvedValue(new Response(JSON.stringify([]), { status: 200 }));
    const qc = new QueryClient();
    const { result } = renderHook(() => useConversations("member-a"), { wrapper: wrapper(qc) });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(fetch).toHaveBeenCalledWith(
      "/api/members/member-a/conversations",
      expect.objectContaining({ credentials: "include" })
    );
  });

  it("memberId 缺失时不发请求", async () => {
    const qc = new QueryClient();
    renderHook(() => useConversations(undefined), { wrapper: wrapper(qc) });

    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe("useConversation", () => {
  it("详情走成员+会话嵌套端点", async () => {
    vi.mocked(fetch).mockResolvedValue(new Response(JSON.stringify({ messages: [] }), { status: 200 }));
    const qc = new QueryClient();
    const { result } = renderHook(() => useConversation("member-a", "conv-a"), { wrapper: wrapper(qc) });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(fetch).toHaveBeenCalledWith(
      "/api/members/member-a/conversations/conv-a",
      expect.objectContaining({ credentials: "include" })
    );
  });

  it("任一 id 缺失时不发请求", async () => {
    const qc = new QueryClient();
    renderHook(() => useConversation("member-a", undefined), { wrapper: wrapper(qc) });

    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(fetch).not.toHaveBeenCalled();
  });
});
