/**
 * 浏览器端 SHA-256（十六进制小写）。必须与 Worker 侧 computeSha256Hex 逐字节一致：
 * presign 提交的 hash 会被 complete 用 R2 实际字节重算校验，不一致即拒绝上传。
 * 注意要对**实际上传的 Blob** 求值（HEIC 转码后的那份），不是原始 File。
 */
export async function sha256Hex(blob: Blob): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", await blob.arrayBuffer());
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}
