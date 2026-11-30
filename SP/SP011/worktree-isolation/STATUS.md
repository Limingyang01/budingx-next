# SP011 · 团队成员 Worktree 隔离状态

生命周期：PLANNED｜更新：2026-11-30｜负责人：Agent（用户 2026-11-17 审查与集成委托）

## 当前范围与依据

- 需求/AC：[需求与 AC](requirements.md)（AC-TEAM-WT-01～03，MODEL_PROPOSED；范围 USER_CONFIRMED：高级能力计划、盘点 #39、2026-11-24 补排）
- 设计/计划：[设计 v1.0](../design/design.zh.md) §8 · [实施计划 v1.0](../design/plan.zh.md) T7/T8
- 基线：master `0d567af`；SP009 0.9.2 单会话 Worktree 已合入（合并/删除/冲突保护可用）；SP010 未合入
- 当前批准范围：设计 Agent 自审通过，v1.0；本轮只交付文档

## 进度（断线续接入口）

- 阶段清单：[x] 需求 → [x] 设计 → [x] 计划 → [ ] 实施 → [ ] 测试 → [ ] 交付；当前停点：计划完成，T0 起点门待 SP010 合入
- 已完成：需求细化；OPEN-1（成员命名/分支规则）、OPEN-2（回收时机）、OPEN-3（审查核验人）已在设计 §8 固定
- 待做（最小下一步）：T7 成员环境与审查工作树，再 T8 合并/清理授权
- 最新本地提交：本轮文档提交见[迭代汇总](../requirements-summary.md)（回填 SHA）
- 阻塞/恢复条件：SP010 未合入 master；恢复条件同 team-lifecycle

## 验证与验收

状态：UNVERIFIED。AC-TEAM-WT-01～03 无实现与测试。计划覆盖：两成员独立工作树并行、主工作区脏区保护、审查者真实测试、合并授权与冲突停止、回收前置条件与授权匹配。

## 集成与发布

合并、推送、产品发布：未执行。合并与删除只经 `/team merge`、`/team remove` 命令面二次确认；不自动 stash/reset、不自动推送、不自动删除工作树。

## 交接与历史

下一位 Agent 应读：本文、[需求](requirements.md)、[设计](../design/design.zh.md) §8/§10、[计划](../design/plan.zh.md) T7/T8。参考仓无成员工作树与合并实现，本轮复用 SP009 原语自研组合。批准变更历史：无。
