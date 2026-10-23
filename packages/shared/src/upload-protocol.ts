// 原件直传的内容校验协议（P1 修复：校验通过后原件不可被同一 presigned PUT 覆盖）。
//
// 背景：presigned PUT URL 只签 Content-Type，不约束内容；URL 在有效期内可复用，
// complete 校验通过后仍可用同一 URL 覆盖原件，consumer 读到的是未校验的新内容。
// 修法是把声明 sha256 纳入签名：R2 S3 PutObject 支持 x-amz-checksum-sha256（值为
// 32 字节 SHA-256 的标准 Base64），内容与值不符时 R2 拒绝写入（BadDigest）。
// ⇒ URL 仍可重复使用，但**只能提交同一份字节**；换内容重传会被边缘拒绝。

/** S3 API/R2 支持的对象校验头。签名（allHeaders）与浏览器直传两侧都必须带同一个值。 */
export const ORIGINAL_CHECKSUM_HEADER = "x-amz-checksum-sha256";

/**
 * presign 声明的 64 位小写 hex sha256 → 校验头用的 Base64。
 * 输入必须先过 presignRequestSchema（/^[0-9a-f]{64}$/），这里仍做同型校验、
 * 不合法直接抛错：宁可失败，也不把一个非法校验值签进 URL。
 */
export function sha256HexToChecksumBase64(sha256Hex: string): string {
  if (!/^[0-9a-f]{64}$/.test(sha256Hex)) {
    throw new Error("INVALID_SHA256_HEX");
  }
  const bytes = new Uint8Array(32);
  for (let i = 0; i < 32; i += 1) {
    bytes[i] = parseInt(sha256Hex.slice(i * 2, i * 2 + 2), 16);
  }
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}
