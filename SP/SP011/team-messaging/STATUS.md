# SP011 · 团队成员消息状态

生命周期：ACTIVE｜更新：2026-11-30｜负责人：Agent（用户 2026-11-17 审查与集成委托）

## 当前范围与依据

- 需求/AC：[需求与 AC](requirements.md)（AC-TEAM-MSG-01～02，MODEL_PROPOSED；范围 USER_CONFIRMED：高级能力计划 SP011 team-messaging、2026-11-24 补排）
- 设计/计划：[设计 v1.1](../design/design.zh.md) §7 · [实施计划 v1.1](../design/plan.zh.md) T5
- 基线：master `0d567af`（0.10.1；SP010 已合入）；本仓无消息/收件箱实现
- 当前批准范围：设计 Agent 自审通过，v1.0/v1.1；实施已开始（T0 完成）

## 进度（断线续接入口）

- 阶段清单：[x] 需求 → [x] 设计 → [x] 计划 → [x] 实施（进行中）→ [ ] 测试 → [ ] 交付；当前停点：T1 团队存储与锁
- 已完成：需求与 AC；设计固定 OPEN-1/02；T5 收件箱/游标/广播、T6 监督器未读唤醒已实现并有用例
- 已完成：`/team` 面板未读/成员/任务展示接入；真实 Provider 三成员运行覆盖依赖完成后的消息唤醒
- 最新本地提交：`eaabf11`（feat(SP011)：三成员确定性端到端与真实 Provider 验收脚本（T10））
- 阻塞/恢复条件：无（SP010 已合入 master）；下一检查点为 T1 单元与跨进程用例

## 验证与验收

状态：UNVERIFIED（AC 尚未取证）。T1–T3、T5 团队层用例共 31/31 通过（`node --test src/team/test/*.test.mjs`，真实文件/锁/跨进程）；关键规则另做变异校验（CAS、陈旧锁、readiness、leaseId、游标、审计权限、自核验）均能令对应用例失败。T4 工具 7/7；T6 监督器 7/7、Registry 扩展 6/6；T9 `/team` 命令 7/7；T10 确定性 e2e 与真实 Provider 三成员均覆盖消息唤醒；真实重启游标恢复与恶意消息（MSG-01/02）UNVERIFIED；全量 `npm run test:unit` 1517 项 / 1516 通过 / 0 失败 / 1 跳过（POSIX 专属）。详见[验证报告](../test-report.md)。 已覆盖重复读取/确认去重、游标单调与重启保持、广播每人一条、跨团队审计拒绝、坏行跳过；剩余：工具接入、未读提醒与恶意消息端到端。

## 集成与发布

合并、推送、产品发布：未执行。消息数据只落 `~/.budingx/teams/<id>/`，不写入日志、文档或共享配置。

## 交接与历史

下一位 Agent 应读：本文、[需求](requirements.md)、[设计](../design/design.zh.md) §7/§10、[计划](../design/plan.zh.md) T5。参考仓收件箱无 ID/游标/去重，本轮为自研；语义边界见设计 §7.5。批准变更历史：无。
