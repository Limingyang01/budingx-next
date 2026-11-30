# SP011 · 团队成员消息状态

生命周期：PLANNED｜更新：2026-11-30｜负责人：Agent（用户 2026-11-17 审查与集成委托）

## 当前范围与依据

- 需求/AC：[需求与 AC](requirements.md)（AC-TEAM-MSG-01～02，MODEL_PROPOSED；范围 USER_CONFIRMED：高级能力计划 SP011 team-messaging、2026-11-24 补排）
- 设计/计划：[设计 v1.0](../design/design.zh.md) §7 · [实施计划 v1.0](../design/plan.zh.md) T5
- 基线：master `0d567af`；本仓无消息/收件箱实现；SP010 未合入
- 当前批准范围：设计 Agent 自审通过，v1.0；本轮只交付文档

## 进度（断线续接入口）

- 阶段清单：[x] 需求 → [x] 设计 → [x] 计划 → [ ] 实施 → [ ] 测试 → [ ] 交付；当前停点：计划完成，T0 起点门待 SP010 合入
- 已完成：需求与 AC；OPEN-1（广播写副本 + broadcastId）、OPEN-2（仅 lead 审计读取）已在设计 §7 固定
- 待做（最小下一步）：T5 邮箱、游标、ack 与未读提醒实现及用例
- 最新本地提交：本轮文档提交见[迭代汇总](../requirements-summary.md)（回填 SHA）
- 阻塞/恢复条件：SP010 未合入 master；恢复条件同 team-lifecycle

## 验证与验收

状态：UNVERIFIED。AC-TEAM-MSG-01～02 无实现与测试。计划覆盖：重投/乱序/坏行、重复 ack 幂等、游标重启恢复、广播每人一条、跨团队拒绝、恶意消息不改变权限。

## 集成与发布

合并、推送、产品发布：未执行。消息数据只落 `~/.budingx/teams/<id>/`，不写入日志、文档或共享配置。

## 交接与历史

下一位 Agent 应读：本文、[需求](requirements.md)、[设计](../design/design.zh.md) §7/§10、[计划](../design/plan.zh.md) T5。参考仓收件箱无 ID/游标/去重，本轮为自研；语义边界见设计 §7.5。批准变更历史：无。
