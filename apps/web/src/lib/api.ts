export class ApiError extends Error {
  constructor(public status: number, public code: string) {
    super(`API ${status} ${code}`);
  }
}

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(path, {
    method,
    credentials: "include", // 同域 httpOnly Cookie 随请求带上
    headers: body !== undefined ? { "content-type": "application/json" } : undefined,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) {
    let code = `HTTP_${res.status}`;
    try {
      const j = (await res.json()) as { error?: string };
      if (j.error) code = j.error;
    } catch {
      /* 非 JSON 错误体，用默认 code */
    }
    throw new ApiError(res.status, code);
  }
  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}

export const api = {
  get: <T>(path: string) => request<T>("GET", path),
  post: <T>(path: string, body?: unknown) => request<T>("POST", path, body),
  patch: <T>(path: string, body?: unknown) => request<T>("PATCH", path, body),
  del: <T>(path: string) => request<T>("DELETE", path),
  /**
   * POST 后取二进制响应体（如批量下载返回的 zip）。与 request() 同样的同域凭证
   * 语义，但不解析 JSON——非 2xx 仍按 ApiError 抛出（此处错误体是普通 JSON，
   * 不是我们要的 blob，故只带稳定 HTTP_<码>，不去读体避免污染下载流程）。
   */
  async postForBlob(path: string, body: unknown): Promise<Blob> {
    const res = await fetch(path, {
      method: "POST",
      credentials: "include", // 同域 httpOnly Cookie 随请求带上
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    if (!res.ok) throw new ApiError(res.status, `HTTP_${res.status}`);
    return res.blob();
  },
};

/**
 * 流式请求辅助（SSE over fetch）：与 request() 同样的同域凭证语义，但返回原始
 * Response 交给调用方的 ReadableStream reader 消费。聊天端点是 POST + SSE，
 * 不能用 EventSource。非 2xx 一律按 ApiError 抛出——错误路径返回的是普通
 * JSON `{ error: code }` 而不是事件流，必须先过这道门再开始读流。
 */
export async function streamRequest(path: string, body: unknown, signal?: AbortSignal): Promise<Response> {
  const res = await fetch(path, {
    method: "POST",
    credentials: "include", // 同域 httpOnly Cookie 随请求带上
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    signal,
  });
  if (!res.ok) {
    let code = `HTTP_${res.status}`;
    try {
      const j = (await res.json()) as { error?: string };
      if (j.error) code = j.error;
    } catch {
      /* 非 JSON 错误体，用默认 code */
    }
    throw new ApiError(res.status, code);
  }
  return res;
}
