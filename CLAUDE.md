# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## 项目与当前进度

Medory 是家庭健康档案管理与 AI 医疗咨询平台，全栈部署在 Cloudflare 上。核心链路是：家庭成员建档 → 上传医疗资料 → 异步解析与索引 → 在指定成员上下文中进行有引用、可追溯的 AI 问答。

当前 **M1（认证 + 成员 CRUD + 应用外壳）已完成，等待最终评审与提交**。认证、成员 CRUD（含编辑/删除 UI）、隔离测试、前端应用外壳均已由代码和验证覆盖；历史 Task 12 已完成远程 Secret、迁移、部署与线上验收，当前 Workers Static Assets 单 Worker 同域配置也已通过 dry-run。用户另行启动前，不得把 M2 标为进行中。

开始工作前先看：
- `docs/superpowers/specs/2026-08-07-medory-design.md`：跨里程碑架构、数据模型、API 契约与隔离策略的唯一事实来源。
- `docs/superpowers/plans/2026-08-10-m1-auth-members-shell.md`：当前里程碑的逐任务实施计划。
- `.superpowers/sdd/2026-08-10-m1-auth-members-shell/progress.md`：实时任务账本、已知延期项及评审结论；它比计划中的复选框更能反映实际进度。
- `DESIGN.md`：本地保留且被 gitignore 的前端视觉基线。任何 UI 改动前必须先读。

## 常用命令

要求 Node.js 20+、pnpm workspace。仓库目前没有独立 lint 脚本；静态校验以 TypeScript typecheck 为准。

```bash
pnpm install                 # 安装全部 workspace 依赖
pnpm dev:api                 # 本地 Worker，默认 http://localhost:8787
pnpm dev:web                 # Vite，默认 http://localhost:5173；/api 代理到 :8787
pnpm test                    # 同时运行 API 与 Web tests
pnpm build:web               # 构建 SPA 到 apps/web/dist
pnpm typecheck               # 三个 workspace 全部 tsc --noEmit
pnpm run verify              # 全 workspace typecheck + API/Web tests
```

首次本地联调先迁移 D1，再分别启动 API 和 Web：

```bash
pnpm --filter @medory/api migrate:local
pnpm dev:api
pnpm dev:web
```

远程迁移：

```bash
pnpm --filter @medory/api migrate:remote
```

Vitest 单文件、单用例：

```bash
pnpm --filter @medory/api test -- test/routes/auth.test.ts
pnpm --filter @medory/api test -- test/isolation.test.ts
pnpm --filter @medory/api test -- -t "返回 201"
pnpm --filter @medory/web test -- src/features/members/MemberFormDialog.test.tsx
pnpm --filter @medory/web test -- -t "clears optional fields"
```

生产部署目标是单 Worker 托管 SPA 与 API；当前部署顺序：

```bash
pnpm build:web
pnpm --filter @medory/api deploy
```

远程部署依赖已登录 Cloudflare，并预先通过 `wrangler secret put JWT_SECRET` 配置 Secret。本地 Worker 从被忽略的 `apps/api/.dev.vars` 读取该值。

CI（`.github/workflows/ci.yml`）执行 frozen install、全 workspace typecheck、API 与 Web 测试，并单独执行 Web build。`pnpm run verify` 不包含 production build。`pnpm-workspace.yaml` 通过 `allowBuilds` 放行 `esbuild`、`workerd`；新增带安装期脚本的依赖时需同步评估并登记，否则 frozen install 会因 `ERR_PNPM_IGNORED_BUILDS` 失败。

## 架构总览

这是 pnpm monorepo，契约流向为 `packages/shared` → API 与 Web：

- `packages/shared/`：Zod schema 和共享 TypeScript 类型的单一数据源。新增或修改请求/响应契约时先改这里，再更新前后端消费者。
- `apps/api/`：Hono on Cloudflare Workers。`src/index.ts` 只负责在 `/api/*` 下装配路由和全局中间件；`src/routes/` 处理 HTTP/校验，`src/middleware/` 建立认证与成员访问上下文，`src/lib/` 封装密码、JWT、Cookie 等原语；D1 schema 只能通过 `migrations/` 的版本化 SQL 演进。
- `apps/web/`：React 18 + Vite SPA。`src/main.tsx` 定义 React Router v6 路由树并装配 TanStack Query；`src/features/` 按 auth/members 等业务域放页面、组件和 query hooks；`src/routes/` 放应用外壳及路由级视图；`src/lib/api.ts` 是统一 fetch 客户端，始终使用相对 `/api/*` 和 `credentials: "include"`。

当前认证路径为 email/password → WebCrypto PBKDF2-SHA256（100,000 次）→ Hono HS256 JWT → 7 天 httpOnly Cookie。`requireAuth` 验证 Cookie/JWT、查询用户并写入 `userId`/`user`；成员子资源再经过 `requireMemberAccess`，验证资源归属并把可信 `memberId` 写入 Hono context。

前端认证守卫通过 `GET /api/auth/me` 建立会话状态；成员列表与详情使用独立 TanStack Query keys。mutation 后必须让列表和受影响详情 key 失效，沿用 `useMembers.ts` 的模式。

生产架构定案为 **Workers Static Assets 单 Worker同域部署，不使用 Pages**：`/api/*` 交给 Hono，其余路径由 `apps/web/dist` 提供并回退到 SPA `index.html`。M2 起才引入 R2、Queues、Vectorize；不要在 M1 提前加入未使用绑定。

## 第一性约束：成员隔离

回答或返回成员 A 数据时，绝不能混入成员 B 的任何数据；宁可失败也不能降级为可能污染的结果。所有健康数据端点必须嵌套在 `:memberId` 下。

`memberId` 的唯一可信来源是 URL 参数经过访问中间件验证后写入的 `c.get("memberId")`。禁止从 request body 或 query 获取成员身份；下游 route/service 也只能读取 context。对于 `:docId`、`:convId` 等更深资源，未来必须叠加对应资源访问守卫，而不能只相信资源 ID。

隔离体系按层推进：
1. 路由强制携带 `:memberId`。
2. `requireAuth` + `requireMemberAccess`（以及未来 document/conversation 守卫）验证所有权。
3. 检索同时使用 Vectorize `member_id` metadata filter、D1 二次过滤和运行时越界断言。
4. Prompt 明示当前成员身份，并声明所给资料只属于该成员。

`apps/api/test/isolation.test.ts` 是不可回退的安全红线。任何中间件、成员路由、健康数据、检索或资源归属改动，都要运行该文件及 `pnpm run verify`；新增访问路径时同步扩充隔离断言。无权访问与不存在统一返回 404，避免泄露资源是否存在。

## 前端与平台约束

- 前端固定使用 React Router v6、TanStack Query v5、Tailwind CSS v3、shadcn/ui；Vite 保持 5.x。不要擅自替换技术栈。
- UI 必须遵循 `DESIGN.md`。核心角色色：Starbucks Green `#006241`、CTA Green `#00754A`、House Green `#1E3932`、暖奶油画布 `#f2f0eb`、正文 `rgba(0,0,0,0.87)`、错误红 `#c82014`。如果用户确认的原型与它冲突，以原型为准并同步更新 `DESIGN.md`。
- Worker 配置锁定为 `compatibility_date = "2026-01-01"` 和 `compatibility_flags = ["nodejs_compat"]`。
- 解析流水线未来必须允许 `partial`（有全文、无结构化）参与检索；仅 `failed` 完全排除。`content_md` 全文分块进入 Vectorize 是最终兜底。
- 所有模型调用未来经 AI Gateway 和 `apps/api/src/services/llm/` 的 `chat`/`vision`/`embed` 薄适配层；provider 应通过 Secrets、base URL 和 model 变量切换，不把厂商逻辑扩散到业务层。

## 工作流约束

- 当前里程碑按 `.superpowers/sdd/.../progress.md` 的 SDD 账本逐任务推进。计划要求默认使用 `superpowers:subagent-driven-development`：每个 Task 使用新的 implementer，随后做规格与代码质量评审，里程碑结束再做整分支终审。
- 本功能是用户明确授权的 worktree 例外：所有工作只能在现有 `/Users/applewill/AI_Project/Medory/.claude/worktrees/m1-member-management` 完成，必须使用该 worktree；禁止创建或切换到任何其他 worktree，也禁止访问或修改主工作区。此例外仅适用于本功能，后续工作仍需以用户最新明确指示为准。
- 不要覆盖或清理既有未提交改动；开始前查看 `git status` 并确认变更归属。
- 提交消息末尾必须带：`Co-Authored-By: Claude Opus 4.8 <noreply@anthropic.com>`。
- CI 的 `push.branches` 必须与仓库实际默认分支同步；改默认分支名时一并修改 workflow，不能只凭文档假设分支名称。
