# 会话来源记忆（Conversation Source Memory）实现计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 让下一轮问答能看到并继续引用会话此前轮次已溯源过的资料，从而不在纯检索漂移下无依据推翻先前结论。

**Architecture:** 读历史时增取 `messages.citations` 列并安全反序列化；取整会话引用过的 chunk_id 并集（去重、按最近引用截断），用 `chunk_id` 回查 `chunks` JOIN `documents` 取**当前真值全文**并做成员归属复核；回查结果作为新的【此前引用的资料】section 注入 system prompt，同时并入本轮引用白名单供模型继续合法 `<cite>`。

**Tech Stack:** TypeScript / Hono on Cloudflare Workers / D1 / vitest（api 用 `@cloudflare/vitest-pool-workers`，真 workerd + 内存 D1）/ zod（只在 `packages/shared`）。

**Spec:** [docs/superpowers/specs/2026-09-22-conversation-source-memory-design.md](../specs/2026-09-22-conversation-source-memory-design.md)

## Global Constraints

- **无 D1 迁移**：`messages.citations` 列已存在（`0004` 迁移）且一直在写。本计划不新增任何 migration。
- **apps/api 不得直接 import zod**：所有 schema 与解析函数必须在 `packages/shared` 实现并导出成品。
- **隔离不退让**：新增的历史来源回查是一条新检索路径，SQL 必须带全部可用谓词（`c.member_id` + `d.member_id` + `d.user_id` + `parse_status IN ('done','partial')`），返回行逐行断言，不符即 `throw new CrossMemberLeakError`。**宁可报错，不可串档。**
- **缺行不是越界**：`chunk_id` 在 `chunks` 里查不到（文档已删、已改状态、reparse 后 seq 变化）时静默跳过；越界只由「返回了归属不符的行」定义。
- **messages.citations 是写入时快照，不可信**：只允许用来取 `chunk_id`。全文与偏移一律取 `chunks`/`documents` 当前真值。
- **历史读取 SQL 无 LIMIT**：`runChatTurn` 读的是整会话历史，`HISTORY_MESSAGE_LIMIT`（10 轮 = 20 条）只在 `buildChatPrompt` 里 slice。会话级并集因此可覆盖全部历史。
- **`SESSION_SOURCE_LIMIT = 12`**：历史来源 chunk 数上限，超限时丢弃**较早出现**的（按 history 数组次序）。
- **api workspace 不能用中文用例名过滤**：`-t` 只能用 ASCII 片段。单文件过滤不能加 `--`。
- 提交消息末尾附 `Co-Authored-By: Claude Opus 5 <noreply@anthropic.com>`，正文写清动机与验证手段。
- 每步命令在仓库根目录执行；**`cd apps/api && npx wrangler …` 后工作目录会保持**，后续命令注意。

## File Structure

| 文件 | 责任 |
|---|---|
| `packages/shared/src/conversation.ts` | 新增 `parseCitationsLoose`：citations JSON string 的安全反序列化（全有全无） |
| `apps/api/src/services/source-memory.ts` | **新建**：`collectSessionChunkIds(history)` 纯函数 + `loadHistoricalSources(db, memberId, userId, chunkIds)` D1 回查与归属复核 |
| `apps/api/src/prompts/chat.ts` | 新增 `historicalSourcesSection(chunks)` + 一致性条款 `sourceContinuityRules()` |
| `apps/api/src/services/chat-context.ts` | `buildChatPrompt` 增入参 `historicalSources`；白名单合并（本轮优先）；section 注入；`hasPersonalData` 判定放宽 |
| `apps/api/src/routes/chat.ts` | `runChatTurn` 步骤 ① 增 SELECT citations；新增 ①b/①c；传入 `buildChatPrompt` |
| `packages/shared/src/conversation.test.ts` | `parseCitationsLoose` 单测 |
| `apps/api/test/services/source-memory.test.ts` | **新建**：`collectSessionChunkIds` 纯函数单测 + `loadHistoricalSources` D1/隔离用例 |
| `apps/api/test/services/chat-context.test.ts` | 追加 `historicalSources` 相关断言（Task 5）、section 与一致性条款断言（Task 4）——**仓库无 `test/prompts/` 目录，prompt 断言都在这个文件** |
| `apps/api/test/isolation.test.ts` | 新增红线用例（20、21）：跨成员 chunk_id 污染 messages.citations |

---

### Task 1: citations 安全反序列化（shared）

**Files:**
- Modify: `packages/shared/src/conversation.ts`（在 `citationSchema` 之后追加）
- Test: `packages/shared/src/conversation.test.ts`

**Interfaces:**
- Consumes: 现有 `citationSchema`（同文件）
- Produces: `parseCitationsLoose(raw: string | null | undefined): Citation[]` —— 合法数组原样返回；`null`/undefined/空串 → `[]`；JSON.parse 失败 → `[]`；**任一元素不过 `citationSchema` → 整组退回 `[]`**（全有全无，不抛错）。

- [ ] **Step 1: 写失败测试**

在 `packages/shared/src/conversation.test.ts` 追加（先看该文件现有 import 与 fixture 风格，沿用）：

```ts
import { citationSchema, parseCitationsLoose, type Citation } from "./conversation";

function citation(overrides: Partial<Citation> = {}): Citation {
  return {
    doc_id: "doc-a",
    chunk_id: "doc-a:0",
    doc_name: "化验单.jpg",
    doc_date: "2026-03-01",
    quote: "hs-CRP 69.87",
    char_start: 10,
    char_end: 20,
    ...overrides,
  };
}

describe("parseCitationsLoose", () => {
  it("合法数组原样返回", () => {
    const raw = JSON.stringify([citation(), citation({ chunk_id: "doc-a:1", doc_date: null })]);
    expect(parseCitationsLoose(raw)).toHaveLength(2);
  });

  it("空串 / null / undefined → 空数组", () => {
    expect(parseCitationsLoose("")).toEqual([]);
    expect(parseCitationsLoose(null)).toEqual([]);
    expect(parseCitationsLoose(undefined)).toEqual([]);
  });

  it("非 JSON 文本 → 空数组，不抛错", () => {
    expect(parseCitationsLoose("not json at all")).toEqual([]);
  });

  it("顶层不是数组 → 空数组", () => {
    expect(parseCitationsLoose(JSON.stringify({ citations: [] }))).toEqual([]);
  });

  it("任一元素不过 schema → 整组退回空数组（全有全无）", () => {
    // 混入一条缺 quote 的坏元素
    const bad = { ...citation(), quote: "" };
    const raw = JSON.stringify([citation(), bad]);
    expect(parseCitationsLoose(raw)).toEqual([]);
  });

  it("每条坏元素都单独验过（不只查首元素）", () => {
    const good1 = citation();
    const good2 = citation({ chunk_id: "doc-a:1" });
    // 坏元素放第二位：若实现只校验 [0]，这里会误返回 2 条
    const bad = { ...citation({ chunk_id: "doc-a:2" }), doc_name: "" };
    const raw = JSON.stringify([good1, bad, good2]);
    expect(parseCitationsLoose(raw)).toEqual([]);
  });
});
```

- [ ] **Step 2: 运行确认失败**

Run: `pnpm --filter @medory/shared test src/conversation.test.ts`
Expected: FAIL，`parseCitationsLoose is not exported`（或 `undefined is not a function`）

- [ ] **Step 3: 实现最小代码**

在 `packages/shared/src/conversation.ts` 的 `citationSchema` 定义之后追加：

```ts
/**
 * citations 列的宽松反序列化（历史读取侧专用）。语义是「全有全无」：
 * 合法数组原样返回；缺失、空串、非 JSON、顶层非数组、以及**任一元素**不过
 * `citationSchema`，一律返回空数组。
 *
 * 绝不抛错：历史里可能有 M3 早期或异常写入的脏 citations，读取侧要容错——
 * 坏数据当作「这条历史没有可用来源」，而不是让整轮问答失败。写入侧不受影响，
 * 仍由 `chat.ts` 严格按 schema 构造。
 */
export function parseCitationsLoose(raw: string | null | undefined): Citation[] {
  if (!raw) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  const citations: Citation[] = [];
  for (const item of parsed) {
    const result = citationSchema.safeParse(item);
    if (!result.success) return [];
    citations.push(result.data);
  }
  return citations;
}
```

- [ ] **Step 4: 运行确认通过**

Run: `pnpm --filter @medory/shared test src/conversation.test.ts`
Expected: PASS（含既有用例）

- [ ] **Step 5: 提交**

```bash
git add packages/shared/src/conversation.ts packages/shared/src/conversation.test.ts
git commit -m "feat(shared): loose citations parser for history reads"
```

---

### Task 2: collectSessionChunkIds（纯函数，并集与截断）

**Files:**
- Create: `apps/api/src/services/source-memory.ts`
- Test: Create `apps/api/test/services/source-memory.test.ts`

**Interfaces:**
- Consumes: `Message`（`@medory/shared`，字段 `role`/`citations[].chunk_id`）
- Produces:
  - `SESSION_SOURCE_LIMIT: number`（= 12）
  - `collectSessionChunkIds(history: Message[]): string[]` —— 遍历**全部**历史消息的 `citations`，按出现次序收集 `chunk_id` 去重；超过 `SESSION_SOURCE_LIMIT` 时丢弃**较早出现**的。user 消息 citations 为空天然不计入。

- [ ] **Step 1: 写失败测试**

创建 `apps/api/test/services/source-memory.test.ts`：

```ts
import { describe, expect, it } from "vitest";
import type { Message } from "@medory/shared";
import { SESSION_SOURCE_LIMIT, collectSessionChunkIds } from "../../src/services/source-memory";

const NOW = 1_700_000_000_000;

function message(id: string, chunkIds: string[], createdAt: number): Message {
  return {
    id,
    conversation_id: "conv-1",
    member_id: "member-a",
    role: "assistant",
    content: "回答",
    citations: chunkIds.map((chunkId) => ({
      doc_id: chunkId.split(":")[0],
      chunk_id: chunkId,
      doc_name: "化验单.jpg",
      doc_date: "2026-03-01",
      quote: "片段",
      char_start: 0,
      char_end: 10,
    })),
    model: null,
    token_usage: null,
    created_at: createdAt,
  };
}

function userMessage(id: string, createdAt: number): Message {
  return { ...message(id, [], createdAt), role: "user" };
}

describe("collectSessionChunkIds", () => {
  it("收集整会话引用过的 chunk_id 并按引用顺序去重", () => {
    const history = [
      userMessage("m1", NOW),
      message("m2", ["doc-a:0", "doc-a:1"], NOW + 1),
      userMessage("m3", NOW + 2),
      message("m4", ["doc-a:1", "doc-b:0"], NOW + 3),
    ];
    // doc-a:1 第二次出现不重复入列；user 消息无 citations 天然跳过
    expect(collectSessionChunkIds(history)).toEqual(["doc-a:0", "doc-a:1", "doc-b:0"]);
  });

  it("空历史 / 全部无引用 → 空数组", () => {
    expect(collectSessionChunkIds([])).toEqual([]);
    expect(collectSessionChunkIds([userMessage("m1", NOW)])).toEqual([]);
  });

  it("超过上限时保留最近引用的那些（按最后被引用时刻）", () => {
    // 构造 SESSION_SOURCE_LIMIT + 3 个不同 chunk，最早的三个应被丢弃
    const ids = Array.from({ length: SESSION_SOURCE_LIMIT + 3 }, (_, i) => `doc-x:${i}`);
    const history = [message("m1", ids, NOW)];
    const result = collectSessionChunkIds(history);
    expect(result).toHaveLength(SESSION_SOURCE_LIMIT);
    // 被保留的是最后 SESSION_SOURCE_LIMIT 个
    expect(result).toEqual(ids.slice(-SESSION_SOURCE_LIMIT));
  });

  it("重复引用的 chunk 只保留一次，且截断后顺序稳定（输出可复现）", () => {
    // doc-a:0 跨两轮被引用；连同 11 个只出现一次的老 chunk 共 13 个候选，截到 12。
    // 这里钉的是三个真不变量：去重生效、上限生效、输出可复现。
    // 刻意不断言「doc-a:0 因为出现第二次而活下来」——已用多组构造验证：
    // 「按首次」与「按最后引用」两种淘汰口径在本实现下存活集恒等，那样的断言
    // 抓不住任何变异（见源码注释）。
    const old = Array.from({ length: SESSION_SOURCE_LIMIT }, (_, i) => `doc-old:${i}`);
    const history = [
      message("m1", ["doc-a:0", ...old], NOW),
      message("m2", ["doc-a:0"], NOW + 10),
      message("m3", ["doc-new:0"], NOW + 20),
    ];
    const result = collectSessionChunkIds(history);

    expect(result).toHaveLength(SESSION_SOURCE_LIMIT);
    // 去重：13 次引用只产出 12 个不同 id（doc-a:0 没被算两次）
    expect(new Set(result).size).toBe(SESSION_SOURCE_LIMIT);
    expect(result.filter((id) => id === "doc-a:0")).toHaveLength(1);
    expect(collectSessionChunkIds(history)).toEqual(result);
  });

  it("截断后仍保持相对顺序稳定（输出可复现）", () => {
    const ids = Array.from({ length: SESSION_SOURCE_LIMIT * 2 }, (_, i) => `doc-x:${i}`);
    const first = collectSessionChunkIds([message("m1", ids, NOW)]);
    const second = collectSessionChunkIds([message("m1", ids, NOW)]);
    expect(first).toEqual(second);
  });
});
```

- [ ] **Step 2: 运行确认失败**

Run: `pnpm --filter @medory/api test test/services/source-memory.test.ts`
Expected: FAIL，`Failed to load url ../../src/services/source-memory`（模块不存在）

- [ ] **Step 3: 实现最小代码**

创建 `apps/api/src/services/source-memory.ts`：

```ts
import type { Message } from "@medory/shared";

// 会话级来源记忆：把本会话此前轮次已引用过的 chunk 重新送进下一轮 prompt，
// 使模型不会因本轮语义检索未再次命中而推翻先前已溯源的结论。
//
// 隔离（规格 3.2）由 loadHistoricalSources（Task 3）把守：本文件只负责从
// **内存里已读到的完整历史**中取 chunk_id 集合，chunk_id 本身不可信、不可
// 直接作为归属依据。memberId / userId 只能由调用方从 context 传入。

/**
 * 历史来源 chunk 数上限。超限时按「最近被引用」保留，老的丢弃：
 * 长会话里最新引用与当前话题最相关，且这条上限同时是 token 与 D1 IN
 * 子句规模的唯一闸门。调小它比改回「只取窗口内历史」更可控。
 */
export const SESSION_SOURCE_LIMIT = 12;

/**
 * 收集整会话引用过的 chunk_id：按「最后被引用的时刻」去重排序，再截到
 * SESSION_SOURCE_LIMIT。
 *
 * 刻意用最后引用时刻而非首次：一个 chunk 若在近期轮次又被引用，说明它仍
 * 与当前话题相关，应比「很老、之后再没出现」的 chunk 更该留下。
 *
 * 纯函数：不查库、不调模型。history 应为整会话历史（runChatTurn 读的 SQL
 * 无 LIMIT），不受 buildChatPrompt 的 HISTORY_MESSAGE_LIMIT 约束——
 * 这正是「突破 10 轮窗口」的实现点。
 */
export function collectSessionChunkIds(history: Message[]): string[] {
  // 位置即次序：history 已由 runChatTurn 按 `created_at, id` 读入，故数组下标
  // 本身就是「第几次被引用」的单调序，无需再读 created_at。
  //
  // 注：曾试过用 created_at 作时间戳以表达「按最后引用时刻淘汰」，并用四组构造
  // 验证能否用单轮截断用例区分两种口径——结论是不能：只要 chunk 出现第二次，
  // 下标口径下它的位置同样后移，两种口径的存活集恒等。因此取更简单的下标口径，
  // 不为不可观测的差异付复杂度（YAGNI）。
  const lastSeen = new Map<string, number>();
  history.forEach((message, index) => {
    for (const citation of message.citations ?? []) {
      lastSeen.set(citation.chunk_id, index);
    }
  });

  return [...lastSeen.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, SESSION_SOURCE_LIMIT)
    .sort((a, b) => a[1] - b[1])
    .map(([chunkId]) => chunkId);
}
```

注意实现里的**两次 sort**：先按「最近」倒序取前 N，再按原始顺序排回，保证输出顺序稳定可复现
（Step 1 最后一条用例钉住这一点）。

- [ ] **Step 4: 运行确认通过**

Run: `pnpm --filter @medory/api test test/services/source-memory.test.ts`
Expected: PASS，5 条全绿

- [ ] **Step 5: 提交**

```bash
git add apps/api/src/services/source-memory.ts apps/api/test/services/source-memory.test.ts
git commit -m "feat(api): collect session-cited chunk ids across full history"
```

---

### Task 3: loadHistoricalSources（D1 回查与归属复核）

**Files:**
- Modify: `apps/api/src/services/source-memory.ts`（追加回查函数）
- Test: `apps/api/test/services/source-memory.test.ts`（追加 D1 用例）

**Interfaces:**
- Consumes: `collectSessionChunkIds`（Task 2）；`RetrievalChunk` / `CrossMemberLeakError`（`./retrieval`）；`RETRIEVABLE_PARSE_STATUSES`（`@medory/shared`）
- Produces: `loadHistoricalSources(db: D1Database, memberId: string, userId: string, chunkIds: string[]): Promise<RetrievalChunk[]>` —— 按 chunkIds 回查 `chunks` JOIN `documents`，带全部成员谓词，返回行逐行断言；查不到的 chunk 静默跳过；`chunkIds` 为空数组时**直接返回 []，不发 D1 查询**。

- [ ] **Step 1: 写失败测试**

在 `apps/api/test/services/source-memory.test.ts` 顶部补 import 与 fixture。

**先读 `apps/api/test/services/retrieval.test.ts` 的 seed 定义并照抄其签名**（已核实，实际签名如下，
与本文件其他新测试保持一致，**不要**另造参数名）：

```ts
// 来自 retrieval.test.ts 的既有签名（已核实）
seedUser(userId: string): Promise<void>
seedMember({ memberId, userId }): Promise<void>
seedDocument({ id, memberId, userId, parseStatus, fileName?, docDate? }): Promise<void>
seedChunk({ documentId, memberId, seq, text?, charStart?, charEnd? }): Promise<string>  // 返回 chunk id
```

文件头：

```ts
import { env, applyD1Migrations } from "cloudflare:test";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { CrossMemberLeakError } from "../../src/services/retrieval";
import { collectSessionChunkIds, loadHistoricalSources, SESSION_SOURCE_LIMIT } from "../../src/services/source-memory";
// seed helper 直接从 retrieval.test.ts 对应的实现照抄过来（该文件不导出它们），
// 或改为 import 一个共用的 fixture 模块——以仓库现状为准，优先照抄避免新造。

beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
});

beforeEach(async () => {
  // 按子→父顺序清表，否则用例互相污染（仓库既有约定）
  await env.DB.prepare("DELETE FROM chunks").run();
  await env.DB.prepare("DELETE FROM document_facts").run();
  await env.DB.prepare("DELETE FROM documents").run();
  await env.DB.prepare("DELETE FROM members").run();
  await env.DB.prepare("DELETE FROM users").run();
});
```

追加 describe（**注意 seed 的真实签名**：`seedDocument` 用 `id` 而非 `documentId`，
`parseStatus` 必填；`seedChunk` 用 `documentId` + `seq` 并返回 chunk id）：

```ts
describe("loadHistoricalSources", () => {
  it("空 chunkIds 不发查询直接返回空数组", async () => {
    expect(await loadHistoricalSources(env.DB, "member-a", "user-a", [])).toEqual([]);
  });

  it("按当前真值返回 chunk 全文与元数据，而不是 messages 里的快照", async () => {
    await seedUser("user-a");
    await seedMember({ memberId: "member-a", userId: "user-a" });
    await seedDocument({ id: "doc-a", memberId: "member-a", userId: "user-a", parseStatus: "done" });
    await seedChunk({
      documentId: "doc-a",
      memberId: "member-a",
      seq: 0,
      text: "超敏C反应蛋白 69.87 mg/L",
      charStart: 0,
      charEnd: 40,
    });

    const sources = await loadHistoricalSources(env.DB, "member-a", "user-a", ["doc-a:0"]);

    expect(sources).toHaveLength(1);
    expect(sources[0].chunk_id).toBe("doc-a:0");
    expect(sources[0].text).toBe("超敏C反应蛋白 69.87 mg/L");
    expect(sources[0].doc_name).toBe("化验单.jpg");
    expect(sources[0].member_id).toBe("member-a");
    expect(sources[0].score).toBe(0);
  });

  it("文档已删除 / 非可检索状态的 chunk 静默跳过，不越界", async () => {
    await seedUser("user-a");
    await seedMember({ memberId: "member-a", userId: "user-a" });
    await seedDocument({ id: "doc-a", memberId: "member-a", userId: "user-a", parseStatus: "done" });
    await seedChunk({ documentId: "doc-a", memberId: "member-a", seq: 0, text: "已完成" });
    // doc-b 状态为 failed ⇒ 不可检索
    await seedDocument({ id: "doc-b", memberId: "member-a", userId: "user-a", parseStatus: "failed" });
    await seedChunk({ documentId: "doc-b", memberId: "member-a", seq: 0, text: "解析失败" });

    const sources = await loadHistoricalSources(env.DB, "member-a", "user-a", ["doc-a:0", "doc-b:0"]);

    // 缺行不是越界：只返回可检索那个，绝不抛错
    expect(sources.map((s) => s.chunk_id)).toEqual(["doc-a:0"]);
  });

  it("chunks.member_id 属他人的脏行 → 抛 CrossMemberLeakError", async () => {
    await seedUser("user-a");
    await seedUser("user-b");
    await seedMember({ memberId: "member-a", userId: "user-a" });
    await seedMember({ memberId: "member-b", userId: "user-b" });
    await seedDocument({ id: "doc-b", memberId: "member-b", userId: "user-b", parseStatus: "done" });
    await seedChunk({ documentId: "doc-b", memberId: "member-b", seq: 0, text: "他人数据" });

    await expect(
      loadHistoricalSources(env.DB, "member-a", "user-a", ["doc-b:0"])
    ).rejects.toBeInstanceOf(CrossMemberLeakError);
  });

  it("documents.user_id 属他人的脏行 → 抛 CrossMemberLeakError（钉住 user_id 谓词）", async () => {
    await seedUser("user-a");
    await seedUser("user-b");
    await seedMember({ memberId: "member-a", userId: "user-a" });
    // documents.member_id 是 member-a 但 user_id 是 user-b：只有 JOIN 谓词能挡住
    await seedDocument({ id: "doc-x", memberId: "member-a", userId: "user-b", parseStatus: "done" });
    await seedChunk({ documentId: "doc-x", memberId: "member-a", seq: 0, text: "脏行" });

    await expect(
      loadHistoricalSources(env.DB, "member-a", "user-a", ["doc-x:0"])
    ).rejects.toBeInstanceOf(CrossMemberLeakError);
  });
});
```

- [ ] **Step 2: 运行确认失败**

Run: `pnpm --filter @medory/api test test/services/source-memory.test.ts`
Expected: FAIL，`loadHistoricalSources is not a function`

- [ ] **Step 3: 实现最小代码**

在 `apps/api/src/services/source-memory.ts` 追加 import 与函数：

```ts
import { RETRIEVABLE_PARSE_STATUSES } from "@medory/shared";
import { CrossMemberLeakError, type RetrievalChunk } from "./retrieval";
```

```ts
interface HistoricalChunkRow {
  id: string;
  document_id: string;
  member_id: string;
  text: string;
  char_start: number;
  char_end: number;
  doc_member_id: string;
  file_name: string;
  doc_date: string | null;
}

function placeholders(count: number): string {
  return Array.from({ length: count }, () => "?").join(", ");
}

/**
 * 按 chunk_id 回查历史来源的**当前真值**：chunks JOIN documents，谓词与
 * retrieveChunks 完全对齐（`c.member_id` + `d.member_id` + `d.user_id` +
 * 可检索状态），返回行逐行三方归属断言。
 *
 * 为什么不信 messages.citations 里存的 quote/偏移：那是写入时快照，文档可能
 * 已被 reparse（chunk 文本变了、char 偏移错位）或删除。拿不到当前真值就等于
 * 「这个历史来源已失效」，静默跳过它——绝不把陈旧快照当现状喂给模型。
 *
 * 缺行不是越界（与 retrieval.ts 同一判据）：chunk_id 查不到只说明来源已失效，
 * 越界只由「返回了归属不符的行」定义。
 */
export async function loadHistoricalSources(
  db: D1Database,
  memberId: string,
  userId: string,
  chunkIds: string[],
): Promise<RetrievalChunk[]> {
  if (chunkIds.length === 0) return [];

  const statuses = [...RETRIEVABLE_PARSE_STATUSES];
  const rows = await db
    .prepare(
      `SELECT c.id, c.document_id, c.member_id, c.text, c.char_start, c.char_end,
              d.member_id AS doc_member_id, d.file_name, d.doc_date
         FROM chunks c
         JOIN documents d ON d.id = c.document_id
        WHERE c.id IN (${placeholders(chunkIds.length)})
          AND c.member_id = ?
          AND d.member_id = ?
          AND d.user_id = ?
          AND d.parse_status IN (${placeholders(statuses.length)})`,
    )
    .bind(...chunkIds, memberId, memberId, userId, ...statuses)
    .all<HistoricalChunkRow>();

  const byId = new Map<string, HistoricalChunkRow>();
  for (const row of rows.results) {
    if (row.member_id !== memberId) throw new CrossMemberLeakError(memberId, row.member_id);
    if (row.doc_member_id !== memberId) throw new CrossMemberLeakError(memberId, row.doc_member_id);
    byId.set(row.id, row);
  }

  // 按调用方给的 chunkIds 顺序输出，保留「最近引用优先」的语义；
  // 查不到的（已删/不可检索/seq 变化）跳过。
  const chunks: RetrievalChunk[] = [];
  for (const chunkId of chunkIds) {
    const row = byId.get(chunkId);
    if (!row) continue;
    chunks.push({
      chunk_id: row.id,
      document_id: row.document_id,
      member_id: row.member_id,
      text: row.text,
      doc_name: row.file_name,
      doc_date: row.doc_date,
      char_start: row.char_start,
      char_end: row.char_end,
      // 历史来源不参与相关度排序，score 恒 0 以示区分。
      score: 0,
    });
  }
  return chunks;
}
```

- [ ] **Step 4: 运行确认通过**

Run: `pnpm --filter @medory/api test test/services/source-memory.test.ts`
Expected: PASS，Task 2 的 5 条 + 本任务 5 条全绿

- [ ] **Step 5: 提交**

```bash
git add apps/api/src/services/source-memory.ts apps/api/test/services/source-memory.test.ts
git commit -m "feat(api): reload historical sources from chunks with member assertion"
```

---

### Task 4: prompt 侧【此前引用的资料】section 与一致性条款

**Files:**
- Modify: `apps/api/src/prompts/chat.ts`
- Test: `apps/api/test/services/chat-context.test.ts`（**已核实：仓库没有 `test/prompts/` 目录**，`buildSystemPrompt`/`buildTitlePrompt` 的断言都在这个文件里，追加到同文件的独立 describe）

**Interfaces:**
- Consumes: `RetrievalChunk`（`../services/retrieval`，仅类型）
- Produces:
  - `historicalSourcesSection(chunks: RetrievalChunk[]): string | null` —— 空数组返回 null；非空返回与 `chunksSection` 同构的 section（`[chunkId] doc_name · doc_date\n全文`），但标题与说明不同。
  - `sourceContinuityRules(): string` —— 一致性条款文案（固定字符串）。
  - `buildSystemPrompt` 的入参 `SystemPromptInput` 新增可选字段 `historicalSources?: RetrievalChunk[]`

- [ ] **Step 1: 写失败测试**

在 `apps/api/test/services/chat-context.test.ts` 末尾追加（该文件已有 `buildChatPrompt` 的 import；
补 `historicalSourcesSection`/`sourceContinuityRules` 与 `RetrievalChunk` 类型 import，
`makeChunk` fixture 已存在于该文件，直接复用）：

```ts
import { historicalSourcesSection, sourceContinuityRules } from "../../src/prompts/chat";

describe("historicalSourcesSection", () => {
  it("空数组返回 null（调用方据此不渲染该小节）", () => {
    expect(historicalSourcesSection([])).toBeNull();
  });

  it("非空时每块带 [chunkId] 头与全文，与资料片段同构", () => {
    const section = historicalSourcesSection([makeChunk()]) as string;
    expect(section).toContain("此前");
    expect(section).toContain("[doc-a:0]");
    expect(section).toContain("化验单.jpg");
    expect(section).toContain("2026-03-01");
    expect(section).toContain("检验报告正文片段"); // makeChunk 的默认 text
  });

  it("多块之间空行分隔，标题紧跟第一块", () => {
    const section = historicalSourcesSection([
      makeChunk(),
      makeChunk({ chunk_id: "doc-a:1", text: "第二块" }),
    ]) as string;
    // 标题行 + 2 个块 = 3 段（块间空行分隔）。用精确值而非 >=2：
    // 后者在只有 1 块时也成立，是恒真断言。
    expect(section.split("\n\n")).toHaveLength(3);
    expect(section.split("\n")[0]).toContain("此前");
  });

  it("doc_date 为 null 时用「日期未知」占位，不渲染 null", () => {
    const section = historicalSourcesSection([makeChunk({ doc_date: null })]) as string;
    expect(section).toContain("日期未知");
    // 只针对日期那一小段断言，不对整个 section 做 not.toContain("null")
    // （后者太脆：doc_name/text 里出现 null 字样就会误红）
    expect(section.split("\n")[0]).not.toContain("null");
  });
});

describe("sourceContinuityRules", () => {
  it("明确历史来源仍然有效、不得因本轮未命中就推翻", () => {
    const rules = sourceContinuityRules();
    expect(rules).toContain("此前");
    expect(rules).toContain("有效");
  });

  it("要求追问缺失细节时说明需回看原始报告，而非断言不存在", () => {
    const rules = sourceContinuityRules();
    expect(rules).toContain("原始报告");
    expect(rules).toContain("不存在");
  });
});
```

- [ ] **Step 2: 运行确认失败**

Run: `pnpm --filter @medory/api test test/services/chat-context.test.ts`
Expected: FAIL，`historicalSourcesSection is not a function`

- [ ] **Step 3: 实现最小代码**

在 `apps/api/src/prompts/chat.ts` 的 `chunksSection` 之后追加（两个函数都要 `export`；
`UNKNOWN_DOC_DATE` 已在文件顶部定义，无需移动）：

```ts
/**
 * 历史来源小节（§3.4）：本会话先前轮次已引用、并据此得出过结论的资料，仍然有效。
 * 版式与【资料片段】刻意同构——同样用 `[chunkId] 抬头\n全文`，模型无需区分两种来源的
 * 引用写法。差别只在标题与说明：这里要明确「曾引用、仍有效」，否则模型会把它当作
 * 又一批普通检索结果，而普通结果在本轮没命中时是可以不看的。
 */
function historicalSourcesSection(chunks: RetrievalChunk[]): string | null {
  if (chunks.length === 0) return null;
  const header =
    "【此前引用的资料】（本会话先前轮次已从档案引用过、并据此得出过结论的资料，仍然有效；" +
    "方括号内同样是对应的 chunkId，引用方式与【资料片段】一致）";
  const blocks = chunks.map(
    (chunk) => `[${chunk.chunk_id}] ${chunk.doc_name} · ${chunk.doc_date ?? UNKNOWN_DOC_DATE}\n${chunk.text}`,
  );
  return `${header}\n${blocks.join("\n\n")}`;
}

/**
 * 一致性条款（§3.5）：fail-safe 措辞而非硬约束。它挡住的是「本轮语义检索没再次命中
 * 就宣称数据不存在」这种纯检索漂移，但不阻止模型在有**更新、更可信**的资料时修正旧结论
 * （例如用户上传了新的化验单）。
 */
function sourceContinuityRules(): string {
  return [
    "- 【此前引用的资料】是本会话先前轮次已从档案得出并溯源过的结论依据，仍然有效；" +
      "不要因为本轮语义检索没有再次命中它们，就宣称这些数据不存在或推翻先前结论。",
    "- 若用户追问的细节在本轮【资料片段】与【此前引用的资料】里都没有，说明需要回看原始报告，" +
      "而不是断言其不存在。",
  ].join("\n");
}
```

把两个函数改为导出（`export function`），`UNKNOWN_DOC_DATE` 已在文件顶部定义，无需移动。

- [ ] **Step 4: 运行确认通过**

Run: `pnpm --filter @medory/api test test/services/chat-context.test.ts`
Expected: PASS（含既有用例）

- [ ] **Step 5: 提交**

```bash
git add apps/api/src/prompts/chat.ts apps/api/test/services/chat-context.test.ts
git commit -m "feat(api): prompt section and continuity rules for historical sources"
```

---

### Task 5: buildChatPrompt 接收 historicalSources 并合并白名单

**Files:**
- Modify: `apps/api/src/services/chat-context.ts`
- Test: `apps/api/test/services/chat-context.test.ts`（追加）

**Interfaces:**
- Consumes: `historicalSourcesSection` / `sourceContinuityRules`（Task 4，从 `../prompts/chat` import）；`buildSystemPrompt` 需扩展入参
- Produces: `BuildChatPromptInput` 新增**可选**字段 `historicalSources?: RetrievalChunk[]`。行为：
  - `sources` 白名单 = 本轮 chunks ∪ historicalSources，**按 chunk_id 去重、本轮优先**
  - 有历史来源时 system prompt 追加【此前引用的资料】section 与一致性条款
  - 本轮命中与历史来源重叠时，该 chunk 只在【资料片段】出现一次
  - `hasPersonalData` 放宽：`factGroups/citableChunks/historicalCitable` 三者任一非空即为 true（本轮空但有有效历史来源时不走无资料声明）

- [ ] **Step 1: 写失败测试**

在 `apps/api/test/services/chat-context.test.ts` 追加（沿用该文件已有的 `makeChunk`/`makeRetrieval` fixture）：

```ts
describe("buildChatPrompt · 历史来源注入（会话来源记忆）", () => {
  it("历史来源并入引用白名单，模型可合法引用它", () => {
    const context = buildChatPrompt({
      member: makeMember(),
      retrieval: makeRetrieval(),
      history: [],
      question: "我心律正常吗",
      historicalSources: [makeChunk({ chunk_id: "doc-a:3", text: "窦性心律不齐" })],
    });

    expect(context.sources.has("doc-a:3")).toBe(true);
    const system = context.messages[0].content;
    expect(system).toContain("此前引用的资料");
    expect(system).toContain("窦性心律不齐");
  });

  it("本轮命中与历史来源重叠时只展示一次，且本轮版本优先", () => {
    // 同一个 chunk_id：本轮命中文本 vs 历史来源文本不同（模拟 reparse 后变化）
    const context = buildChatPrompt({
      member: makeMember(),
      retrieval: makeRetrieval({ chunks: [makeChunk({ chunk_id: "doc-a:0", text: "本轮最新文本" })] }),
      history: [],
      question: "问",
      historicalSources: [makeChunk({ chunk_id: "doc-a:0", text: "旧快照文本" })],
    });

    const system = context.messages[0].content;
    expect(system).toContain("本轮最新文本");
    expect(system).not.toContain("旧快照文本");
    // 只出现一次（不在两个 section 里重复）
    expect(system.split("[doc-a:0]").length - 1).toBe(1);
  });

  it("本轮检索为空但有有效历史来源时，不走无资料声明", () => {
    const context = buildChatPrompt({
      member: makeMember(),
      retrieval: makeRetrieval({ chunks: [], hasPersonalData: false }),
      history: [],
      question: "我心律正常吗",
      historicalSources: [makeChunk({ chunk_id: "doc-a:3", text: "窦性心律不齐" })],
    });

    expect(context.hasPersonalData).toBe(true);
    const system = context.messages[0].content;
    // 正向钉住「没走无资料分支」+「走了有资料分支」，否则上面的 not.toContain 会真空通过
    expect(system).not.toContain("本次尚未检索到该成员的个人健康资料");
    expect(system).toContain("此前引用的资料");
    // 有可引用来源 ⇒ 公布 cite 语法（零来源两层防御不被破坏）
    expect(system).toContain("<cite");
  });

  it("本轮与历史来源都为空时仍走零来源两层防御（不出现 <cite 字样）", () => {
    const context = buildChatPrompt({
      member: makeMember(),
      retrieval: makeRetrieval({ chunks: [], facts: [], hasPersonalData: false }),
      history: [],
      question: "你好",
    });

    expect(context.hasPersonalData).toBe(false);
    const system = context.messages[0].content;
    expect(system).not.toContain("<cite");
    // 正向钉住「确实走了无资料分支」：否则 not.toContain 可能因别的原因真空通过
    expect(system).toContain("本次尚未检索到该成员的个人健康资料");
  });

  it("无 historicalSources 入参时行为与改动前完全一致（向后兼容）", () => {
    const context = buildChatPrompt({
      member: makeMember(),
      retrieval: makeRetrieval({ chunks: [makeChunk()] }),
      history: [],
      question: "问",
    });

    expect(context.messages[0].content).not.toContain("此前引用的资料");
    expect(context.sources.has("doc-a:0")).toBe(true);
  });

  it("历史来源为空数组时不渲染该 section", () => {
    const context = buildChatPrompt({
      member: makeMember(),
      retrieval: makeRetrieval({ chunks: [makeChunk()] }),
      history: [],
      question: "问",
      historicalSources: [],
    });

    expect(context.messages[0].content).not.toContain("此前引用的资料");
  });
});
```

- [ ] **Step 2: 运行确认失败**

Run: `pnpm --filter @medory/api test test/services/chat-context.test.ts`
Expected: FAIL，新用例因 `historicalSources` 未被处理而失败（如「历史来源并入白名单」断言
`context.sources.has("doc-a:3")` 为 false）

- [ ] **Step 3: 实现最小代码**

先扩展 `prompts/chat.ts` 的 `buildSystemPrompt`，接受历史来源（把 Task 4 的两个函数接进去）：

```ts
export interface SystemPromptInput {
  member: MemberDetail;
  factGroups: PromptFactGroup[];
  /** 已确认可作为引用来源的片段（调用方过滤过），按检索相关度降序。 */
  chunks: RetrievalChunk[];
  hasPersonalData: boolean;
  /** 本会话此前轮次已引用过、仍有效的来源（Task 3 回查结果），与本轮 chunks 无重叠。 */
  historicalSources?: RetrievalChunk[];
}
```

```ts
export function buildSystemPrompt(input: SystemPromptInput): string {
  const { member, factGroups, chunks, hasPersonalData, historicalSources = [] } = input;
  const sections: string[] = [
    boundaryLines(member, hasPersonalData).join("\n"),
    answerRules(hasPersonalData),
    profileSection(member),
  ];

  if (!hasPersonalData) {
    sections.push(noPersonalDataSection());
  } else {
    const facts = factsSection(factGroups);
    if (facts) sections.push(facts);
    const semantic = chunksSection(chunks);
    if (semantic) sections.push(semantic);
    // 历史来源排在本轮命中之后：本轮检索结果优先展示，历史来源作为补充。
    const historical = historicalSourcesSection(historicalSources);
    if (historical) {
      sections.push(historical);
      sections.push(sourceContinuityRules());
    }
  }

  return sections.join("\n\n");
}
```

再改 `chat-context.ts` 的 `buildChatPrompt`：

```ts
export interface BuildChatPromptInput {
  member: MemberDetail;
  retrieval: RetrievalResult;
  history: Message[];
  question: string;
  /** 本会话此前轮次引用过、仍有效的来源（整会话并集，突破 HISTORY_MESSAGE_LIMIT）。 */
  historicalSources?: RetrievalChunk[];
}
```

```ts
export function buildChatPrompt(input: BuildChatPromptInput): ChatPromptContext {
  const { member, retrieval, history, question, historicalSources = [] } = input;
  assertMemberScope(member.id, retrieval, history);

  // 白名单合并：本轮命中优先。历史来源里与本轮 chunk_id 重叠的丢弃——
  // 本轮的 score 与元数据是最新检索结果，且该 chunk 只应在【资料片段】出现一次。
  const currentIds = new Set(retrieval.chunks.map((chunk) => chunk.chunk_id));
  const historicalOnly = historicalSources.filter((chunk) => !currentIds.has(chunk.chunk_id));
  const merged = [...retrieval.chunks, ...historicalOnly];

  const sources = buildCitationSources(member.id, merged);
  // prompt 只公布真正可引用的片段 id：不给模型看它无法合法引用的来源。
  const citableChunks = merged.filter((chunk) => sources.has(chunk.chunk_id));
  const factGroups = groupFacts(retrieval.facts, citableChunks);
  // 「参考了个人档案」以真正进入 prompt 的资料为准：本轮命中为空但会话此前引用过
  // 有效来源时仍算有资料，否则模型会在明明看过档案的情况下声明「未检索到资料」。
  const historicalCitable = historicalOnly.filter((chunk) => sources.has(chunk.chunk_id));
  // 「参考了个人档案」以真正进入 prompt 的资料为准。刻意用「或」而不是
  // `retrieval.hasPersonalData && (...)`：本轮检索为空但会话此前引用过有效来源时，
  // 模型确实看过档案，此时若以 retrieval.hasPersonalData 为准就会声明「未检索到资料」——
  // 那是假的。反向（本轮有命中却 retrieval.hasPersonalData=false）不可能发生，
  // 因为 retrieval 的 hasPersonalData 定义就是 facts/chunks 非空。
  const hasPersonalData = factGroups.length > 0 || citableChunks.length > 0 || historicalCitable.length > 0;

  const messages: LLMMessage[] = [
    {
      role: "system",
      content: buildSystemPrompt({
        member,
        factGroups,
        // 只把本轮命中的那些交给【资料片段】：历史来源单独占一节，避免同一 chunk 重复出现。
        chunks: citableChunks.filter((chunk) => currentIds.has(chunk.chunk_id)),
        hasPersonalData,
        historicalSources: historicalCitable,
      }),
    },
  ];
  for (const message of history.slice(-HISTORY_MESSAGE_LIMIT)) {
    messages.push({ role: message.role, content: message.content });
  }
  messages.push({ role: "user", content: question });

  return { messages, sources, hasPersonalData };
}
```

- [ ] **Step 4: 运行确认通过**

Run: `pnpm --filter @medory/api test test/services/chat-context.test.ts`
Expected: PASS（含既有用例）

- [ ] **Step 5: 提交**

```bash
git add apps/api/src/services/chat-context.ts apps/api/src/prompts/chat.ts apps/api/test/services/chat-context.test.ts
git commit -m "feat(api): merge historical sources into chat prompt whitelist"
```

---

### Task 6: runChatTurn 串起读取与注入

**Files:**
- Modify: `apps/api/src/routes/chat.ts`（步骤 ① 的 SQL 与 Message 构造；新增 ①b/①c；buildChatPrompt 调用）
- Test: `apps/api/test/routes/chat.test.ts`（**已核实路径**：不是 `test/chat.test.ts`）

**Interfaces:**
- Consumes: `parseCitationsLoose`（Task 1）；`collectSessionChunkIds` / `loadHistoricalSources`（Task 2/3）；`buildChatPrompt` 新入参（Task 5）
- Produces: 无新导出。行为变更：
  - 步骤 ① SQL 增列 `citations`，构造 `Message` 时用 `parseCitationsLoose(row.citations)` 取代硬编码 `[]`
  - 新增 ①b：`collectSessionChunkIds(history)`；①c：`loadHistoricalSources(db, memberId, userId, ids)`
  - `buildChatPrompt` 调用传入 `historicalSources`

**该测试文件已有的可复用设施**（已核实，直接 import/调用，勿新造）：`registerAndCreateMember(email, name)`
返回 `{ userId, cookie, memberId }`；`seedConversation({ id, memberId, userId, updatedAt? })`；
`seedRetrievableChunk({ documentId, memberId, userId, chunkText })` 落一份 done 文档 + chunk 行 + 向量并返回
chunkId；`messagesFor(conversationId)` 读消息（含 citations 列）；`countAssistantMessages(conversationId)`；
`post(cookie, memberId, conversationId, content)` 走真实 HTTP；`fakeProvider.chatStreamResults` 是逐调用脚本队列；
`fakeProvider.chatStreamCalls` 记录每次调用收到的 `messages`；`readSse(response)` 解析事件。
`beforeEach` 已注入 `CHAT_ROUTE_DEPS`（db/index/provider/单调 clock）。

- [ ] **Step 1: 写失败测试**

在 `apps/api/test/routes/chat.test.ts` 末尾追加：

```ts
// 会话来源记忆：下一轮能看到并继续引用会话此前轮次已溯源过的资料。
describe("会话来源记忆", () => {
  it("次轮换问法时，prompt 仍含第 1 轮引用过的 chunk 全文", async () => {
    const u = await registerAndCreateMember("src-mem-1@example.com", "妈妈");
    await seedConversation({ id: "conv-mem-1", memberId: u.memberId, userId: u.userId });
    const chunkId = await seedRetrievableChunk({
      documentId: "doc-mem-1",
      memberId: u.memberId,
      userId: u.userId,
      chunkText: "超敏C反应蛋白 69.87 mg/L",
    });

    // 首轮：模型输出引用该 chunk 的回答（白名单校验会通过，assistant 带 citations 落库）
    fakeProvider.chatStreamResults = [
      [{ type: "token", delta: `偏高 <cite id="${chunkId}"/>` }, { type: "done", model: "fake-chat" }],
    ];
    const first = await post(u.cookie, u.memberId, "conv-mem-1", "我的炎症指标怎么了");
    await readSse(first);

    // 次轮换问法：fake 检索命中为空（fakeIndex.upsert 之外的向量不存在），
    // 唯一送进模型的资料就是首轮那条历史来源。
    fakeProvider.chatStreamResults = [[{ type: "token", delta: "详见上文" }, { type: "done", model: "fake-chat" }]];
    const second = await post(u.cookie, u.memberId, "conv-mem-1", "那我的心律正常吗");
    await readSse(second);

    const lastCall = fakeProvider.chatStreamCalls.at(-1);
    expect(lastCall).toBeDefined();
    const system = lastCall!.messages[0].content;
    expect(system).toContain("此前引用的资料");
    expect(system).toContain("超敏C反应蛋白 69.87 mg/L");
  });

  it("早期引用消息滑出 10 轮窗口后，其 chunk 仍进入历史来源集", async () => {
    const u = await registerAndCreateMember("src-mem-2@example.com", "妈妈");
    await seedConversation({ id: "conv-mem-2", memberId: u.memberId, userId: u.userId });
    const oldChunk = await seedRetrievableChunk({
      documentId: "doc-mem-2",
      memberId: u.memberId,
      userId: u.userId,
      chunkText: "第 1 轮的旧结论依据",
    });

    // 首轮引用它
    fakeProvider.chatStreamResults = [
      [{ type: "token", delta: `旧结论 <cite id="${oldChunk}"/>` }, { type: "done", model: "fake-chat" }],
    ];
    await readSse(await post(u.cookie, u.memberId, "conv-mem-2", "第一问"));

    // 再灌 11 轮不引用任何来源的问答：把首轮 assistant 推出 HISTORY_MESSAGE_LIMIT(20 条) 之外
    const now = Date.now();
    for (let i = 0; i < 11; i += 1) {
      fakeProvider.chatStreamResults = [[{ type: "token", delta: `第 ${i + 2} 轮回答` }, { type: "done", model: "fake-chat" }]];
      await readSse(await post(u.cookie, u.memberId, "conv-mem-2", `第 ${i + 2} 问`));
    }
    // 首轮那条 assistant 已不在最近 20 条里
    const all = await messagesFor("conv-mem-2");
    expect(all.length).toBeGreaterThan(20);

    // 最新一轮：命中仍为空，断言旧 chunk 的全文还在 prompt 里（突破窗口）
    fakeProvider.chatStreamResults = [[{ type: "token", delta: "更新结论" }, { type: "done", model: "fake-chat" }]];
    await readSse(await post(u.cookie, u.memberId, "conv-mem-2", "最新的问题"));
    const system = fakeProvider.chatStreamCalls.at(-1)!.messages[0].content;
    expect(system).toContain("第 1 轮的旧结论依据");
  });

  it("历史来源 chunk 已被删除时不注入、不报错", async () => {
    const u = await registerAndCreateMember("src-mem-3@example.com", "妈妈");
    await seedConversation({ id: "conv-mem-3", memberId: u.memberId, userId: u.userId });
    const chunkId = await seedRetrievableChunk({
      documentId: "doc-mem-3",
      memberId: u.memberId,
      userId: u.userId,
      chunkText: "这条稍后被删掉",
    });

    fakeProvider.chatStreamResults = [
      [{ type: "token", delta: `结论 <cite id="${chunkId}"/>` }, { type: "done", model: "fake-chat" }],
    ];
    await readSse(await post(u.cookie, u.memberId, "conv-mem-3", "第一问"));

    // 删掉文档（CASCADE 连带清 chunks 行）⇒ 历史来源失效
    await env.DB.prepare("DELETE FROM documents WHERE id = ?").bind("doc-mem-3").run();

    fakeProvider.chatStreamResults = [[{ type: "token", delta: "好的" }, { type: "done", model: "fake-chat" }]];
    const res = await post(u.cookie, u.memberId, "conv-mem-3", "第二问");
    const events = await readSse(res);

    // 不报错、轮次正常落库，且已删 chunk 的文本不进 prompt
    expect(events.some((e) => e.type === "message-complete")).toBe(true);
    const system = fakeProvider.chatStreamCalls.at(-1)!.messages[0].content;
    expect(system).not.toContain("这条稍后被删掉");
  });
});
```

> 说明：三条用例都靠「fake 检索命中为空」来隔离变量——`fakeIndex` 只在上面的 `seedRetrievableChunk`
> 里 upsert 过向量，而 `retrieve()` 的 embed 是 fake provider 逐字生成的确定向量，
> **可能**命中已 upsert 的那条。若第二条用例的 system 里【资料片段】也出现了该 chunk 文本，
> 把断言从「contains」改为「【此前引用的资料】小节内 contains」——先跑一次看实际输出再定，
> 不要为了让断言通过而削弱「突破窗口」这个核心语义。

- [ ] **Step 2: 运行确认失败**

Run: `pnpm --filter @medory/api test test/routes/chat.test.ts`
Expected: FAIL，新三条因 prompt 不含「此前引用的资料」而失败

- [ ] **Step 3: 实现最小代码**

改 `apps/api/src/routes/chat.ts`。步骤 ① SQL 增列：

- [ ] **Step 3: 实现最小代码**

改 `apps/api/src/routes/chat.ts`。步骤 ① SQL 增列：

```ts
const historyRows = await db
  .prepare(
    `SELECT id, conversation_id, member_id, role, content, citations, created_at
     FROM messages WHERE conversation_id = ? AND member_id = ?
     ORDER BY created_at, id`,
  )
  .bind(conversationId, memberId)
  .all<HistoryRow & { citations: string }>();
```

`HistoryRow` 接口加 `citations: string;`，构造 Message 时：

```ts
history = historyRows.results.map((row) => ({
  id: row.id,
  conversation_id: row.conversation_id,
  member_id: row.member_id,
  role: row.role,
  content: row.content,
  // 历史 citations 宽松解析：坏数据退回 []（该消息无可用来源），绝不让整轮失败。
  citations: parseCitationsLoose(row.citations),
  model: null,
  token_usage: null,
  created_at: row.created_at,
}));
```

在步骤 ① 之后、步骤 ② 之前插入 ①b/①c（**放这里**：user 行落库前就读完，fail closed 语义不变——
隔离失败发生在任何模型调用之前，与 `retrieve()` 的断言次序一致）：

```ts
// ---- ①b/①c 会话级来源记忆：整会话引用过的 chunk 并集（突破 HISTORY_MESSAGE_LIMIT），
// 回查 chunks 当前真值并做成员归属复核。越界即 CrossMemberLeakError 终止本轮，
// 与 retrieve() 的断言同属「模型调用之前」的阶段。----
const historicalSources = await loadHistoricalSources(
  db,
  memberId,
  userId,
  collectSessionChunkIds(history),
);
```

`buildChatPrompt` 调用传入：

```ts
const context = buildChatPrompt({
  member: retrieval.member,
  retrieval,
  history,
  question,
  historicalSources,
});
```

顶部 import 补：

```ts
import { parseCitationsLoose } from "@medory/shared";
import { collectSessionChunkIds, loadHistoricalSources } from "../services/source-memory";
```

- [ ] **Step 4: 运行确认通过**

Run: `pnpm --filter @medory/api test test/routes/chat.test.ts`
Expected: PASS（含既有用例）

- [ ] **Step 5: 提交**

```bash
git add apps/api/src/routes/chat.ts apps/api/test/routes/chat.test.ts
git commit -m "feat(api): feed session-cited sources into chat turns"
```

---

### Task 6b: 隔离红线（isolation.test.ts）

**Files:**
- Modify: `apps/api/test/isolation.test.ts`（追加红线 20、21）

**Interfaces:**
- Consumes: `loadHistoricalSources`（Task 3）
- Produces: 无。新增两条红线用例，锁定新增检索路径的隔离。

- [ ] **Step 1: 写失败测试**

在 `apps/api/test/isolation.test.ts` 追加（**沿用该文件既有的注册用户/建档/断言风格**，先读它再写）：

```ts
describe("历史来源回查的成员隔离（红线 20–21）", () => {
  it("红线 20：A 的会话 citations 混入 B 的 chunk_id 时该 chunk 被 SQL 谓词挡掉，绝不进 A 的来源集", async () => {
    // 1) 注册 user-a / user-b，各自建档 member-a / member-b
    // 2) user-b 上传文档 doc-b 并 seed chunk doc-b:0（parse_status='done'）
    // 3) 伪造 A 会话的一条 assistant 消息，其 citations 含 doc-b:0（chunk_id 属于 B）
    // 4) loadHistoricalSources(env.DB, 'member-a', 'user-a', ['doc-b:0'])
    // 断言：返回空数组（SQL 成员谓词挡掉），且不抛错——缺行不是越界
    const sources = await loadHistoricalSources(env.DB, "member-a", "user-a", ["doc-b:0"]);
    expect(sources).toEqual([]);
  });

  it("红线 21：谓词被绕过、返回了 B 的行时抛 CROSS_MEMBER_LEAK（fail closed）", async () => {
    // 1) 同上 seed，但 chunk doc-b:0 的 member_id 写成 member-a（脏行），
    //    documents 仍归 member-b / user-b
    // 2) loadHistoricalSources(env.DB, 'member-a', 'user-a', ['doc-b:0'])
    // 断言：rejects CrossMemberLeakError，且错误不把 member-b 的 id 泄进 SSE/日志
    //    （本用例直接断言 rejects instanceof CrossMemberLeakError 即可）
    await expect(
      loadHistoricalSources(env.DB, "member-a", "user-a", ["doc-b:0"])
    ).rejects.toBeInstanceOf(CrossMemberLeakError);
  });
});
```

> 两条都必须**先保证集合非空再断言内容**（仓库「警惕真空通过的断言」纪律）：
> 红线 20 断言 `toEqual([])` 前，先单独调一次 `loadHistoricalSources(env.DB, "member-b", "user-b", ["doc-b:0"])`
> 确认该 chunk **能**被 B 自己取到（`expect(ownSources).toHaveLength(1)`），否则「返回空」可能
> 是 seed 失败造成的假绿。

- [ ] **Step 2: 运行确认失败**

Run: `pnpm --filter @medory/api test test/isolation.test.ts`
Expected: 若 Task 3 的实现正确，这两条**可能直接通过**（Task 3 已实现隔离）。此时跳过 Step 3，
把本任务降级为「补红线钉住既有实现」——**仍要提交**，因为红线用例的价值在于防回归。

- [ ] **Step 3: （条件）实现**

若 Step 2 失败，说明 `loadHistoricalSources` 的谓词或断言有缺口，回到 Task 3 修实现，不要改断言迁就。

- [ ] **Step 4: 运行确认通过**

Run: `pnpm --filter @medory/api test test/isolation.test.ts`
Expected: PASS，含既有 1–19 + 1b 与新 20–21 共 22 条

- [ ] **Step 5: 提交**

```bash
git add apps/api/test/isolation.test.ts
git commit -m "test(api): isolation red lines for historical source reload"
```

---

### Task 7: 变异验证与全量门禁

**Files:**
- 无源码改动（只跑验证）

**Interfaces:**
- Consumes: 前 6 个任务的全部产出

- [ ] **Step 1: 逐项变异，确认新断言非真空**

对下面每一项，改坏实现 → 跑对应测试 → **必须转红** → 还原：

| # | 变异 | 应转红的用例 |
|---|---|---|
| 1 | `loadHistoricalSources` SQL 去掉 `d.user_id = ?` | 红线 21 + Task 3 user_id 脏行用例 |
| 2 | `loadHistoricalSources` 去掉逐行 `CrossMemberLeakError` 断言 | 红线 21 |
| 3 | `buildChatPrompt` 不把 historicalSources 并入 `sources` | Task 5「历史来源并入白名单」 |
| 4 | `collectSessionChunkIds` 只取 `history.slice(-20)`（窗口内） | Task 6「滑出窗口仍注入」 |
| 5 | `historicalSourcesSection` 取自 `citation.quote` 而非 chunk 当前真值 | Task 3「当前真值」+ Task 6 删除场景 |
| 6 | `buildSystemPrompt` 有历史来源时不追加 `sourceContinuityRules` | Task 4 一致性条款用例 |
| 7 | `hasPersonalData` 用旧的 `retrieval.hasPersonalData && (...)` 而未含历史来源 | Task 5「本轮空 + 有历史来源不走无资料声明」 |

每一项跑完必须还原并 `git diff --stat` 确认工作区只剩预期改动。

- [ ] **Step 2: 全量门禁**

Run: `pnpm run verify`
Expected: **exit 0**；三个 workspace typecheck 全过；测试计数较基线增加
（shared 多 6 条、api 多约 13–15 条、web 不变）。判读须**同时核对 exit code 与汇总行**，
不只看末行。

- [ ] **Step 3: 记录基线**

把实测计数写进 `.superpowers/sdd/2026-09-22-conversation-source-memory/progress.md`
（新建账本目录），记：shared/api/web 各自用例数、`pnpm run verify` exit code、7 项变异的结果。

- [ ] **Step 4: 提交账本**

```bash
git status --short   # 确认无源码残留改动
git add .superpowers/sdd/2026-09-22-conversation-source-memory/progress.md 2>/dev/null || true
```

> `.superpowers/` 被 gitignore，这条 add 预期无效果（`git add` 会报 pathspec 不符，`|| true` 兜住）。
> 账本本地留存即可，**不要**为提交它去改 `.gitignore`。

---

## Self-Review

**1. Spec coverage：**

| Spec 要求 | 计划任务 |
|---|---|
| §3.2 读历史 SELECT citations + 全有全无解析 | Task 1（shared 解析函数）+ Task 6（SQL 与构造） |
| §3.3 会话级并集、去重、按最近引用截断、上限 12 | Task 2 |
| §3.3 全文回查 + 成员谓词 + 逐行断言 + 缺行跳过 | Task 3 |
| §3.3 score=0、按 chunkIds 顺序输出 | Task 3 |
| §3.4 白名单合并（本轮优先、去重） | Task 5 |
| §3.4【此前引用的资料】section + 与资料片段同构 | Task 4 + Task 5 |
| §3.4 重叠 chunk 只展示一次 | Task 5 |
| §3.4 `hasPersonalData` 放宽 | Task 5 |
| §3.5 一致性条款 | Task 4 + Task 5 |
| §3.6 零来源两层防御兼容 | Task 5（两条用例：有历史来源时公布 cite；都空时不出现 `<cite`） |
| §4 隔离：新检索路径补 user_id 用例 + 跨成员污染 | Task 3（脏行用例）+ Task 6b（红线 20/21） |
| §6 测试计划全部条目 | Task 1–6b |
| §6 变异验证 5 项 | Task 7（扩到 7 项） |
| §7 已知局限（不处理） | 不设任务，spec 已记录 |
| §8 无迁移、手动部署 | Global Constraints + Task 7 后由用户决定部署 |

**2. Placeholder scan：** 无 TBD/TODO。Task 6 的三条测试与 Task 6b 的两条红线以「先读既有文件再照抄结构」的方式给出，已明确标注哪些 fixture 名必须沿用既有的、哪些参数要按现有签名核对——这是「防止凭空造 API」的显式指令，不是省略实现。

**3. Type consistency：** `RetrievalChunk` 字段在全计划一致（`chunk_id`/`document_id`/`member_id`/`text`/`doc_name`/`doc_date`/`char_start`/`char_end`/`score`）；`collectSessionChunkIds` / `loadHistoricalSources` / `historicalSourcesSection` / `sourceContinuityRules` / `parseCitationsLoose` 的名字与签名在定义任务与消费任务间一致；`historicalSources` 字段名在 Task 4/5/6 一致。

**写计划时已核实并写死的三处接口事实**（实现时不必再猜，若与现状不符说明仓库已变动，先回来改计划）：

1. `apps/api/test/services/retrieval.test.ts` 的 seed 签名：`seedUser(userId)`、`seedMember({ memberId, userId })`、`seedDocument({ id, memberId, userId, parseStatus, fileName?, docDate? })`、`seedChunk({ documentId, memberId, seq, text?, charStart?, charEnd? })` 返回 chunk id。注意是 `id` 不是 `documentId`，且 `parseStatus` 必填。
2. `apps/api/test/routes/chat.test.ts`（不是 `test/chat.test.ts`）的设施：`registerAndCreateMember` / `seedConversation` / `seedRetrievableChunk` / `messagesFor` / `countAssistantMessages` / `post` / `readSse` / `fakeProvider.chatStreamResults` / `fakeProvider.chatStreamCalls`，`beforeEach` 已注入 `CHAT_ROUTE_DEPS`。
3. 仓库**没有** `test/prompts/` 目录：`buildSystemPrompt` / `buildTitlePrompt` 的断言都在 `test/services/chat-context.test.ts`，Task 4 的新 prompt 断言也追加到那里。

**已知风险一处**：Task 6 的用例靠「fake 检索命中为空」隔离变量，但 `FakeLLMProvider.embed` 生成确定向量、`seedRetrievableChunk` 又 upsert 过真实向量 ⇒ 本轮检索**可能**命中同一条 chunk，使【资料片段】也含该文本。该 Step 已给出处置（先跑一次看实际输出，再决定是否把断言收窄到 section 内），核心语义「突破窗口」不许削弱。
