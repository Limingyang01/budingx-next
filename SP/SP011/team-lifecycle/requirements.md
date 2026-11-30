# SP011 · 团队成员生命周期

状态：PLANNED｜更新：2026-11-30｜迭代：SP011。延续[高级能力计划](../../../docs/advanced-capabilities-plan.md#sp011--多代理团队)的 team-lifecycle；2026-11-24 补排与 2026-11-30 开轮指令确认进入本轮。AC 细化身份为 MODEL_PROPOSED。

## 来源与目标

- USER_CONFIRMED：多代理团队为必交能力（路线图 r8 SP011 行、高级能力计划 team-lifecycle/团队实战）；用户 2026-11-30 要求开始 SP011 的设计与计划。
- MODEL_PROPOSED：成员由宿主监督器统一管理的后台子代理承担；团队与成员状态持久化在数据根 `~/.budingx/teams/<teamId>/`，重启后可核对；团队级成员数、并发与可选 token 预算生效；成员权限不大于发起者。

## 范围与非目标

- 范围：创建、查看、关闭团队；角色（lead/worker/reviewer）与成员身份；成员启动、空闲唤醒、停止、失败与重启后回收；存活与孤儿判定；团队级成员数/并发/预算；权限档位上限；TUI 可见的团队、成员与运行状态。
- 不包含：团队共享任务、依赖、认领与租约（[task-coordination](../task-coordination/requirements.md)）；成员消息（[team-messaging](../team-messaging/requirements.md)）；成员独立工作树与整合（[worktree-isolation](../worktree-isolation/requirements.md)）；通用后台任务操作（SP009 0.9.2）；定时调度（SP014）与浏览器/Computer Use（SP012–SP013）。

## 参考对照

- 参考仓 `TeamCreateTool` 只写团队配置、不派发成员；成员由 `AgentTool` 的 `team_name` + `name` 派发（`src/tools/AgentTool/AgentTool.tsx:283-320`）。一个 lead 同时只允许一个团队（`TeamCreateTool.ts:132-140`）。
- 参考仓 `TeamDeleteTool` 在有活跃成员时拒绝删除，但不终止成员；删除目录失败只记日志仍报成功（`src/tools/TeamDeleteTool/TeamDeleteTool.ts:76-98`、`src/utils/swarm/teamHelpers.ts:686-728`）。
- 参考仓成员存活只有 `isActive` 布尔，无 PID、心跳或崩溃检测；`members[].worktreePath` 从无写入点，成员实际与 lead 共享 cwd（`src/utils/swarm/teamHelpers.ts:65-91`）。会话退出时 `cleanupSessionTeams` 先杀 pane 型成员再删团队目录（`:605-679`）。
- 参考仓没有团队/成员预算、并发上限或成员身份持久化。本仓子代理运行时已具备并发闸门、权限上限、取消传播与终态通知（SP007/SP009 0.9.2），本轮在其上增加团队层，不复制参考仓的进程内 `TeammateContext` 机制。

## 验收条件

- **AC-TEAM-LIFE-01**：至少 3 个真实成员并行运行（真实模型与 Provider，执行真实工具，不以脚本或模拟请求冒充团队），团队与成员状态在 TUI 可查。成员权限档位不大于发起者；团队成员数与并发上限在启动前生效并给出明确拒绝；设定 token 预算时超限停止并可核对用量与停止原因。
- **AC-TEAM-LIFE-02**：发起会话退出、成员失败或进程崩溃后无孤儿执行；重启后团队、成员与在途任务状态可核对，失败/丢失成员与失效租约不重复执行；停止成员与关闭团队传播到对应运行项，未授权关闭或删除被拒绝且不删除资源。

## 依赖、风险与开放问题

- 依赖：SP009 0.9.2 的子代理运行时（`AgentRegistry`、`Agent`/`TaskOutput`/`TaskStop`）与通用任务/工作树；SP010 中期基线；Core 的会话身份、三档权限与取消；`~/.budingx` 原子写与私有文件。SP011 具体开工前提是 SP010 分支合入 master（见[迭代汇总](../requirements-summary.md)）。
- 风险：成员是同进程后台子代理，宿主进程崩溃会同时终止全部成员——孤儿防护依赖持久化状态与重启核对，不承诺进程内自愈；空闲成员再次派发依赖同一子会话可再次 `submit`，实施前必须先有失败用例确认（OPEN-1）；团队预算只能在请求边界聚合，单次请求内不能中断，超限幅度最多一个回合。
- 开放问题：**OPEN-1** 成员空闲后再次派发（复用同一子会话 `submit`，还是重新 `spawn`）——设计 §6.4 固定为「复用子会话 + 失败时重建」；**OPEN-2** 关闭团队时成员工作树的默认处置——与 worktree-isolation 一致：保留并列出，删除需单独授权（设计 §8.6）。
- 批准与变更：本轮仅设计和计划，未授权实施。AC 变化须先更新本文件再重新自审。
