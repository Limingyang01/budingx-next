# SP011 · 团队任务协调状态

生命周期：PLANNED｜更新：2026-11-30｜负责人：Agent（用户 2026-11-17 审查与集成委托）

## 当前范围与依据

- 需求/AC：[需求与 AC](requirements.md)（AC-TEAM-TASK-01～03，MODEL_PROPOSED；范围 USER_CONFIRMED：高级能力计划、盘点 #36、2026-11-24 补排）
- 设计/计划：[设计 v1.0](../design/design.zh.md) §5 · [实施计划 v1.0](../design/plan.zh.md) T2/T3/T4
- 基线：master `0d567af`；SP009 0.9.2 已合入并发布（`74c5156`）；SP010 未合入
- 当前批准范围：设计 Agent 自审通过，v1.0；本轮只交付文档，未授权写产品代码

## 进度（断线续接入口）

- 阶段清单：[x] 需求 → [x] 设计 → [x] 计划 → [ ] 实施 → [ ] 测试 → [ ] 交付；当前停点：计划完成，T0 起点门待 SP010 合入
- 已完成：需求细化；OPEN-1（租约 TTL/续租/过期）、OPEN-2（锁 + revision CAS）、OPEN-3（核验人）已在设计 §5 固定
- 待做（最小下一步）：T0 核对基线后按 T2→T3→T4 顺序实现任务域、租约与工具
- 最新本地提交：本轮文档提交见[迭代汇总](../requirements-summary.md)（回填 SHA）
- 阻塞/恢复条件：SP010 未合入 master；恢复条件同 team-lifecycle

## 验证与验收

状态：UNVERIFIED。AC-TEAM-TASK-01～03 无实现与测试。计划覆盖：并发认领唯一、依赖 waiting/blocked、过期回收与 fencing、重复 submission 幂等、跨进程 kill 接管、取消鉴权与传播、TUI 显示依赖/负责人/终态。

## 集成与发布

合并、推送、产品发布：未执行。实施完成后按既有委托提交、合入与推送；破坏性操作（合并/删除）仅经命令面确认，模型工具不提供。

## 交接与历史

下一位 Agent 应读：本文、[需求](requirements.md)、[设计](../design/design.zh.md) §4/§5/§10、[计划](../design/plan.zh.md) T2/T3。参考仓只有任务清单与依赖，认领唯一性与租约属自研，失败判据已在设计写死。批准变更历史：无。
