# Workers Free 图片解析与超时恢复 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. 按用户约束只在主工作区由当前助手执行，不使用子代理/worktree，不自动提交。

**Goal:** 减少图片解析 CPU，提供过期 processing 安全重解析，并恢复指定四份原件。

**Architecture:** R2 短时签名 URL → 既有视觉模型；D1 记录 parse_started_at，20 分钟阈值与 CAS 允许显式重解析。先验证兼容性，再实施，再做 Free 单份门禁。

**Tech Stack:** 现有 Hono / Workers / D1 / R2 / Vectorize / React / Vitest。

**Spec:** ../specs/2026-11-02-free-parse-recovery-design.md（用户已批准，本文件仅固化执行顺序）

## Global Constraints

- Workers Free，不升级；单对象 GET 签名 600 秒；过期恢复阈值 20 分钟。
- 不削弱成员隔离、原件大小/哈希校验、严格 JSON/Zod，不改重试预算或并发数。
- 不记录签名 URL、原件或模型响应；旧 NULL 时间不按创建时间猜测。
- 迁移先于部署；只恢复规格列出的四份，不自动 commit/push。

## Review Focus

- URL 可达不代表模型读图成功：Task 0 必须核对转录与原件。
- 脏 R2 key 不能获签名权限：Task 1 在签名前拒绝与可信路径不符的 key。
- 旧任务可能仍存活：Task 2 用实际 claim 时间和 20 分钟阈值，不提前抢占。
- reparse SELECT 后可能有并发新 claim：Task 2 必须在 UPDATE 再核时间与三重作用域。
- Queue send 失败不能留下假的活跃任务：Task 2 将过期恢复失败置可重试 failed，并限定新 generation。

### Task 0: 一次受控签名 URL 兼容性验证

**Files:** 只用临时诊断脚本；复用 storage.ts 的 presignGet、prompts/transcribe.ts、共享 transcribeResultSchema。

- [x] 检查凭证存在且非占位；校验目标归属、R2 key、大小/hash，签单对象 GET。
- [x] 对 IMG_2592 做一次现有 provider/model 的 URL 图像请求，严格解析、核对与原件对应。
- [x] 只记录安全结果与计数；失败停止 Task 1–4，不重置数据库、不自动换路线。

### Task 1: 图片 URL 输入与 Queue 接线

**Files:** services/llm/types.ts、openai-compatible.ts、services/parser.ts、queue.ts 及 llm/parser/queue 对应测试。

**Interfaces:** VisionInput = `{ prompt: string } & ({ bytes: ArrayBuffer; mimeType: string; url?: never } | { url: string; bytes?: never; mimeType?: never })`；ParseInput 增加 imageUrl?；QueueDeps 注入 `getImageUrl?: (key: string) => Promise<string>`，生产装配必须提供。

- [x] RED：URL 路径的请求 image_url.url 等于给定 HTTPS URL，response_format=json_object，无 data URL、不调用 btoa；非法协议失败且不泄露 URL。旧 bytes 路径用例保留。
- [x] RED：parser 重试仍使用 URL 和原修正纪律；Queue 校验失败不签名不调用模型，脏 key 被拒，正常路径签名后走 URL。
- [x] 实现最小分支；生产 getImageUrl 调用 presignGet；保留原件读体及 hash 校验。
- [x] GREEN：`pnpm --filter @medory/api test test/services/llm.test.ts test/services/parser.test.ts test/queue.test.ts`。

### Task 2: 服务端过期重解析

**Files:** migrations/0005_parse_started_at.sql、services/parse-recovery.ts、queue.ts、routes/documents.ts、packages/shared/src/document.ts，以及 migrations/queue/documents/isolation 测试。

**Interfaces:** `PARSE_RECOVERY_TIMEOUT_MS = 20 * 60 * 1000`；`canReparseDocument(row: { parse_status; parse_started_at; deletion_requested }, now: number): boolean`；DocumentDetail.reparse_allowed?: boolean。

- [x] RED：20 分钟内 processing 拒绝，恰好到阈值允许，NULL/未来时间拒绝；删除中拒绝。
- [x] RED：过期 reparse 只入队一次、generation++、claimed=0、开始时间更新；并发 claim/reparse、跨作用域、队列失败、旧 generation 不覆盖新状态。
- [x] 实现迁移及生命周期；complete/reparse 入队写时间，claim 重写实际时间，终态清空。
- [x] reparse 用 UPDATE 原子复核状态/时间/身份；过期恢复的队列失败置 failed/QUEUE_SEND_FAILED，其余沿用原终态回退，并限定新 generation。
- [x] 详情计算许可；GET 不负责隐式改写过期任务状态。
- [x] GREEN：相关 API 测试与 `pnpm --filter @medory/api test test/isolation.test.ts`，不弱化原红线。

### Task 3: 恢复按钮与手册

**Files:** DocumentPreviewDialog.tsx / .test.tsx、docs/medory-agent-api.md。

- [x] RED：processing + 服务端许可 true → 可点并提交当前 docId；许可 false/缺省仍禁用；三个旧终态行为不变。
- [x] 实现 `detail?.reparse_allowed ?? 旧终态判据`，过期提示为“解析已超时，可重新解析”，不改 EditableMeta 配色。
- [x] 更新 agent 手册字段、时间条件、409 竞态与 legacy 边界。
- [x] GREEN：对应 web 测试，随后 `pnpm run verify && pnpm build:web`。

### Task 4: 上线与指定四份恢复

- [x] 审核工作区；显式迁移远程 D1，构建并部署；核对部署列表、health 和新版本。
- [x] 核对四份快照/原件与至少 20 分钟观测间隔；管理员 CAS 定向解除 legacy 遗留认领，逐行检查 changes。
- [x] 先仅恢复 IMG_2592，查实际终态、正文/结构化/索引；如需 CPU 详情，请用户提供调用日志。
- [x] 首份达标后逐一恢复另外三份；再次 CPU 超限停止，不反复重放。
- [x] 更新本批 SDD 账本和功能优化账本，报告完成与未完成部分；不自动提交。
