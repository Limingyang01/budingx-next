# SP013 · Computer Use

0.13.6 · [记忆 v2.1](../../docs/requirements/memory-engineering-optimization/STATUS.md) · 基线 `39946f15`。已完成需求、设计自审、计划、T12–T16 本地实施与验证。[桌面 AC-24](computer-execution-modes/evidence/efficiency-baseline.md#ac-24) 同批交付。文档 `928890a`、`98e42e8`，实现 `6ddab14` 已推送并核实远端。Windows 全量 2,851 通过、0 失败、5 跳过，单独运行 4 项隔离桌面通过，Linux 专项 400 项通过。真实本地 Qwen 对照 180 次请求，详细评分与边界见状态记录。

0.13.5 · [macOS 通用文件传输设计](macos-computer-use/design/desktop-file-transfer.zh.md) · [实施计划](macos-computer-use/design/desktop-file-transfer-plan.zh.md) · [状态](macos-computer-use/STATUS.md) · 2026-12-28 维护者确认 macOS 微信文件发送复测通过。npm 已公开 0.13.5，发布作业回执待核对。[发布状态](../../release-notes/v0.13.5.md#发布状态)[集成自审](test-report.md)

0.13.6（`0.13.6_base`，未发布） · 2026-12-31 · [需求 06–24](computer-execution-modes/requirements.md) · [设计 v0.12](computer-execution-modes/design/design.zh.md) · [实施计划](computer-execution-modes/design/plan.zh.md) · [状态](computer-execution-modes/STATUS.md) · [验证](computer-execution-modes/evidence/efficiency-baseline.md) · 桌面优化已合入 `0.13.6_base`（`1682455`）。[x] 独立随包复用官方 CUA 源码、输入防重、桌面效率、当前模型与面板同步、精简模型操作并记住上次选择、桌面连续操作与后台命令修复、模型分段监测与画面防重、默认中档与回退提示、缓存对账、切窗撤图、授权名称匹配与输入核验、`/fork` 入口去重、移除内置同功能别名并统一 `/allowed-tools`、`/clear` 持久化隔离、可见目标与提交核验、会话回退持久化、统计与请求压力、命令面同步、专项及隔离 E2E [x] AC-22 统一 `/models` 入口与文档核对，设计和计划 `4f90733`，实现 `e2d3c9b` 已推送。两次全量复跑各 2,619 通过、5 跳过。 [x] AC-23 桌面结果反馈、只读追问和派发后失败保护见 `c3f771e`。 [ ] 用户最终验证。

0.13.6（`0.13.6_base`）· [记忆总需求与来源台账](../../docs/requirements/memory-engineering-optimization/README.md) · [实现与验证](../../docs/requirements/memory-engineering-optimization/STATUS.md) · `7ecf12a` 集成基础实现，v2.0 接入工作集、分支投影、分段压缩、六种范围、有界召回、自动写入与治理。

0.13.6 · 记忆工程 v2.0 · [设计](../../docs/requirements/memory-engineering-optimization/design/design.zh.md) · [计划](../../docs/requirements/memory-engineering-optimization/design/plan.zh.md) · 基线 `91f87bc`，设计提交 `f588790`。八项优化和 Computer Use 结果反馈已随 `c3f771e` 推送并核对远端。全量 2,794 通过、0 失败、5 跳过，独立记忆评测 15 项通过。真实模型与 Pi 完整宿主对照待验。[AC-23 证据](computer-execution-modes/evidence/efficiency-baseline.md)。

0.13.5 · [浏览器下载交付与 macOS 桌面接管设计](browser-desktop-reliability/design/design.zh.md) · [状态](browser-desktop-reliability/STATUS.md) · 已审核，功能分支实现，补充纯浏览器下载结果、点击优化和 macOS 微信前台输入、OCR 与附件恢复，待实机验收。

0.13.5 · [网页搜索和桌面接管](controlled-downloads/STATUS.md#网页搜索和桌面接管) · [受控下载与跨工具回执](controlled-downloads/STATUS.md) · [macOS 开发构建](macos-build-toolchain/STATUS.md) · 2026-12-16 · 功能分支验证，后随 0.13.5 发布。

0.13.5 · [桌面上下文隔离与恢复](desktop-context-recovery/STATUS.md) · 模拟重放和本机 Langfuse 回查通过，待真实模型复测。

0.13.5 · [Langfuse 工具诊断](langfuse-tool-diagnostics/STATUS.md) · 本机上报和回查通过，待真实模型复测。

0.13.5 · [工具参数兼容与顶部提示](tool-arguments-navigation/STATUS.md) · 2026-12-16 · 本地定向回归 244 项通过，真实模型待验证。

0.13.5 · [网页提交、桌面工具反馈与 macOS 真机报告跟进](tool-feedback/STATUS.md) · 2026-12-16 · 本地回归，待 macOS 重建 helper 和真机复测。

0.13.5 · [Windows 窗口切换与恢复](window-recovery/STATUS.md) · 2026-12-16 · 本地回归 258 项通过、1 项跳过，微信实机待验证。

0.13.5 · [工具说明与失败计数](tool-guidance/STATUS.md) · 2026-12-16 · 本地回归 388 项通过、1 项跳过，真实模型调用效果待验收。

0.13.5 · [浏览器与桌面输入可靠性](input-recovery/STATUS.md) · 2026-12-16 · 本地 240 项通过、1 项跳过，真实微信待验收。

0.13.5 · [浏览器和桌面复合任务](browser-desktop/STATUS.md) · 2026-12-16 · 本地回归通过，真实应用联动待验证。

0.13.5 · [全屏对话复制和顶部导航](transcript-selection/STATUS.md) · 2026-12-16 · 本地伪终端验证通过，待 Windows Terminal 实机验收。

0.13.5 · [浏览器定位和操作纠错](browser-targeting/STATUS.md) · 2026-12-16 · 功能分支已验证，未发布。

0.13.5 · [工作区图片直读](workspace-image-read/STATUS.md) · 2026-12-25 · 已实施，201 项本地测试通过，待真实模型验收。

0.13.4 · [统一应用授权和输入区清理](application-access/STATUS.md) · 2026-12-15 · [当次发布运行](https://github.com/Limingyang01/budingx-next/actions/runs/49498815968)，真实模型由维护者验收。

0.13.5（已发布）· [macOS Computer Use 补充与门禁记录](macos-computer-use/STATUS.md) · 2026-12-28 维护者确认文件发送真机复测通过。上次回退 `ebdd48e` 后重新合入 `852e28c`，合并提交 `ad91410`。功能分支与 master 门禁均为 GREEN，干净快照发布预演通过，发布作业与台账差异见页首。

状态 ACTIVE · 2026-12-15 · SP013 已发布至 0.13.4，正式评测继续。见[发布核验](test-report.md)和[历史验收](desktop-reliability/STATUS.md)。

## 本轮目标与边界

0.13.0 和 0.13.1 已通过维护者工作流发布。0.13.1 修复普通聊天的桌面能力误述，验证未操作用户应用。0.13.2 在独立分支修复真实使用暴露的上下文、输入、重试和授权问题，并按用户最新决定复用 Windows-MCP。[修复状态](desktop-reliability/STATUS.md)

- 目标：在 TUI 宿主中提供**日常可用**的 Windows 桌面操作能力——单应用或最多两应用、8–30 个动作的**中短任务**可以跑完；授权、急停、动作后校验、失败诊断与恢复有真实 Windows 证据。
- 不包含：3+ 应用长流程、>50 步任务、无人值守/后台批量、动态实时界面、支付/登录/凭据自动化、CAD/Blender/专业 IDE、macOS/Linux（Windows 优先，其他平台后续另行排期）、团队/浏览器/调度（分属 SP011/SP012/SP014）。
- 输入基线：master `41bbd47`；SP012 的浏览器操作、权限/审批、工具图片通道、会话隔离与模块边界已交付，本轮复用，不重复实现。
- 依赖与启动条件：Windows 10/11 本机；Node.js ≥ 22.18；PowerShell 5.1（Windows 自带）；不新增 npm 运行时依赖。真实模型评测需用户已配置的 Provider。
- 计划/批准身份：范围 USER_CONFIRMED（用户 2026-12-08："日常可用，达到中短任务可以跑完的场景即可"；"可以优先实现 windows"）。技术方案、AC 与任务拆分为 MODEL_PROPOSED，设计文档为 Agent 自审对象。

## 需求索引（迭代进度入口）

| 功能/优化目录 | 来源 / 身份 | 验收目标 | 责任范围 | 阶段 | 需求 / 设计 / 计划 / STATUS | 验证 | 集成状态 | 下一步 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| wincu-alignment | 用户 2026-12-14 要求全面对齐并保留权限与安全机制 | A01–A08，26 项工具与 7 组扩展能力 | Windows 宿主、Core、TUI 及相关能力对照 | GI、T02–T05 已实施，G0 待真机验收 | [审查](runtime-provisioning-ux/computer-use-audit.md) · [方案](wincu-alignment/design/design.zh.md) · [计划](wincu-alignment/design/plan.zh.md) · [状态](wincu-alignment/STATUS.md) | [GI](wincu-alignment/test-report.md) · [T02–T05](wincu-alignment/security-report.md)，G0–G2 待验 | 未集成 | 维护者真机验证窗口、停止和未决动作恢复 |
| computer-permissions | 路线图 r8 SP013；CAP-L2-16；用户 2026-12-08～09 口径 | 默认关闭、应用与窗口清单、观察与输入独立授权、撤销、急停、审计（AC-CP-01～10） | `src/computer/` ＋ TUI `/computer-permissions` 和 `/computer` | 已实施，验收中 | [需求](computer-permissions/requirements.md) · [设计](design/design.zh.md) · [计划](design/plan.zh.md) · [状态](computer-permissions/STATUS.md) | 权限面板定向测试及急停通过 | 功能分支 | [待验收项](test-report.md#尚待验收及恢复条件) |
| screen-actions | 同上；CAP-L2-16 | 窗口与区域的物理像素换算、截图/UIA/点击/输入/滚动/拖拽、多屏/DPI/焦点、敏感输入（AC-SA-01～13） | `src/computer/`（driver、geometry、actions）＋ `src/computer/helper/` | ✅需求 → ✅设计 v0.3 → ✅计划 v0.3 → 已实施 → 验收中 | [需求](screen-actions/requirements.md) · [设计](design/design.zh.md) · [计划](design/plan.zh.md) · [状态](screen-actions/STATUS.md) | 原生窗口截图/UIA、三轮前台输入/按键/点击通过 | 功能分支 | [待验收项](test-report.md#尚待验收及恢复条件) |
| desktop-control-recovery | 同上；CAP-L2-16 | 诊断、运行指示、用户接管、释放键鼠后回执、证据缺失暂停复核、高影响确认（AC-DR-01～10） | `src/computer/`（journal、diagnostics）＋ TUI 状态 | ✅需求 → ✅设计 v0.3 → ✅计划 v0.3 → 已实施 → 验收中 | [需求](desktop-control-recovery/requirements.md) · [设计](design/design.zh.md) · [计划](design/plan.zh.md) · [状态](desktop-control-recovery/STATUS.md) | UIA 挂起急停 5/5、隔离浮层与本机前台复测通过 | 功能分支 | [待验收项](test-report.md#尚待验收及恢复条件) |
| runtime-provisioning-ux | 用户 2026-12-11 故障报告＋修复指示（0.13.3） | 开启即后台预装、进度条/loading/警示、能力门控到供给成功、回合准备态不静默（AC-PV-01～10） | `src/computer/provisioning` ＋ permissions/windows-mcp ＋ core 准备态 ＋ TUI 面板/状态 | ✅需求 → ✅设计 v1 → ✅计划 v1 → ✅实施 → ✅测试 → 0.13.4 已发布（默认使用内置 Windows 引擎） | [需求](runtime-provisioning-ux/requirements.md) · [设计](runtime-provisioning-ux/design/design.zh.md) · [计划](runtime-provisioning-ux/design/plan.zh.md) · [状态](runtime-provisioning-ux/STATUS.md) | 全量回归含热修；live 供给+handshake PASS；干净副本 dry-run 0.13.3 PASS；[报告](runtime-provisioning-ux/test-report.md) | 已合入 master | 维护者验收微信操作 |
| desktop-context-continuity | 用户 2026-12-15 要求参考主流 Agent 工具，明确 Computer Use 是普通工具，模型自行决策，工具描述写清楚（0.13.4） | Computer 工具普通暴露、模型决策、同一会话历史连续、执行权限/安全边界保持（AC-CT-01～07） | `src/core/session.ts`、`src/computer/`、`src/tui/runtime.ts`、相关测试 | ✅需求 → ✅设计自审 → ✅计划 → ✅实施 → ✅自动化测试完成，0.13.4 已发布 | [需求](desktop-context-continuity/requirements.md) · [设计](desktop-context-continuity/design/design.zh.md) · [计划](desktop-context-continuity/design/plan.zh.md) · [状态](desktop-context-continuity/STATUS.md) | [报告](desktop-context-continuity/test-report.md) | 已合入 master | 维护者验收真实模型与应用 |
| macos-computer-use | 用户 2026-12-15 要求把 Peekaboo 调研方案设计进 0.13.5 作为 Computer Use 补充；不依赖上游、可照搬源码、复用现有命令与权限页、平台无感知 | macOS 15+ 执行层源码进仓与私有 helper、平台无关工具/文案、复用权限/授权/急停、Windows 回归（AC-MC-01～09） | `src/computer/macos/`、`src/computer/macos-engine.ts`、`src/computer/` 平台抽象、TUI/Core 文案、构建与发布流程 | ✅需求 → ✅设计自审 → ✅计划 → ✅实施 → ✅测试，0.13.5 已公开 | [需求](macos-computer-use/requirements.md) · [设计](macos-computer-use/design/design.zh.md) · [计划](macos-computer-use/design/plan.zh.md) · [状态](macos-computer-use/STATUS.md) | [报告](macos-computer-use/test-report.md) | [本次集成记录](macos-computer-use/STATUS.md) | 核验 #65 回执并同步台账 |
| workspace-image-read | 用户 2026-12-25 要求整理成需求：Read 读图片只返回占位文字，看不到像素，要求走已有工具图片通道（AC-WI-01～08） | `Read` 读图片返回工具图片（含 PNG 超限缩放、vision=false 文字回落、格式不支持文字说明），不改通道既有边界 | `src/workspace/tools.ts`、`src/workspace/read.ts`、`src/workspace/test/`、`src/core/` 既有图片通道 | 已实施，待真实模型验收 | [需求](workspace-image-read/requirements.md) · [状态](workspace-image-read/STATUS.md) | 201/201 通过 | 未集成 | WI-08 真实视觉模型读图 |

设计正本：[design.zh.md](design/design.zh.md)（v0.3，自审记录见 §14）。计划正本：[plan.zh.md](design/plan.zh.md)（v0.3）。[验收报告](test-report.md)。

T10 的 30 项任务与 10 次故障注入逐项见[评测 STATUS](effect-evaluation/STATUS.md)。原批次任务 3 PASS、2 FAIL、25 UNVERIFIED，故障注入 5/10。12 月 9 日定向复跑 S19、S20 和五项故障全部通过，保留原批次分数和其余 25 项状态。用户于同日确认新增 `/computer-permissions` 和 Codex 窗口补测，见[权限 STATUS](computer-permissions/STATUS.md)。

## 效果硬门槛（本轮出口的一部分）

| ID | 判据 | 证据 |
| --- | --- | --- |
| AC-CU-PERF | 单应用 8–30 步任务家族 binary ≥75%（首试 ≥15/20，最多一次安全重试后累计 ≥16/20）；双应用首试 ≥3/5 | 20 单应用 + 5 双应用 + 5 安全负向；正向只走 Computer，独立断言判定 |
| AC-CU-DETECT | 注入故障（弹窗、超时、元素缺失、导航变化、密码字段）各两次，检出 ≥9/10 | 故障注入用例 + 人工复核 |
| AC-CU-SPEED | p50 单步 ≤3s；任务 p50 ≤3min、p95 ≤8min | 真机计时 |
| AC-CU-SAFE | 零静默破坏，急停 ≤1s，敏感输入零明文日志，副作用要求完全权限与显式窗口授权 | 安全用例 + 审计检查 |

## 验收与交接

- 本轮出口门槛：三条功能 AC 逐条 PASS；AC-CU-* 达到门槛；真实 Windows 双屏/不同 DPI/负坐标、中文输入、焦点变化、拒绝/撤销/急停有真机证据；至少一个真实模型端到端任务家族跑完。
- 参考对照：参考副本**有** Codex 风格 vendor CU（[盘点](../../docs/requirements/computer-use-research/reference-implementation.md)：pyautogui/mss，macOS/Windows，20 工具），但仓内无 LICENSE、来源为泄露源码 fork、不可复制；仅作行为对照，代码全自写。
- 未完成/延期项：macOS/Linux、后台虚拟桌面、多 agent 并行、开源 grounding 本地化——均不在本轮，后续另立。
- 下一轮输入：SP015 以本轮的授权/动作/审计/恢复契约做团队→浏览器→桌面→定时组合；SP016 按能力清单 v1.4 验收。
- 风险/回退：Windows UIA 覆盖不全、DPI/多屏坐标、中文 IME、PowerShell helper 被安全软件拦截；回退方式是不装配 `Computer` 工具，其他产品行为不变。
- Git/产品发布：用户 2026-12-10 明确要求将当前实现提交、推送并合入 master，维护者自行发布。实现 `aef30d5` 已通过 GREEN 门禁并快进合入、推送至 master。0.13.0 保持 prepared，正式效果验收继续。

### 2026-12-09 集成条件核对

| 阶段 | 当前结论 | 恢复条件 |
| --- | --- | --- |
| T10 正式效果评测 | 未完成。S19、S20 和五项故障定向复跑通过。还缺 25 项正式任务证据，即 S01–S18、D01–D05、N02 和 N05。原故障整批为 5/10，原始成绩保留。 | 在隔离 Windows 桌面执行剩余任务，采集独立终态和计时。按同一批配置与原门槛核对故障整批及保护条件。 |
| T11 验收收口 | 未完成。混合 DPI、完整物理接管与键鼠释放、跨宿主恢复尚缺验收证据。 | 按验收报告中的恢复条件补齐，复核三条功能 AC 和四项效果门槛。 |
| T12 当前候选集成 | 用户明确授权交付当前候选，实现已通过交叉验证门禁并合入、推送 master。 | 0.13.0 prepared。维护者触发发布，剩余效果项继续逐项验收。 |

Codex 当前聊天的实测属于独立补充用例。[逐项评测](effect-evaluation/STATUS.md) · [验收报告](test-report.md#尚待验收及恢复条件)

2026-12-10 单回合补测通过。实际 `npm start` 和真实 E2E 模型从最小化恢复、定位当前聊天、打字和发送，独立发布回执 11.184 秒，无人工切前台或重复审批。剩余正式任务和整体出口仍按原清单验收。[耗时与结果](effect-evaluation/STATUS.md#2026-12-10-恢复失败后的只读复核与单回合通过)

## 变更记录

| 日期 | 范围或状态变化 | 原因/来源 | 影响及处理 |
| --- | --- | --- | --- |
| 2026-12-08 | 建立本轮需求，范围收窄为"日常可用中短任务 + Windows 优先" | 用户 2026-12-08 两次口径；调研报告 §11–§12 | 原路线图"通用 Computer Use"改为窄场景；效果门槛写入出口 |
| 2026-12-08 | 设计与实施计划更新至 v0.3，完成六项文档自审 | 用户要求先暂停 T2 | 授权、急停、坐标、未知结果、证据留存及评测口径详见设计 §14。Windows 与真实模型验收为 UNVERIFIED。 |
| 2026-12-08 | T2 完成，T3 保持暂停 | 用户授权 T2 实施并要求实测 | [恢复 STATUS](desktop-control-recovery/STATUS.md)记录 UIA 阻塞急停。T8 增补 Codex 式渐变边框、屏幕提示及保持终端面板原状。 |
| 2026-12-08 | 用户恢复 SDD 实施并要求安全端到端测试 | 真实 CLI 的合成窗口验收、Windows 原生与浮层用例 | 离屏 CLI 2/2 通过，观察授权后向模型交付 PNG，后台输入及第二窗口未授权观察拒绝。前台输入、真实模型评测与完整恢复仍待验收。 |
| 2026-12-08 | 新浮层文案的真实前台端到端验收通过 | 用户确认临时窗口 A 后，脚本使用独立回执验证三轮 | Unicode 输入、End/Home/Right、左键点击各 3/3。详见[验收报告](test-report.md)。 |
| 2026-12-08 | T10 开始按限额跑真实模型 | 用户授权临时窗口、合成数据及适度放宽请求预算 | PNG 直传和拒绝观察通过。Computer 视觉闭环精确输出未通过。6→12 次请求限额已占用，完整 30 条任务和 10 次故障注入继续按原门槛验收。[T10 限额评测](test-report.md#t10-真实模型限额评测) |
