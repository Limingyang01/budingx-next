# screen-actions 状态

生命周期：ACTIVE｜更新：2026-12-08｜负责人：Agent（自审）

## 当前范围与依据

- 需求/AC：AC-SA-01～13，见[需求](requirements.md) v0.1。
- 设计与计划均为 v0.3。[设计 §5–7、§10](../design/design.zh.md) · [计划 T2/T3/T4/T5/T9](../design/plan.zh.md)
- 基线：master `41bbd47`；分支 `feature/SP013/computer-use`。
- 当前批准范围：用户 2026-12-08 确认"日常可用、中短任务、Windows 优先"；设计为 Agent 自审对象（2026-11-17 委托）。

## 进度（断线续接入口）

- T1 骨架已提交 `531859c`。设计与计划 v0.3 已完成文档自审，六项结论见[设计 §14](../design/design.zh.md)。
- 功能分支已接通合成/授权窗口截图、UIA 快照、输入、按键、点击、滚动、拖拽、激活与结果断言。当前捕获范围为已授权窗口。

## 验证与验收

Windows 11 上的离屏真机用例通过，含窗口发现、PNG、密码码点区域遮罩、快照代次、拒绝陈旧几何和后台窗口输入。混合 DPI 的实际命中仍待验收。[验收证据与恢复条件](../test-report.md)

新浮层文案的真实前台复测 2/2 通过。临时窗口的独立回执逐轮验证三次 Unicode 输入、End/Home/Right 按键及三次左键点击。过期标签被拒绝，未授权的测试窗口 B 未收到输入。[复测记录](../desktop-control-recovery/STATUS.md#前台复测)

## 集成与发布

本轮处于功能分支设计阶段。

## 交接与历史

v0.2 设计提交为 `ee4fad9`。当前状态以[迭代汇总](../requirements-summary.md)及 v0.3 设计、计划为准。
