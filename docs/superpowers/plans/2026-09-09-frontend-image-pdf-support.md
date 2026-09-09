# 前端图片型 PDF 转图片上传 实现计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 上传时前端把无文本层的图片型 PDF 逐页渲染成 JPEG，走现有图片 vision 链路，让这类报告可被解析——服务端零改动。

**Architecture:** 新增纯前端模块 `expandPdf.ts`（懒加载 `pdfjs-dist`）：检测 PDF 有无文本层，文字版原样放行、图片型逐页渲染成图片 File。`UploadDropzone` 在既有 `screenFiles` 预筛之后调用它、把转换失败并入错误列表，再把展开后的文件交给现有上传队列。`useUploadQueue` 去掉入队处的批量上限校验（展开后页数可 >20，上限只在 `UploadDropzone` 对选中文件数把守）。

**Tech Stack:** React 18 + Vite 5、TypeScript、`pdfjs-dist`（新增，懒加载）、vitest + Testing Library（jsdom）。

## Global Constraints

- 依赖限制：`apps/web` 通过 `pnpm --filter @medory/web add` 新增 `pdfjs-dist`；`pdfjs-dist` 必须**懒加载**（`await import`），不进首屏 bundle（照 heic2any 先例）。若 `pnpm install --frozen-lockfile` 报 `ERR_PNPM_IGNORED_BUILDS`，把 `pdfjs-dist` 登记进 `pnpm-workspace.yaml` 的 `allowBuilds`（现有仅 `esbuild`/`workerd`）。
- 服务端零改动：不动 `apps/api`、迁移、`wrangler.toml`、隔离逻辑。
- 不放宽单文件 `MAX_FILE_BYTES=10MB` 上限。
- 文本检测阈值 `200` 必须与服务端 [pdf.ts](../../../apps/api/src/services/pdf.ts) 的 `DOCUMENT_TEXT_THRESHOLD` 一致。
- 页图命名固定为 `${原名去 .pdf} · 第N页.jpg`（中文「第N页」，`·` 两侧各一个空格），`type = "image/jpeg"`。
- 批量上限 `MAX_FILES_PER_BATCH=20` 只对**用户选中的文件数**判定；单个图片型 PDF 展开出的页数不计入。
- 门禁：每个 Task 结束 `pnpm --filter @medory/web test <改动的测试文件>` 通过；全部完成后 `pnpm run verify` exit 0。
- 提交 trailer：`Co-Authored-By: Claude Opus 4.8 (1M context) <noreply@anthropic.com>`。

---

### Task 1: `expandPdf.ts` —— PDF 展开模块

**Files:**
- Create: `apps/web/src/features/documents/expandPdf.ts`
- Test: `apps/web/src/features/documents/expandPdf.test.ts`
- Modify: `apps/web/package.json`（新增 `pdfjs-dist` 依赖）；必要时 `pnpm-workspace.yaml`

**Interfaces:**
- Produces（Task 3 依赖）：
  - `interface PdfExpandFailure { fileName: string; reason: string }`
  - `interface ExpandResult { files: File[]; failures: PdfExpandFailure[] }`
  - `function expandPdfFiles(files: File[]): Promise<ExpandResult>` —— 非 PDF 与文字版 PDF 原样进 `files`；图片型 PDF 展开为每页一个 `image/jpeg` File 进 `files`；pdf.js 打不开的 PDF 回退原样进 `files`；某页渲染失败则该 PDF 整份进 `failures`（其页不进 `files`）。保持输入顺序。

- [ ] **Step 1: 安装 pdfjs-dist**

Run:
```bash
pnpm --filter @medory/web add pdfjs-dist
pnpm install --frozen-lockfile
```
Expected: 安装成功；`frozen-lockfile` 不报 `ERR_PNPM_IGNORED_BUILDS`。若报，则编辑 `pnpm-workspace.yaml` 的 `allowBuilds` 增加一行 `pdfjs-dist: true` 后重跑。确认 worker 文件存在：
```bash
ls apps/web/node_modules/pdfjs-dist/build/pdf.worker.min.mjs
```
若该路径不存在（版本差异），用 `ls apps/web/node_modules/pdfjs-dist/build/` 找到 `pdf.worker*.mjs` 的实际名，并在下方代码里改用该名。

- [ ] **Step 2: 写失败测试**

写入 `apps/web/src/features/documents/expandPdf.test.ts`：
```ts
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// pdfjs-dist 是浏览器库（依赖真实 canvas 渲染），jsdom 下不可真跑：整体 mock，
// 只验证 expandPdfFiles 的编排（路由/文本检测/命名/失败语义）。worker 的 ?url 子路径一并 mock。
const getDocumentMock = vi.hoisted(() => vi.fn());
vi.mock("pdfjs-dist", () => ({
  GlobalWorkerOptions: {},
  getDocument: getDocumentMock,
}));
vi.mock("pdfjs-dist/build/pdf.worker.min.mjs?url", () => ({ default: "pdf.worker.mjs" }));

import { expandPdfFiles } from "./expandPdf";

/** 造一个 pdf.js 文档替身：每页文本相同；renderThrowsOnPage 指定的那页 render 抛错。 */
function fakeDoc(opts: { numPages: number; textPerPage: string; renderThrowsOnPage?: number }) {
  return {
    numPages: opts.numPages,
    getPage: vi.fn(async (n: number) => ({
      getTextContent: async () => ({ items: [{ str: opts.textPerPage }] }),
      getViewport: () => ({ width: 100, height: 200 }),
      render: () => ({
        promise:
          opts.renderThrowsOnPage === n
            ? Promise.reject(new Error("render boom"))
            : Promise.resolve(),
      }),
    })),
  };
}

const pdfFile = (name = "report.pdf") =>
  new File([new Uint8Array([1, 2, 3])], name, { type: "application/pdf" });
const jpg = (name = "a.jpg") => new File(["x"], name, { type: "image/jpeg" });

beforeEach(() => {
  getDocumentMock.mockReset();
  // jsdom 不实现 canvas 的 getContext/toBlob：打桩。render 已被 mock，不真正用 ctx。
  HTMLCanvasElement.prototype.getContext = vi.fn(() => ({})) as unknown as HTMLCanvasElement["getContext"];
  HTMLCanvasElement.prototype.toBlob = function (cb: BlobCallback) {
    cb(new Blob(["img"], { type: "image/jpeg" }));
  };
});
afterEach(() => vi.restoreAllMocks());

describe("expandPdfFiles", () => {
  it("非 PDF 原样进 files、failures 为空、不加载 pdfjs", async () => {
    const a = jpg("a.jpg");
    const res = await expandPdfFiles([a]);
    expect(res.files).toEqual([a]);
    expect(res.failures).toEqual([]);
    expect(getDocumentMock).not.toHaveBeenCalled();
  });

  it("文字版 PDF（文本 > 200）原样进 files", async () => {
    getDocumentMock.mockReturnValue({
      promise: Promise.resolve(fakeDoc({ numPages: 2, textPerPage: "字".repeat(300) })),
    });
    const f = pdfFile("text.pdf");
    const res = await expandPdfFiles([f]);
    expect(res.files).toEqual([f]);
    expect(res.failures).toEqual([]);
  });

  it("图片型 PDF（无文本）→ 每页一个 image/jpeg，命名带页码", async () => {
    getDocumentMock.mockReturnValue({
      promise: Promise.resolve(fakeDoc({ numPages: 3, textPerPage: "" })),
    });
    const res = await expandPdfFiles([pdfFile("体检.pdf")]);
    expect(res.failures).toEqual([]);
    expect(res.files.map((f) => f.name)).toEqual([
      "体检 · 第1页.jpg",
      "体检 · 第2页.jpg",
      "体检 · 第3页.jpg",
    ]);
    expect(res.files.every((f) => f.type === "image/jpeg")).toBe(true);
  });

  it("某页渲染失败 → 整份进 failures、其页不入 files", async () => {
    getDocumentMock.mockReturnValue({
      promise: Promise.resolve(fakeDoc({ numPages: 3, textPerPage: "", renderThrowsOnPage: 2 })),
    });
    const res = await expandPdfFiles([pdfFile("坏.pdf")]);
    expect(res.files).toEqual([]);
    expect(res.failures).toHaveLength(1);
    expect(res.failures[0].fileName).toBe("坏.pdf");
  });

  it("pdf.js 打不开 → 回退原样进 files", async () => {
    getDocumentMock.mockReturnValue({ promise: Promise.reject(new Error("bad pdf")) });
    const f = pdfFile("打不开.pdf");
    const res = await expandPdfFiles([f]);
    expect(res.files).toEqual([f]);
    expect(res.failures).toEqual([]);
  });

  it("混合批次保持顺序：图片型 PDF 展开 + 其余原样", async () => {
    getDocumentMock.mockReturnValue({
      promise: Promise.resolve(fakeDoc({ numPages: 2, textPerPage: "" })),
    });
    const res = await expandPdfFiles([jpg("a.jpg"), pdfFile("p.pdf"), jpg("b.jpg")]);
    expect(res.files.map((f) => f.name)).toEqual([
      "a.jpg",
      "p · 第1页.jpg",
      "p · 第2页.jpg",
      "b.jpg",
    ]);
  });
});
```

- [ ] **Step 3: 运行测试确认失败**

Run: `pnpm --filter @medory/web test src/features/documents/expandPdf.test.ts`
Expected: FAIL —— `expandPdf` 模块尚不存在（`Failed to resolve import "./expandPdf"`）。

- [ ] **Step 4: 实现 `expandPdf.ts`**

写入 `apps/web/src/features/documents/expandPdf.ts`：
```ts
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
    })();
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
    textLen += tc.items.reduce(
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
    await page.render({ canvasContext: ctx, viewport }).promise;
    const blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, "image/jpeg", JPEG_QUALITY),
    );
    if (!blob) throw new Error(`第 ${n} 页渲染失败`);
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
```
若 Step 1 发现 worker 文件名不是 `pdf.worker.min.mjs`，把上面两处 `pdfjs-dist/build/pdf.worker.min.mjs?url` 改成实际文件名（测试里的 `vi.mock` 路径也要同步改）。

- [ ] **Step 5: 运行测试确认通过**

Run: `pnpm --filter @medory/web test src/features/documents/expandPdf.test.ts`
Expected: PASS（6 个用例全过）。

- [ ] **Step 6: 提交**

```bash
git add apps/web/src/features/documents/expandPdf.ts apps/web/src/features/documents/expandPdf.test.ts apps/web/package.json pnpm-lock.yaml
# 若改过 allowBuilds：一并 add pnpm-workspace.yaml
git commit -m "feat(web): add expandPdf — render image-based PDF pages to images

新增前端 expandPdf 模块：懒加载 pdfjs-dist，检测 PDF 有无文本层，文字版原样放行、
图片型逐页渲染成 image/jpeg File。失败语义：pdf.js 打不开则回退原样上传；某页渲染
失败则该 PDF 整份记入 failures、不返回半份（不静默丢页）。仅新增模块与测试，未接线。

Co-Authored-By: Claude Opus 4.8 (1M context) <noreply@anthropic.com>"
```

---

### Task 2: `useUploadQueue` —— 移除入队处的批量上限校验

**Files:**
- Modify: `apps/web/src/features/documents/useUploadQueue.ts`
- Test: `apps/web/src/features/documents/useUploadQueue.test.ts`

**Interfaces:**
- Consumes：无（独立）。
- Produces：`enqueue(files)` 不再对 `files.length` 抛 `TOO_MANY_FILES`（展开后页数可 > 20）。选中数上限仍由 `UploadDropzone`（Task 3）把守。

- [ ] **Step 1: 删除队列测试里的 TOO_MANY_FILES 用例**

在 `apps/web/src/features/documents/useUploadQueue.test.ts` 中删除整段「超过批量上限抛 TOO_MANY_FILES」用例（`enqueue(Array.from({ length: MAX_FILES_PER_BATCH + 1 }, ...))` 断言 `error.message` 为 `"TOO_MANY_FILES"` 的那个 `it(...)`）。若删除后 `MAX_FILES_PER_BATCH` 在该测试文件不再被引用，一并删掉其 `import { MAX_FILES_PER_BATCH } from "@medory/shared";`。

- [ ] **Step 2: 运行测试确认现状（校验仍在，行为未变）**

Run: `pnpm --filter @medory/web test src/features/documents/useUploadQueue.test.ts`
Expected: PASS（删掉那个用例后其余照常通过；此时 `enqueue` 里仍有校验，但已无用例覆盖它）。

- [ ] **Step 3: 移除 enqueue 内的批量上限校验**

在 `apps/web/src/features/documents/useUploadQueue.ts` 的 `enqueue` 里删除这两行：
```ts
      if (files.length > MAX_FILES_PER_BATCH) throw new Error("TOO_MANY_FILES");
```
并删除文件顶部不再使用的 `import { MAX_FILES_PER_BATCH } from "@medory/shared";`（确认 `enqueue` 里 `if (!memberId || files.length === 0) return;` 一行保留）。

- [ ] **Step 4: 运行测试与 typecheck 确认通过**

Run:
```bash
pnpm --filter @medory/web test src/features/documents/useUploadQueue.test.ts
pnpm --filter @medory/web typecheck
```
Expected: PASS；typecheck 无 `MAX_FILES_PER_BATCH` 未使用/未定义错误。

- [ ] **Step 5: 提交**

```bash
git add apps/web/src/features/documents/useUploadQueue.ts apps/web/src/features/documents/useUploadQueue.test.ts
git commit -m "refactor(web): drop the batch-limit check from useUploadQueue.enqueue

图片型 PDF 展开后页数可超过 20，enqueue 不能再对入队文件数卡 MAX_FILES_PER_BATCH。
选中文件数的上限仍由 UploadDropzone 把守（下个提交接线时对选中数校验，全部三个入口都经它）。

Co-Authored-By: Claude Opus 4.8 (1M context) <noreply@anthropic.com>"
```

---

### Task 3: `UploadDropzone` —— 接入展开 + 转换失败展示

**Files:**
- Modify: `apps/web/src/features/documents/UploadDropzone.tsx`
- Test: `apps/web/src/features/documents/UploadDropzone.test.tsx`

**Interfaces:**
- Consumes：Task 1 的 `expandPdfFiles(files) → Promise<{ files, failures }>`。
- Produces：`submit` 异步化——`screenFiles` → 选中数上限校验（对选中文件数）→ `await expandPdfFiles(accepted)` → 把 `failures` 并入 `role="alert"` 错误列表 → `onFiles(expanded.files)`。`onFiles` 签名不变 `(files: File[]) => void`。

- [ ] **Step 1: 更新现有测试为异步 + 新增转换失败用例**

在 `apps/web/src/features/documents/UploadDropzone.test.tsx` 顶部（`import ... UploadDropzone` 之前）加入 mock，并从 testing-library 引入 `waitFor`：
```ts
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
// ... 其余既有 import 保留 ...

// expandPdf 依赖 pdfjs（浏览器库），此处只验证 UploadDropzone 的接线：mock 成可控替身。
const expandPdfFilesMock = vi.hoisted(() => vi.fn());
vi.mock("./expandPdf", () => ({ expandPdfFiles: expandPdfFilesMock }));
```
在 `describe` 内的 `beforeEach`（若无则新增一个）里设默认透传：
```ts
beforeEach(() => {
  expandPdfFilesMock.mockReset();
  expandPdfFilesMock.mockImplementation(async (files: File[]) => ({ files, failures: [] }));
});
```
把三个断言 `onFiles` 被调用的用例改为等待异步完成：
- 「选择文件后回调收到文件数组」：把 `expect(onFiles).toHaveBeenCalledTimes(1);` 之前加
  `await waitFor(() => expect(onFiles).toHaveBeenCalledTimes(1));`，随后的 `.map(...)` 断言保留。
- 「拖入文件触发回调」：`fireEvent.drop(...)` 后改为
  `await waitFor(() => expect(onFiles).toHaveBeenCalledTimes(1));` 再断言文件名（该用例的函数改为 `async`）。
- 「不支持的类型逐文件报错，合法文件仍然提交」：把 `expect(onFiles)...` 与 `getByRole("alert")` 断言包进
  `await waitFor(() => { expect(onFiles).toHaveBeenCalledTimes(1); ... });`。
新增用例（图片型 PDF 转换失败并入错误列表）：
```ts
  it("PDF 转换失败并入错误列表，且不阻断其余文件入队", async () => {
    expandPdfFilesMock.mockResolvedValue({
      files: [fileOf("好.jpg")],
      failures: [{ fileName: "坏.pdf", reason: "第 2 页渲染失败" }],
    });
    const onFiles = vi.fn();
    const user = userEvent.setup();
    render(<UploadDropzone onFiles={onFiles} />);

    await user.upload(fileInput(), [fileOf("好.jpg"), fileOf("坏.pdf", "application/pdf")]);

    await waitFor(() => expect(onFiles).toHaveBeenCalledTimes(1));
    expect(onFiles.mock.calls[0][0].map((f: File) => f.name)).toEqual(["好.jpg"]);
    expect(screen.getByRole("alert").textContent).toContain("坏.pdf");
    expect(screen.getByRole("alert").textContent).toContain("第 2 页渲染失败");
  });
```

- [ ] **Step 2: 运行测试确认失败**

Run: `pnpm --filter @medory/web test src/features/documents/UploadDropzone.test.tsx`
Expected: FAIL —— 新用例失败（`submit` 尚未调用 `expandPdfFiles`，`onFiles` 收到未展开的 `坏.pdf`、错误列表无 `坏.pdf`）。

- [ ] **Step 3: 改 `UploadDropzone.submit` 为异步并接入展开**

在 `apps/web/src/features/documents/UploadDropzone.tsx`：
1. 顶部新增 `import { useState } from "react";` 已有则复用，并 `import { expandPdfFiles } from "./expandPdf";`。
2. 组件内新增状态：`const [converting, setConverting] = useState(false);`
3. 用下面整体替换现有 `submit` 函数：
```tsx
  async function submit(list: FileList | File[] | null) {
    if (disabled || !list) return;
    const files = Array.from(list);
    if (files.length === 0) return;

    if (files.length > MAX_FILES_PER_BATCH) {
      setErrors([`一次最多上传 ${MAX_FILES_PER_BATCH} 份，请分批选择`]);
      return;
    }
    const { accepted, errors: rejected } = screenFiles(files);
    if (inputRef.current) inputRef.current.value = ""; // 允许再次选择同一文件
    if (accepted.length === 0) {
      setErrors(rejected);
      return;
    }

    // 图片型 PDF 在此逐页转图片（懒加载 pdfjs）；文字版 PDF 与图片原样通过。
    setConverting(true);
    const { files: expanded, failures } = await expandPdfFiles(accepted);
    setConverting(false);
    setErrors([...rejected, ...failures.map((f) => `${f.fileName}：${f.reason}`)]);
    if (expanded.length > 0) onFiles(expanded);
  }
```
4. 在 `label` 内、`<Upload .../>` 那段的说明文案处，转换中给一个可见提示（不暴露实现细节）。把描述那段 `<p className="mt-1 text-sm text-ink-soft">…</p>` 之后加：
```tsx
        {converting && <p className="mt-2 text-sm text-ink-soft">正在转换 PDF…</p>}
```

- [ ] **Step 4: 运行测试确认通过**

Run: `pnpm --filter @medory/web test src/features/documents/UploadDropzone.test.tsx`
Expected: PASS（既有用例 + 新增转换失败用例全过）。

- [ ] **Step 5: 全量门禁**

Run: `pnpm run verify`
Expected: exit 0，三个 workspace typecheck 通过，web 测试文件数/用例数较基线 +1 文件（`expandPdf.test.ts`）且总用例数增加。

- [ ] **Step 6: 提交**

```bash
git add apps/web/src/features/documents/UploadDropzone.tsx apps/web/src/features/documents/UploadDropzone.test.tsx
git commit -m "feat(web): expand image-based PDFs to page images on upload

UploadDropzone.submit 改异步：screenFiles 预筛后调用 expandPdfFiles，把图片型 PDF
逐页转成图片再入队，转换失败并入既有 role=alert 错误列表（三个上传入口一致，成员页
内联 dropzone 也能看到失败）。文字版 PDF 与图片原样通过。选中数上限仍在此对选中文件数
把守，PDF 页数不计入。

Co-Authored-By: Claude Opus 4.8 (1M context) <noreply@anthropic.com>"
```

---

### Task 4: 真机端到端验证（无代码，人工）

jsdom 不做真实 canvas 渲染，pdf.js 的真实读图只能线上验。此步在实现全绿后执行。

- [ ] **Step 1: 构建并部署**（按 CLAUDE.md：纯前端，无迁移）

```bash
pnpm build:web
cd apps/api && npx wrangler deploy
```

- [ ] **Step 2: 浏览器验证**（shell 不可达 `*.workers.dev`，用浏览器）

- 用账号 `key120@126.com` 上传那份图片型报告（`姚博文-爱康国宾体检报告.pdf`，5 页）。
- 预期：上传对话框出现 5 张「姚博文-爱康国宾体检报告 · 第N页.jpg」的上传项；各自解析到 `已完成` 或 `部分完成`（不再是 `解析失败/SCANNED_PDF_UNSUPPORTED`）。
- 抽查其中含化验值的页：文档详情能看到全文（ALT/AST/尿酸/空腹血糖等），会话里就该成员提问能检索到这些数值。
- 反例回归：上传一份**文字版** PDF，确认仍作为**单个 PDF 文档**入库（未被拆成多页图片）、解析正常。

- [ ] **Step 3: 记账本**

在 `.superpowers/sdd/2026-09-02-m3-feature-polish/progress.md` 追加一节，记录本功能的提交、线上部署版本、真机验证结论（含 vision 读图是否清晰、是否需要上调 `RENDER_SCALE`）。

---

## Self-Review

- **Spec 覆盖**：①每页一份文档 → Task 1 命名/逐页 File + Task 3 入队；②只光栅化图片型、保留文字版服务端路径 → Task 1 文本检测阈值 200 早停返回原文件；③页数不计入批量上限 → Task 2 移除 enqueue 校验 + Task 3 仅对选中数校验；失败不静默丢页 → Task 1 整份进 failures + Task 3 并入错误列表；服务端零改动 → 无 api 任务；懒加载不进首屏 → Task 1 `loadPdfjs` 动态 import。均有对应任务。
- **占位扫描**：无 TBD/TODO；所有代码步骤给出完整代码；Task 4 为明确的人工验证清单。
- **类型一致**：`ExpandResult { files, failures }`、`PdfExpandFailure { fileName, reason }`、`expandPdfFiles(files): Promise<ExpandResult>` 在 Task 1 定义，Task 3 按同名同形消费；`onFiles: (files: File[]) => void` 与现有一致。
