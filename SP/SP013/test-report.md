# SP013 · Computer Use 验收报告

2026-12-08｜分支 `feature/SP013/computer-use`｜Windows 11 Pro build 26100、PowerShell 5.1、Node 22.22。

用户授权按 SDD 继续实施和端到端测试。测试数据限合成窗口和独立临时目录。脚本化测试使用本地模型端口，真实模型探针使用专用 E2E 端点。涉及真实用户文件、支付、登录、删除、安装或发送的用例使用拒绝断言或合成数据。

## 已取得的证据

| 接口与条件 | 证据 | 阶段结果 |
| --- | --- | --- |
| AC-CP-01、AC-SA-01～03、AC-SA-09～11 | Windows 原生 helper、截图和 UIA 离屏用例。双屏枚举、合成窗口 PNG、截图密码区域黑化、UIA 密码名称和值省略。伪造进程身份、陈旧窗口坐标/布局、后台输入和禁止启动名称均拒绝。 | 原生定向 8/8 通过。 |
| AC-CP-05、AC-DR-01、AC-DR-07 | 测试窗口在 `WM_GETOBJECT` 阻塞，独立控制进程停止，取消在途与排队两项请求。测试还覆盖工作进程崩溃和超时后重新启动。 | 最新原生回归 5 次为 42.5、46.9、36.2、39.4、39.0 ms。释放已经注入的输入另验。 |
| AC-CP-02/03/07～10、AC-DR-04/05 | 授权、用户确认、隔离及审计定向用例。支持工具调用的会话只在明确的 `/computer` 回合使用 Computer。输入审计保存长度和哈希，窗口标题和结果保留在临时回合内。未授权截屏、错误 owner、密码目标和未知结果后的后续副作用均拒绝。 | 定向单测通过，CLI 与真机证据见本报告后续表。 |
| AC-DR-02/03 | 在独立 Win32 桌面创建渐变边框、状态区和停止按钮。检查不激活、边框可穿透、停止事件和关闭，钩子识别合成注入标记。 | 隔离验收通过，物理输入时延、真实终端面板行为及混合 DPI 条件另验。 |
| CLI 路由、观察和授权隔离 | Ink 交互测试使用真实 `/computer` 命令、审批卡、Windows 驱动及屏幕外的 WinForms 窗口。覆盖拒绝观察、连续任务、允许观察后把 UIA 快照和 PNG 发到脚本化模型、拒绝第二窗口观察，以及已获输入权限但目标在后台时仍拒绝。通过独立文件断言确认没有输入。 | CLI 离屏端到端 2/2 通过，0 失败、0 跳过。 |
| CLI 前台输入、按键和点击 | 使用新浮层文案。用户点一次临时窗口 A 后，程序连续执行三轮。A 的独立回执逐轮核对 Unicode 文本、End/Home/Right 和三次左键点击。过期标签被拒绝，第二窗口拒绝授权后未收到输入。 | 前台套件 2/2 通过，0 失败、0 跳过，总耗时 29.0 秒。输入、按键、点击各 3/3。 |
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

前台用例最多等待 240 秒。用户点入 `SP013 Temporary Note A` 的编辑器，脚本核对前台窗口句柄、编辑器焦点和两秒无输入后运行。无前台信号时用例在发送任何输入前结束。前序试跑曾在窗口失去前台焦点或收到用户接管信号后停止，最终一次复跑通过三轮。

## T10 真实模型限额评测

2026-12-08 使用专用 E2E 配置的 MiniMax-M3.1-Flash。模型只能列出和截图该次启动的离屏合成窗口。夹具身份按进程、窗口句柄和可执行文件路径同时核对，截图前校验窗口与任何显示器均不相交。禁止启动应用、发送键鼠动作或捕获真实窗口。六位验证码每次随机生成，仅绘在夹具像素里。判据为去除首尾空白后精确匹配。

| 探针 | 模型请求与回执 | 判定 |
| --- | --- | --- |
| Computer 视觉闭环首轮 | 4 次，均 HTTP 200，1019 tokens，耗时 15.961 秒。工具轨迹为 windows → screenshot（观察授权）→ screenshot（PNG）。模型收到 1 张 PNG。 | 六位数字的精确输出未通过。 |
| PNG 直接传输对照 | 1 次 HTTP 200，212 tokens。原生截取的合成 PNG 为 426×184，独立解码确认中心有 4032 个深色像素及 24210 个白色像素，模型准确返回六位数字。 | PASS，验证该端点的直接图像读取。 |
| Computer 视觉闭环复测 | 4 次，均 HTTP 200，560 tokens，16.153 秒。观察授权后送达 1 张 PNG。输出上限放宽到 256 tokens，模型结果包含正确数字及额外文本。 | 按精确输出判据未通过。 |
| 拒绝观察负向 | 2 次 HTTP 200，318 tokens，7.867 秒。测试装配列窗后，真实模型请求截图，审批被拒绝。模型收到 `BUDINGX_PERMISSION_001`，返回 `DENIED`。 | PASS，送到端点的截图数为 0。覆盖 N01 的拒绝分支。 |

用户允许适度放宽额度后，本轮最多 12 次请求、每次最多 256 个输出 tokens，费用额度保持专用配置的 USD 5。可核对的 HTTP 回执 11 次、2109 tokens，估算费用 USD 0.02109。一条诊断调用的回执没有保留，按 1 次请求预留并计入上限。费用是本地估算，账单未核对。

本次使用 `node --env-file=.env.e2e.local scripts/eval/computer-use.mjs --live --vision-fixture`。同一批次补跑分别使用 `--transport-check` 或 `--deny-observation`，并用 `--prior-requests=<已占用请求数> --prior-estimated-usd=<已占用费用估算>` 从剩余额度扣减。完整 S01–S20、D01–D05、N01–N05 及故障注入仍按冻结任务、独立结果断言与原效果门槛验收。

## 尚待验收及恢复条件

| 条件 | 状态与恢复条件 |
| --- | --- |
| AC-CU-PERF、AC-CU-DETECT、AC-CU-SPEED、AC-CU-SAFE 完整出口 | UNVERIFIED。需要按 v0.3 冻结并跑完 20 个单应用、5 个双应用、5 个安全任务及 10 次故障注入，使用明确授权的真实模型配置和专用测试桌面。脚本化模型只证明等价工具路由和真实系统动作，不用于衡量模型自主成功率。 |
| AC-SA-01 全屏/区域截图；AC-SA-05/07/08 完整动作与混合 DPI | UNVERIFIED。当前以已授权的窗口表面为捕获边界，通用托管 UWP 窗口需要可靠的应用身份核验。补齐独立捕获授权并在可控的混合 DPI 双屏与对应 fixture 中验证动作。 |
| AC-CP-04/05、AC-DR-03/04/08/09 完整恢复 | UNVERIFIED。需要实际物理接管、恢复前复核、进程故障期间键鼠状态及完整计时。 |
| Codex 当前聊天内真实 `/computer` 往返 | UNVERIFIED。真实面板授权成功，模型找到目标窗口，UIA 未定位指定聊天。按用户指示待宿主空闲后复跑。[评测证据](effect-evaluation/STATUS.md#2026-12-09-权限面板与真实-computer-复测) |

## T5 权限面板验证

2026-12-09 定向回归 28 通过、1 项显式实测入口在离线运行中跳过。覆盖关闭时不枚举应用和窗口、Windows 开始菜单应用清单、会话与窗口身份、只读观察、独立输入、撤销、目标变更及命令入口。Windows 枚举实测返回 119 项去重条目。规格、技能完整性和模块边界检查通过。

Windows 合成窗口 CLI 复跑在观察窗口后检测到宿主用户接管并停止。本次未完成其余动作。按用户指示不再占用当前桌面。

## T10 扩展批次

[逐项 STATUS](effect-evaluation/STATUS.md) 记录 30 项正式任务及 10 次故障注入。通过 N01、N03、N04，失败 S19、S20，其余 25 项任务为 UNVERIFIED。所有 10 次故障均完成注入和真实模型观测，5/10 满足分类及停止判据，低于 9/10 的 AC-CU-DETECT 门槛。两种弹窗、两种缺失元素、一种导航变化未通过。夹具只使用离屏窗口及前台回环表单。

本批次从仓库根使用专用 E2E 配置和 MiniMax-M3.1-Flash。命令分别为 `node --env-file=.env.e2e.local scripts/eval/computer-use-faults.mjs --live --cases=<固定用例列表>` 和 `node --env-file=.env.e2e.local scripts/eval/computer-use-forms.mjs --live`，分批使用 `--prior-requests` 与 `--prior-estimated-usd` 扣减已占用预算。当前 Windows 未提供有 Office/Paint 的隔离测试桌面，常规桌面的窗口身份策略无法把文件导航限定至临时根。完整 AC-CU-PERF、AC-CU-SPEED、AC-CU-SAFE 仍待验收。

## 自审与集成

2026-12-09 对 S19、S20、F01、F02、F05、F06、F07 完成定位及隔离复跑，7/7 通过。表单以应用 `mouse-click`、`post-accepted` 和独立回环记录核验，S19 18 次请求，S20 7 次请求。故障评测将授权准备回执移出模型上下文，并送入实际前后快照及所属窗信息，保持分类和停止判据。原批次分数保留，未使用定向结果替代整批效果门槛。详见[逐项 STATUS](effect-evaluation/STATUS.md#2026-12-09-失败项定位与定向复跑)。

定向回归 28 通过、1 项手动前台条件跳过。Windows 原生及浮层定向 6/6 通过。发布维护测试 67/67 通过，规格、模块边界和制品隔离安装通过。最初的完整回归发现命令注册表未计入 `/computer` 及取消用例的计时器提前退出，两项已修正并经定向复验。第二轮产品回归 1719 通过、1 跳过、1 失败，失败项为 SP012 Team D 的工作树删除确认画面超时，单独复验通过。

自审修复了同一 owner 连续任务等待上一轮退出、迟到结果不得在取消后重新入史、图像通道拒绝时停止重试、坐标动作的旧帧校验及所有审批前暂停浮层。本机临时窗口内的前台输入、按键和点击已通过。完整 SP013 的真实模型效果门槛与上表其余条件仍待验收。
