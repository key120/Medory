# Medory 病历管理与 AI 医疗咨询平台 — 设计规格

- **日期**：2026-08-07
- **状态**：设计已确认，待转实施计划
- **部署目标**：Cloudflare（Pages + Workers + D1 + R2 + Vectorize + Queues + AI Gateway）

---

## 1. 概述

Medory 是一个家庭健康档案管理与 AI 医疗咨询平台。核心能力：

1. **成员档案**：为家庭每位成员建立独立档案（如"妈妈""爸爸"）。
2. **健康资料**：在成员档案下上传病历、化验单、影像报告、处方、挂号单、缴费单、体检报告等，支持主流图片格式与 PDF。系统自动解析为可检索的结构化数据与全文。
3. **AI 咨询会话**：在成员档案下发起会话，大模型结合**该成员**的健康资料，以精准、可溯源的方式回答医疗问题。

### 第一性约束：成员隔离

回答成员 A 时，**绝不允许**引用成员 B 的健康资料。隔离不是一个功能，而是贯穿路由、中间件、检索、Prompt、UI、测试每一层的硬约束。极端情况下宁可返回错误，也不返回被污染的答案。

### MVP 范围

- 打通完整流程：建成员 → 传资料 → 解析入库 → 发起会话 → 得到有引用、按成员隔离的回答。
- 前期通过接入主流大模型 API（OpenAI 兼容协议）实现，模型可配置切换。
- 单用户或极少数受信用户，认证用自建 email/password + JWT Cookie。

### 非目标（MVP 不做）

- 患者姓名与档案名的自动校验（由用户主动把关，上传的资料一律参与检索）。
- 第三方登录（Google/Apple）、OTP、邮箱验证、找回密码（架构预留，后期扩展）。
- 移动端一等公民（前端桌面优先，后续按原型稿细化）。
- Playwright 自动化 E2E（降级为上线后可选，见第 9 节）。

---

## 2. 系统架构

### 2.1 部署拓扑

```
                    ┌─────────────────────────────┐
   浏览器 ──────────▶│ Cloudflare Pages            │
                    │ apps/web (Vite+React SPA)   │
                    └──────────┬──────────────────┘
                               │ fetch /api/*  (httpOnly Cookie)
                    ┌──────────▼──────────────────┐
                    │ Cloudflare Workers          │
                    │ apps/api (Hono)             │
                    │  ├ auth 中间件 → userId     │
                    │  └ member 守卫 → memberId   │
                    └─┬────┬────┬────┬────┬───────┘
                      │    │    │    │    │
              ┌───────▼┐ ┌─▼──┐ ┌▼───────▼┐ ┌─▼──────────┐
              │ D1     │ │ R2 │ │Vectorize│ │ AI Gateway │
              │元数据  │ │原件│ │ 向量索引 │ │ 模型统一网关│
              │解析文本│ │    │ │         │ └─┬──────────┘
              │会话消息│ └────┘ └─────────┘   │
              └────────┘                      ▼
                      ▲                  外部大模型
                      │                (可配置 provider)
              ┌───────┴────────┐
              │ Queues         │
              │ 解析 Consumer  │◀── 上传后入队
              └────────────────┘
```

### 2.2 Cloudflare 组件用途

| 组件 | 用途 | MVP 必需 |
|---|---|---|
| **Pages** | 前端静态托管，自动 CI | ✅ |
| **Workers** | API 全部逻辑（Hono 路由） | ✅ |
| **D1** | 用户、成员、文档元数据、解析文本、结构化字段、facts、会话消息、引用记录 | ✅ |
| **R2** | 原始图片/PDF，私有桶，仅通过 Worker 签发短时 URL 访问 | ✅ |
| **Vectorize** | 文档片段向量索引，`member_id` 作为 metadata filter | ✅ |
| **Queues** | 上传后异步解析（避免 Worker 请求超时） | ✅ |
| **AI Gateway** | 所有模型调用的统一出口：日志、缓存、限流、失败重试、成本可见 | ✅ |
| **Workers AI** | 备选 embedding 提供方（`bge-m3` 支持中文），也可切到外部 API | 可选 |
| **Workers Secrets** | 存 `JWT_SECRET`、各 provider 的 API Key / BASE_URL | ✅ |
| **Durable Objects** | MVP 不用。SSE 流式输出直接在 Worker 内完成 | ❌ |

**AI Gateway 说明**：外部模型的 BASE_URL 挂在网关后面，业务代码只认一个地址，换 provider 只改配置。同时提供请求日志和 token 统计，成本可见。

### 2.3 仓库结构

```
Medory/
├─ apps/
│  ├─ web/                    # Vite + React + TS + Tailwind + shadcn/ui
│  │  ├─ src/
│  │  │  ├─ routes/           # 登录 / 应用外壳（两栏）/ 档案资料 / 会话
│  │  │  ├─ features/
│  │  │  │  ├─ members/
│  │  │  │  ├─ documents/     # 批量拖拽上传（桌面优先）
│  │  │  │  └─ chat/          # SSE 流式 + 引用卡片
│  │  │  └─ lib/api.ts        # 类型安全的 API client
│  │  └─ vite.config.ts
│  └─ api/                    # Hono on Workers
│     ├─ src/
│     │  ├─ index.ts          # 路由装配
│     │  ├─ middleware/       # requireAuth · requireMemberAccess
│     │  ├─ routes/           # auth · members · documents · chat
│     │  ├─ services/
│     │  │  ├─ storage.ts     # R2 读写
│     │  │  ├─ parser.ts      # 多模态解析 → MD + 结构化 JSON
│     │  │  ├─ indexer.ts     # 分块 + embedding + Vectorize
│     │  │  ├─ retrieval.ts   # 分层混合检索
│     │  │  └─ llm/           # provider 适配层
│     │  │     ├─ types.ts    # LLMProvider 接口
│     │  │     └─ openai-compatible.ts
│     │  ├─ prompts/          # system prompt + 免责模板
│     │  ├─ config/
│     │  │  └─ medical-terms.ts  # 指标归一化词典（name_norm 映射）
│     │  └─ queue.ts          # 解析 Consumer
│     ├─ migrations/          # D1 SQL 迁移
│     └─ wrangler.toml
├─ packages/shared/           # 前后端共享的 zod schema 与类型
└─ docs/superpowers/specs/
```

**模型适配层原则**：`llm/` 是薄适配层，只定义三个能力接口（`chat` 流式对话、`vision` 图像转文本、`embed` 向量化），默认实现走 OpenAI 兼容协议。绝大多数国内模型（智谱、DeepSeek、Qwen、Moonshot、MiniMax）都提供 OpenAI 兼容端点。切换模型只改环境变量，不动业务代码。

---

## 3. 数据模型与成员隔离

D1 没有 Postgres 的 RLS，隔离必须在应用层做实。数据模型的冗余字段（各表的 `member_id` / `user_id`）都是为隔离防线服务的。

### 3.1 D1 表结构

```sql
-- 用户（MVP 只 seed 受信用户，架构预留多租户与第三方登录）
CREATE TABLE users (
  id            TEXT PRIMARY KEY,           -- uuid
  email         TEXT NOT NULL UNIQUE,
  password_hash TEXT,                       -- 可空，兼容后期纯第三方账号；PBKDF2-SHA256
  created_at    INTEGER NOT NULL
);

-- 成员档案
CREATE TABLE members (
  id            TEXT PRIMARY KEY,
  user_id       TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name          TEXT NOT NULL,              -- 档案名称（自由字符串，树的一级目录），如"妈妈-李楠"
  gender        TEXT,                       -- male | female | other
  birth_date    TEXT,                       -- YYYY-MM-DD，年龄由系统据此计算
  height_cm     REAL,                       -- 身高（cm）
  weight_kg     REAL,                       -- 体重（kg）
  blood_type    TEXT,                       -- 血型：A|B|AB|O（可带 Rh）
  -- 档案层画像：慢病、过敏、长期用药，模型每次必读
  chronic_conditions TEXT,                  -- JSON string[]
  allergies          TEXT,                  -- JSON string[]
  long_term_meds     TEXT,                  -- JSON string[]
  notes         TEXT,
  created_at    INTEGER NOT NULL,
  updated_at    INTEGER NOT NULL
);
CREATE INDEX idx_members_user ON members(user_id);

-- 文档
CREATE TABLE documents (
  id            TEXT PRIMARY KEY,
  member_id     TEXT NOT NULL REFERENCES members(id) ON DELETE CASCADE,
  user_id       TEXT NOT NULL,              -- 冗余，防御性校验用
  r2_key        TEXT NOT NULL,              -- users/{uid}/members/{mid}/{docid}.ext
  file_name     TEXT NOT NULL,
  mime_type     TEXT NOT NULL,
  size_bytes    INTEGER NOT NULL,
  sha256        TEXT NOT NULL,              -- 同成员内去重
  doc_type      TEXT,                       -- 见 3.4 文档类型
  doc_date      TEXT,                       -- 从内容中解析出的就诊日期
  institution   TEXT,                       -- 医院
  department    TEXT,                       -- 科室
  patient_name  TEXT,                       -- 从文档提取的患者姓名（仅展示，不做校验）
  summary       TEXT,                       -- 一句话结论（进档案层索引）
  content_md    TEXT,                       -- 全文 Markdown
  payload       TEXT,                       -- JSON：类型专属结构化字段（第2层）
  parse_status  TEXT NOT NULL,              -- pending|processing|done|partial|failed
  parse_error   TEXT,
  parse_attempts INTEGER NOT NULL DEFAULT 0,
  created_at    INTEGER NOT NULL
);
CREATE INDEX idx_docs_member ON documents(member_id, doc_date DESC);
CREATE UNIQUE INDEX idx_docs_dedup ON documents(member_id, sha256);

-- 文档片段（与 Vectorize 一一对应，存原文用于展示引用）
CREATE TABLE chunks (
  id            TEXT PRIMARY KEY,           -- 同时是 Vectorize 的 vector id
  document_id   TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  member_id     TEXT NOT NULL,              -- 冗余，检索后二次校验
  seq           INTEGER NOT NULL,
  text          TEXT NOT NULL,
  char_start    INTEGER NOT NULL,           -- 在 content_md 中的位置，用于高亮
  char_end      INTEGER NOT NULL
);
CREATE INDEX idx_chunks_doc ON chunks(document_id, seq);

-- 通用事实（第3层，趋势类问题的确定性数据源）
CREATE TABLE document_facts (
  id            TEXT PRIMARY KEY,
  document_id   TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  member_id     TEXT NOT NULL,             -- 隔离冗余字段
  category      TEXT NOT NULL,             -- lab|vital|diagnosis|medication|
                                           -- procedure|cost|appointment|other
  name          TEXT NOT NULL,             -- 原文名称："空腹血糖"
  name_norm     TEXT,                      -- 归一化键："glucose_fasting"，未命中为 null
  value_num     REAL,
  value_text    TEXT,
  unit          TEXT,
  ref_low       REAL,
  ref_high      REAL,
  abnormal_flag TEXT,                      -- high|low|normal|null
  fact_date     TEXT NOT NULL,
  source_quote  TEXT NOT NULL,             -- 原文片段，引用溯源用
  char_start    INTEGER,
  char_end      INTEGER
);
CREATE INDEX idx_facts_trend ON document_facts(member_id, name_norm, fact_date);
CREATE INDEX idx_facts_abnormal ON document_facts(member_id, abnormal_flag, fact_date DESC);

-- 会话（强制挂在成员档案下）
CREATE TABLE conversations (
  id            TEXT PRIMARY KEY,
  member_id     TEXT NOT NULL REFERENCES members(id) ON DELETE CASCADE,
  user_id       TEXT NOT NULL,
  title         TEXT NOT NULL,
  created_at    INTEGER NOT NULL,
  updated_at    INTEGER NOT NULL
);
CREATE INDEX idx_convs_member ON conversations(member_id, updated_at DESC);

-- 消息
CREATE TABLE messages (
  id              TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  member_id       TEXT NOT NULL,           -- 冗余，审计与断言用
  role            TEXT NOT NULL,           -- user | assistant
  content         TEXT NOT NULL,
  citations       TEXT,                    -- JSON: [{docId, chunkId, docName, docDate, quote}]
  model           TEXT,                    -- 实际使用的模型名
  token_usage     TEXT,                    -- JSON: {prompt, completion}
  created_at      INTEGER NOT NULL
);
CREATE INDEX idx_msgs_conv ON messages(conversation_id, created_at);
```

#### JSON 字段格式约定

| 字段 | 格式 |
|---|---|
| `members.chronic_conditions` | `string[]`，如 `["高血压","2型糖尿病"]` |
| `members.allergies` | `string[]` |
| `members.long_term_meds` | `string[]` |
| `documents.payload` | 按 doc_type 动态，见 3.4 节 |
| `messages.citations` | `[{docId, chunkId, docName, docDate, quote}]` |
| `messages.token_usage` | `{prompt: number, completion: number}` |

**conversations.title 缺省值**：POST 时不传 `title`，自动生成为 `"与{memberName}的会话 · {date}"`。

### 3.2 四道隔离防线

任何一道单独失效都不会导致串档。

**第 1 道 · 路由结构强制携带 memberId**

所有涉及健康数据的路由都嵌套在成员下，不带 memberId 的健康数据接口根本不存在（完整清单见第 7 节）。

**第 2 道 · `requireMemberAccess` 中间件**

```ts
export const requireMemberAccess: MiddlewareHandler = async (c, next) => {
  const userId = c.get('userId')                      // 来自 JWT
  const memberId = c.req.param('memberId')
  const row = await c.env.DB
    .prepare('SELECT id FROM members WHERE id = ? AND user_id = ?')
    .bind(memberId, userId).first()
  if (!row) return c.json({ error: 'NOT_FOUND' }, 404) // 不泄露"存在但无权"
  c.set('memberId', memberId)                          // 下游只能从这里取
  await next()
}
```

下游 service 一律从 `c.get('memberId')` 取值，**禁止从 body/query 读 memberId**。此约束写进 CLAUDE.md 并用 lint 规则兜底。

`requireMemberAccess` 只验证"该成员属于当前用户"，**不验证资源 ID 与成员的从属关系**。因此 `:docId` / `:convId` 相关的端点必须再叠加一层守卫，防止跨成员访问特定资源（例如 `GET /members/B/documents/A的docId`）：

```ts
export const requireDocumentAccess: MiddlewareHandler = async (c, next) => {
  const memberId = c.get('memberId')               // 来自 requireMemberAccess
  const docId = c.req.param('docId')
  const row = await c.env.DB
    .prepare('SELECT id FROM documents WHERE id = ? AND member_id = ?')
    .bind(docId, memberId).first()
  if (!row) return c.json({ error: 'NOT_FOUND' }, 404)
  await next()
}

export const requireConversationAccess: MiddlewareHandler = async (c, next) => {
  const memberId = c.get('memberId')
  const convId = c.req.param('convId')
  const row = await c.env.DB
    .prepare('SELECT id FROM conversations WHERE id = ? AND member_id = ?')
    .bind(convId, memberId).first()
  if (!row) return c.json({ error: 'NOT_FOUND' }, 404)
  await next()
}
```

这两个守卫叠加在 `requireMemberAccess` 之后（具体端点见第 7 节标注），构成第 2 道防线的完整形态。

**第 3 道 · 检索层双重过滤 + 运行时断言**

```ts
async function retrieve(memberId: string, queryVec: number[]) {
  const hits = await env.VECTORIZE.query(queryVec, {
    topK: 8,
    filter: { member_id: memberId },        // ① Vectorize metadata 过滤
  })
  const ids = hits.matches.map(m => m.id)
  const rows = await env.DB.prepare(
    `SELECT * FROM chunks WHERE id IN (...) AND member_id = ?`  // ② D1 再过滤
  ).bind(...ids, memberId).all()

  for (const r of rows.results) {
    if (r.member_id !== memberId)           // ③ 越界立即抛错，不降级不静默
      throw new CrossMemberLeakError(memberId, r.member_id)
  }
  return rows.results
}
```

**宁可报错，不可串档。**

**第 4 道 · Prompt 层显式声明**

```
你正在查阅【{memberName}】（{gender}，{age}岁）的健康档案。
以下资料全部且仅属于这一位成员。
若用户提及其他人的情况，明确告知需切换到对方的档案，不要凭记忆作答。
```

`messages` 表冗余 `member_id`，每条消息可追溯它当时基于哪个成员——审计与排查依据。

### 3.3 UI 上的隔离表达

会话在信息架构上**从属于成员**，不存在全局会话列表。左侧结构树中，`咨询会话` 是成员档案的二级目录（详见第 8 节）：

```
妈妈-李楠
  ├─ 健康资料（37 份）
  └─ 咨询会话
       ├─ 关于最近血糖波动
       └─ 3月体检报告解读
```

会话页顶部常驻**成员身份条**（头像 + 姓名 + 年龄 + "本会话仅参考该成员资料"），滚动吸顶。切换成员通过左侧结构树进行；无论如何切换，身份条始终标明当前对话所属成员——这是防串档的关键 UI。

### 3.4 文档类型与三层 Schema

不同文档需要提取的字段不同，用三层结构解决：

```
┌─ 第 1 层：公共信封（所有文档必有）────────────────┐
│  doc_type, doc_date, patient_name, institution,   │
│  department, summary, content_md                  │
├─ 第 2 层：类型专属 payload（按 doc_type 分支）────┤
│  见下方类型表                                      │
├─ 第 3 层：facts[] 通用事实兜底（任何类型都可产出）─┤
│  凡"名称+值+单位+日期"能表达的都进 document_facts  │
└───────────────────────────────────────────────────┘
        ↓
   content_md 全文分块入 Vectorize —— 永远的最终兜底
```

**核心保障**：即使第 2、3 层全部提取失败，`content_md` 依然完整入库、分块、向量化。结构化只负责"更快更准"，答得出来的下限由全文兜底。

**MVP 预设 7 种文档类型**：

| doc_type | 中文名 | 第2层 payload 字段 |
|---|---|---|
| `lab_report` | 化验单/检验报告 | `{ items: [{ name, value, unit, ref_low, ref_high, abnormal }] }` |
| `imaging_report` | 影像报告 (CT/MRI/X光) | `{ modality, site, findings, impression }` |
| `prescription` | 处方/药单 | `{ medications: [{ name, dose, freq, duration, quantity }] }` |
| `outpatient_record` | 门诊病历 | `{ chief_complaint, diagnosis, treatment_plan }` |
| `registration` | 挂号单 | `{ visit_time, doctor, specialty, fee }` |
| `invoice` | 缴费单据 | `{ total, items: [{ name, amount }], insurance_coverage }` |
| `health_checkup` | 体检报告 | `{ sections: [{ category, items: [...] }] }`（可嵌套） |

未命中时，模型返回 `other` 或自造描述性类型名（如 `vaccination_record`），第 2 层 payload 为 `{}`，但 `facts[]` 照常提取。

**facts 归一化**：`name_norm` 靠内置词典映射（`血糖/空腹血糖/FPG/GLU → glucose_fasting`）。MVP 覆盖约 30 项高频指标（血糖、血压、血脂四项、肝肾功、血常规主要项、糖化血红蛋白等）；未命中的保留原名、`name_norm` 为 null，仍可检索引用，只是跨文档对齐能力弱。词典可持续扩充，不阻塞主流程。

**扩展路径**：某类文档积累到一定量后，在 `DOC_TYPE_SCHEMAS` 配置新增键值对，后台重新解析历史 `other` 文档。payload 是 JSON 字段，无需改表结构或前端。

---

## 4. 文件上传与解析流水线

### 4.1 上传链路

浏览器直传 R2，不经过 Worker 请求体：

```
1. 前端选择文件（拖拽/多选）→ 校验 mime+size，HEIC 前端转码
2. POST .../documents/presign → Worker 算 r2_key、查 sha256 去重、**预写 documents 行**(parse_status=pending)
   → 返回 presigned PUT URL + documentId；sha256 命中时返回 `{ duplicate: true }`，前端提示"已有相同文件，确认继续上传吗？"
3. 浏览器 PUT 文件 → R2（并发 3，带进度条）
4. POST .../documents/:docId/complete → 校验 R2 对象存在 + **服务端重算 sha256 与 presign 时一致**（防伪造）→ 投递 Queue
5. 前端 SSE 订阅解析状态 → 列表实时更新徽标
```

**限制**：单文件 ≤ 20MB，单次 ≤ 20 个文件。接受 `image/jpeg|png|webp|heic`、`application/pdf`。HEIC 前端用 `heic2any` 转 JPEG 后上传。

### 4.2 解析 Consumer（两阶段）

Queue consumer 是解析唯一入口，单条消息处理一个文档：

```
① 状态置 processing，attempts++
② 从 R2 取原件
③ 分流：
   ├─ 图片 → vision
   └─ PDF  → unpdf 抽文本层
             ├─ 文本层充足(>200字/页) → 直接用，零 vision 成本
             └─ 文本层为空(扫描件)    → 转图逐页走 vision
④a vision 调用（贵，图片输入）
   → content_md + 公共信封(doc_type/doc_date/patient_name/institution/department/summary)
④b text-only 调用（便宜，输入是 ④a 文本）
   → 按 doc_type 动态注入对应 schema → payload + facts[]
⑤ 写 D1：content_md, payload, document_facts, 公共信封字段
⑥ 分块 → embedding → chunks 表 + Vectorize
   （metadata 必带 member_id / document_id / doc_date）
⑦ 状态置 done
```

**两阶段拆分理由**：
1. **Prompt 不臃肿**——④b 只注入当前类型 schema，不用塞十几种定义。
2. **成本更低**——④b 纯文本，失败重试不重传图片。
3. **优雅降级**——④b 失败不影响 ④a，文档照样可检索可引用，`parse_status = 'partial'`。
4. **可演进**——新增类型只改 ④b schema 表，不动 vision 环节。

### 4.3 解析的 Prompt 契约

**④a 输出（vision）**：
```jsonc
{
  "doc_type": "lab_report",
  "doc_date": "2026-03-14",
  "patient_name": "姓名或null",
  "institution": "浙江大学医学院附属第一医院",
  "department": "内分泌科",
  "summary": "空腹血糖 8.9 mmol/L 偏高，糖化血红蛋白 7.2%",
  "content_md": "# 检验报告\n\n| 项目 | 结果 | 参考值 | 单位 |\n|---|---|---|---|\n..."
}
```

`content_md` 要求**忠实转录、不做医学解读、不补充原文没有的内容**，解读留给问答阶段；表格必须保留为 Markdown 表格。

**④b 输出（text-only）**：`payload`（按 doc_type 注入 schema）+ `facts[]`。未知类型时 payload 为 `{}`，仍要求产出 facts。

用 `response_format: json_object`（OpenAI 兼容通用），zod schema 校验；字段缺失容忍（设 null），类型错误触发一次重试并在 prompt 附错误信息。

**失败状态判定**：
- ④a 失败（vision 调用失败、返回 JSON 不合法或 content_md 为空）→ `parse_status = failed`，完全不参与检索。
- ④b 失败（结构化提取失败或 JSON 不合法）→ `parse_status = partial`，content_md 已入库，仍可检索引用。

### 4.4 分块策略

医疗文档结构化区块多，不用固定字符窗口硬切：

- 按 Markdown 标题和表格边界优先切分。
- 目标 800 字符，上限 1200，相邻块重叠 100 字符。
- **每块前拼上下文头**（同时进 embedding），避免片段脱离语境：
  ```
  [妈妈 · 2026-03-14 · 浙一医院 内分泌科 · 化验单]
  <块正文>
  ```
- 表格行数多时按行分组切，表头随每块携带。例：50 行检验项目表格，表头 1 行，每 20 行切一块，每块前拼上下文头 + 表头 → 共 3 块。

Vectorize 配置：`dimensions` 随 embedding 模型（bge-m3 为 1024），`metric: cosine`，metadata 索引 `member_id`、`doc_date`。

### 4.5 失败处理与状态机

`parse_status` 枚举：`pending | processing | done | partial | failed`。

- Queue `max_retries = 3`，指数退避；三次失败进死信队列，`failed` 并记 `parse_error`。
- 只有 `failed`（连全文都没拿到）才完全不参与检索。
- `partial`（有全文无结构化）仍参与检索。
- **解析失败/部分成功的文档仍在列表可见、原件可下载**，前端显示"重试"按钮，重试即重新入队。
- **重试副作用**：重试会清空该文档已有的 chunks 与 facts，重新解析后重建；Vectorize 中旧向量按 document_id metadata 批量删除，防止残留脏索引。

### 4.6 成本与时延预期

| 文档类型 | 模型调用 | 预估耗时 |
|---|---|---|
| 单张化验单照片 | 1 次 vision + 1 次 text | 5–15s |
| 5 页文本 PDF | 0 次 vision + 1 次 text | 3–8s |
| 10 页扫描 PDF | 10 次 vision（并发 3）+ 1 次 text | 20–45s |

上传完成即可浏览，解析中打徽标，会话页在有文档解析中时提示"还有 N 份资料正在处理"。

---

## 5. 检索与问答（RAG）

### 5.1 分层混合检索

一次提问的上下文由三部分拼装，全部以 `memberId` 为约束：

```
① 档案层画像（member 表）
   姓名/性别/年龄 + chronic_conditions + allergies + long_term_meds
   —— 每次必读，模型永远知道"这是谁、有什么基础病"

② 结构化事实（document_facts，SQL 精确查询）
   问题涉及指标/趋势时，按 name_norm + fact_date 聚合
   —— "血糖变化"这类问题有确定性答案，不靠向量猜

③ 语义片段（Vectorize + D1 双过滤 + 越界断言）
   query embedding → topK=8 → member_id filter → D1 二次过滤
   —— 覆盖开放式、描述性问题
```

三层结果合并去重后进入 Prompt。检索层严格执行第 3.2 节第 3 道防线。

**查询路由规则**：
1. 问题包含高频指标关键词（血糖/血压/血脂/肝功/肾功/糖化血红蛋白等）且涉及"变化/趋势/对比/最近" → 优先走 ② facts 聚合，③ 语义检索兜底。
2. 其余开放式问题 → 以 ③ 语义检索为主。
3. ① 档案画像每次必读，不受路由影响。

**无资料对话**：成员档案尚未上传任何文档时，仍可发起会话。此时 ② ③ 返回空，system prompt 切换为"该成员暂无健康资料，以下回答基于通用医学知识、未参考个人资料"；免责声明保留，隔离约束不变（会话仍挂在该成员下）。

### 5.2 会话上下文组装

```
system prompt（含成员身份声明 + 免责约束）
  ↓
档案画像（结构化注入）
  ↓
检索到的 facts + 语义片段（带来源标记 [docId:chunkId]）
  ↓
历史消息（最近 10 轮，超出则截断）
  ↓
用户当前问题
```

**关键区分——UI 显示 ≠ 模型上下文**：

- **存储**：所有消息（无论多少轮）都落库在 `messages` 表，前端从数据库读取，**UI 上完整显示全部历史**，不做截断。
- **模型上下文**：发送给模型的对话历史仅保留**最近 10 轮**（user + assistant 算 1 轮），超出部分不进模型上下文，模型"看不到"更早内容——它每次回答只基于当前 prompt 组装的内容。
- **影响**：超过 10 轮后，用户问"上次提到的那个药名"，模型可能答不上来（上下文里没有），但用户自己在 UI 上随时能翻到那条历史。医疗咨询单次会话很少超过 10 轮，此参数可调；若需更长"记忆"，后期可加摘要压缩。

### 5.3 引用与溯源

- 模型被要求在回答中对每个来自资料的论断标注来源标记（如 `<cite id="chunkId"/>`）。
- 后端解析标记，从 chunks/facts 反查原文，组装 `citations` JSON 存入 messages。
- 前端渲染为行内角标 + 底部引用列表，点击打开原件预览抽屉并高亮对应片段（用 `char_start/char_end`）。
- 无可引用来源的论断，模型须显式声明"资料中未提及"，不得编造。

### 5.4 医疗免责与安全

- system prompt 固定包含免责模板：AI 建议不替代执业医师诊断，紧急情况请就医。
- 每条 AI 回答末尾附简短免责声明。
- 涉及急症信号（如胸痛、大出血描述）时，优先提示立即就医。

### 5.5 流式输出

- `POST .../messages` 返回 SSE 流，Worker 内直接转发模型的流式 token。
- 流结束后落库 assistant 消息（含 citations、model、token_usage）。
- MVP 不用 Durable Objects。

---

## 6. 认证

```
POST /api/auth/register  { email, password }  → 创建用户
POST /api/auth/login     { email, password }  → 签发 JWT，写 httpOnly Cookie
POST /api/auth/logout                         → 清 Cookie
GET  /api/auth/me                             → 当前用户
```

- 密码用 WebCrypto 原生 `PBKDF2-SHA256`，迭代 100k 次。
- JWT 用 `hono/jwt` 签发，`HS256`，密钥存 Workers Secret，有效期 7 天。
- Cookie：`HttpOnly; Secure; SameSite=Lax; Path=/`。
- Pages 与 Workers 同域部署（`app.medory.com` + `app.medory.com/api/*`），避免跨域，Cookie 天然可用。
- **MVP 边界**：单用户/极少数受信用户，不做邮箱验证、找回密码、OAuth。`users.password_hash` 可空，为后期第三方（Google/Apple）和 OTP 预留。

---

## 7. API 契约

```
── 认证 ──────────────────────────────────
POST   /api/auth/register
POST   /api/auth/login
POST   /api/auth/logout
GET    /api/auth/me

── 成员（requireAuth）─────────────────────
GET    /api/members                    列表 + 每个成员的文档数/会话数
POST   /api/members                    { name, gender?, birth_date?, height_cm?, weight_kg?,
                                         blood_type?, chronic_conditions?, allergies?, long_term_meds? }
GET    /api/members/:memberId          详情
PATCH  /api/members/:memberId          更新画像
DELETE /api/members/:memberId          级联删除（文档/R2/向量/会话）

── 搜索（requireAuth）─────────────────────
GET    /api/search?q=keyword           搜索档案名 / 会话标题 / 资料文件名（仅元数据）
                                       → 结果按 members / conversations / documents 分组

── 文档（requireAuth + requireMemberAccess）──
POST   /api/members/:memberId/documents/presign     { fileName, mimeType, size, sha256 }
                                                     → { documentId, uploadUrl }
POST   /api/members/:memberId/documents/:docId/complete
GET    /api/members/:memberId/documents             列表 + parse_status
GET    /api/members/:memberId/documents/:docId      详情（含 content_md, payload）
GET    /api/members/:memberId/documents/:docId/file  → R2 短时签名 URL（重定向）
POST   /api/members/:memberId/documents/:docId/reparse   解析失败重试
DELETE /api/members/:memberId/documents/:docId
GET    /api/members/:memberId/documents/events       SSE：解析状态实时推送

── 会话（requireAuth + requireMemberAccess）──
GET    /api/members/:memberId/conversations
POST   /api/members/:memberId/conversations          { title? }
GET    /api/members/:memberId/conversations/:convId   含消息历史
PATCH  /api/members/:memberId/conversations/:convId   重命名
DELETE /api/members/:memberId/conversations/:convId
POST   /api/members/:memberId/conversations/:convId/messages   → SSE 流式回答
```

每个涉及健康数据的路由都带 `:memberId` 且过 `requireMemberAccess`，无例外。

**叠加守卫**（第 2 道防线完整形态，见 3.2 节）：
- `documents/:docId/*`（complete / file / 详情 / reparse / 删除）再叠加 `requireDocumentAccess`
- `conversations/:convId/*`（历史 / 重命名 / 删除 / 发消息）再叠加 `requireConversationAccess`

---

## 8. 前端页面结构（桌面优先）

整体为**持久两栏外壳**：左侧栏是可收起的导航（档案结构树），右侧内容区随左树选择联动。右侧内容仍走 URL 路由，保证刷新/深链不丢当前位置。

### 8.1 布局总览

```
┌─────────────┬──────────────────────────────────────────┐
│ 左侧栏(可收起)│ 右侧内容区（随左树选择联动，URL 路由驱动）  │
│             │                                          │
│ [Logo] [收起]│  右上角固定：[上传资料] [新建会话]         │
│ [+ 创建档案] │  （仅在选中档案/资料/会话时显示）          │
│ [🔍 搜索会话]│                                          │
│ ─────────── │  ┌────────────────────────────────────┐  │
│ 档案结构树   │  │ 内容视图（四种状态见 8.4）           │  │
│  ▸ 妈妈-李楠 │  │                                      │  │
│  ▸ 杨威      │  └────────────────────────────────────┘  │
│ ─────────── │                                          │
│ [头像 名称]  │                                          │
│      [logout]│                                          │
└─────────────┴──────────────────────────────────────────┘
```

### 8.2 左侧栏（展开态，自上而下）

1. **顶部**：Logo + 同水平居右的**收起按钮**（默认展开）。
2. **[+ 创建档案]**：图标 + 文字，点击打开创建档案弹窗（见 8.5）。
3. **[🔍 搜索会话]**：图标 + 文字，点击打开搜索浮窗，可搜**档案名 / 会话标题 / 资料文件名**（MVP 仅元数据，见第 7 节 search 端点）。
4. **档案结构树**：
   - 无档案时显示友好空态提示。
   - 有档案时，每个成员为一级目录，目录名 = 创建时填写的档案名称；支持重命名、删除、上下收展。
   - 二级目录 `健康资料`、`咨询会话` **各自 ≥1 项才显示**（无资料不显示"健康资料"，无会话不显示"咨询会话"）。
   ```
   妈妈-李楠
     ├─ 健康资料（37 份）
     └─ 咨询会话
          ├─ 关于最近血糖波动
          └─ 3月体检报告解读
   杨威
     ├─ 健康资料（28 份）
     └─ 咨询会话
          ├─ 膝关节酸痛
          └─ 8月体检报告解读
   ```
   > 注：树上目录名仅展示档案名称，MVP 不在树上渲染年龄/慢病标签。
5. **底部**：用户头像 + 用户名 + 同水平居右的 **logout** 按钮。

### 8.3 左侧栏（收起态）

- Logo 隐藏，其位置变为**展开按钮**。
- `创建档案` / `搜索会话` 只显示图标，功能不变。
- 档案结构树折叠为**单个档案图标**，点击以**级联菜单**展开所有成员档案目录及其内容（健康资料 / 咨询会话）。
- 底部只显示用户头像，点击弹出菜单，菜单含 logout。

### 8.4 右侧内容区四种状态

| 触发 | 右侧内容 |
|---|---|
| **未选中/无档案** | 居中 Logo + 项目名 Medory + 3–4 个功能亮点（图标 + 简短介绍） |
| **选中档案（无资料）** | 引导上传文案 + [上传资料] 按钮 + 会话框（**允许无资料对话**，见下）；会话框发送按钮居右 |
| **选中档案（已有资料）** | 不再显示引导语；会话框 + 其下方以列表展示已传资料（每行文件名，点击弹窗预览，支持删除） |
| **选中「健康资料」** | 缩略图网格展示全部资料，支持**按时间 / 按医院排序**；右上角固定 [上传资料][新建会话] |
| **选中某会话** | 展示该会话消息流，可继续对话；右上角固定 [上传资料][新建会话] |

**无资料也能对话**：选中档案但未传资料时，会话框可直接提问。此时 system prompt 切换为"该成员暂无健康资料，以下回答基于通用医学知识、未参考个人资料"，免责保留，隔离约束不变（会话仍挂在该成员下）。

**缩略图方案**：图片用自身签名 URL 作缩略图；PDF 显示类型图标 + 文件名（PDF 首页渲染缩略图后期再加）。

### 8.5 创建档案弹窗

字段：**档案名称（必填，单一自由字符串）**、出生日期、性别、身高、体重、血型、慢病、过敏、长期用药。年龄由出生日期自动计算，不单独存储。

创建成功后：左树默认选中新档案，右侧进入"选中档案（无资料）"状态。

### 8.6 会话页交互细节

- 顶部常驻**成员身份条**（吸顶）：头像 + 姓名 + 年龄 + "本会话仅参考该成员资料"，防串档的关键 UI。
- 消息流：Markdown 渲染 + 引用卡片。
- 输入框：Enter 发送，Shift+Enter 换行。
- 点击引用 → 右侧抽屉打开原件预览 + 高亮对应片段。

### 8.7 其余关键交互

1. **批量上传**：并发校验 + HEIC 转码 → presign → 并发 3 上传 → 上传即入列表(解析中) → SSE 更新徽标。
2. **引用卡片**：行内角标 + 底部来源列表，点击查看原件并高亮。
3. **空状态引导**：无档案（左侧树空态）/ 选中档案无资料（引导上传）/ 无会话 / 资料解析中，各有对应引导文案。
4. **搜索浮窗**：结果按档案 / 会话 / 资料分组展示，点击跳转到对应视图（路由）。

### 8.8 UI 设计规范执行规则

前端开发开始前，必须在项目根目录执行：

```bash
npx getdesign@latest add starbucks
```

该命令生成项目根目录的 `DESIGN.md`。后续前端 UI 与交互实现必须先阅读并遵循 `DESIGN.md` 中的设计规范；如原型稿与设计规范存在冲突，以用户确认的原型稿为功能与布局优先依据，并同步更新 `DESIGN.md` 或在实现计划中记录偏差。`DESIGN.md` 纳入版本控制，作为前端开发和后续评审的共同设计基线。

### 技术栈锁定

| 层 | 选型 | 理由 |
|---|---|---|
| 前端框架 | React 18 + TypeScript + Vite | Pages 一等公民 |
| 路由 | React Router v6 | 嵌套路由匹配成员/会话层级 |
| 状态/请求 | TanStack Query | 缓存 + 乐观更新 + SSE 集成 |
| UI 组件 | Tailwind + shadcn/ui | 快速搭桌面端界面 |
| Markdown | react-markdown + remark-gfm | 渲染回答的表格/列表 |
| 后端框架 | Hono | Workers 最佳适配 |
| 校验 | Zod（前后端共享） | `packages/shared` 单一数据源 |
| PDF 文本层 | unpdf | Workers 兼容，纯 JS |
| HEIC 转码 | heic2any（前端） | 浏览器端转，不占 Worker |

---

## 9. 部署、配置与实施路线图

### 9.1 wrangler 配置

```toml
name = "medory-api"
main = "src/index.ts"
compatibility_date = "2026-01-01"
compatibility_flags = ["nodejs_compat"]

[[d1_databases]]
binding = "DB"
database_name = "medory"

[[r2_buckets]]
binding = "BUCKET"
bucket_name = "medory-files"

[[vectorize]]
binding = "VECTORIZE"
index_name = "medory-chunks"
dimensions = 1024          # 与 EMBED_MODEL 输出维度一致（bge-m3 为 1024）
metric = "cosine"

[[queues.producers]]
binding = "PARSE_QUEUE"
queue = "medory-parse"

[[queues.consumers]]
queue = "medory-parse"
max_batch_size = 1
max_retries = 3
max_concurrency = 3        # 限制并发，防止外部模型 rate limit
message_timeout = 300000   # 单条消息处理超时 5 分钟
dead_letter_queue = "medory-parse-dlq"

[ai]
binding = "AI"

[vars]
AI_GATEWAY_URL = "https://gateway.ai.cloudflare.com/v1/{account}/medory"  # {account} 替换为 Cloudflare Account ID（Dashboard 获取）
CHAT_MODEL   = "..."      # 用户提供
VISION_MODEL = "..."      # 用户提供
EMBED_MODEL  = "..."      # 用户提供，或 @cf/baai/bge-m3
```

**Secrets**（`wrangler secret put`）：`JWT_SECRET`、`LLM_API_KEY`、`LLM_BASE_URL`。

**配置单一收敛点** `llm/config.ts`：换 provider = 改 3 个 Secret + 3 个 model 变量，零代码改动。支持 chat/vision/embed 分能力配置不同 base_url + key。

### 9.2 模型适配接口

```ts
interface LLMProvider {
  chat(msgs: Message[], opts: ChatOpts): AsyncIterable<string>   // SSE 流式
  vision(imageBytes: ArrayBuffer, prompt: string): Promise<string>
  embed(texts: string[]): Promise<number[][]>
}
// OpenAICompatibleProvider：所有请求经 AI_GATEWAY_URL 转发
```

### 9.3 CI/CD

- push `main`：Pages 自动构建 `apps/web`；GitHub Actions 跑 `wrangler deploy apps/api`。
- PR：Pages 自动生成 preview 环境。
- D1 迁移用 `wrangler d1 migrations apply` 纳入 Actions，schema 走版本化 SQL 文件。

### 9.4 里程碑

每个里程碑结束都有可验证成果。

**M0 · 骨架与部署验证**
- 初始化 monorepo，Pages + Workers 空壳部署上线。
- D1 建库 + 首个迁移，R2/Vectorize/Queues 绑定验证。
- `GET /api/health` 走通全链路。
- ✅ 验收：线上可访问，健康检查返回数据库时间戳。

**M1 · 认证 + 成员 CRUD + 应用外壳**
- register/login/logout/me，JWT Cookie 全流程。
- 成员增删改查 + 画像字段（名称/性别/出生日期/身高/体重/血型/慢病/过敏/用药）。
- `requireAuth` + `requireMemberAccess` 中间件。
- 前端开始前执行 `npx getdesign@latest add starbucks` 生成 `DESIGN.md`，UI 实现以其为设计基线（见 8.8）。
- 前端：登录页 + 两栏外壳（可收起左栏 + 档案结构树 + 创建档案弹窗）+ 无档案时右侧 logo/功能亮点。
- ✅ 验收：能注册登录、建档案、档案间数据互相看不到、左栏收展正常。

**M2 · 文件上传 + 解析流水线**
- presign 直传 R2 + complete 入队。
- Queue consumer：vision/PDF 分流 → 两阶段解析 → 写 D1。
- 分块 + embedding + Vectorize 写入（带 member_id metadata）。
- 前端：档案结构树二级目录"健康资料"（≥1 份才显示）+ 右侧缩略图网格 + 拖拽上传 + 进度 + 解析状态 SSE。
- ✅ 验收：上传化验单照片，30s 内出现结构化字段和全文，Vectorize 里能查到带正确 member_id 的向量；左树自动显示"健康资料"文件夹。

**M3 · 会话 + RAG 问答（核心闭环）**
- 会话 CRUD（强制挂成员）+ 无资料也能对话。
- 检索：Vectorize 过滤 + D1 二次过滤 + 越界断言。
- 分层混合检索 + 无资料时切换 system prompt。
- SSE 流式回答 + 引用解析 + 免责声明。
- 搜索端点（档案名 / 会话标题 / 文件名）。
- 前端：会话页 + 成员身份条 + 引用卡片 + 原件预览抽屉；左树"咨询会话"二级目录（≥1 个才显示）；搜索浮窗。
- ✅ 验收：向妈妈的档案提问，回答准确引用妈妈的资料；用爸爸的档案提同样问题，绝不引用妈妈的资料（**隔离端到端验证**）；无资料时仍能对话并明确提示"未参考个人资料"。

**M4 · 打磨与加固**
- 解析失败重试、partial 处理。
- facts 表趋势查询。
- 空状态引导、错误提示、加载态。
- 越界断言日志告警、AI Gateway 成本看板接入。
- ✅ 验收：完整用户旅程无卡点，隔离断言零串档。

**M0–M3 是打通流程的最小闭环**；M4 从"能用"到"好用"。

### 9.5 测试策略

| 层 | 工具 | 时机 |
|---|---|---|
| 单元 / 集成 / **隔离专项** | Vitest + Miniflare | **CI 必过，M1 起就有** |
| 里程碑现场验收 + 调试 | chrome-devtools（会话中操作） | 每个里程碑结束、遇 bug 时 |
| 自动化 E2E 回归 | Playwright（可选） | 上线后需要 CI 自动回归时再加 |

- **隔离专项测试**单列：每次 CI 跑"成员 A 提问绝不返回成员 B 数据"的断言，作为不可回退的红线。主力在 API 层直接断言，比 E2E 快、进 CI、覆盖所有分支。
- chrome-devtools 负责"现场看对不对"与调试；用户手头有此工具，MVP 阶段不需要 Playwright。

**隔离专项测试须覆盖的红线用例**（M1 起进 CI）：
1. 成员 A 的文档/会话/facts 检索，绝不返回成员 B 的任何数据。
2. 跨成员访问特定资源（`GET /members/B/documents/{A的docId}`）返回 404。
3. 从 body/query 传入伪造 memberId 不生效（只认 URL 经中间件校验的值）。
4. `CrossMemberLeakError` 在检索层被触发时，请求失败而非降级返回污染结果。
5. 删除成员后，其 R2 原件、Vectorize 向量、D1 记录全部级联清除。

---

## 10. 关键设计决策记录

| 决策 | 选择 | 理由 |
|---|---|---|
| 隔离冲突时的行为 | 宁可报错，不返回污染答案 | 医疗场景串档风险 > 一次错误提示 |
| memberId 来源 | 仅从 URL 经中间件校验后取，禁读 body/query | 消除越权入口 |
| 资源级访问控制 | docId/convId 端点叠加 requireDocumentAccess / requireConversationAccess | 防跨成员访问特定资源 |
| 患者姓名校验 | MVP 不做，用户主动把关，资料一律参与检索 | 用户明确要求，降低 MVP 复杂度 |
| 结构化 Schema | 三层（公共信封 / 类型 payload / facts 兜底）+ 全文兜底 | 兼容任意文档类型，信息不丢 |
| 解析 | 两阶段（vision 转录 + text 结构化） | prompt 不臃肿、成本低、优雅降级 |
| PDF | 优先本地文本层，扫描件才走 vision | 省大部分 vision 成本 |
| 解析失败 | 文件仍可见可下载，不参与检索，可重试 | 一次失败不等于丢文件 |
| 模型接入 | OpenAI 兼容协议 + AI Gateway 统一出口 | 换 provider 零代码，成本可见 |
| 认证 | 自建 email/password + JWT Cookie | MVP 最简，预留第三方/OTP |
| E2E | chrome-devtools 现场验收，Playwright 后期可选 | 用户手头工具，隔离红线由 Vitest 守住 |

---

## 11. 风险与开放问题

| 风险 | 缓解 |
|---|---|
| 模型 OCR 医疗数值出错（如漏小数点） | content_md 忠实转录 + 引用溯源让用户可核对原件；facts 保留 source_quote |
| Vectorize metadata filter 失效导致串档 | D1 二次过滤 + 运行时断言双保险 |
| 大 PDF 解析超时 | 单文档单消息 + 并发控制 + 死信队列 + 可重试 |
| 免责与合规 | 全程免责声明，急症优先提示就医；非诊断定位 |
| 词典覆盖不足影响趋势对齐 | 未命中保留原名仍可检索；词典持续扩充 |

**开放问题（实施前需用户提供）**：
1. 具体模型 provider、CHAT/VISION/EMBED 模型名、BASE_URL、API Key。
2. 前端原型稿（用于细化第 8 节布局与交互）。
3. 自定义域名（用于同域部署 Pages + Workers）。
