import { chatStreamEventSchema } from "@medory/shared";
import type { ChatStreamEvent } from "@medory/shared";
import { streamRequest } from "@/lib/api";

/**
 * 前端侧稳定错误码（进 UI 展示层）：畸形 SSE 帧一律折叠为 STREAM_INVALID，
 * 与后端 LLM_STREAM_INVALID 的「绝不外泄原始异常」口径一致。
 */
export class ChatStreamError extends Error {
  constructor(public code: string) {
    super(`CHAT_STREAM_${code}`);
    this.name = "ChatStreamError";
  }
}

/** 发起一轮流式问答：POST SSE 端点，凭证语义与普通 JSON 请求一致。 */
export function sendChatStream(
  memberId: string,
  conversationId: string,
  body: { content: string },
  signal?: AbortSignal
): Promise<Response> {
  return streamRequest(
    `/api/members/${memberId}/conversations/${conversationId}/messages`,
    body,
    signal
  );
}

/** readWithAbort 内部的控制流信号：仅表示「signal 已中止」，不是协议错误。 */
class StreamAborted extends Error {
  constructor() {
    super("aborted");
    this.name = "StreamAborted";
  }
}

/**
 * read 与 abort 竞速：真实 fetch 中止时 read 会以 AbortError 拒绝，但测试或
 * 某些 polyfill 的 body 流不与 signal 联动——显式竞速保证 abort 总能立刻收束。
 */
function readWithAbort(
  read: Promise<ReadableStreamReadResult<Uint8Array>>,
  signal: AbortSignal
): Promise<ReadableStreamReadResult<Uint8Array>> {
  if (signal.aborted) return Promise.reject(new StreamAborted());
  return new Promise((resolve, reject) => {
    const onAbort = () => reject(new StreamAborted());
    signal.addEventListener("abort", onAbort, { once: true });
    read.then(
      (result) => {
        signal.removeEventListener("abort", onAbort);
        resolve(result);
      },
      (err) => {
        signal.removeEventListener("abort", onAbort);
        reject(err);
      }
    );
  });
}

/**
 * 解析聊天 SSE 流。契约：
 * - 按「空行」切 frame（服务端 Hono streamSSE 以 \n\n 分隔；不处理 \r\n，协议自有）；
 * - TextDecoder 以 { stream: true } 增量解码，跨 chunk 的多字节字符不会损坏；
 * - 每个 frame 取 data 行拼 JSON，经 chatStreamEventSchema 校验，畸形（坏 JSON /
 *   schema 不过 / 有 event 行无 data 行）抛 ChatStreamError("STREAM_INVALID")；
 * - 注释/心跳帧（全部以 ":" 开头）按 SSE 规范忽略；
 * - signal 中止属于正常收束：返回已收集的事件，绝不当作畸形抛错。
 *
 * 返回全部事件数组（onEvent 逐条回调之外再给一份完整清单，方便调用方事后检索
 * error/complete 事件，避免闭包窄化问题）。
 */
export async function parseChatSse(
  response: Response,
  onEvent: (event: ChatStreamEvent) => void,
  signal?: AbortSignal
): Promise<ChatStreamEvent[]> {
  if (!response.body) throw new ChatStreamError("STREAM_INVALID");
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  const events: ChatStreamEvent[] = [];

  const handleFrame = (frame: string) => {
    const lines = frame.split("\n");
    const meaningful = lines.filter((line) => line !== "" && !line.startsWith(":"));
    if (meaningful.length === 0) return; // 纯注释/心跳帧
    const data = lines
      .filter((line) => line.startsWith("data:"))
      .map((line) => (line.startsWith("data: ") ? line.slice(6) : line.slice(5)))
      .join("\n");
    if (!data) throw new ChatStreamError("STREAM_INVALID");
    let payload: unknown;
    try {
      payload = JSON.parse(data);
    } catch {
      throw new ChatStreamError("STREAM_INVALID");
    }
    const parsed = chatStreamEventSchema.safeParse(payload);
    if (!parsed.success) throw new ChatStreamError("STREAM_INVALID");
    events.push(parsed.data);
    onEvent(parsed.data);
  };

  try {
    while (true) {
      if (signal?.aborted) break;
      let result: ReadableStreamReadResult<Uint8Array>;
      try {
        result = signal ? await readWithAbort(reader.read(), signal) : await reader.read();
      } catch (err) {
        if (signal?.aborted) break; // 中止 = 正常收束
        throw err;
      }
      if (result.done) break;
      buffer += decoder.decode(result.value, { stream: true });
      let boundary = buffer.indexOf("\n\n");
      while (boundary !== -1) {
        const frame = buffer.slice(0, boundary);
        buffer = buffer.slice(boundary + 2);
        handleFrame(frame);
        boundary = buffer.indexOf("\n\n");
      }
    }
  } finally {
    try {
      reader.releaseLock();
    } catch {
      /* 流已被取消/释放 */
    }
  }
  return events;
}
