# Medory M3：会话、分层检索与流式问答实施计划

> **代理执行者须知：** 必须使用 `superpowers:subagent-driven-development`（推荐）或 `superpowers:executing-plans` 子技能，逐任务执行本计划。步骤使用复选框（`- [ ]`）跟踪；每个任务完成后先做规格合规与代码质量评审，再进入下一个任务。

**目标：** 在现有 M2 资料上传、解析、分块和 Vectorize 索引之上，打通「成员档案 → 会话 → 三层隔离检索 → SSE 流式回答 → 引用溯源」闭环，并提供搜索与可现场验收的前端会话体验。

**架构：** 先冻结 shared 契约和 D1 `0004` 迁移，再按“契约/持久化 → 会话守卫 → 检索 → Prompt 上下文 → 流式 provider → 消息 SSE → 前端 → 搜索/验收”的顺序推进。RAG 服务只接受已经由 URL 中间件验证的 `memberId`，每次检索同时读取成员画像、`document_facts` 和 Vectorize 片段；Vectorize metadata 过滤、D1 二次过滤与运行时越界断言三层共同守住成员隔离。保留 M2 的非流式 `chat()` 给解析流水线，新增独立 `chatStream()` 给会话问答；assistant 只有在完整流正常结束且 citation marker 全部通过白名单校验后才落库。

**技术栈：** Hono 4 + Cloudflare Workers + D1 + Vectorize + AI Gateway + OpenAI-compatible SSE；React 18 + TypeScript + Vite + React Router v6 + TanStack Query v5 + Tailwind CSS v3 + shadcn/ui + `react-markdown`/`remark-gfm`；共享 Zod 契约；Vitest + `@cloudflare/vitest-pool-workers`，Vectorize/AI 全部使用 fake，不访问真实远程服务。

## 全局约束

- **成员隔离是第一性约束**：返回成员 A 的数据时绝不掺入成员 B 的；检测到越界时抛 `CrossMemberLeakError`，不得静默过滤、降级或继续调用模型。
- **memberId 来源**：只能读取 `c.get("memberId")`；它来自 URL 的 `:memberId` 并经过 `requireMemberAccess`，禁止从 body/query 接受成员身份。
- **会话资源守卫**：`conversationId` 必须叠加 `requireConversationAccess`，查询条件同时包含 `conversation_id`、`member_id` 和 `user_id`；不存在与越权统一返回 `{ error: "NOT_FOUND" }` 404。
- **检索双过滤**：Vectorize query 必须使用 `filter: { member_id }`；所有命中 ID 都必须经 D1 `member_id`/`document_id` 二次校验，并检查 Vector metadata 与 D1 行归属。
- **可检索文档**：只有 `parse_status IN ('done','partial')` 参与检索；`failed`、`pending`、`processing`、`deleting` 完全排除。
- **三层检索完整纳入 M3**：①成员画像每次必读；②指标/趋势问题按 `document_facts` 精确查询；③其它问题以 Vectorize 语义检索为主，仍可用 facts 兜底。
- **引用白名单**：模型只能引用本次检索结果中的 `chunkId`/`factId`；未知 marker、越界来源或删除后的来源令整次回答失败，不得把未经验证的 marker 变成 citation。
- **流式落库**：先落 user message；assistant 只能在 stream 正常完成、引用解析成功后一次性落库。断流、abort、模型错误、客户端断开不得落半截成功 assistant。
- **历史窗口**：UI 返回会话的全部消息；模型上下文只保留最近 10 轮（每轮一条 user + 一条 assistant）。
- **无资料会话**：允许发送；Prompt 必须明确“该成员暂无健康资料，以下回答基于通用医学知识、未参考个人资料”，仍保留免责与急症提示。
- **医疗安全**：Prompt 固定声明 AI 不替代执业医师诊断，紧急情况请立即就医；回答末尾附免责声明；急症信号优先提示就医。
- **Prompt 集中管理**：所有 chat system/developer prompt 放 `apps/api/src/prompts/`，业务 route 不内联完整 Prompt。
- **LLM 单一出口**：保留 `LLMProvider.chat/vision/embed`，新增 `chatStream`；生产只通过 `createLLMProvider(env)`，不得在路由直连厂商。
- **离线测试**：使用 `FakeLLMProvider`、`createFakeVectorIndex` 和内存 D1；不在 Vitest 中访问 AI Gateway、Workers AI、Vectorize 或真实 R2 S3。
- **D1 迁移**：创建 `0004_conversations_messages.sql`，不修改已应用的 `0001`–`0003`；外键使用 `ON DELETE CASCADE`，同时保留冗余 `member_id`。
- **SSE**：使用 Hono `streamSSE` 或等价 Web Streams；生产不接受 query 参数作为测试开关，不复制 M2 解析 SSE 的 `once=1` 生产语义。
- **前端成员作用域**：所有 query key、流控制器、路由跳转和引用原件 URL 必须包含 `memberId`；切换成员时 abort 旧流，旧 token 不得写入新会话。
- **前端设计**：先读本地 `DESIGN.md`；使用暖奶油画布、四阶绿色、12px 卡片、50px pill 按钮、紧凑层级；不引入渐变；窄屏无横向溢出。
- **现有未提交改动**：开始每个任务都先执行 `git status --short`；不得覆盖或回退当前 [apps/web/src/routes/AppShell.tsx](apps/web/src/routes/AppShell.tsx) 与 [apps/web/src/routes/AppShell.test.tsx](apps/web/src/routes/AppShell.test.tsx) 的用户改动。提交时只显式添加本任务目标文件。
- **M2 未完成的线上前置**：真实 AI Gateway/模型凭证、远程 D1 migration、重新部署和真实图片/PDF/Vectorize 线上验收不能假定已完成；离线任务不写真实密钥、不改变 fake 测试边界。
- **验证门禁**：每个任务至少运行针对性测试；每个任务结束运行 `pnpm run verify`，前端任务结束追加 `pnpm build:web`。
- **提交规范**：每个 commit message 末尾必须附 `Co-Authored-By: Claude Opus 4.8 <noreply@anthropic.com>`。

***

## 文件结构与职责地图

### 共享契约

- `packages/shared/src/conversation.ts`：会话/消息/citation/token usage 读模型、请求 schema、SSE event schema。
- `packages/shared/src/search.ts`：元数据搜索请求与分组结果契约。
- `packages/shared/src/index.ts`：追加两个 barrel export。
- `packages/shared/src/*.test.ts`：契约边界测试。

### API 后端

- `apps/api/migrations/0004_conversations_messages.sql`：会话和消息表、级联与索引。
- `apps/api/src/types.ts`：增加 `ConversationMessage`、`AppVariables.conversationId` 与 chat 依赖类型。
- `apps/api/src/middleware/require-conversation-access.ts`：成员范围内会话资源守卫。
- `apps/api/src/routes/conversations.ts`：会话 CRUD 与消息 SSE 端点装配；具体 chat 编排调用独立 service。
- `apps/api/src/routes/search.ts`：当前用户范围内的成员/会话标题/资料文件名搜索。
- `apps/api/src/services/retrieval.ts`：三层检索、归属校验、`CrossMemberLeakError`。
- `apps/api/src/services/chat-context.ts`：历史窗口、资料上下文和 Prompt 输入组装。
- `apps/api/src/services/citations.ts`：marker 白名单解析、citation 读模型构造。
- `apps/api/src/services/llm/types.ts`、`openai-compatible.ts`、`config.ts`：增量流式 provider，不破坏 M2 非流式调用。
- `apps/api/src/prompts/chat.ts`：身份、无资料、医疗免责、急症和 citation 契约。
- `apps/api/src/index.ts`：先 search，再 members 下 conversations route，保持现有 document events 在 documents 通配路由之前。
- `apps/api/test/migrations.test.ts`：0004 表/索引/级联测试。
- `apps/api/test/routes/conversations.test.ts`：CRUD、隔离和完整 history。
- `apps/api/test/services/retrieval.test.ts`：三层检索及恶意 metadata/D1 行。
- `apps/api/test/services/chat-context.test.ts`：Prompt 与 10 轮窗口。
- `apps/api/test/services/citations.test.ts`：marker 白名单和 offset。
- `apps/api/test/services/llm-stream.test.ts`：OpenAI SSE 分片、错误、abort。
- `apps/api/test/routes/chat.test.ts`：消息写入顺序、SSE、断流和 assistant 原子性。
- `apps/api/test/isolation.test.ts`：补充会话、检索、引用和 prompt 红线。

### Web 前端

- `apps/web/src/features/chat/useConversations.ts`：成员作用域的列表/详情/CRUD query 与 mutation。
- `apps/web/src/features/chat/chatStream.ts`：fetch POST + `ReadableStream` SSE parser，接受 `AbortSignal`。
- `apps/web/src/features/chat/useChatStream.ts`：发送状态、乐观 user message、token 拼接、abort/错误清理。
- `apps/web/src/features/chat/MemberIdentityBar.tsx`：成员头像、姓名、年龄和隔离声明。
- `apps/web/src/features/chat/MessageList.tsx`、`MessageBubble.tsx`、`Composer.tsx`：消息流与输入交互。
- `apps/web/src/features/chat/CitationCard.tsx`、`CitationPreviewDrawer.tsx`：引用展示、原件/全文复用与 offset 高亮。
- `apps/web/src/routes/ConversationView.tsx`：会话详情页。
- `apps/web/src/features/search/SearchPopover.tsx`、`useSearch.ts`：元数据搜索与跳转。
- `apps/web/src/main.tsx`：新增会话路由。
- `apps/web/src/features/members/MemberRow.tsx`、`CollapsedMemberMenu.tsx`：会话目录/子项；不得改变当前 AppShell 未提交行为。
- `apps/web/src/routes/MemberView.tsx`、`MemberDocumentsView.tsx`：无资料可问、会话入口、处理中提示。
- `apps/web/package.json`、`pnpm-lock.yaml`：仅追加 `react-markdown`、`remark-gfm`。

***

## 任务总览与依赖链

| 任务 | 交付物                                   | 依赖    |
| ---- | ------------------------------------- | ----- |
| 1    | Shared 会话/消息/citation/SSE 契约          | —     |
| 2    | D1 `0004` 迁移、成员真实 conversation\_count | 1     |
| 3    | 会话访问守卫与 CRUD API                      | 1–2   |
| 4    | 三层隔离检索服务                              | 1–3   |
| 5    | 聊天上下文、Prompt 与引用标记解析器   | 4     |
| 6    | LLM `chatStream` 与 fake               | 1、5   |
| 7    | 消息 SSE API 与端到端后端红线                   | 3–6   |
| 8    | 前端会话数据层、流 parser 和基础会话页               | 1、3、7 |
| 9    | 引用卡片、预览抽屉与成员首页整合                      | 5、8   |
| 10   | 成员树、Shell 动作和元数据搜索                    | 3、8–9 |
| 11   | 全量测试、隔离专项、部署与浏览器现场验收                  | 1–10  |

任务 1–7 是后端连续段；任务 8–10 是前端连续段。每个任务独立提交并经过评审；除用户明确改变执行方式外，不并行修改相互依赖的文件。

***

## 任务 1: 共享会话、消息、引用与流事件契约

**文件：**

- 新建： `packages/shared/src/conversation.ts`
- 新建： `packages/shared/src/search.ts`
- 新建： `packages/shared/src/conversation.test.ts`
- 新建： `packages/shared/src/search.test.ts`
- 修改： `packages/shared/src/index.ts`
- 修改： `packages/shared/package.json` （仅当现有测试脚本不存在时）

**接口：**

- 输入依赖：现有 `MemberSummary`/`DocumentFact`/`ParseStatus` 约定。
- 输出接口：`ConversationSummary`、`ConversationDetail`、`Message`、`Citation`、`TokenUsage`、`CreateConversationRequest`、`RenameConversationRequest`、`SendMessageRequest`、`ChatStreamEvent`、`SearchResults`，以及所有请求和事件载荷的校验 schema。
- [ ] **步骤 1：编写预期失败的 schema 测试**

```ts
it("accepts a citation with a chunk and source offsets", () => {
  const result = citationSchema.parse({
    doc_id: "doc-a", chunk_id: "doc-a:0", doc_name: "化验单.jpg",
    doc_date: "2026-03-14", quote: "空腹血糖 8.9 mmol/L",
    char_start: 12, char_end: 25,
  });
  expect(result.chunk_id).toBe("doc-a:0");
});

it("rejects a message with a member different from its conversation boundary", () => {
  expect(messageSchema.safeParse({
    id: "m", conversation_id: "c", member_id: "", role: "assistant",
    content: "x", citations: [], created_at: 1,
  }).success).toBe(false);
});

it("accepts all stream event variants and rejects unknown event type", () => {
  expect(chatStreamEventSchema.parse({ type: "token", delta: "血糖" })).toEqual({
    type: "token", delta: "血糖",
  });
  expect(chatStreamEventSchema.safeParse({ type: "unknown" }).success).toBe(false);
});
```

使用以下明确的 schema 结构：

```ts
export const citationSchema = z.object({
  doc_id: z.string().min(1), chunk_id: z.string().min(1),
  doc_name: z.string().min(1), doc_date: z.string().nullable(),
  quote: z.string().min(1), char_start: z.number().int().nonnegative().nullable(),
  char_end: z.number().int().nonnegative().nullable(),
});
export const tokenUsageSchema = z.object({ prompt: z.number().int().nonnegative(), completion: z.number().int().nonnegative() });
export const messageSchema = z.object({
  id: z.string().min(1), conversation_id: z.string().min(1), member_id: z.string().min(1),
  role: z.enum(["user", "assistant"]), content: z.string(),
  citations: z.array(citationSchema), model: z.string().nullable().optional(),
  token_usage: tokenUsageSchema.nullable().optional(), created_at: z.number(),
});
```

- [ ] **步骤 2：运行 shared 测试，确认因缺少导出而失败**

运行：`pnpm --filter @medory/shared test -- src/conversation.test.ts src/search.test.ts`

预期：失败，因为新的 schema 模块和 barrel 导出尚不存在。

- [ ] **步骤 3：实现共享契约**

定义：

```ts
export type ConversationSummary = {
  id: string; member_id: string; title: string; created_at: number; updated_at: number; message_count: number;
};
export type ConversationDetail = ConversationSummary & { messages: Message[] };
export type Message = z.infer<typeof messageSchema>;
export type Citation = z.infer<typeof citationSchema>;
export type TokenUsage = z.infer<typeof tokenUsageSchema>;
export const createConversationSchema = z.object({ title: z.string().trim().min(1).max(200).optional() });
export const renameConversationSchema = z.object({ title: z.string().trim().min(1).max(200) });
export const sendMessageSchema = z.object({ content: z.string().trim().min(1).max(20_000) });
```

流事件使用可辨识联合类型：

```ts
export const chatStreamEventSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("message-start"), message_id: z.string() }),
  z.object({ type: z.literal("token"), delta: z.string() }),
  z.object({ type: z.literal("citation"), citation: citationSchema }),
  z.object({ type: z.literal("message-complete"), message: messageSchema }),
  z.object({ type: z.literal("error"), code: z.string() }),
]);
export type ChatStreamEvent = z.infer<typeof chatStreamEventSchema>;
```

将搜索结果定义为当前用户范围内的三个分组：

```ts
export type SearchResults = {
  members: Array<{ id: string; name: string }>;
  conversations: Array<{ id: string; member_id: string; member_name: string; title: string }>;
  documents: Array<{ id: string; member_id: string; member_name: string; file_name: string }>;
};
export const searchQuerySchema = z.object({ q: z.string().trim().min(1).max(100) });
```

- [ ] **步骤 4：运行契约测试与类型检查**

运行：`pnpm --filter @medory/shared test -- src/conversation.test.ts src/search.test.ts && pnpm --filter @medory/shared typecheck`

预期：所有新增测试通过，且现有 shared 契约没有失败。

- [ ] **步骤 5：运行仓库基线验证**

运行：`pnpm run verify`

预期：现有 M2 测试继续通过；没有改动任何 `AppShell` 文件。

- [ ] **步骤 6：只提交任务 1 的文件**

```bash
git add packages/shared/src/conversation.ts packages/shared/src/search.ts \
  packages/shared/src/conversation.test.ts packages/shared/src/search.test.ts \
  packages/shared/src/index.ts packages/shared/package.json pnpm-lock.yaml
git commit -m "feat(shared): add conversation and chat contracts

Co-Authored-By: Claude Opus 4.8 <noreply@anthropic.com>"
```

***

## 任务 2: D1 `0004` 迁移与真实成员会话计数

**文件：**

- 新建： `apps/api/migrations/0004_conversations_messages.sql`
- 修改： `apps/api/src/routes/members.ts`
- 修改： `apps/api/src/types.ts` （仅在共享行类型确有需要时）
- 修改： `apps/api/test/migrations.test.ts`
- 修改： `apps/api/test/routes/members.test.ts`

**接口：**

- 输入依赖：任务 1 的共享模型；`0002` 中现有的 `members` 表，以及 `0003` 中的 `documents/chunks/facts`。
- 输出接口：`conversations` 和 `messages` 表、`idx_conversations_member`、`idx_messages_conversation`、`idx_messages_member_created`，以及按成员/用户范围真实统计 `conversation_count` 的成员列表。
- [ ] **步骤 1：添加 migration 红灯测试**

```ts
it("creates conversations and messages with member-scoped cascade", async () => {
  const { userId, memberId } = await seedUserAndMember();
  await env.DB.prepare(
    `INSERT INTO conversations (id, member_id, user_id, title, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?)`
  ).bind("conv-a", memberId, userId, "与妈妈的会话 · 2026-08-24", 1, 1).run();
  await env.DB.prepare(
    `INSERT INTO messages (id, conversation_id, member_id, role, content, citations, created_at)
     VALUES (?, ?, ?, 'user', ?, ?, ?)`
  ).bind("msg-a", "conv-a", memberId, "问题", "[]", 2).run();
  await env.DB.prepare("DELETE FROM members WHERE id = ?").bind(memberId).run();
  expect((await env.DB.prepare("SELECT COUNT(*) n FROM conversations").first<{ n: number }>())?.n).toBe(0);
  expect((await env.DB.prepare("SELECT COUNT(*) n FROM messages").first<{ n: number }>())?.n).toBe(0);
});

it("counts conversations only for the requested user and member", async () => {
  // 播种两个成员，只在第一个成员下创建一个会话。
  // GET /api/members 必须分别返回 1 和 0，绝不能返回全局计数。
});
```

- [ ] **步骤 2：运行 migration/成员测试，确认因缺表而失败**

运行：`pnpm --filter @medory/api test -- test/migrations.test.ts test/routes/members.test.ts`

预期：新增 migration 测试以 `no such table: conversations` 失败，计数测试观察到每个成员仍返回旧常量 `0`。

- [ ] **步骤 3：编写版本化 migration**

创建：

```sql
CREATE TABLE IF NOT EXISTS conversations (
  id TEXT PRIMARY KEY,
  member_id TEXT NOT NULL REFERENCES members(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL,
  title TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_conversations_member ON conversations(member_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_conversations_user ON conversations(user_id, updated_at DESC);

CREATE TABLE IF NOT EXISTS messages (
  id TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  member_id TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('user', 'assistant')),
  content TEXT NOT NULL,
  citations TEXT NOT NULL DEFAULT '[]',
  model TEXT,
  token_usage TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_messages_conversation ON messages(conversation_id, created_at);
CREATE INDEX IF NOT EXISTS idx_messages_member_created ON messages(member_id, created_at);
```

冗余字段 `messages.member_id` 从可信 URL 上下文写入，并在每次消息查询中校验；它不设置外键，因为现有 schema 将这类冗余字段用于运行时防御性断言。

- [ ] **步骤 4：用范围受限的计数替换成员列表常量**

将列表投影改为：

```sql
(SELECT COUNT(*) FROM conversations c
 WHERE c.member_id = m.id AND c.user_id = m.user_id) AS conversation_count
```

migration 加载前，不要让成员创建响应引用 `conversations`；新建成员尚无会话，因此直接返回 `conversation_count: 0`。

- [ ] **步骤 5：运行 migration、路由测试和完整验证**

运行：

```bash
pnpm --filter @medory/api test -- test/migrations.test.ts test/routes/members.test.ts
pnpm run verify
```

预期：migration 级联/索引测试通过，成员计数范围正确，所有 M2 测试继续通过。

- [ ] **步骤 6：提交**

```bash
git add apps/api/migrations/0004_conversations_messages.sql apps/api/src/routes/members.ts \
  apps/api/test/migrations.test.ts apps/api/test/routes/members.test.ts
 git commit -m "feat(api): add conversations and messages migration

Co-Authored-By: Claude Opus 4.8 <noreply@anthropic.com>"
```

***

## 任务 3: 会话访问守卫与 CRUD API

**文件：**

- 新建： `apps/api/src/middleware/require-conversation-access.ts`
- 新建： `apps/api/src/routes/conversations.ts`
- 新建： `apps/api/test/routes/conversations.test.ts`
- 修改： `apps/api/src/types.ts`
- 修改： `apps/api/src/index.ts`
- 修改： `apps/api/src/routes/members.ts` （仅当成员删除需要显式会话清理断言时）

**接口：**

- 输入依赖：`requireAuth`、`requireMemberAccess`、任务 1 的 schema、任务 2 的数据表。
- 输出接口：`requireConversationAccess: MiddlewareHandler<AppEnv>`；包含 list/create/detail/rename/delete 的 `conversations` Hono 子应用；`AppVariables.conversationId: string`。
- [ ] **步骤 1：编写守卫与 CRUD 的预期失败测试**

覆盖以下所有明确场景：

```ts
it("creates a default-titled conversation under the URL member", async () => {
  const response = await app.request(`/api/members/${memberId}/conversations`, {
    method: "POST", headers: { cookie, "content-type": "application/json" }, body: "{}",
  }, env);
  expect(response.status).toBe(201);
  expect((await response.json<{ title: string }>()).title).toMatch(/^与妈妈的会话 · \d{4}-\d{2}-\d{2}$/);
});

it.each(["GET", "PATCH", "DELETE"] as const)(
  "returns 404 when another member URL names this conversation (%s)", async (method) => {
    // 同一用户拥有成员 A 和 B。会话属于 A，但请求使用 B 的 URL。
  },
);

it("ignores body and query member_id", async () => {
  // POST /members/B/conversations?member_id=A，请求体为 { member_id: A }；
  // 断言落库行的 member_id=B，成员 A 保持不变。
});

it("returns all messages in chronological order", async () => {
  // 播种 11 轮以上的 user/assistant 消息，断言详情返回全部行，而不是只返回 10 轮切片。
});
```

- [ ] **步骤 2：运行路由测试，确认因路由/守卫缺失而失败**

运行：`pnpm --filter @medory/api test -- test/routes/conversations.test.ts`

预期：出现 404/路由未找到失败，以及缺少 `conversationId` 的类型错误。

- [ ] **步骤 3：实现会话守卫**

```ts
export const requireConversationAccess: MiddlewareHandler<AppEnv> = async (c, next) => {
  const conversationId = c.req.param("conversationId");
  const row = await c.env.DB.prepare(
    `SELECT id FROM conversations
     WHERE id = ? AND member_id = ? AND user_id = ?`,
  ).bind(conversationId, c.get("memberId"), c.get("userId")).first();
  if (!row || !conversationId) return c.json({ error: "NOT_FOUND" }, 404);
  c.set("conversationId", conversationId);
  await next();
};
```

- [ ] **步骤 4：使用显式成员/用户谓词实现 CRUD**

使用以下路由结构：

```ts
GET    /api/members/:memberId/conversations
POST   /api/members/:memberId/conversations
GET    /api/members/:memberId/conversations/:conversationId
PATCH  /api/members/:memberId/conversations/:conversationId
DELETE /api/members/:memberId/conversations/:conversationId
```

每个处理器都使用 `requireMemberAccess`；详情、修改和删除还要叠加 `requireConversationAccess`。`POST` 只从请求体读取 `title`，通过成员范围内的 D1 查询取得成员名，并使用请求时的 Worker 日期生成默认标题 `与{memberName}的会话 · {YYYY-MM-DD}`。详情按 `created_at, id` 排序加载全部消息；无效或 null 的 citations 解析为 `[]`，不得暴露畸形 JSON。删除使用 `DELETE FROM conversations WHERE id=? AND member_id=? AND user_id=?`，让消息通过级联删除。

- [ ] **步骤 5：运行针对性测试和完整验证**

运行：

```bash
pnpm --filter @medory/api test -- test/routes/conversations.test.ts test/isolation.test.ts
pnpm run verify
```

预期：CRUD、完整历史、同用户跨成员 404、跨用户 404，以及 body/query 伪造测试全部通过。

- [ ] **步骤 6：提交**

```bash
git add apps/api/src/middleware/require-conversation-access.ts apps/api/src/routes/conversations.ts \
  apps/api/src/types.ts apps/api/src/index.ts apps/api/test/routes/conversations.test.ts apps/api/src/routes/members.ts
 git commit -m "feat(api): add member-scoped conversation CRUD

Co-Authored-By: Claude Opus 4.8 <noreply@anthropic.com>"
```

***

## 任务 4: 带运行时隔离断言的三层检索

**文件：**

- 新建：`apps/api/src/services/retrieval.ts`
- 新建：`apps/api/src/services/retrieval.test.ts` 或 `apps/api/test/services/retrieval.test.ts`（遵循现有 API 测试约定，使用 `apps/api/test/services/retrieval.test.ts`）
- 修改： `apps/api/src/services/vector-index.ts` （仅当查询结果 metadata 类型需要防御性的 `unknown` 边界时；不得削弱必需的 `member_id` 过滤）
- 修改：`apps/api/test/fakes.ts`，支持注入 query 命中、恶意 metadata 和确定性分数。
- 修改： `apps/api/test/isolation.test.ts`

**接口：**

- 输入依赖：`VectorIndex`、`LLMProvider.embed`、D1 的 `members/documents/chunks/document_facts`、`normalizeMedicalTerm`、`RETRIEVABLE_PARSE_STATUSES`。
- 输出接口：

```ts
export class CrossMemberLeakError extends Error {
  readonly code = "CROSS_MEMBER_LEAK";
  constructor(public readonly expectedMemberId: string, public readonly actualMemberId: string) { super("CROSS_MEMBER_LEAK"); }
}
export type RetrievalChunk = {
  chunk_id: string; document_id: string; member_id: string; text: string;
  doc_name: string; doc_date: string | null; char_start: number; char_end: number; score: number;
};
export type RetrievalFact = { id: string; document_id: string; member_id: string; name: string; name_norm: string | null; value_num: number | null; value_text: string | null; unit: string | null; fact_date: string; source_quote: string; char_start: number | null; char_end: number | null; };
export type RetrievalResult = { member: MemberDetail; facts: RetrievalFact[]; chunks: RetrievalChunk[]; hasPersonalData: boolean; };
export async function retrieve(input: { db: D1Database; index: VectorIndex; provider: Pick<LLMProvider, "embed">; memberId: string; userId: string; question: string; }): Promise<RetrievalResult>;
```

- [ ] **步骤 1：为三层检索和全部隔离关卡编写红灯测试**

```ts
it("always loads the current member profile", async () => {
  const result = await retrieve({ ...deps, memberId: memberA, userId, question: "你好" });
  expect(result.member.id).toBe(memberA);
  expect(result.member.name).not.toBe("成员B");
});

it("routes glucose trend questions to member-scoped facts", async () => {
  // 播种 A 和 B 的血糖 facts。针对 A 询问血糖变化；断言仅按日期顺序返回 A 的 facts。
});

it("queries Vectorize with member_id and excludes failed documents", async () => {
  const query = vi.spyOn(fakeIndex, "query");
  await retrieve({ ...deps, memberId: memberA, userId, question: "最近的检查结论" });
  expect(query).toHaveBeenCalledWith(expect.any(Array), expect.objectContaining({
    topK: 8, filter: { member_id: memberA }, returnMetadata: "all",
  }));
});

it("throws rather than returning a cross-member Vector metadata match", async () => {
  fakeIndex.queryMatches = [{ id: "doc-b:0", score: 1, metadata: { member_id: memberB, document_id: "doc-b", doc_date: "2026-01-01" } }];
  await expect(retrieve({ ...deps, memberId: memberA, userId, question: "检查" })).rejects.toMatchObject({ code: "CROSS_MEMBER_LEAK" });
});

it("throws when D1 returns a chunk whose member_id differs", async () => {
  // 伪造或播种 member_id 不匹配的 chunk 行，断言不能静默忽略。
});
```

- [ ] **步骤 2：运行检索测试，确认因服务缺失而失败**

运行：`pnpm --filter @medory/api test -- test/services/retrieval.test.ts`

预期：失败，因为 `retrieve` 和 `CrossMemberLeakError` 尚不存在。

- [ ] **步骤 3：实现成员画像层和 facts 层**

通过 `SELECT ... FROM members WHERE id=? AND user_id=?` 加载画像；若不存在，必须在任何模型调用之前抛出稳定的未找到/内部检索错误。仅根据已配置指标别名的精确命中与明确趋势词（`变化`、`趋势`、`对比`、`最近`）识别趋势问题；使用 `normalizeMedicalTerm` 推导 `name_norm`，禁止模糊匹配。使用 `member_id=?` 查询 facts，并联表校验 `documents.member_id=? AND documents.parse_status IN ('done','partial')`。facts 按 `fact_date DESC, id` 排序，并包含来源偏移。

- [ ] **步骤 4：实现 Vectorize 层与断言**

语义检索只对问题执行一次 embedding，然后调用：

```ts
const hits = await index.query(queryVector, {
  topK: 8,
  filter: { member_id: memberId },
  returnMetadata: "all",
});
```

读取 D1 行之前，校验每个命中 metadata 的 `member_id` 和 `document_id`；任何不一致都抛出 `CrossMemberLeakError`。仅在 ID 列表非空时构建参数化占位符列表。查询 chunks 时联结 documents，并同时使用成员、用户谓词和可检索状态。若返回行的 `member_id`、文档成员或向量 metadata 彼此不一致，立即抛错。按 chunk ID 去重并保留分数降序。命中列表为空时直接返回空 chunks，不得发出 `IN ()` SQL。

- [ ] **步骤 5：扩展 fake 和隔离红线测试**

缺少 filter 时，fake 仍必须抛出 `MEMBER_FILTER_REQUIRED`；同时允许测试注入违反预期成员边界的 metadata 命中。为 facts、chunks、状态过滤、缺失 filter 和跨成员错误传播增加隔离断言。

- [ ] **步骤 6：使用针对性测试和变异检查进行验证**

运行：

```bash
pnpm --filter @medory/api test -- test/services/retrieval.test.ts test/isolation.test.ts
pnpm run verify
```

变异检查：移除 `filter.member_id`，确认 fake 测试失败；将 D1 的 `member_id=?` 谓词改成无范围查询，确认恶意行测试失败。

- [ ] **步骤 7：提交**

```bash
git add apps/api/src/services/retrieval.ts apps/api/test/services/retrieval.test.ts \
  apps/api/test/fakes.ts apps/api/test/isolation.test.ts
 git commit -m "feat(api): add three-layer member-isolated retrieval

Co-Authored-By: Claude Opus 4.8 <noreply@anthropic.com>"
```

***

## 任务 5: 聊天上下文、医疗 Prompt 与引用标记解析

**文件：**

- 新建： `apps/api/src/prompts/chat.ts`
- 新建： `apps/api/src/services/chat-context.ts`
- 新建： `apps/api/src/services/citations.ts`
- 新建： `apps/api/test/services/chat-context.test.ts`
- 新建： `apps/api/test/services/citations.test.ts`

**接口：**

- 输入依赖：任务 1 的 `Citation`/`Message`、任务 4 的 `RetrievalResult`、当前成员画像和完整消息历史。
- 输出接口：

```ts
export type ChatPromptContext = { messages: LLMMessage[]; sources: Map<string, CitationSource>; hasPersonalData: boolean; };
export type CitationSource = { citation: Citation; member_id: string; document_id: string; chunk_id: string; };
export function buildChatPrompt(input: { member: MemberDetail; retrieval: RetrievalResult; history: Message[]; question: string }): ChatPromptContext;
export function parseCitationMarkers(text: string, sources: Map<string, CitationSource>): { content: string; citations: Citation[] };
```

- [ ] **步骤 1：编写 Prompt、历史窗口和引用的预期失败测试**

```ts
it("includes identity and the personal-data-only boundary", () => {
  const context = buildChatPrompt({ ...inputForMemberA, question: "最近血糖如何" });
  expect(context.messages[0].content).toContain("妈妈");
  expect(context.messages[0].content).toContain("全部且仅属于这一位成员");
  expect(context.messages[0].content).toContain("不替代执业医师诊断");
});

it("keeps all UI history but sends only the latest ten model turns", () => {
  const context = buildChatPrompt({ ...inputWith12Turns, question: "当前问题" });
  expect(inputWith12Turns.history).toHaveLength(24);
  expect(context.messages.filter((m) => m.role !== "system")).toHaveLength(21); // 20 history messages + current question
});

it("rejects a citation marker not present in the retrieved-source map", () => {
  expect(() => parseCitationMarkers("回答 <cite id=\"member-b:0\"/>", sourcesForA)).toThrow("CITATION_NOT_ALLOWED");
});

it("returns citation metadata and removes the marker from displayed content", () => {
  const result = parseCitationMarkers("血糖偏高 <cite id=\"doc-a:0\"/>", sourcesForA);
  expect(result.content).toBe("血糖偏高 ");
  expect(result.citations[0].chunk_id).toBe("doc-a:0");
});
```

- [ ] **步骤 2：运行测试，确认模块缺失**

运行：`pnpm --filter @medory/api test -- test/services/chat-context.test.ts test/services/citations.test.ts`

预期：因模块/函数缺失而失败。

- [ ] **步骤 3：实现集中管理的医疗 Prompt**

`prompts/chat.ts` 中的 `buildSystemPrompt` 必须包含：

```text
你正在查阅【{name}】（{gender}，{age}岁）的健康档案。
以下资料全部且仅属于这一位成员。
若用户提及其他人的情况，明确告知需切换到对方的档案，不要凭记忆作答。
你可以引用检索资料中的来源标记 <cite id="chunkId"/>，不得创造未提供的来源。
AI 建议不替代执业医师诊断；出现胸痛、大出血、呼吸困难等紧急情况时，优先提示立即就医。
回答末尾附简短医疗免责声明。
```

当 `facts` 和 `chunks` 均为空时，插入准确的“无个人资料”声明，不得暗示空结果意味着“没有疾病”。依次注入结构化画像数组、facts、带 `[docId:chunkId]` 的 chunks、最近 10 轮历史和当前问题。

- [ ] **步骤 4：实现来源映射和标记解析器**

为每个已验证的 chunk 和 fact 构建一个来源条目。没有 chunk ID 的 fact 必须根据文档 ID 和偏移映射到包含它的 chunk；若不存在对应 chunk，则该 fact 仍保留为上下文文本，但不能作为引用来源。只接受精确格式 `<cite id="..."/>`；从展示内容中移除已接受标记，保留出现顺序，对重复 ID 去重；遇到未知 ID 或无效成员/来源 metadata 时抛出稳定错误 `CITATION_NOT_ALLOWED`。抛出的错误绝不能包含模型原始输出。

- [ ] **步骤 5：运行测试、类型检查并提交**

运行：

```bash
pnpm --filter @medory/api test -- test/services/chat-context.test.ts test/services/citations.test.ts
pnpm run verify
```

然后提交：

```bash
git add apps/api/src/prompts/chat.ts apps/api/src/services/chat-context.ts apps/api/src/services/citations.ts \
  apps/api/test/services/chat-context.test.ts apps/api/test/services/citations.test.ts
git commit -m "feat(api): build isolated chat context and citations

Co-Authored-By: Claude Opus 4.8 <noreply@anthropic.com>"
```

***

## 任务 6: 增量扩展 LLM provider 为 `chatStream`

**文件：**

- 修改： `apps/api/src/services/llm/types.ts`
- 修改： `apps/api/src/services/llm/openai-compatible.ts`
- 修改： `apps/api/src/services/llm/config.ts` （仅当能力配置必须暴露流式专用选项时）
- 修改： `apps/api/test/fakes.ts`
- 新建： `apps/api/test/services/llm-stream.test.ts`

**接口：**

- 输入依赖：现有 `LLMProvider.chat/vision/embed`、AI Gateway 能力配置。
- 输出接口：

```ts
export type LLMStreamEvent =
  | { type: "token"; delta: string }
  | { type: "done"; usage?: { prompt: number; completion: number }; model?: string };
export interface ChatStreamOptions extends ChatOptions { signal?: AbortSignal; }
export interface LLMProvider {
  chat(messages: LLMMessage[], options?: ChatOptions): Promise<string>;
  chatStream(messages: LLMMessage[], options?: ChatStreamOptions): AsyncIterable<LLMStreamEvent>;
  vision(input: VisionInput): Promise<string>;
  embed(texts: string[]): Promise<number[][]>;
}
```

- [ ] **步骤 1：编写 provider 的预期失败测试**

覆盖多行 SSE frame、`[DONE]`、空 delta、usage、非 2xx、畸形 JSON、网络中止，以及响应体不泄露：

```ts
it("yields token deltas and final usage from OpenAI SSE", async () => {
  mockFetchSse([
    'data: {"choices":[{"delta":{"content":"血"}}]}\n\n',
    'data: {"choices":[{"delta":{"content":"糖"}}]}\n\n',
    'data: {"choices":[],"usage":{"prompt_tokens":3,"completion_tokens":2}}\n\n',
    "data: [DONE]\n\n",
  ]);
  expect(await collect(provider.chatStream(messages))).toEqual([
    { type: "token", delta: "血" }, { type: "token", delta: "糖" },
    { type: "done", usage: { prompt: 3, completion: 2 }, model: "test-chat" },
  ]);
});

it("passes AbortSignal to fetch and surfaces a stable code", async () => {
  const controller = new AbortController();
  const request = provider.chatStream(messages, { signal: controller.signal });
  controller.abort();
  await expect(collect(request)).rejects.toThrow("LLM_ABORTED");
});
```

- [ ] **步骤 2：运行流式测试，确认接口/实现缺口**

运行：`pnpm --filter @medory/api test -- test/services/llm-stream.test.ts`

预期：失败，因为 provider 和 fake 尚无 `chatStream`。

- [ ] **步骤 3：实现 OpenAI-compatible SSE 解析**

向现有 chat 能力 URL 发起 POST，请求体为 `{ model, messages, stream: true, stream_options: { include_usage: true } }`，并带 `Accept: text/event-stream`、authorization 和 JSON 请求头。使用 `TextDecoder` 解析 `ReadableStream<Uint8Array>`，缓冲到空行事件边界，忽略 keep-alive 注释和空 delta，只解析 `data:` 载荷，在 `[DONE]` 停止，并将 provider usage 映射为 `{ prompt, completion }`。所有 fetch 失败、中止、无效事件和非 2xx 响应都转换为稳定错误码（`LLM_ABORTED`、`LLM_HTTP_<status>`、`LLM_STREAM_INVALID`），不得记录或包含响应体、模型输出或患者文本。

- [ ] **步骤 4：扩展 `FakeLLMProvider`**

增加 `chatStreamResults: Array<LLMStreamEvent | Error>[]` 或等价的逐调用队列、`chatStreamCalls`、确定性的异步生成器行为、可配置的中止测试延迟，以及 usage/model 注入。保持现有 `chatResults` 语义不变，确保 parser 测试继续有效。

- [ ] **步骤 5：运行 provider、现有 LLM 与完整测试，然后提交**

运行：

```bash
pnpm --filter @medory/api test -- test/services/llm.test.ts test/services/llm-stream.test.ts
pnpm run verify
```

然后只提交 provider、fake 和测试文件。

```bash
git add apps/api/src/services/llm/types.ts apps/api/src/services/llm/openai-compatible.ts \
  apps/api/src/services/llm/config.ts apps/api/test/fakes.ts apps/api/test/services/llm-stream.test.ts
git commit -m "feat(api): add streaming chat provider support

Co-Authored-By: Claude Opus 4.8 <noreply@anthropic.com>"
```

***

## 任务 7: 消息 SSE 路由、assistant 原子落库与后端隔离闭环

**文件：**

- 修改：`apps/api/src/routes/conversations.ts`；如果拆分路由能让会话 CRUD 文件保持职责集中，也可以新建 `apps/api/src/routes/chat.ts`，流式实现优先放在 `chat.ts`。
- 新建：`apps/api/src/routes/chat.ts`（若拆分路由）
- 修改： `apps/api/src/index.ts`
- 新建： `apps/api/test/routes/chat.test.ts`
- 修改： `apps/api/test/isolation.test.ts`
- 修改： `apps/api/src/types.ts` （仅用于注入式 chat 依赖类型）

**接口：**

- 输入依赖：任务 3–6；`createLLMProvider(env)`、`retrieve`、`buildChatPrompt`、`parseCitationMarkers`。
- 输出接口：`POST /api/members/:memberId/conversations/:conversationId/messages` 返回 SSE `ChatStreamEvent` frame；完整的 assistant 消息持久化 `citations`、`model`、`token_usage`。
- [ ] **步骤 1：编写路由的预期失败测试**

```ts
it("persists the user message before sending model tokens", async () => {
  const response = await postMessage(memberA, conversationA, "血糖最近如何");
  const events = await readSse(response);
  expect(events[0]).toMatchObject({ type: "message-start" });
  const rows = await messagesFor(conversationA);
  expect(rows[0]).toMatchObject({ role: "user", content: "血糖最近如何", member_id: memberA });
});

it("persists assistant only after a complete stream", async () => {
  fakeProvider.chatStreamResults = [[{ type: "token", delta: "半截" }, new Error("LLM_STREAM_INVALID")]];
  const response = await postMessage(memberA, conversationA, "问题");
  expect((await readSse(response)).at(-1)).toEqual({ type: "error", code: "LLM_STREAM_INVALID" });
  expect(await countAssistantMessages(conversationA)).toBe(0);
});

it("rejects a cross-member conversation URL before retrieval", async () => {
  const response = await app.request(`/api/members/${memberB}/conversations/${conversationA}/messages`, {
    method: "POST", headers: { cookie, "content-type": "application/json" }, body: JSON.stringify({ content: "问题" }),
  }, env);
  expect(response.status).toBe(404);
  expect(await response.json()).toEqual({ error: "NOT_FOUND" });
});

it("never commits an assistant after client abort", async () => {
  // 使用请求 AbortController 和延迟的 FakeLLMProvider；消费第一个事件，
  // 中止请求，等待 provider 清理，并断言 assistant 数量仍为零。
});
```

还要测试无文档会话、有效引用事件、未知引用标记、重复发送，以及 finalize 前删除成员。按照 M2 账本要求，测试中的所有 SSE 响应都必须消费 `await response.text()`，避免 workerd 流 teardown 错误。

- [ ] **步骤 2：运行 chat 测试，观察缺少路由/流式实现导致的失败**

运行：`pnpm --filter @medory/api test -- test/routes/chat.test.ts`

预期：路由不存在，或流没有产生已定义事件。

- [ ] **步骤 3：实现请求校验、用户消息写入、检索与上下文组装**

依次应用成员挂载点提供的 `requireAuth`、`requireMemberAccess` 和 `requireConversationAccess`。只校验 `{ content }`；忽略 body/query 中的任何 `member_id`。使用 `member_id = c.get("memberId")` 和可信会话 ID 写入 user 行。在启动模型流之前加载画像、检索结果和上下文；若检索抛出 `CrossMemberLeakError`，只发送 `{ type: "error", code: "CROSS_MEMBER_LEAK" }`，不得调用模型。

- [ ] **步骤 4：实现 Hono SSE 流与中止传播**

使用 Hono `streamSSE(c, async (stream) => { ... })` 或直接使用 `TransformStream`。将 `c.req.raw.signal` 连接到传给 `chatStream` 的 `AbortController`。发送：

```ts
await stream.writeSSE({ event: "message-start", data: JSON.stringify({ type: "message-start", message_id: assistantId }) });
await stream.writeSSE({ event: "token", data: JSON.stringify({ type: "token", delta }) });
await stream.writeSSE({ event: "citation", data: JSON.stringify({ type: "citation", citation }) });
await stream.writeSSE({ event: "message-complete", data: JSON.stringify({ type: "message-complete", message }) });
```

中止或错误时不得发送完成事件，也不得写入 assistant。正常完成时，依据来源映射解析累计文本，通过带条件 `WHERE conversation_id=? AND member_id=?` 的存在性检查写入 assistant，再发送完成事件。若最终写入前会话或成员已被删除，发送 `CONVERSATION_GONE`，不得重建该行。只发送稳定错误；错误数据中不得包含模型文本。

- [ ] **步骤 5：添加路由装配和测试依赖注入**

生产装配继续使用 `createLLMProvider(env)`。测试暴露范围尽可能窄的 `createChatRouteDeps` 或 service 函数，接收 fake `provider`、`index`、`db` 和 clock；不得修改生产 secrets，也不得注册 `queueConsumers`。如有需要，将 `/messages` 路由挂在任何 `/:conversationId` 通配路由之前。

- [ ] **步骤 6：运行后端闭环测试和变异检查**

运行：

```bash
pnpm --filter @medory/api test -- test/routes/chat.test.ts test/routes/conversations.test.ts test/services/retrieval.test.ts test/isolation.test.ts
pnpm run verify
```

变异检查：将 assistant 写入提前到流完成之前、移除最终成员谓词、允许未知引用 ID；每项变异都必须使测试失败。

- [ ] **步骤 7：提交**

```bash
git add apps/api/src/routes/chat.ts apps/api/src/routes/conversations.ts apps/api/src/index.ts \
  apps/api/src/types.ts apps/api/test/routes/chat.test.ts apps/api/test/isolation.test.ts
 git commit -m "feat(api): stream isolated conversation answers with citations

Co-Authored-By: Claude Opus 4.8 <noreply@anthropic.com>"
```

***

## 任务 8: 前端会话数据层、SSE parser 与基础会话页

**文件：**

- 新建： `apps/web/src/features/chat/useConversations.ts`
- 新建： `apps/web/src/features/chat/chatStream.ts`
- 新建： `apps/web/src/features/chat/useChatStream.ts`
- 新建： `apps/web/src/features/chat/MemberIdentityBar.tsx`
- 新建： `apps/web/src/features/chat/MessageList.tsx`
- 新建： `apps/web/src/features/chat/MessageBubble.tsx`
- 新建： `apps/web/src/features/chat/Composer.tsx`
- 新建： `apps/web/src/routes/ConversationView.tsx`
- 新建： 对应的 `.test.ts/.test.tsx` 文件
- 修改： `apps/web/src/main.tsx`
- 修改： `apps/web/src/lib/api.ts` （仅导出保留凭证的流式请求辅助函数；现有 JSON 方法保持不变）
- 修改：`apps/web/package.json`、`pnpm-lock.yaml`，添加 `react-markdown` 和 `remark-gfm`

**接口：**

- 输入依赖：任务 1 的共享模型、任务 3/7 的 API 路由，以及现有 QueryClient 和 AppShell/UploadProvider。
- 输出接口：成员/会话范围内的 query key；`parseChatSse(response, onEvent, signal)`；`/members/:memberId/conversations/:conversationId` 路由。
- [ ] **步骤 1：阅读 `DESIGN.md`，编写 hook/parser/组件红灯测试**

测试以下行为：

```ts
it("uses memberId and conversationId in every conversation query key", () => {
  expect(conversationsQueryKey("member-a")).toEqual(["conversations", "member-a"]);
  expect(conversationQueryKey("member-a", "conv-a")).toEqual(["conversation", "member-a", "conv-a"]);
});

it("parses split SSE chunks without losing UTF-8 or empty deltas", async () => {
  const events = await parseChatSse(fakeResponseSplitBetweenUtf8Bytes, vi.fn());
  expect(events.map((event) => event.type)).toEqual(["message-start", "token", "message-complete"]);
});

it("aborts an old stream when member or conversation changes", async () => {
  // 渲染 hook，启动流 A，使用 B 重新渲染，断言 A 的 AbortController.signal.aborted。
});

it("sends Enter but keeps Shift+Enter as a newline", async () => {
  // 渲染 Composer 并触发键盘事件；分别断言 onSend 调用一次和内容中插入换行。
});
```

- [ ] **步骤 2：运行 web 测试，确认模块缺失**

运行：`pnpm --filter @medory/web test -- src/features/chat`

预期：失败，因为 chat 目录/组件尚不存在。

- [ ] **步骤 3：实现 query hooks 和流式解析器**

query key 工厂必须是：

```ts
export const conversationsQueryKey = (memberId?: string) => ["conversations", memberId] as const;
export const conversationQueryKey = (memberId?: string, conversationId?: string) => ["conversation", memberId, conversationId] as const;
```

ID 缺失时跳过 query。mutation 只失效受影响成员的列表和会话详情。`chatStream.ts` 读取 `response.body.getReader()`，使用带 `{ stream: true }` 的 `TextDecoder`，缓冲 SSE 空行分隔的 frame，解析 JSON `data`，通过 `chatStreamEventSchema` 校验每个事件，并在 frame 畸形时抛出 `STREAM_INVALID`。端点使用 POST，因此不能使用 `EventSource`。

- [ ] **步骤 4：实现 hook 状态与路由组件**

`useChatStream` 持有 `AbortController`、`isStreaming`、`error`、乐观 user 消息、assistant 草稿和最终缓存更新。中止后忽略事件，并在写入缓存前检查当前 `memberId/conversationId` 闭包。`ConversationView` 加载详情，渲染 `MemberIdentityBar`、全部消息和 `Composer`；提供清晰的空状态与重试操作，不重复创建上传 provider。`MemberIdentityBar` 根据 `birth_date` 计算年龄，并显示固定文案“本会话仅参考该成员资料”。

`MessageBubble` 使用搭配 `remark-gfm` 的 `react-markdown`，但不渲染原始 HTML；引用以 slot 形式传给任务 9 的引用组件。`Composer` 使用 Enter 提交、Shift+Enter 插入换行，在流式传输期间禁用，并确保窄屏下文字仍可访问。

- [ ] **步骤 5：添加路由和依赖，运行测试/构建**

添加：

```tsx
{ path: "members/:memberId/conversations/:conversationId", element: <ConversationView /> },
```

该路由必须保留在现有 `RequireAuthRoute → AppShell → Outlet` 路由树下。不得重写当前 AppShell 改动。运行：

```bash
pnpm --filter @medory/web test -- src/features/chat
pnpm run verify
pnpm build:web
```

- [ ] **步骤 6：提交**

```bash
git add apps/web/src/features/chat apps/web/src/routes/ConversationView.tsx \
  apps/web/src/main.tsx apps/web/src/lib/api.ts apps/web/package.json pnpm-lock.yaml
 git commit -m "feat(web): add conversation page and streaming client

Co-Authored-By: Claude Opus 4.8 <noreply@anthropic.com>"
```

***

## 任务 9: 引用界面、原件预览抽屉与成员首页会话整合

**文件：**

- 新建： `apps/web/src/features/chat/CitationCard.tsx`
- 新建：`apps/web/src/features/chat/CitationPreviewDrawer.tsx`
- 新建：两者的测试
- 修改： `apps/web/src/features/chat/MessageBubble.tsx`
- 修改： `apps/web/src/features/chat/MessageList.tsx`
- 修改： `apps/web/src/routes/ConversationView.tsx`
- 修改： `apps/web/src/routes/MemberView.tsx`
- 修改： `apps/web/src/routes/MemberDocumentsView.tsx`
- 复用：`apps/web/src/features/documents/useDocuments.ts`、`DocumentPreviewDialog.tsx` 的 query/file 约定；不得创建平行的文档 API。

**接口：**

- 输入依赖：共享 `Citation`、现有文档详情 query，以及成员范围内的文件 URL。
- 输出接口：行内引用标记/引用来源列表，以及支持引文高亮和安全降级的响应式抽屉。
- [ ] **步骤 1：编写引用界面红灯测试**

```ts
it("renders a citation card with document name/date and opens the drawer", async () => {
  // 点击卡片；断言抽屉标题、来源引文和成员范围内的文档 URL。
});

it("highlights a valid content_md offset and degrades when offsets are absent", () => {
  // 有效偏移：mark 包含引文；null 偏移：显示可读引文，不出现空高亮。
});

it("shows a readable fallback for deleted/unavailable documents", async () => {
  // 详情返回 404 时应显示“原件暂不可用”，不能出现空白抽屉或未捕获错误。
});
```

- [ ] **步骤 2：运行测试，确认组件缺失**

运行：`pnpm --filter @medory/web test -- src/features/chat/Citation`

预期：失败，因为卡片/抽屉尚不存在。

- [ ] **步骤 3：实现 CitationCard 和标记渲染**

引用卡片使用现有品牌 token 展示文件名、日期、引文和来源图标。`MessageBubble` 从 assistant `Message` 接收引用 metadata，将匹配的行内占位符替换为可访问按钮，并保留普通 Markdown 渲染。浏览器绝不能从任意文本构造引用。

- [ ] **步骤 4：实现 CitationPreviewDrawer**

使用 `useDocument(memberId, docId)` 和现有 `/api/members/{memberId}/documents/{docId}/file` 路径。在可用时显示图片/PDF 原件、详情 metadata 和 `content_md`。对于有效的 `char_start/char_end`，渲染有界偏移附近的内容并在视觉上标记引用范围；对于 null 或越界偏移，显示已存引文和“无法定位原文片段”。404/错误时显示可读的不可用状态。桌面端使用右侧抽屉；390px 下只使用一个纵向滚动容器，禁止在另一个受限单列滚动器内嵌套 `overflow-y-auto` 子容器。

- [ ] **步骤 5：整合成员页面状态**

在 `MemberView` 添加“新建会话”操作，调用 `POST /conversations` 后导航到返回的会话路由。无文档时，同时展示上传引导与输入框/新建会话操作；有文档时，保留当前上传列表/卡片，并显示活跃解析数量，但不阻止创建会话。在 `MemberDocumentsView` 暴露相同操作，并通过 `useUpload()` 复用上传能力。不得增加另一个 `UploadProvider`、队列或 EventSource。

- [ ] **步骤 6：运行针对性/完整验证并提交**

运行：

```bash
pnpm --filter @medory/web test -- src/features/chat src/routes/MemberView.test.tsx src/routes/MemberDocumentsView.test.tsx
pnpm run verify
pnpm build:web
```

只提交任务 9 的文件，明确排除无关的 AppShell 改动。

***

## 任务 10: 成员树会话目录、Shell 动作与元数据搜索

**文件：**

- 新建： `apps/api/src/routes/search.ts`
- 新建： `apps/api/test/routes/search.test.ts`
- 新建： `apps/web/src/features/search/useSearch.ts`
- 新建：`apps/web/src/features/search/SearchPopover.tsx`
- 新建： 对应测试
- 修改： `apps/api/src/index.ts`
- 修改： `apps/web/src/features/members/MemberRow.tsx`
- 修改： `apps/web/src/features/members/CollapsedMemberMenu.tsx`
- 修改：只有在阅读并保留用户当前未提交 diff 后，才能修改 `apps/web/src/routes/AppShell.tsx` 和 `AppShell.test.tsx`
- 修改： `apps/web/src/features/members/useMembers.ts` （仅当树的子项需要成员范围内的会话列表时）

**接口：**

- 输入依赖：任务 1 的 `SearchResults`、任务 3 的会话列表 API，以及现有成员树和 UploadProvider。
- 输出接口：`GET /api/search?q=`，按当前用户分组的 metadata 搜索结果；仅当 `conversation_count > 0` 时成员树显示“咨询会话”，其子标题链接到成员/会话路由；搜索结果支持点击导航。
- [ ] **步骤 1：记录用户 diff 快照，并编写搜索/树红灯测试**

首先运行：

```bash
git status --short
git diff -- apps/web/src/routes/AppShell.tsx apps/web/src/routes/AppShell.test.tsx
```

不得 reset 或覆盖任一文件。然后添加测试：

```ts
it("searches only current-user member names, conversation titles, and file names", async () => {
  // 在两个用户下播种相同关键词；断言只返回已认证用户的分组。
});

it("does not show conversation directory when conversation_count is zero", () => {
  // 会话数为零的成员树不显示“咨询会话”节点。
});

it("clicking a conversation child navigates to its member-scoped deep route", async () => {
  // 断言路径为 /members/member-a/conversations/conv-a。
});
```

- [ ] **步骤 2：运行 API/web 针对性测试，观察缺少路由/界面导致的失败**

运行：

```bash
pnpm --filter @medory/api test -- test/routes/search.test.ts
pnpm --filter @medory/web test -- src/features/search src/features/members/MemberRow.test.tsx
```

预期：搜索端点和会话树节点尚不存在。

- [ ] **步骤 3：实现范围受限的 metadata 搜索**

使用 `searchQuerySchema` 校验 `q`；输入为空或过长时返回 400 `{ error: "VALIDATION" }`。只搜索：

```sql
members:       WHERE user_id = ? AND name LIKE ?
conversations: WHERE user_id = ? AND title LIKE ?
               JOIN members ON members.id = conversations.member_id AND members.user_id = ?
documents:     WHERE user_id = ? AND file_name LIKE ?
               AND documents.member_id IN (SELECT id FROM members WHERE user_id = ?)
```

转义 `%` 和 `_`，或使用有文档说明的字面量搜索辅助函数；每组最多返回 20 行，并按稳定 ID 排序。绝不搜索 `content_md`、facts、chunks 或 messages。添加 API 测试，覆盖中文、空输入、无结果、同用户跨成员分组和跨用户排除。

- [ ] **步骤 4：扩展 MemberRow 和收起菜单**

使用 `conversation_count > 0` 作为父节点可见性门槛。通过成员 query 获取或接收该成员的会话摘要；在“咨询会话”下渲染标题，并链接到 `/members/{memberId}/conversations/{conversationId}`。当前路径为会话深层路由时自动展开。确保 `CollapsedMemberMenu` 通过级联菜单暴露相同子路径。保留现有文档目录和活跃状态。

- [ ] **步骤 5：添加 SearchPopover 和操作入口**

SearchPopover 对 query 做 debounce 或显式提交，将结果按档案/会话/资料分组，支持加载、错误和无结果状态，并导航到正确的成员或会话路径。文档结果导航到 `/members/{memberId}/documents`；只能在页面加载后选择现有预览，不得虚构文档详情路由。上传和新建会话操作必须调用现有 `useUpload()`/会话 mutation，而不是创建本地队列。

- [ ] **步骤 6：保留 AppShell diff，并验证桌面/窄屏行为**

若必须恢复 shell 级操作栏，先与当前刻意移除工具栏的 AppShell 注释/测试协调。除非规格验收明确要求 shell 操作栏，否则优先将操作保留在成员/文档/会话视图中；若确需修改，只更新相关测试，并保留当前 `key={memberId}` 的 UploadProvider 和窄屏行为。运行：

```bash
pnpm --filter @medory/api test -- test/routes/search.test.ts
pnpm --filter @medory/web test -- src/features/search src/features/members src/routes/AppShell.test.tsx
pnpm run verify
pnpm build:web
```

- [ ] **步骤 7：只提交已评审的任务 10 文件**

```bash
git add apps/api/src/routes/search.ts apps/api/test/routes/search.test.ts \
  apps/api/src/index.ts apps/web/src/features/search apps/web/src/features/members/MemberRow.tsx \
  apps/web/src/features/members/CollapsedMemberMenu.tsx apps/web/src/routes/AppShell.tsx \
  apps/web/src/routes/AppShell.test.tsx
git status --short
 git commit -m "feat: add conversation navigation and metadata search

Co-Authored-By: Claude Opus 4.8 <noreply@anthropic.com>"
```

提交前确认暂存区没有无关文件。

***

## 任务 11: M3 隔离专项、部署前检查与浏览器现场验收

**文件：**

- 修改： `apps/api/test/isolation.test.ts`
- 修改：`apps/api/test/routes/chat.test.ts`、`retrieval.test.ts`、`conversations.test.ts`（用于最终红线覆盖）
- 修改：仅在必需检查发现回归时修改 `apps/web` 测试
- 修改： `.superpowers/sdd/2026-08-24-m3-conversation-rag-chat/progress.md` （作为本地执行账本；不得写入密钥）
- 不得修改 `CLAUDE.md`、现有 M2 进度账本或已提交的 M2 migration。

**接口：**

- 输入依赖：任务 1–10 以及 M2 当前 binding/账本。
- 输出接口：通过的离线门禁、部署 dry-run、远程 migration/部署检查清单，以及记录完毕的桌面/移动端浏览器证据。
- [ ] **步骤 1：运行完整离线门禁**

```bash
pnpm run verify
pnpm build:web
pnpm --filter @medory/api test -- test/isolation.test.ts
pnpm --filter @medory/api test -- test/routes/conversations.test.ts test/services/retrieval.test.ts test/routes/chat.test.ts
```

预期：所有 package 均通过类型检查；每个现有 M2 测试和每个 M3 测试均通过；没有外部 LLM/Vectorize 网络调用。

- [ ] **步骤 2：运行最终变异检查**

只在临时副本中验证以下变异会使测试失败：

1. Vectorize `filter.member_id` is removed;
2. D1 chunk/fact 查询失去 `member_id` 谓词；
3. Prompt 的成员身份行被移除或替换为另一成员；
4. assistant 写入被移动到流完成之前；
5. 未知引用标记被静默忽略；
6. 路由使用 body/query 的 `member_id`，而不是可信上下文；
7. 成员/会话切换时旧流没有中止。

逐字节恢复每个源文件，并重新运行受影响测试。

- [ ] **步骤 3：在仓库不含凭证的前提下验证 Wrangler 配置**

运行：

```bash
git status --short
pnpm --filter @medory/api exec wrangler deploy --dry-run
pnpm --filter @medory/api migrate:local
```

确认 `0004` 可在 `0003` 之后被发现，Queue consumer 配置保持不变，Vectorize binding 保持 `remote = true`，并且暂存区没有 `.dev.vars`、临时 CORS 文件、API key 或模型 secret。真实模型名和 secret 仍是需要用户在场的前置条件；执行计划时不得伪造。

- [ ] **步骤 4：仅在用户明确在场时执行远程 migration/deploy**

用户确认凭证和目标环境后，运行：

```bash
pnpm --filter @medory/api migrate:remote
pnpm build:web
pnpm --filter @medory/api deploy
```

将命令结果和部署 URL 记录到本地 M3 账本中，绝不写入源代码，也不得在含 secrets 的聊天消息中记录。若远程命令失败，记录准确的稳定命令/错误类别并停止，不得宣称里程碑已通过。

- [ ] **步骤 5：使用 chrome-devtools 执行浏览器验收**

使用项目 run 工作流启动本地 API/Web 进程。在 1440×900 下验证：

- 两个成员拥有相互隔离的文档和会话；
- 创建会话时默认标题正确；
- user 消息在第一个 token 到达前出现；
- token 增量到达，完成的 assistant 在刷新后仍然存在；
- facts 趋势问题只返回当前成员按日期记录的 facts；
- 开放问题只返回当前成员的 chunks 和引用；
- 引用卡片打开成员范围内的原件，并高亮有效偏移；
- 无资料成员可以提问，并看到“无个人资料”声明；
- 解析中的数量可见，但不会阻止聊天；
- 搜索按 metadata 分组，并导航到正确的成员/会话。

使用设备仿真测试 390×844（不要使用 `resize_page`，因为 Chrome 窗口存在最小宽度）。验证收起侧栏的级联菜单可进入会话、身份条保持可见、输入框和 Markdown 不溢出、搜索与引用抽屉各只有一个滚动容器，并且文字不与控件重叠。

- [ ] **步骤 6：检查网络与控制台并记录结果**

确认每次发送只有一个流、切换路由/成员时旧流会中止、没有重复 query 风暴、没有控制台错误、跨成员 URL 均不成功，并且响应载荷不含其他成员的姓名/文件/chunk。将通过/失败结果和剩余 M3 偏差记录到 `.superpowers/sdd/2026-08-24-m3-conversation-rag-chat/progress.md`。

- [ ] **步骤 7：最终评审门禁**

对完整分支使用 `superpowers:requesting-code-review`，然后在宣称 M3 完成前使用 `superpowers:verification-before-completion`。若评审发现正确性或隔离问题，创建聚焦的修复任务，运行其测试和完整门禁，并在做出任何集成决定前更新账本。

***

## 验收矩阵

| 要求                                  | 离线证明                                            | 浏览器/远程证明                                      |
| ------------------------------------ | --------------------------------------------------- | ------------------------------------------------------ |
| 会话 CRUD 与默认标题                   | `routes/conversations.test.ts`                      | 从成员界面创建/重命名/删除                           |
| 资源级隔离                              | `routes/conversations.test.ts`, `isolation.test.ts` | 跨成员 URL 返回 404                                  |
| 画像层                                  | `chat-context.test.ts`                              | 身份条与使用画像的回答                               |
| facts 趋势层                            | 含 A/B facts 的 `retrieval.test.ts`                 | A/B 上相同趋势问题绝不串档                           |
| Vector 语义层                           | fake query filter + 恶意 metadata 测试              | 等待索引一致后只引用正确成员                         |
| 运行时泄漏行为                          | `CrossMemberLeakError` 测试                         | 请求安全失败，不发送回答                             |
| 10 轮模型窗口/完整界面历史              | `chat-context.test.ts`、会话路由测试                | 滚动查看旧历史并检查模型行为                         |
| Chat 流式输出                           | `llm-stream.test.ts`, `chat.test.ts`                | token 增量到达，刷新后仍持久化                       |
| 中止/错误原子性                         | `chat.test.ts`、web 流 hook 测试                    | 断连/切换路由不会留下伪完成回答                      |
| 引用溯源                                | `citations.test.ts`、引用界面测试                   | 抽屉/原件/偏移高亮与降级                             |
| 无资料安全                              | chat 上下文/路由测试                                | 明确通用知识声明 + 免责声明                          |
| Metadata 搜索                           | 搜索 API/界面测试                                   | 分组、无结果和深链                                   |
| 现有 M2 回归                            | `pnpm run verify`, `pnpm build:web`                 | 上传、解析 SSE、预览、窄屏                           |

## 自评审清单

- **规格覆盖：** §3.2 隔离对应任务 3–7；§5.1 三层检索对应任务 4；§5.2 历史对应任务 5；§5.3 引用对应任务 5 和 9；§5.4 安全对应任务 5 和 7；§5.5 SSE 对应任务 6–8；§7 API 对应任务 3、7、10；§8 UI 对应任务 8–10；§9.2 provider 对应任务 6；§9.5 测试及全部五条隔离红线对应任务 4、7、11。
- **保留已知 M2 偏差：** 文本层/扫描 PDF 行为、轮询式解析 SSE、Queue 配置、Vectorize 远程 binding、真实凭证和远程 migration 均保持不变；M3 不得静默修复或重新解释它们。
- **占位符扫描：** 没有实施步骤要求工程师“补充内容”、使用“TBD”或添加未明确的错误处理；上文已定义稳定错误码和明确 SQL/事件结构。
- **类型一致性：** `ConversationDetail.messages` 使用共享 `Message`；provider 的 `chatStream` 返回内部 `LLMStreamEvent`（token/done），任务 7 将其映射为共享 `ChatStreamEvent`（message-start/token/citation/message-complete/error）后再发送给前端；检索来源进入引用解析器；前端只消费共享事件协议。
- **未提交文件安全：** 任务 10 明确记录并保留当前 AppShell diff；其他任务避开这两个文件。
