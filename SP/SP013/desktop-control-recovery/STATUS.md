# desktop-control-recovery 状态

生命周期：ACTIVE｜更新：2026-12-08｜负责人：Agent（自审）

## 当前范围与依据

- 需求/AC：AC-DR-01～10，见[需求](requirements.md) v0.1。
- 设计与计划均为 v0.3。[设计 §5.4、§8、§10](../design/design.zh.md) · [计划 T2/T7/T8/T10](../design/plan.zh.md)
- 基线：master `41bbd47`；分支 `feature/SP013/computer-use`。
- 当前批准范围：用户 2026-12-08 确认"日常可用、中短任务、Windows 优先"；设计为 Agent 自审对象（2026-11-17 委托）。

## 进度（断线续接入口）

- T1 骨架已提交 `531859c`。设计与计划 v0.3 已完成文档自审，六项结论见[设计 §14](../design/design.zh.md)。
- 用户授权继续实施后，功能分支已接入隐藏 Windows helper、渐变边框、状态条、停止按钮和物理接管信号。真实 CLI 使用层维持原终端面板，测试窗口只在 opt-in 验收中启动。见[设计 §4.3](../design/design.zh.md#43-运行中)。
- 本轮停止控制、浮层和 CLI 的验收结果见[验收报告](../test-report.md)。真实前台录入与释放已注入键鼠仍待验收。

## 验证与验收

### T2 Windows 真机

从仓库根运行 `$env:BUDINGX_COMPUTER_E2E='1'` 后执行 `node --test src/computer/test/e2e/windows-helper.test.mjs`。环境为 Windows 11 Pro build 26100、Windows PowerShell 5.1、Node 22.22.0，3 个用例通过，0 失败、0 跳过。

Computer 定向单测 7/7 通过。仓库产品单测 1710 项，1709 通过、1 项平台条件跳过、0 失败。模块边界与规格检查通过。

| 检查 | 实测结果 |
| --- | --- |
| UIA 挂起时独立急停，≤1 秒 | **PASS**。屏幕外的 WinForms 合成窗口在 `WM_GETOBJECT` 内阻塞。5 次宿主调用 `stop()` 至校验回执，依次 **45.6、34.0、38.6、49.7、37.6 ms**，中位 38.6 ms，最大 49.7 ms。 |
| 在途取消、排队取消、封闭派发 | **PASS**。每次回执前工作进程已退出，取消 2 个请求，后续调用返回 `BUDINGX_COMPUTER_010`。收到回执时窗口仍在原阻塞点。 |
| 进程崩溃与请求超时 | **PASS**。崩溃后重建工作进程；独立超时用例返回 `BUDINGX_COMPUTER_007`，下一次显式调用启动新工作进程。 |
| npm 隔离安装 | **PASS**。开启 `BUDINGX_COMPUTER_E2E` 执行 `node scripts/release/pack-smoke.mjs`，231 文件的 tarball 在仓库外安装，从安装目录启动 Windows helper，枚举显示器并完成停止。 |
| 已按下键鼠释放、物理接管、真实 CLI 屏幕提示、重启后动作复核 | **UNVERIFIED**。T2 仅有探测及观察操作，回执的 `released=0` 表示没有注入输入。T8 从真实 CLI 验证渐变边框、停止按钮和进入时无额外窗口或终端面板。 |

### 前台复测

按用户要求使用专用临时笔记窗口。测试脚本等候用户点击 A 窗口的输入框并获得前台焦点，准备三轮 Unicode 输入、End/Home/Right 按键及按钮点击。每轮对照实际应用产生的文本、按键和按钮回执，B 窗口只用于未授权隔离验证。

本轮已收到前台焦点，真实 TUI 验证了拒绝观察、再次发起任务、授予观察权限及返回 UIA 快照。复跑的原生诊断捕获到 Windows 报告的非注入 `WM_MOUSEMOVE` 且坐标发生变化，接管保护在输入审批之前取消回合。最后一次试跑等待 240 秒，未达到点击编辑器、前台焦点及键鼠静止两秒的共同条件，自动关闭测试窗口。三轮前台输入、按键与点击均未派发，保持 **UNVERIFIED**。用户手动输入和点击不计入程序产生的验收回执。

复测后的离屏 TUI 回归 2/2 通过，覆盖授权观察、PNG 交付、后台输入拒绝和第二窗口权限隔离。正式 CLI 的接管逻辑未修改。

## 集成与发布

本轮处于功能分支设计阶段。

## 交接与历史

v0.2 设计提交为 `ee4fad9`。当前状态以[迭代汇总](../requirements-summary.md)及 v0.3 设计、计划为准。
