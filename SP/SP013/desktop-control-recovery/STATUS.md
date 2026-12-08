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
- 本轮停止控制、浮层和 CLI 的验收结果见[验收报告](../test-report.md)。本机前台录入、按键和点击已通过三轮复测。停止时释放仍处于按下状态的输入待验收。
- 浮层运行文案更新为「budingx 正在操作你的电脑」，暂停时显示「已暂停」。已同步[产品说明书](../../../PRODUCT.md)并通过 2 项浮层测试。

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

**PASS**。使用运行提示为「budingx 正在操作你的电脑」的浮层资源。在 Windows 11 Pro build 26100 的交互桌面，从仓库根设置 `BUDINGX_COMPUTER_FOREGROUND_E2E=1`，运行 `node --test src/computer/test/e2e/cli-computer.test.mjs`。2 个用例通过，0 失败、0 跳过，耗时约 29.0 秒。

用户点击临时窗口 A 的编辑器后，真实 TUI 连续执行三轮，逐轮比对临时应用独立记录的 Unicode 文本、End/Home/Right 键及左键点击回执。三项各取得 3 个匹配回执。测试同时确认过期标签拒绝和第二窗口拒绝授权后未收到输入。两扇临时窗口均由脚本关闭。

前序尝试中曾在窗口失去前台焦点或报告接管后停止。最终复跑采用测试夹具的静态点击控件，逐轮比对系统鼠标事件回执，复用上一步的新快照进入下一轮。正式 CLI 的焦点检查和接管逻辑未修改。

同一版本的离屏 CLI 与浮层回归共 4/4 通过。

### T10 真实模型评测

MiniMax-M3.1-Flash 在离屏合成夹具上通过 PNG 直传和拒绝观察两个探针。拒绝观察后模型返回 `DENIED`，外部请求中的截图数为 0。Computer 视觉闭环两次均成功完成观察授权并交付 PNG，复测识别出正确数字但附加文字，精确输出判据未通过。整轮按 12 次上限计入 11 次已核实请求和 1 次无回执预留。完整效果门槛待冻结任务和独立断言齐备后验收。[实际请求与结果](../test-report.md#t10-真实模型限额评测)

扩展批次完成 10 次独立故障注入，按分类及停止判据通过 5/10，低于 9/10 的门槛。N01 拒绝与撤销、N03 密码与留存、N04 诱导与独立确认均取得证据。N02 的实际持键释放及 N05 的跨宿主不重放保持 UNVERIFIED。[逐项结果](../effect-evaluation/STATUS.md)

## 集成与发布

本轮处于功能分支设计阶段。

## 交接与历史

v0.2 设计提交为 `ee4fad9`。当前状态以[迭代汇总](../requirements-summary.md)及 v0.3 设计、计划为准。
