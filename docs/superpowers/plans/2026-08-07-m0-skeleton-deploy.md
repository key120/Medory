# Medory M0 · 骨架与部署验证 — 实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 搭好 pnpm monorepo 骨架，把 Cloudflare Workers(Hono)+D1+Pages(Vite/React) 的端到端链路跑通并部署上线，`GET /api/health` 返回数据库时间戳。

**Architecture:** monorepo 分 `apps/api`（Hono on Workers）、`apps/web`（Vite+React SPA on Pages）、`packages/shared`（前后端共享 zod 类型）。M0 只实现一个 health 端点：前端占位页 fetch `/api/health` → Worker 查询 D1 `SELECT` 当前时间 → 返回时间戳并在页面显示。用 Vitest+Miniflare 对 Worker 做本地自动化测试，再用 wrangler 真实部署验证。

**Tech Stack:** pnpm workspaces · TypeScript · Hono · Cloudflare Workers/D1/Pages · Vite · React 18 · Vitest · @cloudflare/vitest-pool-workers · wrangler 4.x

## Global Constraints

以下为贯穿全项目的硬约束，每个任务隐含遵守（数值直接摘自设计规格 `docs/superpowers/specs/2026-08-07-medory-design.md`）：

- **包管理器**：pnpm workspaces（本机未装 pnpm，用 `corepack enable pnpm` 启用）。
- **语言**：TypeScript 全栈；前后端共享类型统一放 `packages/shared`，单一数据源。
- **后端框架**：Hono on Cloudflare Workers。
- **前端**：React 18 + TypeScript + Vite，部署到 Cloudflare Pages。
- **Worker 配置**：`compatibility_date = "2026-01-01"`，`compatibility_flags = ["nodejs_compat"]`。
- **D1 绑定名**：`DB`（业务代码只认此绑定）。
- **同域部署**：Pages 与 Workers 同域，前端以相对路径 `/api/*` 调用，避免跨域。
- **成员隔离是第一性约束**：本项目所有涉及健康数据的路由都要经 `requireAuth` + `requireMemberAccess`（M0 不涉及，但目录结构须为其预留）。
- **设计基线**：前端 UI 严格遵循项目根目录现有 `DESIGN.md`（Starbucks 风格）。M0 占位页即应引用其核心色 token：Starbucks Green `#006241`、暖奶油底 `#f2f0eb`、正文文本 `rgba(0,0,0,0.87)`。
- **提交规范**：每个 commit message 末尾附 `Co-Authored-By: Claude Opus 4.8 <noreply@anthropic.com>`。

## 需要你在场的交互步骤（部署相关）

以下步骤标记为 `[需要你操作]`，因为依赖 Cloudflare 账号交互，无法由 agent 独立完成：
- Task 8 Step 2：`wrangler login`（浏览器 OAuth 授权）
- Task 8 Step 4：提供 Cloudflare Account ID（或确认从 `wrangler whoami` 读取）
- 其余步骤均为确定性命令，可直接执行。

---

## 文件结构（M0 产出）

```
Medory/
├─ package.json                      # 根：workspaces + 公共脚本
├─ pnpm-workspace.yaml               # 工作区声明
├─ tsconfig.base.json                # 共享 TS 配置
├─ .gitignore                        # 已存在，追加条目
├─ DESIGN.md                         # 已存在（本地，不入 git）
├─ packages/
│  └─ shared/
│     ├─ package.json
│     ├─ tsconfig.json
│     └─ src/
│        └─ index.ts                 # HealthResponse 类型 + zod schema
├─ apps/
│  ├─ api/
│  │  ├─ package.json
│  │  ├─ tsconfig.json
│  │  ├─ wrangler.toml               # Workers + D1 绑定
│  │  ├─ vitest.config.ts            # @cloudflare/vitest-pool-workers
│  │  ├─ migrations/
│  │  │  └─ 0001_init.sql            # M0 占位表 _health_check
│  │  ├─ src/
│  │  │  ├─ index.ts                 # Hono app + 路由装配
│  │  │  ├─ routes/
│  │  │  │  └─ health.ts             # GET /api/health
│  │  │  └─ types.ts                 # Env（Bindings）类型
│  │  └─ test/
│  │     └─ health.test.ts           # Worker 集成测试
│  └─ web/
│     ├─ package.json
│     ├─ tsconfig.json
│     ├─ vite.config.ts              # 含 /api 代理到本地 Worker
│     ├─ index.html
│     └─ src/
│        ├─ main.tsx
│        ├─ App.tsx                  # 占位页 fetch /api/health
│        └─ styles.css               # 引用 DESIGN.md 核心色 token
```

---

## Task 1: monorepo 根骨架

**Files:**
- Create: `package.json`
- Create: `pnpm-workspace.yaml`
- Create: `tsconfig.base.json`
- Modify: `.gitignore`

**Interfaces:**
- Consumes: 无
- Produces: pnpm workspace 根（`packages/*`、`apps/*` 纳入工作区）；`tsconfig.base.json` 供子包 extends。

- [ ] **Step 1: 启用 pnpm**

Run:
```bash
corepack enable pnpm && corepack prepare pnpm@latest --activate && pnpm -v
```
Expected: 打印出 pnpm 版本号（如 `9.x`）。

- [ ] **Step 2: 写 `pnpm-workspace.yaml`**

```yaml
packages:
  - "apps/*"
  - "packages/*"
```

- [ ] **Step 3: 写根 `package.json`**

```json
{
  "name": "medory",
  "private": true,
  "type": "module",
  "engines": {
    "node": ">=20"
  },
  "scripts": {
    "dev:api": "pnpm --filter @medory/api dev",
    "dev:web": "pnpm --filter @medory/web dev",
    "test": "pnpm --filter @medory/api test",
    "build:web": "pnpm --filter @medory/web build",
    "typecheck": "pnpm -r typecheck"
  },
  "devDependencies": {
    "typescript": "^5.6.0"
  }
}
```

- [ ] **Step 4: 写 `tsconfig.base.json`**

```json
{
  "compilerOptions": {
    "target": "ES2022",
    "module": "ES2022",
    "moduleResolution": "Bundler",
    "lib": ["ES2022"],
    "strict": true,
    "noUnusedLocals": true,
    "noUnusedParameters": true,
    "esModuleInterop": true,
    "skipLibCheck": true,
    "resolveJsonModule": true,
    "isolatedModules": true,
    "types": []
  }
}
```

- [ ] **Step 5: 追加 `.gitignore` 条目**

在现有 `.gitignore` 末尾追加（若尚无这些行）：
```
# build & deps
pnpm-lock.yaml.bak
apps/web/dist/
.turbo/
coverage/
```

- [ ] **Step 6: 安装依赖并验证工作区**

Run:
```bash
pnpm install && pnpm -r list --depth -1
```
Expected: 安装成功，无 workspace 报错（此时子包尚未建，列表可能只有根）。

- [ ] **Step 7: Commit**

```bash
git add package.json pnpm-workspace.yaml tsconfig.base.json .gitignore pnpm-lock.yaml
git commit -m "chore: 初始化 pnpm monorepo 根骨架

Co-Authored-By: Claude Opus 4.8 <noreply@anthropic.com>"
```

---

## Task 2: packages/shared 共享类型

**Files:**
- Create: `packages/shared/package.json`
- Create: `packages/shared/tsconfig.json`
- Create: `packages/shared/src/index.ts`
- Test: （随 Task 4 的 Worker 测试间接覆盖；本任务只做类型导出，无独立单测）

**Interfaces:**
- Consumes: `tsconfig.base.json`
- Produces:
  - `HealthResponse` 类型：`{ status: 'ok'; db_time: string; now: string }`
  - `healthResponseSchema`：对应 zod schema
  - 包名 `@medory/shared`，入口导出上述两者。

- [ ] **Step 1: 写 `packages/shared/package.json`**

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
    "typecheck": "tsc --noEmit"
  },
  "dependencies": {
    "zod": "^3.23.0"
  }
}
```

- [ ] **Step 2: 写 `packages/shared/tsconfig.json`**

```json
{
  "extends": "../../tsconfig.base.json",
  "include": ["src"]
}
```

- [ ] **Step 3: 写 `packages/shared/src/index.ts`**

```ts
import { z } from "zod";

/**
 * health 端点响应契约，前后端共用。
 * db_time：D1 查询返回的时间戳（证明数据库可达）。
 * now：Worker 侧当前时间（ISO）。
 */
export const healthResponseSchema = z.object({
  status: z.literal("ok"),
  db_time: z.string(),
  now: z.string(),
});

export type HealthResponse = z.infer<typeof healthResponseSchema>;
```

- [ ] **Step 4: 安装并类型检查**

Run:
```bash
pnpm install && pnpm --filter @medory/shared typecheck
```
Expected: 无类型错误。

- [ ] **Step 5: Commit**

```bash
git add packages/shared pnpm-lock.yaml
git commit -m "feat(shared): 定义 HealthResponse 契约与 zod schema

Co-Authored-By: Claude Opus 4.8 <noreply@anthropic.com>"
```

---

## Task 3: apps/api 骨架与 wrangler 配置

**Files:**
- Create: `apps/api/package.json`
- Create: `apps/api/tsconfig.json`
- Create: `apps/api/wrangler.toml`
- Create: `apps/api/src/types.ts`
- Create: `apps/api/migrations/0001_init.sql`

**Interfaces:**
- Consumes: `@medory/shared`
- Produces:
  - `Env` 类型（`{ DB: D1Database }`），供路由与测试引用。
  - wrangler 配置含 `DB` 绑定与 migrations 目录。
  - 迁移 `0001_init.sql` 建占位表 `_health_check`。

- [ ] **Step 1: 写 `apps/api/package.json`**

```json
{
  "name": "@medory/api",
  "version": "0.0.0",
  "private": true,
  "type": "module",
  "scripts": {
    "dev": "wrangler dev",
    "deploy": "wrangler deploy",
    "test": "vitest run",
    "typecheck": "tsc --noEmit",
    "migrate:local": "wrangler d1 migrations apply medory --local",
    "migrate:remote": "wrangler d1 migrations apply medory --remote"
  },
  "dependencies": {
    "@medory/shared": "workspace:*",
    "hono": "^4.6.0"
  },
  "devDependencies": {
    "@cloudflare/vitest-pool-workers": "^0.5.0",
    "@cloudflare/workers-types": "^4.20250101.0",
    "vitest": "^2.1.0",
    "wrangler": "^4.0.0"
  }
}
```

- [ ] **Step 2: 写 `apps/api/tsconfig.json`**

```json
{
  "extends": "../../tsconfig.base.json",
  "compilerOptions": {
    "types": ["@cloudflare/workers-types"]
  },
  "include": ["src", "test"]
}
```

- [ ] **Step 3: 写 `apps/api/wrangler.toml`**

> 注：`database_id` 在 Task 8 创建 D1 后由 wrangler 自动写入或手动填。M0 本地测试不依赖它。

```toml
name = "medory-api"
main = "src/index.ts"
compatibility_date = "2026-01-01"
compatibility_flags = ["nodejs_compat"]

[[d1_databases]]
binding = "DB"
database_name = "medory"
database_id = "PLACEHOLDER_FILLED_IN_TASK_8"
migrations_dir = "migrations"
```

- [ ] **Step 4: 写 `apps/api/src/types.ts`**

```ts
/** Worker 运行时绑定。业务代码只通过 Env 访问基础设施。 */
export interface Env {
  DB: D1Database;
}
```

- [ ] **Step 5: 写 `apps/api/migrations/0001_init.sql`**

```sql
-- M0 占位表：仅用于验证 D1 可达。后续里程碑的真实表在各自迁移中创建。
CREATE TABLE IF NOT EXISTS _health_check (
  id         INTEGER PRIMARY KEY,
  created_at INTEGER NOT NULL
);
INSERT INTO _health_check (id, created_at) VALUES (1, 0)
  ON CONFLICT(id) DO NOTHING;
```

- [ ] **Step 6: 安装依赖**

Run:
```bash
pnpm install
```
Expected: `@medory/api` 依赖装好，`hono`/`wrangler`/`vitest` 就位。

- [ ] **Step 7: Commit**

```bash
git add apps/api/package.json apps/api/tsconfig.json apps/api/wrangler.toml apps/api/src/types.ts apps/api/migrations pnpm-lock.yaml
git commit -m "chore(api): apps/api 骨架、wrangler 配置与占位迁移

Co-Authored-By: Claude Opus 4.8 <noreply@anthropic.com>"
```

---

## Task 4: health 路由（TDD）

**Files:**
- Create: `apps/api/test/health.test.ts`
- Create: `apps/api/src/routes/health.ts`
- Create: `apps/api/src/index.ts`
- Create: `apps/api/vitest.config.ts`

**Interfaces:**
- Consumes: `Env`（Task 3）、`HealthResponse`（Task 2）
- Produces:
  - Hono app 默认导出（`apps/api/src/index.ts`），供 wrangler 与测试引入。
  - `GET /api/health` → 200 + `HealthResponse` JSON。

- [ ] **Step 1: 写 `apps/api/vitest.config.ts`**

```ts
import { defineWorkersConfig } from "@cloudflare/vitest-pool-workers/config";

export default defineWorkersConfig({
  test: {
    poolOptions: {
      workers: {
        wrangler: { configPath: "./wrangler.toml" },
        miniflare: {
          d1Databases: { DB: ":memory:" },
        },
      },
    },
  },
});
```

- [ ] **Step 2: 写失败测试 `apps/api/test/health.test.ts`**

```ts
import { env, applyD1Migrations } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import app from "../src/index";

beforeAll(async () => {
  // 应用 migrations/ 下的 SQL，使 _health_check 表存在
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
});

describe("GET /api/health", () => {
  it("返回 200 与合法 HealthResponse", async () => {
    const res = await app.request("/api/health", {}, env);
    expect(res.status).toBe(200);

    const body = await res.json<{ status: string; db_time: string; now: string }>();
    expect(body.status).toBe("ok");
    expect(typeof body.db_time).toBe("string");
    expect(typeof body.now).toBe("string");
    // now 可被解析为合法时间
    expect(Number.isNaN(Date.parse(body.now))).toBe(false);
  });
});
```

> 说明：`env.TEST_MIGRATIONS` 由 vitest-pool-workers 在配置中通过 `defineWorkersConfig` 的 miniflare `bindings` 注入迁移数组。若运行时报 `TEST_MIGRATIONS` 未定义，改用下方 Step 3 的 config 补丁。

- [ ] **Step 3: 给 vitest.config.ts 注入迁移绑定**

修改 `apps/api/vitest.config.ts`，读取 migrations 并作为绑定注入：

```ts
import { defineWorkersConfig, readD1Migrations } from "@cloudflare/vitest-pool-workers/config";

const migrations = await readD1Migrations("./migrations");

export default defineWorkersConfig({
  test: {
    poolOptions: {
      workers: {
        wrangler: { configPath: "./wrangler.toml" },
        miniflare: {
          d1Databases: { DB: ":memory:" },
          bindings: { TEST_MIGRATIONS: migrations },
        },
      },
    },
  },
});
```

- [ ] **Step 4: 运行测试确认失败**

Run:
```bash
pnpm --filter @medory/api test
```
Expected: FAIL —— 报错 `Cannot find module "../src/index"`（index.ts 尚未创建）。

- [ ] **Step 5: 写 `apps/api/src/routes/health.ts`**

```ts
import { Hono } from "hono";
import type { Env } from "../types";
import type { HealthResponse } from "@medory/shared";

export const health = new Hono<{ Bindings: Env }>();

health.get("/", async (c) => {
  // 查询 D1 当前时间，证明数据库可达
  const row = await c.env.DB.prepare(
    "SELECT datetime('now') AS db_time"
  ).first<{ db_time: string }>();

  const body: HealthResponse = {
    status: "ok",
    db_time: row?.db_time ?? "",
    now: new Date().toISOString(),
  };
  return c.json(body);
});
```

- [ ] **Step 6: 写 `apps/api/src/index.ts`**

```ts
import { Hono } from "hono";
import type { Env } from "./types";
import { health } from "./routes/health";

const app = new Hono<{ Bindings: Env }>();

// 所有 API 挂在 /api 前缀下（同域部署，前端以 /api/* 调用）
app.route("/api/health", health);

export default app;
```

- [ ] **Step 7: 运行测试确认通过**

Run:
```bash
pnpm --filter @medory/api test
```
Expected: PASS —— health 测试通过。

- [ ] **Step 8: 本地冒烟（可选但推荐）**

Run:
```bash
pnpm --filter @medory/api exec wrangler d1 migrations apply medory --local
pnpm --filter @medory/api dev
```
在另一个终端：
```bash
curl -s http://localhost:8787/api/health
```
Expected: 返回形如 `{"status":"ok","db_time":"2026-08-07 12:00:00","now":"2026-08-07T12:00:00.000Z"}`。验证后 Ctrl-C 停掉 dev。

- [ ] **Step 9: Commit**

```bash
git add apps/api/vitest.config.ts apps/api/test apps/api/src/routes apps/api/src/index.ts
git commit -m "feat(api): GET /api/health 查询 D1 返回时间戳（TDD）

Co-Authored-By: Claude Opus 4.8 <noreply@anthropic.com>"
```

---

## Task 5: apps/web 脚手架

**Files:**
- Create: `apps/web/package.json`
- Create: `apps/web/tsconfig.json`
- Create: `apps/web/vite.config.ts`
- Create: `apps/web/index.html`
- Create: `apps/web/src/main.tsx`

**Interfaces:**
- Consumes: `@medory/shared`（`HealthResponse` 类型）
- Produces: 可 `vite dev` 启动的 React 应用；dev 时 `/api` 代理到本地 Worker `:8787`。

- [ ] **Step 1: 写 `apps/web/package.json`**

```json
{
  "name": "@medory/web",
  "version": "0.0.0",
  "private": true,
  "type": "module",
  "scripts": {
    "dev": "vite",
    "build": "vite build",
    "preview": "vite preview",
    "typecheck": "tsc --noEmit"
  },
  "dependencies": {
    "@medory/shared": "workspace:*",
    "react": "^18.3.0",
    "react-dom": "^18.3.0"
  },
  "devDependencies": {
    "@types/react": "^18.3.0",
    "@types/react-dom": "^18.3.0",
    "@vitejs/plugin-react": "^4.3.0",
    "vite": "^5.4.0"
  }
}
```

- [ ] **Step 2: 写 `apps/web/tsconfig.json`**

```json
{
  "extends": "../../tsconfig.base.json",
  "compilerOptions": {
    "jsx": "react-jsx",
    "lib": ["ES2022", "DOM", "DOM.Iterable"],
    "types": ["vite/client"]
  },
  "include": ["src"]
}
```

- [ ] **Step 3: 写 `apps/web/vite.config.ts`**

```ts
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  server: {
    // dev 时把 /api 代理到本地 Worker，模拟同域
    proxy: {
      "/api": "http://localhost:8787",
    },
  },
});
```

- [ ] **Step 4: 写 `apps/web/index.html`**

```html
<!doctype html>
<html lang="zh-CN">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>Medory</title>
  </head>
  <body>
    <div id="root"></div>
    <script type="module" src="/src/main.tsx"></script>
  </body>
</html>
```

- [ ] **Step 5: 写 `apps/web/src/main.tsx`**

```tsx
import React from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import "./styles.css";

createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
```

- [ ] **Step 6: 安装依赖**

Run:
```bash
pnpm install
```
Expected: web 依赖装好。（此时 `App.tsx`/`styles.css` 尚未建，Task 6 补齐后再启动）

- [ ] **Step 7: Commit**

```bash
git add apps/web/package.json apps/web/tsconfig.json apps/web/vite.config.ts apps/web/index.html apps/web/src/main.tsx pnpm-lock.yaml
git commit -m "chore(web): Vite+React 脚手架与 /api 开发代理

Co-Authored-By: Claude Opus 4.8 <noreply@anthropic.com>"
```

---

## Task 6: 占位页 fetch /api/health（含 DESIGN.md 色 token）

**Files:**
- Create: `apps/web/src/App.tsx`
- Create: `apps/web/src/styles.css`

**Interfaces:**
- Consumes: `HealthResponse`（`@medory/shared`），本地/线上 `GET /api/health`
- Produces: 页面展示健康检查结果；成功显示 `db_time`，失败显示错误态。

- [ ] **Step 1: 写 `apps/web/src/styles.css`（引用 DESIGN.md 核心色 token）**

```css
:root {
  /* 取自 DESIGN.md：Starbucks 风格核心色 */
  --starbucks-green: #006241;
  --canvas-warm: #f2f0eb;
  --text-black: rgba(0, 0, 0, 0.87);
  --text-black-soft: rgba(0, 0, 0, 0.58);
  --card-white: #ffffff;
}

* { box-sizing: border-box; }

body {
  margin: 0;
  font-family: system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
  letter-spacing: -0.16px; /* DESIGN.md：SoDoSans 语气 */
  background: var(--canvas-warm);
  color: var(--text-black);
}

.health-shell {
  min-height: 100vh;
  display: grid;
  place-items: center;
  padding: 2rem;
}

.health-card {
  background: var(--card-white);
  border-radius: 12px; /* DESIGN.md：卡片圆角 */
  box-shadow: 0 8px 12px rgba(0, 0, 0, 0.14);
  padding: 2.5rem 3rem;
  max-width: 32rem;
  text-align: center;
}

.health-brand {
  color: var(--starbucks-green);
  font-size: 2rem;
  font-weight: 700;
  margin: 0 0 0.5rem;
}

.health-status { font-size: 1rem; margin: 0.75rem 0; }
.health-ok { color: var(--starbucks-green); font-weight: 600; }
.health-fail { color: #c82014; font-weight: 600; } /* DESIGN.md：Red 错误态 */
.health-meta { color: var(--text-black-soft); font-size: 0.875rem; }
```

- [ ] **Step 2: 写 `apps/web/src/App.tsx`**

```tsx
import { useEffect, useState } from "react";
import type { HealthResponse } from "@medory/shared";

type State =
  | { kind: "loading" }
  | { kind: "ok"; data: HealthResponse }
  | { kind: "error"; message: string };

export function App() {
  const [state, setState] = useState<State>({ kind: "loading" });

  useEffect(() => {
    fetch("/api/health")
      .then(async (res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return (await res.json()) as HealthResponse;
      })
      .then((data) => setState({ kind: "ok", data }))
      .catch((err) => setState({ kind: "error", message: String(err) }));
  }, []);

  return (
    <div className="health-shell">
      <div className="health-card">
        <h1 className="health-brand">Medory</h1>
        {state.kind === "loading" && (
          <p className="health-status">正在检查服务健康状态…</p>
        )}
        {state.kind === "ok" && (
          <>
            <p className="health-status">
              服务状态：<span className="health-ok">正常</span>
            </p>
            <p className="health-meta">数据库时间：{state.data.db_time}</p>
            <p className="health-meta">服务器时间：{state.data.now}</p>
          </>
        )}
        {state.kind === "error" && (
          <p className="health-status">
            服务状态：<span className="health-fail">异常</span>
            <br />
            <span className="health-meta">{state.message}</span>
          </p>
        )}
      </div>
    </div>
  );
}
```

- [ ] **Step 3: 类型检查**

Run:
```bash
pnpm --filter @medory/web typecheck
```
Expected: 无类型错误。

- [ ] **Step 4: 本地联调（前后端一起起）**

先起 Worker（终端 A）：
```bash
pnpm --filter @medory/api exec wrangler d1 migrations apply medory --local
pnpm dev:api
```
再起前端（终端 B）：
```bash
pnpm dev:web
```
浏览器打开 Vite 打印的地址（默认 `http://localhost:5173`）。
Expected: 页面卡片显示 "服务状态：正常" 和数据库时间。验证后停掉两个进程。

- [ ] **Step 5: 生产构建冒烟**

Run:
```bash
pnpm build:web
```
Expected: 构建成功，产出 `apps/web/dist/`。

- [ ] **Step 6: Commit**

```bash
git add apps/web/src/App.tsx apps/web/src/styles.css
git commit -m "feat(web): 健康检查占位页，采用 DESIGN.md 配色

Co-Authored-By: Claude Opus 4.8 <noreply@anthropic.com>"
```

---

## Task 7: 顶层类型检查与 CI 脚本占位

**Files:**
- Modify: `package.json`（根，补 `ci` 脚本）
- Create: `.github/workflows/ci.yml`

**Interfaces:**
- Consumes: 各子包 `typecheck` 与 `test` 脚本
- Produces: 一条 `pnpm ci` 本地命令与 GitHub Actions 工作流（typecheck + test）。

- [ ] **Step 1: 根 `package.json` 补 `ci` 脚本**

在 `scripts` 中新增：
```json
"ci": "pnpm -r typecheck && pnpm --filter @medory/api test"
```

- [ ] **Step 2: 本地跑一遍 ci**

Run:
```bash
pnpm ci
```
Expected: 所有子包 typecheck 通过，api 测试 PASS。

- [ ] **Step 3: 写 `.github/workflows/ci.yml`**

```yaml
name: CI
on:
  push:
    branches: [main]
  pull_request:

jobs:
  build-test:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: pnpm/action-setup@v4
        with:
          version: latest
      - uses: actions/setup-node@v4
        with:
          node-version: 20
          cache: pnpm
      - run: pnpm install --frozen-lockfile
      - run: pnpm -r typecheck
      - run: pnpm --filter @medory/api test
      - run: pnpm build:web
```

- [ ] **Step 4: Commit**

```bash
git add package.json .github/workflows/ci.yml
git commit -m "chore: 顶层 CI 脚本与 GitHub Actions 工作流

Co-Authored-By: Claude Opus 4.8 <noreply@anthropic.com>"
```

---

## Task 8: 真实 Cloudflare 部署验证 `[需要你操作]`

**Files:**
- Modify: `apps/api/wrangler.toml`（填入真实 `database_id`）

**Interfaces:**
- Consumes: 已通过测试的 Worker、已构建的 web
- Produces: 线上可访问的 API 与 Pages，`/api/health` 返回真实 D1 时间戳。

- [ ] **Step 1: 确认已登录状态**

Run:
```bash
wrangler whoami
```
若已登录，打印账号邮箱与 Account ID，跳到 Step 3。

- [ ] **Step 2: `[需要你操作]` 登录 Cloudflare**

Run:
```bash
wrangler login
```
浏览器弹出 OAuth 授权页 → 你点击 **Allow** 完成授权。
Expected: 终端显示 `Successfully logged in`。

- [ ] **Step 3: 创建远程 D1 数据库**

Run:
```bash
cd apps/api && wrangler d1 create medory
```
Expected: 输出一段 `[[d1_databases]]` 配置，含 `database_id = "xxxx-xxxx"`。

- [ ] **Step 4: `[需要你操作]` 回填 database_id**

把 Step 3 输出的 `database_id` 值替换 `apps/api/wrangler.toml` 中的 `PLACEHOLDER_FILLED_IN_TASK_8`。
（若 wrangler 已自动写入，确认一致即可。）

- [ ] **Step 5: 应用远程迁移**

Run:
```bash
wrangler d1 migrations apply medory --remote
```
Expected: `0001_init.sql` 应用成功，`_health_check` 表在远程库创建。

- [ ] **Step 6: 部署 Worker**

Run:
```bash
wrangler deploy
```
Expected: 输出线上 Worker 地址，如 `https://medory-api.<subdomain>.workers.dev`。

- [ ] **Step 7: 验证线上 health 端点**

Run（替换为 Step 6 的真实地址）：
```bash
curl -s https://medory-api.<subdomain>.workers.dev/api/health
```
Expected: 返回 `{"status":"ok","db_time":"...","now":"..."}`，`db_time` 为真实远程 D1 时间。

- [ ] **Step 8: 部署前端到 Pages**

Run（在仓库根）：
```bash
pnpm build:web
wrangler pages deploy apps/web/dist --project-name medory-web
```
首次运行会提示创建 Pages 项目，确认即可。
Expected: 输出线上 Pages 地址，如 `https://medory-web.pages.dev`。

> 说明：M0 阶段前端与 Worker 是两个 `*.workers.dev` / `*.pages.dev` 子域，尚未同域。因此线上占位页的 `fetch("/api/health")` 相对路径此刻指向 Pages 域、会 404 —— 这是预期内的。真正的同域路由（Pages Functions 反代或自定义域）在 M1 配置自定义域时落地（见规格 6 节同域部署）。**M0 的线上验收以 Step 7 的 Worker 直连 curl 为准**；Pages 部署本步只验证前端能上线可访问。

- [ ] **Step 9: Commit（回填后的配置）**

```bash
git add apps/api/wrangler.toml
git commit -m "chore(api): 回填远程 D1 database_id，完成 M0 部署验证

Co-Authored-By: Claude Opus 4.8 <noreply@anthropic.com>"
```

---

## M0 验收清单

全部满足即 M0 完成：

- [ ] `pnpm ci` 本地全绿（typecheck + api 测试 + web 构建）。
- [ ] `pnpm dev:api` + `pnpm dev:web` 本地联调，占位页显示"服务状态：正常"与 DB 时间。
- [ ] 线上 Worker `curl .../api/health` 返回真实远程 D1 时间戳（Task 8 Step 7）。
- [ ] 线上 Pages 占位页可访问（Task 8 Step 8）。
- [ ] monorepo 结构就位：`apps/api`、`apps/web`、`packages/shared` 三包均可独立 typecheck。

---

## Self-Review（对照规格 M0 验收）

**Spec coverage（规格 9.4 M0）：**
- "初始化 monorepo，Pages + Workers 空壳部署上线" → Task 1/3/5 + Task 8 ✅
- "D1 建库 + 首个迁移" → Task 3（迁移文件）+ Task 8 Step 3/5 ✅
- "R2/Vectorize/Queues 绑定验证" → **M0 不含**。规格此句列在 M0，但这些绑定的真正使用在 M2（上传解析）。M0 若空绑定会因无实际用途而徒增配置噪音。**决策（已与用户确认）：M0 只落 D1 绑定；R2/Vectorize/Queues 绑定推迟到 M2 首次使用时随任务加入并验证。**
- "GET /api/health 走通全链路" → Task 4 + Task 8 Step 7 ✅
- "线上可访问，健康检查返回数据库时间戳" → M0 验收清单 ✅

**Placeholder scan:** `wrangler.toml` 的 `database_id` 占位是**有意为之**（Task 8 回填），已在 Task 3 Step 3 与 Task 8 Step 4 双向标注，非计划失败。其余无 TBD/TODO。

**Type consistency:** `HealthResponse`（Task 2）→ Task 4 路由构造、Task 6 前端消费，字段 `status`/`db_time`/`now` 三处一致；`Env`（Task 3）→ Task 4 泛型参数一致。

**已确认的偏差（用户已同意）：**
1. R2/Vectorize/Queues 绑定推迟到 M2（M0 只落 D1 绑定）。
2. 同域部署放到 M1；M0 线上验收以 Task 8 Step 7 的 Worker 直连 curl 为准，Pages 部署仅验证前端可访问。
