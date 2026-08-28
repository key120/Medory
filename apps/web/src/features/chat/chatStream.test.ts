import { describe, expect, it, vi } from "vitest";
import type { Message } from "@medory/shared";
import { ChatStreamError, parseChatSse } from "./chatStream";

const assistantMessage: Message = {
  id: "assistant-1",
  conversation_id: "conv-a",
  member_id: "member-a",
  role: "assistant",
  content: "血糖 空腹 6.1 mmol/L",
  citations: [],
  model: "agnes-2.5-flash",
  token_usage: { prompt: 10, completion: 5 },
  created_at: 123,
};

function sseFrame(event: string, payload: unknown): string {
  return `event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`;
}

function responseFromChunks(chunks: Uint8Array[]): Response {
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(chunk);
      controller.close();
    },
  });
  return new Response(stream);
}

function findSubarrayIndex(haystack: Uint8Array, needle: Uint8Array): number {
  outer: for (let i = 0; i <= haystack.length - needle.length; i += 1) {
    for (let j = 0; j < needle.length; j += 1) {
      if (haystack[i + j] !== needle[j]) continue outer;
    }
    return i;
  }
  return -1;
}

describe("parseChatSse", () => {
  it("跨 UTF-8 字节边界切 chunk 也不丢字、帧序完整", async () => {
    const full =
      sseFrame("message-start", { type: "message-start", message_id: "assistant-1" }) +
      sseFrame("token", { type: "token", delta: "血糖 空腹 6.1 mmol/L" }) +
      sseFrame("message-complete", { type: "message-complete", message: assistantMessage });
    const bytes = new TextEncoder().encode(full);
    // 在「糖」的多字节序列中间切断（血=3 字节，随后是糖的首字节）
    const target = new TextEncoder().encode("血糖 空腹");
    const start = findSubarrayIndex(bytes, target);
    expect(start).toBeGreaterThan(0);
    const splitAt = start + 4;

    const onEvent = vi.fn();
    const events = await parseChatSse(responseFromChunks([bytes.slice(0, splitAt), bytes.slice(splitAt)]), onEvent);

    expect(events.map((event) => event.type)).toEqual(["message-start", "token", "message-complete"]);
    expect(onEvent).toHaveBeenCalledTimes(3);
    const token = events[1];
    expect(token.type === "token" && token.delta).toBe("血糖 空腹 6.1 mmol/L");
    const complete = events[2];
    expect(complete.type === "message-complete" && complete.message.id).toBe("assistant-1");
  });

  it("空 delta 事件原样送达，不被吞掉", async () => {
    const full =
      sseFrame("token", { type: "token", delta: "A" }) +
      sseFrame("token", { type: "token", delta: "" }) +
      sseFrame("token", { type: "token", delta: "B" });
    const onEvent = vi.fn();
    const events = await parseChatSse(responseFromChunks([new TextEncoder().encode(full)]), onEvent);

    expect(events).toHaveLength(3);
    expect(events[1].type === "token" && events[1].delta).toBe("");
  });

  it("畸形 JSON 帧抛 STREAM_INVALID", async () => {
    const text = `event: token\ndata: {not-json}\n\n`;
    await expect(
      parseChatSse(responseFromChunks([new TextEncoder().encode(text)]), vi.fn())
    ).rejects.toMatchObject({ code: "STREAM_INVALID" });
  });

  it("schema 校验不过的载荷（未知 type）抛 STREAM_INVALID", async () => {
    const text = `event: boom\ndata: {"type":"boom"}\n\n`;
    await expect(
      parseChatSse(responseFromChunks([new TextEncoder().encode(text)]), vi.fn())
    ).rejects.toBeInstanceOf(ChatStreamError);
  });

  it("注释/心跳帧忽略；有 event 行却无 data 行视为畸形", async () => {
    const heartbeat = ": keep-alive\n\n";
    const ok = sseFrame("token", { type: "token", delta: "x" });
    const events = await parseChatSse(
      responseFromChunks([new TextEncoder().encode(heartbeat + ok)]),
      vi.fn()
    );
    expect(events).toHaveLength(1);

    const noData = `event: token\n\n`;
    await expect(
      parseChatSse(responseFromChunks([new TextEncoder().encode(noData)]), vi.fn())
    ).rejects.toMatchObject({ code: "STREAM_INVALID" });
  });

  it("已中止的 signal 立即返回且不抛错", async () => {
    const controller = new AbortController();
    controller.abort();
    const events = await parseChatSse(
      responseFromChunks([new TextEncoder().encode(sseFrame("token", { type: "token", delta: "x" }))]),
      vi.fn(),
      controller.signal
    );
    expect(events).toEqual([]);
  });

  it("流中途中止：立刻收束，不把未完成帧当畸形", async () => {
    const first = new TextEncoder().encode(`event: token\ndata: {"type":"token","delt`);
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(first);
        // 之后永不 close：只有 abort 能结束
      },
    });
    const controller = new AbortController();
    const eventsPromise = parseChatSse(new Response(stream), vi.fn(), controller.signal);
    controller.abort();
    await expect(eventsPromise).resolves.toEqual([]);
  });
});
