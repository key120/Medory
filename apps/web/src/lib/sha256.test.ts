import { describe, expect, it } from "vitest";
import { sha256Hex } from "./sha256";

// 与服务端 storage 测试使用同一组已知向量：浏览器与 Worker 必须算出同一个 hash，
// 否则 complete 的服务端重算校验必然失败。
const EMPTY_SHA256 = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";
const ABC_SHA256 = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";

describe("sha256Hex", () => {
  it("空 Blob 得到已知向量", async () => {
    expect(await sha256Hex(new Blob([]))).toBe(EMPTY_SHA256);
  });

  it("\"abc\" 得到已知向量", async () => {
    expect(await sha256Hex(new Blob(["abc"]))).toBe(ABC_SHA256);
  });

  it("输出恒为 64 位小写十六进制", async () => {
    const hex = await sha256Hex(new Blob(["医疗报告内容"]));
    expect(hex).toMatch(/^[0-9a-f]{64}$/);
  });
});
