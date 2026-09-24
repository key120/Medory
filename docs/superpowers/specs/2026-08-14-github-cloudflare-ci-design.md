# Medory GitHub 同步与 Cloudflare 自动部署设计

**日期：** 2026-08-14
**状态：** 已获用户批准
**范围：** 将当前完整代码首次同步到 GitHub，并通过 GitHub Actions 在 `main` 验证成功后自动部署现有 Cloudflare Worker

## 1. 目标

1. 将本地主分支和完整提交历史安全同步到 `https://github.com/key120/Medory.git`。
2. 本地、GitHub、CI 与发布流程统一使用 `main`。
3. 每次 `main` 推送必须先通过全量 typecheck、API/Web tests 和 production build，再部署 Cloudflare。
4. 继续使用现有 `medory-api` Worker、D1 `medory` 与 Workers Static Assets 单 Worker 同域架构。
5. Secret、生成产物和本地开发数据不得进入 GitHub。
6. D1 migration 保留人工确认，不随普通代码推送自动执行。

## 2. 当前状态与处理原则

- 本地分支名为 `master`，GitHub 只有 `main`。
- 远程 `main` 当前只有一个初始提交和一行 `README.md`。
- 本地比远程多完整项目历史；远程初始提交不在本地历史中。
- 仓库中已有 GitHub Actions deploy job 的两笔本地提交，工作区又把 deploy job 删除。最终采用方案 B，因此保留 deploy job，但将其修正为本设计的正式版本；不采用 Cloudflare Dashboard Git integration。
- 首次同步不能使用未经审查的强制覆盖。先合并远程初始提交，保留并完善 `README.md`，再正常推送。

## 3. 发布架构

```text
pull request
  -> GitHub Actions build-test
     -> pnpm install --frozen-lockfile
     -> pnpm run verify
     -> pnpm build:web
     -> 不部署

push main
  -> GitHub Actions build-test
     -> 所有验证通过
        -> deploy job
           -> pnpm install --frozen-lockfile
           -> pnpm build:web
           -> cloudflare/wrangler-action 执行 deploy
           -> 请求生产 /api/health
```

`deploy` 使用 `needs: build-test`，所以测试、类型检查或构建失败时不会更新生产 Worker。

## 4. 分支与 GitHub 策略

### 4.1 统一分支名

- 本地 `master` 重命名为 `main`。
- `.github/workflows/ci.yml` 的 push 分支同步改为 `main`。
- `CLAUDE.md` 中默认分支相关描述同步为 `main`。
- 首次正常推送后设置本地 `main` 跟踪 `origin/main`。

### 4.2 远程初始 README

- 拉取并合并远程 `main` 的初始提交，允许 unrelated histories 仅用于此次首次收敛。
- 保留远程 `README.md`，扩充为 Medory 项目概览、架构、开发命令、验证、部署与 Secret 边界说明。
- 合并冲突只按文件逐项解决，不使用 force-push 跳过远程历史。

### 4.3 分支保护

用户在 GitHub 仓库 Rulesets 或 Branch protection 中为 `main` 配置：

- 合并前要求 `build-test` 成功。
- 禁止 force push。
- 推荐通过 pull request 合并日常功能。

个人直接 push `main` 仍会触发验证后部署，但长期开发推荐通过 PR 使用 required checks。

## 5. GitHub Actions 设计

### 5.1 CI job

`build-test` 同时用于 push 和 pull request：

- Ubuntu runner。
- Node.js 20。
- pnpm 11.21.0。
- `pnpm install --frozen-lockfile`。
- `pnpm run verify`：全 workspace typecheck + API/Web tests。
- `pnpm build:web`：验证 production SPA build。

### 5.2 Deploy job

`deploy` 仅在 `push` 到 `refs/heads/main` 时运行：

- `needs: build-test`。
- 与 CI 相同的 Node/pnpm/frozen install。
- 再次执行 `pnpm build:web`，保证 deploy runner 内存在 `apps/web/dist`。
- 使用 `cloudflare/wrangler-action@v3`。
- `workingDirectory: apps/api`。
- `command: deploy`。
- 凭证来自 GitHub Actions Secrets：
  - `CLOUDFLARE_API_TOKEN`
  - `CLOUDFLARE_ACCOUNT_ID`

### 5.3 并发与部署顺序

workflow 增加生产部署并发控制，避免快速连续推送产生旧版本晚于新版本完成的覆盖：

- production deploy 使用固定 concurrency group。
- 不取消已经开始的生产部署；后续部署排队执行。

### 5.4 部署后 smoke check

Wrangler 部署成功后请求生产 URL 的 `/api/health`：

- HTTP 非 2xx 时 job 失败。
- 响应必须包含 `status: "ok"`。
- smoke check 不创建或修改用户数据。

生产 URL 使用仓库变量 `CLOUDFLARE_WORKER_URL`，避免把域名硬编码进 workflow；当前可设置为 `https://medory-api.yaobowen120.workers.dev`。

## 6. Cloudflare 权限与 Secret

### 6.1 API Token

用户在 Cloudflare 创建专用于 GitHub Actions 的最小权限 API Token：

- 仅允许目标账号的 Workers Scripts 编辑。
- 如 Wrangler 部署现有 D1 binding 需要读取资源配置，则加入必要的 D1 读取权限；不授予数据库写入或 migration 权限。
- 不使用 Global API Key。

Token 值只写入 GitHub Actions Secret，不进入仓库、workflow 明文或本地文档。

### 6.2 JWT_SECRET

- `JWT_SECRET` 继续保存在现有 `medory-api` Worker Secret 中。
- GitHub Actions 不读取、不重写该 Secret。
- 正常 `wrangler deploy` 不应删除现有 Worker Secret。
- 本地开发继续使用被忽略的 `apps/api/.dev.vars`。

### 6.3 D1

- `wrangler.toml` 继续引用现有数据库 `medory` 和现有 database ID。
- 普通 deploy 不执行 remote migration。
- 出现新 migration 时，由用户确认后人工运行：

```bash
pnpm --filter @medory/api migrate:remote
```

数据库迁移成功后再进行对应生产部署或验证。

## 7. 用户必须完成的外部操作

### GitHub

1. 在仓库 Settings -> Secrets and variables -> Actions 添加：
   - Secret `CLOUDFLARE_API_TOKEN`
   - Secret `CLOUDFLARE_ACCOUNT_ID`
   - Variable `CLOUDFLARE_WORKER_URL`
2. 首次 workflow 成功后，为 `main` 配置 branch ruleset，要求 `build-test` 通过且禁止 force push。
3. 确认仓库可见性符合预期。

### Cloudflare

1. 创建最小权限 API Token，并把值写入上述 GitHub Secret。
2. 提供 Account ID 给 GitHub Secret。
3. 确认 `medory-api` Worker 仍具有：
   - D1 binding `DB` -> `medory`
   - Worker Secret `JWT_SECRET`
4. 不启用 Cloudflare Dashboard Git integration，避免同一次 push 双重部署。

## 8. 由 Claude 完成的操作

1. 审查并恢复当前 CI deploy job，按本设计增加 `main`、依赖、并发与 smoke check。
2. 编写/完善 `README.md`。
3. 更新 `CLAUDE.md` 中 CI、默认分支和生产部署说明。
4. 将本地分支重命名为 `main`。
5. 合并远程初始 README 提交。
6. 扫描 intended 文件、Git 历史与忽略规则，排除 Secret、`dist`、`.wrangler`、`.dev.vars`、本地 D1 和临时产物。
7. 运行 fresh 验证、production build 和 Wrangler dry-run。
8. 用户完成 GitHub Secrets 后，正常推送 `main`。
9. 查看 GitHub Actions 结果；自动部署完成后验证 `/api/health` 和线上 SPA。

## 9. 失败处理

- GitHub Secrets 缺失：deploy job 明确失败，不尝试绕过或把凭证写入代码。
- CI 失败：deploy 不启动；先修复代码或测试。
- Wrangler deploy 失败：保留 Cloudflare 上一个成功版本，检查 Actions 日志后重试。
- Smoke check 失败：job 标记失败，检查 Worker logs；不自动运行 migration。
- 远程初始提交合并冲突：逐文件解决并重新验证，禁止无确认 force-push。
- D1 schema 与代码不兼容：停止部署，先经用户确认执行 migration。

## 10. 验收标准

1. 本地和 GitHub 默认分支均为 `main`，本地跟踪 `origin/main`。
2. GitHub `main` 含完整 Medory 代码和提交历史，并保留完善后的 README。
3. GitHub 仓库中不存在 Secret、`.dev.vars`、`dist`、`.wrangler` 或本地数据库产物。
4. PR 只运行 `build-test`，不部署生产。
5. `main` push 在 `build-test` 成功后自动部署 `medory-api`。
6. CI 失败时 deploy 被跳过。
7. 部署后 `/api/health` smoke check 成功。
8. 线上根路径提供 SPA，登录 Cookie 同域生效，现有 D1 与 `JWT_SECRET` 保持可用。
9. D1 migration 未被纳入普通自动部署。
10. Cloudflare Dashboard 未同时连接 GitHub 自动构建，避免重复部署。
