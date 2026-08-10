# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## 项目概览

Medory 是一个家庭健康档案管理与 AI 医疗咨询平台，全栈部署在 Cloudflare 上。核心流程：为家庭成员建档 → 上传病历/化验单/影像等资料 → 异步解析为结构化数据与全文 → 在成员档案下发起 AI 会话，结合**该成员**资料给出有引用、可溯源的回答。

**当前状态**：项目处于 M0（骨架与部署验证）阶段，业务代码尚未落地。唯一的事实来源是两份文档，动手前必读：
- 设计规格：[docs/superpowers/specs/2026-08-07-medory-design.md](docs/superpowers/specs/2026-08-07-medory-design.md) — 架构、D1 数据模型、API 契约、隔离防线、解析流水线、前端结构的完整定义。
- M0 实施计划：[docs/superpowers/plans/2026-08-07-m0-skeleton-deploy.md](docs/superpowers/plans/2026-08-07-m0-skeleton-deploy.md) — 逐任务的脚手架与部署步骤（含根 `package.json` 脚本的权威定义）。

本文件是这两份文档的导航与硬约束速查，不重复其细节。

## 第一性约束：成员隔离（凌驾于一切之上）

回答成员 A 时**绝不允许**引用成员 B 的任何数据。这不是一个功能，而是贯穿路由、中间件、检索、Prompt、UI、测试每一层的硬约束。**极端情况下宁可返回错误，也绝不返回被污染的答案。** 任何涉及健康数据的改动都要问：这会不会破坏隔离？

四道防线（详见规格 3.2）：
1. **路由结构**：所有健康数据端点都嵌套在 `:memberId` 下，不带 memberId 的健康数据接口根本不存在。
2. **中间件**：`requireMemberAccess` 校验成员属于当前用户；`:docId`/`:convId` 端点再叠加 `requireDocumentAccess` / `requireConversationAccess` 防跨成员访问特定资源。
3. **检索层**：Vectorize metadata filter + D1 二次过滤 + 运行时越界断言（`CrossMemberLeakError` 直接抛错，不降级、不静默）。
4. **Prompt 层**：显式声明当前成员身份，资料仅属于这一位成员。

**铁律**：`memberId` **只能**从 URL 参数经中间件校验后取（`c.get('memberId')`），**禁止**从 request body 或 query 读取。下游所有 service 一律从 `c.get('memberId')` 取值。

## Cloudflare 架构

前端 Pages（Vite+React SPA）以相对路径 `/api/*` 调用后端 Workers（Hono），**同域部署**避免跨域，httpOnly Cookie 天然可用。后端各组件职责：

| 组件 | 绑定名 | 用途 |
|---|---|---|
| D1 | `DB` | 用户/成员/文档元数据/解析文本/facts/会话消息 |
| R2 | `BUCKET` | 原始图片/PDF，私有桶，仅经 Worker 签发短时 URL |
| Vectorize | `VECTORIZE` | 文档片段向量索引，`member_id` 作 metadata filter |
| Queues | `PARSE_QUEUE` | 上传后异步解析（避免 Worker 超时） |
| AI Gateway | — | 所有模型调用的统一出口（日志/缓存/限流/成本） |
| Workers AI | `AI` | 备选 embedding 提供方 |

**模型适配层**：`apps/api/src/services/llm/` 是薄适配层，只定义三个能力接口（`chat` 流式、`vision` 图转文、`embed` 向量化），默认走 OpenAI 兼容协议。换 provider = 改 Secrets（`JWT_SECRET`/`LLM_API_KEY`/`LLM_BASE_URL`）+ 3 个 model 变量（`CHAT_MODEL`/`VISION_MODEL`/`EMBED_MODEL`），**零代码改动**。所有模型请求经 `AI_GATEWAY_URL` 转发。

## Monorepo 结构

pnpm workspaces，三个包：
- `apps/api/` — Hono on Workers。`src/index.ts` 装配路由；`src/middleware/`（隔离守卫）；`src/routes/`（auth·members·documents·chat）；`src/services/`（storage·parser·indexer·retrieval·llm/）；`src/prompts/`；`src/queue.ts`（解析 Consumer）；`migrations/`（版本化 D1 SQL）；`wrangler.toml`。
- `apps/web/` — Vite+React SPA。`src/routes/`；`src/features/`（members·documents·chat）；`src/lib/api.ts`（类型安全 client）。
- `packages/shared/` — 前后端共享的 **zod schema 与类型，单一数据源**。新增/修改数据契约先改这里，前后端都从此消费。

## 常用命令

命令的权威定义在根 [package.json](package.json)（由 M0 计划 Task 1 建立）。核心：

```bash
pnpm install                 # 安装工作区依赖
pnpm dev:api                 # 起本地 Worker（wrangler dev，:8787）
pnpm dev:web                 # 起前端（vite，:5173，/api 代理到 :8787）
pnpm test                    # 跑 api 的 Vitest（@medory/api）
pnpm build:web               # 构建前端到 apps/web/dist
pnpm typecheck               # pnpm -r typecheck，全包类型检查
pnpm run verify              # typecheck + api 测试（提交前跑；注意用 run，pnpm ci 是内置装包命令）
```

本地联调需先起 Worker、再起前端，且首次要建本地 D1：
```bash
pnpm --filter @medory/api exec wrangler d1 migrations apply medory --local
```

单测过滤（Vitest）：
```bash
pnpm --filter @medory/api test -- health.test.ts        # 单文件
pnpm --filter @medory/api test -- -t "返回 200"          # 按测试名
```

部署（依赖 Cloudflare 账号，交互步骤见 M0 计划 Task 8）：
```bash
cd apps/api && wrangler deploy                           # 部署 Worker
wrangler d1 migrations apply medory --remote             # 应用远程迁移
pnpm build:web && wrangler pages deploy apps/web/dist --project-name medory-web
```

## 测试策略

- **单元/集成/隔离专项**：Vitest + `@cloudflare/vitest-pool-workers`（Miniflare），M1 起进 CI 必过。
- **隔离专项测试是不可回退的红线**：每次 CI 断言"成员 A 提问绝不返回成员 B 数据"，在 API 层直接断言（比 E2E 快、覆盖所有分支）。红线用例清单见规格 9.5。写任何检索/中间件代码时，对应的隔离断言必须同步存在。
- 现场验收/调试用 chrome-devtools（会话中操作）；Playwright E2E 降级为上线后可选。

## 约定与红线

- **提交规范**：每个 commit message 末尾附 `Co-Authored-By: Claude Opus 4.8 <noreply@anthropic.com>`。
- **前端设计基线**：项目根 `DESIGN.md`（Starbucks 风格，**被 gitignore，本地保留**）。任何前端 UI/交互实现前必须先读它并严格遵循。核心色 token：Starbucks Green `#006241`、暖奶油底 `#f2f0eb`、正文 `rgba(0,0,0,0.87)`、错误红 `#c82014`。若用户确认的原型稿与 `DESIGN.md` 冲突，以原型稿为准并同步更新 `DESIGN.md`。
- **Worker 配置锁定**：`compatibility_date = "2026-01-01"`，`compatibility_flags = ["nodejs_compat"]`。
- **解析优雅降级**：`parse_status` 为 `partial`（有全文无结构化）仍参与检索；仅 `failed`（连全文都没有）完全不参与检索。`content_md` 全文分块入 Vectorize 是永远的最终兜底——结构化只负责"更快更准"。
- **认证**：自建 email/password（WebCrypto `PBKDF2-SHA256`，10 万次迭代）+ `hono/jwt` HS256，httpOnly Cookie 有效期 7 天。MVP 不做邮箱验证/找回密码/OAuth（架构预留）。
- **技术栈锁定**（勿擅自替换，理由见规格技术栈表）：React Router v6 · TanStack Query · Tailwind + shadcn/ui · react-markdown+remark-gfm · unpdf（PDF 文本层）· heic2any（前端 HEIC 转码）· Zod（前后端共享校验）。

## 里程碑路线图

M0–M3 是打通流程的最小闭环，M4 从"能用"到"好用"。每个里程碑都有可验证成果（验收标准见规格 9.4）。**先确认当前处于哪一阶段，再动手。**

| 里程碑 | 范围 | 验收（隔离红线优先） |
|---|---|---|
| **M0** ← 当前 | monorepo 骨架 + Pages/Workers/D1 空壳部署 + `GET /api/health` 全链路 | 线上可访问，健康检查返回 DB 时间戳 |
| **M1** | 认证全流程 + 成员 CRUD + `requireAuth`/`requireMemberAccess` + 两栏应用外壳 | 能注册登录建档，**档案间数据互相看不到** |
| **M2** | presign 直传 R2 + Queue 两阶段解析 + 分块/embedding/Vectorize + 上传 UI | 传化验单 30s 内出结构化字段与全文，Vectorize 里向量带正确 `member_id` |
| **M3** | 会话 CRUD（强制挂成员）+ 分层混合检索 + SSE 流式回答 + 引用溯源 + 搜索 | **隔离端到端**：问妈妈档案只引妈妈资料，问爸爸档案绝不引妈妈资料；无资料也能对话并提示"未参考个人资料" |
| **M4** | 解析重试/partial 处理 + facts 趋势查询 + 空状态/错误态打磨 + 越界断言告警 | 完整旅程无卡点，隔离断言零串档 |

**范围偏差（已与用户确认，见 M0 计划 Self-Review）**：
- R2/Vectorize/Queues 绑定推迟到 M2 首次使用时才加入（M0 只落 D1 绑定）。
- 同域部署放到 M1；M0 线上验收以 Worker 直连 `curl .../api/health` 为准。

