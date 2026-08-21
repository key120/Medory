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
});
