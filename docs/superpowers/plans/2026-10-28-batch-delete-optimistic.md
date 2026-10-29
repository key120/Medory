# 批量删除资料即时反馈 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.
> **本项目执行方式：**遵循 `CLAUDE.md`，每个 Task 使用新的 implementer，随后分别做规格合规与代码质量评审；每个 Task 完成后暂停，等待用户确认下一步。全部在主工作区执行，禁止 worktree。本轮仅交付计划。

**Goal:** 在「批量管理 → 删除」确认后立即移除勾选卡片，后台限流并发删除，失败项恢复可重试。

**Architecture:** 新增独立的批量删除 mutation，复用现有单文档 DELETE，先乐观移除列表缓存，再以每批最多 6 个请求执行；整批完成后只同步一次列表与成员计数。用 TanStack Query 的 pending mutation 状态维持成员级隐藏集合，避免在途重取或切页重挂让待删除卡片重新出现。单文档删除和后端清理链路保持原样。

**Tech Stack:** React 18、TypeScript、TanStack Query v5（当前声明 `^5.101.4`）、Tailwind CSS v3、Radix Dialog、Vitest 2.1.0、Testing Library；不新增依赖。

**Spec:** [已批准设计](../specs/2026-10-27-batch-delete-optimistic-design.md)

## Global Constraints

- 业务改动只涉及 `apps/web/src/features/documents/` 下列四个文件；`DocumentPreviewDialog.tsx`、API、shared、数据库、运行时配置与 lockfile 不动。
- `useDeleteDocument` 不动；不新增后端批量删除端点，不把删除清理改成异步后台任务。
- 单个请求仍由后端按 **Vectorize → R2 → D1** 清理；前端立即隐藏不代表原件已完成物理删除。
- 每批最多 **6** 个 DELETE，批间顺序执行，无人为延时；删除选择数不新增上限。超过 6 份的总完成时间仍随批次数增长，不能宣称整批只需一份的时间。
- 失败汇总文案固定为「已删除 X 份，Y 份删除失败，请重试」；进行中文案固定为「正在删除 N 份…」，使用 `text-ink-soft`；失败使用 `text-danger`。
- 成员侧栏 `document_count` 不乐观扣减，整批完成后统一重取。解析/下载互斥机制、按钮样式与二次确认的破坏性操作警告保留。
- 主工作区 `/Users/applewill/AI_Project/Medory` 内逐 Task 执行；每次开始先 `git status --short`，不覆盖其他未提交改动，不使用 `git stash` 或 worktree。
- 测试不访问真实外部服务；过滤命令不加多余的 `--`；无 jest-dom 匹配器，断言禁用读原生 `disabled`。
- 不自动提交、push 或部署。每个 Task 的提交检查点只在用户另行授权后执行，显式暂存本任务文件，提交尾部附 `Co-Authored-By: Claude Opus 5 <noreply@anthropic.com>`。

## Review Focus

1. **删除中触发重取/上传/切页重挂：**待删除卡片保持隐藏，其他文档仍可正常更新；由 Task 1 的在途遮罩测试锁定。
2. **部分失败且列表期间变化：**只补回失败行，不整表回滚、不丢新上传行、不盖掉现存新值；由 Task 1 的合并测试锁定。
3. **全选删除造成空列表：**确认框立即关闭，进行中/失败反馈不被空态吞掉，全成功后才恢复普通空态；由 Task 2 的空态测试锁定。
4. **切换成员或清理认证缓存：**旧批次仍只处理旧成员；晚到失败不得重建已清掉的健康数据或污染新成员 UI；由 Task 1/2 的作用域测试锁定。
5. **删除中改变选择/退出批量管理/再次点击：**不能追加重复删除，结果不能覆盖新选择或强行重开已退出模式；由 Task 2 的交互测试锁定。

---

## 实现前的解释与文件分工

### 设计中需要落成代码的细节

- 「二次确认不变」指**删除前仍须确认、可取消且取消不发请求**。用户确认后立即关闭弹框；不保留原来阻塞到整批结束的模态框。这是实现「不让用户等待」所必需的交互调整。
- `Promise.allSettled` 捕获每份失败；即使完全离线、每份都失败，也应返回 `{ succeeded: [], failed: ids }`，不是整批异常。只有输入/编排异常等才走 mutation 的错误兜底。
- `cancelQueries` 只保护开始时的在途 GET，不能保护**之后**的窗口焦点重取、上传失效与新挂载查询。因此需要 pending ID 遮罩，不能只做一次 `setQueryData(filter)`。
- 保留失败详情缓存直到服务端确认成功；成功详情用 `removeQueries`，不能重取一个已不存在的详情。
- 「回插」不承诺固定 DOM 索引。回插行使用当前排序/分组规则；服务端重取后的状态可能已是 `deleting`，须显示真值而非伪造解析状态。

### 文件地图

| 文件 | 责任 / 所属 Task |
|---|---|
| `apps/web/src/features/documents/useDocuments.ts` | Task 1：批量删除 hook、pending IDs、列表查询遮罩、结算与回滚 |
| `apps/web/src/features/documents/useDocuments.test.ts` | Task 1：直接验证并发、缓存一致性、作用域与结算 |
| `apps/web/src/features/documents/DocumentGrid.tsx` | Task 2：立即关闭确认框、清选/恢复、提示与空态、重复操作保护 |
| `apps/web/src/features/documents/DocumentGrid.test.tsx` | Task 2：真实 hook 的交互及查询联动测试，保留现有排序/分组用例 |
| `.superpowers/sdd/2026-10-28-batch-delete-optimistic/progress.md` | Task 1 起建立本地账本，逐 Task 追加实现/两类评审/验证/用户裁定；不跟踪 |
| `.superpowers/sdd/2026-09-02-m3-feature-polish/progress.md` | Task 3：追加本批测试基线与状态；不改写历史、不声称已部署 |

任务依赖为 **Task 1 → Task 2 → Task 3**，不能并行写同一组文件。计划与 spec 目前均需显式授权后才提交，复选框不是验收证据。

## Task 1: 批量删除 mutation 与成员级乐观状态

**Files:**
- Modify: `apps/web/src/features/documents/useDocuments.ts`（导入、`useDocuments`、在 `useDeleteDocument` 相邻位置新增 hook）
- Test: `apps/web/src/features/documents/useDocuments.test.ts`

**Interfaces:**
- Consumes: `api.del<T>(path: string)`、`documentsQueryKey(memberId)`、`documentQueryKey(memberId, docId)`、`removeDeletedDocumentQuery`、`invalidateDocumentQueries`。
- Produces:
  - `type BatchDeleteResult = { succeeded: string[]; failed: string[] }`。
  - `batchDeleteMutationKey(memberId: string | undefined)` → `readonly ["batch-delete-documents", string | undefined]`。
  - `useBatchDeleteDocuments(memberId: string | undefined)`：`mutateAsync(documentIds: string[]): Promise<BatchDeleteResult>`、`isPending`、`variables` 等标准 mutation 状态。
  - `usePendingBatchDeleteIds(memberId: string | undefined): string[]`：当前成员所有 pending 批次 ID 的去重集合（数组表示），供列表查询与 Grid 复用。
  - `useDocuments(memberId)` 签名不变，但其返回列表不含当前成员 pending 删除 ID。

- [ ] **Step 1: 编写失败测试。**在现有测试文件中增加完整 `DocumentSummary` fixture 与 `deferred<T>()`（返回 `promise/resolve/reject`）辅助函数；QueryClient 禁用 query/mutation retry，每条结束释放 promise、清 client。按以下名字分别写用例，不能只测调用次数：

| 用例名 | 必须证明的断言 |
|---|---|
| `确认后先取消列表查询再乐观移除，详情暂不删除` | seeded A 列表 `[d1,d2,d3]`，调用删除 `[d1,d2]`，DELETE 全部未完成；缓存 ID 恰为 `[d3]`，d1/d2 详情仍存在；`cancelQueries` 带 A 的 exact key 且发生在乐观写入之前 |
| `六份并发，第七份等前批完成后才发出` | 输入 d1…d7，前六个 promise 未完成时调用数恰为 6；只释放其中五个仍为 6；第六个完成才发第七个；任何时刻 active 请求数 ≤6 |
| `重复ID只删一次且空输入不发请求` | `[d1,d1,d2]` 只发 2 个请求、结果不重复；`[]` 返回空结果、不改缓存、不失效 |
| `成功只移除成功详情，整批只失效一次` | d1 成功、d2 失败；删除途中无失效，结算后 A 列表与 members 各一次；d1 详情移除、d2/d3 与 B 的详情不变；无单份 hook 失效 |
| `失败合并保留新上传和当前新值` | 开始前 `[d1,d2,d3]`；期间缓存变 `[d2新版,d3新版,d4新上传]`；d1 成功、d2 失败；最终 ID 恰为 `[d2,d3,d4]`，d2/d3 新值保留，无重复；另测 d2 缺失时才从快照补回 |
| `所有请求失败也返回全部failed并恢复列表` | 每个 DELETE reject；结果 `succeeded=[]`、`failed=[d1,d2]`，列表恢复而不是永久隐藏 |
| `新列表重取和重挂不让删除项复现` | DELETE 挂起；再次 GET 返回旧 d1/d2 + 新 d4，`useDocuments` 结果只有未删项；卸载后以同 QueryClient 重挂仍如此；B 的查询结果完整不变 |
| `结算等待真值重取后才释放pending` | 延迟最后一次列表 GET；DELETE 完成后仍 pending 且隐藏，GET 完成后 pending 清除，失败项可见、成功项不可见 |
| `最终重取失败也不复现成功卡片或重放DELETE` | 删除中先注入包含 d1 的旧列表，d1 DELETE 成功、d2 失败，最后 GET reject；缓存不含 d1，d2 恢复，DELETE 调用总数仍为 2，不把 GET 失败当作整批删除失败 |
| `清理认证缓存后失败不能回填旧资料` | 调用现有 `clearAuthenticatedQueries(qc)` 后再 reject 删除；A list/detail 仍不存在；如同 key 已创建新 Query 对象，也不能把旧快照写入它 |
| `成员缺失拒绝请求，切换成员不改旧请求归属` | undefined 不请求 `/undefined/`；A 批次进行中 rerender 为 B，所有旧请求仍是 A URL、只结算 A key；B seeded cache 完全不变 |

核心断言示例（每个场景先建立上表对应 fixture，不依赖空集合断言）：

```ts
expect(qc.getQueryData<DocumentSummary[]>(documentsQueryKey("member-a"))?.map(d => d.id))
  .toEqual(["d3"]);
expect(delSpy).toHaveBeenCalledTimes(6);
expect(outcome).toEqual({ succeeded: ["d1"], failed: ["d2"] });
expect(qc.getQueryData(documentQueryKey("member-a", "d2"))).toEqual(detail2);
expect(listInvalidations).toHaveLength(1);
expect(memberInvalidations).toHaveLength(1);
```

- [ ] **Step 2: 运行并确认红态。**

```bash
pnpm --filter @medory/web test src/features/documents/useDocuments.test.ts
```

预期：新增导出不存在/行为断言失败，现有 key、下载测试保留。记录实际 exit code；收集失败也记录，随后须验证具体行为红态，不只依赖 import error。

- [ ] **Step 3: 实现上述接口与缓存生命周期。**
  - 使用 `useMutation<BatchDeleteResult, Error, string[], BatchDeleteContext>`，设成员 mutationKey 与 `retry: false`。输入去重保序；空输入 no-op，缺 memberId 在发送前拒绝。
  - 批量按每 6 份切片，用每批 `Promise.allSettled` 收集结果，下一批等本批结束；不调用 `useDeleteDocument.mutateAsync`，否则又引入逐份失效。
  - 每次 mutation 固定其成员身份。当前安装版 `MutationFunctionContext.mutationKey` 可供 `mutationFn/onMutate` 读取本批成员；`onMutate` 的返回上下文保存该成员，结算用此上下文而非 rerender 后的 memberId。按本地类型签名核对，禁止使用组件当前成员代替批次归属。
  - `onMutate` 先取消该成员列表查询，再记录列表快照和该列表 **Query 对象身份**，最后滤掉目标 ID；不修改详情与 members。
  - `usePendingBatchDeleteIds` 用 `useMutationState`，过滤 `mutationKey` + `exact: true` + `status: "pending"`，仅提取该批 ID、合并去重；不新建 query key 族、全局变量或 Provider。`useDocuments` 通过 `select` 过滤此集合，未涉及成员的数据不动。
  - `onSettled` 成功移除成功详情；只在列表仍是开始时那个 Query 对象时，先从当前列表剔除成功 ID，再合并失败快照，当前同 ID 行优先，不整表回滚、不重建已被认证清理的 Query。先剔除成功 ID 可防最后一次 GET 失败后释放遮罩时旧卡片复现。整批编排异常按「全部失败」兜底，但不在无快照时写入健康数据。
  - 结算取消期间新起的旧列表 GET，再调用并 **await** 一次 `invalidateDocumentQueries(qc, 批次memberId)`；pending 遮罩保留到真值重取结束。失败详情按整批一次可选 exact 失效取真值（不移除），成功详情不能失效重取。不得因重取错误把已成功 DELETE 重放或把成功项统统算为删除失败。

- [ ] **Step 4: 运行直接测试与相关原有回归。**

```bash
pnpm --filter @medory/web test src/features/documents/useDocuments.test.ts src/features/documents/useParseEvents.test.ts src/features/documents/DocumentPreviewDialog.test.tsx
```

预期：所有新旧用例通过、exit 0；预览弹窗单删行为不变，SSE 不会把隐藏项追加回来。

- [ ] **Step 5: 两类评审与 Task 检查点。**新 reviewer 分别检查 spec 合规和代码质量，修复后重跑 Step 4，追加本批本地账本。尤其评审 mutation 生命周期、失败合并、认证缓存清理，不只看测试汇总。向用户汇报并暂停；获得提交授权时仅暂存本 Task 两个文件（计划/spec另按授权），正文写清串行与重复重取问题、并发上限、回滚与验证证据。

## Task 2: Grid 即时交互、失败重试与空态

**Files:**
- Modify: `apps/web/src/features/documents/DocumentGrid.tsx`（hook 调用、`confirmDelete`、提示与空态、Dialog）
- Test: `apps/web/src/features/documents/DocumentGrid.test.tsx`

**Interfaces:**
- Consumes: Task 1 的 `useBatchDeleteDocuments(memberId)`、`usePendingBatchDeleteIds(memberId)`、`BatchDeleteResult`。
- Produces: `DocumentGridProps` 与对外组件接口不变；确认后非阻塞、失败恢复勾选并可直接重试，真实数据查询和直接传 props 两种渲染均可验证。

- [ ] **Step 1: 增加/加强交互失败测试。**保持现有取消、部分失败、排序、分组、工具栏样式、解析/下载用例；旧「逐个调 DELETE」改名为「确认后每份均发 DELETE」，不保留串行这一旧方向。
  - `确认后立即关闭弹框，卡片消失且清空勾选`：选 d.jpg/a.jpg，两个 DELETE 都挂起，取消前仍显示完整警告且零请求；确认后验证下列断言，再释放 promise：

```ts
expect(screen.queryByRole("dialog")).toBeNull();
expect(renderedNames()).toEqual(["b.jpg", "c.jpg"]);
expect(screen.getByText("已选 0 份")).not.toBeNull();
expect(screen.getByRole("status").textContent).toBe("正在删除 2 份…");
expect(screen.getByRole("status").className).toContain("text-ink-soft");
expect(delSpy).toHaveBeenCalledTimes(2); // 两个都未 resolve，证伪串行
```

  - `失败卡片回插且重试只删除失败项`：d 成功/a 失败，结束后文件名恰为 a/b/c、a checkbox.checked 为 true、其余未选；提示「已删除 1 份，1 份删除失败，请重试」，再确认只新增 a 的一次请求。另覆盖两份全失败。
  - `全选删除中仍显示提示，全成功后普通空态`：全选四份、DELETE 挂起，卡片数 0 但中性 status 存在，不渲染空列表的全选已勾选态；全部成功后提示消失、显示「还没有医疗资料」。同 fixture 全部 reject 后四张卡与失败提示都回来。
  - `分组模式也立即移除，失败按原排序回组`：就诊时间与机构/就诊时间两种模式均验证选中项消失、空组不显示、失败回插正确组；原 `sort/collapsedGroups` 不重置。
  - `删除中三按钮互斥，退出模式不取消请求`：解析/下载/删除原生 disabled 都为 true；快速再次确认不新增请求；允许退出批量模式，进行中 status 仍显示，完成不强行重新开启模式/恢复已清选择。
  - `删除中勾选其他卡片不会被失败结果覆盖`：未删项 b 新勾选，a 失败后保留 b 并加 a；若退出过批量模式，按退出语义不自动重新勾选。
  - `切成员与切页不污染新的Grid`：A 挂起时 rerender B，释放 A 失败，B 文件/选择/提示不变化；A 组件卸载后请求继续，切回 A 在途项仍隐藏且操作互斥。
  - `真实列表hook联动，而非仅静态props自洽`：本测试文件增加 wrapper 组件调用生产 `useDocuments(memberId)` 后传给 Grid，以同 QueryClient + `api.get/api.del` 桩验证立即移除→期间新 GET 旧值仍隐藏→最终失败回插；失效 A 列表和 members 恰各一次。禁止 mock 掉新删除 hook。

测试辅助：让 `renderWithClient` 额外返回 `queryClient`（保留 wrapper/rerender 行为）；全部删除后的断言用 `queryAllByTestId` 或具体文件名，不能让 `getAllByTestId("doc-grid")` 在零网格时先 throw。

- [ ] **Step 2: 运行并确认红态。**

```bash
pnpm --filter @medory/web test src/features/documents/DocumentGrid.test.tsx
```

预期：新交互断言失败，尤其确认框仍在/选中卡片仍在；不得只靠 helper 编译错误判定红态。

- [ ] **Step 3: 接入批量 hook 与状态展示。**
  - 不再使用 Grid 原来的 `useDeleteDocument`/逐份循环；一次 `remove.mutateAsync([...selectedIds])`，保存本批 IDs 与起始成员。
  - 点击确认的同一同步块：关闭 Dialog、清当前选择、清旧结果提示、置本地启动锁（ref 防快速双击）。`try/finally` 保证整批异常也释放锁，不产生未处理 rejection。
  - `batchInFlight` 保持解析/下载互斥，删除状态由本地启动锁与当前成员 pending 批次共同决定，不能只依赖本组件 hook（切页重挂后 hook 可能是新实例）。删除进度 N 取 pending IDs/本批快照，不取已经清空的 `selectedIds.size`。
  - Grid 对传入 `documents` 再按 pending IDs 过滤为 `visibleDocuments`，排序/分组/全选/计数统一使用它；这也覆盖直接 props 渲染测试。不要把本地过滤结果当服务端已经清理成功。
  - 完成后仅在仍是原成员、原挂载且未退出该次批量模式时，以集合并集恢复失败选择；不能覆盖删除中另选的未删项。使用成员与模式世代 ref/挂载标志保护 async 收尾，不用闭包中的旧 batchMode 决定是否重选。
  - 进行中 status 与结果 hint 分开表达：进行中 `text-ink-soft`，失败 `text-danger`；无论 batchMode 或 visibleDocuments 是否为空都可显示。只有没有在途删除且确实空列表时进入原始普通空态；空列表不渲染零长度全选 checkbox。确认前的 Dialog 文案、取消、破坏性按钮样式不变；移除「删除中阻止关闭模态框」这一过时逻辑。
  - 保留未选择提示「请先勾选资料文件」、失败汇总及所有原按钮配色/间距，不顺手改其他 UI。

- [ ] **Step 4: 跑本文件与完整资料功能回归。**

```bash
pnpm --filter @medory/web test src/features/documents
```

预期：全部通过、exit 0；相对此前实跑 13 文件/158 用例新增测试，不能把旧计数硬当最终基线；须核对当前实际收集数。未执行浏览器布局验证时如实标记，不凭 jsdom 声称视觉验收。

- [ ] **Step 5: 两类评审与 Task 检查点。**规格 reviewer 关注确认前/后行为和全删空态；质量 reviewer 关注异步收尾、hook/props联动与成员隔离。修复、重跑 Step 4、追加账本，向用户汇报后暂停。仅在提交获授权时显式暂存本 Task 两文件，消息写清失败回插和测试证据。

## Task 3: 全量门禁、变异检查与交付

**Files:**
- Read/Verify: 本批四个源/测试文件与 git diff。
- Update: 本批本地 SDD 账本、功能优化账本（只追加证据）。

**Interfaces:**
- Consumes: Task 1/2 实现、逐 Task 规格合规/质量评审结果。
- Produces: 实跑门禁、关键测试能证伪错误实现的证据；代码/提交/部署/用户验收状态分别报告。

- [ ] **Step 1: 执行关键变异。**每次先保存当前文件副本，临时编辑一个变异、运行相应单文件测试、记录确实失败，随即恢复；不得 stash、整仓回退或破坏无关改动。
  1. 并发改为一次 1 份 → Task 1 的六并发与 Grid 未完成时第二请求断言红。
  2. 删除 pending IDs 遮罩 → Task 1 的新 GET/重挂防复现断言红。
  3. 失败用整表快照覆盖当前缓存 → Task 1 的新上传/新版保留断言红。
  4. 恢复确认框等删除完成才关、或恢复空态提前 return → Task 2 的立即关框/全删提示断言红。
  5. 每份成功调用 `invalidateDocumentQueries` → 统一一次失效断言红。
  6. 去掉认证清理后的 Query 身份校验 → 旧数据不能回填断言红。

- [ ] **Step 2: 恢复后运行全仓验证。**

```bash
pnpm run verify
```

预期：三个 workspace typecheck 与 shared/API/web 全部测试通过、exit 0；API 无 `Errors` 或 `Isolated storage failed`。耗时预计超过两分钟则后台执行，等完成通知，不循环轮询。不为已知兼容日期告警修改配置。

- [ ] **Step 3: 单独检查生产构建。**

```bash
pnpm build:web
```

预期：Vite 生产构建成功、exit 0；此命令不是部署，不运行 wrangler 或远程迁移。

- [ ] **Step 4: 最终评审与证据记录。**对本批完整 diff 做整批评审；`git diff --check` 与文件范围核对无误。账本记录红/绿测试、变异、全量实际文件/用例数、构建结果及未做的验证；功能优化账本追加当前基线，部署栏明确「未部署」。如门禁发现问题，修复后重跑受影响测试及完整门禁。

- [ ] **Step 5: 交付并等待下一项授权。**向用户展示 diff，说明立即隐藏与真实删除的区别、最大 6 并发、失败回插、实测结果。用户未授权提交/部署则停在工作区；不把门禁通过写成用户已验收或启动 M4。

## 计划自检结论

- spec 目标、非目标、失败回滚、一次性失效、并发 6、进行中提示、单删不变都有明确 Task 和测试。
- 开始时 cancel 与后来 refetch 的差别、全删空态、切成员/认证清理均已补入原四文件内，不扩成后端任务。
- 跨 Task 接口统一：`useBatchDeleteDocuments` 输入为 `string[]`，结果为 `BatchDeleteResult`；失败状态不伪造成成功，Grid 不自行改写文档解析状态。
- 执行按 Task 暂停；提交、部署与浏览器用户验收均未被本计划自动授权。
