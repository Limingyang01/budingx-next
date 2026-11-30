# SP011 · 团队成员生命周期状态

生命周期：ACCEPTED｜更新：2026-11-30｜负责人：Agent（用户 2026-11-17 审查与集成委托）

## 当前范围与依据

- 需求/AC：[需求与 AC](requirements.md)（AC-TEAM-LIFE-01～02，MODEL_PROPOSED；范围 USER_CONFIRMED：高级能力计划 SP011 team-lifecycle，用户 2026-11-30 开轮指令）
- 设计/计划：[设计 v1.1](../design/design.zh.md) · [实施计划 v1.1](../design/plan.zh.md)
- 基线：master `0d567af`（0.10.1；SP010 已完成并合入）
- 当前批准范围：设计为 Agent 自审对象（2026-11-17 委托），v1.0/v1.1 自审通过；实施已开始（T0 完成）

## 进度（断线续接入口）

- 阶段清单：[x] 需求 → [x] 设计 → [x] 计划 → [x] 实施 → [x] 测试 → [x] 交付（合入推送；发布待维护者）；当前停点：无
- 已完成：需求登记、AC 细化、设计 v1.1、计划 v1.1、T0 基线核对；T1 存储/锁、T2/T3 任务域与租约、T5 邮箱、T6 监督器与 AgentRegistry 扩展、T9 TUI TeamHost、T10 确定性三成员端到端已完成
- 已完成：T10 真实 Provider 三成员 PASS（`sp011-live-4`，4 成员、2 审查、2 合并）；`/team` 面板接入
- 最新提交：合并 `23d87be`（已推送 origin/master）；0.11.0 prepared（发布待维护者触发）
- 阻塞/恢复条件：无（SP010 已合入 master）；下一检查点为 T1 单元与跨进程用例

## 验证与验收

状态：真实 4 成员运行（sp011-live-4）；进程崩溃/接管与关闭/删除守卫（sp011-recovery-1、运行时用例）

## 集成与发布

合并、推送、产品发布：未执行。实施完成后按既有委托提交、合入与推送；打标签、npm 发布、远端设置与分支/worktree 删除不在授权内。

## 交接与历史

下一位 Agent 应读：本文、[需求](requirements.md)、[迭代汇总](../requirements-summary.md)、[设计](../design/design.zh.md) §6/§10、[计划](../design/plan.zh.md) T0/T6/T9/T10，并核对实时 refs。最早未完成步骤是 T0 起点门。剩余风险：同进程成员随进程崩溃、空闲唤醒依赖子会话可复用、团队预算只能按请求边界停止。批准变更历史：无撤回或替代记录。
