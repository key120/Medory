import { describe, expect, it } from "vitest";
import { ORIGINAL_CHECKSUM_HEADER, sha256HexToChecksumBase64 } from "./upload-protocol";

describe("sha256HexToChecksumBase64", () => {
  it("空串命中已知向量（SHA-256('') 的 base64）", () => {
    expect(sha256HexToChecksumBase64("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855")).toBe(
      "47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMpJWZG3hSuFU="
    );
  });

  it('"abc" 命中已知向量', () => {
    expect(sha256HexToChecksumBase64("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad")).toBe(
      "ungWv48Bz+pBQUDeXa4iI7ADYaOWF3qctBD/YfIAFa0="
    );
  });

  it("输入 hex 之外的形态抛错（长度/字符集校验，fail closed）", () => {
    expect(() => sha256HexToChecksumBase64("xyz")).toThrow();
    expect(() => sha256HexToChecksumBase64("ABC")).toThrow(); // 大写不接受
    expect(() => sha256HexToChecksumBase64("0".repeat(63))).toThrow();
    expect(() => sha256HexToChecksumBase64("g".repeat(64))).toThrow();
  });
});

describe("ORIGINAL_CHECKSUM_HEADER", () => {
  it("与 S3 API 的 x-amz-checksum-sha256 一致（R2 支持的校验头名）", () => {
    expect(ORIGINAL_CHECKSUM_HEADER).toBe("x-amz-checksum-sha256");
  });
});
