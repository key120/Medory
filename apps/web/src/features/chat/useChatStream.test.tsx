import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createElement, type ReactNode } from "react";
import type { Message } from "@medory/shared";
import { useChatStream } from "./useChatStream";

function wrapper(queryClient: QueryClient) {
  return ({ children }: { children: ReactNode }) =>
    createElement(QueryClientProvider, { client: queryClient }, children);
}

const assistantMessage: Message = {
  id: "assistant-1",
  conversation_id: "conv-a",
  member_id: "member-a",
  role: "assistant",
  content: "回答正文",
  citations: [],
  model: "agnes-2.5-flash",
  token_usage: { prompt: 10, completion: 5 },
  created_at: 123,
};

function frame(event: string, payload: unknown): string {
  return `event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`;
}

const fullStreamText =
  frame("message-start", { type: "message-start", message_id: "assistant-1" }) +
  frame("token", { type: "token", delta: "回答" }) +
  frame("token", { type: "token", delta: "正文" }) +
  frame("message-complete", { type: "message-complete", message: assistantMessage });

/** pull 里用 setTimeout 逐块投递：让 token 之间存在真实异步间隙 */
function chunkedResponse(chunks: string[], delayMs = 10): Response {
  const encoded = chunks.map((chunk) => new TextEncoder().encode(chunk));
  let index = 0;
  let scheduled = false;
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (scheduled) return;
      scheduled = true;
      setTimeout(() => {
        scheduled = false;
        if (index < encoded.length) {
          controller.enqueue(encoded[index]);
          index += 1;
        } else {
          try {
            controller.close();
          } catch {
            /* 流已被读者取消/释放，无需再 close */
          }
        }
      }, delayMs);
    },
  });
  return new Response(stream);
}

function hangingResponse(): Response {
  return new Response(
    new ReadableStream<Uint8Array>({
      start() {
        /* 永不 close，只有 abort 能结束 */
      },
    })
  );
}

/** 手动可控的流：测试自己决定每一段何时到达，用于制造「旧流迟到的帧」。 */
function manualResponse(): { response: Response; push: (text: string) => void; close: () => void } {
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  const stream = new ReadableStream<Uint8Array>({
    start(c) {
      controller = c;
    },
  });
  return {
    response: new Response(stream),
    push: (text) => controller.enqueue(new TextEncoder().encode(text)),
    close: () => {
      try {
        controller.close();
      } catch {
        /* 已被取消/释放 */
      }
    },
  };
}

beforeEach(() => {
  vi.stubGlobal("fetch", vi.fn());
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("useChatStream", () => {
  it("成员/会话切换时中止旧流（旧 AbortController.signal.aborted 为 true）", async () => {
    let capturedSignal: AbortSignal | undefined;
    vi.mocked(fetch).mockImplementation((_input, init) => {
      capturedSignal = init?.signal ?? undefined;
      return Promise.resolve(hangingResponse());
    });
    const qc = new QueryClient();
    const { result, rerender } = renderHook(
      ({ memberId, conversationId }: { memberId: string; conversationId: string }) =>
        useChatStream(memberId, conversationId),
      { wrapper: wrapper(qc), initialProps: { memberId: "member-a", conversationId: "conv-a" } }
    );

    await act(async () => {
      void result.current.send("问题 A");
    });
    expect(result.current.isStreaming).toBe(true);

    rerender({ memberId: "member-a", conversationId: "conv-b" });

    await waitFor(() => expect(result.current.isStreaming).toBe(false));
    expect(capturedSignal?.aborted ?? false).toBe(true);
  });

  it("切换成员时中止旧流，且旧流迟到的 token/终帧不写进新成员的状态", async () => {
    // 上一条覆盖的是「同成员换会话」；这里换的是**成员**维度，并从另一角度证伪：
    // 旧流即便在切换后继续吐帧，也绝不能把上一位成员的正文渗进当前成员的界面
    // （第 3 道防线在前端的对偶：宁可丢弃，不可串档）。
    const signals: Array<AbortSignal | undefined> = [];
    const manual = manualResponse();
    vi.mocked(fetch).mockImplementation((_input, init) => {
      signals.push(init?.signal ?? undefined);
      return Promise.resolve(manual.response);
    });
    const qc = new QueryClient();
    const invalidateSpy = vi.spyOn(qc, "invalidateQueries");
    const { result, rerender } = renderHook(
      ({ memberId, conversationId }: { memberId: string; conversationId: string }) =>
        useChatStream(memberId, conversationId),
      { wrapper: wrapper(qc), initialProps: { memberId: "member-a", conversationId: "conv-a" } }
    );

    await act(async () => {
      void result.current.send("成员 A 的问题");
    });
    // 先让一个 token 真正落进草稿：证明旧流确实活着，后面的「迟到帧」断言才不是真空成立
    await act(async () => {
      manual.push(frame("token", { type: "token", delta: "A 的" }));
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
    expect(result.current.pendingTurn?.draft).toBe("A 的");

    rerender({ memberId: "member-b", conversationId: "conv-a" });

    await waitFor(() => expect(result.current.isStreaming).toBe(false));
    expect(signals).toHaveLength(1);
    expect(signals[0]?.aborted ?? false).toBe(true);
    expect(result.current.pendingTurn).toBeNull();

    // 旧流的迟到帧（含成员 A 的数值与终帧）：既不进草稿，也不失效任何缓存
    await act(async () => {
      manual.push(frame("token", { type: "token", delta: "血糖 13.7" }));
      manual.push(frame("message-complete", { type: "message-complete", message: assistantMessage }));
      manual.close();
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(result.current.pendingTurn).toBeNull();
    expect(result.current.isStreaming).toBe(false);
    expect(result.current.error).toBeNull();
    expect(invalidateSpy).not.toHaveBeenCalled();
  });

  it("切换会话后旧流不触发会话缓存失效", async () => {
    vi.mocked(fetch).mockImplementation(() => Promise.resolve(hangingResponse()));
    const qc = new QueryClient();
    const invalidateSpy = vi.spyOn(qc, "invalidateQueries");
    const { result, rerender } = renderHook(
      ({ memberId, conversationId }: { memberId: string; conversationId: string }) =>
        useChatStream(memberId, conversationId),
      { wrapper: wrapper(qc), initialProps: { memberId: "member-a", conversationId: "conv-a" } }
    );

    await act(async () => {
      void result.current.send("问题 A");
    });
    rerender({ memberId: "member-a", conversationId: "conv-b" });
    await waitFor(() => expect(result.current.isStreaming).toBe(false));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });

    expect(invalidateSpy).not.toHaveBeenCalled();
  });

  it("流式期间把 token 拼进本地草稿，乐观 user 消息同步可见", async () => {
    // 100ms/块的间隙：waitFor（50ms 轮询）能捕捉到中间草稿态，而不是直接看到终态
    vi.mocked(fetch).mockResolvedValue(
      chunkedResponse(
        [
          frame("message-start", { type: "message-start", message_id: "assistant-1" }),
          frame("token", { type: "token", delta: "回答" }),
          frame("token", { type: "token", delta: "正文" }),
          frame("message-complete", { type: "message-complete", message: assistantMessage }),
        ],
        100
      )
    );
    const qc = new QueryClient();
    const { result } = renderHook(() => useChatStream("member-a", "conv-a"), { wrapper: wrapper(qc) });

    let sendPromise!: Promise<void>;
    await act(async () => {
      sendPromise = result.current.send("最近血糖如何？");
    });
    expect(result.current.pendingTurn?.user.content).toBe("最近血糖如何？");
    await waitFor(() => expect(result.current.pendingTurn?.draft).toBe("回答"));
    await waitFor(() => expect(result.current.pendingTurn?.draft).toBe("回答正文"));
    expect(result.current.isStreaming).toBe(true);

    await act(async () => {
      await sendPromise;
    });
    // 流完成后清空本地乐观态，真值来自服务端失效重取
    expect(result.current.pendingTurn).toBeNull();
    expect(result.current.isStreaming).toBe(false);
    expect(result.current.error).toBeNull();
  });

  it("流完成后失效该成员的会话详情与列表（不 setQueryData 拼接消息）", async () => {
    vi.mocked(fetch).mockResolvedValue(new Response(new TextEncoder().encode(fullStreamText)));
    const qc = new QueryClient();
    const invalidateSpy = vi.spyOn(qc, "invalidateQueries");
    const { result } = renderHook(() => useChatStream("member-a", "conv-a"), { wrapper: wrapper(qc) });

    await act(async () => {
      await result.current.send("问题");
    });

    const keys = invalidateSpy.mock.calls.map((call) => JSON.stringify(call[0]?.queryKey));
    expect(keys).toContain(JSON.stringify(["conversation", "member-a", "conv-a"]));
    expect(keys).toContain(JSON.stringify(["conversations", "member-a"]));
    // 绝不动其他成员的缓存
    expect(keys.some((key) => key?.includes("member-b"))).toBe(false);
  });

  it("error 事件把稳定码写进 error 并清空草稿", async () => {
    const text =
      frame("message-start", { type: "message-start", message_id: "assistant-1" }) +
      frame("error", { type: "error", code: "LLM_STREAM_INVALID" });
    vi.mocked(fetch).mockResolvedValue(new Response(new TextEncoder().encode(text)));
    const qc = new QueryClient();
    const { result } = renderHook(() => useChatStream("member-a", "conv-a"), { wrapper: wrapper(qc) });

    await act(async () => {
      await result.current.send("问题");
    });

    expect(result.current.error).toBe("LLM_STREAM_INVALID");
    expect(result.current.isStreaming).toBe(false);
    expect(result.current.pendingTurn).toBeNull();
  });

  it("非 2xx 响应按 ApiError 的 code 报错", async () => {
    vi.mocked(fetch).mockResolvedValue(
      new Response(JSON.stringify({ error: "VALIDATION" }), { status: 400 })
    );
    const qc = new QueryClient();
    const { result } = renderHook(() => useChatStream("member-a", "conv-a"), { wrapper: wrapper(qc) });

    await act(async () => {
      await result.current.send("问题");
    });

    expect(result.current.error).toBe("VALIDATION");
    expect(result.current.pendingTurn).toBeNull();
  });

  it("stop() 中止当前流且不产生错误", async () => {
    vi.mocked(fetch).mockImplementation(() => Promise.resolve(hangingResponse()));
    const qc = new QueryClient();
    const { result } = renderHook(() => useChatStream("member-a", "conv-a"), { wrapper: wrapper(qc) });

    await act(async () => {
      void result.current.send("问题");
    });
    await waitFor(() => expect(result.current.isStreaming).toBe(true));

    act(() => {
      result.current.stop();
    });

    await waitFor(() => expect(result.current.isStreaming).toBe(false));
    expect(result.current.error).toBeNull();
  });

  it("retry() 用最近一次失败内容重发", async () => {
    vi.mocked(fetch)
      .mockResolvedValueOnce(new Response(JSON.stringify({ error: "VALIDATION" }), { status: 400 }))
      .mockResolvedValueOnce(new Response(new TextEncoder().encode(fullStreamText)));
    const qc = new QueryClient();
    const { result } = renderHook(() => useChatStream("member-a", "conv-a"), { wrapper: wrapper(qc) });

    await act(async () => {
      await result.current.send("最近血糖如何？");
    });
    expect(result.current.error).toBe("VALIDATION");

    await act(async () => {
      result.current.retry();
    });
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(result.current.isStreaming).toBe(false));

    expect(result.current.error).toBeNull();
    const secondInit = vi.mocked(fetch).mock.calls[1]?.[1] as RequestInit | undefined;
    expect(JSON.parse(String(secondInit?.body))).toEqual({ content: "最近血糖如何？" });
  });
});
