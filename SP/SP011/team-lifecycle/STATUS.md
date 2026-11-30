# SP011 · 团队成员生命周期状态

生命周期：PLANNED｜更新：2026-11-30｜负责人：Agent（用户 2026-11-17 审查与集成委托）

## 当前范围与依据

- 需求/AC：[需求与 AC](requirements.md)（AC-TEAM-LIFE-01～02，MODEL_PROPOSED；范围 USER_CONFIRMED：高级能力计划 SP011 team-lifecycle，用户 2026-11-30 开轮指令）
- 设计/计划：[设计 v1.0](../design/design.zh.md) · [实施计划 v1.0](../design/plan.zh.md)
- 基线：master `0d567af`（0.10.1 已发布；SP010 功能分支 `bb295e6` 未合入）
- 当前批准范围：设计为 Agent 自审对象（2026-11-17 委托），v1.0 自审通过；只授权文档阶段，实施起点为 SP010 合入 master

## 进度（断线续接入口）

- 阶段清单：[x] 需求 → [x] 设计 → [x] 计划 → [ ] 实施 → [ ] 测试 → [ ] 交付；当前停点：计划完成，等待 SP010 合入后实施（T0 起点门）
- 已完成：需求登记、AC 细化、设计 v1.0、计划 v1.0（本功能对应 T6、T9、T10 任务）
- 待做（最小下一步）：SP010 合入 master 后，在 `feature/SP011/multi-agent-team` 合入最新 master 并启动 T1
- 最新本地提交：本轮文档提交见[迭代汇总](../requirements-summary.md)（回填 SHA）
- 阻塞/恢复条件：SP010 未合入 master；恢复条件为 SP010 通过门禁并合入，或用户另行指示基于 SP010 分支实施

## 验证与验收

状态：UNVERIFIED。AC-TEAM-LIFE-01～02 尚无实现与测试；计划 T6/T9/T10 覆盖：成员数/并发/预算拒绝、档位上限、idle 唤醒与重建、reap/resume、停止传播、TUI 状态可见、真实 Provider 三成员并行。

## 集成与发布

合并、推送、产品发布：未执行。实施完成后按既有委托提交、合入与推送；打标签、npm 发布、远端设置与分支/worktree 删除不在授权内。

## 交接与历史

下一位 Agent 应读：本文、[需求](requirements.md)、[迭代汇总](../requirements-summary.md)、[设计](../design/design.zh.md) §6/§10、[计划](../design/plan.zh.md) T0/T6/T9/T10，并核对实时 refs。最早未完成步骤是 T0 起点门。剩余风险：同进程成员随进程崩溃、空闲唤醒依赖子会话可复用、团队预算只能按请求边界停止。批准变更历史：无撤回或替代记录。
