# computer-permissions 状态

生命周期：ACTIVE｜更新：2026-12-08｜负责人：Agent（自审）

## 当前范围与依据

- 需求/AC：AC-CP-01～10，见[需求](requirements.md) v0.1。
- 设计与计划均为 v0.3。[设计 §5.2、§7–8](../design/design.zh.md) · [计划 T2/T5/T6/T9](../design/plan.zh.md)
- 基线：master `41bbd47`；分支 `feature/SP013/computer-use`。
- 当前批准范围：用户 2026-12-08 确认"日常可用、中短任务、Windows 优先"；设计为 Agent 自审对象（2026-11-17 委托）。

## 进度（断线续接入口）

- T1 骨架已提交 `531859c`。设计与计划 v0.3 已完成文档自审，六项结论见[设计 §14](../design/design.zh.md)。
- T2 已实现 helper 能力探测和独立停止协议。T3 暂停，权限与 TUI 授权接入仍按 T5/T6 排期。

## 验证与验收

AC-CP-01 的 T2 验证通过。非 Windows 路径返回 `BUDINGX_COMPUTER_001`，Windows 11 26100 的 helper 枚举到 2 台显示器并完成合成窗口 UIA 探测。T2 的启动、急停与恢复证据见[恢复 STATUS](../desktop-control-recovery/STATUS.md)。观察/输入授权、撤销、高影响确认和释放已注入键鼠待 T5/T6 验收，当前为 UNVERIFIED。

## 集成与发布

本轮处于功能分支设计阶段。

## 交接与历史

v0.2 设计提交为 `ee4fad9`。当前状态以[迭代汇总](../requirements-summary.md)及 v0.3 设计、计划为准。
