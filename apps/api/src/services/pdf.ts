import { extractText, getDocumentProxy } from "unpdf";

/** 全篇可用文本总量下限：短封面、扉页、分隔页不应把整份文档判成扫描件 */
const DOCUMENT_TEXT_THRESHOLD = 200;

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

  // 判据按全篇文本总量摊算。逐页全达标（every）会把「首页封面 + 正文若干页」这类
  // 常见体检报告误判为无文本层扫描件 —— 偏差 #1 只授权把真正无文本层的 PDF 置 failed。
  const totalLength = pages.reduce((sum, page) => sum + page.trim().length, 0);
  const sufficient = totalLength > DOCUMENT_TEXT_THRESHOLD;

  return { totalPages: result.totalPages, content, sufficient };
}
