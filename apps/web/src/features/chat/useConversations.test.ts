import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createElement, type ReactNode } from "react";
import type { ConversationDetail, ConversationSummary } from "@medory/shared";
import {
  conversationQueryKey,
  conversationsQueryKey,
  useConversation,
  useConversations,
  useCreateConversation,
  useRenameConversation,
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

  it("options.enabled 为 false 时不发请求（成员树按需收紧，折叠树零额外请求）", async () => {
    const qc = new QueryClient();
    renderHook(() => useConversations("member-a", { enabled: false }), { wrapper: wrapper(qc) });

    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(fetch).not.toHaveBeenCalled();
  });

  it("options.enabled 为 true 时照常请求", async () => {
    vi.mocked(fetch).mockResolvedValue(new Response(JSON.stringify([]), { status: 200 }));
    const qc = new QueryClient();
    const { result } = renderHook(() => useConversations("member-a", { enabled: true }), {
      wrapper: wrapper(qc),
    });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(fetch).toHaveBeenCalledWith(
      "/api/members/member-a/conversations",
      expect.objectContaining({ credentials: "include" })
    );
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

describe("useCreateConversation", () => {
  const created: unknown = {
    id: "conv-9",
    member_id: "member-a",
    title: "与A的会话 · 2026-08-28",
    created_at: 1,
    updated_at: 1,
    message_count: 0,
  };

  it("POST 到成员嵌套端点（空对象 body = 默认标题）并携带凭证", async () => {
    vi.mocked(fetch).mockResolvedValue(new Response(JSON.stringify(created), { status: 201 }));
    const qc = new QueryClient();
    const { result } = renderHook(() => useCreateConversation("member-a"), { wrapper: wrapper(qc) });

    const conversation = await result.current.mutateAsync();

    expect((conversation as { id: string }).id).toBe("conv-9");
    expect(fetch).toHaveBeenCalledWith(
      "/api/members/member-a/conversations",
      expect.objectContaining({ method: "POST", credentials: "include", body: "{}" })
    );
  });

  it("成功后只失效当前成员的会话列表（exact，不波及其他成员）", async () => {
    vi.mocked(fetch).mockResolvedValue(new Response(JSON.stringify(created), { status: 201 }));
    const qc = new QueryClient();
    qc.setQueryData(["conversations", "member-a"], []);
    qc.setQueryData(["conversations", "member-b"], []);

    const { result } = renderHook(() => useCreateConversation("member-a"), { wrapper: wrapper(qc) });
    await result.current.mutateAsync();

    expect(qc.getQueryState(["conversations", "member-a"])?.isInvalidated).toBe(true);
    expect(qc.getQueryState(["conversations", "member-b"])?.isInvalidated).toBe(false);
  });

  it("成功后同时失效成员列表（conversation_count 既是计数又是侧栏目录门禁）", async () => {
    vi.mocked(fetch).mockResolvedValue(new Response(JSON.stringify(created), { status: 201 }));
    const qc = new QueryClient();
    // conversation_count: 0 正是「成员的第一个会话」这一真实起点。MemberRow 靠
    // conversation_count > 0 才渲染会话目录、才把会话列表 query 的 enabled 打开
    // （CollapsedMemberMenu 复用同一行，窄屏级联菜单受同一门禁）。因此只失效
    // ["conversations", memberId] 是打在一个 disabled query 上、完全无效——首个
    // 会话会永久不可见，直到 ["members"] 因别的原因重取。照 useDocuments.ts 的
    // invalidateDocumentQueries 先例，必须一并失效成员列表。
    qc.setQueryData(["members"], [{ id: "member-a", conversation_count: 0 }]);
    qc.setQueryData(["conversations", "member-b"], []);

    const { result } = renderHook(() => useCreateConversation("member-a"), { wrapper: wrapper(qc) });
    await result.current.mutateAsync();

    expect(qc.getQueryState(["members"])?.isInvalidated).toBe(true);
    // 补 ["members"] 不等于可以放宽成员维度的 exact：其他成员的会话列表仍不得被波及。
    expect(qc.getQueryState(["conversations", "member-b"])?.isInvalidated).toBe(false);
  });
});

describe("useRenameConversation", () => {
  const summary = (id: string, title: string): ConversationSummary => ({
    id,
    member_id: "member-a",
    title,
    created_at: 1,
    updated_at: 2,
    message_count: 3,
  });

  /** 列表两条（一条改名、一条对照）+ 目标会话的详情缓存。 */
  function seed(qc: QueryClient) {
    qc.setQueryData(conversationsQueryKey("member-a"), [
      summary("conv-a", "旧名字"),
      summary("conv-b", "别动我"),
    ]);
    qc.setQueryData(conversationQueryKey("member-a", "conv-a"), {
      ...summary("conv-a", "旧名字"),
      messages: [],
    } satisfies ConversationDetail);
  }

  const list = (qc: QueryClient) =>
    qc.getQueryData<ConversationSummary[]>(conversationsQueryKey("member-a"));
  const detail = (qc: QueryClient) =>
    qc.getQueryData<ConversationDetail>(conversationQueryKey("member-a", "conv-a"));

  it("乐观更新：PATCH 还在途，列表与详情的标题就已经是新值", async () => {
    // fetch 停在 pending，保证下面读到的新标题只可能来自 onMutate，不是服务端响应
    let settle!: (response: Response) => void;
    vi.mocked(fetch).mockReturnValue(
      new Promise<Response>((resolve) => {
        settle = resolve;
      }) as never
    );
    const qc = new QueryClient();
    seed(qc);
    const { result } = renderHook(() => useRenameConversation("member-a"), { wrapper: wrapper(qc) });

    result.current.mutate({ conversationId: "conv-a", title: "新名字" });

    // onMutate 先 await cancelQueries，所以乐观值在随后的微任务里落地
    await waitFor(() => {
      expect(list(qc)?.find((item) => item.id === "conv-a")?.title).toBe("新名字");
    });
    expect(detail(qc)?.title).toBe("新名字");
    // 只改目标那一条：同成员的另一条会话不得被顺手改写
    expect(list(qc)?.find((item) => item.id === "conv-b")?.title).toBe("别动我");
    // 请求确实还没结束——上面的新标题不是它带回来的
    expect(result.current.isPending).toBe(true);

    settle(new Response(JSON.stringify(summary("conv-a", "新名字")), { status: 200 }));
  });

  it("PATCH 失败后回滚到原标题，不把服务端不存在的名字留在界面上", async () => {
    // 先让 fetch 停住，才能证明「乐观值确实生效过」——否则本用例在完全没有乐观
    // 更新的实现下也会通过（标题从头到尾都是旧值），是个真空断言。
    let fail!: (error: Error) => void;
    vi.mocked(fetch).mockReturnValue(
      new Promise<Response>((_resolve, reject) => {
        fail = reject;
      }) as never
    );
    const qc = new QueryClient();
    seed(qc);
    const { result } = renderHook(() => useRenameConversation("member-a"), { wrapper: wrapper(qc) });

    result.current.mutate({ conversationId: "conv-a", title: "新名字" });
    await waitFor(() => {
      expect(list(qc)?.find((item) => item.id === "conv-a")?.title).toBe("新名字");
    });

    fail(new Error("network down"));

    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(list(qc)?.find((item) => item.id === "conv-a")?.title).toBe("旧名字");
    expect(detail(qc)?.title).toBe("旧名字");
  });

  it("改名不碰成员列表（conversation_count 没变）", async () => {
    vi.mocked(fetch).mockResolvedValue(
      new Response(JSON.stringify(summary("conv-a", "新名字")), { status: 200 })
    );
    const qc = new QueryClient();
    seed(qc);
    qc.setQueryData(["members"], [{ id: "member-a", conversation_count: 2 }]);
    qc.setQueryData(conversationsQueryKey("member-b"), []);

    const { result } = renderHook(() => useRenameConversation("member-a"), { wrapper: wrapper(qc) });
    await result.current.mutateAsync({ conversationId: "conv-a", title: "新名字" });

    // 与 useDeleteConversation 刻意不同：删除必须失效 ["members"]，改名不必
    expect(qc.getQueryState(["members"])?.isInvalidated).toBe(false);
    expect(qc.getQueryState(conversationsQueryKey("member-b"))?.isInvalidated).toBe(false);
    // 但本会话的两处缓存要回到服务端真值
    expect(qc.getQueryState(conversationsQueryKey("member-a"))?.isInvalidated).toBe(true);
    expect(qc.getQueryState(conversationQueryKey("member-a", "conv-a"))?.isInvalidated).toBe(true);
  });
});
