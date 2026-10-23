import type { MiddlewareHandler } from "hono";
import type { AppEnv } from "../types";

/**
 * 安全响应头（2026-10-23 补齐，此前 API 响应 0 个安全头）。
 *
 * 位置刻意义：`_headers` 只作用于静态资源、不作用 Worker 生成的响应（官方文档明确，
 * 而 /api/* 走 run_worker_first 进 Hono），所以 API 侧安全头必须由中间件提供。
 *
 * 做法：`await next()` 之后对已生成的响应补头，且对已有同名头的响应（如 thumb 端点
 * 自己设的 `private, max-age=86400`）**不覆盖**——缩略图是可缓存展示旁路，no-store
 * 只补到没显式声明缓存的 API 响应上（健康数据默认不进浏览器缓存）。
 */
export const API_SECURITY_HEADERS: Record<string, string> = {
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Referrer-Policy": "strict-origin-when-cross-origin",
  "Permissions-Policy": "camera=(), microphone=(), geolocation=(), payment=()",
  /**
   * CSP（强制生效）。基于已核实的资源加载路径收紧：
   * - `script-src 'self'`：Vite 产物 + index.html，全站唯一的 <script> 来源。
   * - `style-src 'unsafe-inline'`：React 内联 style（输入框自动增高、tailwind 动态类）必需。
   * - R2 目录：浏览器直传 PUT（xhr → connect-src）+ `/file`/`/thumb` 302 后加载原件
   *   （img/media/frame 都要放行，PDF 预览 iframe 跟随 302 落到 r2 域）。
   * - `worker-src 'self' blob:`：heic2any 在模块顶层 new Worker(blob: URL)。
   * - `blob:`：批量下载的 object URL 触发保存。
   */
  "Content-Security-Policy": [
    "default-src 'self'",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob: https://6d91883f86c7acfaabcb1890b73e3d8d.r2.cloudflarestorage.com",
    "media-src 'self' blob: https://6d91883f86c7acfaabcb1890b73e3d8d.r2.cloudflarestorage.com",
    "frame-src 'self' https://6d91883f86c7acfaabcb1890b73e3d8d.r2.cloudflarestorage.com",
    "connect-src 'self' https://6d91883f86c7acfaabcb1890b73e3d8d.r2.cloudflarestorage.com",
    "worker-src 'self' blob:",
    "object-src 'none'",
  ].join("; "),
};

export function securityHeaders(): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    await next();
    const headers = c.res.headers;
    for (const [name, value] of Object.entries(API_SECURITY_HEADERS)) {
      if (!headers.has(name)) headers.set(name, value);
    }
    // 健康数据默认不进浏览器缓存；已显式声明缓存头（缩略图 private）的响应不覆盖。
    if (!headers.has("cache-control")) {
      headers.set("cache-control", "no-store");
    }
  };
}