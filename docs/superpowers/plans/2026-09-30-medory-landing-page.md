# Medory 营销落地页 实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 给 Medory 增加滚轮步进式营销落地页（`/`），登录后进入现有产品页（`/app`）。

**Architecture:** 把现有产品外壳整棵子树从 `/` 迁到 `/app`（`/members/...` 前缀全部变为 `/app/members/...`），落地页占 `/`。落地页新增于 `apps/web/src/features/landing/`，纯 React 18 + Tailwind（`tailwindcss-animate`），不引入 GSAP、不新增构建期依赖。界面仿真全部自绘 HTML/CSS。

**Tech Stack:** React 18、react-router-dom v6、TanStack Query v5、Tailwind 3 + tailwindcss-animate、lucide-react、Vitest + jsdom + Testing Library。

**Spec:** [docs/superpowers/specs/2026-09-30-medory-landing-page-design.md](../../docs/superpowers/specs/2026-09-30-medory-landing-page-design.md)

## Global Constraints

- 视觉 token 严格取 `apps/web/tailwind.config.ts`：`bg-canvas`(#FBFBF9) / `bg-card`(白) / `text-brand`(#006241) / `text-accent`(#00754A) / `text-ink` / `text-ink-soft` / `rounded-card` / `rounded-pill` / `shadow-soft` / `shadow-lift`。不新增颜色 token，不引入渐变。
- 按钮一律 `rounded-pill` + `active:scale-95`；白底浅灰填充用 `bg-black/5`（canvas 近白后不再用 `bg-canvas` 做填充）。
- 落地页不走 AppShell / 侧栏；`h-screen overflow-hidden` 固定一屏。
- 轮播：原生 `onWheel` 方向判定 + 600ms 冷却锁；键盘 ArrowUp/Down、PageUp/PageDown 等价；圆点指示器可点击直达。切换用 `animate-in fade-in duration-300`（key=slide.id 强制重挂载）。不引 GSAP。
- 路由：`/` → LandingPage；`/app` → RequireAuthRoute + AppShell；`/login`、`/register` 登录成功落点改 `/app`；`*` → Navigate `/`；RequireAuthRoute 未登录仍跳 `/login`。
- 所有硬编码 `/members/...` 的 `to=`/`navigate(`/…)`/`useMatch` 全部补 `/app` 前缀（9 处源码 + 10 个测试文件，见 spec「联动改动」）。
- `pnpm --filter @medory/web typecheck` 与 `pnpm --filter @medory/web test` 必须全绿。

---

## 任务顺序总览

1. 路由改名（产品外壳 `/` → `/app`）+ 全部 `/members` 前缀同步（先做，把既有功能保住）
2. 落地页 5 个 mock 组件
3. `slides.ts` 数据驱动 + `LandingPage.tsx` 轮播骨架 + 品牌栏 + 圆点
4. 落地页单测 + 全量验证

---

### Task 1: 产品外壳迁到 `/app`，全部 `/members` 前缀同步

**Files:**
- Modify: `apps/web/src/main.tsx`
- Modify: `apps/web/src/features/auth/LoginPage.tsx`
- Modify: `apps/web/src/features/auth/RegisterPage.tsx`
- Modify: `apps/web/src/routes/AppShell.tsx`（useMatch、回首页 navigate、自动选中 navigate 三处）
- Modify: `apps/web/src/features/members/MemberRow.tsx`（2 处 useMatch + 2 处 to=）
- Modify: `apps/web/src/features/members/MemberFormDialog.tsx`（navigate）
- Modify: `apps/web/src/routes/MemberView.tsx`（to=）
- Modify: `apps/web/src/routes/MemberDocumentsView.tsx`（to=）
- Modify: `apps/web/src/features/chat/ConversationRow.tsx`（useMatch + to=）
- Modify: `apps/web/src/features/chat/NewConversationButton.tsx`（navigate）
- Modify: `apps/web/src/features/search/SearchPopover.tsx`（3 处 go）
- 测试：`AppShell.test.tsx`、`MemberView.test.tsx`、`MemberDocumentsView.test.tsx`、`ConversationView.test.tsx`、`MemberRow.test.tsx`、`MemberFormDialog.test.tsx`、`CollapsedMemberMenu.test.tsx`、`ConversationRow.test.tsx`、`NewConversationButton.test.tsx`、`SearchPopover.test.tsx`

**Interfaces:**
- Produces: 产品子树挂在 `/app` 下；子路由 URL 形如 `/app/members/:id[/documents|/conversations/:cid]`。落地页任务依赖此 URL 结构（进入产品跳 `/app`）。

- [ ] **Step 1: 改 `main.tsx` 路由树**

```tsx
const router = createBrowserRouter([
  { path: "/", element: <LandingPage /> },           // Task 3 才落地占位；本任务先留一个临时占位见下
  { path: "/login", element: <LoginPage /> },
  { path: "/register", element: <RegisterPage /> },
  {
    path: "/app",
    element: <RequireAuthRoute />,
    children: [
      { element: <AppShell />, index: true, children: [] },
      { path: "members/:memberId", element: <MemberView /> },
      { path: "members/:memberId/documents", element: <MemberDocumentsView /> },
      { path: "members/:memberId/conversations/:conversationId", element: <ConversationView /> },
    ],
  },
  { path: "*", element: <Navigate to="/" replace /> },
]);
```

> 注：本任务暂把 `/` 指向一个占位（可先临时用现有 AppShell 的 redirect 不动，见 Step 1a），避免 Task 1 单独跑时出现「/ 无路由」。实际更干净的做法：Task 1 与 Task 3 必须同 PR，落地页组件在 Task 3 创建。为让 Task 1 独立可验证，先把 `/` 指向 `Navigate to="/app"`（已登录用户无感，未登录会被 RequireAuthRoute 拦回 /login）。Task 3 完成后把 `/` 换回 `<LandingPage />`。

- [ ] **Step 1a: `main.tsx` 临时方案（Task 1 内）**

Task 1 阶段保持 `import { AppShell, MemberView, ... }` 不变，仅做：
- 把 AppShell 子树根 `path: "/"` 改成 `path: "/app"`，并在其下补 `index: true` 路由（指向 AppShell 本身，保证 `/app` 命中外壳）。
- `/` 先指 `{ path: "/", element: <Navigate to="/app" replace /> }`（占位，Task 3 替换为 LandingPage）。
- `*` 兜底保持 `Navigate to="/"`。

**main.tsx 改动后的精确形态（Task 1 提交时）：**

```tsx
import { AppShell } from "./routes/AppShell";
import { MemberView } from "./routes/MemberView";
import { MemberDocumentsView } from "./routes/MemberDocumentsView";
import { ConversationView } from "./routes/ConversationView";
import { RequireAuthRoute } from "./routes/RequireAuthRoute";
import { LoginPage } from "./features/auth/LoginPage";
import { RegisterPage } from "./features/auth/RegisterPage";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createRoot } from "react-dom/client";
import { createBrowserRouter, Navigate, RouterProvider } from "react-router-dom";
import "./styles.css";

const queryClient = new QueryClient();

const router = createBrowserRouter([
  { path: "/", element: <Navigate to="/app" replace /> }, // Task 3 换成 <LandingPage />
  { path: "/login", element: <LoginPage /> },
  { path: "/register", element: <RegisterPage /> },
  {
    path: "/app",
    element: <RequireAuthRoute />,
    children: [
      { index: true, element: <AppShell />, children: [] },
      { path: "members/:memberId", element: <MemberView /> },
      { path: "members/:memberId/documents", element: <MemberDocumentsView /> },
      { path: "members/:memberId/conversations/:conversationId", element: <ConversationView /> },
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

> 注意：AppShell 内部用 `<Outlet />` 渲染子路由（members/...），index 路由本身是 AppShell 的空壳状态。原 `/` 下 AppShell 是 layout + index 合一，迁到 `/app` 后保持同样的 layout 结构，children 相对路径不变（URL 前缀由父路由 `/app` 提供）。

- [ ] **Step 2: 登录/注册页改落点**

`LoginPage.tsx`、`RegisterPage.tsx`：所有 `to="/"`、`navigate("/")` → `to="/app"`、`navigate("/app")`。`/login`、`/register` 链接保持不变。

- [ ] **Step 3: AppShell 三处改**

`AppShell.tsx`：
- L45 `useMatch({ path: "/members/:memberId", end: false })` → `"/app/members/:memberId"`
- L68 `navigate(`/members/${firstMemberId}`, { replace: true })` → `/app/members/${firstMemberId}`
- L80 `if (deletedMemberId === memberId) navigate("/")` → `navigate("/app")`

- [ ] **Step 4: 其余 6 个源码文件统一加 `/app` 前缀**

- `MemberRow.tsx` L26/27 useMatch、L90/150 to=：`/members/` → `/app/members/`
- `MemberFormDialog.tsx` L83 navigate：同上
- `MemberView.tsx` L89 to=、`MemberDocumentsView.tsx` L36 to=：同上
- `ConversationRow.tsx` L75 useMatch、L156 to=：同上
- `NewConversationButton.tsx` L30 navigate：同上
- `SearchPopover.tsx` L138/157/174 `go(`/members/…)`：同上

统一手法：把出现的路径模板首段 `/members/` 换成 `/app/members/`（保留模板其余部分）。用 `grep -rn '"/members\|`/members\|'"'"'/members\|/members/' src --include='*.tsx' --include='*.ts' | grep -v '.test.tsx' | grep -v 'api/'` 复核无遗漏（排除 `/api/members` 这类 API 路径，不动）。

- [ ] **Step 5: 更新 10 个测试文件的 `initialEntries` / 路径断言**

把各测试里挂路由与断言的 `/members/...`、`/`（指产品外壳根）统一改：
- `initialEntries` 中作为「产品外壳下的成员路由」的 `/members/...` → `/app/members/...`。
- `MemoryRouter` 内挂 AppShell 子树的路由 `path="/"` → `path="/app"`（`AppShell.test.tsx` L143 `<Route path="/" element={<AppShell />}>` 改 `path="/app"`，其 initialEntries 默认值同步改 `/app`）。
- 路径断言 `pathText()).toBe("/")`（指回首页）→ `toBe("/app")`；`toBe("/members/...")` → `toBe("/app/members/...")`。
- 各组件测试（MemberRow/ConversationRow/NewConversationButton/MemberFormDialog/CollapsedMemberMenu/SearchPopover）里的 `initialEntries={["/members/..."]}` 与任何 `/members` 断言 → `/app/members/...`。

手法：每个文件先 `sed -i '' 's|/members/|/app/members/|g'` 不可盲替（会误伤 `/app/members` 已有或注释），改为**逐处手改** + `grep -n '/members' <file>` 复核。

- [ ] **Step 6: 跑 web 全量测试与类型检查**

Run: `pnpm --filter @medory/web test` 然后 `pnpm --filter @medory/web typecheck`
Expected: 全绿。若有残留 `/members` 断言红，按 grep 结果补齐。

- [ ] **Step 7: Commit**

```bash
git add apps/web/src
git commit -m "refactor(web): 产品外壳迁至 /app，落地页让出 /

Co-Authored-By: Claude Opus 5 <noreply@anthropic.com>"
```

---

### Task 2: 落地页 5 个界面仿真 mock（纯展示）

**Files（均 Create，目录 `apps/web/src/features/landing/mocks/`）:**
- `MembersMock.tsx`、`UploadsMock.tsx`、`TrendsMock.tsx`、`ChatMock.tsx`、`IsolationMock.tsx`

**Interfaces:**
- Produces: 5 个无 props 的展示组件（`export function XxxMock()`），Task 3 的 `slides.ts` 以组件引用形式挂入。
- Consumes: 仅 Tailwind token + lucide-react 图标。不读 query、不发请求。

每个组件约束：**纯静态 JSX**，数据写死（示例成员名「张伟 / 李娜 / 王小萌」、文件名、指标值等），尺寸固定（约 `w-[380px] h-[300px]` 左右，允许 `max-w-full` 兜底），白卡 `rounded-card shadow-soft` 外框 + 内部分区。配色只用既有 token。

- [ ] **Step 1: 实现 `MembersMock.tsx`**

```tsx
import { FolderHeart, FileText } from "lucide-react";

const MEMBERS = [
  { name: "张伟", docs: 12, active: true },
  { name: "李娜", docs: 7 },
  { name: "王小萌", docs: 3 },
];

export function MembersMock() {
  return (
    <div className="w-[380px] max-w-full rounded-card bg-card p-4 shadow-soft">
      <div className="mb-3 flex items-center gap-2 px-1 text-sm font-semibold text-brand">
        <FolderHeart className="h-4 w-4 text-accent" /> 家庭成员
      </div>
      <ul className="space-y-1">
        {MEMBERS.map((m) => (
          <li
            key={m.name}
            className={
              "flex items-center justify-between rounded-lg px-3 py-2.5 text-sm " +
              (m.active ? "bg-black/5 text-ink" : "text-ink-soft")
            }
          >
            <span className="flex items-center gap-2">
              <span className="flex h-7 w-7 items-center justify-center rounded-full bg-brand text-xs font-semibold text-white">
                {m.name.charAt(0)}
              </span>
              {m.name}
            </span>
            <span className="flex items-center gap-1 text-xs text-ink-soft">
              <FileText className="h-3.5 w-3.5" /> {m.docs} 份资料
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}
```

- [ ] **Step 2: 实现 `UploadsMock.tsx`**

```tsx
import { FileText, Check, Clock, AlertTriangle } from "lucide-react";

const CARDS = [
  { name: "2025体检报告.pdf", status: "done" as const },
  { name: "血常规_08月.png", status: "processing" as const },
  { name: "眼底照.heic", status: "partial" as const },
];

function Badge({ status }: { status: "done" | "processing" | "partial" }) {
  const map = {
    done: { icon: Check, label: "已完成", cls: "text-brand" },
    processing: { icon: Clock, label: "解析中", cls: "text-ink-soft" },
    partial: { icon: AlertTriangle, label: "部分解析", cls: "text-ink-soft" },
  }[status];
  const Icon = map.icon;
  return (
    <span className={"flex items-center gap-1 text-xs " + map.cls}>
      <Icon className="h-3.5 w-3.5" /> {map.label}
    </span>
  );
}

export function UploadsMock() {
  return (
    <div className="w-[380px] max-w-full rounded-card bg-card p-4 shadow-soft">
      <div className="mb-3 px-1 text-sm font-semibold text-brand">最近上传</div>
      <ul className="space-y-2">
        {CARDS.map((c) => (
          <li key={c.name} className="flex items-center justify-between rounded-lg bg-black/5 px-3 py-2.5">
            <span className="flex items-center gap-2 text-sm text-ink">
              <FileText className="h-4 w-4 text-accent" /> {c.name}
            </span>
            <Badge status={c.status} />
          </li>
        ))}
      </ul>
    </div>
  );
}
```

- [ ] **Step 3: 实现 `TrendsMock.tsx`（SVG 折线 + 异常条）**

```tsx
import { TrendingUp } from "lucide-react";

// 血糖（绿）与尿酸（深灰）两条示意折线；坐标仅示意，非真实数据
const GLUCOSE = "0,20 20,16 40,18 60,10 80,12 100,8";
const URIC = "0,26 20,24 40,22 60,20 80,18 100,16";

export function TrendsMock() {
  return (
    <div className="w-[380px] max-w-full rounded-card bg-card p-4 shadow-soft">
      <div className="mb-3 flex items-center justify-between px-1">
        <span className="text-sm font-semibold text-brand">指标趋势</span>
        <span className="text-xs text-ink-soft">近 6 次</span>
      </div>
      <svg viewBox="0 0 100 30" className="h-24 w-full" preserveAspectRatio="none">
        <polyline points={URIC} fill="none" stroke="rgba(0,0,0,0.28)" strokeWidth="1.5" />
        <polyline points={GLUCOSE} fill="none" stroke="#00754A" strokeWidth="1.5" />
      </svg>
      <div className="mt-1 flex gap-4 text-xs text-ink-soft">
        <span className="flex items-center gap-1"><span className="h-2 w-2 rounded-full" style={{ background: "#00754A" }} /> 血糖</span>
        <span className="flex items-center gap-1"><span className="h-2 w-2 rounded-full bg-ink-soft/40" /> 尿酸</span>
      </div>
      <div className="mt-3 flex items-center gap-2 rounded-lg bg-black/5 px-3 py-2 text-sm text-ink">
        <TrendingUp className="h-4 w-4 text-accent" />
        血尿酸 486 <span className="text-brand">↑ 偏高</span>
      </div>
    </div>
  );
}
```

- [ ] **Step 4: 实现 `ChatMock.tsx`（对话 + 引用卡）**

```tsx
import { MessageCircle, Quote } from "lucide-react";

export function ChatMock() {
  return (
    <div className="w-[380px] max-w-full rounded-card bg-card p-4 shadow-soft">
      <div className="mb-3 px-1 text-sm font-semibold text-brand">AI 咨询</div>
      <div className="space-y-3">
        <div className="ml-auto max-w-[80%] rounded-card rounded-tr-none bg-black/5 px-3 py-2 text-sm text-ink">
          我最近的血尿酸高吗？
        </div>
        <div className="max-w-[90%] rounded-card rounded-tl-none bg-card p-3 text-sm text-ink shadow-soft">
          你 8 月复查血尿酸 <strong>486</strong>，高于参考区间（&lt;420）…
          <div className="mt-2 flex items-start gap-2 rounded-lg bg-black/5 p-2 text-xs">
            <Quote className="mt-0.5 h-3.5 w-3.5 shrink-0 text-accent" />
            <div>
              <div className="font-semibold text-brand">2025体检报告.pdf</div>
              <div className="text-ink-soft">「血尿酸 486 µmol/L ↑」高亮第 2 页</div>
            </div>
          </div>
        </div>
      </div>
      <div className="mt-3 flex items-center gap-1 text-xs text-ink-soft">
        <MessageCircle className="h-3.5 w-3.5" /> 回答带引用、可溯源
      </div>
    </div>
  );
}
```

- [ ] **Step 5: 实现 `IsolationMock.tsx`（成员互不可见示意）**

```tsx
import { ShieldCheck, EyeOff } from "lucide-react";

export function IsolationMock() {
  return (
    <div className="w-[380px] max-w-full rounded-card bg-card p-4 shadow-soft">
      <div className="mb-3 px-1 text-sm font-semibold text-brand">成员隔离</div>
      <div className="grid grid-cols-2 gap-3">
        {[{ n: "张伟", d: "12 份" }, { n: "李娜", d: "7 份" }].map((p, i) => (
          <div key={p.n} className="rounded-lg bg-black/5 p-3 text-center">
            <div className="text-sm font-semibold text-ink">{p.n}</div>
            <div className="text-xs text-ink-soft">{p.d} 份</div>
            {i === 0 && (
              <div className="mt-2 flex items-center justify-center gap-1 text-xs text-brand">
                <EyeOff className="h-3.5 w-3.5" /> 看不到李娜
              </div>
            )}
          </div>
        ))}
      </div>
      <div className="mt-3 flex items-center gap-2 rounded-lg bg-black/5 px-3 py-2 text-sm text-ink">
        <ShieldCheck className="h-4 w-4 text-accent" /> 四道防线 · 严格成员隔离
      </div>
    </div>
  );
}
```

- [ ] **Step 6: typecheck 这三个任务里已创建的 mock**

Run: `pnpm --filter @medory/web typecheck`
Expected: 全绿（mock 无外部依赖，只验证 JSX/类型无误）。

- [ ] **Step 7: Commit**

```bash
git add apps/web/src/features/landing
git commit -m "feat(landing): 5 个功能点界面仿真 mock

Co-Authored-By: Claude Opus 5 <noreply@anthropic.com>"
```

---

### Task 3: `slides.ts` + `LandingPage.tsx` 轮播骨架 + 品牌栏 + 圆点

**Files:**
- Create: `apps/web/src/features/landing/slides.ts`
- Create: `apps/web/src/features/landing/LandingPage.tsx`
- Modify: `apps/web/src/main.tsx`（把 Task 1 的 `/` 占位 `Navigate to="/app"` 换成 `<LandingPage />`，并 import）

**Interfaces:**
- Consumes: 5 个 mock（Task 2）、[useMe](../../apps/web/src/features/auth/useAuth.ts)
- Produces: 默认导出 `LandingPage`；`slides.ts` 导出 `SLIDES: SlideDef[]`。

- [ ] **Step 1: 写 `slides.ts`**

```ts
import type { ComponentType } from "react";
import { MembersMock } from "./mocks/MembersMock";
import { UploadsMock } from "./mocks/UploadsMock";
import { TrendsMock } from "./mocks/TrendsMock";
import { ChatMock } from "./mocks/ChatMock";
import { IsolationMock } from "./mocks/IsolationMock";

export type SlideDef = {
  id: string;
  title: string;
  desc: string;
  Mock: ComponentType;
};

export const SLIDES: SlideDef[] = [
  {
    id: "members",
    title: "家庭多成员建档",
    desc: "为每位家人建立独立健康档案，成员之间互不可见，资料井井有条。",
    Mock: MembersMock,
  },
  {
    id: "upload",
    title: "上传医疗资料",
    desc: "PDF / 图片 / HEIC 直接上传，后台异步解析与索引，缩略图即时预览。",
    Mock: UploadsMock,
  },
  {
    id: "trends",
    title: "指标趋势与异常识别",
    desc: "自动识别偏高偏低指标，结合就诊时间还原趋势，异常一目了然。",
    Mock: TrendsMock,
  },
  {
    id: "chat",
    title: "AI 有引用可溯源问答",
    desc: "结合该成员资料问答，每个结论带原文引用，点开即可定位出处。",
    Mock: ChatMock,
  },
  {
    id: "isolation",
    title: "成员隔离与隐私安全",
    desc: "四道隔离防线贯穿路由、检索、模型、UI，宁可报错也不串档。",
    Mock: IsolationMock,
  },
];
```

- [ ] **Step 2: 写 `LandingPage.tsx`**

```tsx
import { useEffect, useRef, useState, type WheelEvent, type KeyboardEvent } from "react";
import { useNavigate } from "react-router-dom";
import { ArrowRight } from "lucide-react";
import { useMe } from "@/features/auth/useAuth";
import { SLIDES } from "./slides";

const WHEEL_COOLDOWN_MS = 600;

export function LandingPage() {
  const { data: me } = useMe();
  const navigate = useNavigate();
  const [index, setIndex] = useState(0);
  const lastWheel = useRef(0);

  const slide = SLIDES[index];

  function advance(dir: 1 | -1) {
    setIndex((i) => Math.min(SLIDES.length - 1, Math.max(0, i + dir)));
  }

  function onWheel(e: WheelEvent) {
    const now = Date.now();
    if (now - lastWheel.current < WHEEL_COOLDOWN_MS) return;
    if (Math.abs(e.deltaY) < 8) return; // 忽略触控板微小抖动与纯横向
    lastWheel.current = now;
    advance(e.deltaY > 0 ? 1 : -1);
  }

  function onKeyDown(e: KeyboardEvent) {
    if (e.key === "ArrowDown" || e.key === "PageDown") advance(1);
    if (e.key === "ArrowUp" || e.key === "PageUp") advance(-1);
  }

  useEffect(() => {
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  return (
    <div className="flex h-screen flex-col overflow-hidden bg-canvas" onWheel={onWheel}>
      {/* 品牌栏 */}
      <header className="flex shrink-0 items-center justify-between px-6 py-4 sm:px-10">
        <span className="text-lg font-bold text-brand">Medory</span>
        <button
          type="button"
          onClick={() => navigate(me ? "/app" : "/login")}
          className="flex items-center gap-2 rounded-pill bg-accent px-6 py-2.5 text-sm font-medium text-white transition-all hover:bg-accent/90 active:scale-95"
        >
          {me ? "进入产品" : "登录"}
          <ArrowRight className="h-4 w-4" />
        </button>
      </header>

      {/* 舞台：左文案 + 右（更大比例）仿真 */}
      <main className="flex min-h-0 flex-1 items-center justify-center px-6 sm:px-10">
        <div key={slide.id} className="flex w-full max-w-5xl flex-col items-center gap-8 animate-in fade-in duration-300 md:flex-row md:gap-16">
          <div className="max-w-sm text-center md:text-left">
            <p className="text-sm font-medium text-ink-soft">{`0${index + 1} / 0${SLIDES.length}`}</p>
            <h2 className="mt-2 text-2xl font-bold text-brand sm:text-3xl">{slide.title}</h2>
            <p className="mt-3 text-sm leading-6 text-ink-soft">{slide.desc}</p>
          </div>
          <div className="flex flex-1 justify-center">
            <slide.Mock />
          </div>
        </div>
      </main>

      {/* 圆点指示器 */}
      <footer className="flex shrink-0 items-center justify-center gap-3 px-6 py-5">
        {SLIDES.map((s, i) => (
          <button
            key={s.id}
            type="button"
            aria-label={`跳到第 ${i + 1} 页：${s.title}`}
            onClick={() => setIndex(i)}
            className={"h-2.5 w-2.5 rounded-full transition-all " + (i === index ? "w-6 bg-accent" : "w-2.5 bg-ink/15 hover:bg-ink/30")}
          />
        ))}
      </footer>
    </div>
  );
}
```

> 说明：`useMe()` 首次会发 `GET /api/auth/me`，落地页公开可访问——未登录时返回 null（useAuth 已把 401 归一化为 null，不报错）。品牌栏按钮随之显示「登录」或「进入产品」。

- [ ] **Step 3: `main.tsx` 换掉 `/` 占位**

- `import { LandingPage } from "@/features/landing/LandingPage";`
- 把 Task 1 里 `/` 的 `<Navigate to="/app" replace />` 换成 `<LandingPage />`。
- `/app` 子树保持 Task 1 的写法。

- [ ] **Step 4: 本地起服务手验**

Run: `pnpm dev:api` 与 `pnpm dev:web`（另开终端）
- 浏览器开 `http://localhost:5173/`：看到落地页，滚轮/上下键/圆点可步进 5 页。
- 未登录点「登录」→ 进 `/login`；登录后（或直接带登录态）点「进入产品」→ 进 `/app`。
- 直接访问 `/app` 未登录 → 重定向 `/login`。

- [ ] **Step 5: typecheck**

Run: `pnpm --filter @medory/web typecheck`
Expected: 全绿。

- [ ] **Step 6: Commit**

```bash
git add apps/web/src/features/landing apps/web/src/main.tsx
git commit -m "feat(landing): 滚轮步进落地页骨架 + 路由 / 挂载

Co-Authored-By: Claude Opus 5 <noreply@anthropic.com>"
```

---

### Task 4: 落地页单测 + 全量门禁

**Files:**
- Create: `apps/web/src/features/landing/LandingPage.test.tsx`

**Interfaces:**
- Consumes: `LandingPage`（Task 3）、mock 掉 `useMe`。

- [ ] **Step 1: 写 `LandingPage.test.tsx`**

```tsx
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi, beforeEach } from "vitest";
import { LandingPage } from "./LandingPage";
import { useMe } from "@/features/auth/useAuth";

vi.mock("@/features/auth/useAuth", () => ({
  useMe: vi.fn(),
}));

const navigateMock = vi.fn();
vi.mock("react-router-dom", async () => {
  const actual = await vi.importOriginal<typeof import("react-router-dom")>();
  return {
    ...actual,
    useNavigate: () => navigateMock,
  };
});

function renderPage() {
  const qc = new QueryClient();
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={["/"]}>
        <LandingPage />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.resetAllMocks();
});

describe("LandingPage", () => {
  it("未登录显示「登录」，点击跳 /login", async () => {
    vi.mocked(useMe).mockReturnValue({ data: null, isLoading: false } as never);
    renderPage();
    const btn = await screen.findByRole("button", { name: /登录/ });
    await userEvent.click(btn);
    expect(navigateMock).toHaveBeenCalledWith("/login");
  });

  it("已登录显示「进入产品」，点击跳 /app", async () => {
    vi.mocked(useMe).mockReturnValue({ data: { user: { email: "a@b.c" } }, isLoading: false } as never);
    renderPage();
    const btn = await screen.findByRole("button", { name: /进入产品/ });
    await userEvent.click(btn);
    expect(navigateMock).toHaveBeenCalledWith("/app");
  });

  it("初始展示第 1 页标题；点击第 3 个圆点跳第 3 页", async () => {
    vi.mocked(useMe).mockReturnValue({ data: null, isLoading: false } as never);
    renderPage();
    expect(screen.getByText("家庭多成员建档")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: /跳到第 3 页/ }));
    expect(screen.getByText("指标趋势与异常识别")).toBeInTheDocument();
  });

  it("滚轮向下步进到第 2 页", () => {
    vi.mocked(useMe).mockReturnValue({ data: null, isLoading: false } as never);
    renderPage();
    fireEvent.wheel(screen.getByRole("button", { name: /登录/ }).closest(".flex.h-screen")!, { deltaY: 120 });
    expect(screen.getByText("上传医疗资料")).toBeInTheDocument();
  });
});
```

> 注：`onWheel` 挂在根 `div.flex.h-screen`；若选择器不稳，改用 `container` 根节点或加 `data-testid="landing-root"` 到 `LandingPage` 根 div 再 `getByTestId`。执行时若红，按实际 DOM 调整选择器，不改断言语义。

- [ ] **Step 2: 跑单测**

Run: `pnpm --filter @medory/web test src/features/landing/LandingPage.test.tsx`
Expected: PASS（4 用例）。注意过滤**不加 `--`**（见 CLAUDE.md「常用命令」）。

- [ ] **Step 3: 全量 web 测试 + 类型检查（门禁）**

Run: `pnpm --filter @medory/web test` 然后 `pnpm --filter @medory/web typecheck`
Expected: 全绿。

- [ ] **Step 4: Commit**

```bash
git add apps/web/src/features/landing/LandingPage.test.tsx
git commit -m "test(landing): 落地页步进/登录入口单测

Co-Authored-By: Claude Opus 5 <noreply@anthropic.com>"
```

---

### Task 5: 整仓验证（最终门禁）

- [ ] **Step 1: 跑整仓 verify**

Run: `pnpm run verify`
Expected: typecheck + 全部测试（shared → api → web）全绿，无 `Isolated storage failed` / `Errors` 行。

- [ ] **Step 2: 构建 web**

Run: `pnpm build:web`
Expected: 构建成功，`apps/web/dist` 生成。

- [ ] **Step 3: 复核无残留**

Run: `grep -rn '"/members\|`/members\|'"'"'/members\|/members/' apps/web/src --include='*.tsx' --include='*.ts' | grep -v '.test.tsx' | grep -v 'api/members'`
Expected: 仅剩 `/app/members/...`（已加前缀），无裸 `/members/` 残留。

- [ ] **Step 4: 记录部署提示（不自动部署）**

部署仍需**手动**（CLAUDE.md 约定）：`pnpm build:web` + `cd apps/api && npx wrangler deploy`。本计划不自动执行 wrangler；在交付说明里提醒用户。

---

## Self-Review 记录

- **Spec 覆盖**：路由改名（Task 1）、5 功能点 + 界面仿真（Task 2）、滚轮步进轮播 + 品牌栏 + 登录入口（Task 3）、测试（Task 4）、全量门禁（Task 5）——spec 各节均有对应任务。
- **`/members` 爆炸半径**：Task 1 Step 4/5 明确列出 9 处源码 + 10 个测试文件，Step 6 全量验证兜底。
- **占位过渡**：Task 1 先把 `/` 指 `Navigate /app`、Task 3 换 `LandingPage`，保证两任务同 PR 且各自独立可验证。
- **无占位符 / 类型一致**：mock 全部 `export function XxxMock()`、`slides.ts` 用 `ComponentType` 引用；`LandingPage` 默认导出，`main.tsx` import 名一致。
- **遗留人工项**：TrendsMock 的 `bg-ink-soft/40` 可能不在 token 白名单（ink-soft 是颜色可加 opacity 变体，Tailwind 允许）——执行时若 style 告警改用 `style={{ background: "rgba(0,0,0,0.15)" }}`。
