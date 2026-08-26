import { describe, expect, it } from "vitest";
import { searchQuerySchema, type SearchResults } from "./search";

describe("searchQuerySchema", () => {
  it("trims a query at the 1-character lower boundary", () => {
    expect(searchQuerySchema.parse({ q: "  血  " })).toEqual({ q: "血" });
  });

  it("accepts a query at the 100-character upper boundary", () => {
    expect(searchQuerySchema.parse({ q: "x".repeat(100) }).q).toHaveLength(100);
  });

  it("rejects an empty query after trimming", () => {
    expect(searchQuerySchema.safeParse({ q: "   " }).success).toBe(false);
  });

  it("rejects a query longer than 100 characters", () => {
    expect(searchQuerySchema.safeParse({ q: "x".repeat(101) }).success).toBe(false);
  });
});

describe("SearchResults", () => {
  it("represents member, conversation, and document result groups", () => {
    const results: SearchResults = {
      members: [{ id: "member-a", name: "妈妈" }],
      conversations: [
        {
          id: "conversation-a",
          member_id: "member-a",
          member_name: "妈妈",
          title: "血糖咨询",
        },
      ],
      documents: [
        {
          id: "document-a",
          member_id: "member-a",
          member_name: "妈妈",
          file_name: "化验单.jpg",
        },
      ],
    };

    expect(Object.keys(results)).toEqual(["members", "conversations", "documents"]);
    expect(results.conversations[0].member_id).toBe(results.members[0].id);
    expect(results.documents[0].file_name).toBe("化验单.jpg");
  });

  it("allows all result groups to be empty", () => {
    const results: SearchResults = { members: [], conversations: [], documents: [] };
    expect(results).toEqual({ members: [], conversations: [], documents: [] });
  });
});
