import { extractText, getDocumentProxy } from "unpdf";

export interface PdfTextResult {
  totalPages: number;
  content: string;
  sufficient: boolean;
}

export async function extractPdfText(bytes: ArrayBuffer): Promise<PdfTextResult> {
  const pdf = await getDocumentProxy(new Uint8Array(bytes));
  const result = await extractText(pdf, { mergePages: false });
  const pages = Array.isArray(result.text) ? result.text : [result.text];
  const content = pages.map((page, index) => `## 第 ${index + 1} 页\n\n${page.trim()}`).join("\n\n");
  const sufficient = pages.length > 0 && pages.every((page) => page.trim().length > 200);
  return { totalPages: result.totalPages, content, sufficient };
}
