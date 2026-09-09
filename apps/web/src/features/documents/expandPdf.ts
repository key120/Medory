import { MAX_FILE_BYTES } from "@medory/shared";

export interface PdfExpandFailure {
  fileName: string;
  reason: string;
}

export interface ExpandResult {
  files: File[];
  failures: PdfExpandFailure[];
}

// 与服务端 pdf.ts 的 DOCUMENT_TEXT_THRESHOLD 对齐：全篇可用文本 > 200 视为文字版。
const PDF_TEXT_THRESHOLD = 200;
const RENDER_SCALE = 2; // ≈144 DPI，体检表格文字清晰可读
const JPEG_QUALITY = 0.85;

function isPdf(file: File): boolean {
  return file.type === "application/pdf" || /\.pdf$/i.test(file.name);
}

// pdfjs 只在真的遇到 PDF 时才加载，且全模块只加载一次；worker 用 ?url 设 workerSrc。
let pdfjsPromise: Promise<typeof import("pdfjs-dist")> | null = null;
async function loadPdfjs() {
  if (!pdfjsPromise) {
    pdfjsPromise = (async () => {
      const pdfjs = await import("pdfjs-dist");
      const { default: workerUrl } = await import("pdfjs-dist/build/pdf.worker.min.mjs?url");
      pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;
      return pdfjs;
    })().catch((error) => {
      // 失败不缓存被拒 promise，允许下次重试，避免一次瞬时 import 失败毒化整个会话
      pdfjsPromise = null;
      throw error;
    });
  }
  return pdfjsPromise;
}

/**
 * 处理单份已打开的 PDF：
 * - 文本累计 > 阈值 ⇒ 文字版，返回 [原文件]（原样上传，走服务端文本路径）。
 * - 否则图片型，逐页渲染成 jpeg File。任一页失败即抛错（调用方记入 failures，不返回半份）。
 */
async function expandOnePdf(
  doc: Awaited<ReturnType<Awaited<ReturnType<typeof loadPdfjs>>["getDocument"]>["promise"]>,
  file: File,
): Promise<File[]> {
  let textLen = 0;
  for (let n = 1; n <= doc.numPages; n += 1) {
    const page = await doc.getPage(n);
    const tc = await page.getTextContent();
    // pdfjs v6 的 items 是 (TextItem | TextMarkedContent)[]，后者无 str；按可选 str 收窄，
    // 缺 str 的标记项在运行时落进 0 分支，行为与逐项累加可用文本长度一致。
    textLen += (tc.items as Array<{ str?: string }>).reduce(
      (sum: number, item: { str?: string }) =>
        sum + (typeof item.str === "string" ? item.str.trim().length : 0),
      0,
    );
    if (textLen > PDF_TEXT_THRESHOLD) return [file]; // 文字版：早停，原样上传
  }

  const base = file.name.replace(/\.pdf$/i, "");
  const pages: File[] = [];
  for (let n = 1; n <= doc.numPages; n += 1) {
    const page = await doc.getPage(n);
    const viewport = page.getViewport({ scale: RENDER_SCALE });
    const canvas = document.createElement("canvas");
    canvas.width = viewport.width;
    canvas.height = viewport.height;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("无法创建画布上下文");
    // pdfjs v6 的 RenderParameters 要求 canvas（canvasContext 变为可选），传入本页画布。
    await page.render({ canvas, canvasContext: ctx, viewport }).promise;
    const blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, "image/jpeg", JPEG_QUALITY),
    );
    if (!blob) throw new Error(`第 ${n} 页渲染失败`);
    // 高清渲染后的 jpeg 可能反超单文件上限；超限即视为该页失败，整份落入 failures，
    // 而不是把一份必被 presign 拒收的文件送进上传队列。
    if (blob.size > MAX_FILE_BYTES) {
      throw new Error(`第 ${n} 页渲染后体积超过 ${MAX_FILE_BYTES / (1024 * 1024)}MB`);
    }
    pages.push(new File([blob], `${base} · 第${n}页.jpg`, { type: "image/jpeg" }));
  }
  return pages;
}

/**
 * 展开选中的文件：非 PDF / 文字版 PDF 原样进 files；图片型 PDF 逐页转 jpeg 进 files；
 * pdf.js 打不开的 PDF 回退原样上传；某页渲染失败则该 PDF 整份进 failures。保持输入顺序。
 */
export async function expandPdfFiles(files: File[]): Promise<ExpandResult> {
  const out: File[] = [];
  const failures: PdfExpandFailure[] = [];
  let pdfjs: Awaited<ReturnType<typeof loadPdfjs>> | null = null;

  for (const file of files) {
    if (!isPdf(file)) {
      out.push(file);
      continue;
    }
    if (!pdfjs) {
      try {
        pdfjs = await loadPdfjs();
      } catch {
        out.push(file); // pdfjs 加载失败 ⇒ 回退原样上传
        continue;
      }
    }
    let doc: Awaited<ReturnType<typeof pdfjs.getDocument>["promise"]>;
    try {
      const data = new Uint8Array(await file.arrayBuffer());
      doc = await pdfjs.getDocument({ data }).promise;
    } catch {
      out.push(file); // 打不开 ⇒ 回退原样上传，交服务端判定
      continue;
    }
    try {
      out.push(...(await expandOnePdf(doc, file)));
    } catch (error) {
      failures.push({
        fileName: file.name,
        reason: error instanceof Error ? error.message : "PDF 转换失败",
      });
    }
  }

  return { files: out, failures };
}
