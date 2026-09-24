# 健康资料批量管理与弹窗按钮布局 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 在健康资料页新增「批量管理」多选模式（批量解析/下载/删除），并把资料预览弹窗的「重试解析」按钮迁到左侧原件区底部居左。

**Architecture:** 前端选择状态归 `DocumentGrid` 内部管理，卡片与分组 checkbox 通过可选 props 注入且默认不改变现有行为；批量解析/删除逐个复用现有单文件端点，批量下载新增后端 `POST …/documents/download` 用 fflate 打包 zip；reparse 端点放宽接受 `done` 状态但隔离三重谓词不动。

**Tech Stack:** React 18 + TanStack Query v5 + Tailwind v3（web）；Hono on Workers + fflate（api）；Zod schema 在 `packages/shared`（api 侧不能直接 import zod）。

**Spec:** [docs/superpowers/specs/2026-09-15-document-batch-management-design.md](../specs/2026-09-15-document-batch-management-design.md)

## Global Constraints

- **成员隔离红线不放宽**：`apps/api/test/isolation.test.ts` 只能加强不能放宽；所有健康数据查询带 `member_id` + `user_id` 三重作用域，查不到 fail-closed。
- **api 不能直接 import zod**：新 schema 必须在 `packages/shared` 导出成品，经 barrel `src/index.ts`（已 `export * from "./document"`）。
- **同域路由**：新后端路径必须以 `/api` 开头；静态子路径（`/download`）绝不能落在 `/:docId` 通配之后——挂在 `documents` 前缀下、注册次序无冲突（`/download` 无路径参数，Hono 精确匹配优先）。
- **测试过滤不加 `--`**：`pnpm --filter <pkg> test <path>`；api 侧用例过滤 `-t` 只能用 ASCII。
- **MAX_FILE_BYTES = 10MB**（`packages/shared/src/document.ts` 已钉住）；Worker 128MB 内存上限不可配置。
- **判读 api 测试结果**：核对文件数/用例数 + exit code，出现 `Isolated storage failed` 时汇总会少报。
- **commit trailer**：`Co-Authored-By: Claude Opus 4.8 (1M context) <noreply@anthropic.com>`（用当前模型标识）。
- **提交只显式 add 本任务目标文件**；工作区既存的 `docs/superpowers/specs/2026-08-07-medory-design.md` 等无关改动不纳入。

---

## File Structure

- `packages/shared/src/document.ts`（修改）：新增 `batchDownloadRequestSchema` + 类型。
- `apps/api/src/routes/documents.ts`（修改）：新增 `POST /download` handler；`/reparse` 状态集合加 `'done'`。
- `apps/api/package.json`（修改）：新增 `fflate` 依赖。
- `apps/web/src/features/documents/DocumentCard.tsx`（修改）：新增可选选择 props + 右上角 checkbox。
- `apps/web/src/features/documents/DocumentGrid.tsx`（修改）：批量管理状态、工具栏两态、分组 checkbox、批量操作编排。
- `apps/web/src/features/documents/useDocuments.ts`（修改）：新增 `useBatchDownloadDocuments`。
- `apps/web/src/features/documents/DocumentPreviewDialog.tsx`（修改）：重试解析迁左栏底部。
- 对应 `*.test.ts(x)` 测试文件同步。

---

## Task 1: shared 批量下载请求 schema

**Files:**
- Modify: `packages/shared/src/document.ts`
- Test: `packages/shared/src/document.test.ts`

**Interfaces:**
- Produces: `batchDownloadRequestSchema`（Zod object，`{ document_ids: string[] }`，非空、≤100、每项非空字符串）；`type BatchDownloadRequest = z.infer<...>`。

- [ ] **Step 1: Write the failing test**

在 `packages/shared/src/document.test.ts` 末尾追加：

```typescript
import { batchDownloadRequestSchema } from "./document";

describe("batchDownloadRequestSchema", () => {
  it("接受非空 document_ids 数组", () => {
    const parsed = batchDownloadRequestSchema.parse({ document_ids: ["a", "b"] });
    expect(parsed.document_ids).toEqual(["a", "b"]);
  });

  it("空数组被拒绝", () => {
    expect(batchDownloadRequestSchema.safeParse({ document_ids: [] }).success).toBe(false);
  });

  it("超过 100 项被拒绝", () => {
    const ids = Array.from({ length: 101 }, (_, i) => `id-${i}`);
    expect(batchDownloadRequestSchema.safeParse({ document_ids: ids }).success).toBe(false);
  });

  it("含空字符串项被拒绝", () => {
    expect(batchDownloadRequestSchema.safeParse({ document_ids: ["a", ""] }).success).toBe(false);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm --filter @medory/shared test src/document.test.ts`
Expected: FAIL（`batchDownloadRequestSchema` 未导出）

- [ ] **Step 3: Write minimal implementation**

在 `packages/shared/src/document.ts` 末尾添加（`z` 已在文件顶部 import）：

```typescript
/** 批量下载请求：一组文档 id，服务端打包成 zip。上限 100 防滥用。 */
export const batchDownloadRequestSchema = z.object({
  document_ids: z.array(z.string().min(1)).min(1).max(100),
});
export type BatchDownloadRequest = z.infer<typeof batchDownloadRequestSchema>;
```

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm --filter @medory/shared test src/document.test.ts`
Expected: PASS（4 条新用例 + 既有全绿）

- [ ] **Step 5: Commit**

```bash
git add packages/shared/src/document.ts packages/shared/src/document.test.ts
git commit -m "feat(shared): add batchDownloadRequestSchema for zip download"
```

---

## Task 2: reparse 端点放宽接受 done

**Files:**
- Modify: `apps/api/src/routes/documents.ts:332-371`
- Test: `apps/api/test/routes/documents.test.ts`（`describe("reparse")` 内追加）

**Interfaces:**
- Consumes: 无（改现有端点）。
- Produces: `POST /:docId/reparse` 现接受 `failed`/`partial`/`done`，其余仍 409 `REPARSE_NOT_ALLOWED`；返回 `202 { document_id, parse_status: "processing" }` 不变。

- [ ] **Step 1: Write the failing test**

在 `apps/api/test/routes/documents.test.ts` 的 `describe("reparse")` 内追加两条：

```typescript
  it("done document reparse returns 202 and enqueues once", async () => {
    const u = await registerUser(app, env, "r3@example.com");
    const m = await createMemberFor(app, env, u.cookie, "档案");
    const doc = await seedPendingDocument(env, u.userId, m, "rp-3", "rz".padEnd(64, "0"));
    await env.DB.prepare("UPDATE documents SET parse_status='done' WHERE id=?").bind(doc.id).run();

    const sendSpy = vi.spyOn(env.PARSE_QUEUE, "send");
    const res = await app.request(
      `${docsBase(m)}/${doc.id}/reparse`,
      { method: "POST", headers: { cookie: u.cookie } },
      env
    );
    expect(res.status).toBe(202);
    expect((await rowById(doc.id))?.parse_status).toBe("processing");
    expect(sendSpy).toHaveBeenCalledTimes(1);
  });

  it("processing document reparse still 409", async () => {
    const u = await registerUser(app, env, "r4@example.com");
    const m = await createMemberFor(app, env, u.cookie, "档案");
    const doc = await seedPendingDocument(env, u.userId, m, "rp-4", "rw".padEnd(64, "0"));
    await env.DB.prepare("UPDATE documents SET parse_status='processing' WHERE id=?").bind(doc.id).run();

    const sendSpy = vi.spyOn(env.PARSE_QUEUE, "send");
    const res = await app.request(
      `${docsBase(m)}/${doc.id}/reparse`,
      { method: "POST", headers: { cookie: u.cookie } },
      env
    );
    expect(res.status).toBe(409);
    expect(sendSpy).not.toHaveBeenCalled();
  });
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm --filter @medory/api test test/routes/documents.test.ts -t "done document reparse"`
Expected: FAIL（现返回 409，因 `done` 不在允许集合）

- [ ] **Step 3: Write minimal implementation**

在 `apps/api/src/routes/documents.ts` 的 reparse handler 中，两处状态集合各加 `'done'`：

第 342-344 行的校验分支：

```typescript
  if (row.parse_status !== "failed" && row.parse_status !== "partial" && row.parse_status !== "done") {
    return c.json({ error: "REPARSE_NOT_ALLOWED" }, 409);
  }
```

第 345-351 行的 CAS `WHERE … parse_status IN (...)`：

```typescript
       AND parse_status IN ('failed', 'partial', 'done') AND deletion_requested=0
```

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm --filter @medory/api test test/routes/documents.test.ts`
Expected: PASS（新 2 条 + 既有 reparse 用例全绿，含「pending 仍 409」）

- [ ] **Step 5: Run isolation red-line**

Run: `pnpm --filter @medory/api test test/isolation.test.ts`
Expected: PASS（20 用例全绿，未因状态放宽受影响）

- [ ] **Step 6: Commit**

```bash
git add apps/api/src/routes/documents.ts apps/api/test/routes/documents.test.ts
git commit -m "feat(api): allow reparse of done documents for batch re-parse"
```

---

## Task 3: 后端批量下载端点（fflate 打包 zip）

**Files:**
- Modify: `apps/api/package.json`（加 `fflate`）
- Modify: `apps/api/src/routes/documents.ts`（新增 `POST /download` handler，挂 `requireMemberAccess`）
- Test: `apps/api/test/routes/documents.test.ts`（新 `describe("batch download")`）

**Interfaces:**
- Consumes: `batchDownloadRequestSchema`（Task 1）；`requireMemberAccess`；`c.env.BUCKET`。
- Produces: `POST /api/members/:memberId/documents/download`，请求体 `{ document_ids }`，返回 `application/zip` + `Content-Disposition: attachment; filename="健康资料.zip"`（含 `filename*` UTF-8）；越界 id 跳过；空/超量 400 `VALIDATION`；总大小 >100MB 返回 400 `BATCH_TOO_LARGE`。

- [ ] **Step 1: 安装 fflate 依赖**

Run:
```bash
pnpm --filter @medory/api add fflate
pnpm install --frozen-lockfile
```
Expected: 安装成功，无 `ERR_PNPM_IGNORED_BUILDS`（fflate 纯 JS 无安装期脚本）。若报 ignored builds，按提示登记 `pnpm-workspace.yaml` 的 `allowBuilds`。

- [ ] **Step 2: Write the failing test**

在 `apps/api/test/routes/documents.test.ts` 末尾新增（复用文件内既有 `seedPendingDocument`/`docsBase`/`registerUser`/`createMemberFor`；`seedPendingDocument` 已向 R2 播种对象）：

```typescript
import { unzipSync, strToU8 } from "fflate";

describe("batch download", () => {
  it("packs selected documents into a zip with 健康资料 filename", async () => {
    const u = await registerUser(app, env, "z1@example.com");
    const m = await createMemberFor(app, env, u.cookie, "档案");
    const d1 = await seedPendingDocument(env, u.userId, m, "报告A", "z1".padEnd(64, "0"));
    const d2 = await seedPendingDocument(env, u.userId, m, "报告B", "z2".padEnd(64, "0"));

    const res = await app.request(
      `${docsBase(m)}/download`,
      {
        method: "POST",
        headers: { cookie: u.cookie, "content-type": "application/json" },
        body: JSON.stringify({ document_ids: [d1.id, d2.id] }),
      },
      env
    );

    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("application/zip");
    expect(res.headers.get("content-disposition")).toContain("健康资料");
    const buf = new Uint8Array(await res.arrayBuffer());
    const files = Object.keys(unzipSync(buf));
    expect(files).toHaveLength(2);
  });

  it("skips ids belonging to other members (no cross-member leak)", async () => {
    const u = await registerUser(app, env, "z2@example.com");
    const m1 = await createMemberFor(app, env, u.cookie, "甲");
    const m2 = await createMemberFor(app, env, u.cookie, "乙");
    const mine = await seedPendingDocument(env, u.userId, m1, "mine", "za".padEnd(64, "0"));
    const other = await seedPendingDocument(env, u.userId, m2, "other", "zb".padEnd(64, "0"));

    const res = await app.request(
      `${docsBase(m1)}/download`,
      {
        method: "POST",
        headers: { cookie: u.cookie, "content-type": "application/json" },
        body: JSON.stringify({ document_ids: [mine.id, other.id] }),
      },
      env
    );
    expect(res.status).toBe(200);
    const files = Object.keys(unzipSync(new Uint8Array(await res.arrayBuffer())));
    // 只打包属于 m1 的那份，m2 的被三重作用域过滤掉
    expect(files).toHaveLength(1);
  });

  it("empty document_ids returns 400", async () => {
    const u = await registerUser(app, env, "z3@example.com");
    const m = await createMemberFor(app, env, u.cookie, "档案");
    const res = await app.request(
      `${docsBase(m)}/download`,
      {
        method: "POST",
        headers: { cookie: u.cookie, "content-type": "application/json" },
        body: JSON.stringify({ document_ids: [] }),
      },
      env
    );
    expect(res.status).toBe(400);
  });

  it("total size over budget returns 400 BATCH_TOO_LARGE", async () => {
    const u = await registerUser(app, env, "z4@example.com");
    const m = await createMemberFor(app, env, u.cookie, "档案");
    const doc = await seedPendingDocument(env, u.userId, m, "big", "zc".padEnd(64, "0"));
    // 直接把 size_bytes 抬到超预算（不实际写大对象，端点先按 size_bytes 预算）
    await env.DB.prepare("UPDATE documents SET size_bytes=? WHERE id=?")
      .bind(200 * 1024 * 1024, doc.id)
      .run();

    const res = await app.request(
      `${docsBase(m)}/download`,
      {
        method: "POST",
        headers: { cookie: u.cookie, "content-type": "application/json" },
        body: JSON.stringify({ document_ids: [doc.id] }),
      },
      env
    );
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "BATCH_TOO_LARGE" });
  });
});
```

- [ ] **Step 3: Run test to verify it fails**

Run: `pnpm --filter @medory/api test test/routes/documents.test.ts -t "batch download"`
Expected: FAIL（端点不存在，404）

- [ ] **Step 4: Write minimal implementation**

在 `apps/api/src/routes/documents.ts` 顶部 import 加 `zipSync`：

```typescript
import { zipSync } from "fflate";
import { batchDownloadRequestSchema } from "@medory/shared";
```

在列表路由 `documents.get("/", ...)` 之后、`/:docId` 详情之前，新增（**放在通配 `/:docId` 之前**，与 SSE 先注册同理）：

```typescript
// ---- 批量下载：把所选文档打包成 zip。逐个三重作用域取 r2_key，越界 id 跳过（fail-closed）。 ----
const BATCH_DOWNLOAD_MAX_BYTES = 100 * 1024 * 1024; // 100MB：Worker 128MB 上限下的保守预算

documents.post("/download", requireMemberAccess, async (c) => {
  const parsed = batchDownloadRequestSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: "VALIDATION", details: parsed.error.flatten() }, 400);

  const memberId = c.get("memberId");
  const userId = c.get("userId");

  // 逐个按三重作用域取行；查不到（越界或不存在）直接跳过，绝不泄露他人文件。
  type Row = { r2_key: string; file_name: string; size_bytes: number };
  const rows: Row[] = [];
  let totalBytes = 0;
  for (const id of parsed.data.document_ids) {
    const row = await c.env.DB.prepare(
      "SELECT r2_key, file_name, size_bytes FROM documents WHERE id=? AND member_id=? AND user_id=?"
    )
      .bind(id, memberId, userId)
      .first<Row>();
    if (!row) continue;
    totalBytes += row.size_bytes;
    if (totalBytes > BATCH_DOWNLOAD_MAX_BYTES) return c.json({ error: "BATCH_TOO_LARGE" }, 400);
    rows.push(row);
  }
  if (rows.length === 0) return c.json({ error: "NOT_FOUND" }, 404);

  // 读 R2 字节、构造 zip 条目；重名追加 -2/-3 后缀去重。
  const seen = new Map<string, number>();
  const entries: Record<string, Uint8Array> = {};
  for (const row of rows) {
    const object = await c.env.BUCKET.get(row.r2_key);
    if (!object) continue; // 对象缺失也跳过，不让整包失败
    const bytes = new Uint8Array(await object.arrayBuffer());
    let name = row.file_name;
    const prior = seen.get(name);
    if (prior) {
      const dot = name.lastIndexOf(".");
      const stem = dot > 0 ? name.slice(0, dot) : name;
      const ext = dot > 0 ? name.slice(dot) : "";
      name = `${stem}-${prior + 1}${ext}`;
      seen.set(row.file_name, prior + 1);
    } else {
      seen.set(name, 1);
    }
    entries[name] = bytes;
  }

  const zipped = zipSync(entries);
  // 关键：zipSync 复用/转移底层 buffer，返回 Uint8Array，直接作为 body。
  // filename 用 ASCII 兜底 + filename* UTF-8（中文名在部分浏览器需后者）。
  return new Response(zipped, {
    status: 200,
    headers: {
      "content-type": "application/zip",
      "content-disposition": `attachment; filename="download.zip"; filename*=UTF-8''${encodeURIComponent("健康资料.zip")}`,
    },
  });
});
```

- [ ] **Step 5: Run test to verify it passes**

Run: `pnpm --filter @medory/api test test/routes/documents.test.ts -t "batch download"`
Expected: PASS（4 条）

- [ ] **Step 6: Run full api suite + isolation**

Run: `pnpm --filter @medory/api test`
Expected: PASS（全套；确认无 `Isolated storage failed`、exit 0）

- [ ] **Step 7: Commit**

```bash
git add apps/api/src/routes/documents.ts apps/api/test/routes/documents.test.ts apps/api/package.json pnpm-lock.yaml
git commit -m "feat(api): batch zip download endpoint scoped per member"
```

---

## Task 4: DocumentCard 选择态 checkbox

**Files:**
- Modify: `apps/web/src/features/documents/DocumentCard.tsx`
- Test: `apps/web/src/features/documents/DocumentCard.test.tsx`（新建，若不存在）

**Interfaces:**
- Consumes: 无。
- Produces: `DocumentCard` 新增可选 props `selectable?: boolean`、`selected?: boolean`、`onToggleSelect?: (id: string) => void`。`selectable` 为真时在 `<article>` 内、预览 `<button>` **之外**渲染右上角 checkbox；点选调用 `onToggleSelect(document.id)` 且不触发 `onOpen`。默认省略时行为与现状完全一致。

- [ ] **Step 1: Write the failing test**

新建 `apps/web/src/features/documents/DocumentCard.test.tsx`：

```typescript
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { DocumentSummary } from "@medory/shared";
import { DocumentCard } from "./DocumentCard";

afterEach(cleanup);

const doc: DocumentSummary = {
  id: "doc-1", member_id: "m1", file_name: "a.jpg", mime_type: "image/jpeg",
  size_bytes: 10, doc_type: "lab_report", doc_date: "2026-03-14", institution: "浙一",
  department: null, summary: "s", parse_status: "done", parse_error: null, created_at: 1,
};

describe("DocumentCard 选择态", () => {
  it("不传 selectable 时不渲染 checkbox", () => {
    render(<DocumentCard document={doc} memberId="m1" onOpen={vi.fn()} />);
    expect(screen.queryByRole("checkbox")).toBeNull();
  });

  it("selectable 时渲染 checkbox，点选触发 onToggleSelect 且不打开预览", async () => {
    const user = userEvent.setup();
    const onOpen = vi.fn();
    const onToggleSelect = vi.fn();
    render(
      <DocumentCard
        document={doc}
        memberId="m1"
        onOpen={onOpen}
        selectable
        selected={false}
        onToggleSelect={onToggleSelect}
      />
    );
    await user.click(screen.getByRole("checkbox"));
    expect(onToggleSelect).toHaveBeenCalledWith("doc-1");
    expect(onOpen).not.toHaveBeenCalled();
  });

  it("selected=true 时 checkbox 勾选", () => {
    render(
      <DocumentCard document={doc} memberId="m1" onOpen={vi.fn()} selectable selected onToggleSelect={vi.fn()} />
    );
    expect((screen.getByRole("checkbox") as HTMLInputElement).checked).toBe(true);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm --filter @medory/web test src/features/documents/DocumentCard.test.tsx`
Expected: FAIL（无 checkbox 渲染）

- [ ] **Step 3: Write minimal implementation**

修改 `apps/web/src/features/documents/DocumentCard.tsx`：props 接口加三个可选字段，`<article>` 加 `relative`，在预览 `<button>` 之外加 checkbox 覆盖层：

```typescript
interface DocumentCardProps {
  document: DocumentSummary;
  memberId: string;
  onOpen: (document: DocumentSummary) => void;
  selectable?: boolean;
  selected?: boolean;
  onToggleSelect?: (id: string) => void;
}

export function DocumentCard({ document, memberId, onOpen, selectable, selected, onToggleSelect }: DocumentCardProps) {
  const [loaded, setLoaded] = useState(false);
  const fileUrl = `/api/members/${memberId}/documents/${document.id}/file`;
  const isImage = document.mime_type.startsWith("image/");

  return (
    <article className="group relative overflow-hidden rounded-card bg-card shadow-soft transition-shadow hover:shadow-lift">
      {selectable && (
        // checkbox 在预览 button 之外：article 内嵌 button，checkbox 不能落在 button 里
        // （嵌套 button 非法，且点选会冒泡触发 onOpen）。绝对定位覆盖右上角。
        <label className="absolute right-2 top-2 z-10 flex h-6 w-6 items-center justify-center rounded-md bg-card/90 shadow-soft">
          <input
            type="checkbox"
            className="h-4 w-4 accent-accent"
            checked={Boolean(selected)}
            aria-label={`选择 ${document.file_name}`}
            onChange={() => onToggleSelect?.(document.id)}
          />
        </label>
      )}
      <button type="button" className="block w-full text-left" onClick={() => onOpen(document)}>
        {/* …缩略图与信息区保持不变… */}
      </button>
    </article>
  );
}
```

（`<button>` 内部内容原样保留，仅在 `<article>` 加 `relative` 并在 button 前插入 checkbox。）

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm --filter @medory/web test src/features/documents/DocumentCard.test.tsx`
Expected: PASS（3 条）

- [ ] **Step 5: Commit**

```bash
git add apps/web/src/features/documents/DocumentCard.tsx apps/web/src/features/documents/DocumentCard.test.tsx
git commit -m "feat(web): optional selection checkbox on DocumentCard"
```

---

## Task 5: 批量下载 hook

**Files:**
- Modify: `apps/web/src/features/documents/useDocuments.ts`
- Test: `apps/web/src/features/documents/useDocuments.test.ts`

**Interfaces:**
- Consumes: `api`（`apps/web/src/lib/api.ts`）。
- Produces: `useBatchDownloadDocuments(memberId)` → mutation，`mutateAsync(documentIds: string[])` POST `/api/members/${memberId}/documents/download`、读 blob、触发 `<a download="健康资料.zip">`。需要 `api` 暴露一个能拿 blob 的方法——若 `api` 无 blob 支持，本任务在 `lib/api.ts` 加 `postForBlob`。

- [ ] **Step 1: 确认 api 客户端 blob 能力**

Run: `rg -n "postForBlob|blob\(\)|async post" apps/web/src/lib/api.ts`
Expected: 若无 blob 方法，Step 3 在 `lib/api.ts` 补 `postForBlob(path, body): Promise<Blob>`（`credentials: "include"`，非 2xx 抛错，`return res.blob()`）。

- [ ] **Step 2: Write the failing test**

在 `apps/web/src/features/documents/useDocuments.test.ts` 追加（沿用文件既有 QueryClient wrapper 模式；stub `fetch` 返回 blob，spy `document.createElement("a").click`）：

```typescript
import { useBatchDownloadDocuments } from "./useDocuments";

it("useBatchDownloadDocuments POST 下载端点并触发保存", async () => {
  const blob = new Blob(["zip-bytes"], { type: "application/zip" });
  const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(
    new Response(blob, { status: 200, headers: { "content-type": "application/zip" } })
  );
  const clickSpy = vi.fn();
  const anchor = { href: "", download: "", click: clickSpy, remove: vi.fn() } as unknown as HTMLAnchorElement;
  vi.spyOn(document, "createElement").mockReturnValue(anchor);
  vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:x");
  vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});

  const { result } = renderHook(() => useBatchDownloadDocuments("m1"), { wrapper });
  await act(async () => {
    await result.current.mutateAsync(["d1", "d2"]);
  });

  expect(fetchMock).toHaveBeenCalledWith(
    "/api/members/m1/documents/download",
    expect.objectContaining({ method: "POST" })
  );
  expect(anchor.download).toBe("健康资料.zip");
  expect(clickSpy).toHaveBeenCalled();
});
```

- [ ] **Step 3: Run test to verify it fails**

Run: `pnpm --filter @medory/web test src/features/documents/useDocuments.test.ts -t "useBatchDownloadDocuments"`
Expected: FAIL（hook 未导出）

- [ ] **Step 4: Write minimal implementation**

若 `lib/api.ts` 无 blob 方法，先加：

```typescript
async postForBlob(path: string, body: unknown): Promise<Blob> {
  const res = await fetch(path, {
    method: "POST",
    credentials: "include",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.blob();
}
```

在 `useDocuments.ts` 加 hook：

```typescript
export function useBatchDownloadDocuments(memberId: string | undefined) {
  return useMutation({
    mutationFn: async (documentIds: string[]) => {
      const blob = await api.postForBlob(`/api/members/${memberId}/documents/download`, {
        document_ids: documentIds,
      });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = "健康资料.zip";
      anchor.click();
      URL.revokeObjectURL(url);
    },
  });
}
```

- [ ] **Step 5: Run test to verify it passes**

Run: `pnpm --filter @medory/web test src/features/documents/useDocuments.test.ts`
Expected: PASS

- [ ] **Step 6: Commit**

```bash
git add apps/web/src/features/documents/useDocuments.ts apps/web/src/features/documents/useDocuments.test.ts apps/web/src/lib/api.ts
git commit -m "feat(web): useBatchDownloadDocuments triggers zip save"
```

---

## Task 6: DocumentGrid 批量管理（工具栏两态 + 选择 + 分组 checkbox）

**Files:**
- Modify: `apps/web/src/features/documents/DocumentGrid.tsx`
- Test: `apps/web/src/features/documents/DocumentGrid.test.tsx`

**Interfaces:**
- Consumes: `DocumentCard` 选择 props（Task 4）；`useReparseDocument`/`useDeleteDocument`/`useBatchDownloadDocuments`（Task 5）。
- Produces: DocumentGrid 内部批量管理，无新对外 props。

- [ ] **Step 1: Write the failing test（工具栏两态 + 空选提示）**

在 `DocumentGrid.test.tsx` 追加（需要包 QueryClientProvider——本文件此前不需要，现引入 mutation，wrapper 参照 `useDocuments.test.ts`）：

```typescript
it("勾选批量管理后隐藏排序、显示解析/下载/删除三按钮", async () => {
  const user = userEvent.setup();
  renderWithClient(<DocumentGrid documents={docs} memberId="member-1" onOpen={vi.fn()} />);

  await user.click(screen.getByRole("checkbox", { name: "批量管理" }));

  expect(screen.queryByRole("button", { name: "按上传时间排序" })).toBeNull();
  expect(screen.getByRole("button", { name: "解析" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "下载" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "删除" })).toBeTruthy();
});

it("未勾选任何卡片时点击操作按钮提示先勾选", async () => {
  const user = userEvent.setup();
  renderWithClient(<DocumentGrid documents={docs} memberId="member-1" onOpen={vi.fn()} />);

  await user.click(screen.getByRole("checkbox", { name: "批量管理" }));
  await user.click(screen.getByRole("button", { name: "下载" }));

  expect(screen.getByText("请先勾选资料文件")).toBeTruthy();
});

it("退出批量管理清空已选", async () => {
  const user = userEvent.setup();
  renderWithClient(<DocumentGrid documents={docs} memberId="member-1" onOpen={vi.fn()} />);

  await user.click(screen.getByRole("checkbox", { name: "批量管理" }));
  await user.click(screen.getAllByRole("checkbox", { name: /选择/ })[0]);
  await user.click(screen.getByRole("checkbox", { name: "批量管理" })); // 关闭
  await user.click(screen.getByRole("checkbox", { name: "批量管理" })); // 再开
  expect(screen.queryByText(/已选/)).toBeNull();
});
```

- [ ] **Step 2: Write the failing test（分组三态全选）**

```typescript
it("分组标题 checkbox 全选该组，组内卡片同步勾选", async () => {
  const user = userEvent.setup();
  renderWithClient(<DocumentGrid documents={docs} memberId="member-1" onOpen={vi.fn()} />);

  await user.click(screen.getByRole("button", { name: "按就诊时间排序" }));
  await user.click(screen.getByRole("checkbox", { name: "批量管理" }));

  const group = [...screen.getAllByTestId("document-group")].find(
    (g) => g.getAttribute("data-group-key") === "2026-03"
  ) as HTMLElement;
  const groupCheckbox = group.querySelector('input[type="checkbox"]') as HTMLInputElement;
  await user.click(groupCheckbox);

  const cardCheckboxes = [...group.querySelectorAll('[data-testid="doc-grid"] input[type="checkbox"]')] as HTMLInputElement[];
  expect(cardCheckboxes.length).toBeGreaterThan(0);
  expect(cardCheckboxes.every((cb) => cb.checked)).toBe(true);
});
```

- [ ] **Step 3: Run tests to verify they fail**

Run: `pnpm --filter @medory/web test src/features/documents/DocumentGrid.test.tsx`
Expected: FAIL（批量管理 checkbox / 三按钮 / 分组 checkbox 均不存在）

- [ ] **Step 4: Write minimal implementation**

在 `DocumentGrid` 加状态与渲染：

```typescript
const [batchMode, setBatchMode] = useState(false);
const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
const [hint, setHint] = useState<string | null>(null);
const reparse = useReparseDocument(memberId);
const remove = useDeleteDocument(memberId);
const download = useBatchDownloadDocuments(memberId);

function toggleSelect(id: string) {
  setSelectedIds((cur) => {
    const next = new Set(cur);
    next.has(id) ? next.delete(id) : next.add(id);
    return next;
  });
}

function toggleGroupSelect(groupDocs: DocumentSummary[]) {
  const ids = groupDocs.map((d) => d.id);
  setSelectedIds((cur) => {
    const next = new Set(cur);
    const allSelected = ids.every((id) => next.has(id));
    for (const id of ids) allSelected ? next.delete(id) : next.add(id);
    return next;
  });
}

function requireSelection(): boolean {
  if (selectedIds.size === 0) {
    setHint("请先勾选资料文件");
    return false;
  }
  setHint(null);
  return true;
}
```

- 工具栏：`batchMode` 为真时不渲染排序 `SortButton` 组，改渲染「解析」「下载」「删除」按钮（`variant="ghost"`，删除 `text-danger`）；始终渲染「批量管理」`<label><input type="checkbox">`。左侧文案 `batchMode` 时显示「已选 {selectedIds.size} 份」。`hint` 存在时在工具栏下方渲染 `<p>{hint}</p>`。
- 关闭 `batchMode`（`onChange` false）时 `setSelectedIds(new Set())`、`setHint(null)`。
- 卡片渲染（含 upload-time 的 `DocumentCards` 与分组内）把 `selectable={batchMode} selected={selectedIds.has(d.id)} onToggleSelect={toggleSelect}` 透传。**注意 `DocumentCards` 子组件要新增这些透传 props。**
- 分组 `section` 标题行内、展开/收起按钮旁，`batchMode` 时渲染分组 checkbox：`checked = group.documents.every(d => selectedIds.has(d.id))`，`ref` 设 `indeterminate = 部分选`，`onChange={() => toggleGroupSelect(group.documents)}`。

按钮点击处理（本任务先接「解析」「下载」，删除留 Task 7 接确认框，此处按钮先触发 `requireSelection()` gate）：

```typescript
async function handleParse() {
  if (!requireSelection()) return;
  for (const id of selectedIds) {
    try { await reparse.mutateAsync(id); } catch { /* 汇总留 Task 7 增强，先吞单个失败 */ }
  }
}
async function handleDownload() {
  if (!requireSelection()) return;
  await download.mutateAsync([...selectedIds]);
}
```

- [ ] **Step 5: Run tests to verify they pass**

Run: `pnpm --filter @medory/web test src/features/documents/DocumentGrid.test.tsx`
Expected: PASS（新用例 + 既有 11 条排序用例全绿）

- [ ] **Step 6: Commit**

```bash
git add apps/web/src/features/documents/DocumentGrid.tsx apps/web/src/features/documents/DocumentGrid.test.tsx
git commit -m "feat(web): batch management mode with selection and group select"
```

---

## Task 7: 批量删除二次确认 + 结果汇总

**Files:**
- Modify: `apps/web/src/features/documents/DocumentGrid.tsx`
- Test: `apps/web/src/features/documents/DocumentGrid.test.tsx`

**Interfaces:**
- Consumes: `useDeleteDocument`（Task 6 已引入）；`Dialog` 组件（`@/components/ui/dialog`，`ConversationRow` 已用同款）。
- Produces: 删除按钮弹二次确认；确认后逐个删除、保留失败项勾选、汇总提示。

- [ ] **Step 1: Write the failing test**

```typescript
it("删除按钮弹二次确认，确认后逐个删除所选", async () => {
  const user = userEvent.setup();
  const delSpy = vi.fn().mockResolvedValue(undefined);
  // 用 msw 或 fetch stub 让 DELETE 成功；此处 spy api.del
  vi.spyOn(api, "del").mockImplementation(delSpy);
  renderWithClient(<DocumentGrid documents={docs} memberId="member-1" onOpen={vi.fn()} />);

  await user.click(screen.getByRole("checkbox", { name: "批量管理" }));
  await user.click(screen.getAllByRole("checkbox", { name: /选择/ })[0]);
  await user.click(screen.getByRole("button", { name: "删除" }));

  // 二次确认框出现
  expect(screen.getByText(/确认删除/)).toBeTruthy();
  await user.click(screen.getByRole("button", { name: "确认删除" }));

  expect(delSpy).toHaveBeenCalled();
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm --filter @medory/web test src/features/documents/DocumentGrid.test.tsx -t "删除按钮弹二次确认"`
Expected: FAIL（删除按钮当前无确认框）

- [ ] **Step 3: Write minimal implementation**

在 `DocumentGrid` 加确认态与删除编排：

```typescript
const [confirmingDelete, setConfirmingDelete] = useState(false);

function handleDeleteClick() {
  if (!requireSelection()) return;
  setConfirmingDelete(true);
}

async function confirmDelete() {
  const ids = [...selectedIds];
  const failed = new Set<string>();
  for (const id of ids) {
    try { await remove.mutateAsync(id); } catch { failed.add(id); }
  }
  setSelectedIds(failed);           // 失败项保留勾选
  setConfirmingDelete(false);
  setHint(failed.size ? `已删除 ${ids.length - failed.size} 份，${failed.size} 份失败` : null);
}
```

「删除」按钮 `onClick={handleDeleteClick}`；新增 `<Dialog open={confirmingDelete}>` 确认框，内容「确认删除选中的 {selectedIds.size} 份资料？原件与解析结果将一并移除，且不可恢复。」+「确认删除」（destructive）/「取消」按钮。

同理把 `handleParse` 的结果做汇总提示（`setHint`）。

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm --filter @medory/web test src/features/documents/DocumentGrid.test.tsx`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add apps/web/src/features/documents/DocumentGrid.tsx apps/web/src/features/documents/DocumentGrid.test.tsx
git commit -m "feat(web): batch delete with confirm dialog and result summary"
```

---

## Task 8: 弹窗「重试解析」迁至左栏底部居左

**Files:**
- Modify: `apps/web/src/features/documents/DocumentPreviewDialog.tsx`
- Test: `apps/web/src/features/documents/DocumentPreviewDialog.test.tsx`（若无则新建）

**Interfaces:**
- Consumes: 无。
- Produces: 「重试解析」渲染在左栏（原件区）底部、`justify-start`；「删除资料」保留右栏底部。

- [ ] **Step 1: Write the failing test**

新建/追加 `DocumentPreviewDialog.test.tsx`：

```typescript
it("重试解析按钮在左侧原件区、删除在右侧", () => {
  // 渲染一个 failed 文档，detail mock 返回 failed
  renderDialog({ parse_status: "failed" });
  const reparseBtn = screen.getByRole("button", { name: "重试解析" });
  const deleteBtn = screen.getByRole("button", { name: "删除资料" });
  // 左栏容器带 data-testid="preview-pane"，右栏 data-testid="meta-pane"
  expect(screen.getByTestId("preview-pane").contains(reparseBtn)).toBe(true);
  expect(screen.getByTestId("meta-pane").contains(deleteBtn)).toBe(true);
});
```

（若已有该测试文件，复用其 render helper；helper 需 stub `useDocument` 返回 `{ parse_status: "failed" }`。）

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm --filter @medory/web test src/features/documents/DocumentPreviewDialog.test.tsx`
Expected: FAIL（重试解析当前在右栏 meta-pane 内）

- [ ] **Step 3: Write minimal implementation**

在 `DocumentPreviewDialog.tsx`：
- 给左栏最外层 `div`（当前 `flex min-h-64 justify-center …`）改为 `flex flex-col`，加 `data-testid="preview-pane"`：内部原件预览保留在 `flex-1 overflow-y-auto` 子层，底部新增 `shrink-0` 操作行，`canReparse` 时渲染「重试解析」`Button`（`justify-start`）。
- 给右栏最外层 `div` 加 `data-testid="meta-pane"`；从右栏底部操作行**移除**「重试解析」，仅保留「删除资料」（`confirmingDelete` 逻辑不变，删除按钮不再需要 `ml-auto`，因为它是唯一按钮）。
- `error` 提示按钮所在栏就近显示（重试错误显示在左栏底、删除错误显示在右栏底），或统一保留在右栏——**为最小改动，把重试的 error 也留在右栏底部提示区**，重试按钮只管触发。

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm --filter @medory/web test src/features/documents/DocumentPreviewDialog.test.tsx`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add apps/web/src/features/documents/DocumentPreviewDialog.tsx apps/web/src/features/documents/DocumentPreviewDialog.test.tsx
git commit -m "feat(web): move reparse button to left preview pane bottom"
```

---

## Task 9: 全量验证与账本

**Files:**
- Create/Modify: `.superpowers/sdd/2026-09-15-document-batch-management/progress.md`

- [ ] **Step 1: 全仓门禁**

Run: `pnpm run verify`
Expected: typecheck 三 workspace 通过；shared/api/web 测试全绿（记录实际计数）。

- [ ] **Step 2: 关键顺序/隔离变异验证**

- 把 download 端点的 `WHERE … member_id=? AND user_id=?` 临时删掉 `user_id`，跑「skips ids belonging to other members」应变红；还原。
- 把分组全选 `every` 改为 `some`，跑分组三态用例应变红；还原。

- [ ] **Step 3: 记账**

在 `.superpowers/sdd/2026-09-15-document-batch-management/progress.md` 记录：范围、逐任务结论、测试基线对照、变异验证结论、遗留项（ZIP 流式增强 DEFER、fflate workerd 验证结果）。

- [ ] **Step 4: 部署（用户测试）**

```bash
pnpm build:web
cd apps/api && npx wrangler deploy
```

（部署前 `git status --short` 确认工作区仅本任务文件；`wrangler deploy` 部署工作区而非 HEAD。）

---

## Self-Review 结论

- **Spec 覆盖**：弹窗按钮迁移（T8）、批量管理开关+三按钮+空选提示（T6）、卡片 checkbox（T4）、分组全选三态（T6）、批量解析放宽 done（T2）、批量下载 zip（T1+T3+T5）、批量删除确认（T7）——全部有对应任务。
- **类型一致**：`batchDownloadRequestSchema`（T1）→ api 消费（T3）；`DocumentCard` 选择 props（T4）→ DocumentGrid 透传（T6）；`useBatchDownloadDocuments`（T5）→ DocumentGrid 调用（T6）。签名一致。
- **占位扫描**：无 TBD；每步含实际代码。fflate 的 `zipSync`/`unzipSync` 为确定 API。
- **风险**：fflate 在 workerd 的可用性在 T3 Step 5-6 实测验证；若 `zipSync` 不可用改 `zip`（异步）——届时按测试反馈调整，属实现细节。
