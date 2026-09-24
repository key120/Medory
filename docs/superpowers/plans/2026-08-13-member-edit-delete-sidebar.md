# Medory M1 成员编辑、删除与侧栏档案菜单 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 在展开态和收起态左侧栏中提供一致的成员档案导航、编辑与删除入口，复用完整成员表单，并以确认弹窗和正确的 Query 缓存/路由处理安全删除成员。

**Architecture:** 将现有创建弹窗重构为 `create` / `edit` 双模式的 `MemberFormDialog`；用共享 `MemberRow` + Radix Dropdown Menu 承载成员导航和操作，用 Radix Popover 承载收起态成员列表；由 `AppShell` 统一协调待编辑/待删除成员和路由。后端 `PATCH` 仅扩展可选字段清空语义（标量用 `null`、数组用 `[]`），`DELETE` 契约保持不变；所有成员身份继续只通过 URL 参数进入后端访问守卫。

**Tech Stack:** React 18 · TypeScript · React Router v6 · TanStack Query v5 · Tailwind CSS v3 · Radix UI · Vitest 2.1 · Testing Library · jsdom · Lucide React

## Global Constraints

- 成员隔离凌驾于一切：`memberId` 只允许进入 URL path；编辑 body 禁止包含用于授权的 `memberId`，后端继续经 `requireMemberAccess` 后只使用 `c.get("memberId")`。
- 编辑可清空已有可选字段：PATCH 标量字段以 `null` 清空并写入 SQL `NULL`，数组字段以 `[]` 清空；create 仍省略空可选字段。
- 展开态成员项的三点按钮只在 Hover、键盘焦点进入、当前成员选中或其菜单打开时显示。
- 收起态只保留展开侧栏、新建档案、档案三个顶部按钮；档案按钮在右侧打开成员浮层。
- 收起态成员浮层中的成员项在 Hover、focus、当前选中或菜单打开时显示三点按钮。
- 编辑必须复用完整表单，标题为“编辑健康档案”，提交按钮为“保存”/“保存中…”。
- 删除必须经过“删除健康档案”确认弹窗，显示目标成员名称和“此操作无法撤销”。
- 删除当前成员成功后导航 `/`；删除其他成员时保留当前路由。
- 删除成功后移除 `['member', deletedMemberId]` cache 并刷新 `['members']`；不得回退 logout 的跨账号缓存清理。
- UI 严格遵循根 `DESIGN.md`：House Green `#1E3932`、白色浮层、12px 圆角、柔和阴影、错误红 `#c82014`、无渐变。
- Worker 配置保持 `compatibility_date = "2026-01-01"` 与 `compatibility_flags = ["nodejs_compat"]`；本功能不加入 R2、Queues、Vectorize。
- 项目禁止 git worktree；所有实现和子代理直接使用主工作区 `/Users/applewill/AI_Project/Medory`。
- 当前工作区已有 Task 12、M1 终审修复、`CLAUDE.md` 和本功能 spec 的未提交变更；不得覆盖、回退或拆散这些变更。
- **按用户明确要求，本计划不做中间 commit。全部功能、测试、浏览器验收和终审无问题后，与 Task 12 的现有未提交改动一起做一个最终 commit。**
- 最终 commit message 必须附：`Co-Authored-By: Claude Opus 4.8 <noreply@anthropic.com>`。

---

## 文件结构与职责

### 新增

- `apps/web/src/components/ui/dropdown-menu.tsx` — shadcn/Radix Dropdown Menu 基础组件，承载编辑/删除操作。
- `apps/web/src/components/ui/popover.tsx` — shadcn/Radix Popover 基础组件，承载收起态成员列表。
- `apps/web/src/features/members/memberForm.ts` — 表单值类型、成员→表单值、表单值→create/update payload 的纯转换函数。
- `apps/web/src/features/members/memberForm.test.ts` — 完整字段预填与 payload 转换测试。
- `apps/web/src/features/members/MemberFormDialog.tsx` — 新建/编辑双模式完整表单。
- `apps/web/src/features/members/MemberFormDialog.test.tsx` — 模式文案、预填、切换成员、错误保留测试。
- `apps/web/src/features/members/MemberActionsMenu.tsx` — 三点按钮与编辑/删除下拉菜单。
- `apps/web/src/features/members/MemberRow.tsx` — 共享成员行、导航、选中态及按钮可见性。
- `apps/web/src/features/members/MemberRow.test.tsx` — Hover/focus/选中、阻止导航与回调测试。
- `apps/web/src/features/members/CollapsedMemberMenu.tsx` — 收起态档案按钮和右侧成员浮层。
- `apps/web/src/features/members/CollapsedMemberMenu.test.tsx` — 成员列表、空态、导航与关闭测试。
- `apps/web/src/features/members/DeleteMemberDialog.tsx` — 删除确认、pending 锁定和错误呈现。
- `apps/web/src/features/members/DeleteMemberDialog.test.tsx` — 取消、确认、失败与 pending 行为测试。
- `apps/web/src/routes/AppShell.test.tsx` — 删除当前/非当前成员的集成路由行为。

### 修改

- `apps/web/package.json` / `pnpm-lock.yaml` — 加 Radix Dropdown Menu、Popover、Testing Library、user-event、jsdom。
- `apps/web/vite.config.ts` — 为 Web Vitest 增加 jsdom、测试 setup 和清理配置。
- `apps/web/src/features/members/useMembers.ts` — 删除成功后清理目标详情 cache，并把 mutation 的目标 ID 保持为变量。
- `apps/web/src/features/members/CreateMemberDialog.tsx` — 删除，由 `MemberFormDialog` 替代。
- `apps/web/src/features/members/MemberTree.tsx` — 改为复用 `MemberRow` 并接收编辑/删除回调。
- `apps/web/src/routes/AppShell.tsx` — 协调展开/收起入口、表单与删除弹窗、删除后的导航。
- `docs/superpowers/specs/2026-08-13-member-edit-delete-sidebar-design.md` — 与代码一起纳入最终提交。
- `CLAUDE.md` — 完成后更新 M1 状态和 Web 测试命令，保持 Task 12 单 Worker部署说明。

---

## Task 1：Web 交互测试基础设施与成员缓存语义

**Files:**
- Modify: `apps/web/package.json`
- Modify: `pnpm-lock.yaml`
- Modify: `apps/web/vite.config.ts`
- Modify: `apps/web/src/features/members/useMembers.ts`
- Create: `apps/web/src/features/members/useMembers.test.ts`

**Interfaces:**
- Consumes: TanStack `QueryClient`、现有 `useUpdateMember(memberId)`、`useDeleteMember()`。
- Produces: `removeDeletedMemberQuery(queryClient: QueryClient, memberId: string): void`；后续删除弹窗/AppShell 依赖 `useDeleteMember().mutateAsync(memberId)`。

- [ ] **Step 1：安装明确依赖，不修改其他版本**

```bash
pnpm --filter @medory/web add @radix-ui/react-dropdown-menu @radix-ui/react-popover
pnpm --filter @medory/web add -D @testing-library/react @testing-library/user-event jsdom
```

确认 `apps/web/package.json` 保留现有 React/Router/Query/Tailwind/Vite 版本；只增加上述依赖。

- [ ] **Step 2：为组件测试配置 jsdom**

将 `apps/web/vite.config.ts` 扩展为：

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
    proxy: {
      "/api": "http://localhost:8787",
    },
  },
  test: {
    environment: "jsdom",
    restoreMocks: true,
    clearMocks: true,
  },
});
```

如 TypeScript 报 `test` 不在 Vite config 类型中，只把 import 改为 `import { defineConfig } from "vitest/config"`；不要用类型断言隐藏错误。

- [ ] **Step 3：先写删除 cache 的失败测试**

创建 `apps/web/src/features/members/useMembers.test.ts`：

```ts
import { describe, expect, it } from "vitest";
import { QueryClient } from "@tanstack/react-query";
import { removeDeletedMemberQuery } from "./useMembers";

describe("removeDeletedMemberQuery", () => {
  it("只删除目标成员详情缓存", () => {
    const queryClient = new QueryClient();
    queryClient.setQueryData(["member", "member-a"], { name: "A" });
    queryClient.setQueryData(["member", "member-b"], { name: "B" });

    removeDeletedMemberQuery(queryClient, "member-a");

    expect(queryClient.getQueryData(["member", "member-a"])).toBeUndefined();
    expect(queryClient.getQueryData(["member", "member-b"])).toEqual({ name: "B" });
  });
});
```

- [ ] **Step 4：运行 RED**

```bash
pnpm --filter @medory/web test -- src/features/members/useMembers.test.ts
```

Expected: FAIL，原因是 `removeDeletedMemberQuery` 尚未导出，而不是测试环境错误。

- [ ] **Step 5：实现最小 cache 清理并接入删除 mutation**

在 `useMembers.ts` 中引入 `type QueryClient`，增加：

```ts
export function removeDeletedMemberQuery(qc: QueryClient, memberId: string) {
  qc.removeQueries({ queryKey: ["member", memberId], exact: true });
}
```

把 `useDeleteMember` 改为：

```ts
export function useDeleteMember() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (memberId: string) => api.del(`/api/members/${memberId}`),
    onSuccess: (_data, memberId) => {
      removeDeletedMemberQuery(qc, memberId);
      qc.invalidateQueries({ queryKey: ["members"] });
    },
  });
}
```

保持 `useUpdateMember` 对列表和详情的两个 invalidation 不变。

- [ ] **Step 6：运行 GREEN 与基础回归**

```bash
pnpm --filter @medory/web test -- src/features/members/useMembers.test.ts
pnpm --filter @medory/web typecheck
```

Expected: 新测试 1/1 通过；Web typecheck 通过。

- [ ] **Step 7：记录任务检查点但不提交**

```bash
git diff --check
git status --short
```

Expected: 仅出现预期新增依赖、测试配置、hook 和测试；不执行 `git commit`。

---

## Task 2：新建/编辑共用成员表单

**Files:**
- Create: `apps/web/src/features/members/memberForm.ts`
- Create: `apps/web/src/features/members/memberForm.test.ts`
- Create: `apps/web/src/features/members/MemberFormDialog.tsx`
- Create: `apps/web/src/features/members/MemberFormDialog.test.tsx`
- Delete: `apps/web/src/features/members/CreateMemberDialog.tsx`

**Interfaces:**
- Consumes: `MemberSummary`、`CreateMemberInput`、`UpdateMemberInput`、`useCreateMember()`、`useUpdateMember(memberId)`。
- Produces:
  - `MemberFormValues`
  - `EMPTY_MEMBER_FORM`
  - `memberToFormValues(member: MemberSummary): MemberFormValues`
  - `formValuesToInput(values: MemberFormValues): CreateMemberInput`
  - `MemberFormDialog` discriminated-union props（create/edit）。

- [ ] **Step 1：写纯转换函数的失败测试**

创建 `memberForm.test.ts`，构造包含全部字段的 `MemberSummary`，断言：

```ts
expect(memberToFormValues(member)).toEqual({
  name: "妈妈",
  gender: "female",
  birthDate: "1965-04-03",
  heightCm: "162",
  weightKg: "55.5",
  bloodType: "O",
  chronic: "高血压，2型糖尿病",
  allergies: "青霉素",
  meds: "二甲双胍",
});
```

再断言：

```ts
expect(formValuesToInput({
  name: " 妈妈 ",
  gender: "female",
  birthDate: "1965-04-03",
  heightCm: "162",
  weightKg: "55.5",
  bloodType: "O",
  chronic: "高血压, 2型糖尿病",
  allergies: "青霉素、花粉",
  meds: "二甲双胍，氯沙坦",
})).toEqual({
  name: "妈妈",
  gender: "female",
  birth_date: "1965-04-03",
  height_cm: 162,
  weight_kg: 55.5,
  blood_type: "O",
  chronic_conditions: ["高血压", "2型糖尿病"],
  allergies: ["青霉素", "花粉"],
  long_term_meds: ["二甲双胍", "氯沙坦"],
});
```

另加空可选字段只输出 `{ name }` 的用例。

- [ ] **Step 2：运行 RED**

```bash
pnpm --filter @medory/web test -- src/features/members/memberForm.test.ts
```

Expected: FAIL，模块不存在。

- [ ] **Step 3：实现纯转换模块**

`memberForm.ts` 定义：

```ts
export interface MemberFormValues {
  name: string;
  gender: "" | "male" | "female" | "other";
  birthDate: string;
  heightCm: string;
  weightKg: string;
  bloodType: "" | "A" | "B" | "AB" | "O";
  chronic: string;
  allergies: string;
  meds: string;
}
```

规则：

- `null` 数值转空串，否则 `String(value)`。
- 数组预填用中文逗号 `，` 连接。
- 输入按 `/[,，、]/` 拆分、trim、过滤空项。
- 只有非空可选字段才进入 payload。
- 名称一律 trim。

- [ ] **Step 4：运行纯函数 GREEN**

```bash
pnpm --filter @medory/web test -- src/features/members/memberForm.test.ts
```

Expected: 全部通过。

- [ ] **Step 5：写双模式弹窗失败测试**

`MemberFormDialog.test.tsx` 使用 `QueryClientProvider` + `MemoryRouter` wrapper，并 mock `@/lib/api` 的 `api.post` / `api.patch`。至少覆盖：

1. create 模式显示“新建健康档案”和“创建”。
2. edit 模式显示“编辑健康档案”和“保存”，全部字段预填。
3. rerender 为另一成员后，表单切换到另一成员值。
4. 编辑提交向 `/api/members/member-a` 发送转换后的 payload。
5. `api.patch` reject 时显示“保存失败，请重试”，且名称输入仍保留用户改动。

使用角色/label 查询，不依赖 CSS selector：

```ts
expect(screen.getByRole("heading", { name: "编辑健康档案" })).toBeTruthy();
expect(screen.getByLabelText("档案名称 *")).toHaveValue("妈妈");
```

若未引入 `@testing-library/jest-dom`，使用原生属性断言：

```ts
expect((screen.getByLabelText("档案名称 *") as HTMLInputElement).value).toBe("妈妈");
```

- [ ] **Step 6：运行组件 RED**

```bash
pnpm --filter @medory/web test -- src/features/members/MemberFormDialog.test.tsx
```

Expected: FAIL，组件不存在。

- [ ] **Step 7：实现 `MemberFormDialog`**

使用精确 props：

```ts
type MemberFormDialogProps =
  | { mode: "create"; open: boolean; onOpenChange: (open: boolean) => void }
  | {
      mode: "edit";
      open: boolean;
      onOpenChange: (open: boolean) => void;
      member: MemberSummary;
    };
```

实现要求：

- 复用现有表单布局和 DESIGN token，不删任何现有字段。
- `useEffect` 依赖 `mode`、edit member 的 `id` 和 `open`；弹窗打开或成员变化时，用 `memberToFormValues`/`EMPTY_MEMBER_FORM` 初始化。
- hooks 不能条件调用：始终创建 `useCreateMember()`；编辑 mutation 封装到不会违反 Hooks Rules 的子组件，或把 `useUpdateMember` 改为 mutationFn 接受 `{ memberId, input }`。推荐后者：新增无参数 `useUpdateMember()`，其 mutationFn 参数为：

```ts
{ memberId: string; input: UpdateMemberInput }
```

并在 `onSuccess(_data, { memberId })` 中 invalidate 两个 keys。
- create 成功导航到新成员详情；edit 成功不导航。
- pending 时主按钮禁用并切换文案。
- `Dialog` 的 `onOpenChange` 在 pending 时忽略关闭请求。
- 名称为空显示“请填写档案名称”。
- 删除旧 `CreateMemberDialog.tsx`，但此任务暂不修改 `AppShell`；因此在任务结束前可暂时保留一个兼容 re-export：

```ts
export { MemberFormDialog as CreateMemberDialog } from "./MemberFormDialog";
```

更推荐不删旧文件直到 Task 4 同步替换 import；若保留，旧文件只做 create-mode wrapper，Task 4 再删除。

- [ ] **Step 8：运行表单测试与回归**

```bash
pnpm --filter @medory/web test -- src/features/members/memberForm.test.ts src/features/members/MemberFormDialog.test.tsx
pnpm --filter @medory/web typecheck
```

Expected: 转换和组件测试全绿；typecheck 通过。

- [ ] **Step 9：记录任务检查点但不提交**

```bash
git diff --check
git status --short
```

不执行 commit。

---

## Task 3：共享成员行、操作菜单与收起态成员浮层

**Files:**
- Create: `apps/web/src/components/ui/dropdown-menu.tsx`
- Create: `apps/web/src/components/ui/popover.tsx`
- Create: `apps/web/src/features/members/MemberActionsMenu.tsx`
- Create: `apps/web/src/features/members/MemberRow.tsx`
- Create: `apps/web/src/features/members/MemberRow.test.tsx`
- Modify: `apps/web/src/features/members/MemberTree.tsx`
- Create: `apps/web/src/features/members/CollapsedMemberMenu.tsx`
- Create: `apps/web/src/features/members/CollapsedMemberMenu.test.tsx`

**Interfaces:**
- Consumes: `MemberSummary`、React Router `NavLink`/`useNavigate`、Radix Dropdown Menu/Popover。
- Produces:
  - `MemberActionCallbacks = { onEdit(member): void; onDelete(member): void }`
  - `MemberRow({ member, active, onNavigate?, onEdit, onDelete })`
  - `MemberTree({ members, activeMemberId, onEdit, onDelete })`
  - `CollapsedMemberMenu({ members, activeMemberId, onEdit, onDelete })`。

- [ ] **Step 1：添加 shadcn 风格基础组件**

从已安装的 Radix primitives 手工实现最小 `dropdown-menu.tsx` 和 `popover.tsx`，风格匹配现有 `dialog.tsx`：

- 白色 `bg-card`。
- `rounded-card`。
- `shadow-card`。
- `border border-black/10`。
- focus 使用 `bg-canvas`，危险项允许 `text-danger focus:text-danger`。
- Portal content 使用 `z-[60]`，避免被侧栏 overflow 裁剪。
- 不引入未使用的 checkbox/radio/submenu API。

必须导出：

```ts
DropdownMenu, DropdownMenuTrigger, DropdownMenuContent, DropdownMenuItem
Popover, PopoverTrigger, PopoverContent
```

- [ ] **Step 2：先写 `MemberRow` 失败测试**

用 `MemoryRouter initialEntries={["/members/member-a"]}` 渲染两个成员。覆盖：

1. 非当前成员选项按钮具有 `opacity-0`，Hover/focus-within 通过 group class 可显示。
2. 当前成员按钮没有 `opacity-0`。
3. 点击 `aria-label="管理 妈妈"` 打开菜单。
4. 点击“编辑”调用 `onEdit(member-a)`。
5. 点击“删除”调用 `onDelete(member-a)`。
6. 点击选项按钮和菜单项不会把路由改成该成员 URL。

视觉 class 的断言应检查明确 class token；行为断言使用 `userEvent`。

- [ ] **Step 3：运行 `MemberRow` RED**

```bash
pnpm --filter @medory/web test -- src/features/members/MemberRow.test.tsx
```

Expected: FAIL，组件不存在。

- [ ] **Step 4：实现 `MemberActionsMenu` 和 `MemberRow`**

`MemberActionsMenu`：

- trigger 为 `button type="button"`，`aria-label={`管理 ${member.name}`}`。
- 图标 `MoreHorizontal`。
- `onPointerDown`、`onClick` 调用 `stopPropagation()`；菜单 item 回调也阻止导航。
- `onOpenChange` 上抛给行，用于菜单打开时保持按钮可见。
- 编辑 item 使用 `Pencil`；删除 item 使用 `Trash2` 和 `text-danger`。

`MemberRow`：

- 外层 `group relative flex items-center rounded-lg`。
- 主体 `NavLink` 占满剩余宽度，包含 `User` 与截断名称。
- action button 绝对或固定宽度放右侧，主体预留按钮空间。
- 非 active 且 menu closed 时 class 包含：

```txt
opacity-0 group-hover:opacity-100 group-focus-within:opacity-100
```

- active 或 menu open 时 `opacity-100`。
- 导航后调用可选 `onNavigate()`，供收起态关闭 Popover。

- [ ] **Step 5：更新展开态 `MemberTree`**

接口：

```ts
interface MemberTreeProps extends MemberActionCallbacks {
  members: MemberSummary[];
  activeMemberId?: string;
}
```

只负责 map `MemberRow`；active 判断用 `member.id === activeMemberId`。不要在列表内部执行 mutation。

- [ ] **Step 6：运行 `MemberRow` GREEN**

```bash
pnpm --filter @medory/web test -- src/features/members/MemberRow.test.tsx
```

Expected: 全部通过。

- [ ] **Step 7：先写收起态浮层失败测试**

`CollapsedMemberMenu.test.tsx` 覆盖：

- 页面存在 `aria-label="打开档案菜单"`。
- 点击后出现标题“健康档案”和所有成员名称。
- 当前成员行标记为 active。
- 点击另一个成员导航到对应 URL，并关闭浮层。
- 空列表显示“暂无健康档案”。
- 成员行的编辑/删除回调收到正确成员。

- [ ] **Step 8：运行收起态 RED**

```bash
pnpm --filter @medory/web test -- src/features/members/CollapsedMemberMenu.test.tsx
```

Expected: FAIL，组件不存在。

- [ ] **Step 9：实现 `CollapsedMemberMenu`**

精确行为：

- trigger 是 40×40 左右圆润 icon button，图标使用 `Users` 或 `FolderHeart`，`aria-label="打开档案菜单"`。
- Popover `side="right"`、`align="start"`、`sideOffset={8}`。
- 内容宽约 `w-64`，最大高度 `max-h-[min(70vh,32rem)]`；成员区域 `overflow-y-auto`。
- 标题“健康档案”。
- map 共享 `MemberRow`；`onNavigate` 设 Popover open false。
- 收到 `collapsed=false` 时由 AppShell 卸载组件，自然关闭浮层。

- [ ] **Step 10：运行组件测试与回归**

```bash
pnpm --filter @medory/web test -- \
  src/features/members/MemberRow.test.tsx \
  src/features/members/CollapsedMemberMenu.test.tsx
pnpm --filter @medory/web typecheck
```

Expected: 全绿。

- [ ] **Step 11：记录任务检查点但不提交**

```bash
git diff --check
git status --short
```

不执行 commit。

---

## Task 4：删除确认弹窗与 AppShell 集成

**Files:**
- Create: `apps/web/src/features/members/DeleteMemberDialog.tsx`
- Create: `apps/web/src/features/members/DeleteMemberDialog.test.tsx`
- Modify: `apps/web/src/routes/AppShell.tsx`
- Create: `apps/web/src/routes/AppShell.test.tsx`
- Modify/Delete: `apps/web/src/features/members/CreateMemberDialog.tsx`

**Interfaces:**
- Consumes: `MemberFormDialog`、`MemberTree`、`CollapsedMemberMenu`、`useDeleteMember()`、`MemberSummary`、React Router `useNavigate/useParams`。
- Produces: 完整可用的展开/收起成员管理流程。

- [ ] **Step 1：先写删除确认弹窗失败测试**

`DeleteMemberDialog.test.tsx` 使用 QueryClient wrapper 并 mock `api.del`，覆盖：

1. 标题“删除健康档案”。
2. 正文含目标成员名称和“此操作无法撤销”。
3. 点击“取消”只关闭，不调用 API。
4. 点击“确认删除”调用 `/api/members/member-a`，成功后调用 `onDeleted(member-a)`。
5. pending 时显示“删除中…”，确认按钮 disabled；Dialog 的关闭事件被忽略。
6. reject 时显示“删除失败，请重试”，弹窗保持打开。

建议组件接口：

```ts
interface DeleteMemberDialogProps {
  member: MemberSummary | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onDeleted: (memberId: string) => void;
}
```

- [ ] **Step 2：运行删除弹窗 RED**

```bash
pnpm --filter @medory/web test -- src/features/members/DeleteMemberDialog.test.tsx
```

Expected: FAIL，组件不存在。

- [ ] **Step 3：实现删除确认弹窗**

- 使用现有 `Dialog`、`DialogDescription`、`DialogFooter`、`Button`。
- `Button variant="destructive"` 文案“确认删除”/“删除中…”。
- pending 时 `onOpenChange` 忽略 false。
- success 顺序：调用 `onDeleted(member.id)`，再 `onOpenChange(false)`。
- failure 保留弹窗并显示错误。
- 禁止 `onInteractOutside` / `onEscapeKeyDown` 在 pending 时关闭；如果现有 `DialogContent` 透传 props，直接在该组件传 handler。

- [ ] **Step 4：运行删除弹窗 GREEN**

```bash
pnpm --filter @medory/web test -- src/features/members/DeleteMemberDialog.test.tsx
```

Expected: 全部通过。

- [ ] **Step 5：先写 `AppShell` 路由行为失败测试**

在 `AppShell.test.tsx` mock `useMe/useLogout/useMembers` 和弹窗子组件，或用 QueryClient + mocked API 做轻量集成。至少覆盖：

1. 展开态传入 active member 与 edit/delete callbacks。
2. 收起后显示“新建档案”和“打开档案菜单”两个 icon 入口。
3. 点击收起态新建按钮打开 create mode 表单。
4. 编辑回调打开 edit mode 表单并传正确成员。
5. 删除当前成员后的 `onDeleted(currentId)` 导航 `/`。
6. 删除非当前成员后的 `onDeleted(otherId)` 不改变当前 URL。
7. 成员数量变成 0 且根路径时显示现有空状态。

不要只断言内部 state；通过可见文案、组件 props 或 MemoryRouter location 断言行为。

- [ ] **Step 6：运行 AppShell RED**

```bash
pnpm --filter @medory/web test -- src/routes/AppShell.test.tsx
```

Expected: FAIL，因为集成尚未实现。

- [ ] **Step 7：改造 `AppShell`**

新增状态：

```ts
const [createOpen, setCreateOpen] = useState(false);
const [editingMember, setEditingMember] = useState<MemberSummary | null>(null);
const [deletingMember, setDeletingMember] = useState<MemberSummary | null>(null);
```

新增 `navigate = useNavigate()`，删除成功 handler：

```ts
function handleDeleted(deletedMemberId: string) {
  if (deletedMemberId === memberId) navigate("/");
  setDeletingMember(null);
}
```

展开态：

```tsx
<MemberTree
  members={members}
  activeMemberId={memberId}
  onEdit={setEditingMember}
  onDelete={setDeletingMember}
/>
```

收起态顶部按钮顺序：

- `PanelLeft` 展开按钮。
- `Plus` 新建按钮，`aria-label="新建档案"`。
- `CollapsedMemberMenu` 档案按钮。

弹窗：

```tsx
<MemberFormDialog mode="create" open={createOpen} onOpenChange={setCreateOpen} />
{editingMember && (
  <MemberFormDialog
    mode="edit"
    member={editingMember}
    open
    onOpenChange={(open) => !open && setEditingMember(null)}
  />
)}
<DeleteMemberDialog
  member={deletingMember}
  open={deletingMember !== null}
  onOpenChange={(open) => !open && setDeletingMember(null)}
  onDeleted={handleDeleted}
/>
```

删除/替换旧 `CreateMemberDialog` import。若 Task 2 留了兼容 wrapper，此时删除 wrapper 文件。

- [ ] **Step 8：运行 AppShell GREEN 与全部 Web 测试**

```bash
pnpm --filter @medory/web test
pnpm --filter @medory/web typecheck
```

Expected: 全部 Web tests 通过；typecheck 通过。

- [ ] **Step 9：执行前端构建和 API 隔离回归**

```bash
pnpm build:web
pnpm --filter @medory/api test -- test/isolation.test.ts
```

Expected: build 成功；隔离红线 5/5 通过。

- [ ] **Step 10：记录任务检查点但不提交**

```bash
git diff --check
git status --short
```

不执行 commit。

---

## Task 5：真实浏览器验收、终审与 Task 12 联合提交

**Files:**
- Modify: `CLAUDE.md`
- Verify: all changed files from Task 12 + this plan
- Commit: all intended M1 completion files in one commit

**Interfaces:**
- Consumes: Tasks 1–4 完整实现、Task 12 已部署配置、当前 M1 SDD 记录。
- Produces: 浏览器验收通过、全套验证通过、整分支终审 clean、一个包含 Task 12 与成员管理功能的最终 commit。

- [ ] **Step 1：更新 `CLAUDE.md` 的真实状态与命令**

只更新已经由代码和验证证明的事实：

- M1 认证、成员 CRUD（含编辑/删除 UI）、应用外壳、Static Assets 同域部署均完成。
- `pnpm test` 同时运行 API 与 Web tests。
- `pnpm run verify` 为全 workspace typecheck + API/Web tests。
- 保留 Workers Static Assets 单 Worker部署命令和隔离红线。

不得把 M2 标为进行中，除非用户另行启动 M2。

- [ ] **Step 2：启动本地应用进行浏览器验收**

```bash
pnpm --filter @medory/api migrate:local
pnpm dev:api
pnpm dev:web
```

使用 Chrome DevTools，按 spec 第 9.2 节逐项验证：

1. 展开态普通成员默认隐藏三点；Hover 显示；当前成员持续显示。
2. 编辑弹窗标题、完整预填、保存及刷新持久化。
3. 删除取消无副作用。
4. 删除非当前成员不改变当前路由。
5. 删除当前成员导航 `/`，剩余/无成员状态正确。
6. 收起态只显示展开、新建、档案顶部按钮。
7. 档案按钮右侧浮层、成员导航、Hover 三点及编辑/删除均正确。
8. 键盘 focus、Escape、外部点击行为正确。

- [ ] **Step 3：验证账号隔离旅程**

- 账号 A 创建两个成员并编辑其中一位。
- 登出 A，登录账号 B。
- B 的展开树和收起态浮层均不得出现 A 的成员。
- B 不能通过 A 的已知 URL 读取、编辑或删除 A 成员。
- 登出/登录切换期间不得短暂显示 A 的缓存数据。

- [ ] **Step 4：运行 fresh 全量验证**

```bash
pnpm run verify
pnpm build:web
pnpm --filter @medory/api exec wrangler deploy --dry-run
git diff --check
```

Expected:

- 所有 workspace typecheck 通过。
- API 28 条及 5 条隔离红线通过。
- 所有新增 Web tests 通过。
- Web production build 成功。
- Wrangler 4 dry-run 识别 D1 与 ASSETS bindings。
- 无 whitespace errors。

- [ ] **Step 5：做任务级与整分支代码评审**

按 `superpowers:requesting-code-review` 审查：

- 三点按钮显示规则和事件传播。
- Radix menu/popover 可访问性和层级。
- 表单 hooks 顺序、成员切换初始化和 payload。
- 删除 cache、当前/非当前成员导航。
- 跨账号缓存隔离不回退。
- Task 12 的 Static Assets、Vitest config 解耦和 CI。

所有 Critical/Important 必须修复并 scoped re-review；Minor 需明确裁决是否阻塞 M1。

- [ ] **Step 6：审查最终 staged 范围，排除临时产物和秘密**

先查看：

```bash
git status --short
git diff --stat
git diff --check
git diff -- . ':!pnpm-lock.yaml'
```

必须纳入：

- Task 12：`apps/api/wrangler.toml`、`apps/api/vitest.config.ts`、根 scripts/CI、跨账号 Query cache 测试修复、`CLAUDE.md`、计划/规格的既有约束更新。
- 本计划：成员表单、菜单、收起态浮层、删除弹窗、hooks、测试、依赖和本 spec/plan。

必须排除：

- `.dev.vars`、任何 Secret 临时文件。
- `apps/web/dist`。
- `.superpowers/sdd/` review diff/report 临时工件（目录本应 gitignored）。
- 浏览器截图，除非用户明确要求纳入文档。

- [ ] **Step 7：与 Task 12 一起创建唯一最终 commit**

在确认所有 intended 文件后执行：

```bash
git add \
  .github/workflows/ci.yml \
  .gitignore \
  CLAUDE.md \
  package.json \
  pnpm-lock.yaml \
  apps/api/vitest.config.ts \
  apps/api/wrangler.toml \
  apps/web/package.json \
  apps/web/vite.config.ts \
  apps/web/src/components/ui \
  apps/web/src/features/auth/useAuth.ts \
  apps/web/src/features/auth/useAuth.test.ts \
  apps/web/src/features/members \
  apps/web/src/routes/AppShell.tsx \
  apps/web/src/routes/AppShell.test.tsx \
  docs/superpowers/specs/2026-08-13-member-edit-delete-sidebar-design.md \
  docs/superpowers/plans/2026-08-13-member-edit-delete-sidebar.md \
  docs/superpowers/plans/2026-08-10-m1-auth-members-shell.md

git diff --cached --check
git diff --cached --stat

git commit -m "feat(m1): 完成同域部署与成员档案编辑删除

Co-Authored-By: Claude Opus 4.8 <noreply@anthropic.com>"
```

如果 `git status` 显示其他经用户授权且属于 Task 12/M1 收尾的 intended 文件，先逐个审阅后再显式 `git add`；禁止使用未经审查的 `git add -A`。

- [ ] **Step 8：提交后最终验证**

```bash
pnpm run verify
pnpm build:web
git status --short
git show --stat --oneline --decorate HEAD
```

Expected: tests/typecheck/build 全绿；工作区无遗漏的 intended 变更；HEAD 是上述联合 commit。

---

## 计划自审结论

- **规格覆盖：** 展开态/收起态入口、Hover/focus/选中显示、编辑完整字段、删除确认、当前/非当前删除导航、缓存清理、隔离、自动化和浏览器验收均映射到明确任务。
- **类型一致性：** `MemberSummary` 贯穿成员行、编辑和删除目标；edit mutation 明确携带 `{ memberId, input }`；delete mutation 继续以 `memberId: string` 为变量。
- **提交约束：** 已按用户要求取消所有中间 commit，只在 Task 5 与 Task 12 一起提交一次。
- **范围控制：** 不改 API 契约、不新增健康字段、不提前进入 M2/M3。
- **计划完整性检查：** 未发现未决标记或不可执行步骤。
