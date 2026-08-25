import { describe, expect, it } from "vitest";
import { extractPdfText } from "../../src/services/pdf";

// PDF fixtures are intentionally pure ASCII, so Vite's ?raw UTF-8 import round-trips
// their bytes exactly in the workerd test pool.
// @ts-expect-error Vite raw asset import
import textPdfRaw from "../fixtures/text.pdf?raw";
// @ts-expect-error Vite raw asset import
import scannedPdfRaw from "../fixtures/scanned.pdf?raw";
// @ts-expect-error Vite raw asset import
import coverPagePdfRaw from "../fixtures/cover-page.pdf?raw";

function bytesOf(raw: string): ArrayBuffer {
  return new TextEncoder().encode(raw).buffer;
}

describe("extractPdfText", () => {
  it("有足够文本层时 merge 为 Markdown 可用文本", async () => {
    const result = await extractPdfText(bytesOf(textPdfRaw as string));

    expect(result.totalPages).toBe(2);
    expect(result.content.length).toBeGreaterThan(400);
    expect(result.content).toContain("## 第 1 页");
    expect(result.content).toContain("## 第 2 页");
    expect(result.sufficient).toBe(true);
  });

  it("无文本层扫描件被判为不支持", async () => {
    const result = await extractPdfText(bytesOf(scannedPdfRaw as string));

    expect(result.totalPages).toBe(1);
    expect(result.content).toContain("## 第 1 页");
    expect(result.sufficient).toBe(false);
  });

  it("首页是短封面但全文文本充足时仍判为有文本层", async () => {
    // 偏差 #1 只授权把「无文本层」置 failed，不授权把首页封面短的可用文档误判为扫描件。
    const result = await extractPdfText(bytesOf(coverPagePdfRaw as string));

    expect(result.totalPages).toBe(2);
    // 用例前提：首页必须真的低于单页阈值，否则测不到「逐页全达标」这条判据的漏洞
    const coverPage = result.content.split("## 第 2 页")[0];
    expect(coverPage.replace("## 第 1 页", "").trim().length).toBeLessThan(200);

    expect(result.sufficient).toBe(true);
  });
});
