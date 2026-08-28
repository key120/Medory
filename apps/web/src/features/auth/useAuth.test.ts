import { describe, expect, it } from "vitest";
import { QueryClient } from "@tanstack/react-query";
import { clearAuthenticatedQueries } from "./useAuth";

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
      conversations: [{ id: "conv-1", member_id: "member-a", member_name: "A 的妈妈", title: "A 的会话" }],
      documents: [],
    });

    clearAuthenticatedQueries(queryClient);

    expect(queryClient.getQueryData(["search", "妈妈"])).toBeUndefined();
    expect(queryClient.getQueryData(["search", "血糖"])).toBeUndefined();
    expect(queryClient.getQueryData(["me"])).toBeNull();
  });
});
