import { afterEach, describe, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderHook, act, cleanup } from "@testing-library/react";
import { createElement, type ReactNode } from "react";
import { clearAuthenticatedQueries, useLogin } from "./useAuth";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function wrapper(queryClient: QueryClient) {
  return ({ children }: { children: ReactNode }) =>
    createElement(QueryClientProvider, { client: queryClient }, children);
}

// 播种七个认证 key 族 + me，模拟「用户 A 已使用产品后」的完整缓存。
function seedUserACache(queryClient: QueryClient, userId = "user-a") {
  queryClient.setQueryData(["me"], { user: { id: userId } });
  queryClient.setQueryData(["members"], [{ id: "member-a", name: "A 的妈妈" }]);
  queryClient.setQueryData(["member", "member-a"], { id: "member-a", name: "A 的妈妈" });
  queryClient.setQueryData(["documents", "member-a"], [{ id: "doc-1", summary: "A 的化验单摘要" }]);
  queryClient.setQueryData(["document", "member-a", "doc-1"], { id: "doc-1", content_md: "空腹血糖 8.9" });
  queryClient.setQueryData(["conversations", "member-a"], [{ id: "conv-1", title: "A 的会话" }]);
  queryClient.setQueryData(["conversation", "member-a", "conv-1"], { id: "conv-1", messages: [] });
  queryClient.setQueryData(["search", "血糖"], {
    members: [],
    conversations: [],
    documents: [{ id: "doc-1", member_name: "A 的妈妈", file_name: "A 的化验单.jpg" }],
  });
}

// 断言 A 的七族认证缓存全部消失（seedUserACache 的镜像断言，避免真空通过）。
function expectUserACacheGone(queryClient: QueryClient) {
  expect(queryClient.getQueryData(["members"])).toBeUndefined();
  expect(queryClient.getQueryData(["member", "member-a"])).toBeUndefined();
  expect(queryClient.getQueryData(["documents", "member-a"])).toBeUndefined();
  expect(queryClient.getQueryData(["document", "member-a", "doc-1"])).toBeUndefined();
  expect(queryClient.getQueryData(["conversations", "member-a"])).toBeUndefined();
  expect(queryClient.getQueryData(["conversation", "member-a", "conv-1"])).toBeUndefined();
  expect(queryClient.getQueryData(["search", "血糖"])).toBeUndefined();
}

describe("clearAuthenticatedQueries", () => {
  it("登出时删除成员列表和详情缓存并清空当前用户", () => {
    const queryClient = new QueryClient();
    queryClient.setQueryData(["me"], { user: { id: "user-a" } });
    queryClient.setQueryData(["members"], [{ id: "member-a", name: "A" }]);
    queryClient.setQueryData(["member", "member-a"], { id: "member-a", name: "A" });

    clearAuthenticatedQueries(queryClient);

    expect(queryClient.getQueryData(["me"])).toBeNull();
    expect(queryClient.getQueryData(["members"])).toBeUndefined();
    expect(queryClient.getQueryData(["member", "member-a"])).toBeUndefined();
  });

  it("登出时同时删除医疗资料列表与详情缓存（成员隔离边界）", () => {
    // 否则账号 B 登录后可能短暂渲染账号 A 的医疗摘要——这是隔离回归，不是缓存优化
    const queryClient = new QueryClient();
    queryClient.setQueryData(["me"], { user: { id: "user-a" } });
    queryClient.setQueryData(["documents", "member-a"], [{ id: "doc-1", summary: "A 的化验单摘要" }]);
    queryClient.setQueryData(["document", "member-a", "doc-1"], { id: "doc-1", content_md: "空腹血糖 8.9" });

    clearAuthenticatedQueries(queryClient);

    expect(queryClient.getQueryData(["documents", "member-a"])).toBeUndefined();
    expect(queryClient.getQueryData(["document", "member-a", "doc-1"])).toBeUndefined();
    expect(queryClient.getQueryData(["me"])).toBeNull();
  });

  it("登出时同时删除会话列表与详情缓存（成员隔离边界）", () => {
    // 与 documents/document 同族：会话标题与消息同样随认证身份而来，
    // 漏清会让下一个登录用户短暂看到上一个账号的会话记录。
    const queryClient = new QueryClient();
    queryClient.setQueryData(["me"], { user: { id: "user-a" } });
    queryClient.setQueryData(["conversations", "member-a"], [{ id: "conv-1", title: "A 的会话" }]);
    queryClient.setQueryData(["conversation", "member-a", "conv-1"], {
      id: "conv-1",
      messages: [{ role: "assistant", content: "A 的回答" }],
    });

    clearAuthenticatedQueries(queryClient);

    expect(queryClient.getQueryData(["conversations", "member-a"])).toBeUndefined();
    expect(queryClient.getQueryData(["conversation", "member-a", "conv-1"])).toBeUndefined();
    expect(queryClient.getQueryData(["me"])).toBeNull();
  });

  it("登出时同时删除搜索结果缓存（搜索聚合成员名/会话标题/文件名等敏感元数据）", () => {
    // searchQueryKey(q) = ["search", q]：按 q 维度全部清除，
    // 漏清会让下一个登录用户搜到上一个账号的档案/会话/资料元数据。
    const queryClient = new QueryClient();
    queryClient.setQueryData(["me"], { user: { id: "user-a" } });
    queryClient.setQueryData(["search", "妈妈"], {
      members: [{ id: "member-a", name: "A 的妈妈" }],
      conversations: [],
      documents: [],
    });
    queryClient.setQueryData(["search", "血糖"], {
      members: [],
      conversations: [],
      documents: [{ id: "doc-1", member_name: "A 的妈妈", file_name: "A 的化验单.jpg" }],
    });

    clearAuthenticatedQueries(queryClient);

    expect(queryClient.getQueryData(["search", "妈妈"])).toBeUndefined();
    expect(queryClient.getQueryData(["search", "血糖"])).toBeUndefined();
    expect(queryClient.getQueryData(["me"])).toBeNull();
  });
});

describe("useLogin（登录即身份切换的缓存安全边界）", () => {
  it("登录成功：清除上一身份全部认证缓存，me 直接落到登录响应的新用户", async () => {
    const loginResponse = new Response(JSON.stringify({ user: { id: "user-b" } }), { status: 200 });
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(loginResponse)
    );
    const qc = new QueryClient();
    seedUserACache(qc);

    const { result } = renderHook(() => useLogin(), { wrapper: wrapper(qc) });
    await act(() => result.current.mutateAsync({ email: "b@example.com", password: "secret" }));

    expectUserACacheGone(qc);
    // 登录响应已带用户真值：不清空 me 让 RequireAuthRoute 空转一拍
    expect(qc.getQueryData(["me"])).toEqual({ user: { id: "user-b" } });
  });

  it("登录成功后，A 时代仍在途的旧查询响应不能把 A 的数据写回缓存", async () => {
    // 场景：A 的 members 请求在途时（页面尚在 /app），用户在另一标签页登出、
    // 本页跳去 /login 登录 B。晚到的 A-members 响应绝不能覆盖新身份的空缓存。
    let resolveMembers: (v: Response) => void = () => {};
    const pendingMembers = new Promise<Response>((resolve) => {
      resolveMembers = resolve;
    });
    const fetchMock = vi.fn((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/members")) return pendingMembers;
      return Promise.resolve(new Response(JSON.stringify({ user: { id: "user-b" } }), { status: 200 }));
    });
    vi.stubGlobal("fetch", fetchMock);
    const qc = new QueryClient();

    // A 的在途请求：手工 fetchQuery 制造「已发出、未返回」的查询。
    // removeQueries 取消它时 fetchQuery 以 CancelledError reject——挂 catch 吃掉，
    // 本用例只关心「晚到的响应不能回填缓存」，那个拒绝本身就是清理成功的证据。
    void qc
      .fetchQuery({
        queryKey: ["members"],
        queryFn: () => fetchMock("/api/members") as Promise<Response>,
      })
      .catch(() => undefined);

    const { result } = renderHook(() => useLogin(), { wrapper: wrapper(qc) });
    await act(() => result.current.mutateAsync({ email: "b@example.com", password: "secret" }));

    // A 的响应在登录成功之后才返回
    await act(async () => {
      resolveMembers(new Response(JSON.stringify([{ id: "member-a", name: "A 的妈妈" }]), { status: 200 }));
      await pendingMembers;
    });

    expect(qc.getQueryData(["members"])).toBeUndefined();
  });

  it("登录失败：不清缓存也不伪造身份，A 的缓存原样保留（等用户重试或登出）", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(new Response(JSON.stringify({ error: "INVALID_CREDENTIALS" }), { status: 401 }))
    );
    const qc = new QueryClient();
    seedUserACache(qc);
    const membersBefore = qc.getQueryData(["members"]);

    const { result } = renderHook(() => useLogin(), { wrapper: wrapper(qc) });

    await expect(
      act(() => result.current.mutateAsync({ email: "b@example.com", password: "wrong" }))
    ).rejects.toThrow();

    // A 的缓存原样保留（引用未变 ⇒ 内容未动），me 仍是 A
    expect(qc.getQueryData(["members"])).toBe(membersBefore);
    expect(qc.getQueryData(["me"])).toEqual({ user: { id: "user-a" } });
  });
});
