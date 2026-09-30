# Medory 营销落地页设计

日期：2026-09-30

## 目标

为 Medory 增加一个营销落地页作为 SPA 首页 `/`，用滚轮步进式轮播介绍 5 个产品功能点，引导访客登录进入现有产品页。落地页并入现有 `apps/web`（同一 SPA、同一 Worker 部署，与 medory-api 相同），复用现有登录态与 Cookie。

## 范围与不做的事

- 只做落地页 UI/交互 + 路由改名。不动产品功能代码（上传/解析/问答/隔离等）。
- 不引入 GSAP 或任何新动画库；不新增构建期依赖。界面仿真全部用 HTML/CSS/现有 Tailwind token 自绘，不使用截图、不使用免版权插画。
- 落地页本身不含登录表单；登录入口跳现有 `/login`。
- 不做 i18n、不做 SEO 元数据专门优化（沿用 `index.html` 现有 title 不变）。

## 路由变更（apps/web/src/main.tsx）

现状：

```
/            → RequireAuthRoute + AppShell（产品首页，未登录重定向 /login）
/login       → LoginPage
/register    → RegisterPage
*            → Navigate to "/"
```

改为：

```
/            → LandingPage（公开，无需登录；已登录访客访问也显示落地页，顶部按钮变「进入产品」）
/app         → RequireAuthRoute + AppShell（原 "/" 下的产品外壳整棵子树，children 路径不变：members/:memberId、members/:memberId/documents、members/:memberId/conversations/:conversationId）
/login       → LoginPage（登录成功后 navigate("/app")，不再 navigate("/")）
/register    → RegisterPage（注册成功登录后同样 navigate("/app")；已登录 Navigate 到 /app 而非 /）
*            → Navigate to "/"（落到落地页）
```

联动改动（**路线改名的完整爆炸半径，缺一处就断链**）：

`/` → `/app` 后，所有**硬编码 `/members/...`** 的导航与匹配都失效（URL 变为 `/app/members/...`）。源码共 9 处、测试 10 个文件需同步。源码清单：

- [main.tsx](apps/web/src/main.tsx)：产品外壳根路径 `/` 改 `/app`；`*` 兜底仍 `Navigate to="/"`。
- [LoginPage.tsx](apps/web/src/features/auth/LoginPage.tsx)：`Navigate to="/"` 与 `navigate("/")` 两处改 `/app`。
- [RegisterPage.tsx](apps/web/src/features/auth/RegisterPage.tsx)：同上两处改 `/app`。
- [AppShell.tsx](apps/web/src/routes/AppShell.tsx)：`useMatch({ path: "/members/:memberId" })` 改 `/app/members/:memberId`；回首页 `navigate("/")` 改 `navigate("/app")`；`navigate(`/members/…`)` 改 `/app/members/…`。
- [MemberRow.tsx](apps/web/src/features/members/MemberRow.tsx)、[MemberFormDialog.tsx](apps/web/src/features/members/MemberFormDialog.tsx)、[MemberView.tsx](apps/web/src/routes/MemberView.tsx)、[MemberDocumentsView.tsx](apps/web/src/routes/MemberDocumentsView.tsx)、[ConversationRow.tsx](apps/web/src/features/chat/ConversationRow.tsx)、[NewConversationButton.tsx](apps/web/src/features/chat/NewConversationButton.tsx)、[SearchPopover.tsx](apps/web/src/features/search/SearchPopover.tsx)：各自 `to=`/`navigate(`/members/…)`/`useMatch(`/members/…`)` 前缀全部补 `/app`。
- 测试（`MemoryRouter initialEntries` 与路径断言）：`AppShell.test.tsx`、`MemberView.test.tsx`、`MemberDocumentsView.test.tsx`、`ConversationView.test.tsx`、`MemberRow.test.tsx`、`MemberFormDialog.test.tsx`、`CollapsedMemberMenu.test.tsx`、`ConversationRow.test.tsx`、`NewConversationButton.test.tsx`、`SearchPopover.test.tsx`。

> 取舍说明：改名代价主要是**面广、需逐处同步**，不是逻辑难。规格与计划都按「全量 grep `/members` + `/` 期望并改」推进，最后以 `pnpm --filter @medory/web test` 全绿为准。若后续发现想保留产品外壳在 `/` 而落地页另占 `/landing`（即反向改名），爆炸半径不变、只是前缀不同——本规格按「落地页占 `/`、产品占 `/app`」执行。

`RequireAuthRoute` 未登录跳 `/login` 的行为不变；改的是登录成功后的落点与「已登录又访问 /login」时的 Navigate 目标。

## 落地页组件结构（新增 apps/web/src/features/landing/）

- `LandingPage.tsx` — 根组件。`h-screen overflow-hidden` 固定一屏；顶部品牌栏（左 Medory 字标 + 右侧 pill 按钮：未登录「登录」→ `/login`，已登录「进入产品 →」→ `/app`，用 [useMe](apps/web/src/features/auth/useAuth.ts)）；中部舞台承载当前 slide；底部 5 个步骤圆点指示器（可点击直达）。
- `slides.ts` — 数据驱动的 slide 定义数组：每项 `{ id, title, desc, Mock: 组件引用 }`。5 项对应下方 5 个功能点。
- 5 个界面仿真 mock 组件（纯展示，各自一个文件）：
  1. `mocks/MembersMock.tsx` — 家庭多成员建档：成员目录树（3 成员，头像块 + 姓名 + 文档数）
  2. `mocks/UploadsMock.tsx` — 上传医疗资料：文档卡片网格 + 解析状态徽章（done/partial/processing 各一个）
  3. `mocks/TrendsMock.tsx` — 指标趋势与异常识别：一条简单折线（SVG 自绘，血糖/尿酸两条线）+ 一条异常高亮条（「血尿酸 486 ↑ 偏高」样式）
  4. `mocks/ChatMock.tsx` — AI 有引用可溯源问答：对话气泡 + 一张引用卡（文件名 + 高亮片段）
  5. `mocks/IsolationMock.tsx` — 成员隔离与隐私安全：成员 A / 成员 B 两栏互不可见示意 + 盾牌图标
- `LandingPage.test.tsx` — 单测。

所有 mock 组件只用现有 Tailwind token（`bg-canvas`、`bg-card`、`text-brand`、`text-accent`、`text-ink`、`text-ink-soft`、`rounded-card`、`shadow-soft`、`rounded-pill` 等），不新增渐变、不新增颜色。lucide-react 图标可用（项目已依赖）。

## 轮播交互（滚轮步进式）

- `LandingPage` 持有 `index`（0–4）state，展示 `slides[index]`。
- 根容器 `onWheel`：取 `event.deltaY` 判定方向，触发前进/后退；带冷却锁（`useRef` 存时间戳，600ms 内忽略后续 wheel）；`deltaY > 0 → index+1`（越界钳制到 4），`< 0 → index-1`（钳制到 0）。
- 键盘：`ArrowDown`/`PageDown` 前进，`ArrowUp`/`PageUp` 后退（`onKeyDown` 挂 document，落地页挂载期间）。
- 底部圆点指示器：5 个 `button`，点击对应 `index`；当前项高亮（`bg-accent`，其余 `bg-ink/15`），全部为 pill/circle 小圆点。
- 切换动效：当前 slide 容器加 `animate-in fade-in duration-300`（Tailwind + tailwindcss-animate，项目已装），key 用 `slide.id` 强制重挂载以获得淡入。不引 GSAP。
- 触控板双轴滚动：靠冷却锁挡掉误触；水平 `deltaX` 不响应。

## 视觉约束（DESIGN.md）

- 画布 `bg-canvas`（`#FBFBF9`，注意 CLAUDE.md 记载用户已裁定 canvas 由 `#f2f0eb` 改近白，勿改回）。
- 品牌绿 `text-brand`（`#006241`）用于标题，强调 `text-accent`（`#00754A`）用于 CTA 与高亮。
- 按钮一律 50px pill（`rounded-pill`）+ `active:scale-95`。
- 卡片 12px（`rounded-card`）+ `shadow-soft`；白底浅灰填充用 `bg-black/5`，`bg-canvas` 只留给页面本身。
- 不引入渐变；不新增颜色 token；阴影 token 名保持 `soft`/`lift`（不叫 `card`）。
- 字号/字重沿用现有 Tailwind 文本类（`text-2xl font-bold` 等），不新增 rem 体系。

## 部署

- 代码仍构建进 `apps/web/dist`，由现有 medory-api Worker 的 `[assets]` 托管（`run_worker_first = ["/api/*"]` + SPA 回退 `index.html`）。`/` 命中 `index.html` 加载 SPA，前端路由接管。无需新增 wrangler 配置、无新 Worker。
- 部署后线上 `GET /` 应返回 `index.html`（SPA），落地页由前端渲染；`/app` 同理。

## 测试

- `LandingPage.test.tsx`（jsdom + Testing Library，遵循项目现有模式）：
  1. 未登录（mock `useMe` 返回 null）：顶部按钮文案为「登录」，点击 `navigate("/login")`。
  2. 已登录（mock 返回 me）：按钮文案「进入产品」，点击 `navigate("/app")`。
  3. 初始展示 slide 0 标题；触发 5 个圆点中第 3 个点击后展示 slide 2 标题。
  4. 触发 `wheel` 事件（`deltaY>0`）后 index 前进，展示 slide 1。
- 不强制为 5 个 mock 组件写单测（纯展示）；但 mock 组件需在 `LandingPage` 渲染下可见（标题断言即覆盖）。
- 受路由改名的既有测试需检查：任何断言 `navigate("/")` 或 `Navigate to="/"` 的产品侧用例（如 AppShell、LoginPage 相关）若期望进 `/` 需改为 `/app`。已确认 [AppShell.tsx:80](apps/web/src/routes/AppShell.tsx#L80) 的 `handleDeleted` 回首页导航需同步改；执行时用 `pnpm --filter @medory/web test` 跑全量 web 测试确认。

## 验收标准

- `pnpm typecheck` 全绿；`pnpm test`（含 web）全绿。
- 本地 `pnpm dev:web` + `dev:api`：访问 `/` 看到落地页，滚轮/圆点/键盘可步进 5 页；未登录点「登录」进 `/login`，登录后落 `/app`；已登录点「进入产品」进 `/app`；`/app` 未登录重定向 `/login`。
- 部署：`pnpm build:web` + `cd apps/api && npx wrangler deploy` 后线上 `/` 为落地页、`/app` 为产品页。

## 文件清单

| 动作 | 路径 |
|---|---|
| Modify | [apps/web/src/main.tsx](apps/web/src/main.tsx) |
| Modify | [apps/web/src/features/auth/LoginPage.tsx](apps/web/src/features/auth/LoginPage.tsx) |
| Modify | [apps/web/src/features/auth/RegisterPage.tsx](apps/web/src/features/auth/RegisterPage.tsx) |
| Modify | [apps/web/src/routes/AppShell.tsx](apps/web/src/routes/AppShell.tsx:80)（`handleDeleted` 里 `navigate("/")` 改 `navigate("/app")`——产品外壳现挂 `/app`，删除成员后回产品首页而非落地页） |
| Create | `apps/web/src/features/landing/LandingPage.tsx` |
| Create | `apps/web/src/features/landing/slides.ts` |
| Create | `apps/web/src/features/landing/mocks/MembersMock.tsx` |
| Create | `apps/web/src/features/landing/mocks/UploadsMock.tsx` |
| Create | `apps/web/src/features/landing/mocks/TrendsMock.tsx` |
| Create | `apps/web/src/features/landing/mocks/ChatMock.tsx` |
| Create | `apps/web/src/features/landing/mocks/IsolationMock.tsx` |
| Create | `apps/web/src/features/landing/LandingPage.test.tsx` |

`RequireAuthRoute.tsx` 行为不变（未登录仍跳 `/login`），不需要改。
