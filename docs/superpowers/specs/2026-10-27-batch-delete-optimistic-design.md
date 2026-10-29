# 批量删除资料：乐观立即移除 + 并发删除

**日期：** 2026-10-27
**范围：** 健康资料页「批量管理 → 删除」。只改前端，后端一行不动。

## 1. 意图与为什么

今天在资料管理页勾选若干份资料、点「批量管理 → 删除」，确认后是一份一份删的，等待体感明显偏长。

根因有两层，前端那层是主因：

1. **串行**：[DocumentGrid.tsx](../../apps/web/src/features/documents/DocumentGrid.tsx) 的 `confirmDelete` 是 `for (const id of ids) await remove.mutateAsync(id)`，墙钟时间 = 每份耗时之和。
2. **每份删除都重取两次列表**：`useDeleteDocument.onSuccess` 调 `invalidateDocumentQueries`，而它同时失效 `documentsQueryKey(memberId)` 与 `["members"]`。于是勾 N 份 = N 次删除往返 **+ N 次文档列表重取 + N 次成员列表重取**，全部串行累积。后端那份删除本身是同步三存储清理（Vectorize → R2 原件+新旧缩略图 → D1），单份并不便宜。

用户要的是「点了就消失，不要等」。

## 2. 目标 / 非目标

**目标**

- 确认删除后，被勾选的卡片**立刻**从资料列表消失，勾选清空。
- 删除请求**并发**执行，墙钟时间约等于一份的耗时，而非 N 份之和。
- 保留现有的失败语义：失败项回到列表、保留勾选、汇总提示「已删除 X 份，Y 份删除失败，请重试」。
- 现有的二次确认框、在途按钮禁用、单文件删除（预览弹窗）行为全部不变。

**非目标**

- 不改后端任何一行：删除语义、隔离守卫、`finalizeDeletion` 的 Vectorize→R2→D1 次序与幂等性一律不动。
- 不新增 `deleting` 中间态 UI。乐观移除后卡片已消失，没有「正在删除」的展示窗口；而 `deleting` 徽标是后端状态（`parse_status`）的映射，前端自造一个会与服务器状态语义脱节。
- 不改批量解析、批量下载。单份删除（预览弹窗）不在本次范围，用户只提了批量。

## 3. 方案取舍

**选定：A — 纯前端乐观移除 + 并发逐个删。**

被否的两条：

- **B（新增后端批量删除端点）**：前端同样乐观移除，但只发一个请求。往返最少，但要动后端 + shared schema + api 测试；且单请求内 N×（3 次 R2 delete + 1 次 Vectorize + D1）逼近 Workers subrequest 预算，批次上限、CPU/内存都要重算。本次收益相对 A 有限（用户感知到的「立即」A 已经给到），不值得引入后端状态空间。
- **C（只把串行改成并发）**：约 30 行，但卡片仍要等所有删除跑完才消失（靠列表重取刷新）。实际等待从几十秒降到几秒，**但不是「立即」**，不满足原始诉求。

A 的取舍要点：请求数仍是 N，服务端总存储操作量不变（只是并行化）。省下来的是**串行累积**与 **N×2 次列表重取**——后者才是耗时的大头。

## 4. 实现

### 4.1 新增 `useBatchDeleteDocuments(memberId)`

放在 [useDocuments.ts](../../apps/web/src/features/documents/useDocuments.ts)，与 `useDeleteDocument` 并列。**不动 `useDeleteDocument`**——单文件删除（预览弹窗）继续用它，行为不变。

```
mutationFn: (docIds: string[]) =>
  并发执行（并发上限 6，见 4.3）api.del(`/api/members/${memberId}/documents/${docId}`)，
  用 Promise.allSettled 收集，**不抛错**，返回 { succeeded: string[], failed: string[] }
```

`Promise.allSettled` 让「部分失败」成为正常返回路径，而不是异常路径——这样 `onError` 只用于「整个 mutation 崩了」（例如网络层整体不可用），「部分失败」走 `onSettled` 的正常分支。

### 4.2 乐观移除（onMutate）

1. `cancelQueries({ queryKey: documentsQueryKey(memberId), exact: true })` —— 在途的列表 GET 必须先取消，否则它带着旧值回来会盖掉乐观值。（与 `useUpdateDocument` / `useRenameConversation` 同一模式。）
2. 取快照 `prevList`。
3. `setQueryData(documentsQueryKey(memberId), …)`：把被删 id 从列表里滤掉。**只改列表缓存，不碰详情缓存**——详情缓存里的文档还在服务端存在期间不该被当成已删。

### 4.3 并发上限 6

不是无上限 `Promise.all`：

- 勾选数无上限（批量下载那边限 100，删除这边没有），100+ 份同时打过来不现实。
- 并发 6 与浏览器同域 HTTP/1.1 的 6 连接上限一致，最坏情况退化为排队而不是报错。
- Worker 侧每个 DELETE 请求各自持有独立 subrequest 预算，并发只是把排队从客户端挪到服务端，总存储操作量不变。

实现：分批切片，每批 6 个并发，批与批之间**不额外等待**（`Promise.all` 批内并发，批间顺序发起即可，避免人为加延迟）。

### 4.4 落地与失败处理（onSettled）

1. **成功项**：从详情缓存里 `removeQueries`（文档已不存在，重取只会拿到 404；与 `useDeleteConversation` 同处理）。
2. **失败项**：从 `prevList` 快照里按 id **并回**列表缓存（不整表回滚——期间可能有别的增删，整表回滚会覆盖掉无关变化），并恢复这些 id 的勾选。
3. **统一失效一次**：`documentsQueryKey(memberId)`（exact）与 `["members"]`（`document_count` 变了），取代原先的 N×2 次失效。
4. **汇总提示**：沿用现有文案「已删除 X 份，Y 份删除失败，请重试」；全成功时不显示提示（现有行为）。

**成员侧栏的 `document_count` 徽标不乐观扣减**：等这一次重取落地后自然更新。它在侧栏成员行上，重取很快，乐观改它会引入额外的回滚分支，收益不抵复杂度。这一点在设计阶段明确，不是遗漏。

### 4.5 在途反馈

删除进行中时，工具栏提示区显示中性色的一行「正在删除 N 份…」，避免用户看见卡片瞬间消失而困惑「是不是卡了/没生效」。现有的 `hint` 区只有 `text-danger` 一种颜色，需要区分「进行中」（中性）与「结果」（danger）两种状态。

按钮在途禁用沿用现有 `batchInFlight`（`deleteRunning`）机制，不变。

### 4.6 二次确认框

不变。文案里的「已勾选的 N 份」仍取 `selectedIds.size`（打开确认框时的真值）。

## 5. 测试

`apps/web/src/features/documents/DocumentGrid.test.tsx` 已有三条删除相关用例，全部保留并继续成立（调用次数、部分失败提示、取消不请求）。新增：

1. **确认后卡片立即消失**：mock `api.del` 返回一个不 resolve 的 promise，点「确认删除」后断言对应卡片已不在 DOM（不必等请求落地）。
2. **并发而非串行**：mock `api.del` 返回可控 promise，断言**第一个**请求未 resolve 时第二个请求已经发出（串行实现下此断言必红）。
3. **失败项回插并保留勾选**：一条成功一条失败 → 失败的那张卡片重新出现在列表、仍在勾选态、提示文案为「已删除 1 份，1 份删除失败，请重试」。
4. **只失效一次列表**：断言 `documentsQueryKey(memberId)` 与 `["members"]` 各被失效一次（不是每份一次）。

`apps/web/src/features/documents/useDocuments.test.ts` 补 `useBatchDeleteDocuments` 的直接用例（乐观移除、并发上限、失败并回）。

## 6. 约束（实现时必须遵守）

- **`/app` 前缀**、路由树、`useMatch` pattern：本改动不新增路由、不改导航，不涉及。
- **隔离**：后端端点与守卫一字不改，前端只改调用编排，不新增任何后端路径。
- **CLAUDE.md 的真空断言警戒**：新写的断言必须先保证集合非空（`toHaveLength(n>0)` 或断言具体 id 集合），不得用空集合上的 `every`/`filter` 断言。
- **中文用例名过滤限制**：api 侧不能按中文名过滤（本次只改 web，无影响；但若补 api 测试须用 ASCII 片段）。
- **不要用 `git stash`** 做变异验证（历史事故：pop 出 M2 旧 stash 覆盖过 CLAUDE.md）。用临时文件编辑。
- 前端测试环境无 jest-dom：`toBeInTheDocument()` 不可用，断言存在性用 `document.body.contains(el)` 或判空。

## 7. 留给实现者的边界

- 只改 `apps/web/src/features/documents/` 下的文件（`useDocuments.ts`、`DocumentGrid.tsx` 及各自测试）。`DocumentPreviewDialog.tsx` 不动。
- 不新增依赖。
- 完成后跑 `pnpm --filter @medory/web test src/features/documents` 与 `pnpm run verify`。
