# OpenAI-compatible HTTP 429 退避设计

## 背景与根因

Medory 的 chat、vision 和外部 embed 都经 `OpenAICompatibleProvider` 调用 OpenAI-compatible HTTP 端点。生产验收中，agnes 返回 HTTP 429。当前 provider 收到任何非 2xx 都立即抛 `LLM_HTTP_<status>`；上层 parser 会立即重试，Queue 还会继续做消息级重试。没有退避时，429 会在同一个 RPM 窗口内迅速放大，违背供应商“等待 1 分钟、降低频率、避免短时间重复请求”的建议。

同 key、同图、同请求体从本机直连 agnes vision 已验证 HTTP 200，耗时约 13 秒并通过 `transcribeResultSchema`；生产失败日志则明确为 `stage=transcription`、`error_code=LLM_HTTP_429`。因此本设计不改变 prompt、schema、模型或并发配置，只在 provider HTTP 边界为明确的 429 增加受控退避。

## 范围

修改 `apps/api/src/services/llm/openai-compatible.ts` 及其测试：

- 非流式 `post()`：覆盖 vision、非流式 chat、外部 OpenAI-compatible embed。
- 流式 `openEventStream()`：仅覆盖建立 SSE 响应之前收到的 HTTP 429。
- 不修改 parser、Queue 状态机、`max_concurrency`、模型配置、隔离逻辑或客户端协议。

## 行为设计

### 重试条件与次数

- 仅 HTTP 429 退避并重试。
- 每个 provider 逻辑调用最多重试一次，即最多两个 HTTP 请求。
- 第二次仍为 429，维持现有稳定错误码 `LLM_HTTP_429`。
- 401、403、5xx 和其他非 2xx 均立即失败，不重试。
- fetch 网络拒绝的既有映射保持不变：非流式沿用原行为；流式中止为 `LLM_ABORTED`，其他网络错误为 `LLM_STREAM_INVALID`。

### 等待时间

解析 429 响应的 `Retry-After`：

1. 非负秒数：转换为毫秒。
2. HTTP-date：用目标时间减当前时间，过去时间按 0 毫秒。
3. 缺失、空值或无效值：默认 60,000 毫秒。
4. 任何上游值都限制为最多 60,000 毫秒：Queue consumer 在等待期间持有解析租约，不能无限信任超长 `Retry-After`。

不读取、不记录 429 响应体。等待不会携带模型输出、文档正文或原始异常。

### 中止语义

- 流式调用的退避等待接收同一个 `AbortSignal`。
- 等待期间 abort 时立即抛稳定码 `LLM_ABORTED`，且不得发送第二次 HTTP 请求。
- SSE 已建立并开始读取后绝不自动重放，避免重复生成与重复计费。
- 非流式现有接口没有 `AbortSignal`，按同一等待策略执行。

## 可测试边界

为避免测试真实等待，将 provider 构造函数增加可选的内部运行时依赖：

- `sleep(ms, signal?)`
- `now()`

生产默认值使用真实 timer 和 `Date.now()`；测试注入 fake sleeper 与固定 clock。该依赖仅服务 HTTP 退避，不暴露到业务层或 `LLMProvider` 接口。

测试必须覆盖：

1. 非流式首次 429，遵守秒数 `Retry-After` 后成功。
2. HTTP-date `Retry-After` 正确换算。
3. 缺失/无效 `Retry-After` 使用 60,000 毫秒。
4. 第二次仍 429：恰好两次请求并抛 `LLM_HTTP_429`。
5. 非 429 不重试。
6. 流式首次 429 后重试，能产出 token、usage 和 done。
7. 流式退避期间 abort：`LLM_ABORTED`，只有一次请求。
8. 429 响应体不进入错误码或日志。

## 生产验证

实施后依次执行：

1. 聚焦 provider 测试。
2. `pnpm run verify`，核对 shared、api、web 三段文件/用例计数、exit code，以及无 `Isolated storage failed` / `Errors`。
3. `pnpm build:web`。
4. 部署并记录 Version ID。
5. 静默至少 60 秒后只上传或 reparse 一份合成图片。
6. 以 `done`/`partial`、正确元数据和非空 `content_md` 为成功证据；“没有 error”不算成功。
7. 聊天必须同时看到真实 token 文本和 `message-complete` 才算成功。

若第二次 429 仍失败，保留稳定错误码与 Queue 的既有重试语义，不继续叠加第三层重试。

## 安全与隔离

本改动只改变外部 HTTP 429 的时间行为，不改变 URL 身份来源、成员守卫、检索过滤、Prompt 身份声明、诊断日志字段或 SSE 错误码门禁。退避期间不记录 key、请求体、模型响应或医疗内容。
