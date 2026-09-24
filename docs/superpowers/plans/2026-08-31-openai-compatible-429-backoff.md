# OpenAI-compatible 429 Backoff Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 在 OpenAI-compatible HTTP 边界对明确的 HTTP 429 遵守 `Retry-After`（缺失时 60 秒）并且只重试一次，随后重新部署并验证图片解析与聊天。

**Architecture:** 把 429 的判断、`Retry-After` 解析和等待集中在 `OpenAICompatibleProvider`，让非流式 chat/vision/embed 与建立流式 SSE 前共享同一策略。构造函数注入 `sleep`/`now` 运行时以进行无真实延迟的确定性测试；流式等待透传 `AbortSignal`，已经建立的流绝不重放。

**Tech Stack:** TypeScript、Cloudflare Workers、Vitest 2.1、Wrangler 4、OpenAI-compatible HTTP/SSE

## Global Constraints

- 仅 HTTP 429 重试；401、403、5xx 与其他非 2xx 保持立即失败。
- 每个逻辑调用最多两个 HTTP 请求。
- `Retry-After` 支持秒数与 HTTP-date；缺失/无效默认 60,000ms，任何上游值最多等待 60,000ms，避免 Queue consumer 长时间占用解析租约。
- 不读取或记录 429 响应体、API key、请求体、模型输出或医疗内容。
- 流式退避期间可中止；中止后抛 `LLM_ABORTED` 且不发送第二次请求。
- 不修改 `max_concurrency`、parser/Queue 状态机、成员隔离或客户端 SSE 协议。
- 测试命令过滤不得加额外 `--`；API 测试名过滤只能用 ASCII。

---

### Task 1: Provider 429 Backoff

**Files:**
- Modify: `apps/api/src/services/llm/openai-compatible.ts`
- Modify: `apps/api/test/services/llm.test.ts`
- Modify: `apps/api/test/services/llm-stream.test.ts`

**Interfaces:**
- Consumes: `CapabilityConfig`, `LLMConfig`, `ChatStreamOptions.signal`
- Produces: 可选构造参数 `OpenAICompatibleRuntime`，含 `sleep(ms: number, signal?: AbortSignal): Promise<void>` 与 `now(): number`

- [ ] **Step 1: 写非流式红灯测试**

在 `llm.test.ts` 注入 fake sleeper/fixed clock，覆盖：429 + 秒数 `Retry-After` 后成功；HTTP-date 换算；缺失/无效头默认 60,000ms；第二次仍 429 恰好两次请求并抛 `LLM_HTTP_429`；502 不重试；响应体敏感文本不进入错误。

- [ ] **Step 2: 运行聚焦测试确认正确红灯**

Run: `pnpm --filter @medory/api test test/services/llm.test.ts`
Expected: FAIL，因为构造函数尚不接受 runtime 且 429 不等待/重试。

- [ ] **Step 3: 实现 Retry-After 解析与非流式单次重试**

增加：

```ts
interface OpenAICompatibleRuntime {
  sleep(ms: number, signal?: AbortSignal): Promise<void>;
  now(): number;
}

const DEFAULT_RETRY_AFTER_MS = 60_000;
const MAX_HTTP_ATTEMPTS = 2;
```

`post()` 仅在首次响应为 429 时调用 runtime.sleep，随后发第二次；第二次仍 429 维持 `LLM_HTTP_429`。

- [ ] **Step 4: 运行非流式测试转绿**

Run: `pnpm --filter @medory/api test test/services/llm.test.ts`
Expected: 全部 PASS。

- [ ] **Step 5: 写流式红灯测试**

在 `llm-stream.test.ts` 覆盖：首次 429 后重试并产出 token + usage + done；退避期间 abort 抛 `LLM_ABORTED` 且 fetch 仅调用一次；第二次仍 429 保持稳定码。

- [ ] **Step 6: 运行流式测试确认正确红灯**

Run: `pnpm --filter @medory/api test test/services/llm-stream.test.ts`
Expected: 新用例 FAIL，因为 `openEventStream()` 尚未退避。

- [ ] **Step 7: 实现可中止的流式 429 退避**

让 `openEventStream()` 在收到首次 429 后等待并重发；等待复用 `ChatStreamOptions.signal`；已拿到 2xx Response 后既有流读取逻辑完全不变。

- [ ] **Step 8: 运行两个 provider 测试文件转绿**

Run: `pnpm --filter @medory/api test test/services/llm.test.ts test/services/llm-stream.test.ts`
Expected: 全部 PASS、无新增错误。

- [ ] **Step 9: 运行完整门禁与构建**

Run: `pnpm run verify`
Expected: exit 0；shared 3/39、api 25/新增后总数、web 33/251；无 `Errors`、无 `Isolated storage failed`。

Run: `pnpm build:web`
Expected: exit 0。

- [ ] **Step 10: 提交实现**

```bash
git add apps/api/src/services/llm/openai-compatible.ts \
  apps/api/test/services/llm.test.ts \
  apps/api/test/services/llm-stream.test.ts
git commit -m "fix(api): back off and retry HTTP 429 once"
```

### Task 2: Production Deployment and Acceptance Verification

**Files:**
- Update (gitignored): `.superpowers/sdd/2026-08-24-m3-conversation-rag-chat/acceptance-run-1.md`
- Update (gitignored): `.superpowers/sdd/2026-08-24-m3-conversation-rag-chat/progress.md`

**Interfaces:**
- Consumes: Task 1 provider behavior and existing synthetic PNG fixtures
- Produces: deployment Version ID plus positive online evidence

- [ ] **Step 1: 确认远程配置与 secrets 名称齐全**

Run from `apps/api`: `npx wrangler secret list`
Expected: `LLM_API_KEY`、`EMBED_API_KEY`、`JWT_SECRET`、两项 R2 secret 在位；不打印值。

- [ ] **Step 2: 部署并记录 Version ID**

Run from `apps/api`: `npx wrangler deploy`
Expected: deployment success，`AI_GATEWAY_ID="medory"` 在绑定列表中。

- [ ] **Step 3: 静默至少 60 秒后单份图片验证**

删除任何因坏部署卡死的验收文档后，单份上传 `A-体检报告-2026-03.png`。轮询至终态。
Expected: `done` 或 `partial`，`doc_date=2026-03-15`，机构为「示范市第一人民医院」，`content_md` 非空；“没有错误”不算成功。

- [ ] **Step 4: 第二份图片错开上传并验证趋势素材**

等待第一份终态后再上传 `A-体检报告-2026-08.png`。
Expected: `done` 或 `partial`，`doc_date=2026-08-10`，正文含第二份指标。

- [ ] **Step 5: 聊天流正面验证**

在成员 A 会话提问「我的空腹血糖最近有什么变化？」。
Expected: HTTP 200；至少一个真实 token；`message-complete`；刷新后 assistant 消息存在；回答只引用 A 的资料。

- [ ] **Step 6: 记录结果并进行完成前验证**

更新验收记录和 progress；任何 FAIL 保留精确错误码与日志，不宣称 M3 完成。
