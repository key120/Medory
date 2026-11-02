# Medory Agent API 手册

> 面向第三方 agent / skill 开发者的接口参考。把本手册封装成 skill 后，用户在自己的 agent 里安装即可直接查询其「健康资料」列表与详情、成员会话与问答流。
>
> 本手册基于当前仓库 HEAD 的实际代码整理（`packages/shared` 契约 + `apps/api/src/routes/*` + `apps/web` 客户端调用侧）。字段与状态值以代码为准；线上部署版本以 `wrangler deployments list` 为准，不要假设本手册里的模型/错误码快照永远最新。
>
> **隐私边界**：本 API 只能读「当前登录用户自己」的健康数据。服务端有四道成员隔离防线（路由结构 / 访问守卫 / 检索双过滤 / 运行时越界断言），任一环节越界都会 `404` 或 `CROSS_MEMBER_LEAK` 终止，绝不静默降级。skill 侧不要试图绕过或拼接他人 memberId。

---

## 0. 基础信息

| 项 | 值 |
|---|---|
| 线上基址 | `https://medory.dpdns.org/api`（同域 SPA + API，Cookie 同域；`https://medory-api.yaobowen120.workers.dev` 实测为空占位页、无路由，不要用它） |
| 本地 dev | `http://localhost:8787`（`/api/*` 走 Worker，其余走 SPA） |
| 认证 | `POST /api/auth/login` 后拿到 `httpOnly` 7 天 Cookie（HS256 JWT），之后所有请求 `credentials: "include"` 即可，无需手动带 Authorization |
| 时区 | 所有 `*_at` 字段是 **Unix 毫秒**；`doc_date` / `fact_date` / 标题里的日期是 `YYYY-MM-DD` 字符串（产品统一按 Asia/Shanghai 日历日） |
| 响应约定 | 成功 200/201/202 + JSON；失败 `4xx/5xx` + `{ "error": <STABLE_CODE> }`（错误码见 §8） |

### 0.1 探活

```
GET /api/health → 200 { status: "ok", db_time: "YYYY-MM-DD HH:MM:SS", now: "<ISO>" }
```

线上判版本用：`GET /api/search?q=1` 无认证会返回 `401 { error: "requireAuth" }`（M2 时代是纯文本 404）；`GET /` 直出落地页 HTML（M4 之后 `/` 不再是产品外壳）。

---

## 1. 认证（session 建立）

| Method | Path | 请求体 | 响应 | 说明 |
|---|---|---|---|---|
| POST | `/api/auth/register` | `{ email, password }`（password ≥ 8 位） | `201 { user: UserPublic }` / `409 EMAIL_TAKEN` / `400 VALIDATION` | 注册即建立会话 Cookie |
| POST | `/api/auth/login` | `{ email, password }` | `200 { user: UserPublic }` / `401 INVALID_CREDENTIALS` | 成功后写 7 天 httpOnly Cookie |
| POST | `/api/auth/logout` | 无 | `200 { ok: true }` | 清 Cookie |
| GET  | `/api/auth/me` | 无 | `200 { user: UserPublic }` / `401` | 前端用它建立会话态；匿名访问落地页会打一次拿 401，属正常 |

`UserPublic = { id, email, created_at }`。

**skill 封装要点**：
- 若 skill 运行在浏览器上下文（如插件）且 Medory 已登录，可直接 `credentials:"include"` 调所有业务端点，**无需实现 login**——Cookie 已带。
- 若 skill 是独立 agent（如 CLI 工具），需要用户先 `POST /api/auth/login` 并把 Set-Cookie 透传给后续请求；或让用户提供已有 token 手动写 Cookie。

---

## 2. 成员（档案上下文）

健康资料与会话都挂在「成员」下，`memberId` 是后续所有调用的核心参数。

| Method | Path | 请求体 | 响应 | 说明 |
|---|---|---|---|---|
| GET | `/api/members` | 无 | `MemberSummary[]`（按 `created_at DESC`） | 当前用户全部成员 |
| POST | `/api/members` | `CreateMemberInput` | `201 MemberSummary` | 建成员 |
| GET | `/api/members/:memberId` | 无 | `200 MemberDetail` / `404` | 单成员详情 |
| PATCH | `/api/members/:memberId` | `UpdateMemberInput` | `200 MemberDetail` | 改画像 |
| DELETE | `/api/members/:memberId` | 无 | `200 { ok }` | 级联删文档/会话/向量/原件 |

### 关键数据形状（来自 [packages/shared/src/member.ts](../../packages/shared/src/member.ts)）

```ts
MemberDetail = {
  id, name, gender: "male"|"female"|"other"|null,
  birth_date: string|null,           // YYYY-MM-DD
  height_cm: number|null, weight_kg: number|null,
  blood_type: "A"|"B"|"AB"|"O"|null,
  chronic_conditions: string[], allergies: string[], long_term_meds: string[],
  notes: string|null,
  created_at: number, updated_at: number   // Unix ms
}
MemberSummary = MemberDetail & { document_count: number, conversation_count: number }
```

**skill 封装要点**：`document_count` / `conversation_count` 是侧栏「会话子树是否可见」的门禁——成员第一个会话建好后必须重取一次 `/api/members` 才能看到它（见 §5 的失效规则说明）。

---

## 3. 健康资料（文档）

> 服务端一次返回该成员的**全部**文档列表，**排序与分组完全由客户端做**（见 §3.4 三种维度）。skill 侧要复刻页面排序，只需拿到 §3.2 的 `DocumentSummary[]`，在本地按 §3.4 的字段规则排序/分组即可——**不需要也传不了「排序维度」参数给服务端**。

### 3.1 列表

| Method | Path | 响应 | 说明 |
|---|---|---|---|
| GET | `/api/members/:memberId/documents` | `DocumentSummary[]`（服务端 `ORDER BY created_at DESC`） | 该成员全部文档 |

### 3.2 `DocumentSummary`（列表单元）

```ts
{
  id, member_id, file_name, mime_type,
  size_bytes: number,
  doc_type: "lab_report"|"imaging_report"|"prescription"|"outpatient_record"
          |"registration"|"invoice"|"health_checkup"|"other"|null,
  doc_date: string|null,        // 就诊/拍摄日期 YYYY-MM-DD，可能缺失
  institution: string|null,     // 机构名，可能缺失
  department: string|null,
  summary: string|null,
  parse_status: "pending"|"processing"|"done"|"partial"|"failed"|"deleting",
  parse_error: string|null,
  created_at: number            // Unix ms，上传时间
}
```

`DOC_TYPE_LABELS` 映射（页面卡片上的中文类型名，skill 展示时可直接用）：

```
lab_report → 化验单       imaging_report → 影像报告    prescription → 处方
outpatient_record → 门诊病历  registration → 挂号单     invoice → 缴费单据
health_checkup → 体检报告   other → 其他
```

### 3.3 详情

| Method | Path | 响应 | 说明 |
|---|---|---|---|
| GET | `/api/members/:memberId/documents/:docId` | `DocumentDetail` / `404` | 全量详情 |

`DocumentDetail` 在 `DocumentSummary` 基础上追加：

```ts
{
  patient_name: string|null,
  content_md: string|null,        // 全文 Markdown（未解析或解析失败时为 null）
  payload: unknown,               // 按 doc_type 动态；消费端用 docTypePayloadSchemas[doc_type] 窄化
  facts: DocumentFact[],          // 结构化事实（化验指标、诊断、用药等）
  reparse_allowed?: boolean       // 服务端计算重解析许可；新服务端始终返回，兼容旧响应时可缺省
}
```

**重解析许可**：未请求删除时，`failed/partial/done` 可重解析；`processing` 仅在服务端记录的最近开始/认领时间已满 **20 分钟**时允许。旧任务若没有该时间则保持拒绝，不能用 `created_at` 或客户端时钟猜测。重新打开/刷新详情获取当前 `reparse_allowed`，旧响应缺字段时仅按三个终态回落；这不是后台自动恢复。内部开始时间与删除标记不作为响应字段暴露。

`DocumentFact`：

```ts
{
  id, category: "lab"|"vital"|"diagnosis"|"medication"|"procedure"|"cost"|"appointment"|"other",
  name: string, name_norm: string|null,
  value_num: number|null, value_text: string|null, unit: string|null,
  ref_low: number|null, ref_high: number|null,
  abnormal_flag: "high"|"low"|"normal"|null,
  fact_date: string,             // YYYY-MM-DD
  source_quote: string           // 原文摘录
}
```

`payload` 各类型结构（来自 [packages/shared/src/document.ts](../../packages/shared/src/document.ts) 第 155–240 行，全部字段 nullable/optional，模型漏字段时容忍）：

- `lab_report` → `{ items: [{ name, value, unit, ref_low, ref_high, abnormal }] }`
- `imaging_report` → `{ modality, site, findings, impression }`
- `prescription` → `{ medications: [{ name, dose, freq, duration, quantity }] }`
- `outpatient_record` → `{ chief_complaint, diagnosis, treatment_plan }`
- `registration` → `{ visit_time, doctor, specialty, fee }`
- `invoice` → `{ total, items: [{ name, amount }], insurance_coverage }`
- `health_checkup` → `{ sections: [{ category, items: [{ name, value, unit, abnormal }] }] }`
- `other` → `{}`（但 facts 照常提取）

### 3.4 三种排序/分组维度（**客户端逻辑，非 API 参数**）

「健康资料」页面（[apps/web/src/features/documents/DocumentGrid.tsx](../../apps/web/src/features/documents/DocumentGrid.tsx)）提供三种维度切换，全部基于 §3.2 的字段在本地算：

| 维度 | 分组键 | 组内排序 | 组间排序 | 缺省值兜底 |
|---|---|---|---|---|
| **上传时间** | 无分组（平铺） | `created_at DESC` | — | — |
| **就诊时间** | `doc_date` 的年月（`YYYY-MM`） | 组内 `doc_date DESC`，再 `created_at DESC` | 年月倒序，无日期的组（`null`）垫底 | 组 label 显示「就诊日期未知」 |
| **机构&就诊时间** | `${institutionKey}｜${visitMonth}` | 组内 `doc_date DESC`、再 `created_at DESC` | 年月倒序（未知垫底）→ 同年月内机构名 `zh-Hans-CN` localeCompare 升序（未知垫底） | 机构空 → 键 `__unknown_institution__`，label「机构未知」；年月空 → label「就诊日期未知」 |

**未知兜底常量子**（skill 复刻分组时保持一致）：

```ts
UNKNOWN_INSTITUTION = "机构未知"
UNKNOWN_INSTITUTION_KEY = "__unknown_institution__"
UNKNOWN_DATE = "就诊日期未知"
```

> 这些 label 是用户可见文案，skill 若要做「按机构&就诊时间分组」的展示层，建议直接复用这三个常量字符串，避免前端与 agent 两处文案漂移。

### 3.5 其他文档端点（skill 一般不直接用，列全备查）

| Method | Path | 说明 |
|---|---|---|
| POST | `/api/members/:memberId/documents/presign` | 签发 R2 直传 URL + 落 `pending` 行；同成员同 sha256 去重（`duplicate: true` 时 `upload_url=null`）。**直传 PUT 必须带两个签名头**：`Content-Type: <presign 声明的 mime>` 与 `x-amz-checksum-sha256: <声明 sha256 的 Base64>`（`sha256HexToChecksumBase64`）；少带或不符会被 R2 拒绝（签名不匹配/校验失败） |
| POST | `/api/members/:memberId/documents/:docId/complete` | R2 上传完成校验（`head` + sha 重算），通过则入解析队列，返回 `202 { parse_status: "processing" }` |
| GET  | `/api/members/:memberId/documents/:docId/file` | 302 → 原件 presigned GET |
| GET  | `/api/members/:memberId/documents/:docId/thumb` | 缩略图（WebP），命中流式回源 + `Cache-Control: private`；无缩略图 302 回原件 |
| POST | `/api/members/:memberId/documents/:docId/reparse` | 重新解析（`failed/partial/done` 或服务端许可的超时 `processing` 允许）；返回 `202` 仅代表重新入队 |
| DELETE | `/api/members/:memberId/documents/:docId` | 原子标记 `deleting` + 同步清理 Vectorize→R2→D1；返回 200（中途失败保留 `deleting` 行可重试） |
| PATCH | `/api/members/:memberId/documents/:docId` | 手动修正 `doc_date` / `institution`；至少一个字段，否则 400 |
| POST | `/api/members/:memberId/documents/download` | 批量下载（`{ document_ids }` ≤100，100MB 预算），流式 ZIP |

### 3.6 解析状态 SSE（可选）

```
GET /api/members/:memberId/documents/events
```

SSE 流，事件：
- `document-status`：`ParseEventPayload = { document_id, parse_status, doc_type, summary, parse_error }`（签名变化才推）
- `heartbeat`：每 2s 心跳
- 有文档进入终态（`done/partial/failed`）且无进行中即收流；客户端 hook 在出现新 `pending` 时重连

**skill 侧**：一般不需要。轮询 `GET .../documents` 列表看 `parse_status` 即可，避免长连接。

---

## 4. 会话（问答）

会话挂在成员下，**问答走 SSE 流**，**历史与元数据走 JSON**。

### 4.1 列表 / 详情 / 创建 / 改名 / 删除

| Method | Path | 请求体 | 响应 | 说明 |
|---|---|---|---|---|
| GET | `/api/members/:memberId/conversations` | 无 | `ConversationSummary[]`（`ORDER BY updated_at DESC, id DESC`） | 会话列表（`updated_at` 语义是**最后活跃时间**） |
| POST | `/api/members/:memberId/conversations` | `{ title? }`（不带 body 即默认标题） | `201 ConversationSummary` | 创建会话 |
| GET | `/api/members/:memberId/conversations/:conversationId` | 无 | `200 ConversationDetail` | 详情 + **全部历史消息** |
| PATCH | `.../conversations/:conversationId` | `{ title }`（1–200 字，trim） | `200 ConversationSummary` | 改名，**不刷 `updated_at`**（陈旧会话不跳排序） |
| DELETE | `.../conversations/:conversationId` | 无 | `200 { ok }` | 删除，消息靠 `ON DELETE CASCADE` 清 |

### 4.2 数据形状

```ts
ConversationSummary = {
  id, member_id, title,
  created_at: number, updated_at: number,   // Unix ms
  message_count: number
}

ConversationDetail = ConversationSummary & { messages: Message[] }

Message = {
  id, conversation_id, member_id,
  role: "user" | "assistant",
  content: string,
  citations: Citation[],    // 见 §4.4
  model: string|null,
  token_usage: { prompt: number, completion: number } | null,
  created_at: number
}

Citation = {
  doc_id: string, chunk_id: string,
  doc_name: string, doc_date: string|null,
  quote: string,
  char_start: number|null, char_end: number|null   // 定位原文片段的偏移
}
```

> `ConversationDetail.messages` 是**全量历史**（不做 10 轮切片）；10 轮窗口只在流式问答的 prompt 组装侧裁剪，列表/详情接口始终给全部。

### 4.3 发问（SSE 流）

```
POST /api/members/:memberId/conversations/:conversationId/messages
Content-Type: application/json

{ "content": "<问题，1–20000 字，trim>" }
```

**响应**：`200` 且 `Content-Type: text/event-stream`。SSE 帧（`event` 名 + JSON `data`）：

| event | data 结构 | 说明 |
|---|---|---|
| `message-start` | `{ message_id }` | 流开始，assistant 行 id 先定 |
| `token` | `{ delta }` | 增量正文（多次） |
| `citation` | `{ citation: Citation }` | 引用（多次，正文中对应 `<cite id="..."/>` 标记） |
| `message-complete` | `{ message: Message }` | 流结束，**完整消息（含定稿 citations）随该事件返回**，前端据此失效重取 |
| `error` | `{ code }` | 任何失败路径；`code` 取值见 §8 |

> 客户端**不能**用 `EventSource`（POST 请求），必须 `fetch` + `ReadableStream` 手动解析帧（按 `\n\n` 分帧、`data:` 行拼 JSON、经 `chatStreamEventSchema` 校验）。参考实现：[apps/web/src/features/chat/chatStream.ts](../../apps/web/src/features/chat/chatStream.ts) `parseChatSse`。
>
> 客户端主动 abort / 上游错误：不发 `message-complete`、不写 assistant 行；已写入的 user 行保留（「提问如实记录，中止不回删」）。

**首轮自动标题**：`message-complete` 之后、sink 关闭之前，服务端会静默生成会话主题标题（仅当 `history` 为空且当前标题仍是默认格式 `与{成员名}的会话 · YYYY-MM-DD` 时）。**没有独立的 SSE 事件**——标题在 `message-complete` 那次客户端失效重取时随列表带回。skill 侧若要在首轮看到新标题，读完流后重取 `GET /api/members/:memberId/conversations` 即可。

### 4.4 引用的「一份资料一张卡」展示约定

`Message.citations` 是「本条 assistant 引用了哪些文档的哪些片段」。前端按 `doc_id` 归并成一张资料卡，多处引用在卡上标 `· N 处引用`；点开抽屉逐处标注 `char_start` / `char_end`（间隔 ≤ 2×上下文则合并相邻范围）。

**skill 封装要点**：
- 渲染「AI 回答」时，正文里的 `<cite id="chunkId"/>` 标记要先剥离（参考 [citeMarkers.ts](../../apps/web/src/features/chat/citeMarkers.ts) `stripCiteMarkers`），**引用数据只信 `message.citations`，不从正文反推**。
- 若某条 citation 的 `char_start`/`char_end` 为 `null` 或越界，回退显示 `quote` 并标注「无法定位原文片段」。

### 4.5 会话内容的失效规则（供前端缓存实现参考；纯 API 调用无此问题）

| 操作 | 必须失效的 TanStack key | 原因 |
|---|---|---|
| 创建会话 | `["conversations", memberId]`（exact）+ `["members"]` | `conversation_count` 是会话子树门禁 |
| 重命名 | `["conversations", memberId]` + `["conversation", memberId, conversationId]` | 不碰 `["members"]`（计数没变） |
| 删除 | 同上 + **`removeQueries(["conversation", memberId, conversationId])`** + `["members"]` | 计数归 0 时整个子树收起；行已不存在，重取只拿到 404 |

skill 是纯 API 调用、无前端缓存层，无需处理；**列在这里是为了防止有人把 skill 嵌到前端 React 组件里时漏掉失效规则**。

---

## 5. 元数据搜索（可选）

```
GET /api/search?q=<1–100 字>
```

**只搜元数据，绝不触正文**（`content_md` / `facts` / `chunks` / `messages` 都不查）。返回：

```ts
{
  members:       { id, name }[],
  conversations: { id, member_id, member_name, title }[],
  documents:     { id, member_id, member_name, file_name }[]
}
```

每组上限 20、按 `id` 稳定排序。`q` 为空或 >100 → `400 { error: "VALIDATION" }`。

**skill 封装要点**：适合做「按文件名 / 成员名 / 会话标题快速定位」的辅助检索。语义检索（RAG 问答）由 §4.3 的流式问答端点内部完成，**没有独立的「搜索正文」接口**——要「基于健康资料的专业回答」只能走 §4.3 的 `POST .../messages`。

---

## 6. 错误码总表

### 6.1 HTTP 状态码 → 业务码

| 码 | 含义 | 常见来源 |
|---|---|---|
| `VALIDATION` | 400 请求体/schema 不过 | 所有 `safeParse` 失败路径 |
| `NOT_FOUND` | 404 资源不存在**或无权访问**（统一 404 不泄露存在性） | 跨成员/跨用户的资源 ID |
| `EMAIL_TAKEN` | 409 邮箱已注册 | `POST /register` |
| `INVALID_CREDENTIALS` | 401 账号或密码错误 | `POST /login` |
| `UPLOAD_INVALID` | 409 R2 对象不存在 / 大小或 sha 不符 | `complete` |
| `REPARSE_NOT_ALLOWED` | 409 当前状态不可重解析、processing 未超时/无可信时间，或已请求删除 | `reparse` |
| `REPARSE_ALREADY_QUEUED` | 409 读详情后状态/generation/认领时间已被并发操作改变；重新读取详情，不能据旧许可强制重试 | `reparse` |
| `BATCH_TOO_LARGE` | 400 批量下载累计 > 100MB | `download` |
| `CONVERSATION_GONE` | 会话已被并发删除（流中途哨兵 0 行） | SSE 问答 |
| `SOURCE_GONE` | 引用 chunk 已被删除（快照悬空） | SSE 问答 |
| `CROSS_MEMBER_LEAK` | 隔离越界（**对外只发码，绝不带成员 id**） | 检索/回查 |
| `CITATION_NOT_ALLOWED` | 引用解析失败（未知 id / 近似标记残留） | SSE 问答 |
| `LLM_ABORTED` | 客户端主动中止 | SSE 问答 |
| `LLM_STREAM_INVALID` | 流建立后非预期结束 / `done` 缺失 | SSE 问答 |
| `LLM_HTTP_<status>` | 上游模型 HTTP 错误（429 / 401 / 403 / 5xx） | 问答/解析 |
| `LLM_CONFIG_MISSING` | 缺 key/base URL/model | 服务端配置错 |
| `LLM_INTERNAL` | 兜底折叠码 | 任何非稳定码异常 |
| `requireAuth` | 401 无会话 | 所有 `/api/members/*` 与 `/api/search` |

> **对外口径纪律**：`CROSS_MEMBER_LEAK` / `CITATION_NOT_ALLOWED` 等错误对象内部可能携带成员 id 等敏感字段，**skill 侧只能转发 `code`，绝不能整体序列化 error 对象**（见 [apps/api/src/routes/chat.ts](../../apps/api/src/routes/chat.ts) 的 `STABLE_CODE_PATTERN` 门禁：只有 `^[A-Z][A-Z0-9_]*$` 形态才允许原样下发，其余一律折 `LLM_INTERNAL`）。

### 6.2 SSE 内的稳定错误码族

SSE 的 `error` 事件 `code` 与上表重叠（`CROSS_MEMBER_LEAK` / `CITATION_NOT_ALLOWED` / `LLM_ABORTED` / `LLM_HTTP_<status>` / `LLM_STREAM_INVALID` / `LLM_CONFIG_MISSING` / `CONVERSATION_GONE` / `SOURCE_GONE` / `LLM_INTERNAL`）。客户端收到 `error` 后应**停止读流**并按 code 决定 UI 文案；`LLM_HTTP_429` 可提示用户「上游限流，稍后再试」。

---

## 7. 典型 skill 封装骨架（伪代码）

```js
// 0) 会话态：浏览器上下文直接用 Cookie；CLI 需先 login 拿 Set-Cookie
const me = await fetchJSON("/api/auth/me", { credentials: "include" });
if (!me.user) throw new Error("未登录");

// 1) 拉成员
const members = await fetchJSON("/api/members");

// 2) 拉某成员健康资料列表 + 本地三维度排序（复刻 §3.4）
const docs = await fetchJSON(`/api/members/${memberId}/documents`);
// 上传时间维度
docs.sort((a,b) => b.created_at - a.created_at);
// 就诊时间维度：按 doc_date 年月分组，未知垫底，组内 doc_date DESC → created_at DESC
// 机构&就诊时间维度：${institutionKey}｜${visitMonth} 分组，组间年月倒序 → 机构 localeCompare

// 3) 拉某份文档详情（含 facts + payload）
const detail = await fetchJSON(`/api/members/${memberId}/documents/${docId}`);

// 4) 拉某成员某会话的全部历史
const conv = await fetchJSON(`/api/members/${memberId}/conversations/${conversationId}`);

// 5) 发问（SSE 流）
const res = await fetch(
  `/api/members/${memberId}/conversations/${conversationId}/messages`,
  { method: "POST", credentials: "include",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ content: userQuestion }) }
);
for await (const frame of parseSSE(res.body)) {
  switch (frame.type) {
    case "message-start":  /* 开始渲染占位 */ break;
    case "token":          appendToAnswer(frame.delta); break;
    case "citation":       /* 记录引用，准备资料卡 */ break;
    case "message-complete":
      /* 定稿：用 frame.message.citations 渲染资料卡；
         正文经 stripCiteMarkers 去 <cite> 标记 */
      break;
    case "error":
      showError(frame.code); break;   // 停止读流
  }
}

// 6) 首轮读流结束后可选：重取会话列表拿新标题
```

---

## 8. 已知边界与注意事项（**skill 设计前必读**）

1. **没有公开的「正文检索」API**：语义检索（Vectorize + RAG）只在 `POST .../messages` 的流式问答内部发生。要「基于健康资料的专业回答」只能走 §4.3；要按文件名/成员名/标题做粗定位用 §5 `/api/search`（只搜元数据，正文零命中）。
2. **`parse_status` 的生命周期**：`pending` → `processing` → `done` / `partial` / `failed`。可检索状态只有 `done` 和 `partial`（`partial` = 有全文无结构化，靠 `content_md` 兜底）；`failed` / `pending` / `processing` / `deleting` 在检索里完全排除。skill 若按文档拉详情展示「解析中」应直接透传 `parse_status`，不要自己推导。
3. **`doc_date` / `institution` 可能为 null**：模型解析失败、文档无日期/机构字段时会是 null。§3.4 的分组维度都做了「未知垫底」兜底，skill 复刻时保留同样的兜底行为，避免 null 排序崩掉。
4. **引用可能悬空**：文档被删后，历史消息里的 `citations` 仍会指向不存在的 chunk（服务端读取侧全有全无：任一元素非法 → 整条消息的 `citations` 退回 `[]`）。skill 展示资料卡时按 `doc_id` 归并，但**渲染前复查该 doc 是否仍存在**（查 `/documents/:docId` 是否 404），对悬空引用降级显示「原件暂不可用」。
5. **错误不泄露成员身份**：任何 `CROSS_MEMBER_LEAK` / 越权访问统一返回 404 `NOT_FOUND`，绝不返回 403。skill 侧不要据此反推「他人有哪些文档」。
6. **登录 Cookie 有效期 7 天**：skill 作为长期安装的插件，可能遇到「Cookie 过期后业务调用 401 `requireAuth`」。建议 skill 检测到 401 时引导用户重新登录，而不是静默失败。
7. **SSE 必须手动解析**：客户端 `EventSource` 不支持 POST；参考 `parseChatSse` 的帧切分逻辑（`data:` 行 + `chatStreamEventSchema` 校验 + `STREAM_INVALID` 兜底）。畸形帧一律折成 `STREAM_INVALID`，绝不把原始异常透给用户。
8. **批量下载 100MB 预算**：所选可访问行的 `size_bytes` 累计超过 100MB 直接 400 `BATCH_TOO_LARGE`，**不要在返回流前提高这个预算**（Worker 128MB 内存上限反推而来）。
9. **模型与凭证不在本手册范围内**：`CHAT_MODEL` / `VISION_MODEL` / `EMBED_MODEL` 会随试换变动，**以线上 `wrangler.toml` 为准**，不要把任何模型名写死进 skill。

---

## 9. 快速索引（给 agent 做 tool 选型用）

| 用户意图 | 首选调用 |
|---|---|
| 「我现在有哪些家庭成员」 | `GET /api/members` |
| 「看看某成员所有健康资料」 | `GET /api/members/:memberId/documents`（本地排序） |
| 「这份化验单具体数值」 | `GET /api/members/:memberId/documents/:docId`（读 `payload.items` + `facts`） |
| 「最近一周就诊记录」 | 同上，本地按 `doc_date` 过滤 |
| 「和这个成员的历史会话」 | `GET /api/members/:memberId/conversations` → 逐条 `GET .../conversations/:conversationId` |
| 「问 AI 一个健康问题」 | `POST /api/members/:memberId/conversations/:conversationId/messages`（SSE） |
| 「新建一次问诊」 | `POST /api/members/:memberId/conversations`（不带 body）→ 拿 `id` → 发问 |
| 「按文件名找资料」 | `GET /api/search?q=<词>`（只搜元数据） |
| 「重新解析失败的文档」 | `POST /api/members/:memberId/documents/:docId/reparse`（`failed/partial/done` 或服务端许可的超时 `processing` 允许） |
| 「批量打包下载」 | `POST /api/members/:memberId/documents/download`（≤100 份 / 100MB） |

---

*本手册随代码演进。改动 `packages/shared` 契约、`apps/api/src/routes/*` 或 `apps/web/src/features/*` 调用侧后请同步更新。版本锚点：整理于 HEAD `c2c8181`（黑色字体 + 常显虚下横线表示可编辑）。*
