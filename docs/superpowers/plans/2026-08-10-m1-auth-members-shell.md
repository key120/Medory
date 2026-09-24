# Medory M1 · 认证 + 成员 CRUD + 应用外壳 — 实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.
>
> **默认执行方式（硬规则）**：如无特别说明，本项目所有开发任务一律默认采用 `superpowers:subagent-driven-development` 技能逐任务推进——每个 Task 派发一个全新 implementer 子代理实现，随后做 task review（规格合规 + 代码质量），全部完成后再做一次整分支终审。只有用户明确指定其他方式时才偏离。

**Goal:** 打通认证全流程（注册/登录/登出/me）与成员档案 CRUD，用 `requireAuth` + `requireMemberAccess` 两道隔离防线保证档案间数据互不可见，前端落地登录页 + 可收起两栏应用外壳 + 创建档案弹窗，并以 Workers Static Assets 完成同域部署。

**Architecture:** 后端在 M0 的 Hono Worker 上叠加 auth/members 路由与隔离中间件；D1 新增 `users`/`members` 表（迁移 `0002`）。前端在 M0 的 Vite+React 骨架上引入 React Router v6 + TanStack Query + Tailwind(承接 DESIGN.md token) + shadcn/ui，构建登录页与两栏外壳。同域部署改用**单个 Worker 的 Static Assets**（`[assets]` 托管 `apps/web/dist`，`/api/*` 交给 Hono，其余路由回退 `index.html`），生产部署收敛为 `build:web → wrangler deploy` 一步。

**Tech Stack:** Hono · hono/jwt(HS256) · WebCrypto PBKDF2-SHA256 · Cloudflare D1/Workers Static Assets · Zod(前后端共享) · React 18 · React Router v6 · TanStack Query v5 · Tailwind CSS v3 · shadcn/ui · Vitest + @cloudflare/vitest-pool-workers

## Global Constraints

以下为贯穿全项目的硬约束，每个任务隐含遵守（数值直接摘自设计规格 `docs/superpowers/specs/2026-08-07-medory-design.md` 与 CLAUDE.md）：

- **成员隔离是第一性约束**：回答/返回成员 A 的数据时绝不掺入成员 B 的。极端情况宁可报错。M1 落两道防线：`requireAuth`（JWT→userId）与 `requireMemberAccess`（校验 member 属于当前 user，写入 `c.get('memberId')`）。
- **memberId 铁律**：只能从 URL 参数经中间件校验后取（`c.get('memberId')`），**禁止**从 request body / query 读取。下游一律从 context 取。
- **认证**：密码用 WebCrypto `PBKDF2-SHA256` 迭代 **100000** 次；JWT 用 `hono/jwt` `HS256`，密钥存 Secret `JWT_SECRET`，有效期 **7 天**；Cookie `HttpOnly; Secure; SameSite=Lax; Path=/`。MVP 不做邮箱验证/找回密码/OAuth。
- **同域部署（已确认偏差）**：用 Workers Static Assets 单 Worker（非 Pages）。前端 `/api/*` 相对路径调用，Cookie 天然同域可用。将来买域名直接在该 Worker 绑定，零架构改动。
- **数据契约单一数据源**：前后端共享类型/校验统一放 `packages/shared`，新增契约先改这里。
- **前端设计基线**：严格遵循项目根 `DESIGN.md`（Starbucks 风格，已 gitignore 本地保留）。核心色 token：Starbucks Green `#006241`、Green Accent(CTA) `#00754A`、House Green(深带) `#1E3932`、暖奶油底 `#f2f0eb`、正文 `rgba(0,0,0,0.87)`、次要文本 `rgba(0,0,0,0.58)`、错误红 `#c82014`；按钮 50px 全圆角 + `scale(0.95)` 按下态；卡片 12px 圆角 + 双层软阴影；字距 `-0.01em`；SoDoSans 用 Inter 替代。
- **Worker 配置锁定**：`compatibility_date = "2026-01-01"`，`compatibility_flags = ["nodejs_compat"]`。
- **技术栈锁定**（勿擅自替换）：React Router v6 · TanStack Query · Tailwind + shadcn/ui · Zod。Vite 保持 5.x（不升 6）。
- **包脚本**：提交前跑 `pnpm run verify`（注意用 `run`，`pnpm ci` 是内置装包命令）。
- **提交规范**：每个 commit message 末尾附 `Co-Authored-By: Claude Opus 4.8 <noreply@anthropic.com>`。

## 需要你在场的交互步骤

- **Task 3 Step（Secret）**：`wrangler secret put JWT_SECRET`（远程 Secret 写入，交互输入密钥值）。本地测试与 dev 用 `.dev.vars`，不需你操作。
- **Task 12（部署验证）**：`wrangler deploy` 依赖已登录的 Cloudflare 账号（M0 已 `wrangler login`，通常无需重复）。

---

## M0 已落地的可消费接口（本计划的地基）

- `apps/api/src/index.ts`：`const app = new Hono<{ Bindings: Env }>()`，默认导出 `app`；已有 `app.route("/api/health", health)`。
- `apps/api/src/types.ts`：`export interface Env { DB: D1Database }`。
- `apps/api/src/routes/health.ts`：`export const health`（模式参照）。
- `packages/shared/src/index.ts`：导出 `healthResponseSchema` / `HealthResponse`（zod 模式参照）。
- `apps/api/test/env.d.ts`：`ProvidedEnv extends Env { TEST_MIGRATIONS: D1Migration[] }`。
- `apps/api/vitest.config.ts`：`readD1Migrations("./migrations")` 注入 `TEST_MIGRATIONS`。
- `apps/web/src/main.tsx`：`createRoot(...).render(<App/>)`，引入 `./App` 与 `./styles.css`。
- `apps/web/vite.config.ts`：`server.proxy["/api"] → http://localhost:8787`。
- 根脚本：`pnpm run verify` = `pnpm -r typecheck && pnpm --filter @medory/api test`；`pnpm build:web`；`pnpm dev:api`；`pnpm dev:web`。

---

## 文件结构（M1 产出）

```
packages/shared/src/
  index.ts              # 改为 barrel：re-export health/auth/member
  health.ts             # 迁移原 HealthResponse（保持导出不变）
  auth.ts               # registerSchema/loginSchema/UserPublic/MeResponse
  member.ts             # memberSchema/createMemberSchema/updateMemberSchema/MemberSummary/MemberDetail
apps/api/
  wrangler.toml         # 加 [assets] 同域；vars 占位
  .dev.vars             # 本地 JWT_SECRET（gitignore，已在 M0 忽略 .dev.vars）
  migrations/0002_users_members.sql
  src/
    types.ts            # Env 加 JWT_SECRET；加 Variables 类型（userId/memberId/user）
    lib/
      password.ts       # hashPassword / verifyPassword（PBKDF2）
      jwt.ts            # signSession / verifySession（hono/jwt 封装）
      cookies.ts        # setSessionCookie / clearSessionCookie / SESSION_COOKIE
    middleware/
      require-auth.ts   # requireAuth
      require-member-access.ts  # requireMemberAccess
    routes/
      auth.ts           # register/login/logout/me
      members.ts        # 成员 CRUD
    index.ts            # 装配 auth/members 路由
  test/
    lib/password.test.ts
    lib/jwt.test.ts
    routes/auth.test.ts
    routes/members.test.ts
    isolation.test.ts   # 隔离红线专项（CI 必过）
    helpers.ts          # 测试工具：建用户、拿 Cookie、建 member
apps/web/
  package.json          # 加 react-router-dom/@tanstack/react-query/tailwind/shadcn 依赖
  tailwind.config.ts    # DESIGN.md token → theme
  postcss.config.js
  components.json        # shadcn 配置
  tsconfig.json         # 加 paths 别名 @/*
  vite.config.ts        # 加 @ 别名解析
  src/
    styles.css          # 改为 Tailwind 指令 + CSS 变量(DESIGN.md token)
    main.tsx            # 包 QueryClientProvider + RouterProvider
    App.tsx             # 删旧 health 页；改为路由出口（或删除，见 Task 8）
    lib/
      api.ts            # 类型安全 fetch 客户端（凭 Cookie）
      utils.ts          # cn() (shadcn)
    features/auth/
      useAuth.ts        # useMe/useLogin/useRegister/useLogout hooks
      LoginPage.tsx
      RegisterPage.tsx
    features/members/
      useMembers.ts     # useMembers/useCreateMember/... hooks
      CreateMemberDialog.tsx
      MemberTree.tsx
    routes/
      AppShell.tsx      # 两栏外壳（可收起左栏）
      RequireAuthRoute.tsx  # 前端认证守卫
      MemberView.tsx    # 右侧内容区（选中档案状态）
      EmptyState.tsx    # 无档案 logo+功能亮点
    components/ui/       # shadcn 生成组件（button/input/dialog/...）
```

---

## Task 1: shared 契约拆分与 auth/member schema

**Files:**
- Modify: `packages/shared/src/index.ts`（改为 barrel）
- Create: `packages/shared/src/health.ts`
- Create: `packages/shared/src/auth.ts`
- Create: `packages/shared/src/member.ts`
- Test: 随后端 Task 4/5 测试间接覆盖；本任务仅类型导出

**Interfaces:**
- Consumes: 无（`packages/shared` 无内部依赖）
- Produces（后端与前端共同消费）：
  - `registerSchema` = `z.object({ email: z.string().email(), password: z.string().min(8) })`
  - `loginSchema` = 同 registerSchema 字段
  - `UserPublic` = `{ id: string; email: string; created_at: number }`
  - `MeResponse` = `{ user: UserPublic }`
  - `createMemberSchema`（见下）、`updateMemberSchema` = `createMemberSchema.partial()`
  - `MemberSummary` = `MemberDetail` + `{ document_count: number; conversation_count: number }`
  - `MemberDetail`（见下）
  - `RegisterInput`/`LoginInput`/`CreateMemberInput`/`UpdateMemberInput` = 各 schema 的 `z.infer`
  - 保持 `healthResponseSchema`/`HealthResponse` 从 barrel 继续导出（不破坏 M0 消费方）

- [ ] **Step 1: 迁移 health 契约到 `packages/shared/src/health.ts`**

```ts
import { z } from "zod";

export const healthResponseSchema = z.object({
  status: z.literal("ok"),
  db_time: z.string(),
  now: z.string(),
});

export type HealthResponse = z.infer<typeof healthResponseSchema>;
```

- [ ] **Step 2: 写 `packages/shared/src/auth.ts`**

```ts
import { z } from "zod";

export const registerSchema = z.object({
  email: z.string().email(),
  password: z.string().min(8, "密码至少 8 位"),
});

export const loginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(1, "请输入密码"),
});

export type RegisterInput = z.infer<typeof registerSchema>;
export type LoginInput = z.infer<typeof loginSchema>;

export interface UserPublic {
  id: string;
  email: string;
  created_at: number;
}

export interface MeResponse {
  user: UserPublic;
}
```

- [ ] **Step 3: 写 `packages/shared/src/member.ts`**

```ts
import { z } from "zod";

// 档案画像字段（对应规格 3.1 members 表）。gender/blood_type 用宽松字符串，
// 前端下拉约束取值；数组字段前端传数组，后端序列化为 JSON string 存 D1。
export const createMemberSchema = z.object({
  name: z.string().min(1, "档案名称必填"),
  gender: z.enum(["male", "female", "other"]).optional(),
  birth_date: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, "格式 YYYY-MM-DD")
    .optional(),
  height_cm: z.number().positive().optional(),
  weight_kg: z.number().positive().optional(),
  blood_type: z.enum(["A", "B", "AB", "O"]).optional(),
  chronic_conditions: z.array(z.string()).optional(),
  allergies: z.array(z.string()).optional(),
  long_term_meds: z.array(z.string()).optional(),
  notes: z.string().optional(),
});

export const updateMemberSchema = createMemberSchema.partial();

export type CreateMemberInput = z.infer<typeof createMemberSchema>;
export type UpdateMemberInput = z.infer<typeof updateMemberSchema>;

// 档案完整详情（从 D1 读出后，数组字段已由 JSON.parse 还原）
export interface MemberDetail {
  id: string;
  name: string;
  gender: "male" | "female" | "other" | null;
  birth_date: string | null;
  height_cm: number | null;
  weight_kg: number | null;
  blood_type: "A" | "B" | "AB" | "O" | null;
  chronic_conditions: string[];
  allergies: string[];
  long_term_meds: string[];
  notes: string | null;
  created_at: number;
  updated_at: number;
}

// 列表项：详情 + 文档/会话计数（M1 计数恒 0，见 Task 5）
export interface MemberSummary extends MemberDetail {
  document_count: number;
  conversation_count: number;
}
```

- [ ] **Step 4: 改 `packages/shared/src/index.ts` 为 barrel**

```ts
export * from "./health";
export * from "./auth";
export * from "./member";
```

- [ ] **Step 5: 类型检查**

Run:
```bash
pnpm install && pnpm --filter @medory/shared typecheck
```
Expected: 无类型错误。

- [ ] **Step 6: Commit**

```bash
git add packages/shared
git commit -m "feat(shared): 拆分契约并新增 auth/member zod schema 与类型

Co-Authored-By: Claude Opus 4.8 <noreply@anthropic.com>"
```

---

## Task 2: D1 迁移 — users + members 表

**Files:**
- Create: `apps/api/migrations/0002_users_members.sql`

**Interfaces:**
- Consumes: M0 迁移体系（`migrations_dir`；vitest `readD1Migrations` 自动纳入新文件）
- Produces: `users` 表、`members` 表（字段与索引逐字取自规格 3.1），供 Task 4/5 服务读写

- [ ] **Step 1: 写 `apps/api/migrations/0002_users_members.sql`**

```sql
-- 用户（MVP 只 seed 受信用户，架构预留多租户与第三方登录）
CREATE TABLE IF NOT EXISTS users (
  id            TEXT PRIMARY KEY,           -- uuid
  email         TEXT NOT NULL UNIQUE,       -- 存储前 lowercase 归一化
  password_hash TEXT,                       -- 可空，兼容后期纯第三方账号；PBKDF2-SHA256
  created_at    INTEGER NOT NULL
);

-- 成员档案
CREATE TABLE IF NOT EXISTS members (
  id            TEXT PRIMARY KEY,
  user_id       TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name          TEXT NOT NULL,              -- 档案名称（自由字符串）
  gender        TEXT,                       -- male | female | other
  birth_date    TEXT,                       -- YYYY-MM-DD
  height_cm     REAL,
  weight_kg     REAL,
  blood_type    TEXT,                       -- A|B|AB|O
  chronic_conditions TEXT,                  -- JSON string[]
  allergies          TEXT,                  -- JSON string[]
  long_term_meds     TEXT,                  -- JSON string[]
  notes         TEXT,
  created_at    INTEGER NOT NULL,
  updated_at    INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_members_user ON members(user_id);
```

- [ ] **Step 2: 本地应用迁移验证**

Run:
```bash
pnpm --filter @medory/api exec wrangler d1 migrations apply medory --local
```
Expected: `0002_users_members.sql` 应用成功（`users`/`members` 表建立）。

- [ ] **Step 3: Commit**

```bash
git add apps/api/migrations/0002_users_members.sql
git commit -m "feat(api): D1 迁移新增 users 与 members 表

Co-Authored-By: Claude Opus 4.8 <noreply@anthropic.com>"
```

---
<!--M1_CONT_1-->

## Task 3: 认证原语库（PBKDF2 + JWT + Cookie，TDD）

**Files:**
- Modify: `apps/api/src/types.ts`（Env 加 `JWT_SECRET`；加 Hono `Variables`）
- Create: `apps/api/src/lib/password.ts`
- Create: `apps/api/src/lib/jwt.ts`
- Create: `apps/api/src/lib/cookies.ts`
- Create: `apps/api/.dev.vars`（本地 secret，gitignore）
- Test: `apps/api/test/lib/password.test.ts`, `apps/api/test/lib/jwt.test.ts`

**Interfaces:**
- Consumes: `Env`（M0）
- Produces:
  - `hashPassword(password: string): Promise<string>` — 返回 `pbkdf2$100000$<saltB64>$<hashB64>` 格式串
  - `verifyPassword(password: string, stored: string): Promise<boolean>` — 常量时间比较
  - `signSession(payload: { sub: string }, secret: string): Promise<string>` — HS256，7 天过期
  - `verifySession(token: string, secret: string): Promise<{ sub: string } | null>` — 失败返回 null
  - `SESSION_COOKIE = "medory_session"`
  - `setSessionCookie(c, token): void` / `clearSessionCookie(c): void`（用 `hono/cookie`）
  - `Env` 增 `JWT_SECRET: string`；`AppVariables = { userId: string; user: UserPublic; memberId: string }`

- [ ] **Step 1: 改 `apps/api/src/types.ts`**

```ts
import type { UserPublic } from "@medory/shared";

/** Worker 运行时绑定。业务代码只通过 Env 访问基础设施。 */
export interface Env {
  DB: D1Database;
  JWT_SECRET: string;
}

/** Hono context 变量：由中间件写入，下游只读取。 */
export interface AppVariables {
  userId: string;      // requireAuth 写入（来自 JWT sub）
  user: UserPublic;    // requireAuth 写入
  memberId: string;    // requireMemberAccess 写入（禁止从 body/query 取）
}

/** 全项目统一的 Hono 泛型参数 */
export type AppEnv = { Bindings: Env; Variables: AppVariables };
```

- [ ] **Step 2: 写失败测试 `apps/api/test/lib/password.test.ts`**

```ts
import { describe, expect, it } from "vitest";
import { hashPassword, verifyPassword } from "../../src/lib/password";

describe("password hashing", () => {
  it("哈希串含算法与迭代次数标识", async () => {
    const h = await hashPassword("hunter2pass");
    expect(h.startsWith("pbkdf2$100000$")).toBe(true);
    expect(h.split("$")).toHaveLength(4);
  });

  it("正确密码校验通过", async () => {
    const h = await hashPassword("hunter2pass");
    expect(await verifyPassword("hunter2pass", h)).toBe(true);
  });

  it("错误密码校验失败", async () => {
    const h = await hashPassword("hunter2pass");
    expect(await verifyPassword("wrongpass", h)).toBe(false);
  });

  it("相同密码两次哈希因随机盐而不同", async () => {
    const a = await hashPassword("samepass");
    const b = await hashPassword("samepass");
    expect(a).not.toBe(b);
  });
});
```

- [ ] **Step 3: 运行确认失败**

Run: `pnpm --filter @medory/api test -- password.test.ts`
Expected: FAIL —— 找不到 `../../src/lib/password`。

- [ ] **Step 4: 写 `apps/api/src/lib/password.ts`**

```ts
// WebCrypto PBKDF2-SHA256，迭代 100000（规格 6 节）。
// 存储格式：pbkdf2$<iterations>$<saltBase64>$<hashBase64>
const ITERATIONS = 100_000;
const KEY_LEN = 32; // 256-bit

function toB64(buf: ArrayBuffer): string {
  return btoa(String.fromCharCode(...new Uint8Array(buf)));
}
function fromB64(s: string): Uint8Array {
  return Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
}

async function derive(password: string, salt: Uint8Array): Promise<ArrayBuffer> {
  const keyMaterial = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(password),
    "PBKDF2",
    false,
    ["deriveBits"]
  );
  return crypto.subtle.deriveBits(
    { name: "PBKDF2", hash: "SHA-256", salt, iterations: ITERATIONS },
    keyMaterial,
    KEY_LEN * 8
  );
}

export async function hashPassword(password: string): Promise<string> {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const hash = await derive(password, salt);
  return `pbkdf2$${ITERATIONS}$${toB64(salt.buffer)}$${toB64(hash)}`;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const parts = stored.split("$");
  if (parts.length !== 4 || parts[0] !== "pbkdf2") return false;
  const iterations = Number(parts[1]);
  if (iterations !== ITERATIONS) return false;
  const salt = fromB64(parts[2]);
  const expected = fromB64(parts[3]);
  const actual = new Uint8Array(await derive(password, salt));
  if (actual.length !== expected.length) return false;
  // 常量时间比较
  let diff = 0;
  for (let i = 0; i < actual.length; i++) diff |= actual[i] ^ expected[i];
  return diff === 0;
}
```

- [ ] **Step 5: 运行确认通过**

Run: `pnpm --filter @medory/api test -- password.test.ts`
Expected: PASS（4 tests）。

- [ ] **Step 6: 写失败测试 `apps/api/test/lib/jwt.test.ts`**

```ts
import { describe, expect, it } from "vitest";
import { signSession, verifySession } from "../../src/lib/jwt";

const SECRET = "test-secret-please-change";

describe("session jwt", () => {
  it("签发的 token 可被同密钥验证并取回 sub", async () => {
    const token = await signSession({ sub: "user-123" }, SECRET);
    const payload = await verifySession(token, SECRET);
    expect(payload?.sub).toBe("user-123");
  });

  it("错误密钥验证返回 null", async () => {
    const token = await signSession({ sub: "user-123" }, SECRET);
    expect(await verifySession(token, "wrong-secret")).toBeNull();
  });

  it("垃圾 token 验证返回 null", async () => {
    expect(await verifySession("not-a-jwt", SECRET)).toBeNull();
  });
});
```

- [ ] **Step 7: 运行确认失败**

Run: `pnpm --filter @medory/api test -- jwt.test.ts`
Expected: FAIL —— 找不到 `../../src/lib/jwt`。

- [ ] **Step 8: 写 `apps/api/src/lib/jwt.ts`**

```ts
import { sign, verify } from "hono/jwt";

const SEVEN_DAYS_SECONDS = 7 * 24 * 60 * 60;

export interface SessionPayload {
  sub: string; // userId
}

export async function signSession(payload: SessionPayload, secret: string): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  return sign(
    { sub: payload.sub, iat: now, exp: now + SEVEN_DAYS_SECONDS },
    secret,
    "HS256"
  );
}

export async function verifySession(token: string, secret: string): Promise<SessionPayload | null> {
  try {
    const decoded = (await verify(token, secret, "HS256")) as { sub?: unknown };
    if (typeof decoded.sub !== "string") return null;
    return { sub: decoded.sub };
  } catch {
    return null; // 过期/篡改/格式错误一律视为无会话
  }
}
```

- [ ] **Step 9: 运行确认通过**

Run: `pnpm --filter @medory/api test -- jwt.test.ts`
Expected: PASS（3 tests）。

- [ ] **Step 10: 写 `apps/api/src/lib/cookies.ts`**

```ts
import type { Context } from "hono";
import { setCookie, deleteCookie } from "hono/cookie";
import type { AppEnv } from "../types";

export const SESSION_COOKIE = "medory_session";

const SEVEN_DAYS_SECONDS = 7 * 24 * 60 * 60;

export function setSessionCookie(c: Context<AppEnv>, token: string): void {
  setCookie(c, SESSION_COOKIE, token, {
    httpOnly: true,
    secure: true,
    sameSite: "Lax",
    path: "/",
    maxAge: SEVEN_DAYS_SECONDS,
  });
}

export function clearSessionCookie(c: Context<AppEnv>): void {
  deleteCookie(c, SESSION_COOKIE, { path: "/" });
}
```

- [ ] **Step 11: 写 `apps/api/.dev.vars`（本地 secret，不入 git）**

```
JWT_SECRET = "dev-only-secret-not-for-production"
```

> `.dev.vars` 已在 M0 的 `.gitignore` 中忽略。`wrangler dev` 与 vitest 会自动加载它，使本地 `c.env.JWT_SECRET` 有值。

- [ ] **Step 12: vitest 注入 JWT_SECRET 绑定**

修改 `apps/api/vitest.config.ts`，在 miniflare `bindings` 中补 `JWT_SECRET`（测试环境不读 `.dev.vars`）：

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
          bindings: {
            TEST_MIGRATIONS: migrations,
            JWT_SECRET: "test-secret-please-change",
          },
        },
      },
    },
  },
});
```

并在 `apps/api/test/env.d.ts` 的 `ProvidedEnv` 补 `JWT_SECRET`（`extends Env` 已含，但显式确保）：

```ts
import type { D1Migration } from "cloudflare:test";
import type { Env } from "../src/types";

declare module "cloudflare:test" {
  interface ProvidedEnv extends Env {
    TEST_MIGRATIONS: D1Migration[];
  }
}
```

- [ ] **Step 13: 类型检查 + 全量测试**

Run: `pnpm --filter @medory/api typecheck && pnpm --filter @medory/api test`
Expected: typecheck 通过；password + jwt 测试全绿。

- [ ] **Step 14: Commit**

```bash
git add apps/api/src/types.ts apps/api/src/lib apps/api/test/lib apps/api/vitest.config.ts apps/api/test/env.d.ts
git commit -m "feat(api): 认证原语 — PBKDF2 哈希、HS256 会话 JWT、Cookie 助手（TDD）

Co-Authored-By: Claude Opus 4.8 <noreply@anthropic.com>"
```

> **注**：`.dev.vars` 不提交（gitignore）。远程 `JWT_SECRET` 在 Task 12 用 `wrangler secret put` 写入。

---

## Task 4: requireAuth 中间件 + 认证路由（TDD）

**Files:**
- Create: `apps/api/src/middleware/require-auth.ts`
- Create: `apps/api/src/routes/auth.ts`
- Modify: `apps/api/src/index.ts`（装配 auth 路由）
- Create: `apps/api/test/helpers.ts`
- Test: `apps/api/test/routes/auth.test.ts`

**Interfaces:**
- Consumes: `hashPassword`/`verifyPassword`(Task 3)、`signSession`/`verifySession`(Task 3)、`setSessionCookie`/`clearSessionCookie`/`SESSION_COOKIE`(Task 3)、`registerSchema`/`loginSchema`/`UserPublic`/`MeResponse`(Task 1)、`AppEnv`(Task 3)
- Produces:
  - `requireAuth`：读 Cookie→验 JWT→查 user→`c.set('userId')`+`c.set('user')`；失败 401 `{ error: 'UNAUTHORIZED' }`
  - `auth` Hono 子应用：`POST /register`、`POST /login`、`POST /logout`、`GET /me`
  - `test/helpers.ts`：`registerUser(app, env, email, pass)`→`{ userId, cookie }`；`authedRequest(app, path, cookie, init?)`

- [ ] **Step 1: 写 `apps/api/test/helpers.ts`**

```ts
import type { Hono } from "hono";
import { SESSION_COOKIE } from "../src/lib/cookies";

// 从 Set-Cookie 响应头提取会话 cookie 的 "name=value" 片段
export function extractSessionCookie(res: Response): string {
  const setCookie = res.headers.get("set-cookie") ?? "";
  const match = setCookie.match(new RegExp(`${SESSION_COOKIE}=[^;]+`));
  if (!match) throw new Error("响应未设置会话 cookie");
  return match[0];
}

// 注册并登录一个用户，返回可用于后续请求的 cookie 与 userId
export async function registerUser(
  app: Hono<any>,
  env: any,
  email: string,
  password = "hunter2pass"
): Promise<{ userId: string; cookie: string }> {
  const reg = await app.request(
    "/api/auth/register",
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email, password }),
    },
    env
  );
  if (reg.status !== 201) throw new Error(`注册失败: ${reg.status}`);
  const login = await app.request(
    "/api/auth/login",
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email, password }),
    },
    env
  );
  const cookie = extractSessionCookie(login);
  const body = await login.json<{ user: { id: string } }>();
  return { userId: body.user.id, cookie };
}
```

- [ ] **Step 2: 写失败测试 `apps/api/test/routes/auth.test.ts`**

```ts
import { env, applyD1Migrations } from "cloudflare:test";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import app from "../../src/index";
import { registerUser } from "../helpers";

beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
});
beforeEach(async () => {
  await env.DB.exec("DELETE FROM members; DELETE FROM users;");
});

describe("认证流程", () => {
  it("注册返回 201 与用户信息", async () => {
    const res = await app.request(
      "/api/auth/register",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email: "a@example.com", password: "hunter2pass" }),
      },
      env
    );
    expect(res.status).toBe(201);
    const body = await res.json<{ user: { email: string } }>();
    expect(body.user.email).toBe("a@example.com");
  });

  it("重复邮箱注册返回 409", async () => {
    await registerUser(app, env, "dup@example.com");
    const res = await app.request(
      "/api/auth/register",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email: "dup@example.com", password: "hunter2pass" }),
      },
      env
    );
    expect(res.status).toBe(409);
  });

  it("邮箱大小写归一化：Login 用不同大小写仍成功", async () => {
    await registerUser(app, env, "case@example.com");
    const res = await app.request(
      "/api/auth/login",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email: "CASE@example.com", password: "hunter2pass" }),
      },
      env
    );
    expect(res.status).toBe(200);
  });

  it("错误密码登录返回 401", async () => {
    await registerUser(app, env, "b@example.com");
    const res = await app.request(
      "/api/auth/login",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email: "b@example.com", password: "wrongpass" }),
      },
      env
    );
    expect(res.status).toBe(401);
  });

  it("未登录访问 /me 返回 401", async () => {
    const res = await app.request("/api/auth/me", {}, env);
    expect(res.status).toBe(401);
  });

  it("登录后 /me 返回当前用户", async () => {
    const { cookie } = await registerUser(app, env, "me@example.com");
    const res = await app.request("/api/auth/me", { headers: { cookie } }, env);
    expect(res.status).toBe(200);
    const body = await res.json<{ user: { email: string } }>();
    expect(body.user.email).toBe("me@example.com");
  });

  it("登出后 /me 返回 401", async () => {
    const { cookie } = await registerUser(app, env, "out@example.com");
    const logout = await app.request(
      "/api/auth/logout",
      { method: "POST", headers: { cookie } },
      env
    );
    expect(logout.status).toBe(200);
    // 登出响应清除 cookie；用清除后的空 cookie 再访问
    const res = await app.request("/api/auth/me", {}, env);
    expect(res.status).toBe(401);
  });

  it("非法邮箱注册返回 400", async () => {
    const res = await app.request(
      "/api/auth/register",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email: "not-an-email", password: "hunter2pass" }),
      },
      env
    );
    expect(res.status).toBe(400);
  });
});
```

- [ ] **Step 3: 运行确认失败**

Run: `pnpm --filter @medory/api test -- auth.test.ts`
Expected: FAIL —— auth 路由未装配（404/找不到模块）。

- [ ] **Step 4: 写 `apps/api/src/middleware/require-auth.ts`**

```ts
import type { MiddlewareHandler } from "hono";
import { getCookie } from "hono/cookie";
import type { AppEnv } from "../types";
import type { UserPublic } from "@medory/shared";
import { SESSION_COOKIE } from "../lib/cookies";
import { verifySession } from "../lib/jwt";

export const requireAuth: MiddlewareHandler<AppEnv> = async (c, next) => {
  const token = getCookie(c, SESSION_COOKIE);
  if (!token) return c.json({ error: "UNAUTHORIZED" }, 401);

  const payload = await verifySession(token, c.env.JWT_SECRET);
  if (!payload) return c.json({ error: "UNAUTHORIZED" }, 401);

  const row = await c.env.DB.prepare(
    "SELECT id, email, created_at FROM users WHERE id = ?"
  )
    .bind(payload.sub)
    .first<UserPublic>();
  if (!row) return c.json({ error: "UNAUTHORIZED" }, 401);

  c.set("userId", row.id);
  c.set("user", row);
  await next();
};
```

- [ ] **Step 5: 写 `apps/api/src/routes/auth.ts`**

```ts
import { Hono } from "hono";
import type { AppEnv } from "../types";
import type { MeResponse, UserPublic } from "@medory/shared";
import { registerSchema, loginSchema } from "@medory/shared";
import { hashPassword, verifyPassword } from "../lib/password";
import { signSession } from "../lib/jwt";
import { setSessionCookie, clearSessionCookie } from "../lib/cookies";
import { requireAuth } from "../middleware/require-auth";

export const auth = new Hono<AppEnv>();

auth.post("/register", async (c) => {
  const parsed = registerSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: "VALIDATION", details: parsed.error.flatten() }, 400);

  const email = parsed.data.email.toLowerCase();
  const existing = await c.env.DB.prepare("SELECT id FROM users WHERE email = ?")
    .bind(email)
    .first();
  if (existing) return c.json({ error: "EMAIL_TAKEN" }, 409);

  const id = crypto.randomUUID();
  const now = Date.now();
  const passwordHash = await hashPassword(parsed.data.password);
  await c.env.DB.prepare(
    "INSERT INTO users (id, email, password_hash, created_at) VALUES (?, ?, ?, ?)"
  )
    .bind(id, email, passwordHash, now)
    .run();

  const user: UserPublic = { id, email, created_at: now };
  return c.json({ user } satisfies MeResponse, 201);
});

auth.post("/login", async (c) => {
  const parsed = loginSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: "VALIDATION" }, 400);

  const email = parsed.data.email.toLowerCase();
  const row = await c.env.DB.prepare(
    "SELECT id, email, password_hash, created_at FROM users WHERE email = ?"
  )
    .bind(email)
    .first<UserPublic & { password_hash: string | null }>();
  // 用户不存在或无密码：返回与密码错误相同的 401（不泄露账号是否存在）
  if (!row || !row.password_hash) return c.json({ error: "INVALID_CREDENTIALS" }, 401);

  const ok = await verifyPassword(parsed.data.password, row.password_hash);
  if (!ok) return c.json({ error: "INVALID_CREDENTIALS" }, 401);

  const token = await signSession({ sub: row.id }, c.env.JWT_SECRET);
  setSessionCookie(c, token);
  const user: UserPublic = { id: row.id, email: row.email, created_at: row.created_at };
  return c.json({ user } satisfies MeResponse, 200);
});

auth.post("/logout", (c) => {
  clearSessionCookie(c);
  return c.json({ ok: true }, 200);
});

auth.get("/me", requireAuth, (c) => {
  return c.json({ user: c.get("user") } satisfies MeResponse, 200);
});
```

- [ ] **Step 6: 改 `apps/api/src/index.ts` 装配 auth，并统一泛型为 AppEnv**

```ts
import { Hono } from "hono";
import type { AppEnv } from "./types";
import { health } from "./routes/health";
import { auth } from "./routes/auth";

const app = new Hono<AppEnv>();

// 所有 API 挂在 /api 前缀下（同域部署，前端以 /api/* 调用）
app.route("/api/health", health);
app.route("/api/auth", auth);

export default app;
```

> 注：`health` 路由原用 `{ Bindings: Env }` 泛型，与 `AppEnv` 的 Bindings 一致，装配兼容；如 tsc 报方差错误，将 `health` 的泛型也改为 `AppEnv`。

- [ ] **Step 7: 运行确认通过**

Run: `pnpm --filter @medory/api test -- auth.test.ts`
Expected: PASS（8 tests）。

- [ ] **Step 8: 全量测试 + 类型检查**

Run: `pnpm --filter @medory/api test && pnpm --filter @medory/api typecheck`
Expected: 全绿。

- [ ] **Step 9: Commit**

```bash
git add apps/api/src/middleware/require-auth.ts apps/api/src/routes/auth.ts apps/api/src/index.ts apps/api/test/helpers.ts apps/api/test/routes/auth.test.ts
git commit -m "feat(api): requireAuth 中间件与认证路由 register/login/logout/me（TDD）

Co-Authored-By: Claude Opus 4.8 <noreply@anthropic.com>"
```

---
<!--M1_CONT_2-->

## Task 5: requireMemberAccess 中间件 + 成员 CRUD 路由（TDD）

**Files:**
- Create: `apps/api/src/middleware/require-member-access.ts`
- Create: `apps/api/src/routes/members.ts`
- Modify: `apps/api/src/index.ts`（装配 members 路由）
- Test: `apps/api/test/routes/members.test.ts`

**Interfaces:**
- Consumes: `requireAuth`(Task 4)、`registerUser`(Task 4 helpers)、`createMemberSchema`/`updateMemberSchema`/`MemberDetail`/`MemberSummary`(Task 1)、`AppEnv`(Task 3)
- Produces:
  - `requireMemberAccess`：读 `:memberId` param→查 member 属于 `c.get('userId')`→`c.set('memberId')`；不属于/不存在返回 404 `{ error: 'NOT_FOUND' }`
  - `members` Hono 子应用：`GET /`、`POST /`、`GET /:memberId`、`PATCH /:memberId`、`DELETE /:memberId`
  - 内部 `rowToMemberDetail(row)`：把 D1 行（JSON string 字段）转成 `MemberDetail`（数组已 parse）

- [ ] **Step 1: 写 `apps/api/src/middleware/require-member-access.ts`**

```ts
import type { MiddlewareHandler } from "hono";
import type { AppEnv } from "../types";

// 第 2 道隔离防线：memberId 只能来自 URL 参数，且必须属于当前 user。
// 不属于或不存在一律 404（不泄露"存在但无权"）。
export const requireMemberAccess: MiddlewareHandler<AppEnv> = async (c, next) => {
  const userId = c.get("userId"); // 来自 requireAuth
  const memberId = c.req.param("memberId");
  const row = await c.env.DB.prepare(
    "SELECT id FROM members WHERE id = ? AND user_id = ?"
  )
    .bind(memberId, userId)
    .first();
  if (!row) return c.json({ error: "NOT_FOUND" }, 404);
  c.set("memberId", memberId); // 下游只能从这里取
  await next();
};
```

- [ ] **Step 2: 写失败测试 `apps/api/test/routes/members.test.ts`**

```ts
import { env, applyD1Migrations } from "cloudflare:test";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import app from "../../src/index";
import { registerUser } from "../helpers";

beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
});
beforeEach(async () => {
  await env.DB.exec("DELETE FROM members; DELETE FROM users;");
});

async function createMember(cookie: string, body: object) {
  return app.request(
    "/api/members",
    {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify(body),
    },
    env
  );
}

describe("成员 CRUD", () => {
  it("未登录访问 /api/members 返回 401", async () => {
    const res = await app.request("/api/members", {}, env);
    expect(res.status).toBe(401);
  });

  it("创建档案返回 201，含默认空数组与 0 计数", async () => {
    const { cookie } = await registerUser(app, env, "m1@example.com");
    const res = await createMember(cookie, { name: "妈妈-李楠", gender: "female" });
    expect(res.status).toBe(201);
    const body = await res.json<any>();
    expect(body.name).toBe("妈妈-李楠");
    expect(body.chronic_conditions).toEqual([]);
    expect(body.document_count).toBe(0);
    expect(body.conversation_count).toBe(0);
  });

  it("列表只返回当前用户的档案", async () => {
    const { cookie } = await registerUser(app, env, "m2@example.com");
    await createMember(cookie, { name: "甲" });
    await createMember(cookie, { name: "乙" });
    const res = await app.request("/api/members", { headers: { cookie } }, env);
    const body = await res.json<any[]>();
    expect(body).toHaveLength(2);
    expect(body.map((m) => m.name).sort()).toEqual(["乙", "甲"]);
  });

  it("数组字段往返正确（chronic_conditions/allergies/long_term_meds）", async () => {
    const { cookie } = await registerUser(app, env, "m3@example.com");
    const created = await createMember(cookie, {
      name: "带慢病",
      chronic_conditions: ["高血压", "2型糖尿病"],
      allergies: ["青霉素"],
    });
    const { id } = await created.json<any>();
    const res = await app.request(`/api/members/${id}`, { headers: { cookie } }, env);
    const body = await res.json<any>();
    expect(body.chronic_conditions).toEqual(["高血压", "2型糖尿病"]);
    expect(body.allergies).toEqual(["青霉素"]);
    expect(body.long_term_meds).toEqual([]);
  });

  it("PATCH 更新画像字段", async () => {
    const { cookie } = await registerUser(app, env, "m4@example.com");
    const created = await createMember(cookie, { name: "待改" });
    const { id } = await created.json<any>();
    const res = await app.request(
      `/api/members/${id}`,
      {
        method: "PATCH",
        headers: { "content-type": "application/json", cookie },
        body: JSON.stringify({ height_cm: 170, blood_type: "O" }),
      },
      env
    );
    expect(res.status).toBe(200);
    const body = await res.json<any>();
    expect(body.height_cm).toBe(170);
    expect(body.blood_type).toBe("O");
  });

  it("DELETE 删除档案后详情 404", async () => {
    const { cookie } = await registerUser(app, env, "m5@example.com");
    const created = await createMember(cookie, { name: "待删" });
    const { id } = await created.json<any>();
    const del = await app.request(`/api/members/${id}`, { method: "DELETE", headers: { cookie } }, env);
    expect(del.status).toBe(200);
    const res = await app.request(`/api/members/${id}`, { headers: { cookie } }, env);
    expect(res.status).toBe(404);
  });

  it("非法 body（缺 name）返回 400", async () => {
    const { cookie } = await registerUser(app, env, "m6@example.com");
    const res = await createMember(cookie, { gender: "female" });
    expect(res.status).toBe(400);
  });
});
```

- [ ] **Step 3: 运行确认失败**

Run: `pnpm --filter @medory/api test -- members.test.ts`
Expected: FAIL —— members 路由未装配。

- [ ] **Step 4: 写 `apps/api/src/routes/members.ts`**

```ts
import { Hono } from "hono";
import type { AppEnv } from "../types";
import type { MemberDetail, MemberSummary } from "@medory/shared";
import { createMemberSchema, updateMemberSchema } from "@medory/shared";
import { requireMemberAccess } from "../middleware/require-member-access";

// D1 行 → MemberDetail（JSON string 字段 parse 为数组）
interface MemberRow {
  id: string;
  name: string;
  gender: string | null;
  birth_date: string | null;
  height_cm: number | null;
  weight_kg: number | null;
  blood_type: string | null;
  chronic_conditions: string | null;
  allergies: string | null;
  long_term_meds: string | null;
  notes: string | null;
  created_at: number;
  updated_at: number;
}

function parseJsonArray(s: string | null): string[] {
  if (!s) return [];
  try {
    const v = JSON.parse(s);
    return Array.isArray(v) ? v.map(String) : [];
  } catch {
    return [];
  }
}

function rowToDetail(r: MemberRow): MemberDetail {
  return {
    id: r.id,
    name: r.name,
    gender: r.gender as MemberDetail["gender"],
    birth_date: r.birth_date,
    height_cm: r.height_cm,
    weight_kg: r.weight_kg,
    blood_type: r.blood_type as MemberDetail["blood_type"],
    chronic_conditions: parseJsonArray(r.chronic_conditions),
    allergies: parseJsonArray(r.allergies),
    long_term_meds: parseJsonArray(r.long_term_meds),
    notes: r.notes,
    created_at: r.created_at,
    updated_at: r.updated_at,
  };
}

const SELECT_COLS =
  "id, name, gender, birth_date, height_cm, weight_kg, blood_type, chronic_conditions, allergies, long_term_meds, notes, created_at, updated_at";

export const members = new Hono<AppEnv>();

// 列表：当前用户全部档案 + 文档/会话计数（M1 恒 0，M2/M3 替换为真实 COUNT）
members.get("/", async (c) => {
  const userId = c.get("userId");
  const rows = await c.env.DB.prepare(
    `SELECT ${SELECT_COLS} FROM members WHERE user_id = ? ORDER BY created_at DESC`
  )
    .bind(userId)
    .all<MemberRow>();
  const list: MemberSummary[] = rows.results.map((r) => ({
    ...rowToDetail(r),
    document_count: 0,
    conversation_count: 0,
  }));
  return c.json(list, 200);
});

// 创建
members.post("/", async (c) => {
  const parsed = createMemberSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: "VALIDATION", details: parsed.error.flatten() }, 400);
  const d = parsed.data;
  const id = crypto.randomUUID();
  const now = Date.now();
  await c.env.DB.prepare(
    `INSERT INTO members
       (id, user_id, name, gender, birth_date, height_cm, weight_kg, blood_type,
        chronic_conditions, allergies, long_term_meds, notes, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  )
    .bind(
      id,
      c.get("userId"),
      d.name,
      d.gender ?? null,
      d.birth_date ?? null,
      d.height_cm ?? null,
      d.weight_kg ?? null,
      d.blood_type ?? null,
      JSON.stringify(d.chronic_conditions ?? []),
      JSON.stringify(d.allergies ?? []),
      JSON.stringify(d.long_term_meds ?? []),
      d.notes ?? null,
      now,
      now
    )
    .run();
  const row = await c.env.DB.prepare(`SELECT ${SELECT_COLS} FROM members WHERE id = ?`)
    .bind(id)
    .first<MemberRow>();
  const summary: MemberSummary = { ...rowToDetail(row!), document_count: 0, conversation_count: 0 };
  return c.json(summary, 201);
});

// 以下端点叠加 requireMemberAccess（第 2 道防线完整形态）
members.get("/:memberId", requireMemberAccess, async (c) => {
  const row = await c.env.DB.prepare(`SELECT ${SELECT_COLS} FROM members WHERE id = ?`)
    .bind(c.get("memberId"))
    .first<MemberRow>();
  return c.json(rowToDetail(row!), 200);
});

members.patch("/:memberId", requireMemberAccess, async (c) => {
  const parsed = updateMemberSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: "VALIDATION", details: parsed.error.flatten() }, 400);
  const d = parsed.data;

  // 动态拼装 SET 子句，只更新出现的字段
  const sets: string[] = [];
  const vals: unknown[] = [];
  const scalar: (keyof typeof d)[] = ["name", "gender", "birth_date", "height_cm", "weight_kg", "blood_type", "notes"];
  for (const k of scalar) {
    if (d[k] !== undefined) { sets.push(`${k} = ?`); vals.push(d[k]); }
  }
  const arrayFields: (keyof typeof d)[] = ["chronic_conditions", "allergies", "long_term_meds"];
  for (const k of arrayFields) {
    if (d[k] !== undefined) { sets.push(`${k} = ?`); vals.push(JSON.stringify(d[k])); }
  }
  sets.push("updated_at = ?");
  vals.push(Date.now());
  vals.push(c.get("memberId"));

  await c.env.DB.prepare(`UPDATE members SET ${sets.join(", ")} WHERE id = ?`).bind(...vals).run();
  const row = await c.env.DB.prepare(`SELECT ${SELECT_COLS} FROM members WHERE id = ?`)
    .bind(c.get("memberId"))
    .first<MemberRow>();
  return c.json(rowToDetail(row!), 200);
});

members.delete("/:memberId", requireMemberAccess, async (c) => {
  await c.env.DB.prepare("DELETE FROM members WHERE id = ?").bind(c.get("memberId")).run();
  return c.json({ ok: true }, 200);
});
```

- [ ] **Step 5: 改 `apps/api/src/index.ts` 装配 members（requireAuth 挂在整个 members 组前）**

```ts
import { Hono } from "hono";
import type { AppEnv } from "./types";
import { health } from "./routes/health";
import { auth } from "./routes/auth";
import { members } from "./routes/members";
import { requireAuth } from "./middleware/require-auth";

const app = new Hono<AppEnv>();

app.route("/api/health", health);
app.route("/api/auth", auth);

// 成员相关全部需要登录（requireAuth）；:memberId 子资源再叠加 requireMemberAccess（见 members.ts）
app.use("/api/members/*", requireAuth);
app.use("/api/members", requireAuth);
app.route("/api/members", members);

export default app;
```

> 注：`app.use("/api/members", requireAuth)` 覆盖无尾斜杠的列表/创建路径；`"/api/members/*"` 覆盖子资源。两条都挂以确保 `GET/POST /api/members` 与 `/api/members/:id` 均过 requireAuth。

- [ ] **Step 6: 运行确认通过**

Run: `pnpm --filter @medory/api test -- members.test.ts`
Expected: PASS（7 tests）。

- [ ] **Step 7: 全量测试 + 类型检查**

Run: `pnpm --filter @medory/api test && pnpm --filter @medory/api typecheck`
Expected: 全绿。

- [ ] **Step 8: Commit**

```bash
git add apps/api/src/middleware/require-member-access.ts apps/api/src/routes/members.ts apps/api/src/index.ts apps/api/test/routes/members.test.ts
git commit -m "feat(api): requireMemberAccess 中间件与成员 CRUD 路由（TDD）

Co-Authored-By: Claude Opus 4.8 <noreply@anthropic.com>"
```

---

## Task 6: 隔离红线专项测试（CI 必过）

**Files:**
- Create: `apps/api/test/isolation.test.ts`

**Interfaces:**
- Consumes: `app`(Task 4/5)、`registerUser`(Task 4 helpers)
- Produces: 集中的跨租户隔离断言集合（规格 9.5 中 M1 适用子集）。这是 CLAUDE.md 规定"不可回退的红线"，随 `pnpm --filter @medory/api test` 进 CI。

> **说明**：此文件是隔离约束的**权威单列处**。各路由测试只测自身 happy path/边界；跨用户"绝不串档"的断言集中在此，任何破坏隔离的改动都会先让这里变红。M1 尚无文档/会话/facts/Vectorize，故只覆盖成员资源与认证两层；M2/M3 引入检索后按规格 9.5 追加 `CrossMemberLeakError`、跨成员文档访问等用例。

- [ ] **Step 1: 写 `apps/api/test/isolation.test.ts`**

```ts
import { env, applyD1Migrations } from "cloudflare:test";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import app from "../src/index";
import { registerUser } from "./helpers";

beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
});
beforeEach(async () => {
  await env.DB.exec("DELETE FROM members; DELETE FROM users;");
});

async function createMemberFor(cookie: string, name: string): Promise<string> {
  const res = await app.request(
    "/api/members",
    {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({ name }),
    },
    env
  );
  const body = await res.json<{ id: string }>();
  return body.id;
}

describe("成员隔离红线", () => {
  it("红线1：用户 B 无法读取用户 A 的档案（404，不泄露存在性）", async () => {
    const a = await registerUser(app, env, "alice@example.com");
    const b = await registerUser(app, env, "bob@example.com");
    const aMember = await createMemberFor(a.cookie, "A的妈妈");

    const res = await app.request(`/api/members/${aMember}`, { headers: { cookie: b.cookie } }, env);
    expect(res.status).toBe(404);
  });

  it("红线1b：用户 B 无法 PATCH/DELETE 用户 A 的档案（均 404）", async () => {
    const a = await registerUser(app, env, "alice2@example.com");
    const b = await registerUser(app, env, "bob2@example.com");
    const aMember = await createMemberFor(a.cookie, "A的爸爸");

    const patch = await app.request(
      `/api/members/${aMember}`,
      {
        method: "PATCH",
        headers: { "content-type": "application/json", cookie: b.cookie },
        body: JSON.stringify({ name: "被B篡改" }),
      },
      env
    );
    expect(patch.status).toBe(404);

    const del = await app.request(
      `/api/members/${aMember}`,
      { method: "DELETE", headers: { cookie: b.cookie } },
      env
    );
    expect(del.status).toBe(404);

    // A 的档案未被改动
    const check = await app.request(`/api/members/${aMember}`, { headers: { cookie: a.cookie } }, env);
    const body = await check.json<{ name: string }>();
    expect(body.name).toBe("A的爸爸");
  });

  it("红线2：列表绝不跨用户泄露——B 的列表不含 A 的档案", async () => {
    const a = await registerUser(app, env, "alice3@example.com");
    const b = await registerUser(app, env, "bob3@example.com");
    await createMemberFor(a.cookie, "A档案");
    await createMemberFor(b.cookie, "B档案");

    const res = await app.request("/api/members", { headers: { cookie: b.cookie } }, env);
    const body = await res.json<{ name: string }[]>();
    expect(body).toHaveLength(1);
    expect(body[0].name).toBe("B档案");
  });

  it("红线3：伪造 body/query 的 memberId 不生效（只认 URL 经中间件校验的值）", async () => {
    const a = await registerUser(app, env, "alice4@example.com");
    const b = await registerUser(app, env, "bob4@example.com");
    const aMember = await createMemberFor(a.cookie, "A隐私档案");

    // B 用自己的 URL 路径，但 body/query 里塞 A 的 memberId，企图越权
    const res = await app.request(
      `/api/members/${aMember}?memberId=${aMember}`,
      {
        method: "PATCH",
        headers: { "content-type": "application/json", cookie: b.cookie },
        body: JSON.stringify({ memberId: aMember, name: "越权尝试" }),
      },
      env
    );
    // URL 的 :memberId 是 A 的，B 无权 → 404；证明访问判定只看 URL+中间件，与 body/query 无关
    expect(res.status).toBe(404);
  });

  it("红线4：所有成员端点未登录一律 401", async () => {
    const paths: [string, string][] = [
      ["GET", "/api/members"],
      ["POST", "/api/members"],
      ["GET", "/api/members/some-id"],
      ["PATCH", "/api/members/some-id"],
      ["DELETE", "/api/members/some-id"],
    ];
    for (const [method, path] of paths) {
      const res = await app.request(path, { method }, env);
      expect(res.status, `${method} ${path}`).toBe(401);
    }
  });
});
```

- [ ] **Step 2: 运行隔离测试**

Run: `pnpm --filter @medory/api test -- isolation.test.ts`
Expected: PASS（5 tests）。若任一红线失败，**停止并排查**——这是不可回退的隔离约束。

- [ ] **Step 3: 全量 verify（模拟 CI）**

Run: `pnpm run verify`
Expected: 三包 typecheck 通过；api 全部测试（含 isolation）绿。

- [ ] **Step 4: Commit**

```bash
git add apps/api/test/isolation.test.ts
git commit -m "test(api): 成员隔离红线专项测试（CI 必过）

Co-Authored-By: Claude Opus 4.8 <noreply@anthropic.com>"
```

---
<!--M1_CONT_3-->

## Task 7: 前端基建 — Tailwind + DESIGN.md 主题 + shadcn 初始化

**Files:**
- Modify: `apps/web/package.json`（加依赖）
- Create: `apps/web/tailwind.config.ts`
- Create: `apps/web/postcss.config.js`
- Create: `apps/web/components.json`
- Modify: `apps/web/tsconfig.json`（加 `paths` 别名）
- Modify: `apps/web/vite.config.ts`（加 `@` 别名解析，保留 /api 代理）
- Modify: `apps/web/src/styles.css`（Tailwind 指令 + DESIGN.md CSS 变量）
- Create: `apps/web/src/lib/utils.ts`（`cn`）
- 生成: `apps/web/src/components/ui/{button,input,label,dialog}.tsx`（shadcn CLI）

**Interfaces:**
- Consumes: M0 的 `apps/web` 骨架
- Produces:
  - `cn(...inputs)` 工具（`clsx` + `tailwind-merge`）
  - Tailwind 主题暴露 DESIGN.md 语义色：`brand`(#006241)/`accent`(#00754A)/`house`(#1E3932)/`canvas`(#f2f0eb)/`ink`/`ink-soft`/`danger`(#c82014)，圆角 `pill`(50px)/`card`(12px)
  - `@/*` 别名解析（tsconfig + vite 一致）
  - shadcn 基础组件 button/input/label/dialog 可从 `@/components/ui/*` 导入

- [ ] **Step 1: 安装依赖**

```bash
pnpm --filter @medory/web add react-router-dom @tanstack/react-query clsx tailwind-merge class-variance-authority lucide-react @radix-ui/react-dialog @radix-ui/react-label
pnpm --filter @medory/web add -D tailwindcss@^3.4.0 postcss autoprefixer tailwindcss-animate
```
Expected: 依赖装好。（Tailwind 锁 v3.4，勿装 v4）

- [ ] **Step 2: 写 `apps/web/postcss.config.js`**

```js
export default {
  plugins: {
    tailwindcss: {},
    autoprefixer: {},
  },
};
```

- [ ] **Step 3: 写 `apps/web/tailwind.config.ts`（DESIGN.md token → theme）**

```ts
import type { Config } from "tailwindcss";
import animate from "tailwindcss-animate";

export default {
  darkMode: ["class"],
  content: ["./index.html", "./src/**/*.{ts,tsx}"],
  theme: {
    extend: {
      colors: {
        // DESIGN.md 四阶绿 + 语义色
        brand: "#006241", // Starbucks Green — 品牌标题
        accent: "#00754A", // Green Accent — CTA
        house: "#1E3932", // House Green — 深色带/侧栏底
        canvas: "#f2f0eb", // 暖奶油底 — 页面画布
        card: "#ffffff",
        ink: "rgba(0,0,0,0.87)", // 正文
        "ink-soft": "rgba(0,0,0,0.58)", // 次要文本
        danger: "#c82014", // 错误红
        "green-light": "#d4e9e2",
      },
      borderRadius: {
        pill: "50px", // 按钮全圆角
        card: "12px", // 卡片
      },
      letterSpacing: {
        tightish: "-0.01em", // DESIGN.md 通用字距
      },
      boxShadow: {
        card: "0 0 0.5px rgba(0,0,0,0.14), 0 1px 1px rgba(0,0,0,0.24)",
        lift: "0 8px 12px rgba(0,0,0,0.14)",
      },
      fontFamily: {
        // SoDoSans 专有，公开实现用 Inter 替代（DESIGN.md Known Gaps）
        sans: ["Inter", "system-ui", "-apple-system", "Segoe UI", "Roboto", "sans-serif"],
      },
    },
  },
  plugins: [animate],
} satisfies Config;
```

- [ ] **Step 4: 改 `apps/web/src/styles.css`（Tailwind 指令 + 基础样式）**

```css
@tailwind base;
@tailwind components;
@tailwind utilities;

@layer base {
  :root {
    --canvas-warm: #f2f0eb;
  }
  html,
  body {
    margin: 0;
  }
  body {
    @apply bg-canvas text-ink font-sans tracking-tightish;
  }
}
```

- [ ] **Step 5: 写 `apps/web/src/lib/utils.ts`**

```ts
import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}
```

- [ ] **Step 6: 改 `apps/web/tsconfig.json` 加 paths 别名**

```json
{
  "extends": "../../tsconfig.base.json",
  "compilerOptions": {
    "jsx": "react-jsx",
    "lib": ["ES2022", "DOM", "DOM.Iterable"],
    "types": ["vite/client"],
    "baseUrl": ".",
    "paths": {
      "@/*": ["./src/*"]
    }
  },
  "include": ["src"]
}
```

- [ ] **Step 7: 改 `apps/web/vite.config.ts` 加 `@` 别名（保留 /api 代理）**

```ts
import path from "node:path";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src"),
    },
  },
  server: {
    // dev 时把 /api 代理到本地 Worker，模拟同域
    proxy: {
      "/api": "http://localhost:8787",
    },
  },
});
```

- [ ] **Step 8: 写 `apps/web/components.json`（shadcn 配置，Tailwind v3 传统 config）**

```json
{
  "$schema": "https://ui.shadcn.com/schema.json",
  "style": "new-york",
  "rsc": false,
  "tsx": true,
  "tailwind": {
    "config": "tailwind.config.ts",
    "css": "src/styles.css",
    "baseColor": "neutral",
    "cssVariables": false,
    "prefix": ""
  },
  "aliases": {
    "components": "@/components",
    "utils": "@/lib/utils",
    "ui": "@/components/ui",
    "lib": "@/lib",
    "hooks": "@/hooks"
  },
  "iconLibrary": "lucide"
}
```

- [ ] **Step 9: 用 shadcn CLI 拉取基础组件**

```bash
cd apps/web && pnpm dlx shadcn@latest add button input label dialog --yes
```
Expected: 生成 `src/components/ui/{button,input,label,dialog}.tsx`，依赖 `cn`。
若 CLI 因交互/网络失败：改为手动从 https://ui.shadcn.com/docs/components 复制对应组件源码到 `src/components/ui/`（这些是标准库组件，非项目专属）。生成后确认它们从 `@/lib/utils` 导入 `cn`。

- [ ] **Step 10: 类型检查（此时无页面消费也应通过）**

Run:
```bash
pnpm --filter @medory/web typecheck
```
Expected: 无类型错误。（若 shadcn 组件报 `cn` 路径错，核对别名。）

- [ ] **Step 11: Commit**

```bash
git add apps/web/package.json apps/web/tailwind.config.ts apps/web/postcss.config.js apps/web/components.json apps/web/tsconfig.json apps/web/vite.config.ts apps/web/src/styles.css apps/web/src/lib/utils.ts apps/web/src/components pnpm-lock.yaml
git commit -m "chore(web): Tailwind(v3)+DESIGN.md 主题、shadcn 基础组件、@ 别名

Co-Authored-By: Claude Opus 4.8 <noreply@anthropic.com>"
```

---

## Task 8: 路由与数据层 — Router + Query + api 客户端 + 认证守卫

**Files:**
- Create: `apps/web/src/lib/api.ts`
- Create: `apps/web/src/features/auth/useAuth.ts`
- Create: `apps/web/src/routes/RequireAuthRoute.tsx`
- Modify: `apps/web/src/main.tsx`（QueryClientProvider + RouterProvider）
- Modify/Delete: `apps/web/src/App.tsx`（移除 M0 health 页）

**Interfaces:**
- Consumes: `MeResponse`/`UserPublic`/`RegisterInput`/`LoginInput`(shared)、`@tanstack/react-query`、`react-router-dom`
- Produces:
  - `api`：`api.get<T>(path)` / `api.post<T>(path, body)` / `api.patch` / `api.del`，全部 `credentials: "include"`，非 2xx 抛 `ApiError{ status, code }`
  - `useMe()`→`UseQueryResult<MeResponse>`；`useLogin()`/`useRegister()`/`useLogout()` mutations（成功后 `invalidateQueries(['me'])`）
  - `RequireAuthRoute`：`useMe` 加载中显示占位，未登录 `<Navigate to="/login">`，已登录渲染 `<Outlet/>`
  - 路由树：`/login`、`/register` 公开；`/`（AppShell）与 `/members/:memberId` 受 `RequireAuthRoute` 保护

- [ ] **Step 1: 写 `apps/web/src/lib/api.ts`**

```ts
export class ApiError extends Error {
  constructor(public status: number, public code: string) {
    super(`API ${status} ${code}`);
  }
}

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(path, {
    method,
    credentials: "include", // 同域 httpOnly Cookie 随请求带上
    headers: body !== undefined ? { "content-type": "application/json" } : undefined,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) {
    let code = `HTTP_${res.status}`;
    try {
      const j = (await res.json()) as { error?: string };
      if (j.error) code = j.error;
    } catch {
      /* 非 JSON 错误体，用默认 code */
    }
    throw new ApiError(res.status, code);
  }
  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}

export const api = {
  get: <T>(path: string) => request<T>("GET", path),
  post: <T>(path: string, body?: unknown) => request<T>("POST", path, body),
  patch: <T>(path: string, body?: unknown) => request<T>("PATCH", path, body),
  del: <T>(path: string) => request<T>("DELETE", path),
};
```

- [ ] **Step 2: 写 `apps/web/src/features/auth/useAuth.ts`**

```ts
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { MeResponse, LoginInput, RegisterInput } from "@medory/shared";
import { api, ApiError } from "@/lib/api";

export function useMe() {
  return useQuery<MeResponse | null>({
    queryKey: ["me"],
    queryFn: async () => {
      try {
        return await api.get<MeResponse>("/api/auth/me");
      } catch (e) {
        if (e instanceof ApiError && e.status === 401) return null; // 未登录不是错误
        throw e;
      }
    },
    retry: false,
    staleTime: 60_000,
  });
}

export function useLogin() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: LoginInput) => api.post<MeResponse>("/api/auth/login", input),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["me"] }),
  });
}

export function useRegister() {
  const qc = useQueryClient();
  // 注册不自动建会话；成功后前端立即用同凭据登录（见 RegisterPage）
  return useMutation({
    mutationFn: (input: RegisterInput) => api.post<MeResponse>("/api/auth/register", input),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["me"] }),
  });
}

export function useLogout() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => api.post("/api/auth/logout"),
    onSuccess: () => qc.setQueryData(["me"], null),
  });
}
```

- [ ] **Step 3: 写 `apps/web/src/routes/RequireAuthRoute.tsx`**

```tsx
import { Navigate, Outlet } from "react-router-dom";
import { useMe } from "@/features/auth/useAuth";

export function RequireAuthRoute() {
  const { data, isLoading } = useMe();
  if (isLoading) {
    return <div className="grid min-h-screen place-items-center text-ink-soft">加载中…</div>;
  }
  if (!data) return <Navigate to="/login" replace />;
  return <Outlet />;
}
```

- [ ] **Step 4: 改 `apps/web/src/main.tsx`（Provider + Router）**

```tsx
import React from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createBrowserRouter, RouterProvider, Navigate } from "react-router-dom";
import "./styles.css";
import { RequireAuthRoute } from "./routes/RequireAuthRoute";
import { AppShell } from "./routes/AppShell";
import { MemberView } from "./routes/MemberView";
import { LoginPage } from "./features/auth/LoginPage";
import { RegisterPage } from "./features/auth/RegisterPage";

const queryClient = new QueryClient();

const router = createBrowserRouter([
  { path: "/login", element: <LoginPage /> },
  { path: "/register", element: <RegisterPage /> },
  {
    element: <RequireAuthRoute />,
    children: [
      {
        path: "/",
        element: <AppShell />,
        children: [{ path: "members/:memberId", element: <MemberView /> }],
      },
    ],
  },
  { path: "*", element: <Navigate to="/" replace /> },
]);

createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>
  </React.StrictMode>
);
```

- [ ] **Step 5: 删除 M0 的 `apps/web/src/App.tsx`**

health 占位页已完成使命，路由改由 `main.tsx` 装配。删除文件：
```bash
git rm apps/web/src/App.tsx
```
（`main.tsx` 已不再 import `./App`。）

> 此步后 `LoginPage`/`RegisterPage`/`AppShell`/`MemberView` 尚未创建，typecheck 会失败——由 Task 9/10 补齐。故本任务 Step 6 只提交，不单独 typecheck；连续执行到 Task 10 后再整体 verify。若采用 subagent 分任务执行，将 Task 8–11 视为一个前端连续段。

- [ ] **Step 6: Commit**

```bash
git add apps/web/src/lib/api.ts apps/web/src/features/auth/useAuth.ts apps/web/src/routes/RequireAuthRoute.tsx apps/web/src/main.tsx
git rm --cached apps/web/src/App.tsx 2>/dev/null || true
git commit -m "feat(web): Router+TanStack Query+api 客户端与认证守卫

Co-Authored-By: Claude Opus 4.8 <noreply@anthropic.com>"
```

---

## Task 9: 登录页与注册页

**Files:**
- Create: `apps/web/src/features/auth/LoginPage.tsx`
- Create: `apps/web/src/features/auth/RegisterPage.tsx`

**Interfaces:**
- Consumes: `useLogin`/`useRegister`/`useMe`(Task 8)、shadcn `button`/`input`/`label`(Task 7)、`ApiError`(Task 8)、`react-router-dom`
- Produces: `LoginPage`/`RegisterPage` 组件（供 main.tsx 路由）。已登录时重定向到 `/`。

- [ ] **Step 1: 写 `apps/web/src/features/auth/LoginPage.tsx`**

```tsx
import { useState, type FormEvent } from "react";
import { Link, Navigate, useNavigate } from "react-router-dom";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ApiError } from "@/lib/api";
import { useLogin, useMe } from "./useAuth";

export function LoginPage() {
  const { data: me } = useMe();
  const login = useLogin();
  const navigate = useNavigate();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);

  if (me) return <Navigate to="/" replace />;

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    try {
      await login.mutateAsync({ email, password });
      navigate("/");
    } catch (err) {
      setError(err instanceof ApiError && err.status === 401 ? "邮箱或密码错误" : "登录失败，请重试");
    }
  }

  return (
    <div className="grid min-h-screen place-items-center bg-canvas px-4">
      <div className="w-full max-w-sm rounded-card bg-card p-8 shadow-card">
        <h1 className="mb-1 text-2xl font-bold text-brand">Medory</h1>
        <p className="mb-6 text-sm text-ink-soft">登录你的家庭健康档案</p>
        <form onSubmit={onSubmit} className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="email">邮箱</Label>
            <Input id="email" type="email" autoComplete="email" required value={email}
              onChange={(e) => setEmail(e.target.value)} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="password">密码</Label>
            <Input id="password" type="password" autoComplete="current-password" required value={password}
              onChange={(e) => setPassword(e.target.value)} />
          </div>
          {error && <p className="text-sm text-danger">{error}</p>}
          <Button type="submit" disabled={login.isPending}
            className="w-full rounded-pill bg-accent text-white hover:bg-accent/90 active:scale-95">
            {login.isPending ? "登录中…" : "登录"}
          </Button>
        </form>
        <p className="mt-4 text-center text-sm text-ink-soft">
          还没有账号？<Link to="/register" className="text-accent underline">注册</Link>
        </p>
      </div>
    </div>
  );
}
```

- [ ] **Step 2: 写 `apps/web/src/features/auth/RegisterPage.tsx`**

```tsx
import { useState, type FormEvent } from "react";
import { Link, Navigate, useNavigate } from "react-router-dom";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ApiError } from "@/lib/api";
import { useLogin, useRegister, useMe } from "./useAuth";

export function RegisterPage() {
  const { data: me } = useMe();
  const register = useRegister();
  const login = useLogin();
  const navigate = useNavigate();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);

  if (me) return <Navigate to="/" replace />;

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    if (password.length < 8) {
      setError("密码至少 8 位");
      return;
    }
    try {
      await register.mutateAsync({ email, password });
      // 注册与登录分离：成功后立即登录建会话
      await login.mutateAsync({ email, password });
      navigate("/");
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) setError("该邮箱已注册");
      else setError("注册失败，请重试");
    }
  }

  const pending = register.isPending || login.isPending;

  return (
    <div className="grid min-h-screen place-items-center bg-canvas px-4">
      <div className="w-full max-w-sm rounded-card bg-card p-8 shadow-card">
        <h1 className="mb-1 text-2xl font-bold text-brand">创建账号</h1>
        <p className="mb-6 text-sm text-ink-soft">开始管理家庭健康档案</p>
        <form onSubmit={onSubmit} className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="email">邮箱</Label>
            <Input id="email" type="email" autoComplete="email" required value={email}
              onChange={(e) => setEmail(e.target.value)} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="password">密码（至少 8 位）</Label>
            <Input id="password" type="password" autoComplete="new-password" required value={password}
              onChange={(e) => setPassword(e.target.value)} />
          </div>
          {error && <p className="text-sm text-danger">{error}</p>}
          <Button type="submit" disabled={pending}
            className="w-full rounded-pill bg-accent text-white hover:bg-accent/90 active:scale-95">
            {pending ? "创建中…" : "注册并登录"}
          </Button>
        </form>
        <p className="mt-4 text-center text-sm text-ink-soft">
          已有账号？<Link to="/login" className="text-accent underline">登录</Link>
        </p>
      </div>
    </div>
  );
}
```

- [ ] **Step 3: Commit**（typecheck 待 Task 10 外壳补齐后统一跑）

```bash
git add apps/web/src/features/auth/LoginPage.tsx apps/web/src/features/auth/RegisterPage.tsx
git commit -m "feat(web): 登录页与注册页（DESIGN.md 风格）

Co-Authored-By: Claude Opus 4.8 <noreply@anthropic.com>"
```

---
<!--M1_CONT_4-->

## Task 10: 成员数据层 + 两栏应用外壳

**Files:**
- Create: `apps/web/src/features/members/useMembers.ts`
- Create: `apps/web/src/features/members/MemberTree.tsx`
- Create: `apps/web/src/routes/EmptyState.tsx`
- Create: `apps/web/src/routes/AppShell.tsx`

**Interfaces:**
- Consumes: `MemberSummary`/`CreateMemberInput`(shared)、`api`(Task 8)、`useLogout`/`useMe`(Task 8)、`react-router-dom`、lucide 图标
- Produces:
  - `useMembers()`→`UseQueryResult<MemberSummary[]>`；`useCreateMember()`/`useUpdateMember()`/`useDeleteMember()`（成功 invalidate `['members']`）
  - `MemberTree`：左栏档案列表（选中高亮，点击导航 `/members/:id`）
  - `EmptyState`：无档案时右侧 logo + 功能亮点 + 「创建第一个档案」CTA
  - `AppShell`：可收起左栏（house 深色带）+ 顶部品牌 + 用户底栏(邮箱+登出) + `<Outlet/>`；无选中档案且有档案时提示选择，无档案时渲染 EmptyState

- [ ] **Step 1: 写 `apps/web/src/features/members/useMembers.ts`**

```ts
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { MemberSummary, MemberDetail, CreateMemberInput, UpdateMemberInput } from "@medory/shared";
import { api } from "@/lib/api";

export function useMembers() {
  return useQuery<MemberSummary[]>({
    queryKey: ["members"],
    queryFn: () => api.get<MemberSummary[]>("/api/members"),
  });
}

export function useCreateMember() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: CreateMemberInput) => api.post<MemberSummary>("/api/members", input),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["members"] }),
  });
}

export function useUpdateMember(memberId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: UpdateMemberInput) => api.patch<MemberDetail>(`/api/members/${memberId}`, input),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["members"] });
      qc.invalidateQueries({ queryKey: ["member", memberId] });
    },
  });
}

export function useDeleteMember() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (memberId: string) => api.del(`/api/members/${memberId}`),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["members"] }),
  });
}

export function useMember(memberId: string | undefined) {
  return useQuery<MemberDetail>({
    queryKey: ["member", memberId],
    queryFn: () => api.get<MemberDetail>(`/api/members/${memberId}`),
    enabled: !!memberId,
  });
}
```

- [ ] **Step 2: 写 `apps/web/src/features/members/MemberTree.tsx`**

```tsx
import { NavLink } from "react-router-dom";
import { User } from "lucide-react";
import type { MemberSummary } from "@medory/shared";
import { cn } from "@/lib/utils";

export function MemberTree({ members }: { members: MemberSummary[] }) {
  return (
    <nav className="space-y-1">
      {members.map((m) => (
        <NavLink
          key={m.id}
          to={`/members/${m.id}`}
          className={({ isActive }) =>
            cn(
              "flex items-center gap-2 rounded-lg px-3 py-2 text-sm text-white/80 transition-colors hover:bg-white/10",
              isActive && "bg-white/15 text-white"
            )
          }
        >
          <User className="h-4 w-4 shrink-0" />
          <span className="truncate">{m.name}</span>
        </NavLink>
      ))}
    </nav>
  );
}
```

- [ ] **Step 3: 写 `apps/web/src/routes/EmptyState.tsx`**

```tsx
import { FileText, MessagesSquare, ShieldCheck } from "lucide-react";

const FEATURES = [
  { icon: FileText, title: "集中建档", desc: "为每位家人建立独立健康档案，资料井井有条。" },
  { icon: MessagesSquare, title: "AI 咨询", desc: "结合该成员的资料，给出有引用、可溯源的回答。" },
  { icon: ShieldCheck, title: "严格隔离", desc: "档案之间数据互不可见，隐私是第一性约束。" },
];

export function EmptyState({ onCreate }: { onCreate: () => void }) {
  return (
    <div className="grid h-full place-items-center px-6 py-16">
      <div className="max-w-lg text-center">
        <h1 className="text-3xl font-bold text-brand">Medory</h1>
        <p className="mt-2 text-ink-soft">家庭健康档案与 AI 医疗咨询</p>
        <div className="mt-10 grid gap-4 text-left sm:grid-cols-3">
          {FEATURES.map((f) => (
            <div key={f.title} className="rounded-card bg-card p-4 shadow-card">
              <f.icon className="h-6 w-6 text-accent" />
              <h3 className="mt-3 font-semibold text-ink">{f.title}</h3>
              <p className="mt-1 text-sm text-ink-soft">{f.desc}</p>
            </div>
          ))}
        </div>
        <button
          onClick={onCreate}
          className="mt-10 rounded-pill bg-accent px-6 py-3 font-medium text-white transition-transform hover:bg-accent/90 active:scale-95"
        >
          创建第一个档案
        </button>
      </div>
    </div>
  );
}
```

- [ ] **Step 4: 写 `apps/web/src/routes/AppShell.tsx`**

```tsx
import { useState } from "react";
import { Outlet, useParams } from "react-router-dom";
import { PanelLeftClose, PanelLeft, Plus, LogOut } from "lucide-react";
import { cn } from "@/lib/utils";
import { useMe, useLogout } from "@/features/auth/useAuth";
import { useMembers } from "@/features/members/useMembers";
import { MemberTree } from "@/features/members/MemberTree";
import { EmptyState } from "./EmptyState";
import { CreateMemberDialog } from "@/features/members/CreateMemberDialog";

export function AppShell() {
  const { data: me } = useMe();
  const logout = useLogout();
  const { data: members = [], isLoading } = useMembers();
  const { memberId } = useParams();
  const [collapsed, setCollapsed] = useState(false);
  const [createOpen, setCreateOpen] = useState(false);

  return (
    <div className="flex min-h-screen bg-canvas">
      {/* 左栏：House Green 深色带，可收起 */}
      <aside
        className={cn(
          "flex flex-col bg-house text-white transition-all duration-200",
          collapsed ? "w-14" : "w-64"
        )}
      >
        <div className="flex items-center justify-between px-3 py-4">
          {!collapsed && <span className="text-lg font-bold">Medory</span>}
          <button
            onClick={() => setCollapsed((v) => !v)}
            className="rounded-md p-1.5 text-white/70 hover:bg-white/10"
            aria-label={collapsed ? "展开侧栏" : "收起侧栏"}
          >
            {collapsed ? <PanelLeft className="h-5 w-5" /> : <PanelLeftClose className="h-5 w-5" />}
          </button>
        </div>

        {!collapsed && (
          <>
            <div className="px-3 pb-2">
              <button
                onClick={() => setCreateOpen(true)}
                className="flex w-full items-center gap-2 rounded-lg bg-white/10 px-3 py-2 text-sm hover:bg-white/15"
              >
                <Plus className="h-4 w-4" /> 新建档案
              </button>
            </div>
            <div className="flex-1 overflow-y-auto px-2">
              {isLoading ? (
                <p className="px-3 py-2 text-sm text-white/50">加载中…</p>
              ) : (
                <MemberTree members={members} />
              )}
            </div>
          </>
        )}

        {!collapsed && (
          <div className="border-t border-white/10 px-3 py-3">
            <div className="mb-2 truncate text-xs text-white/60">{me?.user.email}</div>
            <button
              onClick={() => logout.mutate()}
              className="flex items-center gap-2 text-sm text-white/80 hover:text-white"
            >
              <LogOut className="h-4 w-4" /> 退出登录
            </button>
          </div>
        )}
      </aside>

      {/* 右栏：内容区 */}
      <main className="flex-1 overflow-y-auto">
        {members.length === 0 && !isLoading ? (
          <EmptyState onCreate={() => setCreateOpen(true)} />
        ) : memberId ? (
          <Outlet />
        ) : (
          <div className="grid h-full place-items-center text-ink-soft">从左侧选择一个档案</div>
        )}
      </main>

      <CreateMemberDialog open={createOpen} onOpenChange={setCreateOpen} />
    </div>
  );
}
```

- [ ] **Step 5: Commit**（typecheck 待 Task 11 的 `CreateMemberDialog`/`MemberView` 补齐）

```bash
git add apps/web/src/features/members/useMembers.ts apps/web/src/features/members/MemberTree.tsx apps/web/src/routes/EmptyState.tsx apps/web/src/routes/AppShell.tsx
git commit -m "feat(web): 成员数据层与可收起两栏应用外壳

Co-Authored-By: Claude Opus 4.8 <noreply@anthropic.com>"
```

---

## Task 11: 创建档案弹窗 + 成员内容区

**Files:**
- Create: `apps/web/src/features/members/CreateMemberDialog.tsx`
- Create: `apps/web/src/routes/MemberView.tsx`

**Interfaces:**
- Consumes: `useCreateMember`/`useMember`(Task 10)、`CreateMemberInput`(shared)、shadcn `dialog`/`button`/`input`/`label`(Task 7)、`useNavigate`
- Produces:
  - `CreateMemberDialog`：受控弹窗（`open`/`onOpenChange`），含规格 8.5 全部画像字段（名称必填，其余可选：性别/出生日期/身高/体重/血型/慢病/过敏/长期用药）→创建成功后关闭并导航到新档案。数组字段（慢病/过敏/用药）用逗号分隔输入，提交时切分为数组。
  - `MemberView`：读 `:memberId`，展示档案画像卡（M1 展示基础字段；文档/会话计数显示 0 与"即将上线"占位）；加载/错误态

- [ ] **Step 1: 写 `apps/web/src/features/members/CreateMemberDialog.tsx`**

```tsx
import { useState, type FormEvent } from "react";
import { useNavigate } from "react-router-dom";
import type { CreateMemberInput } from "@medory/shared";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useCreateMember } from "./useMembers";

// 逗号/顿号分隔字符串 → string[]（去空白、去空项）
function splitList(s: string): string[] {
  return s
    .split(/[,，、]/)
    .map((x) => x.trim())
    .filter(Boolean);
}

const GENDERS = [
  { value: "", label: "未填写" },
  { value: "male", label: "男" },
  { value: "female", label: "女" },
  { value: "other", label: "其他" },
] as const;
const BLOOD_TYPES = ["", "A", "B", "AB", "O"] as const;

export function CreateMemberDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
}) {
  const create = useCreateMember();
  const navigate = useNavigate();
  const [name, setName] = useState("");
  const [gender, setGender] = useState("");
  const [birthDate, setBirthDate] = useState("");
  const [heightCm, setHeightCm] = useState("");
  const [weightKg, setWeightKg] = useState("");
  const [bloodType, setBloodType] = useState("");
  const [chronic, setChronic] = useState("");
  const [allergies, setAllergies] = useState("");
  const [meds, setMeds] = useState("");
  const [error, setError] = useState<string | null>(null);

  function reset() {
    setName(""); setGender(""); setBirthDate(""); setHeightCm(""); setWeightKg("");
    setBloodType(""); setChronic(""); setAllergies(""); setMeds(""); setError(null);
  }

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    if (!name.trim()) {
      setError("请填写档案名称");
      return;
    }
    // 只把填了的字段放进 payload（空串/未填不传，交给后端可选校验）
    const input: CreateMemberInput = { name: name.trim() };
    if (gender) input.gender = gender as CreateMemberInput["gender"];
    if (birthDate) input.birth_date = birthDate;
    if (heightCm) input.height_cm = Number(heightCm);
    if (weightKg) input.weight_kg = Number(weightKg);
    if (bloodType) input.blood_type = bloodType as CreateMemberInput["blood_type"];
    if (chronic.trim()) input.chronic_conditions = splitList(chronic);
    if (allergies.trim()) input.allergies = splitList(allergies);
    if (meds.trim()) input.long_term_meds = splitList(meds);

    try {
      const member = await create.mutateAsync(input);
      reset();
      onOpenChange(false);
      navigate(`/members/${member.id}`);
    } catch {
      setError("创建失败，请重试");
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[85vh] overflow-y-auto rounded-card sm:max-w-lg">
        <DialogHeader>
          <DialogTitle className="text-brand">新建健康档案</DialogTitle>
        </DialogHeader>
        <form onSubmit={onSubmit} className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="m-name">档案名称 *</Label>
            <Input id="m-name" placeholder="例如：妈妈-李楠" value={name}
              onChange={(e) => setName(e.target.value)} autoFocus />
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label htmlFor="m-gender">性别</Label>
              <select id="m-gender" value={gender} onChange={(e) => setGender(e.target.value)}
                className="h-9 w-full rounded-md border border-black/15 bg-white px-3 text-sm">
                {GENDERS.map((g) => <option key={g.value} value={g.value}>{g.label}</option>)}
              </select>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="m-birth">出生日期</Label>
              <Input id="m-birth" type="date" value={birthDate}
                onChange={(e) => setBirthDate(e.target.value)} />
            </div>
          </div>

          <div className="grid grid-cols-3 gap-3">
            <div className="space-y-1.5">
              <Label htmlFor="m-height">身高(cm)</Label>
              <Input id="m-height" type="number" inputMode="decimal" value={heightCm}
                onChange={(e) => setHeightCm(e.target.value)} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="m-weight">体重(kg)</Label>
              <Input id="m-weight" type="number" inputMode="decimal" value={weightKg}
                onChange={(e) => setWeightKg(e.target.value)} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="m-blood">血型</Label>
              <select id="m-blood" value={bloodType} onChange={(e) => setBloodType(e.target.value)}
                className="h-9 w-full rounded-md border border-black/15 bg-white px-3 text-sm">
                {BLOOD_TYPES.map((b) => <option key={b} value={b}>{b || "未填写"}</option>)}
              </select>
            </div>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="m-chronic">慢性病（逗号分隔）</Label>
            <Input id="m-chronic" placeholder="高血压, 2型糖尿病" value={chronic}
              onChange={(e) => setChronic(e.target.value)} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="m-allergy">过敏（逗号分隔）</Label>
            <Input id="m-allergy" placeholder="青霉素" value={allergies}
              onChange={(e) => setAllergies(e.target.value)} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="m-meds">长期用药（逗号分隔）</Label>
            <Input id="m-meds" placeholder="二甲双胍" value={meds}
              onChange={(e) => setMeds(e.target.value)} />
          </div>

          {error && <p className="text-sm text-danger">{error}</p>}
          <DialogFooter>
            <Button type="submit" disabled={create.isPending}
              className="rounded-pill bg-accent text-white hover:bg-accent/90 active:scale-95">
              {create.isPending ? "创建中…" : "创建"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
```

> 注：性别/血型用原生 `<select>`（DESIGN.md 风格描边），避免额外引入 shadcn select 组件；数组字段用逗号分隔文本框，符合 MVP 简洁原则。年龄由出生日期自动计算，不单独存储（规格 8.5）。

- [ ] **Step 2: 写 `apps/web/src/routes/MemberView.tsx`**

```tsx
import { useParams } from "react-router-dom";
import { useMember } from "@/features/members/useMembers";

export function MemberView() {
  const { memberId } = useParams();
  const { data: member, isLoading, isError } = useMember(memberId);

  if (isLoading) return <div className="grid h-full place-items-center text-ink-soft">加载档案…</div>;
  if (isError || !member)
    return <div className="grid h-full place-items-center text-danger">档案不存在或无权访问</div>;

  return (
    <div className="mx-auto max-w-3xl px-8 py-10">
      <h1 className="text-2xl font-bold text-ink">{member.name}</h1>
      <div className="mt-6 grid gap-4 sm:grid-cols-2">
        <InfoCard label="性别" value={genderLabel(member.gender)} />
        <InfoCard label="出生日期" value={member.birth_date ?? "—"} />
        <InfoCard label="身高" value={member.height_cm ? `${member.height_cm} cm` : "—"} />
        <InfoCard label="体重" value={member.weight_kg ? `${member.weight_kg} kg` : "—"} />
        <InfoCard label="血型" value={member.blood_type ?? "—"} />
        <InfoCard label="慢性病" value={member.chronic_conditions.join("、") || "—"} />
      </div>

      {/* M2/M3 将在此接入资料上传与 AI 会话 */}
      <div className="mt-8 rounded-card border border-dashed border-black/10 bg-card/50 p-6 text-center text-sm text-ink-soft">
        资料上传与 AI 咨询即将上线（M2 / M3）
      </div>
    </div>
  );
}

function InfoCard({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-card bg-card p-4 shadow-card">
      <div className="text-xs text-ink-soft">{label}</div>
      <div className="mt-1 text-ink">{value}</div>
    </div>
  );
}

function genderLabel(g: string | null): string {
  return g === "male" ? "男" : g === "female" ? "女" : g === "other" ? "其他" : "—";
}
```

- [ ] **Step 3: 前端整体类型检查 + 构建**

Run:
```bash
pnpm --filter @medory/web typecheck && pnpm build:web
```
Expected: typecheck 无错误；`apps/web/dist` 构建成功。

- [ ] **Step 4: 本地联调（人工现场验收）**

Run（两个终端，或后台起）：
```bash
pnpm dev:api   # :8787（首次需先 pnpm --filter @medory/api exec wrangler d1 migrations apply medory --local）
pnpm dev:web   # :5173
```
用 chrome-devtools 打开 `http://localhost:5173`，验收：
- 未登录访问 `/` → 跳 `/login`
- 注册新账号 → 自动登录 → 落到空态（logo + 3 功能卡）
- 新建档案 → 弹窗创建 → 左栏出现、右侧显示画像卡
- 退出登录 → 回 `/login`
- （隔离现场核验）注册第二账号，看不到第一账号的档案

- [ ] **Step 5: Commit**

```bash
git add apps/web/src/features/members/CreateMemberDialog.tsx apps/web/src/routes/MemberView.tsx
git commit -m "feat(web): 创建档案弹窗与成员内容区

Co-Authored-By: Claude Opus 4.8 <noreply@anthropic.com>"
```

---

## Task 12: Workers Static Assets 同域配置与部署验证

**Files:**
- Modify: `apps/api/wrangler.toml`（加 `[assets]`）
- Modify: 根 `package.json`（加 `deploy` 便捷脚本，可选）
- Modify: `CLAUDE.md`（更新部署段：收敛为单 Worker 同域）

**Interfaces:**
- Consumes: `apps/web/dist`（Task 11 构建产物）、M0 已部署的 `medory-api` Worker 与远程 D1
- Produces: 单个 Worker 同域托管前端 + `/api/*`；生产部署链路 `build:web → wrangler deploy`

> **同域机制（已确认偏差）**：用 Workers Static Assets 取代规格字面的「Pages 托管前端」。单 Worker 用 `[assets]` 托管 SPA，非 `/api` 路由回退 `index.html`；`/api/*` 由 Hono 处理。理由：无自定义域名时 Pages 与 Worker 跨子域会使 httpOnly Cookie 失效，阻断认证。将来买域名直接在该 Worker「Add Custom Domain」，零架构改动。详见记忆 `same-origin-workers-static-assets`。

- [ ] **Step 1: 改 `apps/api/wrangler.toml` 加 `[assets]`**

在现有配置基础上追加（保留 M0 的 `name`/`main`/`compatibility_date`/`compatibility_flags`/`[[d1_databases]]`）：

```toml
# 前端构建产物由同一 Worker 托管，实现同域（规格 6 节意图）。
# run_worker_first：/api/* 先进 Worker（Hono 路由）；其余路径走静态资源，
# 未命中时回退 index.html（SPA 客户端路由）。
[assets]
directory = "../web/dist"
binding = "ASSETS"
not_found_handling = "single-page-application"
run_worker_first = ["/api/*"]
```

> 校对：`run_worker_first` 与 `not_found_handling` 为当前 wrangler v4 的 assets 字段。执行 Step 时若 `wrangler deploy` 报字段不识别，用 `pnpm --filter @medory/api exec wrangler --version` 确认版本，并参照 `wrangler` skill / Cloudflare 文档校正字段名（勿臆造）。

- [ ] **Step 2: 确认 Worker 入口对非 API 请求放行给静态资源**

`apps/api/src/index.ts` 当前所有路由都在 `/api/*` 下。启用 `run_worker_first = ["/api/*"]` 后，非 `/api` 请求根本不进 Worker，由 assets 直接处理，故**无需**在 Hono 里加静态兜底。确认 `index.ts` 没有 catch-all 路由拦截根路径即可（M0 现状满足）。

- [ ] **Step 3: 构建前端**

Run: `pnpm build:web`
Expected: `apps/web/dist` 最新。

- [ ] **Step 4: 写远程 Secret（需要你在场）**

Run:
```bash
cd apps/api && pnpm exec wrangler secret put JWT_SECRET
```
交互输入一个强随机值（如 `openssl rand -base64 32` 的输出）。此值仅存 Cloudflare，不入 git。

- [ ] **Step 5: 应用远程迁移**

Run:
```bash
cd apps/api && pnpm exec wrangler d1 migrations apply medory --remote
```
Expected: `0002_users_members.sql` 应用到远程 D1。

- [ ] **Step 6: 部署单 Worker（前端 + API 同域）**

Run:
```bash
cd apps/api && pnpm exec wrangler deploy
```
Expected: 部署成功，输出 `medory-api.<subdomain>.workers.dev`。

- [ ] **Step 7: 线上验收**

```bash
# 1) 前端可访问（返回 index.html）
curl -sI https://medory-api.yaobowen120.workers.dev/ | head -n1   # 期望 200
# 2) 健康检查仍返回远程 D1 时间戳
curl -s https://medory-api.yaobowen120.workers.dev/api/health      # 期望 {"status":"ok",...}
```
浏览器打开根域名，走一遍注册→登录→建档→登出，确认**同域 Cookie 生效**（登录后刷新仍在登录态）。这是 M1 相对 M0 的关键升级：Cookie 不再跨域丢失。

> 注：M0 部署的 Worker 子域为 `medory-api.yaobowen120.workers.dev`（如账号 subdomain 有变，以 `wrangler deploy` 实际输出为准）。沙盒环境 curl 出站可能被拦，届时用 chrome-devtools 在浏览器验证（M0 已验证此法可行）。

- [ ] **Step 8: 更新 `CLAUDE.md` 部署段**

把「部署」小节里 M0 的 Worker + 经典 Pages 两步部署，替换为单 Worker 同域说明：

```bash
pnpm build:web                                          # 构建前端到 apps/web/dist
cd apps/api && wrangler deploy                          # 单 Worker 同域托管前端 + /api/*
wrangler d1 migrations apply medory --remote            # 应用远程迁移
```
并在「范围偏差」里补一条：M1 起同域部署采用 Workers Static Assets（单 Worker），非 Pages（见记忆 same-origin-workers-static-assets）。

- [ ] **Step 9: 全量 verify**

Run: `pnpm run verify`
Expected: 三包 typecheck + api 全测试（含 isolation）全绿。

- [ ] **Step 10: Commit**

```bash
git add apps/api/wrangler.toml CLAUDE.md package.json
git commit -m "feat(deploy): Workers Static Assets 单 Worker 同域托管前端与 API

Co-Authored-By: Claude Opus 4.8 <noreply@anthropic.com>"
```

---

## 验收标准（M1 完成判据）

对齐规格 9.4 与 CLAUDE.md 里程碑表（隔离红线优先）：

1. **认证闭环**：能注册、登录、登出；登录态由 httpOnly Cookie 维持 7 天；刷新页面保持登录。
2. **成员 CRUD**：能创建/查看/编辑/删除档案；列表只显示当前用户的档案。
3. **隔离红线（不可回退）**：`apps/api/test/isolation.test.ts` 全绿并进 CI——用户 B 无法读/改/删用户 A 的档案（404），列表不跨用户泄露，伪造 body/query 的 memberId 无效，未登录端点一律 401。
4. **两栏外壳**：左栏可收起、显示档案树与用户底栏；无档案显示空态（logo + 功能亮点）；DESIGN.md 配色落地。
5. **同域部署**：单 Worker 线上托管前端与 `/api/*`，同域 Cookie 生效；`/api/health` 仍返回远程 D1 时间戳。
6. `pnpm run verify` 全绿。

## 不做（M1 明确排除，避免范围蔓延）

- 邮箱验证、找回密码、OAuth（架构预留，规格 6 节）。
- 文档上传、R2/Vectorize/Queues 绑定（M2）。
- 会话、检索、SSE（M3）。
- 成员画像的富编辑表单（M1 创建只需名称；详情展示只读画像卡，完整编辑表单可放 M4 打磨或按需提前）。
- 自定义域名绑定（等你购买域名后单独一步，Worker 侧零改动）。




