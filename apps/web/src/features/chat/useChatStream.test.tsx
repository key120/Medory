import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createElement, type ReactNode } from "react";
import type { Message } from "@medory/shared";
import { useChatStream } from "./useChatStream";
import { ChatStreamProvider } from "./ChatStreamProvider";

// 流引擎已上移到 ChatStreamProvider（挂在 AppShell 之上、不随切页/切会话/切成员卸载）；
// useChatStream 是按成员+会话作用域的 consumer。这批用例验证：核心流式/失效/错误/停止/重试
// 语义不变，且**切走不再中止流**、进行中的流只在其归属会话的 consumer 上可见（宁可丢弃不可串档）。

function wrapper(queryClient: QueryClient) {
  return ({ children }: { children: ReactNode }) =>
    createElement(QueryClientProvider, { client: queryClient }, createElement(ChatStreamProvider, null, children));
}

const assistantMessage: Message = {
  id: "assistant-1",
  conversation_id: "conv-a",
  member_id: "member-a",
  role: "assistant",
  content: "回答正文",
  citations: [],
  model: "uiuihao",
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

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
// __TEST_HELPERS__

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
            /* 已被取消/释放 */
          }
        }
      }, delayMs);
    },
  });
  return new Response(stream);
}

function hangingResponse(): Response {
  return new Response(new ReadableStream<Uint8Array>({ start() {} }));
}

/** 手动可控的流：测试自己决定每一段何时到达。 */
function manualResponse(): { response: Response; push: (text: string) => void; close: () => void } {
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  const stream = new ReadableStream<Uint8Array>({ start(c) { controller = c; } });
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
// __TESTS__

describe("useChatStream（流引擎 + 作用域 consumer）", () => {
  it("流式期间把 token 拼进本地草稿，乐观 user 消息同步可见；完成后清空本地态", async () => {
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
    expect(result.current.pendingTurn).toBeNull();
    expect(result.current.isStreaming).toBe(false);
    expect(result.current.error).toBeNull();
  });

  it("流完成后失效该成员的会话详情与列表（不 setQueryData 拼接），且不碰其他成员", async () => {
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
    expect(keys.some((key) => key?.includes("member-b"))).toBe(false);
  });
  // __TESTS_MORE__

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
    vi.mocked(fetch).mockResolvedValue(new Response(JSON.stringify({ error: "VALIDATION" }), { status: 400 }));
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
  // __TESTS_MORE2__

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

  it("切走（consumer 换到别的会话）不中止进行中的流：signal 不被 abort，旧会话仍流式完成并失效自身缓存", async () => {
    const manual = manualResponse();
    let capturedSignal: AbortSignal | undefined;
    vi.mocked(fetch).mockImplementation((_input, init) => {
      capturedSignal = init?.signal ?? undefined;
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
      void result.current.send("问题 A");
    });
    // 先落一个 token，证明流确实活着（后面「未中止」断言才不是真空成立）
    await act(async () => {
      manual.push(frame("token", { type: "token", delta: "回答" }));
      await sleep(10);
    });
    expect(result.current.pendingTurn?.draft).toBe("回答");

    // 模拟切到别的会话：consumer 换 id（Provider 不卸载，流继续）
    rerender({ memberId: "member-a", conversationId: "conv-b" });
    // 关键：被动切走绝不中止流
    expect(capturedSignal?.aborted ?? false).toBe(false);
    // 当前视图是 conv-b，看不到 conv-a 的进行中草稿（作用域隔离）
    expect(result.current.pendingTurn).toBeNull();
    expect(result.current.isStreaming).toBe(false);

    // conv-a 的流继续完成 → 失效 conv-a 自己的缓存（切回来能看到真值）
    await act(async () => {
      manual.push(frame("message-complete", { type: "message-complete", message: assistantMessage }));
      manual.close();
      await sleep(20);
    });
    const keys = invalidateSpy.mock.calls.map((call) => JSON.stringify(call[0]?.queryKey));
    expect(keys).toContain(JSON.stringify(["conversation", "member-a", "conv-a"]));

    // 切回 conv-a：草稿/流式态应能重新可见（此处流已完成，pendingTurn 已清）
    rerender({ memberId: "member-a", conversationId: "conv-a" });
    expect(capturedSignal?.aborted ?? false).toBe(false);
  });
  // __TESTS_MORE3__

  it("进行中的流只在其归属会话可见：切到另一成员看不到它的草稿，切回原会话又恢复（宁可丢弃不可串档）", async () => {
    vi.mocked(fetch).mockImplementation(() => Promise.resolve(hangingResponse()));
    const qc = new QueryClient();
    const { result, rerender } = renderHook(
      ({ memberId, conversationId }: { memberId: string; conversationId: string }) =>
        useChatStream(memberId, conversationId),
      { wrapper: wrapper(qc), initialProps: { memberId: "member-a", conversationId: "conv-a" } }
    );

    await act(async () => {
      void result.current.send("成员 A 的问题");
    });
    await waitFor(() => expect(result.current.pendingTurn?.user.content).toBe("成员 A 的问题"));

    // 切到成员 B：看不到成员 A 的进行中轮次
    rerender({ memberId: "member-b", conversationId: "conv-a" });
    expect(result.current.pendingTurn).toBeNull();
    expect(result.current.isStreaming).toBe(false);

    // 切回成员 A 原会话：进行中的草稿重新可见（流未中止，切回即恢复）
    rerender({ memberId: "member-a", conversationId: "conv-a" });
    expect(result.current.pendingTurn?.user.content).toBe("成员 A 的问题");
    expect(result.current.isStreaming).toBe(true);
  });

  it("在别处主动发起新一轮 send 会中止旧流（单流约束）", async () => {
    const signals: Array<AbortSignal | undefined> = [];
    vi.mocked(fetch).mockImplementation((_input, init) => {
      signals.push(init?.signal ?? undefined);
      return Promise.resolve(hangingResponse());
    });
    const qc = new QueryClient();
    const { result, rerender } = renderHook(
      ({ memberId, conversationId }: { memberId: string; conversationId: string }) =>
        useChatStream(memberId, conversationId),
      { wrapper: wrapper(qc), initialProps: { memberId: "member-a", conversationId: "conv-a" } }
    );

    await act(async () => {
      void result.current.send("A 的问题");
    });
    rerender({ memberId: "member-a", conversationId: "conv-b" });
    await act(async () => {
      void result.current.send("B 的问题");
    });

    expect(signals).toHaveLength(2);
    expect(signals[0]?.aborted ?? false).toBe(true);
    expect(signals[1]?.aborted ?? false).toBe(false);
  });
});


