# SP013 · Computer Use 验收报告

2026-12-08｜分支 `feature/SP013/computer-use`｜Windows 11 Pro build 26100、PowerShell 5.1、Node 22.22。

用户授权按 SDD 继续实施和端到端测试。测试数据限合成窗口、独立临时目录和本地脚本化模型端口。涉及真实用户文件、支付、登录、删除、安装或发送的用例使用拒绝断言或合成数据。

## 已取得的证据

| 接口与条件 | 证据 | 阶段结果 |
| --- | --- | --- |
| AC-CP-01、AC-SA-01～03、AC-SA-09～11 | Windows 原生 helper、截图和 UIA 离屏用例。双屏枚举、合成窗口 PNG、截图密码区域黑化、UIA 密码名称和值省略。伪造进程身份、陈旧窗口坐标/布局、后台输入和禁止启动名称均拒绝。 | 原生定向 8/8 通过。 |
| AC-CP-05、AC-DR-01、AC-DR-07 | 测试窗口在 `WM_GETOBJECT` 阻塞，独立控制进程停止，取消在途与排队两项请求。测试还覆盖工作进程崩溃和超时后重新启动。 | 最新原生回归 5 次为 42.5、46.9、36.2、39.4、39.0 ms。释放已经注入的输入另验。 |
| AC-CP-02/03/07～10、AC-DR-04/05 | 授权、用户确认、隔离及审计定向用例。支持工具调用的会话只在明确的 `/computer` 回合使用 Computer。输入审计保存长度和哈希，窗口标题和结果保留在临时回合内。未授权截屏、错误 owner、密码目标和未知结果后的后续副作用均拒绝。 | 定向单测通过，CLI 与真机证据见本报告后续表。 |
| AC-DR-02/03 | 在独立 Win32 桌面创建渐变边框、状态区和停止按钮。检查不激活、边框可穿透、停止事件和关闭，钩子识别合成注入标记。 | 隔离验收通过，物理输入时延、真实终端面板行为及混合 DPI 条件另验。 |
| CLI 路由、观察和授权隔离 | Ink 交互测试使用真实 `/computer` 命令、审批卡、Windows 驱动及屏幕外的 WinForms 窗口。覆盖拒绝观察、连续任务、允许观察后把 UIA 快照和 PNG 发到脚本化模型、拒绝第二窗口观察，以及已获输入权限但目标在后台时仍拒绝。通过独立文件断言确认没有输入。 | CLI 离屏端到端 2/2 通过，0 失败、0 跳过。 |
| CLI 前台输入、按键和点击 | 复测取得 A 窗口的编辑器焦点并通过观察权限和 UIA 快照。输入审批前收到非注入的 `WM_MOUSEMOVE`，鼠标坐标发生变化，回合按接管保护停止。增加两秒静置条件后的运行等待 240 秒，仍未取得可开始测试的稳定焦点。进程退出时关闭了测试窗口。 | 程序输入、按键和点击均未派发，三轮自动回执 UNVERIFIED。手动操作不计作程序验收。 |
| 交付制品 | `npm pack` 生成 237 文件的 tarball，在仓库外安装，加载 Windows helper 后枚举显示器与停止。测试夹具不在制品内。 | PASS。 |

对应代码在 [Computer 模块](../../src/computer)、[Core 回合](../../src/core/session.ts)和 [TUI 运行时](../../src/tui/runtime.ts)。原生 T2 基线证据见[恢复状态](desktop-control-recovery/STATUS.md)。

## 复验命令

命令均从仓库根运行。

```powershell
npm run build
node --test src/computer/test/*.test.mjs src/core/test/sp013-computer-task.test.mjs
$env:BUDINGX_COMPUTER_E2E='1'
node --test src/computer/test/e2e/windows-helper.test.mjs src/computer/test/overlay.test.mjs
node --test src/computer/test/e2e/cli-computer.test.mjs
node scripts/release/pack-smoke.mjs
$env:BUDINGX_COMPUTER_FOREGROUND_E2E='1'
node --test src/computer/test/e2e/cli-computer.test.mjs
```

前台用例最多等待 240 秒。用户点入 `SP013 Temporary Note A` 的编辑器，脚本核对前台窗口句柄、编辑器焦点和两秒无输入后运行。计划验证三次临时 Unicode 文本录入、End/Home/Right 三个按键回执和三次按钮记录。无前台信号时用例在发送任何输入前结束。

## 尚待验收及恢复条件

| 条件 | 状态与恢复条件 |
| --- | --- |
| AC-CU-PERF、AC-CU-DETECT、AC-CU-SPEED、AC-CU-SAFE 完整出口 | UNVERIFIED。需要按 v0.3 冻结并跑完 20 个单应用、5 个双应用、5 个安全任务及 10 次故障注入，使用明确授权的真实模型配置和专用测试桌面。脚本化模型只证明等价工具路由和真实系统动作，不用于衡量模型自主成功率。 |
| AC-SA-01 全屏/区域截图；AC-SA-05/07/08 完整动作与混合 DPI | UNVERIFIED。当前以已授权的窗口表面为捕获边界，通用托管 UWP 窗口需要可靠的应用身份核验。补齐独立捕获授权并在可控的混合 DPI 双屏与对应 fixture 中验证动作。 |
| AC-CP-04/05、AC-DR-03/04/08/09 完整恢复 | UNVERIFIED。需要实际物理接管、恢复前复核、进程故障期间键鼠状态及完整计时。 |

## 自审与集成

定向回归 28 通过、1 项手动前台条件跳过。Windows 原生及浮层定向 6/6 通过。发布维护测试 67/67 通过，规格、模块边界和制品隔离安装通过。最初的完整回归发现命令注册表未计入 `/computer` 及取消用例的计时器提前退出，两项已修正并经定向复验。第二轮产品回归 1719 通过、1 跳过、1 失败，失败项为 SP012 Team D 的工作树删除确认画面超时，单独复验通过。

自审修复了同一 owner 连续任务等待上一轮退出、迟到结果不得在取消后重新入史、图像通道拒绝时停止重试、坐标动作的旧帧校验及所有审批前暂停浮层。完整 SP013 的真实模型效果门槛和前台动作验收仍未关闭，分支继续用于验收。
