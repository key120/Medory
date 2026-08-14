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
});
