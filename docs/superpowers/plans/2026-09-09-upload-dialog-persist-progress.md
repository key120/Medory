# 上传弹窗进度持久 + 解析终态即移除 实现计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 上传弹窗持久显示在途项（关闭再打开仍在），某项对应文档进入解析终态（done/partial/failed）即自动移除；上传失败项保留带重试。服务端零改动。

**Architecture:** 队列（`useUploadQueue`）新增 `removeItem` 与纯函数 `completedLocalIds`；`UploadProvider` 读共享 `useDocuments` 派生 `parseStatusByDocId`，用一个 effect 对已进入终态的项调用 `removeItem`，并移除 `openUploadDialog` 的 `reset` 调用；`UploadQueueList` 用 `parseStatusByDocId` 展示解析状态。解析状态实时性由资料页既有的 `useParseEvents` SSE 保障（弹窗仅在资料页可见）。

**Tech Stack:** React 18 + TanStack Query v5 + TypeScript；vitest + Testing Library（jsdom）。

## Global Constraints

- 服务端零改动（不动 `apps/api`、迁移、`wrangler.toml`、隔离逻辑）。不改 SSE 协议。
- 移除规则：项对应文档 `parse_status ∈ {done, partial, failed}` 即移除；`pending`/`processing` 及上传进行中保留；`phase === "error"`（上传失败，非解析失败）**保留带重试**、不因 parse_status 移除。
- 会话内内存态：不做 storage 持久化；切成员/刷新随 `UploadProvider`（`key={memberId}`）重建而清空。
- `parseStatusByDocId` 类型为 `Map<string, ParseStatus>`（`ParseStatus` 来自 `@medory/shared`）。
- 门禁：每个 Task 结束跑其改动的测试文件；全部完成后 `pnpm run verify` exit 0（判读要看文件数/用例数**和** exit code；api 段出现 `Isolated storage failed` 说明汇总被截断）。
- 提交 trailer：`Co-Authored-By: Claude Opus 4.8 (1M context) <noreply@anthropic.com>`；每个 Task 只 `git add` 本任务目标文件。

---

### Task 1: `useUploadQueue` —— 新增 `removeItem` 与 `completedLocalIds`

**Files:**
- Modify: `apps/web/src/features/documents/useUploadQueue.ts`
- Test: `apps/web/src/features/documents/useUploadQueue.test.ts`

**Interfaces:**
- Consumes：无（`reset` 本任务**保留不动**，其移除在 Task 3 与「移除最后调用点」原子进行，避免中间态断裂）。
- Produces（Task 3 依赖）：
  - queue 返回值新增 `removeItem(localId: string): void` —— 从 `items` 移除该行并 `filesRef.current.delete(localId)`；未知 localId 静默 no-op。
  - 导出纯函数 `completedLocalIds(items: UploadQueueItem[], parseStatusByDocId: Map<string, ParseStatus>): string[]` —— 返回「有 `documentId` 且其 `parse_status ∈ {done,partial,failed}`」的项的 `localId`。

- [ ] **Step 1: 写失败测试**

在 `apps/web/src/features/documents/useUploadQueue.test.ts` 顶部 import 处加入（文件已 import vi/act/renderHook/waitFor）：
```ts
import { completedLocalIds } from "./useUploadQueue";
import type { UploadQueueItem } from "./useUploadQueue";
```
在 `describe("useUploadQueue", ...)` 内追加用例：
```ts
  it("removeItem 删除该行并清掉其 File 缓存（删后无法再 retry）", async () => {
    uploadFileMock.mockResolvedValue({ documentId: "doc-x", duplicate: false, duplicateStatus: null });
    const qc = new QueryClient();
    const { result } = renderHook(() => useUploadQueue("member-1"), { wrapper: wrapper(qc) });

    await act(async () => {
      result.current.enqueue([fileOf("a.jpg"), fileOf("b.jpg")]);
    });
    await waitFor(() => expect(result.current.items).toHaveLength(2));
    const target = result.current.items[0].localId;

    await act(async () => {
      result.current.removeItem(target);
    });
    expect(result.current.items).toHaveLength(1);
    expect(result.current.items.find((i) => i.localId === target)).toBeUndefined();

    // File 缓存已清 ⇒ retry 该 localId 静默无操作，不再触发上传
    uploadFileMock.mockClear();
    await act(async () => {
      result.current.removeItem("不存在"); // 未知 id 安全 no-op
      result.current.retry(target);
    });
    expect(result.current.items).toHaveLength(1);
    expect(uploadFileMock).not.toHaveBeenCalled();
  });

  it("completedLocalIds 只挑出文档已进终态的项", () => {
    const mk = (localId: string, documentId: string | null): UploadQueueItem => ({
      localId,
      fileName: `${localId}.jpg`,
      phase: documentId ? "queued" : "uploading",
      percent: documentId ? 100 : 40,
      documentId,
      error: null,
    });
    const items = [mk("l1", "d1"), mk("l2", "d2"), mk("l3", "d3"), mk("l4", "d4"), mk("l5", null)];
    const map = new Map<string, import("@medory/shared").ParseStatus>([
      ["d1", "done"],
      ["d2", "partial"],
      ["d3", "failed"],
      ["d4", "processing"],
    ]);
    // done/partial/failed → 入选；processing → 不选；无 documentId → 不选；不在 map（如已删）→ 不选
    expect(completedLocalIds(items, map).sort()).toEqual(["l1", "l2", "l3"]);
    expect(completedLocalIds([], map)).toEqual([]);
  });
```

- [ ] **Step 2: 运行测试确认失败**

Run: `pnpm --filter @medory/web test src/features/documents/useUploadQueue.test.ts`
Expected: FAIL —— `removeItem` 未定义、`completedLocalIds` 未导出。

- [ ] **Step 3: 实现**

在 `apps/web/src/features/documents/useUploadQueue.ts`：
1. 顶部 import 加 `ParseStatus`：把现有 `import { MAX_FILES_PER_BATCH } from "@medory/shared";`（若上一功能已删则无此行）之外，新增
```ts
import type { ParseStatus } from "@medory/shared";
```
2. 文件内（`useUploadQueue` 之外，模块级）加入纯函数：
```ts
const PARSE_TERMINAL: ReadonlySet<ParseStatus> = new Set<ParseStatus>(["done", "partial", "failed"]);

/**
 * 挑出「已上传（有 documentId）且其文档已进入解析终态」的项的 localId。
 * 上传失败项 documentId 为 null，天然不入选（保留带重试）；文档尚未出现在 map 中
 * （刚上传、列表未重取）也不入选（仍进行中）。纯函数，供 UploadProvider 的移除 effect 使用。
 */
export function completedLocalIds(
  items: UploadQueueItem[],
  parseStatusByDocId: Map<string, ParseStatus>,
): string[] {
  const out: string[] = [];
  for (const item of items) {
    if (item.documentId === null) continue;
    const status = parseStatusByDocId.get(item.documentId);
    if (status !== undefined && PARSE_TERMINAL.has(status)) out.push(item.localId);
  }
  return out;
}
```
3. 在 `useUploadQueue` 内、`retry` 附近加入 `removeItem`（`filesRef`/`mounted` 已存在）：
```ts
  /** 移除单行并清掉其 File 缓存（解析终态由 UploadProvider 检测后调用）。未知 localId 安全 no-op。 */
  const removeItem = useCallback((localId: string) => {
    if (!mounted.current) return;
    filesRef.current.delete(localId);
    setItems((current) => current.filter((item) => item.localId !== localId));
  }, []);
```
4. 在 return 的对象里加入 `removeItem`：`return { enqueue, retry, reset, removeItem, items, isUploading: activeCount > 0 };`

- [ ] **Step 4: 运行测试确认通过**

Run: `pnpm --filter @medory/web test src/features/documents/useUploadQueue.test.ts`
Expected: PASS（新增 2 用例 + 既有全过；`reset` 相关用例本任务保留、仍通过）。

- [ ] **Step 5: 提交**

```bash
git add apps/web/src/features/documents/useUploadQueue.ts apps/web/src/features/documents/useUploadQueue.test.ts
git commit -m "feat(web): add removeItem and completedLocalIds to useUploadQueue

为上传弹窗的「解析终态即移除」铺路：新增 removeItem（删行 + 清 File 缓存，未知 id no-op）
与纯函数 completedLocalIds（挑出有 documentId 且文档 parse_status∈{done,partial,failed}
的项）。reset 本次保留，其移除随最后调用点在接线任务原子进行。

Co-Authored-By: Claude Opus 4.8 (1M context) <noreply@anthropic.com>"
```

---

### Task 2: `UploadQueueList` —— 展示解析状态 + 汇总行

**Files:**
- Modify: `apps/web/src/features/documents/UploadQueueList.tsx`
- Test: `apps/web/src/features/documents/UploadQueueList.test.tsx`

**Interfaces:**
- Consumes：无（纯展示，接 props）。
- Produces（Task 3 传入）：`UploadQueueList` 新增**可选** prop `parseStatusByDocId?: Map<string, ParseStatus>`（默认空 Map）。

- [ ] **Step 1: 写失败测试**

在 `apps/web/src/features/documents/UploadQueueList.test.tsx` 追加用例（`item()` 工厂已存在，默认 `documentId: null`）：
```ts
  it("已上传项按 parseStatusByDocId 显示解析状态", () => {
    const map = new Map<import("@medory/shared").ParseStatus | string, import("@medory/shared").ParseStatus>();
    (map as Map<string, import("@medory/shared").ParseStatus>).set("doc-1", "processing");
    render(
      <UploadQueueList
        items={[item({ phase: "queued", percent: 100, documentId: "doc-1" })]}
        onRetry={vi.fn()}
        parseStatusByDocId={map as Map<string, import("@medory/shared").ParseStatus>}
      />,
    );
    expect(screen.getByText("解析中")).toBeTruthy();
  });

  it("已上传项在 map 里为 pending 时显示等待解析", () => {
    const map = new Map<string, import("@medory/shared").ParseStatus>([["doc-2", "pending"]]);
    render(
      <UploadQueueList
        items={[item({ phase: "queued", percent: 100, documentId: "doc-2" })]}
        onRetry={vi.fn()}
        parseStatusByDocId={map}
      />,
    );
    expect(screen.getByText("等待解析")).toBeTruthy();
  });
```
并把既有「摘要用 aria-live=polite」用例的文案断言改为新格式（该用例渲染两个 `uploading` 项）：断言 `screen.getByTestId("upload-queue-summary").textContent` 包含 `"共 2 份"` 与 `"上传中 2"`（不再断言「已提交 0 份」）。

- [ ] **Step 2: 运行测试确认失败**

Run: `pnpm --filter @medory/web test src/features/documents/UploadQueueList.test.tsx`
Expected: FAIL —— 新用例找不到「解析中」/「等待解析」（当前恒显示 PHASE_LABELS.queued「已提交，等待解析」），且摘要断言不匹配。

- [ ] **Step 3: 实现**

在 `apps/web/src/features/documents/UploadQueueList.tsx`：
1. import：`import type { ParseStatus } from "@medory/shared";` 与 `import { PARSE_STATUS_LABELS } from "./docLabels";`。
2. props 接口加可选项：
```ts
interface UploadQueueListProps {
  items: UploadQueueItem[];
  onRetry: (localId: string) => void;
  parseStatusByDocId?: Map<string, ParseStatus>;
}
```
3. 组件签名解构默认值：`export function UploadQueueList({ items, onRetry, parseStatusByDocId = new Map() }: UploadQueueListProps) {`
4. 加一个每行状态文案函数（放组件外，模块级）：
```ts
const UPLOADING_PHASES = new Set<UploadQueueItem["phase"]>(["preparing", "uploading", "completing"]);

/** 行状态文案：上传阶段用 PHASE_LABELS；已上传项优先用文档解析状态（等待解析/解析中）。 */
function rowStatusLabel(item: UploadQueueItem, parseStatusByDocId: Map<string, ParseStatus>): string {
  if (item.phase === "error" || UPLOADING_PHASES.has(item.phase)) return PHASE_LABELS[item.phase];
  const status = item.documentId ? parseStatusByDocId.get(item.documentId) : undefined;
  return status ? PARSE_STATUS_LABELS[status] : PHASE_LABELS[item.phase];
}
```
5. 行内把 `{PHASE_LABELS[item.phase]}` 改为 `{rowStatusLabel(item, parseStatusByDocId)}`（错误色判定仍按 `item.phase === "error"` 不变）。
6. 汇总行替换：
```tsx
  const uploading = items.filter((i) => UPLOADING_PHASES.has(i.phase)).length;
  const failed = items.filter((i) => i.phase === "error").length;
  const parsing = items.filter(
    (i) => i.documentId != null && parseStatusByDocId.get(i.documentId) === "processing",
  ).length;
  const waiting = items.length - uploading - failed - parsing;
  const segments = [
    uploading > 0 ? `上传中 ${uploading}` : null,
    waiting > 0 ? `等待解析 ${waiting}` : null,
    parsing > 0 ? `解析中 ${parsing}` : null,
    failed > 0 ? `失败 ${failed}` : null,
  ].filter(Boolean);
```
把摘要 `<p>` 内容改为 `共 {items.length} 份{segments.length ? ` · ${segments.join(" · ")}` : ""}`。

- [ ] **Step 4: 运行测试确认通过**

Run: `pnpm --filter @medory/web test src/features/documents/UploadQueueList.test.tsx`
Expected: PASS（新增 2 用例 + 改后的摘要用例 + 既有用例——既有用例不传 `parseStatusByDocId`，默认空 Map、`documentId:null`，行状态回落 PHASE_LABELS，`duplicate` 用例仍显示「已存在，未重复上传」）。

- [ ] **Step 5: 提交**

```bash
git add apps/web/src/features/documents/UploadQueueList.tsx apps/web/src/features/documents/UploadQueueList.test.tsx
git commit -m "feat(web): show parse status in the upload queue list

UploadQueueList 新增可选 parseStatusByDocId：已上传项按文档解析状态显示「等待解析/解析中」
（回落到上传阶段文案），汇总行改为反映实时集合（上传中/等待解析/解析中/失败，0 段省略）。
纯展示改动，parseStatusByDocId 缺省为空 Map、既有调用与测试不受影响。

Co-Authored-By: Claude Opus 4.8 (1M context) <noreply@anthropic.com>"
```

---

### Task 3: `UploadProvider` —— 接入解析状态、终态移除、去掉 reset

**Files:**
- Modify: `apps/web/src/features/documents/UploadProvider.tsx`
- Modify: `apps/web/src/features/documents/useUploadQueue.ts`（移除现已无调用点的 `reset`）
- Modify: `apps/web/src/features/documents/useUploadQueue.test.ts`（移除两条 `reset` 用例）
- Test: `apps/web/src/features/documents/UploadProvider.test.tsx`（新建）

**Interfaces:**
- Consumes：Task 1 的 `removeItem` / `completedLocalIds`；Task 2 的 `UploadQueueList` 的 `parseStatusByDocId` prop；`useDocuments(memberId)`（`./useDocuments`）。
- Produces：`openUploadDialog` 不再 `reset`；`UploadProvider` 上传项在其文档进终态时自动移除。

- [ ] **Step 1: 写失败测试（新建 UploadProvider.test.tsx）**

写入 `apps/web/src/features/documents/UploadProvider.test.tsx`：
```tsx
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { DocumentSummary, ParseStatus } from "@medory/shared";
import { UploadProvider, useUpload } from "./UploadProvider";

// 队列被编排，uploadFile mock 掉；useDocuments mock 掉以受控喂 parse_status。
const uploadFileMock = vi.hoisted(() => vi.fn());
vi.mock("./uploadFile", () => ({ uploadFile: uploadFileMock }));
const useDocumentsMock = vi.hoisted(() => vi.fn());
vi.mock("./useDocuments", async (orig) => ({
  ...(await orig<typeof import("./useDocuments")>()),
  useDocuments: useDocumentsMock,
}));

function docs(status: ParseStatus): { data: DocumentSummary[] } {
  return {
    data: [
      {
        id: "doc-a",
        member_id: "member-1",
        file_name: "a.jpg",
        mime_type: "image/jpeg",
        doc_type: null,
        doc_date: null,
        institution: null,
        summary: null,
        parse_status: status,
        parse_error: null,
        created_at: 1,
      } as unknown as DocumentSummary,
    ],
  };
}

function Consumer() {
  const { openUploadDialog, enqueue } = useUpload();
  return (
    <div>
      <button onClick={() => openUploadDialog()}>open</button>
      <button onClick={() => enqueue([new File(["x"], "a.jpg", { type: "image/jpeg" })])}>add</button>
    </div>
  );
}

function renderProvider() {
  const qc = new QueryClient();
  return render(
    <QueryClientProvider client={qc}>
      <UploadProvider memberId="member-1">
        <Consumer />
      </UploadProvider>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  uploadFileMock.mockReset();
  uploadFileMock.mockResolvedValue({ documentId: "doc-a", duplicate: false, duplicateStatus: null });
  useDocumentsMock.mockReset();
  useDocumentsMock.mockReturnValue(docs("processing"));
});
afterEach(() => vi.clearAllMocks());

describe("UploadProvider", () => {
  it("文档进入 done 时对应上传项被移除", async () => {
    const user = userEvent.setup();
    renderProvider();
    await user.click(screen.getByText("open"));
    await user.click(screen.getByText("add"));
    // 上传完成、文档 processing → 行在，显示「解析中」
    await waitFor(() => expect(screen.getByText("a.jpg")).toBeTruthy());
    expect(screen.getByText("解析中")).toBeTruthy();

    // 文档转 done → effect 调 removeItem → 行消失
    await act(async () => {
      useDocumentsMock.mockReturnValue(docs("done"));
    });
    await waitFor(() => expect(screen.queryByText("a.jpg")).toBeNull());
  });

  it("再次打开弹窗不清空在途项（不再 reset）", async () => {
    useDocumentsMock.mockReturnValue(docs("processing"));
    const user = userEvent.setup();
    renderProvider();
    await user.click(screen.getByText("open"));
    await user.click(screen.getByText("add"));
    await waitFor(() => expect(screen.getByText("a.jpg")).toBeTruthy());

    // 关闭再打开：行仍在（旧实现会因 reset 清空）
    await user.keyboard("{Escape}");
    await user.click(screen.getByText("open"));
    expect(screen.getByText("a.jpg")).toBeTruthy();
  });
});
```
说明：第一条里 `useDocumentsMock.mockReturnValue(docs("done"))` 后需要一次重渲染让 effect 观察到新值——`act` 包裹的状态变化（此处 add 后队列/弹窗仍在渲染循环）通常足以触发；若实测未重渲，改为在 mock 更新后触发一次无害交互（如再次点击 open）促使 provider 重渲。实现完成后按实际调整该触发方式，但断言不变。

- [ ] **Step 2: 运行测试确认失败**

Run: `pnpm --filter @medory/web test src/features/documents/UploadProvider.test.tsx`
Expected: FAIL —— 当前 provider 不读 useDocuments、不移除项，且 `openUploadDialog` 仍 `reset` 清空。

- [ ] **Step 3: 实现 provider 接线**

在 `apps/web/src/features/documents/UploadProvider.tsx`：
1. import：
```ts
import { useEffect, useMemo } from "react";
import type { ParseStatus } from "@medory/shared";
import { useDocuments } from "./useDocuments";
import { completedLocalIds } from "./useUploadQueue";
```
（保留既有 `createContext/useContext/useState/type ReactNode` 等 import。）
2. `UploadProvider` 体内，`const queue = useUploadQueue(memberId);` 之后加：
```ts
  const { data: documents = [] } = useDocuments(memberId);
  const parseStatusByDocId = useMemo(
    () => new Map<string, ParseStatus>(documents.map((doc) => [doc.id, doc.parse_status])),
    [documents],
  );
  // 某项对应文档进入解析终态即移除（先完成先消失）。removeItem 稳定，items/map 变化时重算。
  useEffect(() => {
    for (const localId of completedLocalIds(queue.items, parseStatusByDocId)) {
      queue.removeItem(localId);
    }
  }, [parseStatusByDocId, queue.items, queue.removeItem]);
```
3. `openUploadDialog` 去掉 `queue.reset()`，只保留 `setOpen(true)`（注释相应更新为「不再清空，持久显示在途项，终态项由 effect 自动移除」）。`useMemo` 依赖数组里把 `queue.reset` 换成 `queue.removeItem`（若原依赖列了 reset）。
4. 把 `parseStatusByDocId` 传给列表：`<UploadQueueList items={queue.items} onRetry={queue.retry} parseStatusByDocId={parseStatusByDocId} />`。

在 `apps/web/src/features/documents/useUploadQueue.ts`：删除 `reset` 的 `useCallback` 定义与 return 中的 `reset`（现已无调用点）。

在 `apps/web/src/features/documents/useUploadQueue.test.ts`：删除两条 `reset` 用例（「reset 清空全部展示项」「reset 后旧 localId 无法再 retry」）。

- [ ] **Step 4: 运行测试确认通过**

Run:
```bash
pnpm --filter @medory/web test src/features/documents/UploadProvider.test.tsx src/features/documents/useUploadQueue.test.ts
pnpm --filter @medory/web typecheck
```
Expected: PASS；typecheck 无 `reset` 残留引用错误。

- [ ] **Step 5: 全量门禁**

Run: `pnpm run verify`
Expected: exit 0（shared/api 计数不变；web 文件数 +1（新增 `UploadProvider.test.tsx`），用例数增加）。若 `MemberView.test`/`MemberDocumentsView.test`/`AppShell.test` 因 provider 新增 `useDocuments` 观察者而报未 mock 的网络调用，按其既有 mock 方式补 `/api/members/:id/documents` 的返回（这些测试已在 provider 内运行 useUploadQueue，补文档查询是同类处理）。

- [ ] **Step 6: 提交**

```bash
git add apps/web/src/features/documents/UploadProvider.tsx apps/web/src/features/documents/UploadProvider.test.tsx apps/web/src/features/documents/useUploadQueue.ts apps/web/src/features/documents/useUploadQueue.test.ts
git commit -m "feat(web): upload dialog persists in-flight items, clears on parse-terminal

UploadProvider 读共享 useDocuments 派生 parseStatusByDocId，用 effect 对进入解析终态
(done/partial/failed)的上传项调用 removeItem（先完成先消失）；openUploadDialog 不再 reset，
在途项跨关闭/打开持久显示；parseStatusByDocId 下传给列表展示解析状态。移除现已无调用点的
queue.reset 及其两条用例。服务端零改动。

Co-Authored-By: Claude Opus 4.8 (1M context) <noreply@anthropic.com>"
```

---

### Task 4: 真机端到端验证（无代码，人工）

- [ ] **Step 1: 构建并部署**（纯前端，无迁移）
```bash
pnpm build:web
cd apps/api && npx wrangler deploy
```
- [ ] **Step 2: 浏览器验证**（shell 不可达 `*.workers.dev`）
  - 上传一份资料，趁「上传中/等待解析/解析中」时关闭上传弹窗、再打开 → 进度项仍在。
  - 等其解析到「已完成」→ 该项从弹窗消失；多份时先解析完成的先消失。
  - 制造一次上传失败（或断网）→ 该项保留、带「重新上传」，不随解析状态消失。
  - 切换成员 → 上一位成员的进度项不串到新成员的弹窗。
- [ ] **Step 3: 记账本**：在 `.superpowers/sdd/2026-09-02-m3-feature-polish/progress.md` 追加一节，记提交、线上版本、真机结论。

---

## Self-Review

- **Spec 覆盖**：①持久显示（不 reset）→ Task 3 去 `openUploadDialog` 的 reset + 「打开不清空」用例；②终态即移除 → Task 1 `completedLocalIds` + Task 3 effect + removeItem；③上传失败保留带重试 → `completedLocalIds` 跳过 documentId=null，Task 3 effect 不碰 error 项；④展示解析状态 → Task 2；⑤会话内内存态 → 依赖 `UploadProvider key={memberId}` 重建（现状，无需改）；⑥解析状态就地取用不搬 SSE → Task 3 读共享 `useDocuments`。均有任务。
- **占位扫描**：无 TBD/TODO；代码步骤均给完整代码；Task 4 为明确人工清单。Task 3 Step 1 的「触发重渲」说明给了确定的回退做法，非占位。
- **类型一致**：`removeItem(localId: string): void`、`completedLocalIds(items, Map<string,ParseStatus>): string[]`、`parseStatusByDocId?: Map<string, ParseStatus>` 三处签名在 Task 1 定义、Task 2/3 同名同形消费；`reset` 的移除集中在 Task 3（连同其最后调用点与用例），中间任务不出现悬空引用。
