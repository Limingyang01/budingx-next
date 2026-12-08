# screen-actions 状态

生命周期：ACTIVE｜更新：2026-12-08｜负责人：Agent（自审）

## 当前范围与依据

- 需求/AC：AC-SA-01～13，见[需求](requirements.md) v0.1。
- 设计与计划均为 v0.3。[设计 §5–7、§10](../design/design.zh.md) · [计划 T2/T3/T4/T5/T9](../design/plan.zh.md)
- 基线：master `41bbd47`；分支 `feature/SP013/computer-use`。
- 当前批准范围：用户 2026-12-08 确认"日常可用、中短任务、Windows 优先"；设计为 Agent 自审对象（2026-11-17 委托）。

## 进度（断线续接入口）

- T1 骨架已提交 `531859c`。设计与计划 v0.3 已完成文档自审，六项结论见[设计 §14](../design/design.zh.md)。
- T2 已实现 helper 窗口截图、显示器信息和 NDJSON 协议。T3 暂停。

## 验证与验收

AC-SA-01 的 T2 原生捕获通过。Windows 11 真机从显式标记的合成窗口捕获 320×206 PNG，校验文件头、尺寸、中心像素和窗口矩形与两台显示器均不相交，错误 PID 被拒绝。运行方法和停止实测见[恢复 STATUS](../desktop-control-recovery/STATUS.md)。显示器/区域截图授权、映射到模型图片通道及其余动作验收为 UNVERIFIED。

## 集成与发布

本轮处于功能分支设计阶段。

## 交接与历史

v0.2 设计提交为 `ee4fad9`。当前状态以[迭代汇总](../requirements-summary.md)及 v0.3 设计、计划为准。
