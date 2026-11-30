# SP011 · 团队成员 Worktree 隔离状态

生命周期：ACTIVE｜更新：2026-11-30｜负责人：Agent（用户 2026-11-17 审查与集成委托）

## 当前范围与依据

- 需求/AC：[需求与 AC](requirements.md)（AC-TEAM-WT-01～03，MODEL_PROPOSED；范围 USER_CONFIRMED：高级能力计划、盘点 #39、2026-11-24 补排）
- 设计/计划：[设计 v1.1](../design/design.zh.md) §8 · [实施计划 v1.1](../design/plan.zh.md) T7/T8
- 基线：master `0d567af`（0.10.1；SP010 已合入）；SP009 0.9.2 单会话 Worktree 已合入（合并/删除/冲突保护可用）
- 当前批准范围：设计 Agent 自审通过，v1.0/v1.1；实施已开始（T0 完成）

## 进度（断线续接入口）

- 阶段清单：[x] 需求 → [x] 设计 → [x] 计划 → [x] 实施（进行中）→ [ ] 测试 → [ ] 交付；当前停点：T1 团队存储与锁
- 已完成：需求细化；设计固定 OPEN-1～03；T1 存储/锁、T6 派发路径、T7 工作树原语、T8 合并与回收授权（真实 git，合计 14 用例）
- 待做（最小下一步）：真实 Provider 三成员验收（确定性 e2e 已 PASS）→ T9 面板收尾 → T11
- 最新本地提交：`eaabf11`（feat(SP011)：三成员确定性端到端与真实 Provider 验收脚本（T10））
- 阻塞/恢复条件：无（SP010 已合入 master）；下一检查点为 T1 单元与跨进程用例

## 验证与验收

状态：UNVERIFIED（AC 尚未取证）。T1–T3、T5 团队层用例共 31/31 通过（`node --test src/team/test/*.test.mjs`，真实文件/锁/跨进程）；关键规则另做变异校验（CAS、陈旧锁、readiness、leaseId、游标、审计权限、自核验）均能令对应用例失败。T4 工具 7/7；T6 监督器 7/7、Registry 扩展 5/5；T7 工作树 7/7、T8 合并/回收 7/7、T9 命令 7/7、T10 确定性 e2e（两成员独立工作树 + 第三成员 detached 审查运行真实测试 + 合并 + 主工作区忽略文件保留）PASS；真实 Provider UNVERIFIED；全量 `npm run test:unit` 1517 项 / 1516 通过 / 0 失败 / 1 跳过（POSIX 专属）。详见[验证报告](../test-report.md)。 工作树相关实现自 T7 起。计划覆盖：两成员独立工作树并行、主工作区脏区保护、审查者真实测试、合并授权与冲突停止、回收前置条件与授权匹配。

## 集成与发布

合并、推送、产品发布：未执行。合并与删除只经 `/team merge`、`/team remove` 命令面二次确认；不自动 stash/reset、不自动推送、不自动删除工作树。

## 交接与历史

下一位 Agent 应读：本文、[需求](requirements.md)、[设计](../design/design.zh.md) §8/§10、[计划](../design/plan.zh.md) T7/T8。参考仓无成员工作树与合并实现，本轮复用 SP009 原语自研组合。批准变更历史：无。
