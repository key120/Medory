# 健康资料批量管理与弹窗按钮布局设计

- 日期：2026-09-15
- 状态：待用户审阅
- 分类：架构级功能扩展（新增前端批量选择状态、批量操作编排、后端 ZIP 下载端点、reparse 状态机扩展）
- 范围：健康资料页（`MemberDocumentsView` + `DocumentGrid`）批量管理；资料预览弹窗按钮布局；新增后端批量下载端点；扩展 reparse 可接受状态。**不改成员隔离四道防线的任何既有约束。**

## 背景与现状

- 资料预览弹窗 `DocumentPreviewDialog` 当前是左右两栏：左栏原件、右栏元数据+全文+底部操作行（重试解析、删除）。「重试解析」现位于右栏底部。
- `DocumentGrid` 已支持三种排序：上传时间（不分组）、就诊时间（年月分组）、机构&就诊时间（组合分组）。
- 单文件操作端点：`POST /reparse`（仅 `failed`/`partial`）、`DELETE /:docId`（先标 `deleting`，按 claim 决定同步清理或交 consumer）、`GET /:docId/file`（302 到 R2 签名 URL）。
- 前端数据层：`useDocuments` / `useDocument` + `invalidateDocumentQueries`（失效 `["documents", memberId]`、`["members"]`、可选文档详情）。
- 无 ZIP 依赖。R2 桶仅配了 PUT CORS，未配 GET CORS（浏览器直接 `<img>` 加载不预检；`fetch` 读取需追加）。

## 用户确认的需求

1. 弹窗「重新解析」按钮固定在**左侧原件区底部、居左对齐**。
2. 健康资料页排序组件右侧新增「批量管理」多选框，默认不勾选。
3. 勾选「批量管理」后：
   - 每张资料卡片右上角显示多选框；
   - 分组排序下，分组标题前显示多选框，勾选它=全选该组全部卡片（组内卡片多选框同步勾上）；
   - 排序按钮（上传时间/就诊时间/机构&就诊时间）隐藏，替换为「解析」「下载」「删除」三个文字按钮（从左到右，删除为红色）；
   - 未勾选任何卡片时点击三个按钮，提示先勾选资料；
   - 解析=批量重新解析所选；下载=打包 zip（默认名「健康资料」）下载；删除=批量删除所选。

## 已确认决策（brainstorming 澄清结果）

- **批量解析允许重解析 `done`**（用户裁定）。
- **ZIP 打包在后端 Worker 侧**（新增批量下载端点，fflate 打包）。
- **批量删除需二次确认弹框**（与单文件一致、不可恢复）。
- **批量解析/删除逐个复用现有单文件端点**，允许部分成功部分失败，结束后汇总「X 成功 / Y 失败」并保留失败项勾选。

## 设计

### 1. 弹窗「重新解析」按钮迁移（`DocumentPreviewDialog.tsx`）

将「重试解析」从右栏底部操作行迁到**左栏原件区底部**，居左对齐；「删除资料」保留在右栏底部（保持原逻辑与确认框）。

- 左栏改为 `flex flex-col`：原件预览区 `flex-1 overflow-y-auto`，底部新增 `shrink-0` 操作行，仅承载「重试解析」，`justify-start`（居左）。
- 保持 `canReparse`（`failed`/`partial`）条件；`done`/`pending`/`processing` 不显示按钮（弹窗内单文件重试语义**不随本次批量放宽**，避免弹窗内出现「对已完成文件重试」的误触；批量重解析 done 只在批量管理入口提供）。
- 右栏底部操作行删除「重试解析」，仅剩「删除资料」（`ml-auto` 靠右保持不变）。
- 窄屏：左栏在原件之后自然流出操作行；桌面左栏独立滚动、操作行钉底。

### 2. 批量选择状态（`MemberDocumentsView` + `DocumentGrid`）

批量管理是健康资料页级别的 UI 状态，`DocumentGrid` 已持有排序/分组，因此选择状态也归 `DocumentGrid` 内部管理，避免把分组结构再向上暴露给页面。

- `DocumentGrid` 内新增：
  - `batchMode: boolean`（「批量管理」多选框）。
  - `selectedIds: Set<string>`（已勾选文档 id）。
- 退出批量管理（取消勾选「批量管理」）清空 `selectedIds`。
- 卡片选择：`DocumentCard` 新增可选 props `selectable?: boolean` / `selected?: boolean` / `onToggleSelect?: (id) => void`；`selectable` 为真时右上角渲染 checkbox（绝对定位覆盖层，`stopPropagation` 阻止点选时打开预览）。默认 undefined 时组件行为与现在完全一致（不影响档案页复用）。
- 分组标题 checkbox：分组渲染处（`DocumentGrid` 内 `section`）标题前加 checkbox，状态为三态——全选/未选/部分选（`indeterminate`）。勾选=把该组全部 `documents` 的 id 并入 `selectedIds`；取消=从 `selectedIds` 移除该组全部 id。
- 「上传时间」模式无分组，只有卡片级 checkbox；就诊时间/组合模式每组标题各一个 checkbox。

### 3. 工具栏切换（`DocumentGrid` 顶部行）

- 未开批量管理：现状（左「共 N 份资料」+ 右排序 segmented control）+ 排序右侧新增「批量管理」checkbox（label 可点）。
- 开启批量管理：排序 segmented control **隐藏**，原位置显示「解析」「下载」「删除」三个文字按钮（`variant="ghost"`，删除用 `text-danger`）；「批量管理」checkbox 保持可见以便退出；「共 N 份资料」可改为「已选 M 份」提示（M=selectedIds.size）。
- 排序隐藏期间，**分组结构按进入批量管理前的排序模式保持**（用户在某排序下进入批量管理，分组和 checkbox 对应该排序的分组）。

### 4. 批量操作编排（新增 `useBatchDocumentActions` hook / 或 DocumentGrid 内联）

统一封装「对 selectedIds 逐个调用、汇总结果」的逻辑：

- **空选校验**：`selectedIds.size === 0` 时点击任一按钮 → 提示「请先勾选资料文件」（inline 文案或轻提示），不发请求。
- **解析**：逐个 `POST /reparse`（复用 `useReparseDocument` 的 mutationFn 或直接 `api.post`）。`done`/`failed`/`partial` 会入队；`pending`/`processing`/`deleting` 由端点返回 409 视为「跳过」。结束后 `invalidateDocumentQueries`，汇总「X 个已重新解析，Y 个跳过/失败」。
- **删除**：二次确认弹框 → 确认后逐个 `DELETE /:docId`，逐个 `removeDeletedDocumentQuery` + 最终一次 `invalidateDocumentQueries`。汇总成功/失败数，失败项保留勾选。
- **下载**：调用新增批量下载端点（见 §5），拿到 zip blob 后用 `<a download="健康资料.zip">` 触发保存。
- 并发控制：逐个串行或小并发（≤3），避免对 Worker/队列造成突发；解析尤其要串行/低并发（M2 约束：解析链路本身放大请求量）。

### 5. 后端批量下载端点（`routes/documents.ts` + fflate）

新增 `POST /api/members/:memberId/documents/download`（挂 `requireMemberAccess`）：

- 请求体：`{ document_ids: string[] }`（经 shared 新增 `batchDownloadRequestSchema` 校验：非空数组、每个是字符串、数量上限如 100）。
- 服务端对每个 id：`SELECT r2_key, file_name FROM documents WHERE id=? AND member_id=? AND user_id=?`——**三重作用域**，查不到即跳过（fail-closed，不泄露越界文件）。
- 逐个 `BUCKET.get(r2_key)` 读字节，用 **fflate 的 `zipSync`**（或流式 `Zip`）打包，文件名用 `file_name`（重名追加 `-2` 等后缀去重）。
- 返回 `application/zip` + `Content-Disposition: attachment; filename="健康资料.zip"`（文件名 ASCII 兜底 + `filename*` UTF-8 编码）。
- **内存约束**：Worker 128MB 上限。逐个读入会累积字节；`MAX_FILE_BYTES=10MB`，批量上限暂定 20 份（20×10MB=200MB 会越界）——**需在 §「未决/风险」明确一个安全并发/总量上限**，或改用流式 ZIP 逐块 flush 降低峰值。**首版采用总大小预算校验**：累加 `size_bytes`，超过阈值（如 100MB）返回 400 `BATCH_TOO_LARGE`，前端提示分批下载。
- 新增依赖 fflate 需登记 `pnpm-workspace.yaml` 的 `allowBuilds`（若有安装期脚本）；fflate 是纯 JS 无原生构建，应无需登记，安装后确认 `pnpm install --frozen-lockfile` 不报 `ERR_PNPM_IGNORED_BUILDS`。

### 6. reparse 状态机扩展（`routes/documents.ts`）

因「批量解析允许 done」，扩展 `/reparse` 可接受状态从 `('failed','partial')` 到 `('failed','partial','done')`：

- 校验分支与 CAS 的 `parse_status IN (...)` 同步加入 `'done'`。
- `deletion_requested=0` 守卫保持；`pending`/`processing`/`deleting` 仍拒绝（409）——它们要么在途、要么删除中，重解析无意义或危险。
- CAS 仍 `parse_generation+1` 使旧结果失效，consumer 幂等重建（M2 不变式：索引重建靠确定性向量 id 天然幂等）。
- **隔离红线不放宽**：`isolation.test.ts` 全部保留；本改动只放宽「状态前置条件」，不触碰 member/user 三重谓词。
- 单文件弹窗 UI 仍只对 `failed`/`partial` 显示重试（§1），`done` 的重解析仅经批量入口——端点放宽但 UI 入口受控。

## 组件与数据流边界

- `DocumentCard`：新增三个可选 props，默认不变；不知道批量全局状态，只接收 `selected` 并回调 `onToggleSelect`。
- `DocumentGrid`：持有 `batchMode` / `selectedIds`，渲染工具栏两态、卡片与分组 checkbox、编排批量操作（或委托给 hook）。
- `useDocuments.ts`：新增 `useBatchDownloadDocuments`（调用下载端点）；解析/删除复用现有 mutation 的 mutationFn。
- `packages/shared`：新增 `batchDownloadRequestSchema`（api 侧不能直接 import zod，schema 必须在 shared 成品导出）。
- `routes/documents.ts`：新增 download handler；扩展 reparse 状态集合。

## 测试计划（TDD）

- **shared**：`batchDownloadRequestSchema` 校验（空数组 400、超量 400、正常通过）。
- **api**：
  - download 端点：成功打包（播种 R2 对象 + 断言返回 zip 头与非空 body）、跨成员 id 跳过（越界文件不入包，红线）、空/超量 400、总大小超预算 400。
  - reparse 放宽：`done` 可重解析入队；`pending`/`processing`/`deleting` 仍 409。
  - `isolation.test.ts` 全跑不回退。
- **web**：
  - `DocumentGrid`：批量管理切换隐藏排序、显示三按钮；卡片 checkbox 勾选；分组 checkbox 全选/取消/部分选三态；空选点击提示；退出清空选择。
  - `DocumentCard`：`selectable` 时渲染 checkbox 且点选不触发 onOpen。
  - `DocumentPreviewDialog`：重试解析出现在左栏、删除在右栏。
  - 批量下载 hook：拼请求体、触发 `<a download>`。
- 变异验证关键顺序/隔离断言。

## 未决 / 风险

- **ZIP 内存峰值**：首版用「总大小预算 ≤ 100MB」硬校验兜底；若需支持更大批量，后续改流式 ZIP（fflate 异步 `Zip` + 分块 flush 到 `ReadableStream` 响应），属独立增强。
- **下载端点鉴权**：走 `requireMemberAccess`（Cookie 同域），POST + fetch blob；不用 R2 直连 GET，因此无需给 R2 加 GET CORS。
- **部分失败 UX**：解析/删除逐个复用端点，允许部分成功；汇总用轻量文案，不引入全局 toast 体系（仓库现无 toast）——用 DocumentGrid 内 inline 提示区。
- **fflate 依赖**：确认可在 workerd 运行（纯 JS、无 Node 内置依赖），测试在 vitest-pool-workers 下验证打包可用。
