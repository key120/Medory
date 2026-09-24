# 前端图片型 PDF 转图片上传设计

## 背景与根因

图片型 PDF（每页整页渲染为一张图片、无文本层，如爱康国宾等 App 导出的体检报告）上传后被解析链路判为 `SCANNED_PDF_UNSUPPORTED` 而失败。

实测确认（2026-09-09，doc `74de2aaa…`，`姚博文-爱康国宾体检报告.pdf`）：`unpdf` 对该 PDF 5 页全部抽出 0 字符，PDF 内 `/Font` 字体对象为 0、`/Image` 图片对象 6 个 —— 无文本层，所有可见文字都烤进了页面图片。当前链路（[queue.ts](../../../apps/api/src/queue.ts) 对 PDF 只做 `extractPdfText`，不足即置 `SCANNED_PDF_UNSUPPORTED`，首次即 failed）**从不把 PDF 页渲染成图片送 vision**。因此这是能力缺口，不是判定错误：系统正确识别出了当前不支持的输入。

用户价值：这类报告含 ALT/AST/尿酸/空腹血糖等指标，正是趋势层想要的数据，却被锁在图片型 PDF 里读不到。

## 目标与非目标

**目标**：让图片型 PDF 能被解析——在**前端**把它逐页渲染成图片，走**现有图片 vision 链路**，服务端零改动。

**非目标**：
- 不改服务端解析/隔离/Queue 状态机/模型配置；不引入 workerd 端 PDF 光栅化。
- 不改动文字版 PDF 的现有服务端文本路径。
- 不放宽单文件 10MB 上限；不做 OCR/纠错等增强。

## 关键决策（brainstorm 定稿）

1. **每页一份文档**：一份 N 页图片型 PDF → N 个独立图片文档，各自走现有图片链路。零服务端改动；代价是一份报告在列表里显示为 N 张卡片（检索与趋势不受影响——facts 按成员聚合，不按文档）。
2. **只光栅化无文本层的 PDF**：前端先用 pdf.js 抽全篇文本；文本量 > 200 字符（文字版）→ 原样上传 PDF，仍走服务端文本路径；≤ 200（图片型）→ 逐页渲染成 JPEG 上传。阈值 200 与服务端 [pdf.ts](../../../apps/api/src/services/pdf.ts) 的 `DOCUMENT_TEXT_THRESHOLD` 对齐，判定口径一致。
3. **PDF 页数不计入批量上限**：`MAX_FILES_PER_BATCH=20` 改为对「用户选中的文件数」判定（展开前），单个图片型 PDF 的页数不受此限。

## 架构与数据流

```
选文件（UploadDropzone / 拖入）
  → 批量上限校验：对「选中文件数」判 > 20 报错（展开前，前移自 enqueue）
  → expandPdfFiles(files)        ← 新增，异步，懒加载 pdfjs-dist
      · 非 PDF                    → 原样通过
      · PDF 且文本 > 200（文字版）→ 原样通过（服务端文本路径，不变）
      · PDF 且文本 ≤ 200（图片型）→ 逐页 render 到 canvas → toBlob(jpeg) → N 个 File
      · pdf.js 打不开             → 原样通过（交服务端判定，不硬失败）
  → queue.enqueue(展开后的 File[])   ← 现有队列/presign/直传/complete 全不变，且不再重复卡 20
  → 每个图片 File 作为独立文档走现有 vision 解析链路（服务端零改动）
```

## 组件设计

### 新增 `apps/web/src/features/documents/expandPdf.ts`

- 导出 `expandPdfFiles(files: File[]): Promise<{ files: File[]; failures: { fileName: string; reason: string }[] }>`：纯编排；`pdfjs-dist` 在内部**懒加载**（`await import`），照 [uploadFile.ts](../../../apps/web/src/features/documents/uploadFile.ts) 里 heic2any 的先例，把体积挪出首屏。返回结构化结果而非裸 `File[]`：`files` 是要入队上传的（非 PDF、文字版 PDF、图片型 PDF 的各页图），`failures` 是转换失败、不入队的输入（让上层如实展示、不静默丢页）。
- 单个 PDF 的处理：读入 → pdf.js 打开 → 遍历页抽 `getTextContent` 累加文本长度判定文字版/图片型 → 图片型则逐页 `page.render` 到 `<canvas>` → `canvas.toBlob("image/jpeg", 0.85)` → `new File([blob], name, { type: "image/jpeg" })`。
- 渲染参数：`viewport scale = 2.0`（≈144 DPI，体检表格文字清晰可读）、JPEG `quality = 0.85`。单页 JPEG 通常 0.3–1MB，远低于 10MB。
- 页图命名：`${原名去扩展} · 第N页.jpg`。不同页字节不同 ⇒ sha256 天然不撞、不会误命中去重。
- **失败语义（明确，避免静默丢页）**：
  - 图片型 PDF 中**任一页渲染失败** ⇒ **整份 PDF 记入 `failures`、其页一张都不入队**（医疗报告缺页比整份重传更危险，宁可整份失败让用户重试或改用截图）。
  - pdf.js **无法打开**整个文件 ⇒ 回退：把原 PDF 放进 `files` 原样上传，交服务端按现状判定（不在前端硬失败）。
  - 非 PDF、文字版 PDF ⇒ 原样放进 `files`。

### 接线：`UploadDropzone`（收敛点）

- **展开放进 `UploadDropzone`，而非新增 `UploadProvider.handleFiles`**（规划期修正）：`context.enqueue` 全仓仅作为三处 `UploadDropzone` 的 `onFiles` 使用（上传对话框 + `MemberView` + `MemberDocumentsView`），从无直接调用；而成员页的内联 dropzone **不渲染队列/进度 UI**（上传进度卡只在对话框内），转换失败唯一可见的落点就是 `UploadDropzone` 自己的 `role="alert"` 错误列表。把展开与失败展示放这里，对三个入口一致，且与既有 `screenFiles` 预筛同处一层。
- `UploadDropzone.submit` 改为异步：`screenFiles`（类型/大小）→ 选中数上限校验（**不变，对选中文件数**）→ 置「转换中」态 → `await expandPdfFiles(accepted)` → 把 `failures` 并入 `role="alert"` 错误列表 → `onFiles(result.files)`。`onFiles` 签名仍是 `(files: File[]) => void`（= `queue.enqueue`），`UploadProvider` 与两个成员页的接线**完全不变**。
- `useUploadQueue.enqueue` **移除内部 `TOO_MANY_FILES` 校验**：展开后页数可 > 20，不能在此卡；选中数上限已由 `UploadDropzone.submit` 把守（全部三个入口都经它）。
- `pdfjs-dist` 加入 `apps/web` 依赖；worker 用 Vite `?url` 导入设 `GlobalWorkerOptions.workerSrc`（在懒加载模块内设一次，不进首屏）。若 `pnpm install --frozen-lockfile` 报 `ERR_PNPM_IGNORED_BUILDS`，把 `pdfjs-dist` 登记进 `pnpm-workspace.yaml` 的 `allowBuilds`。

## 错误与边界

- **批量上限**：对选中文件数判 > 20 报 `TOO_MANY_FILES`；单个图片型 PDF 展开出的页数不计入。
- **单页渲染失败**：整份 PDF 记入 `failures`、其页一张都不入队（不静默丢页），由 `handleFiles` 在弹窗内展示。
- **pdf.js 无法打开**：原样上传 PDF，交服务端判定（保持现状语义）。
- **>10MB 的 PDF**：仍被现有 `screenFiles` 的大小校验在展开前挡下（沿用现状，不放宽）。
- **文字版 PDF**：原样上传，服务端文本路径完全不变。

## 测试（jsdom + 整体 mock `pdfjs-dist`，照 heic2any 定式）

`expandPdf.test.ts`（断言结构化返回 `{ files, failures }`）：
- 非 PDF → 进 `files` 原样、`failures` 空。
- 文字版 PDF（mock `getTextContent` 累计 > 200）→ 进 `files` 原样返回该 PDF File。
- 图片型 PDF（mock 文本为空、`numPages=N`）→ `files` 得 N 个 `image/jpeg` File，命名为 `… · 第k页.jpg`；`canvas.toBlob` 打桩返回固定 blob。
- 某页 `render` 抛错 → 该 PDF 进 `failures`、其页不出现在 `files`（其余非该 PDF 的文件不受影响）。
- pdf.js 打开抛错 → 原 PDF File 进 `files`（回退）。
- 批量上限：`handleFiles` 对选中文件数 > 20 报错；单 PDF 展开 N(>20) 页不报错。

`useUploadQueue.test.ts` / `UploadDropzone.test.tsx`：`enqueue` 的 `TOO_MANY_FILES` 用例从队列测试移除（该校验移走）；`UploadDropzone` 既有「选中数超限报错」用例保留（校验仍在此），`submit` 改异步后，断言 `onFiles` 被调用的用例改用 `await waitFor(...)`；新增「PDF 转换失败并入错误列表」用例（mock `./expandPdf` 返回 `failures`）。

## 服务端

**无改动**。N 个图片文档走的就是现有 vision 解析链路（transcribe → structure → facts），隔离与 Queue 状态机不受影响。

## 风险与取舍

- **一报告 = N 卡片**：用户已确认接受；检索/趋势按成员聚合，不受碎片化影响。
- **页数无上限**：用户已确认单 PDF 页数不计入批量上限；极端大页数的图片型 PDF 会产生同量级的 vision 调用与文档数，属用户明示接受的权衡。
- **前后端判定一致性**：前端与服务端都用 pdf.js（`unpdf` 内核相同）+ 200 阈值，判定口径一致；前端判为文字版而原样上传时，服务端会以相同内核复算，不会分叉。
- **渲染清晰度**：scale 2.0 为默认，若个别报告字号过小导致 vision 读不全，可上调 scale（属参数微调，不改架构）。
