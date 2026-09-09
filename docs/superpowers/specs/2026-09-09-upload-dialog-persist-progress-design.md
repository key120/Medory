# 上传弹窗进度项持久显示、解析完成即移除 设计

## 背景

上传资料弹窗每次打开都 `queue.reset()`（[UploadProvider.tsx](../../../apps/web/src/features/documents/UploadProvider.tsx) 的 `openUploadDialog`），清空全部进度行。于是关闭弹窗再打开，在途的上传/解析进度就看不见了。

现状的进度项（[useUploadQueue.ts](../../../apps/web/src/features/documents/useUploadQueue.ts)）只跟踪**上传阶段**（preparing/uploading/completing/queued/duplicate/error），终点是「已提交，等待解析」，**不跟踪服务端解析状态**——解析状态另由 [useParseEvents.ts](../../../apps/web/src/features/documents/useParseEvents.ts) 的 SSE 维护在文档列表查询里、经文档卡徽标反映。

## 目标与非目标

**目标**：让上传弹窗成为在途工作的实时追踪器——存在「待处理/上传中/等待解析/解析中」的项时，关闭再打开仍保持显示；某项对应文档**解析落定为任一终态（done/partial/failed）即自动移除**，多项按完成先后逐个消失。

**非目标**：不改服务端、不改 SSE 协议、不改隔离逻辑；不做跨页面重构（不搬动 `useParseEvents` 所有权）；不做刷新/跨会话持久化（保持会话内内存态）。

## 关键决策（brainstorm 定稿）

1. **移除规则**：项对应文档进入解析终态 **done / partial / failed** 即自动移除（用户选定「所有终态都消失」）。进行中的项（上传中、等待解析=pending、解析中=processing）持续显示。
2. **上传失败项保留**：`phase === "error"`（R2 直传/入队失败，**非**解析失败）不属解析终态，且移除会丢掉「重新上传」入口 → **保留带重试**，直到重试成功并解析落定才随之消失。
3. **会话内内存态**：不 `reset` on open；切成员/刷新时随 `UploadProvider`（`key={memberId}`）重建而清空。用户所指是「再次打开弹窗」，非刷新，故不做 storage 持久化。
4. **解析状态就地取用、不搬 SSE**：上传弹窗只能从两个资料页（`MemberView` / `MemberDocumentsView`）打开，二者都挂 `useParseEvents` ⇒ **弹窗可见时 SSE 必活跃、文档列表实时**。`UploadProvider` 只需 `useDocuments(memberId)`（与页面共享同一 query，React Query 去重、不额外发请求）即可拿到实时 `parse_status`，无需把 `useParseEvents` 搬进 Provider、无双 SSE 连接。

## 架构与数据流

```
上传（现有）：preparing → uploading → completing → queued（含 documentId）| duplicate | error
                                                        │
UploadProvider: const { data: documents } = useDocuments(memberId)   ← 与资料页共享缓存
                （资料页的 useParseEvents SSE 持续把 documents 里的 parse_status 刷新）
                                                        │
  effect：对每个有 documentId 的队列项，查 documents 里该文档的 parse_status：
    · pending / processing        → 保留（展示「等待解析」/「解析中」）
    · done / partial / failed     → queue.removeItem(localId)（移除项 + filesRef 条目）
    · 文档尚未出现在列表           → 保留（仍进行中）
  error（上传失败）                → 保留带重试（不看 parse_status）
```

## 组件设计

### `useUploadQueue.ts`
- 新增 `removeItem(localId: string): void`：从 `items` 移除该行，并 `filesRef.current.delete(localId)`（释放重试用的 File 缓存）。对已不存在的 localId 静默 no-op。
- `reset()`：`openUploadDialog` 不再调用它。若全仓再无调用点则删除该导出（连同 `filesRef.clear()`）；worker pool / retry / 并发逻辑不动。
- 返回值新增 `removeItem`。

### `UploadProvider.tsx`
- `openUploadDialog` 去掉 `queue.reset()`，只 `setOpen(true)`。
- 新增 `const { data: documents = [] } = useDocuments(memberId);`（共享缓存）。
- 新增 effect：`documents` 或 `queue.items` 变化时，遍历有 `documentId` 的项，命中终态 `done/partial/failed` 即 `queue.removeItem(item.localId)`。`TERMINAL = new Set(["done","partial","failed"])`。
- 向 `UploadQueueList` 传入解析状态来源：Provider 从 `documents` 派生 `parseStatusByDocId: Map<string, ParseStatus>`（`useMemo`，仅收含 documentId 的映射），作为新 prop 传下去。

### `UploadQueueList.tsx`
- 新增 prop：`parseStatusByDocId: Map<string, ParseStatus>`。
- 每行显示状态改为：`error` → 「上传失败」+ 重试（不变）；上传进行中（preparing/uploading/completing）→ 现有 `PHASE_LABELS` + 进度条（不变）；已上传（queued/duplicate 且有 documentId）→ 用 `PARSE_STATUS_LABELS[parseStatusByDocId.get(docId)]`（「等待解析」/「解析中」），查不到回落「已提交，等待解析」。终态项已被 Provider 移除，不会渲染。
- 汇总行改为反映实时集合，例如：`共 N 份 · 上传中 A · 等待解析 B · 解析中 C · 失败 D`（0 的分段省略）；用 `aria-live="polite"` 不变。

## 错误与边界
- 文档尚未进入列表（上传刚完成、列表未重取）：项保留显示「等待解析」，直到列表出现该文档并推进。（`runTask` 结束已 `invalidateDocumentQueries`，列表会重取。）
- `duplicate`（同 sha 已存在）：其 `documentId` 指向既有文档；按同一规则——既有文档已是终态则该项即刻移除，仍在进行中则跟踪。
- 上传失败项：始终保留带重试，不受 parse_status 影响。
- 解析卡死（processing 长期不落定，如既有 `deleting`/坏部署）：项持续显示「解析中」不移除——符合「只有终态才消失」；会话结束/切成员时随重建清空。
- 移除竞态：effect 多次触发对已移除 localId 的 `removeItem` 为 no-op；React 批处理，收敛。

## 测试（jsdom + Testing Library）
- `useUploadQueue.test.ts`：新增 `removeItem` 删项且清 `filesRef`（删后 retry 该 localId 为 no-op）；确认无遗留的 reset-on-open 断言。
- `UploadProvider` 相关（新逻辑，mock `useDocuments` 返回可控 parse_status）：
  - 文档转 `done` → 对应项被移除；`partial`/`failed` 同样移除。
  - `pending`/`processing` → 项保留，且展示「等待解析」/「解析中」。
  - `error`（上传失败）→ 保留带重试，不因 documents 变化被移除。
  - 多项：先转终态的先移除，其余保留。
  - `openUploadDialog` 打开时**不清空**在途项（曾经 reset 的行为已移除）。
- `UploadQueueList.test.tsx`：给定 `parseStatusByDocId`，已上传项显示解析状态标签；上传中项显示阶段标签 + 进度条；汇总行计数正确。

## 服务端
**无改动**。纯前端队列生命周期 + 展示；解析状态复用既有 SSE/文档查询。

## 风险与取舍
- **上传失败项会话内累积、无手动消除**：保留带重试是明确取舍；如需再加逐行「×」消除，属后续增强，本设计不含。
- **依赖「弹窗仅在有 SSE 的资料页可见」这一前提**：若将来在无 `useParseEvents` 的路由（如会话页）新增上传入口，需同时把解析跟踪搬进 `UploadProvider`（自持 `useDocuments`+`useParseEvents`），否则该页打开弹窗时终态项不会自动移除。此前提已在注释/本节记录。
