import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createElement, type ReactNode } from "react";
import { searchQueryKey, useSearch } from "./useSearch";

function wrapper(queryClient: QueryClient) {
  return ({ children }: { children: ReactNode }) =>
    createElement(QueryClientProvider, { client: queryClient }, children);
}

describe("searchQueryKey", () => {
  it("以 q 为唯一维度（该 key 族已登记进 clearAuthenticatedQueries）", () => {
    expect(searchQueryKey("妈妈")).toEqual(["search", "妈妈"]);
    expect(searchQueryKey("妈妈")).not.toEqual(searchQueryKey("爸爸"));
  });
});

beforeEach(() => {
  vi.stubGlobal("fetch", vi.fn());
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("useSearch", () => {
  it("GET /api/search?q=（URL 编码）并携带凭证", async () => {
    const results = {
      members: [{ id: "member-a", name: "妈妈" }],
      conversations: [],
      documents: [],
    };
    vi.mocked(fetch).mockResolvedValue(new Response(JSON.stringify(results), { status: 200 }));
    const qc = new QueryClient();
    const { result } = renderHook(() => useSearch("妈妈"), { wrapper: wrapper(qc) });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(fetch).toHaveBeenCalledWith(
      "/api/search?q=%E5%A6%88%E5%A6%88",
      expect.objectContaining({ credentials: "include" })
    );
    expect(result.current.data).toEqual(results);
  });

  it("q 为 null（空输入）时不发请求", async () => {
    const qc = new QueryClient();
    renderHook(() => useSearch(null), { wrapper: wrapper(qc) });

    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(fetch).not.toHaveBeenCalled();
  });
});
