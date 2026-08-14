import { describe, expect, it } from "vitest";
import { QueryClient } from "@tanstack/react-query";
import { removeDeletedMemberQuery } from "./useMembers";

describe("removeDeletedMemberQuery", () => {
  it("只删除目标成员详情缓存", () => {
    const queryClient = new QueryClient();
    queryClient.setQueryData(["member", "member-a"], { name: "A" });
    queryClient.setQueryData(["member", "member-b"], { name: "B" });

    removeDeletedMemberQuery(queryClient, "member-a");

    expect(queryClient.getQueryData(["member", "member-a"])).toBeUndefined();
    expect(queryClient.getQueryData(["member", "member-b"])).toEqual({ name: "B" });
  });
});
