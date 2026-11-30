# SP011 · 团队成员消息

状态：PLANNED｜更新：2026-11-30｜迭代：SP011。延续[高级能力计划](../../../docs/advanced-capabilities-plan.md#sp011--多代理团队)的 team-messaging；2026-11-24 补排与 2026-11-30 开轮指令确认进入本轮。AC 细化身份为 MODEL_PROPOSED。

## 来源与目标

- USER_CONFIRMED：成员消息为多代理团队必交范围（高级能力计划 SP011 team-messaging）；用户 2026-11-30 要求开始 SP011 的设计与计划。
- MODEL_PROPOSED：团队内点对点与广播消息落盘在数据根，以「消息 ID + 每收件箱单调序号 + 持久化已读游标」实现可重放、可去重、断连与重启不丢；成员按拉取方式读取，宿主只注入未读提醒，不注入正文。

## 范围与非目标

- 范围：点对点与广播消息、消息结构（类型、引用、发送者）、每收件箱序号与游标、确认与去重、团队/项目隔离、成员身份鉴权、消息作为不可信数据注入的边界、TUI 未读可见性。
- 不包含：团队生命周期与成员启动（[team-lifecycle](../team-lifecycle/requirements.md)）；任务认领、租约与依赖（[task-coordination](../task-coordination/requirements.md)）；成员工作树（[worktree-isolation](../worktree-isolation/requirements.md)）；远程/跨机器消息、IM 通知（已移出 r8）与权限跨进程同步（沿用参考仓思路，不在本轮）。

## 参考对照

- 参考仓收件箱为 `~/.claude/teams/<team>/inboxes/<agent>.json`，单条消息 `{from,text,timestamp,read,color?,summary?}`，**无消息 ID、无序号、无游标**（`src/utils/teammateMailbox.ts:43-67`）。
- 参考仓写侧锁内「读整文件 → append → 整文件覆盖」，读侧按 `read` 布尔过滤；`markMessagesAsRead` 会把文件里全部消息置读，读取与标记之间到达的新消息会被漏投（`teammateMailbox.ts:279-347`）。无幂等键、无去重。
- 参考仓广播按成员逐个写收件箱，不校验收件人是否为团队成员；结构化协议消息（shutdown/permission/plan approval）另走请求-响应 ID（`src/tools/SendMessageTool/SendMessageTool.ts:149-266`）。本仓无任何消息/收件箱代码（`mailbox`/`SendMessage` 在 `src/` 零命中）。
- 本轮的可重放与去重、游标、收件人校验与跨团队拒绝均为本仓自研；协议消息只保留普通文本与结构化引用，不实现参考仓的权限/关机协商协议。

## 验收条件

- **AC-TEAM-MSG-01**：点对点与广播消息在重复投递、乱序到达、读取后断连和进程重启下不丢失必需消息，也不会因重投造成重复执行；已确认消息不重复投递，未确认消息可再次读取；消息顺序在单个收件箱内稳定，游标持久化可恢复。
- **AC-TEAM-MSG-02**：不同团队与不同项目的消息隔离，团队外成员读写被拒绝；消息按不可信数据处理，正文不能改变工具权限、审批档位或成员角色，恶意指令不能让成员提权、越界或在其他团队投递。

## 依赖、风险与开放问题

- 依赖：团队与成员身份（team-lifecycle）；任务引用（task-coordination）；`~/.budingx` 私有文件与原子写/加锁；宿主对运行中成员的未读提醒注入（复用 `Session.enqueueNotification`）。
- 风险：宿主只注入提醒、正文由成员主动拉取，若成员在提醒后结束回合，未读消息会保留到下次唤醒（可接受，但须在 TUI 显示未读数，避免「以为已送达」）；文件型邮箱按收件箱整体读取，消息量很大时读取成本线性增长，本期以单团队 5 成员、单收件箱 ≤1000 条为界，超出须在实施前补分页或归档设计。
- 开放问题：**OPEN-1** 广播是否保留「一次广播、多收件箱各一条」还是「共享广播流 + 每成员游标」——设计 §7.2 固定为按收件箱写副本并共享 `broadcastId`，换取每收件箱单调序号与简单游标；**OPEN-2** 成员是否可读取其他成员收件箱——设计 §7.6 固定为仅 lead 可审计读取，成员只能读自己的。
- 批准与变更：本轮仅设计和计划，未授权实施。
