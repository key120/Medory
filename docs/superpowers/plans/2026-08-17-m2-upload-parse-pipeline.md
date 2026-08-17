# Medory M2 · 文件上传 + 解析流水线 — 实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.
>
> **默认执行方式（硬规则）**：本项目所有开发任务默认采用 `superpowers:subagent-driven-development` 逐任务推进——每个 Task 派发一个全新 implementer 子代理实现，随后做 task review（规格合规 + 代码质量），全部完成后再做一次整分支终审。只有用户明确指定其他方式时才偏离。
>
> **子代理隔离方式（2026-08-17 更新）**：多子代理并行时优先用 **git 分支**隔离各自改动（可含远程分支），任务完成后合并回主分支；仅在确有必要时才用 `git worktree`。这解除了此前 `2026-08-13-member-edit-delete-sidebar` 因 worktree 禁令导致的 Task 1 BLOCKED 状态。

**Goal:** 打通「浏览器直传 R2 → 入队 → 两阶段解析（vision 转录 + text 结构化）→ 写 D1 → 分块 embedding 入 Vectorize（带 `member_id`）」的完整异步流水线，并在前端落地拖拽批量上传、解析状态实时反馈与资料缩略图网格。

**Architecture:** 上传不经 Worker 请求体：前端向 `presign` 换取 R2 presigned PUT URL（Worker 用 aws4fetch 以 R2 S3 API 凭证签发）直传，再调 `complete` 让 Worker 校验 R2 对象与 sha256 后投递 Queue。同一个 Worker 既是 HTTP 入口也是 Queue consumer（`export default { fetch, queue }`），consumer 内做「vision 转录 → text-only 结构化 → 写 D1 → 分块 embed → Vectorize upsert」。所有模型调用经 `services/llm/` 薄适配层（OpenAI 兼容协议 + AI Gateway），provider 由 Secret 与 model 变量切换。文档与片段全部携带 `member_id` 冗余字段，隔离防线从 M1 的两道扩展为三道（新增 `requireDocumentAccess` + 检索侧越界断言的地基）。

**Tech Stack:** Hono · Cloudflare Workers Static Assets · D1 · R2 · Vectorize · Queues · Workers AI(可选 embed) · AI Gateway · aws4fetch 1.0.20 · unpdf 1.8.1 · heic2any 0.0.4 · Zod(前后端共享) · React 18 · React Router v6 · TanStack Query v5 · Tailwind CSS v3 · shadcn/ui · Vitest + @cloudflare/vitest-pool-workers

***

## Global Constraints

以下为贯穿全项目的硬约束，每个任务隐含遵守（数值直接摘自 `docs/superpowers/specs/2026-08-07-medory-design.md` 与 `CLAUDE.md`）：

- **成员隔离是第一性约束**：返回成员 A 的数据时绝不掺入成员 B 的。极端情况宁可报错（`CrossMemberLeakError`）也不返回可能污染的结果。
- **memberId 铁律**：只能从 URL 参数经 `requireMemberAccess` 校验后由 `c.get("memberId")` 取；**禁止**从 request body / query 读取。M2 新增的 `docId` 同理——必须过 `requireDocumentAccess`，不能只信任资源 ID。
- **无权访问与不存在统一 404**：一律 `{ error: "NOT_FOUND" }`，不泄露资源是否存在。沿用 M1 错误码风格：`VALIDATION` / `NOT_FOUND` / `UNAUTHORIZED` / `CONFLICT`，形如 `c.json({ error: "CODE" }, status)`。
- **冗余隔离字段必填**：`documents.user_id`、`chunks.member_id`、`document_facts.member_id` 均为防御性冗余，写入时必须填真实值，不得留空或用占位。
- **Vectorize metadata 必带**：每个向量的 metadata 必须含 `member_id`、`document_id`、`doc_date`，`member_id` 是检索期过滤的依据。被过滤的属性**必须预先建 metadata 索引**（Task 3 Step 6），否则过滤静默失效。
- **向量 ID 必须确定性**：`chunks.id` 与 Vectorize vector id 统一为 `` `${documentId}:${seq}` ``（seq 从 0 起）。原因是 Vectorize **只有** **`deleteByIds`，没有 delete-by-metadata-filter**——确定性 ID 让「删除某文档的全部向量」无需先查询索引即可重建 ID 列表。重解析统一用 `upsert`（同 ID 整条替换），天然幂等。单次 `deleteByIds` 上限 1000 个 ID，需分批。
- **Vectorize 写入是异步最终一致**：`insert`/`upsert`/`deleteByIds` 立即返回 `mutationId`，通常要**数秒**才可被查询命中。因此禁止在测试里对真实索引做写后立即读的断言；线上验收（Task 12）查向量时也要留出等待。
- **embedding 输入长度**：若 `EMBED_MODEL` 为 `@cf/baai/bge-m3`，输入上限是 **512 token**、输出 **1024 维**、单次 `run()` 最多 **100 条**文本。中文约 1 字 ≈ 1 token，故 800 字符的块可能超限——必须传 `truncate_inputs: true` 让超长块降级截断而不是抛错。截断只影响该块的检索召回，不影响 D1 里的全文与引用原文。
- **全文兜底不可破**：即使第 2 层 payload 与第 3 层 facts 全部提取失败，`content_md` 仍必须完整入库、分块、向量化。`partial`（有全文无结构化）**仍参与检索**；只有 `failed`（连全文都没拿到）完全排除。
- **上传限制**：单文件 ≤ **20MB**，单次 ≤ **20 个文件**；接受 `image/jpeg`、`image/png`、`image/webp`、`image/heic`、`application/pdf`。HEIC 前端用 `heic2any` 转 JPEG 后上传。
- **分块参数**：目标 **800** 字符、上限 **1200**、相邻重叠 **100** 字符；按 Markdown 标题与表格边界优先切分；每块前拼上下文头 `[{成员名} · {doc_date} · {institution} {department} · {文档类型中文名}]` 且上下文头**一并进 embedding**；表格切块时表头随每块携带。
- **Queue 消息幂等**：`documents.parse_generation` 是每次 complete/reparse 的服务端 generation；Queue 消息必须携带它。consumer 再通过 `parse_claimed` 的条件更新原子领取同一 generation，重复/旧消息 ack 后退出，不调用 R2/模型；可重试失败释放 claim 后再让 Cloudflare redelivery。
- **删除与解析竞态**：删除先以 generation CAS 标记 `deletion_requested=1`，consumer 在任何 D1/Vectorize 写入后再次校验 generation；若发现删除已请求，必须删除本次产生的精确 vector ids，再结束。D1 删除只能发生在 Vectorize 清理成功之后。
- **Queue 配置**：`max_batch_size = 1`、`max_retries = 3`、`max_concurrency = 3`、`dead_letter_queue = "medory-parse-dlq"`。规格写的 `message_timeout = 300000` 不是当前 Wrangler push consumer 支持的配置键，按偏差记录 #6 处理。
- **Vectorize 配置**：`dimensions` 与 embedding 模型输出一致（bge-m3 = **1024**），`metric = "cosine"`，metadata 索引 `member_id`、`doc_date`。
- **模型调用统一出口**：全部经 AI Gateway 与 `services/llm/` 的 `chat` / `vision` / `embed` 三能力接口；每个能力有独立 Gateway base URL、model 与可选 API key Secret，未配置专用 key 时回落到公共 `LLM_API_KEY`。厂商逻辑不得扩散到业务层。
- **单元测试不得调用外部模型或远程资源**：测试一律注入 fake provider / fake Vectorize，保证 CI 离线可跑、零成本。
- **数据契约单一数据源**：前后端共享类型/校验统一放 `packages/shared`，新增契约先改这里再改消费者。
- **前端设计基线**：严格遵循项目根 `DESIGN.md`。核心 token：Starbucks Green `#006241`(brand)、Green Accent `#00754A`(accent/CTA)、House Green `#1E3932`(house)、暖奶油底 `#f2f0eb`(canvas)、正文 `rgba(0,0,0,0.87)`(ink)、次要文本 `rgba(0,0,0,0.58)`(ink-soft)、错误红 `#c82014`(danger)；卡片 `rounded-card`(12px) + `shadow-card`；按钮 `rounded-pill`(50px)；缩略图网格用 \~343px 瓦片的 3–5 列响应式栅格；间距节奏以 16px 为基准单位。
- **Worker 配置锁定**：`compatibility_date = "2026-01-01"`，`compatibility_flags = ["nodejs_compat"]`。
- **技术栈锁定**（勿擅自替换）：React Router v6 · TanStack Query v5 · Tailwind v3 · shadcn/ui · Zod；Vite 保持 5.x。
- **pnpm allowBuilds**：新增带安装期脚本的依赖必须同步登记到 `pnpm-workspace.yaml` 的 `allowBuilds`，否则 CI 的 frozen install 会因 `ERR_PNPM_IGNORED_BUILDS` 失败。
- **验证命令**：提交前跑 `pnpm run verify`（注意用 `run`）。
- **提交规范**：每个 commit message 末尾附 `Co-Authored-By: Claude Opus 4.8 <noreply@anthropic.com>`。

***

## 与规格的偏差记录（用户 2026-08-17 确认）

按 `docs/superpowers/specs/2026-08-07-medory-design.md`「与规格冲突需记录」要求，M2 有以下七处明确偏差：

| # | 规格原文                                                           | M2 实际做法                                                                                                                                    | 理由                                                                                                                                                                                    |
| - | -------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1 | §4.2「文本层为空(扫描件) → 转图逐页走 vision」                                | **M2 不支持无文本层的扫描件 PDF**：检测到文本层不足时置 `parse_status = 'failed'`、`parse_error = 'SCANNED_PDF_UNSUPPORTED'`，文件仍可见/可下载/可重试。图片与有文本层 PDF 正常走通。      | `unpdf` 的 `renderPageAsImage` 明确只支持 Node.js 与浏览器（需 `@napi-rs/canvas` 原生模块），**Cloudflare Workers 内无法渲染 PDF 页面为图片**。扫描件支持推迟到 M4（届时可选前端 pdf.js 渲染页图上传）。                                  |
| 2 | §4.1「Worker 算 r2\_key…返回 presigned PUT URL」                    | 保留浏览器直传，但需**额外的 R2 S3 API Token**（Access Key ID + Secret Access Key）作为 Worker Secret，用 `aws4fetch` 签发；并需为 R2 桶配置 CORS 允许来自应用源的 PUT。        | R2 的 Workers binding（`env.BUCKET`）**没有**签发 presigned URL 的能力，presign 必须走 R2 的 S3 兼容 API + SigV4 签名。规格未提及此凭证依赖。                                                                        |
| 3 | §11 开放问题 1「具体模型 provider / 模型名 / BASE\_URL / API Key」          | 计划中以**配置占位**形式落地（`llm/config.ts` + Secret 名 + `vars` 中的 model 变量），单元测试全部用 fake provider；真实凭证在 Task 12 现场验收时由用户写入。                          | 用户选择「留占位，执行时再给」。这样计划不被凭证阻塞，且换 provider 零代码改动（符合 §9.1「配置单一收敛点」）。                                                                                                                       |
| 4 | §4.1「sha256 命中时返回 `{ duplicate: true }`，前端提示『已有相同文件，确认继续上传吗？』」 | **重复文件不再提供「继续上传」**：presign 返回 `duplicate: true` + 既有 `document_id` + `upload_url: null`，前端改为提示「该成员已有相同文件」并给出「查看」；若既有文档是 `failed`，则给「重试解析」。 | 规格 §3.1 自己定义了 `CREATE UNIQUE INDEX idx_docs_dedup ON documents(member_id, sha256)`。这两条互相矛盾——唯一索引使「同成员再插入一条相同 sha256」根本不可能成功。以唯一索引为准（同成员同内容就是同一份资料，重复入库还会重复付解析费）；把 UX 改成更有用的「查看 / 重试」。 |
| 5 | §4.2 步骤 5 与 §7「`documents/events` SSE 解析状态实时推送」                | 保留该 SSE 端点与 URL 契约，但**服务端实现为按 2 秒轮询 D1 后推送变更**，全部文档进入终态或超过 5 分钟即关闭。                                                                        | MVP 明确不使用 Durable Objects（§2.2），而 Queue consumer 与 SSE handler 是两次独立的 Worker 调用，**没有跨调用的发布订阅通道**。轮询 D1 是不引入 DO 的唯一可行实现，对外契约与观感不变。                                                     |
| 6 | §9.1 Queue consumer 配置包含 `message_timeout = 300000`            | **不写该键**；保留 `max_batch_size=1`、`max_retries=3`、`max_concurrency=3` 与 DLQ。                                                                  | 当前 Wrangler push Queue consumer schema 不支持 `message_timeout`；写入会导致配置校验失败。单消息解析通过 Queue 重试和 Worker 平台执行限制控制。                                                                           |
| 7 | §9.1 示例把 `dimensions` / `metric` 放在 `[[vectorize]]` 中          | `wrangler.toml` 只写 binding/index\_name；`1024` + `cosine` 在 `wrangler vectorize create` 命令中指定。                                              | 维度和 metric 是索引创建属性，不是 Worker binding 配置字段。                                                                                                                                            |
| 8 | §4.5「Queue max\_retries=3，三次失败进死信队列」                           | 应用层第三次失败时写 `failed` 并 ack，因此业务失败不会进入 DLQ；DLQ 只接收 Worker 崩溃、超时或 handler 无法完成 ack/retry 的平台级失败。                                              | 同一消息既不能被应用层 ack 又进入 DLQ。明确这一区分，避免文档承诺不可能的双重行为。                                                                                                                                        |
| 9 | §4.5 parse\_status 五态                                          | 内部增加 `deleting`，并增加 `parse_generation` / `deletion_requested` 控制字段；对外 UI 显示“正在删除”。                                                         | 防止解析 consumer 与删除并发时在 D1 删除后重新写入孤儿 Vectorize 向量。                                                                                                                                      |

***

## 需要你在场的交互步骤

以下步骤依赖你的账号权限或凭证，implementer 子代理无法独立完成，执行到对应 Task 时会暂停等你：

- **Task 3（远程资源创建）**：创建 R2 桶、Vectorize 索引与 metadata 索引、Queue 与死信队列。命令在 Task 3 内逐条给出，需已登录的 Cloudflare 账号。
- **Task 3（R2 S3 API Token）**：在 Cloudflare Dashboard → R2 → Manage R2 API Tokens 创建 token，取得 Access Key ID 与 Secret Access Key，然后 `wrangler secret put R2_ACCESS_KEY_ID` / `wrangler secret put R2_SECRET_ACCESS_KEY`，并同步写入本地 `apps/api/.dev.vars`（已 gitignore）。
- **Task 3（R2 CORS）**：为 `medory-files` 桶配置 CORS，允许生产 Worker 源与 `http://localhost:5173` 的 `PUT`。
- **Task 7（模型凭证）**：至少写入 `LLM_API_KEY`；如 chat/vision/embed 采用不同 provider，再分别写入 `CHAT_API_KEY`、`VISION_API_KEY`、`EMBED_API_KEY`。三个 `*_GATEWAY_BASE_URL`、三个 model vars 是非敏感配置，写入 `wrangler.toml` 的 `[vars]`。统一 endpoint 以 `/compat` 结尾；custom provider 也必须填写 Gateway 下的 endpoint，禁止直连 provider。
- **Task 12（现场验收）**：需要真实模型凭证 + 已登录 Cloudflare，用 chrome-devtools 走完「上传单张化验单照片 → 目标 30s 内出结构化字段与全文（provider 冷启动/限流时以状态可持续更新为准）→ Vectorize 查到带正确 member\_id 的向量 → 左树出现『健康资料』」全链路。

***

## M1 已落地的可消费接口（本计划的地基）

M2 只在此基础上叠加，不重写既有代码。以下签名逐字可用：

**apps/api**

- `apps/api/src/index.ts`：`const app = new Hono<AppEnv>()`；已挂 `/api/health`、`/api/auth`、`/api/members`（`app.use("/api/members/*", requireAuth)` + `app.use("/api/members", requireAuth)`）；**当前** **`export default app`**。
- `apps/api/src/types.ts`：`export interface Env { DB: D1Database; JWT_SECRET: string }`；`export interface AppVariables { userId: string; user: UserPublic; memberId: string }`；`export type AppEnv = { Bindings: Env; Variables: AppVariables }`。
- `apps/api/src/middleware/require-auth.ts`：`export const requireAuth: MiddlewareHandler<AppEnv>`，写入 `userId`、`user`；失败 401 `{ error: "UNAUTHORIZED" }`。
- `apps/api/src/middleware/require-member-access.ts`：`export const requireMemberAccess: MiddlewareHandler<AppEnv>`，读 `c.req.param("memberId")`，校验属于 `c.get("userId")`，写入 `c.set("memberId", memberId)`；失败 404 `{ error: "NOT_FOUND" }`。
- `apps/api/src/routes/members.ts`：`export const members = new Hono<AppEnv>()`；内部有 `MemberRow` 接口、`parseJsonArray(s)`、`rowToDetail(r)`、常量 `SELECT_COLS`；`GET /` 目前返回 `document_count: 0` / `conversation_count: 0`（M2 Task 5 改为真实 COUNT）。
- `apps/api/test/helpers.ts`：`extractSessionCookie(res)`、`registerUser(app, env, email, password?) → { userId, cookie }`。
- `apps/api/test/env.d.ts`：`interface ProvidedEnv extends Env { TEST_MIGRATIONS: D1Migration[] }`。
- `apps/api/vitest.config.ts`：`defineWorkersConfig`，`poolOptions.workers.main = "./src/index.ts"`，`miniflare` 显式配 `compatibilityDate` / `compatibilityFlags` / `d1Databases: { DB: ":memory:" }` / `bindings: { TEST_MIGRATIONS, JWT_SECRET }`（**与 wrangler.toml 解耦，勿改回读取 wrangler.toml**）。
- `apps/api/migrations/`：`0001_init.sql`、`0002_users_members.sql`（M2 新增 `0003_*`）。
- 既有测试全部通过 `import app from "../src/index"` + `app.request(path, init, env)` 调用。

**packages/shared**

- `packages/shared/src/index.ts` 是 barrel：`export * from "./health" | "./auth" | "./member"`。
- `member.ts`：`createMemberSchema` / `updateMemberSchema` / `MemberDetail` / `MemberSummary`（后者含 `document_count`、`conversation_count`）。

**apps/web**

- `apps/web/src/lib/api.ts`：`ApiError(status, code)`；`api.get/post/patch/del`，全部 `credentials: "include"`、相对 `/api/*` 路径。**注意现有客户端只处理 JSON，M2 的直传 PUT 与 SSE 不走它。**
- `apps/web/src/features/members/useMembers.ts`：`useMembers()`(key `["members"]`)、`useMember(id)`(key `["member", id]`)、`useCreateMember`、`useUpdateMember`、`useDeleteMember`、`removeDeletedMemberQuery(qc, id)`。mutation 后同时失效 `["members"]` 与 `["member", id]`。
- `apps/web/src/routes/AppShell.tsx`：两栏外壳；`collapsed` 状态；`members.length === 0 && !isLoading` 时渲染 `EmptyState`，否则 `memberId ? <Outlet/> : 提示语`。
- `apps/web/src/features/members/MemberTree.tsx`：`MemberTree({ members, activeMemberId, onEdit, onDelete })` → 渲染 `MemberRow` 列表。
- `apps/web/src/features/members/MemberRow.tsx`：`MemberRow({ member, active, onNavigate?, onEdit, onDelete })`，内部 `NavLink to={/members/${member.id}}`。
- `apps/web/src/routes/MemberView.tsx`：档案详情，含 `InfoCard`、`genderLabel`；底部有「资料上传与 AI 咨询即将上线（M2 / M3）」占位块 —— M2 Task 10 替换它。
- `apps/web/src/components/ui/`：`button` / `dialog` / `dropdown-menu` / `input` / `label` / `popover`（shadcn 手工降级版）。
- `apps/web/vite.config.ts`：`@` → `./src` 别名；`server.proxy["/api"] → http://localhost:8787`；`test.environment = "jsdom"`、`restoreMocks`、`clearMocks`。
- `apps/web/tailwind.config.ts`：已定义 `brand/accent/house/canvas/card/ink/ink-soft/danger/green-light`、`rounded-pill|card`、`shadow-card|lift`、`tracking-tightish`。

**根脚本**：`pnpm run verify` = `pnpm -r typecheck && pnpm test`（`pnpm test` = API 测试 + Web 测试）；`pnpm build:web`；`pnpm dev:api`；`pnpm dev:web`；`pnpm --filter @medory/api migrate:local|migrate:remote`。

**M2 开工前基线（2026-08-17 实测）**：`pnpm run verify` 退出码 0 —— 3 包 typecheck 通过，API 测试与 Web 测试（8 文件 / 33 用例）全绿。M2 任何 Task 结束时 verify 必须仍为绿。

***

## 两个必须在实现中处理的既有代码陷阱

这两处不是新功能，而是 M2 接入时会踩到的坑，实现者必须按此处理（对应 Task 已标注）：

1. **`export default app`** **与 Queue consumer 冲突（Task 9）**：当前精确搜索命中 4 个既有测试文件，它们都靠 `import app from "../src/index"`（或 `../../src/index`）+ `app.request(...)` 工作：`health.test.ts`、`isolation.test.ts`、`routes/auth.test.ts`、`routes/members.test.ts`。一旦为了挂 queue handler 把默认导出改成 `{ fetch, queue }` 对象，`app.request` 就消失。因此 Task 9 必须同时：把 Hono 实例改为**具名导出** `export const app`，默认导出改为 worker handler，并把这些测试改成具名 import；Task 5 后新增的 routes tests 从一开始就使用具名 import。
2. **`useMatch("/members/:memberId")`** **是精确匹配（Task 11）**：`AppShell.tsx:20` 用 `useMatch("/members/:memberId")` 推导 `memberId`，字符串形式默认 `end: true`，**不会匹配** **`/members/:id/documents`**。若不改，新增的「健康资料」路由会因 `memberId` 为 undefined 而落到 `从左侧选择一个档案` 分支，Outlet 根本不渲染。Task 11 必须改为 `useMatch({ path: "/members/:memberId", end: false })`。

***

## 文件结构（M2 产出）

```C
packages/shared/src/
  index.ts                      # 改：barrel 追加 export * from "./document"
  document.ts                   # 新：文档契约单一数据源 —— 上传限制常量、
                                #   doc_type 枚举与中文名、parse_status 枚举、
                                #   presign 请求/响应 schema、DocumentSummary/Detail、
                                #   7 种 payload schema、fact schema

apps/api/
  wrangler.toml                 # 改：追加 R2/Vectorize/Queues/AI 绑定与 [vars]
  .dev.vars                     # 改：追加 R2 与 LLM 凭证（gitignore，不入库）
  package.json                  # 改：追加 aws4fetch / unpdf 依赖
  migrations/
    0003_documents_chunks_facts.sql   # 新：documents + chunks + document_facts
  src/
    types.ts                    # 改：Env 追加 BUCKET/VECTORIZE/PARSE_QUEUE/AI
                                #   与 vars/secrets；AppVariables 追加 docId
    index.ts                    # 改：具名导出 app + 默认导出 { fetch, queue }
    queue.ts                    # 新：Queue consumer —— 解析流水线编排与状态机
    middleware/
      require-document-access.ts # 新：第 2 道防线的文档形态
    routes/
      documents.ts              # 新：presign/complete/list/detail/file/reparse/delete
      document-events.ts        # 新：SSE 解析状态推送
    services/
      storage.ts                # 新：r2Key 组装 / presign PUT / head / 删除前缀
      chunking.ts               # 新：纯函数分块（独立可测，无 IO）
      pdf.ts                    # 新：unpdf 文本层抽取 + 充足性判定
      parser.ts                 # 新：④a vision 转录 + ④b text 结构化
      indexer.ts                # 新：分块→embed→Vectorize + chunks/facts 落库
      llm/
        types.ts                # 新：LLMProvider 接口（chat/vision/embed）
        config.ts               # 新：唯一收敛点，从 env 组装 provider
        openai-compatible.ts    # 新：OpenAI 兼容实现，经 AI Gateway
    prompts/
      transcribe.ts             # 新：④a vision prompt（忠实转录，不解读）
      structure.ts              # 新：④b prompt，按 doc_type 注入 schema
    config/
      doc-type-schemas.ts       # 新：7 种 doc_type 的 payload schema + 中文名
      medical-terms.ts          # 新：name_norm 归一化词典（约 30 项高频指标）
  test/
    fakes.ts                    # 新：fake LLMProvider / fake Vectorize / R2 助手
    services/chunking.test.ts   # 新
    config/medical-terms.test.ts# 新
    services/parser.test.ts     # 新
    services/indexer.test.ts    # 新
    routes/documents.test.ts    # 新
    queue.test.ts               # 新
    isolation.test.ts           # 改：扩充文档维度红线（红线 5–8）
    health.test.ts              # 改：import { app }
    routes/auth.test.ts         # 改：import { app }
    routes/members.test.ts      # 改：import { app }

apps/web/
  package.json                  # 改：追加 heic2any
  src/
    main.tsx                    # 改：新增 /members/:memberId/documents 路由
    lib/
      sha256.ts                 # 新：浏览器端 WebCrypto sha256（hex）
    features/documents/
      docLabels.ts              # 新：doc_type / parse_status 中文标签与徽标色
      useDocuments.ts           # 新：列表/详情 query + 删除/重试 mutation
      uploadFile.ts             # 新：纯上传流程（校验→HEIC 转码→presign→PUT→complete）
      useUploadQueue.ts         # 新：并发 3 的上传队列与进度状态
      useParseEvents.ts         # 新：SSE 订阅解析状态并失效 query
      UploadDropzone.tsx        # 新：拖拽区 + 多选 + 前端校验提示
      UploadQueueList.tsx       # 新：上传中/解析中进度条列表
      DocumentCard.tsx          # 新：缩略图瓦片 + 状态徽标
      DocumentGrid.tsx          # 新：缩略图网格 + 按时间/医院排序
      DocumentPreviewDialog.tsx # 新：原件预览 + 删除 + 解析失败重试
    routes/
      MemberDocumentsView.tsx   # 新：「健康资料」视图（网格 + 上传入口）
      MemberView.tsx            # 改：替换 M2 占位块为上传区 + 资料列表
      AppShell.tsx              # 改：修 useMatch 前缀匹配 + 右上角操作区
    features/members/
      MemberRow.tsx             # 改：可展开二级目录「健康资料（N 份）」
      MemberTree.tsx            # 改：透传展开态
```

***

## Task 总览与依赖链

| Task | 交付物                                                                           | 依赖                    |
| ---- | ----------------------------------------------------------------------------- | --------------------- |
| 1    | `packages/shared` 文档契约（schema + 类型 + 常量）                                      | —                     |
| 2    | D1 迁移 `0003`：documents / chunks / document\_facts                             | 1                     |
| 3    | 绑定与本地配置：wrangler + Env 类型 + Miniflare R2/Queue producer；远程资源命令作为 Task 12 前置检查 | 2                     |
| 4    | `storage.ts`：r2Key / presign PUT / head / 前缀删除（TDD）                           | 3（单测使用假 S3 凭证，无需远程资源） |
| 5    | `requireDocumentAccess` + documents 路由 + 成员真实 document\_count（TDD）            | 4                     |
| 6    | 隔离红线扩充：文档维度红线 5–8（CI 必过）                                                      | 5                     |
| 7    | LLM 适配层 + fake provider + 词典与 doc\_type schema（TDD，真实凭证不参与单测）                 | 3                     |
| 8    | `chunking.ts` + `pdf.ts` + `parser.ts`：两阶段解析（TDD）                             | 7                     |
| 9    | `indexer.ts` + `queue.ts` + 默认导出迁移 + 状态机（TDD）                                 | 8                     |
| 10   | SSE 解析状态端点 + 前端数据层与上传流程（TDD）                                                  | 9                     |
| 11   | 前端拖拽上传 UI + 缩略图网格 + 左树二级目录                                                    | 10                    |
| 12   | 部署配置与线上现场验收（**需你在场**）                                                         | 11                    |

后端连续段是 Task 4→9；前端连续段是 Task 10→11。与 M1 相同，前端连续段中途 `typecheck` 可能因组件尚未创建而暂时不过，Task 11 收尾时必须整体转绿。

***

## Task 1: shared 文档契约（schema + 类型 + 常量）

**Files:**

- Create: `packages/shared/src/document.ts`
- Modify: `packages/shared/src/index.ts`（barrel 追加一行）

**Interfaces:**

- Consumes: 无（本任务是 M2 契约的源头）
- Produces（后续所有 Task 都从这里 import）：
  - 常量：`MAX_FILE_BYTES`(20971520)、`MAX_FILES_PER_BATCH`(20)、`ACCEPTED_MIME_TYPES`、`DOC_TYPES`、`DOC_TYPE_LABELS`、`PARSE_STATUSES`、`FACT_CATEGORIES`
  - 类型：`AcceptedMimeType`、`DocType`、`ParseStatus`、`FactCategory`、`PresignRequest`、`PresignResponse`、`CompleteResponse`、`DocumentSummary`、`DocumentDetail`、`DocumentFact`、`ParseEventPayload`
  - schema：`presignRequestSchema`、`docTypePayloadSchemas`（`Record<DocType, ZodTypeAny>`）、`extractedFactSchema`、`transcribeResultSchema`、`structureResultSchema`

> **命名约定（有意的一致性选择）**：规格 §7 的 presign 示例写作 camelCase（`fileName`/`mimeType`）,但 M1 已确立的既有契约（`MemberDetail.birth_date`、`height_cm`）全部是 **snake\_case 对齐 D1 列名**。M2 沿用 snake\_case 保持全库一致，不引入两套风格。这是唯一的命名偏差，行为无差异。

- [ ] **Step 1: 写** **`packages/shared/src/document.ts`**

```ts
import { z } from "zod";

// ============ 上传限制（规格 4.1）============
/** 单文件上限 20MB */
export const MAX_FILE_BYTES = 20 * 1024 * 1024;
/** 单次批量上限 20 个文件 */
export const MAX_FILES_PER_BATCH = 20;
/** 允许的 MIME。HEIC 由前端 heic2any 转 JPEG 后再上传，故服务端也接受 heic 以兼容直传兜底 */
export const ACCEPTED_MIME_TYPES = [
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/heic",
  "application/pdf",
] as const;
export type AcceptedMimeType = (typeof ACCEPTED_MIME_TYPES)[number];

// ============ 文档类型（规格 3.4）============
export const DOC_TYPES = [
  "lab_report",
  "imaging_report",
  "prescription",
  "outpatient_record",
  "registration",
  "invoice",
  "health_checkup",
  "other",
] as const;
export type DocType = (typeof DOC_TYPES)[number];

export const DOC_TYPE_LABELS: Record<DocType, string> = {
  lab_report: "化验单",
  imaging_report: "影像报告",
  prescription: "处方",
  outpatient_record: "门诊病历",
  registration: "挂号单",
  invoice: "缴费单据",
  health_checkup: "体检报告",
  other: "其他",
};

// ============ 解析状态（规格 4.5）============
export const PARSE_STATUSES = ["pending", "processing", "done", "partial", "failed", "deleting"] as const;
export type ParseStatus = (typeof PARSE_STATUSES)[number];

/** 参与检索的状态：done + partial（failed 完全排除，规格 4.5） */
export const RETRIEVABLE_PARSE_STATUSES: readonly ParseStatus[] = ["done", "partial"];

// ============ 通用事实分类（规格 3.1 document_facts.category）============
export const FACT_CATEGORIES = [
  "lab",
  "vital",
  "diagnosis",
  "medication",
  "procedure",
  "cost",
  "appointment",
  "other",
] as const;
export type FactCategory = (typeof FACT_CATEGORIES)[number];

// ============ presign / complete 契约（规格 4.1、7）============
export const presignRequestSchema = z.object({
  file_name: z.string().min(1, "文件名必填").max(255, "文件名过长"),
  mime_type: z.enum(ACCEPTED_MIME_TYPES),
  size_bytes: z.number().int().positive().max(MAX_FILE_BYTES, "单文件不得超过 20MB"),
  sha256: z
    .string()
    .regex(/^[0-9a-f]{64}$/, "sha256 必须是 64 位小写十六进制"),
});
export type PresignRequest = z.infer<typeof presignRequestSchema>;

export interface PresignResponse {
  /** 要上传的（或已存在的）文档 id */
  document_id: string;
  /** R2 presigned PUT URL，短时有效；duplicate 为 true 时为 null（无需再传） */
  upload_url: string | null;
  /** 同成员内已存在相同 sha256：不重复入库，document_id 即既有文档 */
  duplicate: boolean;
  /** 既有文档的解析状态，前端据此决定「查看」还是「重试解析」；非重复时为 null */
  duplicate_parse_status: ParseStatus | null;
}

export interface CompleteResponse {
  document_id: string;
  parse_status: ParseStatus;
}

// ============ 文档读模型 ============
export interface DocumentSummary {
  id: string;
  member_id: string;
  file_name: string;
  mime_type: string;
  size_bytes: number;
  doc_type: DocType | null;
  doc_date: string | null;
  institution: string | null;
  department: string | null;
  summary: string | null;
  parse_status: ParseStatus;
  parse_error: string | null;
  created_at: number;
}

export interface DocumentFact {
  id: string;
  category: FactCategory;
  name: string;
  name_norm: string | null;
  value_num: number | null;
  value_text: string | null;
  unit: string | null;
  ref_low: number | null;
  ref_high: number | null;
  abnormal_flag: "high" | "low" | "normal" | null;
  fact_date: string;
  source_quote: string;
}

export interface DocumentDetail extends DocumentSummary {
  patient_name: string | null;
  content_md: string | null;
  /** 按 doc_type 动态；消费端用 docTypePayloadSchemas[doc_type] 窄化 */
  payload: unknown;
  facts: DocumentFact[];
}

/** SSE 解析状态事件（规格 4.1 步骤 5） */
export interface ParseEventPayload {
  document_id: string;
  parse_status: ParseStatus;
  doc_type: DocType | null;
  summary: string | null;
  parse_error: string | null;
}

// ============ 第 2 层：类型专属 payload schema（规格 3.4）============
// 全部字段 nullable + optional：模型漏字段时容忍（规格 4.3「字段缺失容忍（设 null）」），
// 不因单个字段缺失把整份文档判为失败。

const labItemSchema = z.object({
  name: z.string(),
  value: z.union([z.number(), z.string()]).nullable().optional(),
  unit: z.string().nullable().optional(),
  ref_low: z.number().nullable().optional(),
  ref_high: z.number().nullable().optional(),
  abnormal: z.enum(["high", "low", "normal"]).nullable().optional(),
});

const medicationSchema = z.object({
  name: z.string(),
  dose: z.string().nullable().optional(),
  freq: z.string().nullable().optional(),
  duration: z.string().nullable().optional(),
  quantity: z.string().nullable().optional(),
});

const checkupItemSchema = z.object({
  name: z.string(),
  value: z.union([z.number(), z.string()]).nullable().optional(),
  unit: z.string().nullable().optional(),
  abnormal: z.enum(["high", "low", "normal"]).nullable().optional(),
});

export const labReportPayloadSchema = z.object({
  items: z.array(labItemSchema).default([]),
});

export const imagingReportPayloadSchema = z.object({
  modality: z.string().nullable().optional(),
  site: z.string().nullable().optional(),
  findings: z.string().nullable().optional(),
  impression: z.string().nullable().optional(),
});

export const prescriptionPayloadSchema = z.object({
  medications: z.array(medicationSchema).default([]),
});

export const outpatientRecordPayloadSchema = z.object({
  chief_complaint: z.string().nullable().optional(),
  diagnosis: z.string().nullable().optional(),
  treatment_plan: z.string().nullable().optional(),
});

export const registrationPayloadSchema = z.object({
  visit_time: z.string().nullable().optional(),
  doctor: z.string().nullable().optional(),
  specialty: z.string().nullable().optional(),
  fee: z.number().nullable().optional(),
});

export const invoicePayloadSchema = z.object({
  total: z.number().nullable().optional(),
  items: z.array(z.object({ name: z.string(), amount: z.number().nullable().optional() })).default([]),
  insurance_coverage: z.number().nullable().optional(),
});

export const healthCheckupPayloadSchema = z.object({
  sections: z
    .array(
      z.object({
        category: z.string(),
        items: z.array(checkupItemSchema).default([]),
      })
    )
    .default([]),
});

/** 未命中类型：payload 为 {}，但 facts 照常提取（规格 3.4） */
export const otherPayloadSchema = z.object({}).passthrough();

export const docTypePayloadSchemas = {
  lab_report: labReportPayloadSchema,
  imaging_report: imagingReportPayloadSchema,
  prescription: prescriptionPayloadSchema,
  outpatient_record: outpatientRecordPayloadSchema,
  registration: registrationPayloadSchema,
  invoice: invoicePayloadSchema,
  health_checkup: healthCheckupPayloadSchema,
  other: otherPayloadSchema,
} as const satisfies Record<DocType, z.ZodTypeAny>;

// ============ 解析产物契约（规格 4.3）============

/** ④a vision 阶段输出：公共信封 + 全文 */
export const transcribeResultSchema = z.object({
  doc_type: z.string().min(1),
  doc_date: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .nullable()
    .optional(),
  patient_name: z.string().nullable().optional(),
  institution: z.string().nullable().optional(),
  department: z.string().nullable().optional(),
  summary: z.string().nullable().optional(),
  content_md: z.string().min(1, "content_md 不得为空"),
});
export type TranscribeResult = z.infer<typeof transcribeResultSchema>;

/** 第 3 层：facts 兜底（规格 3.4） */
export const extractedFactSchema = z.object({
  category: z.enum(FACT_CATEGORIES),
  name: z.string().min(1),
  value_num: z.number().nullable().optional(),
  value_text: z.string().nullable().optional(),
  unit: z.string().nullable().optional(),
  ref_low: z.number().nullable().optional(),
  ref_high: z.number().nullable().optional(),
  abnormal_flag: z.enum(["high", "low", "normal"]).nullable().optional(),
  fact_date: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .nullable()
    .optional(),
  source_quote: z.string().min(1),
});
export type ExtractedFact = z.infer<typeof extractedFactSchema>;

/** ④b text-only 阶段输出：payload + facts */
export const structureResultSchema = z.object({
  payload: z.unknown().optional(),
  facts: z.array(extractedFactSchema).default([]),
});
export type StructureResult = z.infer<typeof structureResultSchema>;

/** 把模型自造的 doc_type 收敛到预设枚举，未命中归 other（规格 3.4） */
export function normalizeDocType(raw: string | null | undefined): DocType {
  if (!raw) return "other";
  const hit = (DOC_TYPES as readonly string[]).includes(raw);
  return hit ? (raw as DocType) : "other";
}
```

- [ ] **Step 2: 在 barrel 追加导出** **`packages/shared/src/index.ts`**

```ts
export * from "./health";
export * from "./auth";
export * from "./member";
export * from "./document";
```

- [ ] **Step 3: 写测试** **`packages/shared/src/document.test.ts`**

`packages/shared` 目前没有 test 脚本，本任务顺带补上（Step 4 会加脚本与依赖）。

```ts
import { describe, expect, it } from "vitest";
import {
  presignRequestSchema,
  transcribeResultSchema,
  structureResultSchema,
  docTypePayloadSchemas,
  normalizeDocType,
  MAX_FILE_BYTES,
} from "./document";

describe("presignRequestSchema", () => {
  const valid = {
    file_name: "化验单.jpg",
    mime_type: "image/jpeg" as const,
    size_bytes: 1024,
    sha256: "a".repeat(64),
  };

  it("接受合法请求", () => {
    expect(presignRequestSchema.parse(valid)).toEqual(valid);
  });

  it("拒绝超过 20MB 的文件", () => {
    const res = presignRequestSchema.safeParse({ ...valid, size_bytes: MAX_FILE_BYTES + 1 });
    expect(res.success).toBe(false);
  });

  it("拒绝不支持的 MIME", () => {
    const res = presignRequestSchema.safeParse({ ...valid, mime_type: "application/zip" });
    expect(res.success).toBe(false);
  });

  it("拒绝非 64 位小写 hex 的 sha256", () => {
    expect(presignRequestSchema.safeParse({ ...valid, sha256: "A".repeat(64) }).success).toBe(false);
    expect(presignRequestSchema.safeParse({ ...valid, sha256: "a".repeat(63) }).success).toBe(false);
  });
});

describe("transcribeResultSchema", () => {
  it("content_md 为空串时失败（对应 parse_status=failed）", () => {
    const res = transcribeResultSchema.safeParse({ doc_type: "lab_report", content_md: "" });
    expect(res.success).toBe(false);
  });

  it("信封字段缺失时容忍，只要 doc_type 与 content_md 在", () => {
    const res = transcribeResultSchema.safeParse({ doc_type: "other", content_md: "# 报告" });
    expect(res.success).toBe(true);
  });
});

describe("structureResultSchema", () => {
  it("facts 缺失时默认为空数组", () => {
    expect(structureResultSchema.parse({}).facts).toEqual([]);
  });

  it("fact 缺 source_quote 时该条不合法", () => {
    const res = structureResultSchema.safeParse({
      facts: [{ category: "lab", name: "空腹血糖", value_num: 8.9 }],
    });
    expect(res.success).toBe(false);
  });
});

describe("docTypePayloadSchemas", () => {
  it("lab_report 缺 items 时默认空数组", () => {
    expect(docTypePayloadSchemas.lab_report.parse({})).toEqual({ items: [] });
  });

  it("lab_report 容忍 value 为字符串（如 '阴性'）", () => {
    const parsed = docTypePayloadSchemas.lab_report.parse({
      items: [{ name: "尿蛋白", value: "阴性" }],
    });
    expect(parsed.items[0].value).toBe("阴性");
  });

  it("每个 DocType 都有对应 schema", () => {
    expect(Object.keys(docTypePayloadSchemas).sort()).toEqual(
      [
        "health_checkup",
        "imaging_report",
        "invoice",
        "lab_report",
        "other",
        "outpatient_record",
        "prescription",
        "registration",
      ].sort()
    );
  });
});

describe("normalizeDocType", () => {
  it("预设类型原样返回", () => {
    expect(normalizeDocType("lab_report")).toBe("lab_report");
  });

  it("模型自造类型归为 other", () => {
    expect(normalizeDocType("vaccination_record")).toBe("other");
  });

  it("null/undefined 归为 other", () => {
    expect(normalizeDocType(null)).toBe("other");
    expect(normalizeDocType(undefined)).toBe("other");
  });
});
```

- [ ] **Step 4: 给 shared 加 test 脚本与 vitest 依赖**

`packages/shared/package.json` —— 加 `test` 脚本与 devDependency（版本与另两个包一致，避免 workspace 内多版本 vitest）：

```json
{
  "name": "@medory/shared",
  "version": "0.0.0",
  "private": true,
  "type": "module",
  "main": "./src/index.ts",
  "types": "./src/index.ts",
  "exports": {
    ".": "./src/index.ts"
  },
  "scripts": {
    "test": "vitest run",
    "typecheck": "tsc --noEmit"
  },
  "dependencies": {
    "zod": "^3.23.0"
  },
  "devDependencies": {
    "vitest": "^2.1.0"
  }
}
```

根 `package.json` 的 `test` 脚本要带上 shared（否则 shared 测试进不了 CI）：

```json
"test": "pnpm --filter @medory/shared test && pnpm --filter @medory/api test && pnpm --filter @medory/web test",
```

- [ ] **Step 5: 装依赖并跑测试确认通过**

```bash
pnpm install
pnpm --filter @medory/shared test
```

预期：5 个 describe 全绿。若 `tsc --noEmit` 报 `document.test.ts` 找不到 vitest 类型，在 `packages/shared/tsconfig.json` 的 `compilerOptions.types` 加 `"vitest/globals"`——但本计划的测试文件都显式 `import { describe, expect, it } from "vitest"`，通常无需改动。

- [ ] **Step 6: 全量验证**

```bash
pnpm run verify
```

预期：3 包 typecheck 通过；shared 新测试 + API 28 + Web 33 全绿。

- [ ] **Step 7: Commit**

```bash
git add packages/shared/src/document.ts packages/shared/src/document.test.ts \
        packages/shared/src/index.ts packages/shared/package.json package.json pnpm-lock.yaml
git commit -m "feat(shared): 文档上传与解析契约（schema/类型/常量）

Co-Authored-By: Claude Opus 4.8 <noreply@anthropic.com>"
```

***

## Task 2: D1 迁移 0003 — documents / chunks / document\_facts

**Files:**

- Create: `apps/api/migrations/0003_documents_chunks_facts.sql`
- Test: `apps/api/test/migrations.test.ts`

**Interfaces:**

- Consumes: `0002_users_members.sql` 建立的 `users` / `members` 表
- Produces: 三张表与其索引，后续所有后端 Task 的存储基础
  - `documents`（含 `parse_status`、`parse_attempts`、唯一去重索引 `(member_id, sha256)`）
  - `chunks`（`id` 同时是 Vectorize vector id；冗余 `member_id`）
  - `document_facts`（冗余 `member_id`；趋势索引 `(member_id, name_norm, fact_date)`）
- [ ] **Step 1: 写迁移** **`apps/api/migrations/0003_documents_chunks_facts.sql`**

逐字对齐规格 3.1；沿用 0002 的 `IF NOT EXISTS` 风格，保证重复 apply 幂等。

```sql
-- 文档（规格 3.1）。user_id 为冗余隔离字段，防御性校验用。
CREATE TABLE IF NOT EXISTS documents (
  id            TEXT PRIMARY KEY,
  member_id     TEXT NOT NULL REFERENCES members(id) ON DELETE CASCADE,
  user_id       TEXT NOT NULL,              -- 冗余，防御性校验
  r2_key        TEXT NOT NULL,              -- users/{uid}/members/{mid}/{docid}.ext
  file_name     TEXT NOT NULL,
  mime_type     TEXT NOT NULL,
  size_bytes    INTEGER NOT NULL,
  sha256        TEXT NOT NULL,              -- 同成员内去重
  doc_type      TEXT,                       -- 规格 3.4 的 8 种（含 other）
  doc_date      TEXT,                       -- 从内容解析出的就诊日期 YYYY-MM-DD
  institution   TEXT,
  department    TEXT,
  patient_name  TEXT,                       -- 仅展示，MVP 不做校验
  summary       TEXT,
  content_md    TEXT,                       -- 全文 Markdown，检索的最终兜底
  payload       TEXT,                       -- JSON：类型专属结构化字段（第 2 层）
  parse_status  TEXT NOT NULL,              -- pending|processing|done|partial|failed|deleting
  parse_error   TEXT,
  parse_attempts INTEGER NOT NULL DEFAULT 0,
  parse_generation INTEGER NOT NULL DEFAULT 0, -- Queue 消息幂等与删除失效令牌
  parse_claimed INTEGER NOT NULL DEFAULT 0, -- 0|1，同 generation 并发投递原子租约
  deletion_requested INTEGER NOT NULL DEFAULT 0, -- 0|1，阻断 consumer 终态写入
  created_at    INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_docs_member ON documents(member_id, doc_date DESC);
CREATE UNIQUE INDEX IF NOT EXISTS idx_docs_dedup ON documents(member_id, sha256);

-- 文档片段（与 Vectorize 一一对应，存原文用于展示引用）
CREATE TABLE IF NOT EXISTS chunks (
  id            TEXT PRIMARY KEY,           -- 同时是 Vectorize 的 vector id
  document_id   TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  member_id     TEXT NOT NULL,              -- 冗余，检索后二次校验
  seq           INTEGER NOT NULL,
  text          TEXT NOT NULL,
  char_start    INTEGER NOT NULL,           -- 在 content_md 中的位置，用于高亮
  char_end      INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_chunks_doc ON chunks(document_id, seq);

-- 通用事实（第 3 层，趋势类问题的确定性数据源）
CREATE TABLE IF NOT EXISTS document_facts (
  id            TEXT PRIMARY KEY,
  document_id   TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  member_id     TEXT NOT NULL,             -- 隔离冗余字段
  category      TEXT NOT NULL,             -- lab|vital|diagnosis|medication|
                                           -- procedure|cost|appointment|other
  name          TEXT NOT NULL,             -- 原文名称："空腹血糖"
  name_norm     TEXT,                      -- 归一化键："glucose_fasting"，未命中为 null
  value_num     REAL,
  value_text    TEXT,
  unit          TEXT,
  ref_low       REAL,
  ref_high      REAL,
  abnormal_flag TEXT,                      -- high|low|normal|null
  fact_date     TEXT NOT NULL,
  source_quote  TEXT NOT NULL,             -- 原文片段，引用溯源用
  char_start    INTEGER,
  char_end      INTEGER
);
CREATE INDEX IF NOT EXISTS idx_facts_trend ON document_facts(member_id, name_norm, fact_date);
CREATE INDEX IF NOT EXISTS idx_facts_abnormal ON document_facts(member_id, abnormal_flag, fact_date DESC);
```

- [ ] **Step 2: 写失败测试** **`apps/api/test/migrations.test.ts`**

这些断言防的是真实事故：去重索引失效会让同一文件重复解析并重复计费；外键不级联会在删除成员后留下孤儿文档与孤儿向量（规格 9.5 红线 5）。

```ts
import { env, applyD1Migrations } from "cloudflare:test";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";

beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
});

beforeEach(async () => {
  // 先删子表再删父表，遵守外键顺序
  await env.DB.exec(
    "DELETE FROM document_facts;\nDELETE FROM chunks;\nDELETE FROM documents;\nDELETE FROM members;\nDELETE FROM users;"
  );
});

async function seedUserAndMember(): Promise<{ userId: string; memberId: string }> {
  const userId = "u-1";
  const memberId = "m-1";
  const now = Date.now();
  await env.DB.prepare(
    "INSERT INTO users (id, email, password_hash, created_at) VALUES (?, ?, ?, ?)"
  )
    .bind(userId, "seed@example.com", "x", now)
    .run();
  await env.DB.prepare(
    "INSERT INTO members (id, user_id, name, created_at, updated_at) VALUES (?, ?, ?, ?, ?)"
  )
    .bind(memberId, userId, "妈妈-李楠", now, now)
    .run();
  return { userId, memberId };
}

async function insertDoc(
  id: string,
  memberId: string,
  userId: string,
  sha256: string
): Promise<void> {
  await env.DB.prepare(
    `INSERT INTO documents
       (id, member_id, user_id, r2_key, file_name, mime_type, size_bytes, sha256,
        parse_status, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?)`
  )
    .bind(
      id,
      memberId,
      userId,
      `users/${userId}/members/${memberId}/${id}.jpg`,
      "化验单.jpg",
      "image/jpeg",
      1024,
      sha256,
      Date.now()
    )
    .run();
}

describe("迁移 0003", () => {
  it("documents 默认 parse_attempts 为 0", async () => {
    const { userId, memberId } = await seedUserAndMember();
    await insertDoc("d-1", memberId, userId, "a".repeat(64));
    const row = await env.DB.prepare(
      "SELECT parse_attempts, parse_status FROM documents WHERE id = ?"
    )
      .bind("d-1")
      .first<{ parse_attempts: number; parse_status: string }>();
    expect(row?.parse_attempts).toBe(0);
    expect(row?.parse_status).toBe("pending");
  });

  it("同成员内 sha256 重复被唯一索引拒绝", async () => {
    const { userId, memberId } = await seedUserAndMember();
    const sha = "b".repeat(64);
    await insertDoc("d-1", memberId, userId, sha);
    await expect(insertDoc("d-2", memberId, userId, sha)).rejects.toThrow();
  });

  it("不同成员可以有相同 sha256（去重只在成员内）", async () => {
    const { userId, memberId } = await seedUserAndMember();
    const now = Date.now();
    await env.DB.prepare(
      "INSERT INTO members (id, user_id, name, created_at, updated_at) VALUES (?, ?, ?, ?, ?)"
    )
      .bind("m-2", userId, "爸爸", now, now)
      .run();
    const sha = "c".repeat(64);
    await insertDoc("d-1", memberId, userId, sha);
    await insertDoc("d-2", "m-2", userId, sha);
    const { results } = await env.DB.prepare("SELECT id FROM documents ORDER BY id").all();
    expect(results).toHaveLength(2);
  });

  it("删除成员级联清除 documents / chunks / document_facts（规格 9.5 红线 5 的 D1 部分）", async () => {
    const { userId, memberId } = await seedUserAndMember();
    await insertDoc("d-1", memberId, userId, "d".repeat(64));
    await env.DB.prepare(
      `INSERT INTO chunks (id, document_id, member_id, seq, text, char_start, char_end)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    )
      .bind("c-1", "d-1", memberId, 0, "空腹血糖 8.9", 0, 12)
      .run();
    await env.DB.prepare(
      `INSERT INTO document_facts
         (id, document_id, member_id, category, name, fact_date, source_quote)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    )
      .bind("f-1", "d-1", memberId, "lab", "空腹血糖", "2026-03-14", "空腹血糖 8.9 mmol/L")
      .run();

    await env.DB.prepare("DELETE FROM members WHERE id = ?").bind(memberId).run();

    for (const table of ["documents", "chunks", "document_facts"]) {
      const row = await env.DB.prepare(`SELECT COUNT(*) AS n FROM ${table}`).first<{ n: number }>();
      expect(row?.n, `${table} 应被级联清空`).toBe(0);
    }
  });

  it("趋势索引存在（document_facts 按 member_id + name_norm + fact_date）", async () => {
    const row = await env.DB.prepare(
      "SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'idx_facts_trend'"
    ).first<{ name: string }>();
    expect(row?.name).toBe("idx_facts_trend");
  });
});
```

- [ ] **Step 3: 运行测试确认失败**

```bash
pnpm --filter @medory/api test -- test/migrations.test.ts
```

预期：FAIL —— `no such table: document_facts`（迁移尚未被 `readD1Migrations` 收录前不会建表）。

> 若此时已通过，说明 Step 1 的文件已被 vitest 缓存收录；`vitest.config.ts` 在启动时读取 `./migrations`，重跑即可。

- [ ] **Step 4: 应用本地迁移并复跑**

```bash
pnpm --filter @medory/api migrate:local
pnpm --filter @medory/api test -- test/migrations.test.ts
```

预期：5 个用例全绿。（测试用的是 `:memory:` D1 + `applyD1Migrations`，`migrate:local` 是为本地 `wrangler dev` 准备的，两者互不影响但都要做。）

- [ ] **Step 5: 全量验证**

```bash
pnpm run verify
```

预期：全绿。注意既有 `isolation.test.ts` / `members.test.ts` 的 `beforeEach` 只删 `members` 与 `users`——因为外键是 `ON DELETE CASCADE`，删 members 会自动带走 documents，无需改它们。

- [ ] **Step 6: Commit**

```bash
git add apps/api/migrations/0003_documents_chunks_facts.sql apps/api/test/migrations.test.ts
git commit -m "feat(api): D1 迁移 0003 —— documents/chunks/document_facts

Co-Authored-By: Claude Opus 4.8 <noreply@anthropic.com>"
```

***

## Task 3: 绑定与配置 —— wrangler + Env 类型 + 远程资源（**需你在场**）

**Files:**

- Modify: `apps/api/wrangler.toml`
- Modify: `apps/api/src/types.ts`
- Modify: `apps/api/vitest.config.ts`
- Modify: `apps/api/.dev.vars`（gitignore，不入库）
- Test: `apps/api/test/bindings.test.ts`

**Interfaces:**

- Consumes: 迁移 `0003`(Task 2)
- Produces:
  - `Env` 追加：`BUCKET: R2Bucket`、`VECTORIZE: VectorizeIndex`、`PARSE_QUEUE: Queue<ParseMessage>`、`AI: Ai`；R2 presign vars/secrets；`AI_GATEWAY_ID`；`CHAT_GATEWAY_BASE_URL` / `VISION_GATEWAY_BASE_URL` / `EMBED_GATEWAY_BASE_URL`；三个 model vars；公共 `LLM_API_KEY` 与可选 capability-specific API key Secrets
  - `ParseMessage`：`{ document_id: string; member_id: string; user_id: string; parse_generation: number }` —— Queue 幂等消息契约
  - `AppVariables` 追加 `docId: string`（由 `requireDocumentAccess` 写入）

> **本任务确立了 M2 全部测试策略的地基，务必读完这段。**
>
> 我核对了仓库实际安装的 `miniflare@3.20240909.1` 的类型定义，并交叉验证了 Cloudflare 官方文档与官方测试 fixture，结论是一张能力表：
>
> | 资源             | 本地模拟                    | 测试可用性                          | 结论                     |
> | -------------- | ----------------------- | ------------------------------ | ---------------------- |
> | D1             | ✅ 真本地                   | ✅                              | 照现有方式自由测               |
> | R2             | ✅ 真本地                   | ✅ put/get/head/list/delete 全可用 | 自由测                    |
> | **Queues**     | ✅ 真本地，producer+consumer | ✅ **真实投递，ack/retry 可断言**       | **解析流水线可在 CI 里真跑，零成本** |
> | **Vectorize**  | ❌ 永不本地                  | ❌ 连绑定都声明不了                     | **必须注入 fake**          |
> | **Workers AI** | ❌ 永不本地                  | ❌ 会真连账号并计费                     | **必须注入 fake**          |
>
> `miniflare` 里搜 `vectorize` **零命中**；Cloudflare 源码把 AI 标注为 `"DO-NOT-USE-this-resource-will-never-have-a-local-simulator"`。官方 fixture 也明确写着 AI/Vectorize 绑定「即使在本地开发和测试中也会访问你的 Cloudflare 账号并产生费用，我们建议在测试中 mock 它们」。
>
> 因此 M2 的可测性架构是**在 Vectorize 与 AI 边界上划缝**，分两种注入手法（都是 Cloudflare 官方 fixture 的做法）：
>
> 1. **路由里的 Vectorize** —— 生产代码照常写 `c.env.VECTORIZE`，**测试在调用前把 fake 挂到** **`env`** **上**：`Object.assign(env, { VECTORIZE: createFakeVectorIndex() })`。因为 `app.request(path, init, env)` 是把 `env` 显式传进去的，handler 拿到的就是被改过的那个对象。生产代码零污染。
> 2. **解析流水线** —— `queue.ts` 导出内层 `processDocument(deps, msg)`，`deps` 显式装 `{ db, bucket, index, provider }`；外层 `handleParseQueue(batch, env, ctx)` 负责从 `env` 组装真实 deps。测试直接用 fake deps 驱动 `processDocument`。之所以对模型层用显式 deps 而不是改 `env`：provider 是**由 env 里的 base\_url/key/model 字符串构造出来的对象**，改 env 改不掉它。
>
> **关键：fake Vectorize 必须真正实现** **`member_id`** **metadata 过滤**，否则隔离断言毫无意义——`vi.spyOn` 只能证明「filter 被传了」，不能证明「filter 是对的」。
>
> **好消息**：`createMessageBatch` / `getQueueResult` 这两个 queue 测试助手在当前的 `@cloudflare/vitest-pool-workers@0.5.0` 里**已经导出可用**，所以 M2 **不需要升级测试工具链**。（官方 fixture 提到 AI/Vectorize 绑定需要 ≥0.8.1——我们正因为走注入而不需要那些绑定。）另外 M1 Task 12 把 `vitest.config.ts` 与 `wrangler.toml` 解耦的决定在这里再次救场：wrangler.toml 里新增的 `[[vectorize]]` / `[ai]` 不会被老版 pool 解析到而报错。

- [ ] **Step 1: 改** **`apps/api/wrangler.toml`**

在现有内容（`name` / `main` / `compatibility_*` / `[[d1_databases]]` / `[assets]`）**之后**追加。不要动既有段落。

```toml
# ============ M2 新增绑定 ============

[[r2_buckets]]
binding = "BUCKET"
bucket_name = "medory-files"

# 注意：wrangler 的 [[vectorize]] 只接受 binding / index_name（+ remote）。
# 规格 9.1 把 dimensions / metric 写进了 toml，那是笔误——这两个是
# **创建索引时**的属性，用 CLI 指定（见 Step 6）。
# remote = true：Vectorize 没有本地模拟，本地 dev 必须连远程索引。
[[vectorize]]
binding = "VECTORIZE"
index_name = "medory-chunks"
remote = true

[[queues.producers]]
binding = "PARSE_QUEUE"
queue = "medory-parse"

[[queues.consumers]]
queue = "medory-parse"
max_batch_size = 1          # 单文档单消息，便于精确重试
max_batch_timeout = 5       # 秒；batch_size=1 时基本不等待
max_retries = 3             # 规格 4.5
max_concurrency = 3         # 限制并发防外部模型 rate limit（本地会被忽略）
dead_letter_queue = "medory-parse-dlq"

# Workers AI：embedding 的免外部 key 兜底（@cf/baai/bge-m3，1024 维）
# AI 永远远程执行，remote = false 会直接报错。
[ai]
binding = "AI"
remote = true

[vars]
# {account} 换成真实 Cloudflare Account ID
CHAT_GATEWAY_BASE_URL = "https://gateway.ai.cloudflare.com/v1/{account}/medory/compat"
VISION_GATEWAY_BASE_URL = "https://gateway.ai.cloudflare.com/v1/{account}/medory/compat"
EMBED_GATEWAY_BASE_URL = "https://gateway.ai.cloudflare.com/v1/{account}/medory/compat"
CHAT_MODEL = "PLACEHOLDER_CHAT_MODEL"
VISION_MODEL = "PLACEHOLDER_VISION_MODEL"
EMBED_MODEL = "@cf/baai/bge-m3"
R2_ACCOUNT_ID = "PLACEHOLDER_ACCOUNT_ID"
R2_BUCKET_NAME = "medory-files"
```

`CHAT_MODEL` / `VISION_MODEL` 保持占位到 Task 7 你提供真实模型名。占位值只要不为空，typecheck 与单测都不受影响（单测用 fake provider，永不读这些值去发请求）。

若 Step 9 的 dry-run 报 `remote` 不是合法键（取决于 wrangler 版本），删掉这两行即可——它只影响本地 dev 的连接方式，不影响生产部署。

- [ ] **Step 2: 改** **`apps/api/src/types.ts`**

```ts
import type { UserPublic } from "@medory/shared";

/** Queue 消息契约：只带服务端已验证过的可信 id。 */
export interface ParseMessage {
  document_id: string;
  member_id: string;
  user_id: string;
  parse_generation: number;
}

/** Worker 运行时绑定。业务代码只通过 Env 访问基础设施。 */
export interface Env {
  DB: D1Database;
  BUCKET: R2Bucket;
  VECTORIZE: VectorizeIndex;
  PARSE_QUEUE: Queue<ParseMessage>;
  AI: Ai;

  JWT_SECRET: string;

  // R2 S3 API（presign 专用；R2 binding 本身无法签发 presigned URL）
  R2_ACCOUNT_ID: string;
  R2_BUCKET_NAME: string;
  R2_ACCESS_KEY_ID: string;
  R2_SECRET_ACCESS_KEY: string;

  // 模型层（规格 9.1「配置单一收敛点」）
  CHAT_GATEWAY_BASE_URL: string;
  VISION_GATEWAY_BASE_URL: string;
  EMBED_GATEWAY_BASE_URL: string;
  AI_GATEWAY_ID: string;
  CHAT_MODEL: string;
  VISION_MODEL: string;
  EMBED_MODEL: string;
  LLM_API_KEY: string;
  CHAT_API_KEY?: string;
  VISION_API_KEY?: string;
  EMBED_API_KEY?: string;
}

/** Hono context 变量：由中间件写入，下游只读取。 */
export interface AppVariables {
  userId: string;      // requireAuth 写入（来自 JWT sub）
  user: UserPublic;    // requireAuth 写入
  memberId: string;    // requireMemberAccess 写入（禁止从 body/query 取）
  docId: string;       // requireDocumentAccess 写入（同样禁止从 body/query 取）
}

/** 全项目统一的 Hono 泛型参数 */
export type AppEnv = { Bindings: Env; Variables: AppVariables };
```

- [ ] **Step 3: 改** **`apps/api/vitest.config.ts`**

保持与 `wrangler.toml` 解耦的既有做法（M1 Task 12 的结论：vitest-pool-workers 0.5.0 内嵌 Wrangler 3.78.0，解析不了新式 `[assets]`）。只在 `miniflare` 里补测试用绑定。

```ts
import { defineWorkersConfig, readD1Migrations } from "@cloudflare/vitest-pool-workers/config";

const migrations = await readD1Migrations("./migrations");

export default defineWorkersConfig({
  test: {
    poolOptions: {
      workers: {
        main: "./src/index.ts",
        miniflare: {
          compatibilityDate: "2026-01-01",
          compatibilityFlags: ["nodejs_compat"],
          d1Databases: { DB: ":memory:" },
          // R2 可本地模拟：put/get/head/list/delete 全部可用
          r2Buckets: { BUCKET: "medory-files" },
          // Task 3 只有 producer；Task 9 实现 queue handler 后再加 queueConsumers，
          // 否则 smoke send 会立刻投递给尚不存在的 handler。
          queueProducers: { PARSE_QUEUE: "medory-parse" },
          bindings: {
            TEST_MIGRATIONS: migrations,
            JWT_SECRET: "test-secret-please-change",
            // presign 用的假凭证：签名是纯 WebCrypto，离线可算
            R2_ACCOUNT_ID: "0123456789abcdef0123456789abcdef",
            R2_BUCKET_NAME: "medory-files",
            R2_ACCESS_KEY_ID: "test-access-key-id",
            R2_SECRET_ACCESS_KEY: "test-secret-access-key",
            // 模型层占位：单测一律注入 fake provider，绝不用这些值发请求
            CHAT_GATEWAY_BASE_URL: "https://gateway.example.invalid/v1/test/medory/compat",
            VISION_GATEWAY_BASE_URL: "https://gateway.example.invalid/v1/test/medory/compat",
            EMBED_GATEWAY_BASE_URL: "https://gateway.example.invalid/v1/test/medory/compat",
            AI_GATEWAY_ID: "medory",
            CHAT_MODEL: "test-provider/test-chat-model",
            VISION_MODEL: "test-provider/test-vision-model",
            EMBED_MODEL: "test-embed-model",
            LLM_API_KEY: "test-llm-api-key",
          },
        },
      },
    },
  },
});
```

**注意** **`VECTORIZE`** **与** **`AI`** **故意不配**：miniflare 无法模拟它们。任何测试都不得直接读 `env.VECTORIZE` / `env.AI`，必须通过注入的接口——这条约束由 Task 9 的 fake 落实。

- [ ] **Step 4: 改本地** **`apps/api/.dev.vars`（不入库）**

在现有 `JWT_SECRET` 之后追加。Step 6 拿到真实值后回填；先用占位跑通 `wrangler dev` 的启动。

```
R2_ACCESS_KEY_ID = "填入 R2 API Token 的 Access Key ID"
R2_SECRET_ACCESS_KEY = "填入 Secret Access Key（见 Step 6 的哈希说明）"
LLM_API_KEY = "Task 7 再填"
```

- [ ] **Step 5: 写绑定烟测** **`apps/api/test/bindings.test.ts`**

这个测试的价值是：绑定名拼错、vitest 配置漏项这类问题会在**所有**后续测试里以诡异形式爆发，这里一次性钉住。

```ts
import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";

describe("测试环境绑定", () => {
  it("D1 与 R2 binding 可用", async () => {
    expect(env.DB).toBeDefined();
    expect(env.BUCKET).toBeDefined();

    await env.BUCKET.put("smoke/probe.txt", "hello");
    const obj = await env.BUCKET.get("smoke/probe.txt");
    expect(await obj?.text()).toBe("hello");
    await env.BUCKET.delete("smoke/probe.txt");
    expect(await env.BUCKET.head("smoke/probe.txt")).toBeNull();
  });

  it("Queue producer binding 可用（send 不抛错）", async () => {
    expect(env.PARSE_QUEUE).toBeDefined();
    await expect(
      env.PARSE_QUEUE.send({ document_id: "d1", member_id: "m1", user_id: "u1", parse_generation: 1 })
    ).resolves.toBeUndefined();
  });

  it("presign 所需的 R2 S3 配置齐备", () => {
    expect(env.R2_ACCOUNT_ID).toBeTruthy();
    expect(env.R2_BUCKET_NAME).toBe("medory-files");
    expect(env.R2_ACCESS_KEY_ID).toBeTruthy();
    expect(env.R2_SECRET_ACCESS_KEY).toBeTruthy();
  });

  it("Vectorize 与 AI 在测试环境故意缺失（必须靠注入 fake，不得直连绑定）", () => {
    // 这不是缺陷：miniflare 无法模拟这两者。若某天它们变成 defined，
    // 说明有人往 vitest.config 里加了绑定，届时要重新评估注入策略。
    expect(env.VECTORIZE).toBeUndefined();
    expect(env.AI).toBeUndefined();
  });
});
```

- [ ] **Step 6: 【可延后到 Task 12，需你在场】创建远程资源**

本 Step **不阻塞 Task 4–11**：这些 Task 使用本地 R2/Queue 和 fake Vectorize/LLM。只要在 Task 12 第一次真实上传前完成即可。逐条执行；每条都要看到成功输出再进行下一条。

```bash
# R2 桶
pnpm --filter @medory/api exec wrangler r2 bucket create medory-files

# Vectorize 索引（dimensions/metric 在这里定，不在 wrangler.toml）
pnpm --filter @medory/api exec wrangler vectorize create medory-chunks \
  --dimensions=1024 --metric=cosine

# metadata 索引 —— 顺序至关重要，见下方警告
pnpm --filter @medory/api exec wrangler vectorize create-metadata-index medory-chunks \
  --property-name=member_id --type=string
pnpm --filter @medory/api exec wrangler vectorize create-metadata-index medory-chunks \
  --property-name=document_id --type=string
pnpm --filter @medory/api exec wrangler vectorize create-metadata-index medory-chunks \
  --property-name=doc_date --type=string

# Queue 与死信队列（死信队列先建，避免 consumer 配置校验失败）
pnpm --filter @medory/api exec wrangler queues create medory-parse-dlq
pnpm --filter @medory/api exec wrangler queues create medory-parse

# 核对
pnpm --filter @medory/api exec wrangler vectorize list
pnpm --filter @medory/api exec wrangler vectorize list-metadata-index medory-chunks
pnpm --filter @medory/api exec wrangler queues list
```

> ⚠️ **不可逆的顺序陷阱（Cloudflare 官方文档明示）**：metadata 索引**必须在写入任何向量之前**创建。「在 metadata 索引创建之前 upsert 的向量，其 metadata 不会进入该索引」——也就是说，先写向量后建索引，`filter: { member_id }` 会静默失效（不报错，只是过滤不到），**而这正是隔离第 3 道防线的支柱**。补救办法只有把全部向量重新 upsert 一遍。所以：**先建索引，再跑任何解析**。Task 9 完成前不要触发真实上传。
>
> 另外：string 类型的 metadata 索引**只索引前 64 字节**（按 UTF-8 字符边界截断）。`member_id` / `document_id` 是 UUID（36 字节），安全；但这也是不该把长文本塞进被索引 metadata 的原因。

`EMBED_MODEL` 若最终用 `@cf/baai/bge-m3`（1024 维），上面的 `--dimensions=1024` 正确；若 Task 7 改用其他 embedding 模型，维度必须同步改，且**索引维度创建后不可变更**——需删索引重建：`wrangler vectorize delete medory-chunks` 后重新 create（并重建全部 metadata 索引）。

- [ ] **Step 7: 【需你在场】R2 S3 API Token 与 Secret**

1. Cloudflare Dashboard → **R2** → **Manage R2 API Tokens** → Create API token
   - 权限选 **Object Read & Write**，Bucket 限定为 `medory-files`（最小权限）
2. 记录返回的 **Access Key ID** 与 **Secret Access Key**
   - ⚠️ **关键坑**：R2 的 `Secret Access Key` 是 API token **value 的 SHA-256 哈希**，不是 token value 本身。Dashboard 的 "Use the following credentials" 区块会直接给出可用的 Secret Access Key，**用那个值**，不要拿 token value 去填。
3. 写入 Worker Secret 与本地 `.dev.vars`：

```bash
pnpm --filter @medory/api exec wrangler secret put R2_ACCESS_KEY_ID
pnpm --filter @medory/api exec wrangler secret put R2_SECRET_ACCESS_KEY
```

1. 把真实 Account ID 回填到 `wrangler.toml` 的 `R2_ACCOUNT_ID` 与三个 `*_GATEWAY_BASE_URL` 的 `{account}`。

- [ ] **Step 8: 【需你在场】配置 R2 CORS（presign 直传的前提）**

没有这一步，浏览器直传会被 CORS 拦掉，且**签名再正确也没用**。注意 **wrangler 的 JSON 结构与 Dashboard 的 S3 风格不同**：wrangler 要小写、嵌在 `rules[].allowed` 下。

新建临时文件 `apps/api/r2-cors.json`（**用完即删，不要提交**）：

```json
{
  "rules": [
    {
      "allowed": {
        "origins": [
          "http://localhost:5173",
          "https://medory-api.yaobowen120.workers.dev"
        ],
        "methods": ["PUT"],
        "headers": ["content-type"]
      },
      "exposeHeaders": ["etag"],
      "maxAgeSeconds": 3600
    }
  ]
}
```

```bash
pnpm --filter @medory/api exec wrangler r2 bucket cors set medory-files --file r2-cors.json
pnpm --filter @medory/api exec wrangler r2 bucket cors list medory-files
rm apps/api/r2-cors.json
```

要点：`origins` 必须是精确的 `scheme://host[:port]`，**不能带路径或尾斜杠**；生效可能需要 30 秒；将来绑定自定义域名后要把新源加进去（presigned URL **不能**走自定义域名，只能用 S3 端点）。

- [ ] **Step 9: 验证配置可被 wrangler 接受**

```bash
pnpm build:web    # [assets] 指向 ../web/dist，需先有构建产物
pnpm --filter @medory/api exec wrangler deploy --dry-run
```

预期：退出码 0。

**如果 wrangler 报某个 key 不认识**（最可能是 queues consumer 段）：规格 9.1 写了 `message_timeout = 300000`，而当前 wrangler 的 push consumer 并**没有**这个键（超时由 Worker 自身执行时长约束，重试由 `max_retries` 覆盖）。上面 Step 1 的配置已按此把它去掉。若 dry-run 仍报错，按 wrangler 的报错信息删掉它拒绝的键，并在 `.superpowers/sdd/2026-08-17-m2-upload-parse-pipeline/progress.md` 记一条偏差，**不要**为了迁就规格去硬塞无效键。

- [ ] **Step 10: 跑测试**

```bash
pnpm --filter @medory/api test -- test/bindings.test.ts
pnpm run verify
```

预期：bindings 4 个用例全绿；verify 全绿。

- [ ] **Step 11: Commit**

`.dev.vars` 已被 gitignore，不会入库；确认 `git status` 里没有它与 `r2-cors.json`。

```bash
git add apps/api/wrangler.toml apps/api/src/types.ts apps/api/vitest.config.ts \
        apps/api/test/bindings.test.ts
git status --short   # 确认无 .dev.vars / r2-cors.json
git commit -m "feat(api): 接入 R2/Vectorize/Queues/AI 绑定与测试配置

Co-Authored-By: Claude Opus 4.8 <noreply@anthropic.com>"
```

***

## Task 4: storage 服务 —— r2Key / presign PUT / sha256 / 前缀删除（TDD）

**Files:**

- Create: `apps/api/src/services/storage.ts`
- Test: `apps/api/test/services/storage.test.ts`
- Modify: `apps/api/package.json`（加 `aws4fetch`）

**Interfaces:**

- Consumes: `Env`(Task 3，含 `BUCKET` / `R2_ACCOUNT_ID` / `R2_BUCKET_NAME` / `R2_ACCESS_KEY_ID` / `R2_SECRET_ACCESS_KEY`)、`AcceptedMimeType`(Task 1)
- Produces:
  - `PRESIGN_EXPIRES_SECONDS = 600`
  - `extensionForMime(mime: string): string`
  - `buildR2Key(userId: string, memberId: string, documentId: string, mimeType: string): string`
  - `presignPut(env: Env, key: string, contentType: string): Promise<string>` → presigned PUT URL
  - `presignGet(env: Env, key: string): Promise<string>` → presigned GET URL（`/file` 端点 302 到它）
  - `computeSha256Hex(bytes: ArrayBuffer): Promise<string>` → 64 位小写 hex
  - `deleteByPrefix(env: Env, prefix: string): Promise<number>` → 删除数量（Task 5 删成员/文档时用）

> **本任务的测试边界（来自 Cloudflare 平台事实，非偷懒）**：Miniflare 只通过 **binding** 模拟 R2，**没有**本地 S3 兼容 HTTP 端点。因此 presigned URL 指向真实的 `<account>.r2.cloudflarestorage.com`，**本地与 CI 都无法真正 PUT 上去**。签名本身是纯 WebCrypto、离线可算，所以本任务只断言**签名 URL 的形状正确**（host / 路径 / `X-Amz-Expires` / `X-Amz-Signature` / `X-Amz-SignedHeaders`）。真实的「浏览器 PUT 到 presigned URL」只能在 Task 12 现场验收（真凭证 + 真 CORS）。`BUCKET` binding 的 put/get/head/list/delete 则完全可本地测试，Task 5 起的路由测试用 `env.BUCKET.put()` 直接播种对象来模拟「浏览器已上传完毕」。

- [ ] **Step 1: 加依赖**

```bash
pnpm --filter @medory/api add aws4fetch@^1.0.20
```

`aws4fetch` 零运行时依赖、纯 `fetch` + `SubtleCrypto`，**无安装期脚本**，因此不需要动 `pnpm-workspace.yaml` 的 `allowBuilds`。装完后必须跑一次 `pnpm install --frozen-lockfile` 确认 CI 不会因 `ERR_PNPM_IGNORED_BUILDS` 失败。

- [ ] **Step 2: 写失败测试** **`apps/api/test/services/storage.test.ts`**

```ts
import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import {
  PRESIGN_EXPIRES_SECONDS,
  buildR2Key,
  computeSha256Hex,
  deleteByPrefix,
  extensionForMime,
  presignGet,
  presignPut,
} from "../../src/services/storage";

describe("extensionForMime", () => {
  it("映射受支持的 MIME", () => {
    expect(extensionForMime("image/jpeg")).toBe("jpg");
    expect(extensionForMime("image/png")).toBe("png");
    expect(extensionForMime("image/webp")).toBe("webp");
    expect(extensionForMime("image/heic")).toBe("heic");
    expect(extensionForMime("application/pdf")).toBe("pdf");
  });

  it("未知 MIME 退化为 bin（不抛错，不影响上传主流程）", () => {
    expect(extensionForMime("application/zip")).toBe("bin");
  });
});

describe("buildR2Key", () => {
  it("按规格 3.1 组装 users/{uid}/members/{mid}/{docid}.ext", () => {
    expect(buildR2Key("u1", "m1", "d1", "image/jpeg")).toBe(
      "users/u1/members/m1/d1.jpg"
    );
  });

  it("成员不同则键不同（隔离的存储层体现）", () => {
    const a = buildR2Key("u1", "mA", "d1", "application/pdf");
    const b = buildR2Key("u1", "mB", "d1", "application/pdf");
    expect(a).not.toBe(b);
    expect(a).toContain("/members/mA/");
    expect(b).toContain("/members/mB/");
  });
});

describe("computeSha256Hex", () => {
  it("空输入命中已知向量", async () => {
    const hex = await computeSha256Hex(new ArrayBuffer(0));
    expect(hex).toBe("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
  });

  it('"abc" 命中已知向量，且为 64 位小写 hex', async () => {
    const hex = await computeSha256Hex(new TextEncoder().encode("abc").buffer as ArrayBuffer);
    expect(hex).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
    expect(hex).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe("presignPut", () => {
  // 说明：只断言签名 URL 形状。Miniflare 无本地 S3 端点，无法真正 PUT。
  it("生成指向 R2 S3 端点、带完整 SigV4 查询参数的 PUT URL", async () => {
    const raw = await presignPut(env, "users/u1/members/m1/d1.jpg", "image/jpeg");
    const url = new URL(raw);

    expect(url.host).toBe(`${env.R2_ACCOUNT_ID}.r2.cloudflarestorage.com`);
    expect(url.pathname).toBe(`/${env.R2_BUCKET_NAME}/users/u1/members/m1/d1.jpg`);
    expect(url.searchParams.get("X-Amz-Expires")).toBe(String(PRESIGN_EXPIRES_SECONDS));
    expect(url.searchParams.get("X-Amz-Algorithm")).toBe("AWS4-HMAC-SHA256");
    expect(url.searchParams.get("X-Amz-Signature")).toMatch(/^[0-9a-f]{64}$/);
    expect(url.searchParams.get("X-Amz-Credential")).toContain(env.R2_ACCESS_KEY_ID);
  });

  it("把 content-type 纳入签名头（依赖 allHeaders:true，否则 R2 不校验类型）", async () => {
    const raw = await presignPut(env, "users/u1/members/m1/d1.pdf", "application/pdf");
    const signedHeaders = new URL(raw).searchParams.get("X-Amz-SignedHeaders") ?? "";
    expect(signedHeaders).toContain("content-type");
    expect(signedHeaders).toContain("host");
  });

  it("不同 key 产生不同签名（签名确实绑定了对象路径）", async () => {
    const a = new URL(await presignPut(env, "users/u1/members/mA/d1.jpg", "image/jpeg"));
    const b = new URL(await presignPut(env, "users/u1/members/mB/d1.jpg", "image/jpeg"));
    expect(a.searchParams.get("X-Amz-Signature")).not.toBe(b.searchParams.get("X-Amz-Signature"));
  });
});

describe("presignGet", () => {
  it("生成带签名的 GET URL", async () => {
    const url = new URL(await presignGet(env, "users/u1/members/m1/d1.pdf"));
    expect(url.pathname).toBe(`/${env.R2_BUCKET_NAME}/users/u1/members/m1/d1.pdf`);
    expect(url.searchParams.get("X-Amz-Signature")).toMatch(/^[0-9a-f]{64}$/);
    expect(url.searchParams.get("X-Amz-Expires")).toBe(String(PRESIGN_EXPIRES_SECONDS));
  });
});

describe("deleteByPrefix", () => {
  it("删掉前缀下全部对象，且不碰其他成员的前缀", async () => {
    await env.BUCKET.put("users/u1/members/mA/d1.jpg", "a");
    await env.BUCKET.put("users/u1/members/mA/d2.jpg", "b");
    await env.BUCKET.put("users/u1/members/mB/d3.jpg", "c");

    const deleted = await deleteByPrefix(env, "users/u1/members/mA/");
    expect(deleted).toBe(2);

    expect(await env.BUCKET.head("users/u1/members/mA/d1.jpg")).toBeNull();
    expect(await env.BUCKET.head("users/u1/members/mA/d2.jpg")).toBeNull();
    // 关键隔离断言：B 的对象必须完好
    expect(await env.BUCKET.head("users/u1/members/mB/d3.jpg")).not.toBeNull();
  });

  it("前缀下无对象时返回 0", async () => {
    expect(await deleteByPrefix(env, "users/u1/members/empty/")).toBe(0);
  });
});
```

- [ ] **Step 3: 运行测试确认失败**

```bash
pnpm --filter @medory/api test -- test/services/storage.test.ts
```

预期：FAIL —— `Cannot find module '../../src/services/storage'`。

- [ ] **Step 4: 写实现** **`apps/api/src/services/storage.ts`**

```ts
import { AwsClient } from "aws4fetch";
import type { Env } from "../types";

/**
 * presigned PUT 有效期（秒）。取 10 分钟：足够 20MB 在慢网络下传完，
 * 又不给签名过长的可用窗口。
 * 注意：aws4fetch 若不显式设置 X-Amz-Expires，会静默默认 86400（24 小时）。
 */
export const PRESIGN_EXPIRES_SECONDS = 600;

const MIME_EXTENSIONS: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "image/heic": "heic",
  "application/pdf": "pdf",
};

export function extensionForMime(mime: string): string {
  return MIME_EXTENSIONS[mime] ?? "bin";
}

/**
 * 组装 R2 对象键（规格 3.1 documents.r2_key）。
 * userId / memberId 只能来自服务端可信上下文（c.get("userId") / c.get("memberId")），
 * 绝不接受客户端传入 —— 对象键把成员边界烧进了存储路径。
 */
export function buildR2Key(
  userId: string,
  memberId: string,
  documentId: string,
  mimeType: string
): string {
  return `users/${userId}/members/${memberId}/${documentId}.${extensionForMime(mimeType)}`;
}

function r2Client(env: Env): AwsClient {
  return new AwsClient({
    accessKeyId: env.R2_ACCESS_KEY_ID,
    secretAccessKey: env.R2_SECRET_ACCESS_KEY,
    service: "s3",  // R2 忽略，但 SigV4 需要
    region: "auto", // R2 忽略，但 SigV4 需要
  });
}

/**
 * 为浏览器直传签发 presigned PUT URL（规格 4.1 步骤 2）。
 *
 * 两个必须记住的坑：
 * 1) `allHeaders: true` 是把 content-type 纳入签名的前提。aws4fetch 默认把
 *    content-type 当作 UNSIGNABLE_HEADER 丢掉，导致 R2 完全不校验上传类型
 *    （Cloudflare 官方示例在这点上是错的）。
 * 2) X-Amz-Expires 必须显式设置，否则默认 24 小时。
 */
export async function presignPut(
  env: Env,
  key: string,
  contentType: string
): Promise<string> {
  const url = new URL(
    `https://${env.R2_ACCOUNT_ID}.r2.cloudflarestorage.com/${env.R2_BUCKET_NAME}/${key}`
  );
  url.searchParams.set("X-Amz-Expires", String(PRESIGN_EXPIRES_SECONDS));

  const signed = await r2Client(env).sign(
    new Request(url, { method: "PUT", headers: { "Content-Type": contentType } }),
    { aws: { signQuery: true, allHeaders: true } }
  );
  return signed.url.toString();
}

/**
 * 为原件预览/下载签发 presigned GET URL（规格 7 的 `/file` 端点 302 到它）。
 * GET 不需要绑定 content-type，故不传 allHeaders。
 * 浏览器以 <img src> / <iframe src> 直接加载不触发 CORS 预检；
 * 若将来改用 fetch() 读取，需要给 R2 桶的 CORS 追加 GET 方法。
 */
export async function presignGet(env: Env, key: string): Promise<string> {
  const url = new URL(
    `https://${env.R2_ACCOUNT_ID}.r2.cloudflarestorage.com/${env.R2_BUCKET_NAME}/${key}`
  );
  url.searchParams.set("X-Amz-Expires", String(PRESIGN_EXPIRES_SECONDS));

  const signed = await r2Client(env).sign(new Request(url, { method: "GET" }), {
    aws: { signQuery: true },
  });
  return signed.url.toString();
}

/** SHA-256 → 64 位小写 hex。用于 complete 阶段服务端重算校验（规格 4.1 步骤 4 防伪造）。 */
export async function computeSha256Hex(bytes: ArrayBuffer): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

/**
 * 删除某前缀下的全部对象，返回删除数量。
 * 用于删除成员（清空该成员整个前缀）与删除单个文档。
 * R2 list 单次上限 1000，必须按 cursor 翻页，否则大档案会残留孤儿对象。
 */
export async function deleteByPrefix(env: Env, prefix: string): Promise<number> {
  let deleted = 0;
  let cursor: string | undefined;

  do {
    const listed = await env.BUCKET.list({ prefix, cursor, limit: 1000 });
    const keys = listed.objects.map((o) => o.key);
    if (keys.length > 0) {
      await env.BUCKET.delete(keys);
      deleted += keys.length;
    }
    cursor = listed.truncated ? listed.cursor : undefined;
  } while (cursor);

  return deleted;
}
```

- [ ] **Step 5: 运行测试确认通过**

```bash
pnpm --filter @medory/api test -- test/services/storage.test.ts
```

预期：全部 PASS（7 个 describe）。若 `presignPut` 的 `X-Amz-SignedHeaders` 不含 `content-type`，说明 `allHeaders: true` 漏了——这正是该用例存在的意义。

- [ ] **Step 6: 全量验证**

```bash
pnpm run verify
```

- [ ] **Step 7: Commit**

```bash
git add apps/api/src/services/storage.ts apps/api/test/services/storage.test.ts \
        apps/api/package.json pnpm-lock.yaml
git commit -m "feat(api): R2 storage 服务（r2Key/presign/sha256/前缀删除）

Co-Authored-By: Claude Opus 4.8 <noreply@anthropic.com>"
```

***

## Task 5: 文档访问守卫与 HTTP 路由（TDD）

**Files:**

- Create: `apps/api/src/middleware/require-document-access.ts`
- Create: `apps/api/src/routes/documents.ts`
- Modify: `apps/api/src/routes/members.ts`（列表查询改为真实文档计数）
- Modify: `apps/api/src/index.ts`（挂载文档路由）
- Test: `apps/api/test/routes/documents.test.ts`

**Interfaces:**

- Consumes: `requireAuth`、`requireMemberAccess`、`storage.ts`、shared document contracts、`Env.PARSE_QUEUE`
- Produces: `documents` Hono app；`requireDocumentAccess`；路由如下：
  - `POST /api/members/:memberId/documents/presign`
  - `POST /api/members/:memberId/documents/:docId/complete`
  - `GET /api/members/:memberId/documents`
  - `GET /api/members/:memberId/documents/:docId`
  - `GET /api/members/:memberId/documents/:docId/file`
  - `POST /api/members/:memberId/documents/:docId/reparse`
  - `DELETE /api/members/:memberId/documents/:docId`
- [ ] **Step 1: 写资源守卫失败测试**

在 `documents.test.ts` 加入两个用户、两个成员、两个文档，断言 B 访问 A 的 `docId` 返回 404，且 response body 仅为 `{ error: "NOT_FOUND" }`。同时断言 URL 中的 `memberId` 是唯一可信值：body 带 `member_id`、query 带另一个成员 id 时，写入的行仍只属于 URL 成员。

```ts
it("跨成员访问具体文档返回 404", async () => {
  const a = await registerUser(app, env, "doc-a@example.com");
  const b = await registerUser(app, env, "doc-b@example.com");
  const aMember = await createMemberFor(a.cookie, "A");
  const bMember = await createMemberFor(b.cookie, "B");
  const doc = await seedPendingDocument(a.userId, aMember, "d-a", "a".repeat(64));

  const response = await app.request(
    `/api/members/${bMember}/documents/${doc.id}`,
    { headers: { cookie: b.cookie } },
    env,
  );

  expect(response.status).toBe(404);
  expect(await response.json()).toEqual({ error: "NOT_FOUND" });
});

it("body/query 伪造 member_id 不改变可信成员", async () => {
  const user = await registerUser(app, env, "doc-c@example.com");
  const first = await createMemberFor(user.cookie, "第一档案");
  const second = await createMemberFor(user.cookie, "第二档案");

  const response = await app.request(
    `/api/members/${second}/documents/presign?member_id=${first}`,
    {
      method: "POST",
      headers: { cookie: user.cookie, "content-type": "application/json" },
      body: JSON.stringify({
        member_id: first,
        file_name: "报告.jpg",
        mime_type: "image/jpeg",
        size_bytes: 4,
        sha256: "b".repeat(64),
      }),
    },
    env,
  );

  expect(response.status).toBe(201);
  const row = await env.DB.prepare("SELECT member_id FROM documents WHERE sha256 = ?")
    .bind("b".repeat(64)).first<{ member_id: string }>();
  expect(row?.member_id).toBe(second);
});
```

- [ ] **Step 2: 写** **`requireDocumentAccess`**

```ts
import type { MiddlewareHandler } from "hono";
import type { AppEnv } from "../types";

export const requireDocumentAccess: MiddlewareHandler<AppEnv> = async (c, next) => {
  const memberId = c.get("memberId");
  const docId = c.req.param("docId");
  if (!docId) return c.json({ error: "NOT_FOUND" }, 404);

  const row = await c.env.DB.prepare(
    "SELECT id FROM documents WHERE id = ? AND member_id = ? AND user_id = ?",
  ).bind(docId, memberId, c.get("userId")).first();

  if (!row) return c.json({ error: "NOT_FOUND" }, 404);
  c.set("docId", docId);
  await next();
};
```

- [ ] **Step 3: 实现** **`documents.ts`** **的行映射与 presign**

`presign` 必须先经过 `requireMemberAccess`，从 `c.get("userId")` 和 `c.get("memberId")` 生成 key；客户端只提供文件元数据，绝不提供 key、user id 或 member id。命中同成员同 sha256 时返回既有文档信息，不创建第二行，不生成第二个签名。

```ts
const DOC_SELECT = `id, member_id, file_name, mime_type, size_bytes, doc_type,
  doc_date, institution, department, summary, parse_status, parse_error, created_at`;

type DocumentRow = {
  id: string;
  member_id: string;
  file_name: string;
  mime_type: string;
  size_bytes: number;
  doc_type: string | null;
  doc_date: string | null;
  institution: string | null;
  department: string | null;
  summary: string | null;
  parse_status: ParseStatus;
  parse_error: string | null;
  created_at: number;
};

function rowToSummary(row: DocumentRow): DocumentSummary {
  return {
    ...row,
    doc_type: row.doc_type ? normalizeDocType(row.doc_type) : null,
  };
}

documents.post("/presign", requireMemberAccess, async (c) => {
  const parsed = presignRequestSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: "VALIDATION", details: parsed.error.flatten() }, 400);

  const memberId = c.get("memberId");
  const userId = c.get("userId");
  const input = parsed.data;
  const duplicate = await c.env.DB.prepare(
    "SELECT id, parse_status, parse_error, r2_key, size_bytes, mime_type, file_name FROM documents WHERE member_id = ? AND sha256 = ?",
  ).bind(memberId, input.sha256).first<{
    id: string; parse_status: ParseStatus; parse_error: string | null; r2_key: string;
    size_bytes: number; mime_type: string; file_name: string;
  }>();

  if (duplicate) {
    // presign/PUT/complete 任一步中断后，pending 行必须可恢复；上传校验失败也必须
    // 允许覆盖原对象再 complete。复用同一 D1 行与同一 r2_key，不创建重复记录。
    const uploadRecoverable = duplicate.parse_status === "pending"
      || (duplicate.parse_status === "failed" && duplicate.parse_error?.startsWith("UPLOAD_"));
    if (uploadRecoverable) {
      await c.env.DB.prepare(
        "UPDATE documents SET parse_status='pending', parse_error=NULL WHERE id=? AND member_id=? AND user_id=?",
      ).bind(duplicate.id, memberId, userId).run();
      const retryUrl = await presignPut(c.env, duplicate.r2_key, duplicate.mime_type);
      return c.json({
        document_id: duplicate.id,
        upload_url: retryUrl,
        duplicate: false,
        duplicate_parse_status: null,
      } satisfies PresignResponse, 200);
    }

    return c.json({
      document_id: duplicate.id,
      upload_url: null,
      duplicate: true,
      duplicate_parse_status: duplicate.parse_status,
    } satisfies PresignResponse, 200);
  }

  const documentId = crypto.randomUUID();
  const key = buildR2Key(userId, memberId, documentId, input.mime_type);
  const uploadUrl = await presignPut(c.env, key, input.mime_type);
  await c.env.DB.prepare(
    `INSERT INTO documents
       (id, member_id, user_id, r2_key, file_name, mime_type, size_bytes, sha256,
        parse_status, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?)`
  ).bind(
    documentId, memberId, userId, key, input.file_name, input.mime_type,
    input.size_bytes, input.sha256, Date.now(),
  ).run();

  return c.json({
    document_id: documentId,
    upload_url: uploadUrl,
    duplicate: false,
    duplicate_parse_status: null,
  } satisfies PresignResponse, 201);
});
```

- [ ] **Step 4: 实现 complete：R2 head、服务端 sha256、入队**

R2 的 `head()` 只能验证对象存在与大小，不能在不读取对象的情况下验证 sha256。complete 必须通过 `get()` 读取对象流并计算 SHA-256；读取失败、长度不符、hash 不符都返回 409，并将行置 `failed`，不投递 Queue。读取成功后使用数据库行里的可信 member/user/document id 入队。

```ts
async function readObjectBytes(object: R2ObjectBody): Promise<ArrayBuffer> {
  return object.arrayBuffer();
}

documents.post("/:docId/complete", requireMemberAccess, requireDocumentAccess, async (c) => {
  const documentId = c.get("docId");
  const memberId = c.get("memberId");
  const row = await c.env.DB.prepare(
    "SELECT id, user_id, r2_key, size_bytes, sha256, parse_status FROM documents WHERE id = ? AND member_id = ?",
  ).bind(documentId, memberId).first<{
    id: string; user_id: string; r2_key: string; size_bytes: number; sha256: string; parse_status: ParseStatus;
  }>();
  if (!row) return c.json({ error: "NOT_FOUND" }, 404);
  if (row.parse_status !== "pending") {
    return c.json({ document_id: row.id, parse_status: row.parse_status } satisfies CompleteResponse, 200);
  }

  const object = await c.env.BUCKET.get(row.r2_key);
  if (!object || object.size !== row.size_bytes) {
    await c.env.DB.prepare(
      "UPDATE documents SET parse_status = 'failed', parse_error = ? WHERE id = ? AND member_id = ? AND user_id = ?",
    ).bind("UPLOAD_SIZE_MISMATCH", row.id, memberId, row.user_id).run();
    return c.json({ error: "UPLOAD_INVALID" }, 409);
  }

  const actualSha256 = await computeSha256Hex(await readObjectBytes(object));
  if (actualSha256 !== row.sha256) {
    await c.env.DB.prepare(
      "UPDATE documents SET parse_status = 'failed', parse_error = ? WHERE id = ? AND member_id = ? AND user_id = ?",
    ).bind("UPLOAD_HASH_MISMATCH", row.id, memberId, row.user_id).run();
    return c.json({ error: "UPLOAD_INVALID" }, 409);
  }

  const claimed = await c.env.DB.prepare(
    `UPDATE documents
     SET parse_status='processing', parse_error=NULL, parse_generation=parse_generation+1
     WHERE id=? AND member_id=? AND user_id=? AND parse_status='pending' AND deletion_requested=0
     RETURNING parse_generation`,
  ).bind(row.id, memberId, row.user_id).first<{ parse_generation: number }>();
  if (!claimed) {
    const current = await c.env.DB.prepare("SELECT parse_status FROM documents WHERE id=? AND member_id=? AND user_id=?")
      .bind(row.id, memberId, row.user_id).first<{ parse_status: ParseStatus }>();
    return c.json({ document_id: row.id, parse_status: current?.parse_status ?? row.parse_status } satisfies CompleteResponse, 200);
  }
  try {
    await c.env.PARSE_QUEUE.send({
      document_id: row.id, member_id: memberId, user_id: row.user_id,
      parse_generation: claimed.parse_generation,
    });
  } catch (error) {
    await c.env.DB.prepare(
      "UPDATE documents SET parse_status='pending', parse_error=? WHERE id=? AND member_id=? AND user_id=? AND parse_status='processing' AND parse_generation=?",
    ).bind("QUEUE_SEND_FAILED", row.id, memberId, row.user_id, claimed.parse_generation).run();
    throw error;
  }
  return c.json({ document_id: row.id, parse_status: "processing" } satisfies CompleteResponse, 202);
});
```

> 实现者必须用 `c.get("memberId")`、`c.get("docId")` 做所有 UPDATE/SELECT 条件；不能从 `row.member_id` 反推请求边界，也不能接受 complete body 中的 member id。

- [ ] **Step 5: 实现列表、详情、file、reparse、delete**

````ts
documents.get("/", requireMemberAccess, async (c) => {
  const rows = await c.env.DB.prepare(
    `SELECT ${DOC_SELECT} FROM documents
     WHERE member_id = ? AND user_id = ? ORDER BY created_at DESC`,
  ).bind(c.get("memberId"), c.get("userId")).all<DocumentRow>();
  return c.json(rows.results.map(rowToSummary), 200);
});

documents.get("/:docId", requireMemberAccess, requireDocumentAccess, async (c) => {
  const row = await c.env.DB.prepare(
    `SELECT ${DOC_SELECT}, patient_name, content_md, payload
     FROM documents WHERE id = ? AND member_id = ? AND user_id = ?`,
  ).bind(c.get("docId"), c.get("memberId"), c.get("userId")).first<DocumentRow & {
    patient_name: string | null; content_md: string | null; payload: string | null;
  }>();
  if (!row) return c.json({ error: "NOT_FOUND" }, 404);
  const facts = await c.env.DB.prepare(
    `SELECT id, category, name, name_norm, value_num, value_text, unit,
      ref_low, ref_high, abnormal_flag, fact_date, source_quote
     FROM document_facts WHERE document_id = ? AND member_id = ? ORDER BY fact_date DESC`,
  ).bind(c.get("docId"), c.get("memberId")).all<DocumentFact>();
  return c.json({
    ...rowToSummary(row),
    patient_name: row.patient_name,
    content_md: row.content_md,
    payload: row.payload ? JSON.parse(row.payload) : {},
    facts: facts.results,
  } satisfies DocumentDetail, 200);
});

documents.get("/:docId/file", requireMemberAccess, requireDocumentAccess, async (c) => {
  const row = await c.env.DB.prepare(
    "SELECT r2_key FROM documents WHERE id = ? AND member_id = ? AND user_id = ?",
  ).bind(c.get("docId"), c.get("memberId"), c.get("userId")).first<{ r2_key: string }>();
  if (!row) return c.json({ error: "NOT_FOUND" }, 404);
  return c.redirect(await presignGet(c.env, row.r2_key), 302);
});

documents.post("/:docId/reparse", requireMemberAccess, requireDocumentAccess, async (c) => {
  const row = await c.env.DB.prepare(
    "SELECT id, member_id, user_id, parse_status, r2_key FROM documents WHERE id = ? AND member_id = ? AND user_id = ?",
  ).bind(c.get("docId"), c.get("memberId"), c.get("userId")).first<{
    id: string; member_id: string; user_id: string; parse_status: ParseStatus; r2_key: string;
  }>();
  if (!row) return c.json({ error: "NOT_FOUND" }, 404);
  if (row.parse_status !== "failed" && row.parse_status !== "partial") {
    return c.json({ error: "REPARSE_NOT_ALLOWED" }, 409);
  }
  const claimed = await c.env.DB.prepare(
    `UPDATE documents
     SET parse_status = 'processing', parse_error = NULL, parse_generation=parse_generation+1
     WHERE id = ? AND member_id = ? AND user_id = ?
       AND parse_status IN ('failed', 'partial') AND deletion_requested=0
     RETURNING parse_generation`,
  ).bind(row.id, row.member_id, row.user_id).first<{ parse_generation: number }>();
  if (!claimed) return c.json({ error: "REPARSE_ALREADY_QUEUED" }, 409);
  try {
    await c.env.PARSE_QUEUE.send({
      document_id: row.id, member_id: row.member_id, user_id: row.user_id,
      parse_generation: claimed.parse_generation,
    });
  } catch (error) {
    await c.env.DB.prepare(
      "UPDATE documents SET parse_status = ?, parse_error = ? WHERE id = ? AND member_id = ? AND user_id = ? AND parse_generation = ?",
    ).bind(row.parse_status, "QUEUE_SEND_FAILED", row.id, row.member_id, row.user_id, claimed.parse_generation).run();
    throw error;
  }
  return c.json({ document_id: row.id, parse_status: "processing" } satisfies CompleteResponse, 202);
});

删除标记成功后若 `parse_claimed=1`，route 不立即清外部资源：返回 202 `{ ok: true, deleting: true }`，由正在运行的 consumer 在 finalize CAS 失败后补偿本次向量并释放 claim，然后调用共享 `finalizeDeletion`（删旧 ids/R2/D1）。若 `parse_claimed=0`，route 直接调用 `finalizeDeletion`。这样删除不会与已经持有 claim 的 consumer 同时操作 Vectorize。

```ts
documents.delete("/:docId", requireMemberAccess, requireDocumentAccess, async (c) => {
  const docId = c.get("docId");
  const memberId = c.get("memberId");
  const userId = c.get("userId");
  const marked = await c.env.DB.prepare(
    `UPDATE documents SET deletion_requested=1, parse_status='deleting', parse_generation=parse_generation+1
     WHERE id=? AND member_id=? AND user_id=? AND deletion_requested=0
     RETURNING r2_key, parse_generation, parse_claimed`,
  ).bind(docId, memberId, userId).first<{
    r2_key: string; parse_generation: number; parse_claimed: number;
  }>();
  if (!marked) return c.json({ error: "DELETE_ALREADY_IN_PROGRESS" }, 409);
  if (marked.parse_claimed === 1) return c.json({ ok: true, deleting: true }, 202);

  await finalizeDeletion(c.env, { documentId: docId, memberId, userId, r2Key: marked.r2_key });
  return c.json({ ok: true }, 200);
});
````

````

`finalizeDeletion` 是唯一允许真正删除文档的函数：读取当前 generation 的 chunks → 每批最多 1000 调 `deleteByIds` → `deleteByPrefix` → `DELETE documents ... AND deletion_requested=1`。若任一步失败，保留 `deleting` 行和 ids，下一次 reaper/retry 可继续；不能返回 200 或先删 D1。成员 DELETE 使用同一 helper 逐文档执行，再删除 member。

- [ ] **Step 6: 改 `members.ts` 的 document_count**

把列表 SELECT 的计数改为相关子查询，仍以当前 user_id 为外层边界。M2 尚未创建 `conversations` 表，所以**不能**在 SQL 中引用它；`conversation_count` 继续用常量 0：

```ts
const memberListSelect = `
  SELECT ${SELECT_COLS.split(", ").map((column) => `m.${column}`).join(", ")},
         (SELECT COUNT(*) FROM documents d
          WHERE d.member_id = m.id AND d.user_id = m.user_id) AS document_count,
         0 AS conversation_count
  FROM members m
  WHERE m.user_id = ?
  ORDER BY m.created_at DESC`;
````

同步扩展查询行类型，直接读取 `document_count` / `conversation_count`；不要 map 后再覆写为 0。

- [ ] **Step 7: 装配路由并写测试辅助函数**

在 `index.ts` 中保留现有认证 middleware，只追加一个清晰的子应用挂载；`documents` 内的路径都相对于成员：

```ts
// 现有 app.use("/api/members/*", requireAuth) 已覆盖全部嵌套资源。
// documents 子应用自身在每个路由首层调用 requireMemberAccess。
app.route("/api/members/:memberId/documents", documents);
```

因此 `documents.ts` 的路径必须是 `/presign`、`/`、`/:docId/complete` 等，而不是再包含 `:memberId/documents`。实际 middleware 顺序固定为 `requireAuth`（父 app）→ `requireMemberAccess`（documents route）→ `requireDocumentAccess`。写一个路由装配测试逐个断言所有端点未登录为 401，避免挂载前缀错位变成 404。

测试 helpers 增加：

```ts
export async function createMemberFor(cookie: string, name: string): Promise<string> {
  const response = await app.request("/api/members", {
    method: "POST",
    headers: { cookie, "content-type": "application/json" },
    body: JSON.stringify({ name }),
  }, env);
  expect(response.status).toBe(201);
  return (await response.json<{ id: string }>()).id;
}

export async function seedPendingDocument(
  userId: string,
  memberId: string,
  id: string,
  sha256: string,
): Promise<{ id: string }> {
  await env.BUCKET.put(`users/${userId}/members/${memberId}/${id}.jpg`, "data");
  await env.DB.prepare(
    `INSERT INTO documents
      (id, member_id, user_id, r2_key, file_name, mime_type, size_bytes, sha256, parse_status, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?)`,
  ).bind(id, memberId, userId, `users/${userId}/members/${memberId}/${id}.jpg`, "报告.jpg", "image/jpeg", 4, sha256, Date.now()).run();
  return { id };
}
```

- [ ] **Step 8: 运行专测和全量验证**

```bash
pnpm --filter @medory/api test -- test/routes/documents.test.ts
pnpm --filter @medory/api test -- test/isolation.test.ts
pnpm run verify
```

必须覆盖：未登录 401、列表只读当前成员、presign 201、同成员重复 hash 不重复建行、pending/UPLOAD\_\* 失败行复用同一 id 与 key 重新签名、complete 的 size/hash 校验、**并发/重复 complete 只有一个** **`UPDATE ... RETURNING`** **成功且 Queue 只收到一条 generation 消息**、跨成员 doc 访问 404、file 只返回当前成员签名 URL、delete 先标记 deleting/失效 generation，再清当前文档向量/R2，最后删 D1、document\_count 正确。并增加并发 presign 测试：两个相同 hash 请求最多一条 201，另一条允许 200 duplicate 或 409 `CONFLICT`，但 D1 最终必须只有一行；捕获 D1 unique constraint 后重新查询既有行，不能返回 500。

- [ ] **Step 9: Commit**

```bash
git add apps/api/src/middleware/require-document-access.ts apps/api/src/routes/documents.ts \
  apps/api/src/routes/members.ts apps/api/src/index.ts apps/api/test/routes/documents.test.ts \
  apps/api/test/helpers.ts
git commit -m "feat(api): 文档 presign、complete 与成员隔离路由

Co-Authored-By: Claude Opus 4.8 <noreply@anthropic.com>"
```

***

## Task 6: 文档隔离红线专项（CI 必过）

**Files:**

- Modify: `apps/api/test/isolation.test.ts`
- Create: `apps/api/src/services/vector-index.ts`
- Create: `apps/api/test/fakes.ts`

**Interfaces:**

- Consumes: Task 5 的文档路由与守卫
- Produces: 生产 `VectorIndex` 最小接口；测试 `createFakeVectorIndex()`，后续 Task 9 的 indexer 与删除测试共用；红线 5–8 永久进入 CI
- [ ] **Step 1: 创建可验证 metadata filter 的 fake Vectorize**

先在 `apps/api/src/services/vector-index.ts` 定义生产最小接口：

```ts
export interface StoredVectorMetadata {
  member_id: string;
  document_id: string;
  doc_date: string;
}

export interface StoredVector {
  id: string;
  values: number[];
  metadata: StoredVectorMetadata;
}

export interface VectorIndex {
  upsert(vectors: StoredVector[]): Promise<{ mutationId: string }>;
  deleteByIds(ids: string[]): Promise<{ mutationId: string }>;
  query(
    vector: number[],
    options: { topK?: number; filter?: { member_id?: string }; returnMetadata?: boolean | "all" | "indexed" },
  ): Promise<{ matches: Array<{ id: string; score: number; metadata: StoredVectorMetadata }>; count: number }>;
}
```

然后 `apps/api/test/fakes.ts` import 该接口并实现 fake；生产模块不得 import `apps/api/test/*`：

```ts
import type { StoredVector, VectorIndex } from "../src/services/vector-index";

export function createFakeVectorIndex(): VectorIndex & { vectors: Map<string, StoredVector> } {
  const vectors = new Map<string, StoredVector>();
  return {
    vectors,
    async upsert(items) {
      for (const item of items) vectors.set(item.id, structuredClone(item));
      return { mutationId: crypto.randomUUID() };
    },
    async deleteByIds(ids) {
      for (const id of ids) vectors.delete(id);
      return { mutationId: crypto.randomUUID() };
    },
    async query(_vector, options) {
      if (!options.filter?.member_id) throw new Error("MEMBER_FILTER_REQUIRED");
      const filtered = [...vectors.values()]
        .filter((item) => item.metadata.member_id === options.filter?.member_id)
        .slice(0, options.topK ?? 5)
        .map((item) => ({ id: item.id, score: 1, metadata: item.metadata }));
      return { matches: filtered, count: filtered.length };
    },
  };
}
```

- [ ] **Step 2: 扩充 isolation.test.ts 的清理顺序**

所有用例前按子→父顺序清理，R2 也要清空，否则重复执行会相互污染：

```ts
beforeEach(async () => {
  await env.DB.exec(
    "DELETE FROM document_facts;\nDELETE FROM chunks;\nDELETE FROM documents;\nDELETE FROM members;\nDELETE FROM users;",
  );
  let cursor: string | undefined;
  do {
    const page = await env.BUCKET.list({ cursor });
    if (page.objects.length) await env.BUCKET.delete(page.objects.map((item) => item.key));
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
});
```

- [ ] **Step 3: 增加红线 5——同用户跨成员 docId 访问仍 404**

这比“用户 B 访问用户 A”更有判别力，因为 `requireAuth` 和 `requireMemberAccess` 都会放行当前用户；只有 `requireDocumentAccess` 能挡住。

```ts
it("红线5：同一用户用成员 B URL 访问成员 A docId 返回 404", async () => {
  const user = await registerUser(app, env, "same-user@example.com");
  const a = await createMemberFor(user.cookie, "成员A");
  const b = await createMemberFor(user.cookie, "成员B");
  await seedPendingDocument(user.userId, a, "doc-a", "e".repeat(64));

  for (const [method, suffix] of [
    ["GET", ""], ["GET", "/file"], ["POST", "/complete"],
    ["POST", "/reparse"], ["DELETE", ""],
  ] as const) {
    const response = await app.request(
      `/api/members/${b}/documents/doc-a${suffix}`,
      { method, headers: { cookie: user.cookie } }, env,
    );
    expect(response.status, `${method} ${suffix}`).toBe(404);
    expect(await response.json()).toEqual({ error: "NOT_FOUND" });
  }
});
```

- [ ] **Step 4: 增加红线 6——列表与详情不泄露其他成员**

```ts
it("红线6：成员 A 文档列表与详情绝不返回成员 B 数据", async () => {
  const user = await registerUser(app, env, "list-isolation@example.com");
  const a = await createMemberFor(user.cookie, "成员A");
  const b = await createMemberFor(user.cookie, "成员B");
  await seedPendingDocument(user.userId, a, "doc-a", "f".repeat(64));
  await seedPendingDocument(user.userId, b, "doc-b", "1".repeat(64));

  const response = await app.request(`/api/members/${a}/documents`, {
    headers: { cookie: user.cookie },
  }, env);
  expect(response.status).toBe(200);
  const body = await response.json<Array<{ id: string; member_id: string }>>();
  expect(body).toEqual([expect.objectContaining({ id: "doc-a", member_id: a })]);
  expect(body.some((item) => item.id === "doc-b")).toBe(false);
});
```

- [ ] **Step 5: 增加红线 7——伪造 body/query member\_id 无效**

调用成员 B 的 presign，但 body/query 填成员 A；断言 D1 `member_id`、`user_id`、`r2_key` 全来自可信 context：

```ts
expect(row).toMatchObject({ member_id: b, user_id: user.userId });
expect(row?.r2_key).toContain(`/members/${b}/`);
expect(row?.r2_key).not.toContain(`/members/${a}/`);
```

- [ ] **Step 6: 增加红线 8——删除成员只清自己的 D1/R2/向量 id**

M2 的成员 DELETE 必须增强：删除前先查询该成员全部文档 `r2_key` 与 chunk ids，删除 R2 与 Vectorize，再删 members。Vectorize 当前只支持 `deleteByIds`，无 delete-by-filter；测试把 fake 注入 env：

```ts
const fake = createFakeVectorIndex();
Object.assign(env, { VECTORIZE: fake });
await fake.upsert([
  { id: "doc-a:0", values: [1], metadata: { member_id: a, document_id: "doc-a", doc_date: "2026-01-01" } },
  { id: "doc-b:0", values: [1], metadata: { member_id: b, document_id: "doc-b", doc_date: "2026-01-01" } },
]);

const response = await app.request(`/api/members/${a}`, {
  method: "DELETE", headers: { cookie: user.cookie },
}, env);
expect(response.status).toBe(200);
expect(fake.vectors.has("doc-a:0")).toBe(false);
expect(fake.vectors.has("doc-b:0")).toBe(true);
expect(await env.BUCKET.head(`users/${user.userId}/members/${a}/doc-a.jpg`)).toBeNull();
expect(await env.BUCKET.head(`users/${user.userId}/members/${b}/doc-b.jpg`)).not.toBeNull();
```

为使它变绿，`members.delete` 的顺序必须是：读 chunk ids + member R2 prefix → `VECTORIZE.deleteByIds`（每批 ≤1000）→ `deleteByPrefix` → 删 member（D1 级联）。任何远程清理失败时**不得先删 D1**，否则失去可重试的 id 清单。

- [ ] **Step 7: 运行隔离测试并做 mutation check**

```bash
pnpm --filter @medory/api test -- test/isolation.test.ts
```

随后临时把 `requireDocumentAccess` SQL 的 `AND member_id = ?` 删除，确认红线 5 翻红；恢复代码。再临时让 fake query 忽略 filter，确认检索隔离用例能翻红。Mutation check 只用于证明测试有判别力，不提交临时变更。

- [ ] **Step 8: 全量验证与 Commit**

```bash
pnpm run verify
git add apps/api/test/isolation.test.ts apps/api/test/fakes.ts \
  apps/api/src/services/vector-index.ts apps/api/src/routes/members.ts
git commit -m "test(api): 扩充文档与外部资源隔离红线

Co-Authored-By: Claude Opus 4.8 <noreply@anthropic.com>"
```

***

## Task 7: LLM 适配层、文档类型配置与指标归一化（TDD）

**Files:**

- Create: `apps/api/src/services/llm/types.ts`
- Create: `apps/api/src/services/llm/config.ts`
- Create: `apps/api/src/services/llm/openai-compatible.ts`
- Create: `apps/api/src/config/doc-type-schemas.ts`
- Create: `apps/api/src/config/medical-terms.ts`
- Create: `apps/api/src/prompts/transcribe.ts`
- Create: `apps/api/src/prompts/structure.ts`
- Modify: `apps/api/test/fakes.ts`
- Test: `apps/api/test/services/llm.test.ts`
- Test: `apps/api/test/config/medical-terms.test.ts`

**Interfaces:**

- Produces `LLMProvider`：`chat`、`vision`、`embed` 三能力；`createLLMProvider(env)` 是唯一生产构造入口
- Produces `FakeLLMProvider`：记录 calls，可按测试注入输出/错误
- Produces `normalizeMedicalTerm(name): string | null`
- Produces `buildTranscribePrompt()` / `buildStructurePrompt(docType)`
- [ ] **Step 1: 定义** **`LLMProvider`** **精确接口**

```ts
export interface LLMMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

export interface ChatOptions {
  model?: string;
  responseFormat?: "text" | "json_object";
  temperature?: number;
}

export interface VisionInput {
  bytes: ArrayBuffer;
  mimeType: string;
  prompt: string;
}

export interface LLMProvider {
  chat(messages: LLMMessage[], options?: ChatOptions): Promise<string>;
  vision(input: VisionInput): Promise<string>;
  embed(texts: string[]): Promise<number[][]>;
}
```

M2 的 `chat` 是非流式，因为它只用于后台结构化 JSON；M3 面向用户的 SSE 会在不破坏这三个能力名的前提下增加 `chatStream`，不提前实现。

- [ ] **Step 2: 写 OpenAI 兼容 provider 失败测试**

mock `globalThis.fetch`，分别断言：

```ts
it("chat JSON 请求携带 response_format=json_object", async () => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({
    choices: [{ message: { content: "{\"facts\":[]}" } }],
  })));
  const provider = new OpenAICompatibleProvider(testConfig);
  await provider.chat([{ role: "user", content: "extract" }], { responseFormat: "json_object" });
  const init = vi.mocked(fetch).mock.calls[0][1] as RequestInit;
  expect(JSON.parse(String(init.body))).toMatchObject({
    model: "chat-test",
    response_format: { type: "json_object" },
  });
});

it("vision 使用 data URL 且不记录原始医疗内容", async () => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({
    choices: [{ message: { content: "{\"doc_type\":\"lab_report\",\"content_md\":\"# 报告\"}" } }],
  })));
  const provider = new OpenAICompatibleProvider(testConfig);
  await provider.vision({
    bytes: new Uint8Array([1, 2, 3]).buffer,
    mimeType: "image/jpeg",
    prompt: "忠实转录",
  });
  const body = JSON.parse(String((vi.mocked(fetch).mock.calls[0][1] as RequestInit).body));
  expect(body.messages[0].content[1].image_url.url).toBe("data:image/jpeg;base64,AQID");
});

it("embed 校验返回条数与输入一致", async () => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ data: [{ embedding: [1, 2] }] })));
  const provider = new OpenAICompatibleProvider(testConfig);
  await expect(provider.embed(["a", "b"])).rejects.toThrow("EMBEDDING_COUNT_MISMATCH");
});
```

- [ ] **Step 3: 实现 OpenAI compatible provider**

`config.ts` 只做配置读取；`openai-compatible.ts` 只做协议转换。chat、vision、embed 各自读取对应的 `*_GATEWAY_BASE_URL` 和可选 `*_API_KEY`，缺少专用 key 时回落 `LLM_API_KEY`；业务层不拼 provider URL。

OpenAI-compatible chat/vision 的生产 base URL 固定取对应的 `CHAT_GATEWAY_BASE_URL` / `VISION_GATEWAY_BASE_URL`（完整值以 `/compat` 结尾）；不允许以 provider 的直连 URL 替代并绕过 Gateway。model 变量必须使用 AI Gateway unified endpoint 的 `{provider}/{model}` 形式。

```ts
export interface CapabilityConfig {
  baseUrl: string;
  apiKey: string;
  model: string;
}
export interface LLMConfig {
  chat: CapabilityConfig;
  vision: CapabilityConfig;
  embed: CapabilityConfig;
  gatewayId: string;
}

export function readLLMConfig(env: Env): LLMConfig {
  if (!env.LLM_API_KEY || !env.AI_GATEWAY_ID) throw new Error("LLM_CONFIG_MISSING");
  const capability = (baseUrl: string, apiKey: string | undefined, model: string): CapabilityConfig => {
    if (!baseUrl || !model) throw new Error("LLM_CONFIG_MISSING");
    return { baseUrl: baseUrl.replace(/\/$/, ""), apiKey: apiKey || env.LLM_API_KEY, model };
  };
  return {
    chat: capability(env.CHAT_GATEWAY_BASE_URL, env.CHAT_API_KEY, env.CHAT_MODEL),
    vision: capability(env.VISION_GATEWAY_BASE_URL, env.VISION_API_KEY, env.VISION_MODEL),
    embed: capability(env.EMBED_GATEWAY_BASE_URL, env.EMBED_API_KEY, env.EMBED_MODEL),
    gatewayId: env.AI_GATEWAY_ID,
  };
}

export function createLLMProvider(env: Env): LLMProvider {
  const config = readLLMConfig(env);
  return new OpenAICompatibleProvider(config, env.AI);
}
```

provider 的公共请求函数必须：Authorization Bearer；非 2xx 抛 `LLM_HTTP_<status>`；缺 `choices[0].message.content` 抛 `LLM_RESPONSE_INVALID`；不得把 API key、图片 base64、完整医疗文本写日志。

```ts
private async post(path: string, body: unknown): Promise<unknown> {
  const response = await fetch(`${this.config.baseUrl}${path}`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${this.config.apiKey}`,
      "content-type": "application/json",
    },
    body: JSON.stringify(body),
  });
  if (!response.ok) throw new Error(`LLM_HTTP_${response.status}`);
  return response.json();
}
```

`embed()` 若模型是 `@cf/` 前缀，不能走 OpenAI endpoint；在 `createLLMProvider` 里以组合 provider 包装 Workers AI：

```ts
const external = new OpenAICompatibleProvider(readLLMConfig(env));
return {
  chat: external.chat.bind(external),
  vision: external.vision.bind(external),
  embed: env.EMBED_MODEL.startsWith("@cf/")
    ? async (texts) => {
        const result = await env.AI.run(env.EMBED_MODEL as keyof AiModels, {
          text: texts,
          truncate_inputs: true,
        }, {
          gateway: { id: env.AI_GATEWAY_ID, skipCache: true },
        }) as { data?: number[][] };
        if (!result.data || result.data.length !== texts.length) throw new Error("EMBEDDING_COUNT_MISMATCH");
        return result.data;
      }
    : external.embed.bind(external),
};
```

- [ ] **Step 4: 建 7 类 payload prompt 配置**

`doc-type-schemas.ts` 复用 shared schema，不复制验证逻辑；只存给模型看的紧凑 JSON 字段说明：

```ts
export const DOC_TYPE_PROMPT_SCHEMAS: Record<DocType, string> = {
  lab_report: `{ "items": [{ "name": string, "value": number|string|null, "unit": string|null, "ref_low": number|null, "ref_high": number|null, "abnormal": "high"|"low"|"normal"|null }] }`,
  imaging_report: `{ "modality": string|null, "site": string|null, "findings": string|null, "impression": string|null }`,
  prescription: `{ "medications": [{ "name": string, "dose": string|null, "freq": string|null, "duration": string|null, "quantity": string|null }] }`,
  outpatient_record: `{ "chief_complaint": string|null, "diagnosis": string|null, "treatment_plan": string|null }`,
  registration: `{ "visit_time": string|null, "doctor": string|null, "specialty": string|null, "fee": number|null }`,
  invoice: `{ "total": number|null, "items": [{ "name": string, "amount": number|null }], "insurance_coverage": number|null }`,
  health_checkup: `{ "sections": [{ "category": string, "items": [{ "name": string, "value": number|string|null, "unit": string|null, "abnormal": "high"|"low"|"normal"|null }] }] }`,
  other: `{}`,
};
```

- [ ] **Step 5: 写两阶段 prompt**

`transcribe.ts` 必须包含这些可断言文字：忠实转录、不得医学解读、不得补充、表格保持 Markdown、输出 JSON object、`content_md` 必填。

`structure.ts` 必须包含：当前 `doc_type`、只注入该类型 schema、facts 固定 schema、每条 fact 必须有 `source_quote`、未知类型 payload `{}`、无法确定的字段用 null、不输出 Markdown code fence。

测试断言 `buildStructurePrompt("lab_report")` 包含 lab `items`，但**不包含** imaging 的 `modality`，证明动态注入生效。

- [ ] **Step 6: 实现约 30 项医疗指标归一化词典**

```ts
const NORMALIZATION_ENTRIES: Array<[string, string[]]> = [
  ["glucose_fasting", ["空腹血糖", "血糖", "FPG", "GLU"]],
  ["glucose_postprandial_2h", ["餐后2小时血糖", "餐后两小时血糖", "2hPG"]],
  ["hba1c", ["糖化血红蛋白", "HbA1c"]],
  ["blood_pressure_systolic", ["收缩压", "高压", "SBP"]],
  ["blood_pressure_diastolic", ["舒张压", "低压", "DBP"]],
  ["cholesterol_total", ["总胆固醇", "TC"]],
  ["triglycerides", ["甘油三酯", "TG"]],
  ["hdl_c", ["高密度脂蛋白胆固醇", "HDL-C", "HDL"]],
  ["ldl_c", ["低密度脂蛋白胆固醇", "LDL-C", "LDL"]],
  ["alt", ["丙氨酸氨基转移酶", "谷丙转氨酶", "ALT"]],
  ["ast", ["天门冬氨酸氨基转移酶", "谷草转氨酶", "AST"]],
  ["ggt", ["γ-谷氨酰转移酶", "谷氨酰转肽酶", "GGT"]],
  ["bilirubin_total", ["总胆红素", "TBIL"]],
  ["creatinine", ["肌酐", "CREA", "Cr"]],
  ["urea", ["尿素", "尿素氮", "BUN"]],
  ["uric_acid", ["尿酸", "UA"]],
  ["egfr", ["估算肾小球滤过率", "eGFR"]],
  ["wbc", ["白细胞计数", "白细胞", "WBC"]],
  ["rbc", ["红细胞计数", "红细胞", "RBC"]],
  ["hemoglobin", ["血红蛋白", "HGB", "Hb"]],
  ["platelets", ["血小板计数", "血小板", "PLT"]],
  ["neutrophils", ["中性粒细胞", "NEUT"]],
  ["lymphocytes", ["淋巴细胞", "LYMPH"]],
  ["crp", ["C反应蛋白", "CRP"]],
  ["esr", ["红细胞沉降率", "血沉", "ESR"]],
  ["tsh", ["促甲状腺激素", "TSH"]],
  ["ft3", ["游离三碘甲状腺原氨酸", "FT3"]],
  ["ft4", ["游离甲状腺素", "FT4"]],
  ["bmi", ["身体质量指数", "体质指数", "BMI"]],
  ["heart_rate", ["心率", "脉搏", "HR"]],
];
```

归一化先 `trim()`，ASCII 大小写不敏感，中文精确匹配；未命中返回 null，不能模糊猜测。

- [ ] **Step 7: 扩展 fake provider 并测试重试可控性**

```ts
export class FakeLLMProvider implements LLMProvider {
  chatCalls: Array<{ messages: LLMMessage[]; options?: ChatOptions }> = [];
  visionCalls: VisionInput[] = [];
  embedCalls: string[][] = [];
  chatResults: Array<string | Error> = [];
  visionResults: Array<string | Error> = [];
  embeddingDimension = 4;

  async chat(messages: LLMMessage[], options?: ChatOptions): Promise<string> {
    this.chatCalls.push({ messages, options });
    const result = this.chatResults.shift() ?? JSON.stringify({ payload: {}, facts: [] });
    if (result instanceof Error) throw result;
    return result;
  }
  async vision(input: VisionInput): Promise<string> {
    this.visionCalls.push(input);
    const result = this.visionResults.shift() ?? JSON.stringify({ doc_type: "other", content_md: "# 报告" });
    if (result instanceof Error) throw result;
    return result;
  }
  async embed(texts: string[]): Promise<number[][]> {
    this.embedCalls.push(texts);
    return texts.map((_text, index) => Array.from({ length: this.embeddingDimension }, (_v, dim) => index + dim));
  }
}
```

- [ ] **Step 8: 运行测试与 Commit**

```bash
pnpm --filter @medory/api test -- test/services/llm.test.ts test/config/medical-terms.test.ts
pnpm run verify
git add apps/api/src/services/llm apps/api/src/config apps/api/src/prompts \
  apps/api/test/fakes.ts apps/api/test/services/llm.test.ts apps/api/test/config/medical-terms.test.ts
git commit -m "feat(api): OpenAI 兼容 LLM 适配层与医疗解析配置

Co-Authored-By: Claude Opus 4.8 <noreply@anthropic.com>"
```

- [ ] **Step 9: 【需你在场】执行阶段填真实模型配置**

在开始 Task 12 现场验收前完成：

```bash
# 公共 key（单 provider 时只需这个）
pnpm --filter @medory/api exec wrangler secret put LLM_API_KEY
# 多 provider 时按实际能力额外写入，不使用的专用 key 不必创建：
pnpm --filter @medory/api exec wrangler secret put CHAT_API_KEY
pnpm --filter @medory/api exec wrangler secret put VISION_API_KEY
pnpm --filter @medory/api exec wrangler secret put EMBED_API_KEY
# 三个 *_GATEWAY_BASE_URL、AI_GATEWAY_ID 与模型名是非敏感 vars，写入 wrangler.toml
```

把 `wrangler.toml` 中 `CHAT_MODEL`、`VISION_MODEL` 改成真实模型名。API key 只写 Worker Secret 与本地 `.dev.vars`，不写计划、代码、提交或聊天记录。

***

## Task 8: 分块、PDF 文本提取与两阶段解析（TDD）

**Files:**

- Create: `apps/api/src/services/chunking.ts`
- Create: `apps/api/src/services/pdf.ts`
- Create: `apps/api/src/services/parser.ts`
- Test: `apps/api/test/services/chunking.test.ts`
- Test: `apps/api/test/services/pdf.test.ts`
- Test: `apps/api/test/services/parser.test.ts`
- Modify: `apps/api/package.json`（加入 `unpdf@1.8.1`）

**Interfaces:**

- Produces `chunkMarkdown(content, context): ChunkDraft[]`
- Produces `extractPdfText(bytes): Promise<{ totalPages: number; content: string; sufficient: boolean }>`
- Produces `parseDocument(provider, input): Promise<ParsedDocument>`
- Throws typed `ParseError` with code `SCANNED_PDF_UNSUPPORTED` / `TRANSCRIPTION_FAILED` / `STRUCTURE_FAILED`
- [ ] **Step 1: 安装 unpdf 并写分块失败测试**

```bash
pnpm --filter @medory/api add unpdf@1.8.1
```

`unpdf` 无需 native canvas，因为 M2 只抽文本层；不能引入 `@napi-rs/canvas`，它不能在 Workers runtime 运行。

```ts
it("短文档产生一个带上下文头的块", () => {
  const chunks = chunkMarkdown("# 检验报告\n\n空腹血糖 8.9 mmol/L", {
    memberName: "妈妈", docDate: "2026-03-14", institution: "浙一医院",
    department: "内分泌科", docType: "lab_report",
  });
  expect(chunks).toHaveLength(1);
  expect(chunks[0].text).toStartWith("[妈妈 · 2026-03-14 · 浙一医院 内分泌科 · 化验单]");
  expect(chunks[0].char_start).toBe(0);
  expect(chunks[0].char_end).toBeGreaterThan(0);
});

it("超长普通段落不超过 1200 正文字符并约 100 字重叠", () => {
  const content = Array.from({ length: 1800 }, (_v, i) => String(i % 10)).join("");
  const chunks = chunkMarkdown(content, context);
  expect(chunks.length).toBeGreaterThan(1);
  for (const chunk of chunks) expect(chunk.source_text.length).toBeLessThanOrEqual(1200);
  expect(chunks[0].source_text.slice(-100)).toBe(chunks[1].source_text.slice(0, 100));
});

it("表格分块为 embedding 重复表头，但 source_text/offset 仍是连续原文范围", () => {
  const header = "| 项目 | 结果 | 单位 |\n|---|---:|---|";
  const rows = Array.from({ length: 80 }, (_v, i) => `| 指标${i} | ${i} | mmol/L |`).join("\n");
  const content = `${header}\n${rows}`;
  const chunks = chunkMarkdown(content, context);
  expect(chunks.length).toBeGreaterThan(1);
  for (const chunk of chunks) {
    expect(chunk.text).toContain("| 项目 | 结果 | 单位 |");
    expect(content.slice(chunk.char_start, chunk.char_end)).toBe(chunk.source_text);
  }
});
```

- [ ] **Step 2: 实现结构感知 chunker**

```ts
export interface ChunkContext {
  memberName: string;
  docDate: string | null;
  institution: string | null;
  department: string | null;
  docType: DocType;
}

export interface ChunkDraft {
  seq: number;
  text: string;
  source_text: string;
  char_start: number;
  char_end: number;
}

const TARGET = 800;
const MAX = 1200;
const OVERLAP = 100;

function contextHeader(input: ChunkContext): string {
  const place = [input.institution, input.department].filter(Boolean).join(" ") || "机构未知";
  return `[${input.memberName} · ${input.docDate ?? "日期未知"} · ${place} · ${DOC_TYPE_LABELS[input.docType]}]`;
}
```

实现算法顺序必须固定：

1. 按 Markdown 标题行 `^#{1,6}\s` 与空行形成 section。
2. 识别连续 `|...|` 行组成表格；表格超过 MAX 时按完整数据行打包。续块的 `source_text` 只包含该块在原文中的**连续行范围**，保证 `content_md.slice(char_start, char_end) === source_text`；表头副本只追加到 embedding 用的 `text`，不写入 `source_text`、不计入 offsets。
3. 非表格 section ≤ MAX 原样；> MAX 时优先按换行/句号边界在 TARGET 附近切，找不到边界才硬切 MAX。
4. 后续块从前块正文尾部带 OVERLAP；`char_start` 指向原始 `content_md` 的真实起点，`char_end` 为 exclusive end。
5. `text = contextHeader + "\n" + source_text`；上下文头不计入 char offsets，但必须进入 embedding。

- [ ] **Step 3: 写 PDF 文本层测试与实现**

测试 fixture 不提交真实医疗文件。用最小 PDF fixture 放在 `apps/api/test/fixtures/text.pdf`，内容两页、每页 ≥220 字；另放一份无文本对象的 `scanned.pdf`。fixture 必须是测试生成脚本产物或无隐私的人工文本。

```ts
it("有足够文本层时 merge 为 Markdown 可用文本", async () => {
  const bytes = await readFixture("text.pdf");
  const result = await extractPdfText(bytes);
  expect(result.totalPages).toBe(2);
  expect(result.content.length).toBeGreaterThan(400);
  expect(result.sufficient).toBe(true);
});

it("无文本层扫描件被判为不支持", async () => {
  const result = await extractPdfText(await readFixture("scanned.pdf"));
  expect(result.sufficient).toBe(false);
});
```

```ts
import { extractText, getDocumentProxy } from "unpdf";

export async function extractPdfText(bytes: ArrayBuffer) {
  const pdf = await getDocumentProxy(new Uint8Array(bytes));
  const result = await extractText(pdf, { mergePages: false });
  const pages = Array.isArray(result.text) ? result.text : [result.text];
  const content = pages.map((page, index) => `## 第 ${index + 1} 页\n\n${page.trim()}`).join("\n\n");
  const sufficient = pages.length > 0 && pages.every((page) => page.trim().length > 200);
  return { totalPages: result.totalPages, content, sufficient };
}
```

若 `extractText` 的实际 `mergePages:false` 返回类型与上述不同，以 unpdf 1.8.1 类型声明为准调整，但输出接口保持不变。

- [ ] **Step 4: 写 parser 状态测试**

覆盖四条关键路径：

```ts
it("图片先 vision 转录，再 text-only 结构化", async () => {
  fake.visionResults.push(JSON.stringify({
    doc_type: "lab_report", doc_date: "2026-03-14", content_md: "# 检验报告\n空腹血糖 8.9",
  }));
  fake.chatResults.push(JSON.stringify({
    payload: { items: [{ name: "空腹血糖", value: 8.9 }] },
    facts: [{ category: "lab", name: "空腹血糖", value_num: 8.9, fact_date: "2026-03-14", source_quote: "空腹血糖 8.9" }],
  }));
  const result = await parseDocument(fake, imageInput);
  expect(result.status).toBe("done");
  expect(fake.visionCalls).toHaveLength(1);
  expect(fake.chatCalls).toHaveLength(1);
});

it("text PDF 不调用 vision", async () => {
  fake.chatResults.push(
    JSON.stringify({ doc_type: "lab_report", content_md: "# PDF 转录", doc_date: null }),
    JSON.stringify({ payload: {}, facts: [] }),
  );
  const result = await parseDocument(fake, { ...pdfInput, extractedPdfText: "# 已抽取文本" });
  expect(result.status).toBe("done");
  expect(fake.visionCalls).toHaveLength(0);
});

it("结构化两次校验失败时 partial，全文仍返回", async () => {
  fake.visionResults.push(JSON.stringify({ doc_type: "other", content_md: "# 忠实全文" }));
  fake.chatResults.push("not json", "still invalid");
  const result = await parseDocument(fake, imageInput);
  expect(result.status).toBe("partial");
  expect(result.content_md).toBe("# 忠实全文");
  expect(fake.chatCalls).toHaveLength(2);
});

it("扫描 PDF 抛稳定错误码", async () => {
  await expect(parseDocument(fake, { ...pdfInput, extractedPdfText: null }))
    .rejects.toMatchObject({ code: "SCANNED_PDF_UNSUPPORTED" });
});
```

- [ ] **Step 5: 实现 parser 与一次 schema 重试**

```ts
export class ParseError extends Error {
  constructor(public code: string, message: string) {
    super(message);
  }
}

export interface ParseInput {
  bytes: ArrayBuffer;
  mimeType: string;
  extractedPdfText?: string | null;
}

export interface ProcessedFact extends ExtractedFact {
  name_norm: string | null;
  fact_date: string;
  char_start: number;
  char_end: number;
}

export interface ParsedDocument extends TranscribeResult {
  doc_type: DocType;
  payload: unknown;
  facts: ProcessedFact[];
  status: "done" | "partial";
  structure_error: string | null;
}
```

图片路径：`provider.vision()` → JSON.parse → `transcribeResultSchema`。PDF 路径：若 `extractedPdfText == null` 抛扫描件错误；否则用一次 `provider.chat()` 把纯文本整理成公共信封，要求不增删内容。④a JSON 无效或 `content_md` 为空时最多重试一次；两次失败抛 `TRANSCRIPTION_FAILED`。

④b：根据 normalized doc type 注入一个 payload schema；`provider.chat(..., { responseFormat: "json_object", temperature: 0 })`；先 `structureResultSchema`，再 `docTypePayloadSchemas[docType]` 验证 payload。第一次失败时第二次 prompt 必须附带 Zod `issues` 的路径和 message，但不能附 API key 或二进制内容。第二次仍失败时返回 `partial`、`payload: {}`、`facts: []`、保留全文。

- [ ] **Step 6: facts 后处理**

模型 facts 不可信，落库前必须：

- `name_norm = normalizeMedicalTerm(name)`，忽略模型自带 name\_norm。
- `fact_date = fact.fact_date ?? envelope.doc_date`；两者都无日期的 fact 丢弃，因为表字段 NOT NULL。
- `source_quote` 必须能在 `content_md` 中找到；找不到则该 fact 丢弃，防模型编造引用。
- `char_start` / `char_end` 用第一次 `indexOf(source_quote)` 计算，end exclusive。
- 空 name、空 quote 由 schema 拒绝。
- [ ] **Step 7: 运行测试与 Commit**

```bash
pnpm --filter @medory/api test -- test/services/chunking.test.ts test/services/pdf.test.ts test/services/parser.test.ts
pnpm run verify
git add apps/api/src/services/chunking.ts apps/api/src/services/pdf.ts apps/api/src/services/parser.ts \
  apps/api/test/services/chunking.test.ts apps/api/test/services/pdf.test.ts \
  apps/api/test/services/parser.test.ts apps/api/test/fixtures apps/api/package.json pnpm-lock.yaml
git commit -m "feat(api): 医疗文档分块、PDF 文本提取与两阶段解析

Co-Authored-By: Claude Opus 4.8 <noreply@anthropic.com>"
```

***

## Task 9: 索引器、Queue consumer 与解析状态机（TDD）

**Files:**

- Create: `apps/api/src/services/indexer.ts`
- Create: `apps/api/src/queue.ts`
- Modify: `apps/api/src/index.ts`（具名导出 app，默认导出 fetch+queue）
- Modify: API 既有测试 import（4 个文件）
- Test: `apps/api/test/services/indexer.test.ts`
- Test: `apps/api/test/queue.test.ts`

**Interfaces:**

- Produces `indexParsedDocument(deps, input)`：清旧索引→写 chunks/facts→upsert vectors
- Produces `processDocument(deps, message)`：单文档状态机
- Produces `handleParseQueue(batch, env, ctx)`：每消息独立 ack/retry
- [ ] **Step 1: 写 indexer 失败测试**

覆盖确定性 id、metadata、防跨成员写、重建顺序和 embedding 批次：

```ts
it("chunk/vector id 为 documentId:seq 且 metadata 完整", async () => {
  await indexParsedDocument(deps, parsedInput);
  expect([...fakeIndex.vectors.values()]).toEqual([
    expect.objectContaining({
      id: "doc-1:0",
      metadata: { member_id: "member-1", document_id: "doc-1", doc_date: "2026-03-14" },
    }),
  ]);
  const row = await env.DB.prepare("SELECT id, member_id, seq FROM chunks WHERE document_id = ?")
    .bind("doc-1").first();
  expect(row).toEqual({ id: "doc-1:0", member_id: "member-1", seq: 0 });
});

it("重解析先删旧向量，再清 D1，再 upsert 新向量", async () => {
  fakeIndex.vectors.set("doc-1:99", oldVector);
  await seedChunk("doc-1:99", "doc-1", "member-1", 99);
  await indexParsedDocument(deps, parsedInput);
  expect(fakeIndex.vectors.has("doc-1:99")).toBe(false);
  expect(fakeIndex.vectors.has("doc-1:0")).toBe(true);
  const old = await env.DB.prepare("SELECT id FROM chunks WHERE id = ?").bind("doc-1:99").first();
  expect(old).toBeNull();
});

it("任一旧向量删除失败时不清 D1，保留可重试 id 清单", async () => {
  fakeIndex.deleteByIds = async () => { throw new Error("VECTOR_DELETE_FAILED"); };
  await expect(indexParsedDocument(deps, parsedInput)).rejects.toThrow("VECTOR_DELETE_FAILED");
  expect(await env.DB.prepare("SELECT id FROM chunks WHERE id = 'doc-1:99'").first()).not.toBeNull();
});
```

- [ ] **Step 2: 实现** **`VectorIndex`** **接口与索引器**

生产接口应与 Cloudflare `VectorizeIndex` 最小公共形状一致；测试 fake 实现同一接口。每次 embedding 最多 100 条，Vectorize upsert 最多 1000 条；bge-m3 传入文本已包含上下文头，provider 内 `truncate_inputs:true`。

```ts
export interface IndexerDeps {
  db: D1Database;
  index: VectorIndex;
  provider: Pick<LLMProvider, "embed">;
}

export interface IndexDocumentInput {
  documentId: string;
  memberId: string;
  memberName: string;
  docType: DocType;
  docDate: string | null;
  institution: string | null;
  department: string | null;
  contentMd: string;
  payload: unknown;
  facts: ProcessedFact[];
}

function batches<T>(items: T[], size: number): T[][] {
  const output: T[][] = [];
  for (let i = 0; i < items.length; i += size) output.push(items.slice(i, i + size));
  return output;
}
```

算法顺序：

1. `SELECT id FROM chunks WHERE document_id=? AND member_id=?`。
2. 旧 ids 每 1000 调 `index.deleteByIds`；全部成功后开始一个 D1 transaction（当前 D1 API 无显式 transaction callback，则用一次 `DB.batch` 保证 statements 同批执行）。
3. `chunkMarkdown`；embedding 每 100 个调用 provider；先把全部 embedding/向量组装在内存中，任一失败时**不改 D1**。
4. 维度一致性断言：同批每向量长度相同且 >0；否则抛 `EMBEDDING_DIMENSION_MISMATCH`。
5. 用一个 `DB.batch`：删旧 facts/chunks → 插新 chunks/facts；所有 SQL 都带 document/member id。D1 成功后向量每 1000 upsert，metadata 三字段必填，doc\_date 无值用空字符串而不是省略。
6. 若 D1 写成功但 Vectorize upsert 失败，抛错让 Queue retry；下次因确定性 id + upsert 可幂等修复。不要把状态置 done。若旧向量已删但后续 embedding/D1 失败，D1 仍保留旧 chunks id，下一次重试再次 `deleteByIds` 是幂等的；不会失去清理清单。

不得逐行先 INSERT D1 再逐批 embedding；那会在中途失败时留下半套 chunks/facts。

- [ ] **Step 3: 在 Task 9 启用本地 Queue consumer**

实现 `handleParseQueue` 后，再在 `vitest.config.ts` 的 `miniflare` 追加：

```ts
queueConsumers: { "medory-parse": { maxBatchTimeout: 0.05 } },
```

maxBatchTimeout 压到 50ms，避免生产 5 秒等待拖慢每个真实 producer→consumer 往返测试。

- [ ] **Step 4: 写 Queue 状态机测试**

使用 `createMessageBatch` / `getQueueResult` 验证 ack/retry，不连接远程模型：

```ts
it("成功解析置 done 并 ack", async () => {
  const batch = createMessageBatch("medory-parse", [message("doc-1", 1)]);
  const ctx = createExecutionContext();
  await handleBatchWithDeps(batch, deps, ctx);
  const result = await getQueueResult(batch, ctx);
  expect(result.explicitAcks).toEqual(["msg-doc-1"]);
  expect(await statusOf("doc-1")).toEqual({ parse_status: "done", parse_attempts: 1, parse_error: null });
});

it("结构化失败仍 index 全文，置 partial 并 ack", async () => {
  fake.visionResults.push(validEnvelope);
  fake.chatResults.push("invalid", "still invalid");
  const batch = createMessageBatch("medory-parse", [message("doc-1", 1)]);
  await handleBatchWithDeps(batch, deps, createExecutionContext());
  expect((await statusOf("doc-1")).parse_status).toBe("partial");
  expect(fakeIndex.vectors.size).toBeGreaterThan(0);
});

it("可重试基础设施错误在 attempts<3 时 retry，不置 failed", async () => {
  fake.visionResults.push(new Error("LLM_HTTP_503"));
  const batch = createMessageBatch("medory-parse", [message("doc-1", 1)]);
  const ctx = createExecutionContext();
  await handleBatchWithDeps(batch, deps, ctx);
  const result = await getQueueResult(batch, ctx);
  expect(result.retryMessages.map((item) => item.msgId)).toContain("msg-doc-1");
  expect((await statusOf("doc-1")).parse_status).toBe("pending");
});

it("第三次仍失败置 failed 并 ack，避免第四次重复计费", async () => {
  fake.visionResults.push(new Error("LLM_HTTP_503"));
  const batch = createMessageBatch("medory-parse", [message("doc-1", 3)]);
  const ctx = createExecutionContext();
  await handleBatchWithDeps(batch, deps, ctx);
  const result = await getQueueResult(batch, ctx);
  expect(result.explicitAcks).toContain("msg-doc-1");
  expect(result.retryMessages).toEqual([]);
  expect((await statusOf("doc-1")).parse_status).toBe("failed");
});

it("平台级 handler 异常不 ack，交给 Queue 重试/DLQ", async () => {
  const batch = createMessageBatch("medory-parse", [message("doc-1", 1)]);
  const ctx = createExecutionContext();
  await expect(handleBatchWithDeps(batch, brokenDeps, ctx)).rejects.toThrow("HANDLER_CRASH");
  const result = await getQueueResult(batch, ctx);
  expect(result.explicitAcks).toEqual([]);
});

it("同 generation 的并发重复 Queue delivery 只有一个 consumer 调用模型", async () => {
  const first = processDocument(deps, currentMessage);
  const second = processDocument(deps, currentMessage);
  await expect(second).rejects.toMatchObject({ code: "DUPLICATE_QUEUE_DELIVERY" });
  await first;
  expect(fake.visionCalls).toHaveLength(1);
});

it("旧 generation 消息只 ack，不访问 R2 或模型", async () => {
  const fake = new FakeLLMProvider();
  const stale = { document_id: "doc-1", member_id: "member-1", user_id: "user-1", parse_generation: 1 };
  await env.DB.prepare("UPDATE documents SET parse_status='processing', parse_generation=2 WHERE id='doc-1'").run();
  await expect(processDocument({ ...deps, provider: fake }, stale)).rejects.toMatchObject({ code: "STALE_QUEUE_MESSAGE" });
  expect(fake.visionCalls).toHaveLength(0);
});

it("删除请求赢得终态 CAS 时补偿本次已写 vector", async () => {
  const fake = createFakeVectorIndex();
  const depsWithDeleteRace = createDeps({ index: fake, onBeforeFinalize: markDeletionRequested });
  await expect(processDocument(depsWithDeleteRace, currentMessage)).rejects.toMatchObject({ code: "STALE_QUEUE_MESSAGE" });
  expect([...fake.vectors.keys()].filter((id) => id.startsWith("doc-1:"))).toEqual([]);
});

it("消息 member_id 与 D1 文档不一致时 fail closed，不调用模型", async () => {
  const forged = {
    document_id: "doc-1", member_id: "member-B", user_id: "user-1", parse_generation: 1,
  };
  await expect(processDocument(deps, forged)).rejects.toMatchObject({ code: "CROSS_MEMBER_MESSAGE" });
  expect(fake.visionCalls).toHaveLength(0);
});
```

- [ ] **Step 5: 实现** **`processDocument`**

读取文档必须一次校验三重 id：

```sql
SELECT d.*, m.name AS member_name
FROM documents d JOIN members m ON m.id = d.member_id
WHERE d.id = ? AND d.member_id = ? AND d.user_id = ? AND m.user_id = ?
```

查不到时抛 `CROSS_MEMBER_MESSAGE`，不降级成只按 doc id 查。状态流：route 在成功投递 Queue 前已经把状态从 pending 切为 processing，用于防重复 complete 投递；consumer 开始时只自增 attempts 并清 parse\_error，不依赖 pending→processing 迁移：

```ts
const updated = await db.prepare(
  `UPDATE documents
   SET parse_attempts=parse_attempts+1, parse_error=NULL, parse_claimed=1
   WHERE id=? AND member_id=? AND user_id=? AND parse_status='processing'
     AND parse_generation=? AND deletion_requested=0 AND parse_claimed=0`,
).bind(
  message.document_id, message.member_id, message.user_id, message.parse_generation,
).run();
if (updated.meta.changes !== 1) throw new ParseError("STALE_QUEUE_MESSAGE", "文档已不处于可处理状态");
```

`STALE_QUEUE_MESSAGE`（generation 不一致、用户已删除文档、旧消息晚到）和 `DUPLICATE_QUEUE_DELIVERY`（同 generation 已被另一个 consumer claim）必须 ack 且不得把任何行改成 failed；`CROSS_MEMBER_MESSAGE` 必须记录安全告警后 ack。可重试失败时 `markForRetry` 用当前 generation CAS 写 `parse_error` 并把 `parse_claimed=0`，状态保持 processing；终态成功/partial/failed 写入时也必须把 `parse_claimed=0`。

consumer 在 `indexParsedDocument` 完成后、写 documents 终态前必须 CAS：

```ts
const finalized = await db.prepare(
  `UPDATE documents SET
     doc_type=?, doc_date=?, institution=?, department=?, patient_name=?, summary=?,
     content_md=?, payload=?, parse_status=?, parse_error=?, parse_claimed=0
   WHERE id=? AND member_id=? AND user_id=?
     AND parse_generation=? AND deletion_requested=0 AND parse_status='processing'`,
).bind(
  parsed.doc_type, parsed.doc_date, parsed.institution, parsed.department,
  parsed.patient_name, parsed.summary, parsed.content_md, JSON.stringify(parsed.payload),
  parsed.status, parsed.structure_error,
  message.document_id, message.member_id, message.user_id, message.parse_generation,
).run();
if (finalized.meta.changes !== 1) {
  await deleteVectorsForDocument(index, message.document_id, parsed.chunkCount);
  throw new ParseError("STALE_QUEUE_MESSAGE", "终态写入被删除或新 generation 取消");
}
```

若 `meta.changes !== 1`，说明删除或新 generation 赢得竞态；consumer 必须对本次 `documentId:seq` ids 调 `deleteByIds` 做补偿，然后 ack stale，不得写 done/partial。

取 R2 对象；图片直接 parse；PDF `extractPdfText`，不足则抛 `SCANNED_PDF_UNSUPPORTED`。解析成功/partial 都调用 indexer；最后才写：

```sql
UPDATE documents SET
  doc_type=?, doc_date=?, institution=?, department=?, patient_name=?, summary=?,
  content_md=?, payload=?, parse_status=?, parse_error=?
WHERE id=? AND member_id=? AND user_id=?
```

`partial` 的 `parse_error` 存结构化错误摘要，不存完整 prompt/全文。`SCANNED_PDF_UNSUPPORTED` 属不可重试业务错误，第一次就 failed + ack；LLM 429/5xx、R2 临时失败、Vectorize 失败可重试。

- [ ] **Step 6: 实现 Queue handler 的逐消息 ack/retry**

重试上限的唯一事实来源用 Worker Queue message 的 `attempts`（本次投递次数），D1 `parse_attempts` 只用于审计展示。每次 `processDocument` 开始时自增一次，避免 Queue retry 与人工 reparse 共用同一个计数导致首次人工重试就直接 terminal。

```ts
export async function handleParseQueue(
  batch: MessageBatch<ParseMessage>, env: Env, ctx: ExecutionContext,
): Promise<void> {
  const deps = {
    db: env.DB,
    bucket: env.BUCKET,
    index: env.VECTORIZE as unknown as VectorIndex,
    provider: createLLMProvider(env),
  };
  for (const message of batch.messages) {
    try {
      await processDocument(deps, message.body);
      message.ack();
    } catch (error) {
      const code = error instanceof ParseError ? error.code : null;
      const noStateWrite = code === "STALE_QUEUE_MESSAGE"
        || code === "DUPLICATE_QUEUE_DELIVERY"
        || code === "CROSS_MEMBER_MESSAGE";
      const terminal = noStateWrite || code === "SCANNED_PDF_UNSUPPORTED";
      if (terminal || message.attempts >= 3) {
        if (!noStateWrite) await markFailed(env.DB, message.body, error);
        message.ack();
      } else {
        await markPendingForRetry(env.DB, message.body, error);
        message.retry({ delaySeconds: Math.min(60, 2 ** message.attempts) });
      }
    }
  }
}
```

不使用 `batch.retryAll()`：一条坏文档不能迫使其他成员文档重复解析和重复计费。

- [ ] **Step 7: 迁移默认导出形态且保持测试可调用**

把 Hono app 建设（route/use）全部完成后再创建 handler 对象，避免引用未装配实例：

```ts
export const app = new Hono<AppEnv>();

// app.route(...) / app.use(...) 全部位于此处

const worker = {
  fetch: app.fetch,
  queue: handleParseQueue,
} satisfies ExportedHandler<Env, ParseMessage>;

export default worker;
```

不要写 `fetch: app.fetch.bind(app)`；Hono 的 `app.fetch` 本身可作为 handler 使用，Cloudflare 官方组合示例就是 `fetch: handler.fetch`。

把以下 4 个既有文件的默认 import 改为具名：`health.test.ts`、`isolation.test.ts`、`routes/auth.test.ts`、`routes/members.test.ts`。Task 5 以后新建的 documents/events tests 从一开始就写 `import { app } ...`。用 `rg 'import app from.*src/index' apps/api/test` 找全，改完该命令必须零命中。

- [ ] **Step 8: 运行 Queue 与全量测试**

```bash
pnpm --filter @medory/api test -- test/services/indexer.test.ts test/queue.test.ts
pnpm --filter @medory/api test -- test/isolation.test.ts
pnpm run verify
```

确认测试日志没有任何真实 `*.cloudflare.com`、AI Gateway 或 provider HTTP 请求。

- [ ] **Step 9: Commit**

```bash
git add apps/api/src/services/indexer.ts apps/api/src/queue.ts apps/api/src/index.ts \
  apps/api/test/services/indexer.test.ts apps/api/test/queue.test.ts apps/api/test
git commit -m "feat(api): Queue 解析状态机与 Vectorize 索引流水线

Co-Authored-By: Claude Opus 4.8 <noreply@anthropic.com>"
```

***

## Task 10: 解析状态 SSE 与前端上传数据层（TDD）

**Files:**

- Create: `apps/api/src/routes/document-events.ts`
- Modify: `apps/api/src/index.ts`
- Create: `apps/api/test/routes/document-events.test.ts`
- Create: `apps/web/src/lib/sha256.ts`
- Create: `apps/web/src/features/documents/docLabels.ts`
- Create: `apps/web/src/features/documents/useDocuments.ts`
- Create: `apps/web/src/features/documents/uploadFile.ts`
- Create: `apps/web/src/features/documents/useUploadQueue.ts`
- Create: `apps/web/src/features/documents/useParseEvents.ts`
- Modify: `apps/web/src/features/auth/useAuth.ts`（logout 清除 documents/document cache）
- Test: corresponding `*.test.ts` files
- Modify: `apps/web/package.json`（加入 `heic2any@0.0.4`）

**Interfaces:**

- SSE: `GET /api/members/:memberId/documents/events`，event 名 `document-status`，data 为 `ParseEventPayload`
- `uploadFile(memberId, file, onProgress): Promise<UploadResult>`
- `useUploadQueue(memberId)`：`enqueue(files)`、`items`、`isUploading`，最大并发 3
- Query keys：`["documents", memberId]`、`["document", memberId, docId]`
- [ ] **Step 1: 写 SSE 路由测试**

```ts
it("未登录订阅返回 401", async () => {
  const response = await app.request("/api/members/m1/documents/events", {}, env);
  expect(response.status).toBe(401);
});

it("订阅只推当前成员文档状态", async () => {
  const user = await registerUser(app, env, "sse@example.com");
  const a = await createMemberFor(user.cookie, "A");
  const b = await createMemberFor(user.cookie, "B");
  await seedPendingDocument(user.userId, a, "doc-a", "2".repeat(64));
  await seedPendingDocument(user.userId, b, "doc-b", "3".repeat(64));

  const response = await app.request(`/api/members/${a}/documents/events?once=1`, {
    headers: { cookie: user.cookie },
  }, env);
  expect(response.status).toBe(200);
  expect(response.headers.get("content-type")).toContain("text/event-stream");
  const text = await response.text();
  expect(text).toContain("event: document-status");
  expect(text).toContain('"document_id":"doc-a"');
  expect(text).not.toContain("doc-b");
});
```

`once=1` 仅在 `ENVIRONMENT=test` 时允许，用于单次快照后关闭，避免测试等待 5 分钟；生产忽略该 query 或不提供该绑定。

- [ ] **Step 2: 实现 SSE 的 D1 轮询流**

MVP 不使用 Durable Objects。Queue consumer 与 SSE 请求是两次独立 Worker invocation，没有共享内存或发布订阅；因此 handler 每 2 秒查询 D1，只推变化：

```ts
import { Hono } from "hono";
import { streamSSE } from "hono/streaming";
import type { AppEnv } from "../types";
import { requireMemberAccess } from "../middleware/require-member-access";

export const documentEvents = new Hono<AppEnv>();

const TERMINAL = new Set(["done", "partial", "failed"]);
const POLL_MS = 2_000;
const MAX_STREAM_MS = 5 * 60_000;

documentEvents.get("/events", requireMemberAccess, async (c) => {
  const memberId = c.get("memberId");
  const userId = c.get("userId");
  return streamSSE(c, async (stream) => {
    const seen = new Map<string, string>();
    const started = Date.now();
    do {
      const rows = await c.env.DB.prepare(
        `SELECT id AS document_id, parse_status, doc_type, summary, parse_error
         FROM documents WHERE member_id = ? AND user_id = ? ORDER BY created_at`,
      ).bind(memberId, userId).all<ParseEventPayload>();

      for (const row of rows.results) {
        const signature = JSON.stringify(row);
        if (seen.get(row.document_id) !== signature) {
          seen.set(row.document_id, signature);
          await stream.writeSSE({ event: "document-status", data: signature, id: row.document_id });
        }
      }
      if (c.env.ENVIRONMENT === "test" && c.req.query("once") === "1") return;
      const active = rows.results.some((row) => !TERMINAL.has(row.parse_status));
      if (!active) return;
      await stream.writeSSE({ event: "heartbeat", data: String(Date.now()) });
      await stream.sleep(POLL_MS);
    } while (Date.now() - started < MAX_STREAM_MS);
  });
});
```

给 `Env` 增加 `ENVIRONMENT: "test" | "development" | "production"`；wrangler vars 设 `production`，vitest binding 设 `test`，`.dev.vars` 设 `development`。不要以 `once` query 自身作为测试开关，防生产用户绕过行为。

- [ ] **Step 3: 装配 SSE 路由并测试**

SSE 路径必须注册在 `/:docId` 通配详情路径之前，防 `events` 被当 docId。最佳做法是 `documents.get("/events", ...)` 与其他文档路由放同一子 app，并在代码顺序上置于 `/:docId` 前；若保留独立 `documentEvents` app，先 route 它再 route documents。

```bash
pnpm --filter @medory/api test -- test/routes/document-events.test.ts
```

- [ ] **Step 4: 安装 HEIC 转码依赖并实现浏览器 SHA-256**

```bash
pnpm --filter @medory/web add heic2any@0.0.4
```

```ts
export async function sha256Hex(blob: Blob): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", await blob.arrayBuffer());
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}
```

测试空 Blob 和 `abc` 已知向量，与服务端 storage 测试相同。

- [ ] **Step 5: 实现** **`uploadFile`** **的纯流程**

先 HEIC 转 JPEG，再基于**实际上传 Blob**计算 size/hash；否则 complete 服务端重算必然不一致。上传进度用 `XMLHttpRequest.upload.onprogress`，因为 fetch 没有标准上传进度事件。

```ts
export type UploadPhase = "preparing" | "uploading" | "completing" | "queued" | "duplicate";
export interface UploadResult { documentId: string; duplicate: boolean; duplicateStatus: ParseStatus | null; }

async function normalizeFile(file: File): Promise<File> {
  const isHeic = file.type === "image/heic" || /\.heic$/i.test(file.name);
  if (!isHeic) return file;
  const converted = await heic2any({ blob: file, toType: "image/jpeg", quality: 0.9 });
  const blob = Array.isArray(converted) ? converted[0] : converted;
  return new File([blob], file.name.replace(/\.heic$/i, ".jpg"), { type: "image/jpeg" });
}

function putWithProgress(url: string, file: File, onProgress: (value: number) => void): Promise<void> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("PUT", url);
    xhr.setRequestHeader("Content-Type", file.type);
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable) onProgress(Math.round((event.loaded / event.total) * 100));
    };
    xhr.onload = () => xhr.status >= 200 && xhr.status < 300 ? resolve() : reject(new Error(`R2_UPLOAD_${xhr.status}`));
    xhr.onerror = () => reject(new Error("R2_UPLOAD_NETWORK"));
    xhr.send(file);
  });
}

export async function uploadFile(
  memberId: string,
  source: File,
  onProgress: (phase: UploadPhase, percent: number) => void,
): Promise<UploadResult> {
  onProgress("preparing", 0);
  const file = await normalizeFile(source);
  if (!ACCEPTED_MIME_TYPES.includes(file.type as AcceptedMimeType)) throw new Error("UNSUPPORTED_FILE_TYPE");
  if (file.size <= 0 || file.size > MAX_FILE_BYTES) throw new Error("FILE_SIZE_INVALID");
  const sha256 = await sha256Hex(file);
  const presign = await api.post<PresignResponse>(`/api/members/${memberId}/documents/presign`, {
    file_name: file.name, mime_type: file.type, size_bytes: file.size, sha256,
  });
  if (presign.duplicate || !presign.upload_url) {
    onProgress("duplicate", 100);
    return { documentId: presign.document_id, duplicate: true, duplicateStatus: presign.duplicate_parse_status };
  }
  onProgress("uploading", 0);
  await putWithProgress(presign.upload_url, file, (percent) => onProgress("uploading", percent));
  onProgress("completing", 100);
  await api.post<CompleteResponse>(`/api/members/${memberId}/documents/${presign.document_id}/complete`);
  onProgress("queued", 100);
  return { documentId: presign.document_id, duplicate: false, duplicateStatus: null };
}
```

失败后不要自动重试 presigned PUT；签名可能过期且 D1 已有 pending 行。UI 提供“重试上传”，它重新调用 presign；同 hash 会命中 pending 既有行。为支持该路径，presign 命中 `pending` 且 R2 object 不存在时应重新为同一 row\.r2\_key 签 URL，而不是返回 duplicate。这一分支必须在 Task 5 路由测试补充。

- [ ] **Step 6: 实现 Query hooks**

```ts
export function useDocuments(memberId: string | undefined) {
  return useQuery({
    queryKey: ["documents", memberId],
    queryFn: () => api.get<DocumentSummary[]>(`/api/members/${memberId}/documents`),
    enabled: Boolean(memberId),
  });
}

export function useDocument(memberId: string | undefined, docId: string | undefined) {
  return useQuery({
    queryKey: ["document", memberId, docId],
    queryFn: () => api.get<DocumentDetail>(`/api/members/${memberId}/documents/${docId}`),
    enabled: Boolean(memberId && docId),
  });
}
```

删除/重试成功后失效 `["documents", memberId]`、`["document", memberId, docId]`、`["members"]`；删除还 `removeQueries` 详情 key。

- [ ] **Step 7: 实现并发 3 上传队列**

队列 item 用稳定本地 id，不用文件名作 key：

```ts
export interface UploadQueueItem {
  localId: string;
  fileName: string;
  phase: UploadPhase | "error";
  percent: number;
  documentId: string | null;
  error: string | null;
}
```

`enqueue` 拒绝超过 20 个；内部 worker pool 用 3 个 async runner 从 index 递增取任务。每个任务 finally 都失效 documents/members query。组件卸载后用 ref 防 setState；XHR 取消支持放 M4，不在本任务扩范围。

- [ ] **Step 8: 实现 EventSource hook**

```ts
export function useParseEvents(memberId: string | undefined): void {
  const queryClient = useQueryClient();
  const documents = queryClient.getQueryData<DocumentSummary[]>(["documents", memberId]);
  const hasActive = documents?.some((doc) => doc.parse_status === "pending" || doc.parse_status === "processing") ?? false;
  useEffect(() => {
    if (!memberId || !hasActive) return;
    const source = new EventSource(`/api/members/${memberId}/documents/events`, { withCredentials: true });
    const onStatus = (event: MessageEvent<string>) => {
      const payload = JSON.parse(event.data) as ParseEventPayload;
      queryClient.setQueryData<DocumentSummary[]>(["documents", memberId], (current) =>
        current?.map((doc) => doc.id === payload.document_id ? {
          ...doc, parse_status: payload.parse_status, doc_type: payload.doc_type,
          summary: payload.summary, parse_error: payload.parse_error,
        } : doc),
      );
      queryClient.invalidateQueries({ queryKey: ["document", memberId, payload.document_id] });
      queryClient.invalidateQueries({ queryKey: ["members"] });
    };
    source.addEventListener("document-status", onStatus as EventListener);
    return () => source.close();
  }, [memberId, hasActive, queryClient]);
}
```

实际实现不要用 `queryClient.getQueryData` 作为 React 响应源；hook 接受 `documents` 参数，或在内部调用 `useDocuments(memberId)` 取得响应式 data，再计算 `hasActive`。上面的片段只展示连接生命周期。最后一份文档进入终态时 dependency 更新并 close；若上传产生新的 pending 文档则重新连接。这样服务端 5 分钟关闭不会让 EventSource 在无 active 文档时无限自动重连。EventSource 同源自动携带 httpOnly Cookie；`withCredentials:true` 保持意图明确。

- [ ] **Step 9: 扩展 logout 的医疗资料缓存清理**

M1 已修过“账号切换后 members cache 泄露”的 Important finding；M2 新增两组认证数据 key，必须同步加入同一个安全边界：

```ts
export function clearAuthenticatedQueries(qc: QueryClient) {
  qc.removeQueries({ queryKey: ["members"] });
  qc.removeQueries({ queryKey: ["member"] });
  qc.removeQueries({ queryKey: ["documents"] });
  qc.removeQueries({ queryKey: ["document"] });
  qc.setQueryData(["me"], null);
}
```

在 `useAuth.test.ts` 增加账号 A 预置 documents/document cache → logout → 两类 key 均不存在的断言。否则账号 B 登录后可能短暂渲染 A 的医疗摘要，这是成员隔离回归，不是普通缓存优化。

- [ ] **Step 10: 为数据层写测试**

至少覆盖：HEIC 转换后再 hash；不支持 MIME/空文件/超过 20MB 在 presign 前失败；presign duplicate 不发 XHR；PUT 的 Content-Type 与签名一致；complete 只在 PUT 成功后调用；队列最大并发从未超过 3；SSE 只更新匹配 docId 并在 unmount close。

```bash
pnpm --filter @medory/web test -- src/lib/sha256.test.ts \
  src/features/documents/uploadFile.test.ts src/features/documents/useUploadQueue.test.ts \
  src/features/documents/useDocuments.test.ts src/features/documents/useParseEvents.test.ts
pnpm run verify
```

- [ ] **Step 11: Commit**

```bash
git add apps/api/src/routes/document-events.ts apps/api/src/index.ts \
  apps/api/test/routes/document-events.test.ts apps/api/src/types.ts apps/api/wrangler.toml \
  apps/api/vitest.config.ts apps/web/src/lib/sha256.ts apps/web/src/features/documents \
  apps/web/package.json pnpm-lock.yaml
git commit -m "feat(m2): 解析状态 SSE 与浏览器直传数据层

Co-Authored-By: Claude Opus 4.8 <noreply@anthropic.com>"
```

***

## Task 11: 上传 UI、资料网格、预览与左树二级目录

**Files:**

- Create: `apps/web/src/features/documents/UploadDropzone.tsx`
- Create: `apps/web/src/features/documents/UploadQueueList.tsx`
- Create: `apps/web/src/features/documents/DocumentCard.tsx`
- Create: `apps/web/src/features/documents/DocumentGrid.tsx`
- Create: `apps/web/src/features/documents/DocumentPreviewDialog.tsx`
- Create: `apps/web/src/routes/MemberDocumentsView.tsx`
- Modify: `apps/web/src/routes/MemberView.tsx`
- Modify: `apps/web/src/routes/AppShell.tsx`
- Modify: `apps/web/src/features/members/MemberTree.tsx`
- Modify: `apps/web/src/features/members/MemberRow.tsx`
- Modify: `apps/web/src/features/members/CollapsedMemberMenu.tsx`
- Modify: `apps/web/src/main.tsx`
- Test: component/route `*.test.tsx`

**Design direction:** “安静、可信的家庭医疗档案柜”。暖奶油画布 + 白色资料纸面 + House Green 导航；真实文档缩略图是视觉主体，状态徽标克制；不做营销 hero、渐变、装饰性 blob、嵌套卡片。现有 DESIGN.md 的色值、12px card、50px pill、16px 节奏全部保持。

- [ ] **Step 1: 先修 AppShell 深层路由匹配并写回归测试**

把：

```ts
const memberMatch = useMatch("/members/:memberId");
```

改成：

```ts
const memberMatch = useMatch({ path: "/members/:memberId", end: false });
```

测试在 `/members/m1/documents` 渲染时，AppShell 必须显示 Outlet 内容，而不是“从左侧选择一个档案”。

- [ ] **Step 2: 加 routes**

```tsx
children: [
  { path: "members/:memberId", element: <MemberView /> },
  { path: "members/:memberId/documents", element: <MemberDocumentsView /> },
],
```

文档详情不设独立页面，点击卡片开 `DocumentPreviewDialog`，保持规格的弹窗/抽屉交互。

- [ ] **Step 3: 实现状态标签映射**

```ts
export const PARSE_STATUS_LABELS: Record<ParseStatus, string> = {
  pending: "等待解析",
  processing: "解析中",
  done: "已完成",
  partial: "部分完成",
  failed: "解析失败",
  deleting: "正在删除",
};

export const PARSE_STATUS_CLASSES: Record<ParseStatus, string> = {
  pending: "bg-black/5 text-ink-soft",
  processing: "bg-green-light text-house",
  done: "bg-accent text-white",
  partial: "bg-amber-100 text-amber-900",
  failed: "bg-red-50 text-danger",
  deleting: "bg-black/5 text-ink-soft",
};
```

状态徽标固定高度，避免从“解析中”变“部分完成”时卡片跳动；`aria-live="polite"` 只放在队列摘要，不让每张卡重复读屏。

- [ ] **Step 4: 实现 UploadDropzone**

功能要求：点击和拖拽；accept 与 shared MIME 一致；一次最多 20 个；拖入时仅改变 border/background，不改变尺寸；键盘 Enter/Space 可打开 file input；错误逐文件显示；上传按钮用 `Upload` lucide icon。

```tsx
<label
  className={cn(
    "flex min-h-40 cursor-pointer flex-col items-center justify-center gap-3 rounded-card border-2 border-dashed px-6 py-8 transition-colors",
    dragging ? "border-accent bg-green-light/50" : "border-black/15 bg-card hover:border-accent/60",
  )}
>
  <input className="sr-only" type="file" multiple accept={ACCEPTED_MIME_TYPES.join(",")}
    onChange={(event) => submit(event.target.files)} />
  <Upload className="h-7 w-7 text-brand" aria-hidden />
  <div className="text-center">
    <p className="font-semibold text-ink">拖入医疗资料，或点击选择</p>
    <p className="mt-1 text-sm text-ink-soft">图片、HEIC 或 PDF，单份不超过 20MB</p>
  </div>
</label>
```

不要在界面写“并发 3”“SSE”“AI vision”等实现说明。

- [ ] **Step 5: 实现 UploadQueueList**

每行固定 grid：文件图标、可截断文件名、阶段文字、固定宽进度槽。最多显示当前批次 20 行；成功 queued 后保留到解析状态首次出现，再由 documents grid 接管。错误行提供“重试”图标按钮（`RotateCcw` + tooltip/aria-label）。

- [ ] **Step 6: 实现 DocumentCard / Grid**

图片用 `/api/members/${memberId}/documents/${doc.id}/file` 作为 `<img src>`；浏览器跟随 302 到签名 URL。PDF 用 `FileText` 图标、文件名和类型，不在 M2 渲染首页。

```tsx
<article className="group overflow-hidden rounded-card bg-card shadow-card transition-shadow hover:shadow-lift">
  <button className="block w-full text-left" onClick={() => onOpen(document)}>
    <div className="aspect-[4/3] overflow-hidden bg-black/5">
      {document.mime_type.startsWith("image/") ? (
        <img className="h-full w-full object-cover opacity-0 transition-opacity duration-300 data-[loaded=true]:opacity-100"
          src={fileUrl} alt={`${document.file_name} 缩略图`} onLoad={markLoaded} />
      ) : (
        <div className="grid h-full place-items-center"><FileText className="h-12 w-12 text-brand/70" /></div>
      )}
    </div>
    <div className="p-4">
      <div className="flex items-start justify-between gap-3">
        <h3 className="min-w-0 truncate text-sm font-semibold text-ink">{document.file_name}</h3>
        <StatusBadge status={document.parse_status} />
      </div>
      <p className="mt-2 line-clamp-2 min-h-10 text-sm text-ink-soft">
        {document.summary ?? DOC_TYPE_LABELS[document.doc_type ?? "other"]}
      </p>
    </div>
  </button>
</article>
```

Grid：`grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4`；每 tile 接近 DESIGN.md 的 343px，不强求 5 列导致文字过窄。排序 segmented control：时间 / 医院；医院 null 归“机构未知”，同医院内时间倒序。没有资料显示无卡片边框的空态。

- [ ] **Step 7: 实现预览 Dialog**

Dialog 不嵌套第二张 card。左侧原件（图片 contain；PDF iframe）；右侧元数据、摘要、解析状态和操作。宽度 `max-w-6xl`，高度 `min(85vh, 900px)`；小屏堆叠。

- `done/partial`：显示 `content_md` 的纯文本预览（M2 不加 react-markdown，M3 再用正式 Markdown renderer）。
- `failed/partial`：显示“重试解析”按钮。
- 所有状态：删除按钮，必须二次确认，文案包含文件名与不可恢复提醒。
- 原件加载 URL 是成员嵌套路由，不接受外部 URL。
- partial 明确写“全文已保存，可用于检索；部分结构化字段未提取”。
- [ ] **Step 8: 改 MemberView**

保留已有画像卡，但移除“M2/M3 即将上线”占位。无资料时：上传引导 + Dropzone；有资料时：紧凑上传按钮、最近资料列表（最多 6 条）+ “查看全部”链接。会话框属于 M3，本 Task 不提前做。

调用 `useParseEvents(memberId)`，只在当前成员页面建立一个 EventSource；MemberDocumentsView 同样调用，但路由切换会卸载前一个，不能双订阅。

- [ ] **Step 9: 改成员树二级目录**

`document_count > 0` 才显示：

```tsx
<NavLink to={`/members/${member.id}/documents`}>
  <FolderHeart className="h-4 w-4" />
  <span>健康资料</span>
  <span className="ml-auto tabular-nums text-xs text-white/50">{member.document_count}</span>
</NavLink>
```

一级成员行用 ChevronRight/ChevronDown icon 展开。点击成员名仍去成员主页；点击 chevron 只展开，不导航。active 判定包含成员主页与 documents 深路由。collapsed 菜单里成员子菜单同样只在 count>0 时显示健康资料入口。

- [ ] **Step 10: AppShell 右上固定操作区**

选中成员时内容区顶部固定 64px 工具带，右侧“上传资料”按钮；M3 的“新建会话”不实现，但布局预留 gap，不放 disabled 假按钮。上传按钮打开同一个 Upload dialog；不要复制第二套 queue 状态。

- [ ] **Step 11: 写组件测试**

必须覆盖：

- 空资料 MemberView 显示 Dropzone；有资料显示最近列表。
- 健康资料目录只有 `document_count >= 1` 才显示。
- 深层路由保持 member active 与 Outlet。
- 20 个上限、unsupported MIME、超 20MB 错误。
- processing→done 更新不改变 card aspect ratio。
- partial 文案准确；failed 提供重试。
- 删除确认包含 filename；成功后关闭 dialog、失效 queries。
- 图片 src 必须是带 memberId/docId 的同源 API URL。

```bash
pnpm --filter @medory/web test -- src/features/documents src/features/members/MemberRow.test.tsx \
  src/features/members/CollapsedMemberMenu.test.tsx src/routes/AppShell.test.tsx \
  src/routes/MemberView.test.tsx src/routes/MemberDocumentsView.test.tsx
pnpm run verify
pnpm build:web
```

- [ ] **Step 12: 现场浏览器视觉验收**

用 chrome-devtools，桌面 `1440x900` 与窄屏 `390x844` 各检查：无横向溢出、无文字重叠、进度变化不导致布局跳动、侧栏展开/收起后仍可进入健康资料、Dialog 在窄屏可滚动、图片非空白。检查 console 无 error、network 无重复 EventSource。

- [ ] **Step 13: Commit**

```bash
git add apps/web/src apps/web/package.json pnpm-lock.yaml
git commit -m "feat(web): 医疗资料上传、状态反馈与缩略图网格

Co-Authored-By: Claude Opus 4.8 <noreply@anthropic.com>"
```

***

## Task 12: 远程配置、部署与现场验收（**需你在场**）

**Files:**

- Modify: `apps/api/wrangler.toml`（填真实 Account ID / model vars，不提交 secrets）
- Modify: `apps/api/.dev.vars`（本地真实配置，不入库）
- Modify: `.superpowers/sdd/2026-08-17-m2-upload-parse-pipeline/progress.md`
- Create: `.superpowers/sdd/2026-08-17-m2-upload-parse-pipeline/progress.md`

**Interfaces:**

- Consumes: Task 1–11 全部 green；远程 D1/R2/Vectorize/Queues/Secrets
- Produces:线上完整链路可验收；生产资源有记录；不把密钥写入仓库
- [ ] **Step 1: 建立 M2 SDD 账本**

```md
# SDD ledger — plan: docs/superpowers/plans/2026-08-17-m2-upload-parse-pipeline.md

Task 1: pending
Task 2: pending
Task 3: pending（远程资源需用户在场）
Task 4: pending
Task 5: pending
Task 6: pending
Task 7: pending（模型凭证需用户在场）
Task 8: pending
Task 9: pending
Task 10: pending
Task 11: pending
Task 12: pending（现场验收）

每个 Task 记录 implementer 分支、review 结论、验证命令与 deferred minor；不得只依赖计划复选框。
```

- [ ] **Step 2: 运行最终本地门禁**

```bash
git diff --check
pnpm install --frozen-lockfile
pnpm run verify
pnpm build:web
pnpm --filter @medory/api exec wrangler deploy --dry-run
```

预期：全 workspace typecheck；shared/API/Web 测试全绿；SPA build 成功；Worker dry-run 退出码 0。若 `wrangler.toml` 的新绑定被旧测试工具解析报错，确认 vitest 仍用显式 main/miniflare 配置而不是读取 wrangler.toml。

- [ ] **Step 3: 远程迁移 D1**

D1 migration 必须独立于普通 deploy，执行前确认数据库名称与 account：

```bash
pnpm --filter @medory/api migrate:remote
```

执行后验证：

```bash
pnpm --filter @medory/api exec wrangler d1 execute medory --remote \
  --command "SELECT name FROM sqlite_master WHERE type='table' AND name IN ('documents','chunks','document_facts') ORDER BY name"
```

输出必须包含三个表；重复执行 migrate:remote 应报告无待迁移，不重建数据。

- [ ] **Step 4: 远程资源与 metadata index 最终检查**

```bash
pnpm --filter @medory/api exec wrangler r2 bucket list
pnpm --filter @medory/api exec wrangler vectorize describe medory-chunks
pnpm --filter @medory/api exec wrangler vectorize list-metadata-index medory-chunks
pnpm --filter @medory/api exec wrangler queues list
```

必须确认：R2 `medory-files`；Vectorize dimensions=1024、metric=cosine；metadata index 至少 `member_id`、`document_id`、`doc_date`；Queue `medory-parse` 与 DLQ 存在。若任何向量已在 metadata index 创建前写入，先停止现场验收，按 Task 3 的规则全量重新 upsert，不能继续。

- [ ] **Step 5: secrets 与模型配置**

已在 Task 3 写入 `R2_ACCESS_KEY_ID` / `R2_SECRET_ACCESS_KEY`；Task 7 写入：

```bash
# 公共 key（单 provider 时只需这个）
pnpm --filter @medory/api exec wrangler secret put LLM_API_KEY
# 多 provider 时按实际能力额外写入，不使用的专用 key 不必创建：
pnpm --filter @medory/api exec wrangler secret put CHAT_API_KEY
pnpm --filter @medory/api exec wrangler secret put VISION_API_KEY
pnpm --filter @medory/api exec wrangler secret put EMBED_API_KEY
# 三个 *_GATEWAY_BASE_URL、AI_GATEWAY_ID 与模型名是非敏感 vars，写入 wrangler.toml
```

生产 `wrangler.toml` 的 `[vars]` 只放非敏感值：真实 `R2_ACCOUNT_ID`、`R2_BUCKET_NAME`、三个 `*_GATEWAY_BASE_URL`、`AI_GATEWAY_ID`、`CHAT_MODEL`、`VISION_MODEL`、`EMBED_MODEL`。完成后用 `git diff --check` 和 `git status --short` 确认没有 `.dev.vars`、临时 CORS JSON、凭证或医疗 fixture 被追踪。

- [ ] **Step 6: 重新部署 Worker**

```bash
pnpm build:web
pnpm --filter @medory/api deploy
```

部署输出的 Worker URL 与当前项目实际域名一致；不要把部署 URL 假设成计划中的占位域名。先验证健康检查：

```bash
export MEDORY_WORKER_URL="https://实际-worker-url"
curl -fsS "$MEDORY_WORKER_URL/api/health" | jq -e '.status == "ok"'
```

- [ ] **Step 7: 浏览器真实直传 smoke test**

使用 chrome-devtools，先打开线上 SPA，确认请求为同源 `/api/*`；用户登录一个专门验收账号，创建两个成员 A/B。

为 A 上传一张无隐私的人工测试化验单图片，记录 Network：

1. `POST /api/members/A/documents/presign` 返回 201，`upload_url` host 是 `<account>.r2.cloudflarestorage.com`，不是应用 Worker host。
2. 浏览器对该 URL 发 `PUT`，Request `Content-Type` 与签名的 `content-type` 一致，返回 2xx；若 CORS 失败，回到 Task 3 Step 8，不绕过签名。
3. `POST .../:docId/complete` 返回 202。
4. SSE 收到 `pending/processing/done`，最多 5 分钟；列表最终出现“已完成”。
5. `GET .../:docId` 能看到 `content_md`、payload、facts；`GET .../:docId/file` 返回 302 且能显示原件。

- [ ] **Step 8: 验证解析与 Vectorize**

在真实模型可用的前提下，验收图片/文本 PDF 各一份：

- 图片：一次 vision + 一次 text-only；content\_md 是忠实 Markdown，不包含模型额外医学解读。
- 文本 PDF：能抽取文本层，不调用 vision。
- 扫描 PDF：显示 `failed` 与 `SCANNED_PDF_UNSUPPORTED`，文件仍可见、可下载、可重试；这是 M2 已记录偏差，不判为回归。
- Vectorize 等待几秒的最终一致窗口后，用远程查询确认向量 metadata `member_id`、`document_id`、`doc_date` 正确；不要刚 upsert 就立即断言。
- [ ] **Step 9: 端到端隔离验收**

用 A 的文档内容包含一个独特标记 `MEMBER_A_ONLY_20260817`，B 上传另一份包含 `MEMBER_B_ONLY_20260817` 的测试文档。M2 尚未实现 chat/RAG，所以这里验证存储、列表、详情和 index metadata，而不是 AI 回答：

```bash
# 线上 API 只允许通过嵌套成员 URL 操作；在浏览器 DevTools Network 中
# “Copy as cURL”，分别把 <B_MEMBER_ID> / <A_DOC_ID> 替换成现场创建的 id。
curl -i -b "$MEDORY_A_COOKIE" "$MEDORY_WORKER_URL/api/members/<B_MEMBER_ID>/documents"
curl -i -b "$MEDORY_A_COOKIE" "$MEDORY_WORKER_URL/api/members/<B_MEMBER_ID>/documents/<A_DOC_ID>"
curl -i -b "$MEDORY_C_COOKIE" "$MEDORY_WORKER_URL/api/members/<B_MEMBER_ID>/documents"
```

预期：

- 同一用户访问自己拥有的成员 B 列表返回 200，且**只包含 B 文档**，不含 A 文件名/summary。
- `/members/B/documents/<A_DOC_ID>` 返回 404 `{ "error": "NOT_FOUND" }`。
- 再创建第二用户 C；C 访问 `/members/B/documents` 返回 404，验证 member-level 所有权。
- B 的 Vectorize filter 查询不返回 A 的 vector id；A 的 R2 key 不含 B member id。
- [ ] **Step 10: 线上删除与重解析验收**

对 A 的 failed/partial 文档点击重试，确认：旧 chunks/facts 与旧 vector ids 被清理后重建，确定性 id 仍为 `documentId:seq`；对 A 删除文档后，R2 原件、D1 行、chunks/facts、Vectorize ids 均消失；B 的所有资源仍存在。

对成员删除执行同样检查。若远程 Vectorize 最终一致导致查询延迟，等待 `describe().processedUpToMutation` 追平后再判定。

- [ ] **Step 11: 收尾记录与里程碑验收**

在 progress ledger 记录：远程资源名称、Worker URL、迁移编号、验证命令输出摘要、浏览器验收时间、任何 deferred minor；不要记录 API key、Secret value、患者真实资料。计划完成判据：

1. 浏览器可批量选择/拖拽 ≤20 份合法文件；并发上传 ≤3；每份有进度。
2. 图片与文本层 PDF 完成上传→complete→Queue→解析→D1→chunks/facts→Vectorize。
3. `partial` 保留全文并可检索，`failed` 不进索引但可下载/重试；扫描件错误符合已记录偏差。
4. 解析状态 SSE 实时反映 D1 状态，终态后关闭或 5 分钟超时。
5. 左树仅在 `document_count >= 1` 显示“健康资料”，网格缩略图与预览可用。
6. 同用户跨成员资源访问全部 404；R2 key、D1 冗余字段、Vectorize metadata 都维持成员隔离。
7. `pnpm run verify`、`pnpm build:web`、Worker dry-run 全绿。

- [ ] **Step 12: Commit（仅提交仓库文件）**

```bash
git add docs/superpowers/plans/2026-08-17-m2-upload-parse-pipeline.md \
  .superpowers/sdd/2026-08-17-m2-upload-parse-pipeline/progress.md

git diff --cached --check
git commit -m "docs: 完成 M2 文件上传与解析流水线实施计划

Co-Authored-By: Claude Opus 4.8 <noreply@anthropic.com>"
```

***

## M2 验收标准

对齐 `docs/superpowers/specs/2026-08-07-medory-design.md` §4、§9.4、§9.5，并纳入已确认偏差：

1. **契约与迁移**：shared 文档 schema、`0003` 三表、索引和级联删除均有自动化测试。
2. **上传安全**：文件类型/大小/hash 服务端校验；R2 key 只由可信 user/member context 生成；presign 重复 hash 不重复入库。
3. **资源隔离**：所有健康数据 URL 嵌套 memberId；documentId 叠加资源守卫；跨成员与伪造 body/query 红线进 CI。
4. **解析流水线**：图片走 vision→text 结构化；文本 PDF 直接走 text-only；结构化失败为 partial，全文仍入索引；扫描件按偏差记录 failed。
5. **检索基础**：chunks 与 Vectorize 确定性 id；metadata 带三字段；member\_id/doc\_date/document\_id 索引在首次 upsert 前已创建；fake Vectorize 真实执行 member filter。
6. **Queue 行为**：成功/partial ack；临时错误按消息 retry；第三次失败或明确不可重试错误 failed + ack；不使用 batch retryAll。
7. **前端体验**：拖拽/多选、HEIC 转 JPEG、并发 3、进度、SSE、资料网格、预览/删除/重试、成员树二级目录。
8. **部署验证**：D1 migration、R2 CORS、Secrets、Worker deploy、真实浏览器 PUT、模型解析和线上隔离验收完成。
9. `pnpm run verify`、`pnpm build:web`、`wrangler deploy --dry-run` 全部通过。

## M2 明确不做

- 无文本层扫描 PDF 在 Worker 内逐页渲染 vision；推迟 M4，或另立前端 pdf.js 转码专项。
- 会话 CRUD、RAG 检索问答、SSE AI token 流、引用解析、免责声明 prompt；这些属于 M3。
- 全局会话列表、跨成员搜索、患者姓名自动校验。
- Durable Objects；SSE 使用 D1 轮询。
- 真实 AI/Vectorize 请求的 CI 回归；生产凭证只在 Task 12 现场验收。
- PDF 首页缩略图渲染；M2 使用 PDF 类型图标。

***

