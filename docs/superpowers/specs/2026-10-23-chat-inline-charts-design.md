# 会话内图表渲染（chat inline charts）设计

- 日期：2026-10-23
- 状态：方案已获用户确认（方案 A；图表类型集合 = 折线 / 柱状（含横向）/ 饼图）
- 背景：用户在会话中要求「绘制医院费用趋势」，模型没有可用的图表输出协议，按通用习惯返回了澄清问题 + Python/matplotlib 代码。根因是 prompt 层没有给模型图表语法、渲染层没有图表组件，不是模型能力问题。

## 1. 目标与非目标

**目标**

- 模型在回答中按结构化 JSON 图表规格输出图表，前端在消息气泡内直接渲染。
- 覆盖三类（+ 一个变体）：`line`（时间趋势——化验指标、费用趋势的主力）、`bar`（对比；`horizontal: true` 横向变体，适合机构名等长标签）、`pie`（构成占比）。
- 图表数值与所引档案资料严格一致；流式期间不向用户摊开原始 JSON。
- 不引入数据库迁移、不改动 SSE 事件协议、不改动 `messages` 表与 message 契约。

**非目标**

- 不支持 scatter / radar / 面积图等（schema 的 discriminated union 留扩展位，加类型是后续增量）。
- 不做深色模式（产品无 dark mode）。
- 不做服务端图表校验、抽取或独立存储（见「被否决的方案 B」）。
- 不做图表导出/下载。

## 2. 架构决策：方案 A——fence 内嵌、前端解析渲染

模型在正文中输出 ```` ```medory-chart ```` fenced code block，块体是一段 JSON 图表规格。前端在 Markdown 渲染前把正文按 fence 切分成「文本段 / 图表段」，文本段照旧走 react-markdown，图表段经 zod 校验后交给图表组件渲染；非法内容透明降级为普通代码块。

**为什么不是方案 B（服务端抽取 + `messages.charts` 新列 + 占位符）**：图表是纯展示层产物——数值本来就来自模型正文，不像 citations 有「出处必须服务端把关归属」的安全属性，为它引入 migration、message 契约变更、SSE payload 变更与历史组装改写，收益配不上复杂度。方案 A 与本仓既有哲学同构：cite 标记负责安全（服务端 fail-closed），展示协议负责好看（前端宽容降级）。后端唯一的实质改动是**别让图表 JSON 误伤 cite 探针**（§5.2）。

**已知取舍**（用户已接受）：

- `messages.content` 里存着图表 JSON，复制整条回答会带上 JSON。
- 历史回灌给模型时图表 JSON 原样可见——这反而让「把上图改成柱状」这类追问有据可依；token 成本受 schema 上限约束（最坏约 100 点 × 5 系列，实际远小）。

## 3. 图表协议规范

### 3.1 fence 语法

- 语言标签固定为 `medory-chart`，行首开 fence、行首 ``` 关 fence，与 Markdown fenced code 语法一致。
- 块体是一段 JSON（允许首尾空白），解析后必须过 `chartSpecSchema`。
- 模型单次回答最多 3 个图表（prompt 约束，schema 不强制；渲染器对任意数量都能处理）。

### 3.2 schema（`packages/shared/src/chart.ts`，经 `src/index.ts` barrel 导出）

discriminated union on `type`，三个成员：

```ts
// 公共约束
title: 1–50 字符；类别标签 1–100 字符；系列名 1–50 字符
categories: 2–100 个；series: 1–5 个；每条 series.data 长度必须 === categories.length（refine）
series.data 元素: number | null —— null 表示该点位缺数据（缺检/无记录），折线在该处断开，不插值
zod 默认剥未知字段：模型多写字段不致解析失败

// line
{ type: "line", title, xLabel?, yLabel?, categories, series }

// bar（horizontal 默认 false）
{ type: "bar", title, horizontal?, xLabel?, yLabel?, categories, series }

// pie
{ type: "pie", title, unit?, data: [{ name, value }] }   // 2–5 个扇区，value >= 0
```

数值经 `JSON.parse` 产生，天然 finite；不需要额外 finite 校验。

### 3.3 上限的依据

- **series ≤ 5、pie ≤ 5 扇区**：分类色板 5 色（§6.2）本会话经 dataviz 校验器全项通过；类别身份不靠超出色板的第 6 色编码。
- **categories ≤ 100**：会话内可读性上限，同时约束历史回灌 token。
- prompt 引导（非硬约束）：涉及 ≥3 条数值记录才画图、优先 ≤3 个系列。

## 4. 共享层：切分器与协议常量（单一事实来源）

fence 协议的解析逻辑 api（掩码 cite 解析）与 web（渲染切分）都要用，收敛在 `packages/shared/src/chart.ts`：

```ts
export type ChartSegment =
  | { kind: "text"; text: string }
  | { kind: "chart"; raw: string; closed: boolean };

export function splitChartSegments(text: string): ChartSegment[];
```

语义：

- 识别**行首**的 ``` `medory-chart` ``` 开 fence 与行首 ``` 关 fence；非行首的出现（模型把它写进句子中间）不算 fence，保持为普通文本。
- 尾部未闭合的开 fence（流式截断）产出 `{ kind: "chart", closed: false }`，其后内容归入该段——与 web `citeMarkers.ts` 的 `TRAILING_PARTIAL_CITE` 同一套截尾纪律。
- **往返不变式**：对合法切分结果按序拼接（text 段原文 + chart 段原 fence 重建），必须逐字节还原输入。api 侧落库依赖它保证图表块 verbatim 存回 `content`。往返用例必须钉住。
- 纯函数、每次调用新建 RegExp 实例（带 g 的正则 `lastIndex` 是可变状态，与本仓既有约定一致）。

## 5. API 层改动（最小面）

### 5.1 prompt 协议（`prompts/chat.ts`）

- `answerRules` 增补图表协议条款（**随 `hasPersonalData` 条件化**，与 cite 语法公布同思路）：
  - 涉及同一指标 ≥3 条数值记录、适合展示趋势/对比/构成时，优先输出 ` ```medory-chart ` 块，附最小可用示例；
  - **图表中每个数值必须与【成员画像】【结构化指标】【资料片段】【此前引用的资料】完全一致：禁止编造、外推、平滑、或四舍五入到资料中不存在的精度；资料里没有的点不画**；
  - 图表 JSON 内不得出现 cite 标记，引用写在图表前后的正文里；
  - 数据点不足 3 个改用文字或 Markdown 表格；单次回答最多 3 个图表。
- `noPersonalDataSection` 增补一行：未参考个人档案时**不要输出图表**（无资料即无一致数值来源，杜绝凭通用知识画图）。
- `chat-context.test.ts` / prompts 相关断言同步：有资料时 system prompt 含 `medory-chart` 协议；无资料时含禁图条款。

### 5.2 cite 解析的图表掩码（`services/citations.ts` 新增 `parseAnswerWithCharts`）

现有 `parseCitationMarkers` 的近似标记探针 `CITE_LOOKALIKE_PATTERN` 会命中图表 JSON 里意外出现的 `<cite` 样文本（zod 的 string 字段不限制内容），把整轮回答误伤成 `CITATION_NOT_ALLOWED`。新增编排函数：

```
parseAnswerWithCharts(text, sources):
  segments = splitChartSegments(text)
  对每个 text 段运行现有 parseCitationMarkers（同一 sources，同一 fail-closed 语义）
  引用去重以整篇为单位：跨图表前后同一 chunk 只计一次、按首次出现序合并
  chart 段原样保留（依赖 §4 往返不变式）
  返回 { content, citations }
```

`routes/chat.ts` 的 `runChatTurn` 落库前从 `parseCitationMarkers` 换用它；**api 不校验图表 JSON**——图表非法属展示降级（前端回退代码块），不值得为它打翻整轮回答。

### 5.3 自动标题摘录（`buildTitlePrompt`）

回答摘录先经 `splitChartSegments` 只保留文本段（`\n\n` 连接），避免 400 字摘要被图表 JSON 吃满。

### 5.4 明确不动的东西

SSE 事件协议、`messages` 表、migrations、`messageSchema`、隔离防线。无任何新增数据访问路径，`isolation.test.ts` 不需要新用例；但 `runChatTurn` 有改动，全套 `pnpm run verify` 必须跑（既有工作流要求）。

## 6. 前端层设计

### 6.1 MessageBubble 集成（`features/chat/`）

渲染流从「strip cite → 单次 ReactMarkdown」变为：

```
splitChartSegments(content)
  → text 段: stripCiteMarkers(段文本, { streaming }) → ReactMarkdown（现有全部约束不动：无 rehype-raw、img 降级）
  → chart 段: <ChartCard raw closed streaming />
```

切分在 cite 剥离**之前**：图表 JSON 不该过 cite 正则（JSON 字符串值里的合法内容会被误剥、破坏 JSON）。Python/`json` 等其他 fence 不受影响，照旧渲染为代码块。

### 6.2 ChartCard 状态机（`ChartCard.tsx`，新文件）

```
JSON.parse + chartSpecSchema.safeParse(raw)
  ├─ 通过 → <Suspense fallback={固定高度骨架}><LazyChart spec /></Suspense>
  ├─ 失败 & streaming（本地流式草稿）→ 「图表生成中…」占位（data-testid）
  └─ 失败 & 服务端定稿 → 透明降级为普通代码块（pre/code 原样展示 raw）
```

- 占位与降级的分支依据 `MessageBubble` 的 `streaming` prop（与服务端定稿区分，同 cite 截尾纪律）。
- 每个图带 `role="img"` + `aria-label={title}`，以及「以表格查看」切换——从已校验 spec 直接生成 HTML 表（line/bar：categories 为行、各系列为列；pie：名称/数值两列），顺手满足无障碍的数据表出口。
- 图表卡片视觉：`bg-card` + 细边框 + `rounded-card` + `shadow-soft`，复用既有 token，不新增 Tailwind 颜色。

### 6.3 ChartRender（`ChartRender.tsx`，新文件，`React.lazy` 动态导入）

- **图表库：recharts ^3**（React 18 兼容；实现时锁定小版本）。`React.lazy` 按需加载——沿 heic2any / pdfjs 先例，无图表的会话不为首屏背图表库体积（约 60KB gzip 级）。Suspense fallback 用固定高度（280px）骨架，避免 chunk 加载时布局跳动。
- **系列色板（数据编码色，组件常量，不进 tailwind.config）**：`#008A54 / #2563EB / #D97706 / #7C3AED / #0891B2`，固定顺序、不循环。**品牌绿 `#006241` 彩度不足（OKLab chroma 0.097 < 0.1 下限，数据标记读起来发灰），1 号系列用同色相提亮的 `#008A54`**——UI token 体系不动，这是图表的数据色，二者职责不同。本会话经 dataviz 校验器在白色表面上全项通过（亮度带、彩度下限、邻对 CVD 分离 ΔE 25.7/15.0、普通视觉下限 24.5、对表面对比度 ≥3:1），证据记录于本 spec 评审过程。
- 标记规格（dataviz 规范）：折线 `strokeWidth 2`、数据点 `r=4`（≥8px）、`connectNulls={false}`；柱端 4px 圆角（横向时圆角方向随轴交换）；网格线极淡虚线；≥2 系列必有图例；轴/图例文字用 `ink-soft` 色值（文字永远不穿系列色，身份由色块承载）；tooltip 跟随。饼图以图例 + tooltip 百分比承载身份。
- 高度固定 280px（ResponsiveContainer 需要显式高度）；横向柱状用 `layout="vertical"`。

### 6.4 流式体验

token 原样转发（SSE 不动）：fence 未闭合期间，切分器把尾部归为 `closed: false` 的 chart 段 → ChartCard 显示「图表生成中…」；fence 闭合且 JSON 完整的瞬间即刻渲染成图，不必等回合结束。用户全程看不到原始 JSON（除非最终校验失败走降级）。

## 7. 安全与隔离影响

- **不渲染任何模型控制的 HTML/图片**：Recharts 经 React 产出 SVG，图表数据经 zod 剥未知字段、字符串长度全部有上限；`SafeImage` 降级与「无 rehype-raw」约束不受影响（图表不是 markdown img，是受控 React 组件树）。
- **无新增数据访问**：图表数值来自模型正文；不新增 SQL、不新增绑定、不碰成员隔离四道防线。
- **fail-closed 语义不放松**：cite 解析仍逐段全量校验，任何违规照抛 `CITATION_NOT_ALLOWED`；掩码只是让图表块不参与 cite 探针（它们本来就不是 cite 语法的作用域）。
- **prompt 注入面**：图表协议条款与既有「只依据检索资料作答」同源，新增的「数值必须与资料一致」是收紧不是放宽。

## 8. 测试计划

**shared（`chart.test.ts`）**

- schema：三类合法样例通过；series 长度 ≠ categories 长度拒绝；>5 系列 / >100 点 / pie >5 扇区 / 空 title 拒绝；null 数据点通过；未知字段被剥。
- 切分器：闭合 fence 切分与顺序；尾部未闭合 fence → `closed: false`；非行首 ` ```medory-chart ` 不算 fence；多图表混合文本；**往返逐字节还原**。

**api**

- prompts/chat-context：有资料含 `medory-chart` 协议、无资料含禁图条款（两方向断言）。
- citations：含 `<cite` 样文本的图表块不触发 `CITATION_NOT_ALLOWED`，图表前后的真 cite 照常解析、跨图表去重；往返后 `content` 中图表块 verbatim。
- `buildTitlePrompt`：摘录不含图表 JSON。
- 既有用例不放宽；`pnpm run verify` 全绿（api 侧用例名只用 ASCII）。

**web**

- `ChartCard.test.tsx`：合法 line/bar/pie 渲染（jsdom 需 `vi.stubGlobal("ResizeObserver", …)` 桩，Recharts 依赖它；本仓无全局 setupFiles，桩写在测试文件内）；定稿态非法 JSON → 代码块降级；流式态非法/不完整 → 占位；「以表格查看」产出表格。
- `MessageBubble.test.tsx`：图文混排顺序正确；文本段 cite 剥离不回归；python fence 照旧；`SafeImage` 用例不动。

## 9. 部署与依赖

- 无迁移、无 wrangler 改动。shared + api + web 三端都变：部署走既有手动序（`pnpm build:web` → `cd apps/api && npx wrangler deploy`）。
- 新依赖只有 `recharts`（纯 ESM、无安装期构建脚本，预期不需要动 `pnpm-workspace.yaml` 的 `allowBuilds`；实现时若 CI 报 `ERR_PNPM_IGNORED_BUILDS` 再登记）。
- 模型侧验证沿既有纪律：换的判据不是请求 200，而是线上实测「带引用 + 带图表」的回答（CLAUDE.md 模型层教训）。

## 10. 风险与开放问题

- **recharts 与 jsdom**：ResizeObserver 缺失是已知问题，测试内打桩解决；真机视觉（tooltip、图例、断线）需 chrome-devtools 或用户手动核对。
- **模型遵从性**：模型可能用 ```json 而非 `medory-chart`、或在 JSON 里夹注释——都落进「降级为代码块」，不炸不串；prompt 条款尽量压实，上线后按实际回答迭代协议文案。
- **图表 JSON 内含恶意 markdown/URL**：zod 只产出受控字段，渲染层不产出 a/img，无外发请求面（与 `SafeImage` 同立场的防线延续）。
