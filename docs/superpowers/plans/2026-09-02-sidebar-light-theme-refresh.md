# 侧栏浅色化与入口重排（2026-09-02）

范围：只改 `apps/web`，不动 API / shared / D1。用户已裁定的两项：折叠态档案菜单图标用 **`Users`**；底部用户名显示**完整 email**。

## 1. 侧栏从深绿翻转为浅色（与右侧同底 + 浅灰分割线）

`AppShell.tsx` 的 `<aside>`：`bg-house text-white` → `bg-canvas` + 右侧分割线 `border-r border-black/10`。外层 `div` 已是 `bg-canvas`，两侧同底，靠分割线区分。

**不新增颜色 token**，全部映射到既有 token（禁止渐变）：

| 现状 | 改为 | 用处 |
| --- | --- | --- |
| `text-white` | `text-ink` | 品牌字 "Medory"、主文本 |
| `text-white/80` `/75` `/70` | `text-ink-soft` | 次要文本、图标按钮默认态 |
| `text-white/60` `/50` | `text-ink-soft` | 计数徽标、邮箱、加载中 |
| `hover:bg-white/10` `/15` | `hover:bg-black/5` | 图标按钮与行 hover |
| `hover:text-white` | `hover:text-ink` | 同上 |
| `focus-visible:bg-white/10` | `focus-visible:bg-black/5` | 同上 |
| `bg-white/15 text-white`（选中） | `bg-green-light text-house` | 成员行 / 子项 active 态 |
| `bg-white/10`（新建档案按钮） | `bg-accent text-white hover:bg-brand` | 侧栏主 CTA，符合 DESIGN.md CTA 绿 |
| `border-white/10`（底部分隔） | `border-black/10` | 底部用户区上边线 |

涉及文件：`routes/AppShell.tsx`、`features/members/MemberRow.tsx`、`features/members/MemberActionsMenu.tsx`、`features/members/CollapsedMemberMenu.tsx`、`features/search/SearchPopover.tsx`。

**可读性自检**（浅底上不能留任何 `text-white/xx`）：改完对 `apps/web/src` 跑 `grep -rn "text-white/\|bg-white/1\|border-white/" --include="*.tsx"`，命中项必须都能说明「该元素底色确实是深色」（如 `bg-accent`/`bg-brand` 上的白字、头像圆点），否则就是漏改。

## 2. 展开态移除搜索框，改为图标放在收起按钮左侧

- 删掉展开态 `space-y-2` 块里的 `<SearchPopover variant="field" />`，该块只剩「新建档案」按钮。
- header 行右侧改为两个图标按钮并排：`[搜索][收起]`（搜索在左）。展开态 header 结构：`Medory`（左）+ `flex items-center gap-1` 容器（右）。
- `SearchPopover` 去掉 `variant` prop，只保留图标形态；新增 `side?: "bottom" | "right"`（默认 `"bottom"`）——展开态传 `bottom`（向下展开），折叠态传 `right`。`aria-label="搜索"` 两态一致。
- 折叠态不动：`[收起/展开][新建档案(Plus)][搜索][档案菜单]` 竖排，搜索仍在 Plus 下面。

## 3. 折叠态图标加名称气泡提示

新增依赖 `@radix-ui/react-tooltip`（pinned 精确版本，与其他 radix 包同风格；无安装期构建脚本，**不需要**动 `pnpm-workspace.yaml` 的 `allowBuilds`）。新建 `apps/web/src/components/ui/tooltip.tsx`，照 `popover.tsx` 的既有写法导出 `Tooltip` / `TooltipTrigger` / `TooltipContent` / `TooltipProvider`。

- `TooltipProvider` 包在 `AppShell` 最外层 `div` 外（只包一次）。
- 折叠态四个按钮全部加 tooltip，`side="right"`，文案＝各自 aria-label：`展开侧栏`、`新建档案`、`搜索`、`打开档案菜单`。
- 与 Popover 共用同一按钮时按 shadcn 惯例双层 `asChild` 嵌套：`<Tooltip><TooltipTrigger asChild><PopoverTrigger asChild><button/></PopoverTrigger></TooltipTrigger></Tooltip>`。
- **aria-label 必须保留**（现有测试按 `name:` 定位；tooltip 只是视觉增强）。
- 展开态**不加** tooltip（有文字标签，气泡是噪声）。

## 4. 折叠态档案菜单：图标换 `Users`，弹层内背景改白

`CollapsedMemberMenu.tsx`：

- trigger 图标 `FolderHeart` → `Users`（`MemberRow` 行内的 `User` 与「健康资料」子项的 `FolderHeart` **保持不动**）。
- 删掉包裹成员列表的 `bg-house p-1` 容器，改为白底（`PopoverContent` 本身即白）；滚动容器保留，只去掉深绿底与内边距补偿。
- 空态文案 `text-white/60` → `text-ink-soft`。

## 5. 底部用户区改「头像 + email → 菜单」

`AppShell.tsx` 展开态底部（折叠态保持现状，不新增底部用户区）：

- 一个 `DropdownMenu`（复用 `components/ui/dropdown-menu.tsx`）。
- Trigger：整行按钮 = 圆形头像（`h-8 w-8 rounded-full bg-brand text-white`，内容为 `me.user.email` 首字母大写）+ 完整 email（`truncate text-sm text-ink-soft`）。`aria-label="账户菜单"`。
- 菜单项：`<DropdownMenuItem>` → `<LogOut className="h-4 w-4" /> 退出登录`，`onSelect` 调 `logout.mutate()`。
- email 未加载时（`me` 为 undefined）头像回退为 `?`，不崩。

## 6. 测试更新（必须改，否则红）

- `features/search/SearchPopover.test.tsx`：`openPanel(/搜索档案/)` 匹配的是已删除的 field 文案，全部改为按 `{ name: "搜索" }` 定位图标按钮。
- `features/members/CollapsedMemberMenu.test.tsx:107`：断言 `"bg-white/15"` → 改为新的 active class（`bg-green-light`）。
- `routes/AppShell.test.tsx:325/351`：`name: "搜索档案 / 会话 / 资料"` → `name: "搜索"`。

新增用例（每条都要有区分力，避免真空通过）：

1. 展开态**不存在**搜索输入框样按钮，且 header 内搜索按钮出现在收起按钮之前（用 `compareDocumentPosition` 或同容器内 `querySelectorAll("button")` 顺序断言，不要只断言两者都存在）。
2. 折叠态 hover 搜索图标后出现气泡文案「搜索」（`findByRole("tooltip")` 或按文案查；jsdom 下 Radix tooltip 需 `userEvent.hover`，若 `TooltipProvider` 的 `delayDuration` 导致不稳定就显式传 `delayDuration={0}`）。
3. 折叠态档案菜单 trigger 渲染 `Users` 图标（按 `svg` 的 `class`/`data-*` 或 lucide 的 `aria-hidden` 结构断言，不要只断言按钮存在）。
4. 底部账户菜单：点击后出现「退出登录」项，点击它触发 `logout`；并断言**默认不显示**「退出登录」（收进菜单后不应直接可见）——这条防回退。

## 7. 验证门禁

按序全绿才算完成，任一红灯先修再报：

```bash
pnpm --filter @medory/web test        # 先针对性跑，快
pnpm run verify                       # typecheck + shared/api/web 全套
pnpm build:web                        # 生产构建
```

判读纪律：**不能只看末行汇总**，要核对文件数/用例数 **和** exit code。当前基线 web **33 文件/251 用例**（本次会新增用例，文件数应仍为 33 除非新建测试文件）；shared 3/39、api 25/363 不应变动——若 api 或 shared 计数变了，说明改动越界了，回退。

`pnpm install` 后确认 `pnpm-lock.yaml` 变更只含 `@radix-ui/react-tooltip` 及其传递依赖。

## 8. 提交

单个提交，只 `git add` 本次目标文件（`apps/web/**`、`apps/web/package.json`、`pnpm-lock.yaml`、本 plan）。message 末尾附 `Co-Authored-By:` trailer。不要 push。
