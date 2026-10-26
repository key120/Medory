import { AwsClient } from "aws4fetch";
import { ORIGINAL_CHECKSUM_HEADER } from "@medory/shared";
import type { Env } from "../types";

/**
 * presigned PUT 有效期（秒）。取 10 分钟：足够 `MAX_FILE_BYTES`（现为 10MB）在慢网络下
 * 传完，又不给签名过长的可用窗口。
 * 注意：aws4fetch 若不显式设置 X-Amz-Expires，会静默默认 86400（24 小时）。
 */
export const PRESIGN_EXPIRES_SECONDS = 600;

const MIME_EXTENSIONS: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "image/heic": "heic",
  "application/pdf": "pdf",
};

export function extensionForMime(mime: string): string {
  return MIME_EXTENSIONS[mime] ?? "bin";
}

/**
 * 组装 R2 对象键（规格 3.1 documents.r2_key）。
 * userId / memberId 只能来自服务端可信上下文（c.get("userId") / c.get("memberId")），
 * 绝不接受客户端传入 —— 对象键把成员边界烧进了存储路径。
 */
export function buildR2Key(
  userId: string,
  memberId: string,
  documentId: string,
  mimeType: string
): string {
  return `users/${userId}/members/${memberId}/${documentId}.${extensionForMime(mimeType)}`;
}

/**
 * 缩略图对象的 MIME（客户端 canvas 编码、presigned PUT 签名、取图端点回源三处必须一致）。
 *
 * 用 JPEG 而非 WebP：Safari / WebKit 全系**没有 canvas WebP 编码器**（toBlob 会静默退化成 PNG），
 * 客户端根本产不出 WebP 缩略图。详见 apps/web/src/features/documents/makeThumbnail.ts 的说明。
 */
export const THUMBNAIL_MIME = "image/jpeg";

/**
 * 迁移期旧格式缩略图（WebP）的 MIME。与 buildLegacyThumbKey 配套，只用于回源存量对象。
 */
export const LEGACY_THUMBNAIL_MIME = "image/webp";

/**
 * 缩略图对象键：与原件同前缀、同 documentId，仅后缀不同（`.thumb.jpg`）。
 * 只有图片类文档才有缩略图。同样把成员边界烧进存储路径，key 只能来自服务端可信上下文，
 * 绝不接受客户端传入。落在成员前缀下 ⇒ 删成员的 deleteByPrefix 天然连它一起清。
 */
export function buildThumbKey(userId: string, memberId: string, documentId: string): string {
  return `users/${userId}/members/${memberId}/${documentId}.thumb.jpg`;
}

/**
 * **迁移期**的旧格式缩略图键（`.thumb.webp`）。
 *
 * 缩略图曾用 WebP，2026-10-26 因 Safari/WebKit 无 canvas WebP 编码器改为 JPEG。
 * 线上仍存着存量 WebP 对象：取图端点要能回源它们（否则存量用户的卡片退回拉 4MB 原件），
 * 删除链路也要连它们一起清（否则留孤儿对象）。
 * 旧对象不需要主动迁移——它会随文档删除或被新上传的 JPEG 缩略图取代（键不同，两者可并存，
 * 取图时新格式优先）。
 */
export function buildLegacyThumbKey(userId: string, memberId: string, documentId: string): string {
  return `users/${userId}/members/${memberId}/${documentId}.thumb.webp`;
}

function r2Client(env: Env): AwsClient {
  return new AwsClient({
    accessKeyId: env.R2_ACCESS_KEY_ID,
    secretAccessKey: env.R2_SECRET_ACCESS_KEY,
    service: "s3",  // R2 忽略，但 SigV4 需要
    region: "auto", // R2 忽略，但 SigV4 需要
  });
}

/**
 * 为浏览器直传签发 presigned PUT URL（规格 4.1 步骤 2）。
 *
 * 三个必须记住的坑：
 * 1) `allHeaders: true` 是把 content-type 纳入签名的前提。aws4fetch 默认把
 *    content-type 当作 UNSIGNABLE_HEADER 丢掉，导致 R2 完全不校验上传类型
 *    （Cloudflare 官方示例在这点上是错的）。
 * 2) X-Amz-Expires 必须显式设置，否则默认 24 小时。
 * 3) 原件必须把内容也绑进签名（P1 修复）：checksumBase64 存在时随请求头传入
 *    x-amz-checksum-sha256（R2 支持），R2 在写入时核对内容摘要，不符拒绝 ⇒
 *    同一 URL 有效期内只能提交同一份字节，complete 校验通过后无法覆盖原件。
 *    缩略图是可再生的展示旁路，不传 checksum（调用方保证）。
 */
export async function presignPut(
  env: Env,
  key: string,
  contentType: string,
  checksumBase64?: string
): Promise<string> {
  const url = new URL(
    `https://${env.R2_ACCOUNT_ID}.r2.cloudflarestorage.com/${env.R2_BUCKET_NAME}/${key}`
  );
  url.searchParams.set("X-Amz-Expires", String(PRESIGN_EXPIRES_SECONDS));

  const headers: Record<string, string> = { "Content-Type": contentType };
  if (checksumBase64 !== undefined) {
    headers[ORIGINAL_CHECKSUM_HEADER] = checksumBase64;
  }

  const signed = await r2Client(env).sign(
    new Request(url, { method: "PUT", headers }),
    { aws: { signQuery: true, allHeaders: true } }
  );
  return signed.url.toString();
}

/**
 * 为原件预览/下载签发 presigned GET URL（规格 7 的 `/file` 端点 302 到它）。
 * GET 不需要绑定 content-type，故不传 allHeaders。
 * 浏览器以 <img src> / <iframe src> 直接加载不触发 CORS 预检；
 * 若将来改用 fetch() 读取，需要给 R2 桶的 CORS 追加 GET 方法。
 */
export async function presignGet(env: Env, key: string): Promise<string> {
  const url = new URL(
    `https://${env.R2_ACCOUNT_ID}.r2.cloudflarestorage.com/${env.R2_BUCKET_NAME}/${key}`
  );
  url.searchParams.set("X-Amz-Expires", String(PRESIGN_EXPIRES_SECONDS));

  const signed = await r2Client(env).sign(new Request(url, { method: "GET" }), {
    aws: { signQuery: true },
  });
  return signed.url.toString();
}

/** SHA-256 → 64 位小写 hex。用于 complete 阶段服务端重算校验（规格 4.1 步骤 4 防伪造）。 */
export async function computeSha256Hex(bytes: ArrayBuffer): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

/**
 * 删除某前缀下的全部对象，返回删除数量。
 * 用于删除成员（清空该成员整个前缀）与删除单个文档。
 * R2 list 单次上限 1000，必须按 cursor 翻页，否则大档案会残留孤儿对象。
 */
export async function deleteByPrefix(env: Env, prefix: string): Promise<number> {
  let deleted = 0;
  let cursor: string | undefined;

  do {
    const listed = await env.BUCKET.list({ prefix, cursor, limit: 1000 });
    const keys = listed.objects.map((o) => o.key);
    if (keys.length > 0) {
      await env.BUCKET.delete(keys);
      deleted += keys.length;
    }
    cursor = listed.truncated ? listed.cursor : undefined;
  } while (cursor);

  return deleted;
}
