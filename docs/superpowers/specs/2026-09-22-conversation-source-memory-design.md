# 会话来源记忆（Conversation Source Memory）设计

> 状态：设计稿，待用户评审。**不属于已启动的里程碑**——它修的是 M3 会话链路的一处实现缺口
> （历史轮次的引用来源在入库前被丢弃，导致下一轮无法延续上一轮已溯源的结论），
> 定位为独立的缺陷修复批次，不并入 M4，也不以本 spec 的存在推断 M4 已启动。

## 1. 问题

用户实测：上一轮通过引用资料得出了带出处的结论（如「hs-CRP 69.87 偏高」，引用卡指向具体化验单片段），
下一轮换个问法追问同一件事时，模型却回答「当前资料片段只显示检查项目名称，没有具体数值」——
**推翻了上一轮自己已经溯源过的结论**。

### 1.1 根因（已通过读码定位，非推测）

不是模型健忘，也不是向量库出错。向量检索每轮都用当前问题重新 embedding + 查库，忠实返回了本轮
最相关片段；模型在本轮拿到的材料范围内说的是实话。问题在**上下文组装把历史轮次的来源丢弃了**：

- [routes/chat.ts](../../../apps/api/src/routes/chat.ts) 读历史的 SQL（`runChatTurn` 的步骤 ①）
  **不 SELECT `citations` 列**，构造 `Message` 时硬编码 `citations: []`。
- 助手回答入库时（步骤 ⑥），`parseCitationMarkers` 已把 `<cite id="..."/>` 标记从 `content` 里
  **剥离**（[services/citations.ts](../../../apps/api/src/services/citations.ts)），引用信息搬进了独立的
  `citations` 数组列。因此 `messages.content` 里连标记都不剩。
- 下一轮 `buildChatPrompt`（[services/chat-context.ts](../../../apps/api/src/services/chat-context.ts)）
  把历史消息作为纯文本 `role`+`content` 追加，**没有任何来源标识**。

于是模型看到两份地位不对等的材料：本轮检索片段在 system prompt 的【资料片段】里、带 chunkId、
被明确授权可引用；上一轮那段结论只是 history 里一段没有出处的对话文本。当两者看起来矛盾时，
模型没有任何理由维护前一个自己的说法——prompt 里连「延续先前已得出的结论」这样的约束都没有。

叠加因素：命中漂移。同一份文档被切成多个 `${documentId}:${seq}` chunk，上一轮命中「数值明细」块、
下一轮换问法后 embedding 命中了「报告抬头/项目列表」块（只有项目名没有数值），或者旧结论依据的片段
掉出了本轮 topK=8。两种情况下，模型手上都没有能支撑旧结论的材料。

### 1.2 关键事实：修复所需数据已在库里

`messages.citations` 列从 M3（`0004` 迁移）起就在写入完整的 `Citation`
（[packages/shared/src/conversation.ts](../../../packages/shared/src/conversation.ts) 的 `citationSchema`：
`doc_id` / `chunk_id` / `doc_name` / `doc_date` / `quote` / `char_start` / `char_end`），**只是读取侧从没碰过**。
所以这是实现缺口，不是数据缺失——**无需 schema 变更、无需 D1 迁移**。

注意：Citation 只存 `quote` 片段，不存整块 chunk 全文。要让模型继续引用历史 chunk，须用 `chunk_id`
回查 `chunks` 表取全文（见 §3.3）。

## 2. 目标与非目标

### 2.1 目标

1. 下一轮 prompt 能让模型看到「上一轮结论出自哪些 chunk、这些 chunk 现在仍属于当前成员且仍存在」，
   从而**不无依据地推翻先前已溯源的结论**；本轮资料未覆盖时，应说明「需回看原报告」而非宣称其不存在。
2. 模型可**继续合法引用**这些历史来源（沿用现有 `<cite id="chunkId"/>` 语法与白名单校验），
   引用卡片正常跳转。
3. 被引用过的来源**突破 10 轮历史窗口**：整个会话引用过的 chunk 取并集单独保留，即使原消息已滑出
   模型上下文窗口，其来源仍进入下一轮 prompt。
4. 隔离不退让：历史来源同样过成员归属复核，**宁可报错不可串档**。旧的 `messages.citations` 快照
   **不可信**（写入时校验过不代表现在仍成立），读取时必须按当前成员 + user 重新验证。

### 2.2 非目标（本批次明确不做）

- 检索侧增强（把历史关键词/实体纳入 embedding 或补充查询，即上轮讨论的 C 方案）。先只做来源记忆（B），
  上线后观察是否仍有「该命中的 chunk 没命中」的残留问题，需要时再单独立项。
- 会话级结构化「已确认事实」子系统（上轮讨论的方案 3）。
- 任何 schema / 迁移变更。
- reparse 导致 char 偏移失效的彻底解决（见 §7 已知局限，沿用前端既有降级）。

## 3. 设计

### 3.1 数据流总览

```
runChatTurn:
  ① 读历史（现改为 SELECT citations 列，反序列化 + 全有全无校验）
  ①b 收集会话级「已引用 chunk_id 并集」（跨全部 assistant 历史，去重）
  ①c 按并集回查 chunks 表取全文 + 成员归属复核 → 历史来源集 HistSources
  ② user 行落库（不变）
  ③ retrieve() 本轮检索（不变）
     buildChatPrompt 现额外接收 HistSources：
       - 注入新的【此前引用的资料】section（全文）
       - 把 HistSources 并入本轮 sources 白名单（去重，本轮命中优先）
       - prompt 增加一致性条款（见 §3.5）
  ④–⑦ 不变（流式 / 引用解析 / finalize / 自动标题）
```

`①b`/`①c` 是新增；其余步骤的次序与 fail-closed 语义保持不变。

### 3.2 历史读取：SELECT citations 并反序列化（chat.ts）

`runChatTurn` 步骤 ① 的 SQL 增列：

```sql
SELECT id, conversation_id, member_id, role, content, citations, created_at
FROM messages WHERE conversation_id = ? AND member_id = ?
ORDER BY created_at, id
```

构造 `Message` 时把 `citations` 从 JSON string 反序列化，并做**全有全无校验**（与
「会话与检索的不变式」里 citations 读取侧一致）：`JSON.parse` 后逐元素过 `citationSchema`，
**任一元素不过 → 该消息 citations 退回 `[]`**（不抛错、不阻断本轮）。理由：历史里可能有 M3 早期
或异常写入的脏 citations，读取侧要容错，坏的当作「这条历史没有可用来源」处理，而不是让整轮问答失败。

> shared 侧需要导出一个可复用的「安全解析 citations 数组」函数（当前 `citationSchema` 已导出，
> 但全有全无的解析逻辑目前散落在读取点）。放 `packages/shared`，两端共用，`apps/api` 不得直接 import zod
> （见约束）——所以解析函数在 shared 内实现并导出成品。

### 3.3 会话级来源并集与全文回查（新增 service）

新增一个纯函数 + 一次 D1 查询的小服务（建议 `services/source-memory.ts`，与 retrieval/chat-context 平级）：

1. **收集并集**：遍历本会话**全部** assistant 历史消息（不受 `HISTORY_MESSAGE_LIMIT` 约束——
   这一步用的是 §3.2 已读进内存的完整 history，它本就是整会话），把每条 `citations[].chunk_id`
   按出现次序收进一个 `Set`，去重。该次序同时用于超上限时的淘汰判定（见下一条）。
2. **数量上限**：`SESSION_SOURCE_LIMIT = 12`（可调）。超过时丢弃**较早出现**的 chunk_id，保留较新的 12 个。
   理由：控制 token 与 D1 IN 子句规模；长会话里近期出现的引用与当前话题更相关。
   「较晚出现」按 history 的数组次序判定（history 已按 `created_at, id` 读入，次序即时间序）。
3. **全文回查 + 归属复核**：用并集 chunk_id 查 `chunks` JOIN `documents`，谓词与 `retrieveChunks`
   完全对齐——`c.member_id = ? AND d.member_id = ? AND d.user_id = ? AND d.parse_status IN (可检索状态)`，
   返回行再做逐行三方归属断言（`c.member_id`/`d.member_id` 必须等于 memberId，否则
   `throw new CrossMemberLeakError`）。**查不到的 chunk_id 静默跳过**（文档已删、已改状态、reparse 后
   seq 变化导致该 id 不存在）——缺行不是越界，越界只由「返回了归属不符的行」定义（与 retrieval.ts 同一判据）。
4. 输出 `RetrievalChunk[]` 形态的历史来源集（复用现有类型，字段来自 `chunks`+`documents` 当前真值，
   `score` 可置 0 或省略语义——它不参与相关度排序，只作为「曾引用」注入）。

> **为什么不信任 messages.citations 里的 quote/offset 直接注入**：那是写入时快照，文档可能已被 reparse
> （chunk 文本变了、char 偏移错位）或删除。全文与偏移一律以 `chunks`/`documents` 当前真值为准；
> 拿不到当前真值就等于「这个历史来源已失效」，跳过它，绝不把陈旧快照当现状喂给模型。

### 3.4 白名单合并与 prompt 注入（chat-context.ts + prompts/chat.ts）

`buildChatPrompt` 新增入参 `historicalSources: RetrievalChunk[]`（§3.3 输出）。组装时：

- **sources 白名单合并**：`buildCitationSources` 现只吃本轮 `retrieval.chunks`；改为吃
  `本轮 chunks ∪ historicalSources`，**按 chunk_id 去重、本轮命中优先**（同 id 时保留本轮的，
  因为本轮的 score 与元数据是最新检索结果）。合并后的白名单同时授权模型引用本轮片段与历史来源。
- **prompt 新增【此前引用的资料】section**（仅当 `historicalSources` 非空且过滤后仍有可引用项时渲染）：
  结构镜像现有【资料片段】，但标题与语义不同——明确告诉模型「这些是本会话此前轮次已引用、并据此
  得出过结论的资料，仍然有效」。放在【资料片段】**之后**（本轮命中优先展示，历史来源作为补充）。
  section 里每块同样以 `[chunkId] doc_name · doc_date\n全文` 形态呈现，与【资料片段】一致，模型无需区分
  两种来源的引用写法。
- **去重展示**：若某 chunk 同时在本轮命中与历史来源里，只在【资料片段】出现一次，不在两个 section 里重复。

`hasPersonalData` 判定同步放宽：**真正进入 prompt 的资料集合**（facts 分组、本轮可引用 chunks、
可引用历史来源）任一非空即为 true——本轮检索为空但会话此前引用过有效来源时，不应再走
「未检索到资料」声明（那会让模型以为整个档案空）。反向不可能发生：本轮检索 `hasPersonalData`
的定义本就是 facts/chunks 非空。无资料声明的既有措辞语义不受影响，见 §3.5。

### 3.5 prompt 一致性条款（prompts/chat.ts）

在 `answerRules` / `boundaryLines` 增加（仅当有历史来源时）：

- 「【此前引用的资料】小节里的内容是本会话先前轮次已从档案得出并溯源过的结论依据，仍然有效；
  不要因为本轮语义检索没有再次命中它们就宣称这些数据不存在或推翻先前结论。」
- 「若用户追问的细节在本轮【资料片段】与【此前引用的资料】里都没有，说明需要回看原始报告，
  而不是断言其不存在。」

这条是 fail-safe 措辞而非硬约束：模型仍可在有**新的、更可信的**资料时修正旧结论（例如上传了更新的化验单），
只是不能在「本轮没检索到」这种纯检索漂移下无依据地推翻。

### 3.6 空 cite / 零来源两层防御的兼容

现有「零可引用来源时 prompt 完全不出现 `<cite` 字样」的两层防御（`a8a3bb7`）必须保持：
`citable` 判据现变为「本轮 chunks 或历史来源合并后的白名单非空」。即只要合并白名单有任意可引用项，
就公布 cite 语法；合并后仍为空（本轮无命中且无有效历史来源）时，维持零来源分支不变。
解析侧 `parseCitationMarkers` 的 `sources.size === 0 && id 空白` 兜底分支据合并后的白名单判断，语义不变。

## 4. 隔离影响（第一性约束复核）

新增的历史来源路径是一条**新的检索路径**，必须过四道防线：

- 路由/守卫层不变（仍在 `:memberId` + `requireConversationAccess` 下）。
- §3.3 的全文回查 SQL 带全部可用谓词（`c.member_id` + `d.member_id` + `d.user_id` + 可检索状态），
  返回行逐行三方归属断言，与 `retrieveChunks` 完全对齐——**这是新增的必须补隔离用例的路径**
  （见约束「新增绕过这两条 SQL 的检索路径时必须同步补 user_id 用例」）。
- §3.2 反序列化的历史 citations 只用于**取 chunk_id**，chunk_id 本身不可信、不直接作为归属依据；
  真正的归属由 §3.3 的 SQL 谓词 + 断言把守。
- prompt 注入的历史来源全文来自 §3.3 复核过的 `chunks`/`documents` 当前真值，不来自 messages 快照。

`isolation.test.ts` 需新增红线用例：**构造 A 成员的会话，其 messages.citations 里混入一条属于 B 成员的
chunk_id**（模拟历史被污染或跨成员 id 伪造），断言 §3.3 回查时该 chunk 因 SQL 成员谓词查不到而被跳过、
**绝不进 A 的 prompt**；再构造「SQL 谓词被绕过、返回了 B 的行」的场景断言抛 `CROSS_MEMBER_LEAK`。
用例只能加强不能放宽。

## 5. 组件边界与可测性

- `services/source-memory.ts`（新）：`collectSessionChunkIds(history) → string[]`（纯函数，可单测去重/截断/顺序）
  + `loadHistoricalSources(db, memberId, userId, chunkIds) → RetrievalChunk[]`（一次 D1 + 归属断言，
  仿 `retrieveChunks` 结构）。二者分开：截断逻辑纯函数覆盖，归属复核靠 workers-pool 用例覆盖。
- `chat-context.ts`：`buildChatPrompt` 增入参 `historicalSources`，白名单合并 + section 注入。纯函数，
  可单测「合并去重本轮优先」「历史来源进白名单」「本轮命中与历史重叠只展示一次」。
- `prompts/chat.ts`：新 section 渲染 + 一致性条款。纯函数，断言文案与条件渲染。
- `routes/chat.ts`：`runChatTurn` 步骤 ① 增 SELECT citations、①b/①c 调用 source-memory、传入 buildChatPrompt。
  依赖注入不变（`ChatRouteDeps`）。

## 6. 测试计划（TDD，先红后绿）

单测（纯函数）：
- `collectSessionChunkIds`：跨全部历史去重、超 `SESSION_SOURCE_LIMIT` 丢弃较早出现的、user 消息无 citations 不计入。
- citations 安全解析：合法数组全过；任一元素坏 → 退回 `[]`；空数组正常。
- `buildChatPrompt`：历史来源进白名单可被引用；本轮命中与历史 chunk 重叠只展示一次、本轮优先；
  `hasPersonalData` 在「本轮空 + 有效历史来源非空」时为 true 且不走无资料声明；
  合并白名单为空时仍走零来源两层防御（不出现 `<cite` 字样）。
- prompt：【此前引用的资料】section 仅在有历史来源时渲染；一致性条款文案。

workers-pool 用例（真 workerd + 内存 D1）：
- `loadHistoricalSources`：脏行（member_id 不符）→ 抛 `CrossMemberLeakError`；文档删除/非可检索状态 →
  该 chunk 静默跳过、不越界；正常路径返回当前真值全文（**非** messages 快照）。
- `runChatTurn` 端到端：会话第 1 轮引用 chunk X 得结论；第 2 轮换问法本轮不命中 X，断言 prompt 仍含 X
  的【此前引用的资料】、模型可引用 X（用 FakeLLMProvider 断言注入内容）。
- `runChatTurn` + 突破窗口：构造 >10 轮历史使早期引用消息滑出 `HISTORY_MESSAGE_LIMIT`，断言其 chunk
  仍进历史来源集。

isolation.test.ts 红线（§4）：跨成员 chunk_id 污染 messages.citations 场景。

变异验证（钉住关键断言非真空）：
- 去掉 §3.3 的成员谓词 → 隔离用例转红。
- 历史来源不并入白名单 → 「历史 chunk 可引用」用例转红。
- `collectSessionChunkIds` 只取窗口内历史 → 突破窗口用例转红。
- 全文取自 messages 快照而非 chunks 当前真值 → reparse/删除场景断言转红。

## 7. 已知局限（记录在案，本批次不处理）

- **char 偏移与 reparse**：历史来源全文取 `chunks` 当前真值，但 `messages.citations` 里存的 `char_start/end`
  是写入时快照。若文档 reparse 后 chunk 文本变化，引用卡跳转的高亮偏移可能错位——前端既有降级
  「无法定位原文片段 → 回退显示 quote」已覆盖此情形，本批次不额外处理。
- **token 膨胀**：`SESSION_SOURCE_LIMIT=12` 个历史 chunk 全文 + 本轮 topK=8，长会话 prompt 会更大。
  上限是唯一闸门；若线上 token 压力明显，先调小上限，而非改回窗口内截断。
- **检索漂移未根治**：本批次让模型「记得」历史来源，但不改变检索命中什么。若某类问法系统性地检索不到
  该命中的片段，仍需 C 方案（检索侧增强）——留待 B 上线后按线上表现决定是否立项。

## 8. 部署与迁移

- **无 D1 迁移**（`messages.citations` 列已存在且已在写）。
- 纯代码变更，走既有手动部署：`pnpm build:web`（若涉及前端，本批次预计不涉及）+
  `cd apps/api && npx wrangler deploy`。部署前 `git status --short` 确认工作区干净。
- 旧会话天然兼容：历史 citations 早已按完整 schema 写入，读取侧新逻辑直接可用；M3 早期若有脏 citations，
  §3.2 的全有全无校验兜底为 `[]`（该消息无历史来源，不影响本轮）。
