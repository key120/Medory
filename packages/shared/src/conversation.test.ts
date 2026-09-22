import { describe, expect, it } from "vitest";
import {
  chatStreamEventSchema,
  citationSchema,
  createConversationSchema,
  messageSchema,
  parseCitationsLoose,
  renameConversationSchema,
  sendMessageSchema,
  tokenUsageSchema,
  type Citation,
  type ConversationDetail,
  type ConversationSummary,
} from "./conversation";

const citation = {
  doc_id: "doc-a",
  chunk_id: "doc-a:0",
  doc_name: "化验单.jpg",
  doc_date: "2026-03-14",
  quote: "空腹血糖 8.9 mmol/L",
  char_start: 12,
  char_end: 25,
};

const assistantMessage = {
  id: "message-a",
  conversation_id: "conversation-a",
  member_id: "member-a",
  role: "assistant" as const,
  content: "空腹血糖偏高。",
  citations: [citation],
  model: "agnes-2.5-flash",
  token_usage: { prompt: 12, completion: 8 },
  created_at: 1,
};

describe("citationSchema", () => {
  it("accepts a citation with a chunk and source offsets", () => {
    expect(citationSchema.parse(citation).chunk_id).toBe("doc-a:0");
  });

  it("accepts nullable date and offsets", () => {
    expect(
      citationSchema.parse({
        ...citation,
        doc_date: null,
        char_start: null,
        char_end: null,
      })
    ).toMatchObject({ doc_date: null, char_start: null, char_end: null });
  });

  it("rejects empty source fields and negative or fractional offsets", () => {
    for (const invalid of [
      { ...citation, doc_id: "" },
      { ...citation, chunk_id: "" },
      { ...citation, doc_name: "" },
      { ...citation, quote: "" },
      { ...citation, char_start: -1 },
      { ...citation, char_end: 1.5 },
    ]) {
      expect(citationSchema.safeParse(invalid).success).toBe(false);
    }
  });
});

describe("tokenUsageSchema", () => {
  it("accepts nonnegative integer token counts", () => {
    expect(tokenUsageSchema.parse({ prompt: 0, completion: 1 })).toEqual({
      prompt: 0,
      completion: 1,
    });
  });

  it("rejects negative and fractional token counts", () => {
    expect(tokenUsageSchema.safeParse({ prompt: -1, completion: 1 }).success).toBe(false);
    expect(tokenUsageSchema.safeParse({ prompt: 1, completion: 1.5 }).success).toBe(false);
  });
});

describe("messageSchema", () => {
  it("accepts an assistant message with citations and usage", () => {
    expect(messageSchema.parse(assistantMessage)).toEqual(assistantMessage);
  });

  it("accepts omitted or nullable model metadata", () => {
    const base = {
      ...assistantMessage,
      citations: [],
      model: undefined,
      token_usage: null,
    };
    expect(messageSchema.parse(base)).toMatchObject({ token_usage: null });
  });

  it("rejects a message with an empty member boundary", () => {
    expect(messageSchema.safeParse({ ...assistantMessage, member_id: "" }).success).toBe(false);
  });
});

describe("conversation request schemas", () => {
  it("allows an omitted create title and trims a present title", () => {
    expect(createConversationSchema.parse({})).toEqual({});
    expect(createConversationSchema.parse({ title: "  血糖咨询  " })).toEqual({ title: "血糖咨询" });
  });

  it("enforces title boundaries", () => {
    expect(createConversationSchema.safeParse({ title: "   " }).success).toBe(false);
    expect(createConversationSchema.safeParse({ title: "x".repeat(201) }).success).toBe(false);
    expect(renameConversationSchema.parse({ title: "  血糖咨询  " })).toEqual({
      title: "血糖咨询",
    });
    expect(renameConversationSchema.safeParse({ title: "" }).success).toBe(false);
  });

  it("trims message content and enforces its 20,000-character boundary", () => {
    expect(sendMessageSchema.parse({ content: "  怎么看？  " })).toEqual({ content: "怎么看？" });
    expect(sendMessageSchema.parse({ content: "x".repeat(20_000) }).content).toHaveLength(20_000);
    expect(sendMessageSchema.safeParse({ content: "   " }).success).toBe(false);
    expect(sendMessageSchema.safeParse({ content: "x".repeat(20_001) }).success).toBe(false);
  });
});

describe("chatStreamEventSchema", () => {
  it("accepts every stream event variant", () => {
    const events = [
      { type: "message-start", message_id: "message-a" },
      { type: "token", delta: "血糖" },
      { type: "citation", citation },
      { type: "message-complete", message: assistantMessage },
      { type: "error", code: "LLM_STREAM_FAILED" },
    ];

    for (const event of events) {
      expect(chatStreamEventSchema.parse(event)).toEqual(event);
    }
  });

  it("rejects an unknown event type", () => {
    expect(chatStreamEventSchema.safeParse({ type: "unknown" }).success).toBe(false);
  });
});

describe("conversation read models", () => {
  it("represents summaries and details with messages", () => {
    const summary: ConversationSummary = {
      id: "conversation-a",
      member_id: "member-a",
      title: "血糖咨询",
      created_at: 1,
      updated_at: 2,
      message_count: 1,
    };
    const detail: ConversationDetail = { ...summary, messages: [assistantMessage] };

    expect(detail.messages[0].member_id).toBe(summary.member_id);
  });
});

function makeCitation(overrides: Partial<Citation> = {}): Citation {
  return {
    doc_id: "doc-a",
    chunk_id: "doc-a:0",
    doc_name: "化验单.jpg",
    doc_date: "2026-03-01",
    quote: "hs-CRP 69.87",
    char_start: 10,
    char_end: 20,
    ...overrides,
  };
}

describe("parseCitationsLoose", () => {
  it("合法数组原样返回", () => {
    const raw = JSON.stringify([
      makeCitation(),
      makeCitation({ chunk_id: "doc-a:1", doc_date: null }),
    ]);
    expect(parseCitationsLoose(raw)).toEqual([
      makeCitation(),
      makeCitation({ chunk_id: "doc-a:1", doc_date: null }),
    ]);
  });

  it("空串 / null / undefined → 空数组", () => {
    expect(parseCitationsLoose("")).toEqual([]);
    expect(parseCitationsLoose(null)).toEqual([]);
    expect(parseCitationsLoose(undefined)).toEqual([]);
  });

  it("非 JSON 文本 → 空数组，不抛错", () => {
    expect(parseCitationsLoose("not json at all")).toEqual([]);
  });

  it("顶层不是数组 → 空数组", () => {
    expect(parseCitationsLoose(JSON.stringify({ citations: [] }))).toEqual([]);
  });

  it("任一元素不过 schema → 整组退回空数组（全有全无）", () => {
    // 混入一条缺 quote 的坏元素
    const bad = { ...makeCitation(), quote: "" };
    const raw = JSON.stringify([makeCitation(), bad]);
    expect(parseCitationsLoose(raw)).toEqual([]);
  });

  it("每条坏元素都单独验过（不只查首元素）", () => {
    const good1 = makeCitation();
    const good2 = makeCitation({ chunk_id: "doc-a:1" });
    // 坏元素放第二位：若实现只校验 [0]，这里会误返回 2 条
    const bad = { ...makeCitation({ chunk_id: "doc-a:2" }), doc_name: "" };
    const raw = JSON.stringify([good1, bad, good2]);
    expect(parseCitationsLoose(raw)).toEqual([]);
  });
});
