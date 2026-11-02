# Workers Free 图片解析与超时恢复设计（2026-11-02）

## 目标及已确认事实

用户要求恢复成员3四份长期 processing 图片，明确继续 Workers Free，并批准签名 URL 减 CPU、过期重解析入口及定向恢复方案。

用户提供两条 queue/exceededCpu 日志（50ms / 312ms CPU），版本 f2bd6628；Free 预算 10ms。四行均 generation=1、attempts=1、claimed=1，进程被终止后不能清理认领；重投被认作重复而 ack，旧 reparse 又拒绝 processing。日志没有 document_id，不能逐一归因四行。

## 方案与边界

采用既有 R2 单对象、600 秒 presigned GET URL 给同一个视觉 provider，去掉生产图片转录请求中的 base64 和大 JSON。先做一次真实 URL 兼容性验证；不通过即停止。移除明确 CPU 开销不等于已证明 Free 额度足够，仍需单文档 Free 试运行。

保留 size/head/body/SHA-256、URL 守卫、三重 id、严格 JSON/Zod、现有重试预算和 Queue 并发 3。签名前核对 R2 key 为可信身份派生值。URL 不入库、不进日志。保留原字节视觉能力，PDF 不改，不自动回退 base64、不增加收费服务或升级套餐。

新增 parse_started_at 毫秒时间：入队写、claim 更新、终态清。新接口允许开始时间已过 20 分钟的 processing 重解析，20 分钟高于 Queue 15 分钟执行上限。通过三重作用域 + 状态/时间 CAS 释放认领并递增 generation；正常 processing 仍 409，旧消息/重复/跨成员纪律不变。legacy NULL 不按 created_at 猜测。

详情增加兼容性可选 reparse_allowed，由服务端计算。前端对过期 processing 显示可用重新解析入口和提示；重新打开或刷新详情时获得服务端最新许可。这是手动恢复入口，不是后台自动恢复。入队失败不留下不可恢复的假 processing；新 generation 防并发覆盖。

## 存量恢复

仅成员3（05befdb9-a84c-40f6-a08f-fda6df53a1fe）：
- IMG_2592.jpeg：4ae393a5-5127-499a-9f39-3f7c533a09e4
- IMG_2593.jpeg：4d540430-f85e-4c1b-b7b7-ea6f4fbe8ee7
- IMG_2595.jpeg：8d788dbe-0bae-4830-b030-9ad9c50c069d
- IMG_2596.jpeg：0a894b35-1340-4ca6-b967-3e98bacf3080

确认两次相隔至少 20 分钟的认领快照未变化、归属/原件仍有效后，用三重 id + 旧 status/generation/attempts/claim 的 CAS 标 failed/PARSE_INTERRUPTED、清 claim、generation++，保留所有资料。先仅 reparse 2592，成功后逐一恢复另三份。再 CPU 超限即停，不盲目重试，不强改 done。以实际正文/结构化/索引与终态验证，Vectorize 仍最终一致。

## 验收及授权

单测离线；覆盖 URL 无 base64、校验先于签名、过期/未过期/legacy/删除/并发/跨成员/入队失败、前端许可。完整 verify + build，迁移先于部署。上线与四份定向恢复已纳入此次批准；不自动 commit/push，不删原件，不碰其他资料。不成功的门禁要报告并暂停后续。

此为已批准方案的仓库内短规格；完整讨论方案见本会话批准的 ancient-swinging-kay 计划。实现细节见同日实施计划与本地 SDD 账本。
