# macOS Computer Use 验收报告

2026-12-31 核对：npm 已公开 `budingx@0.13.5`。运行 #65 的发布作业失败，仓库台账待同步。下文保留各阶段当时的验证状态。[公开版本与来源](../../../release-notes/v0.13.5.md#发布状态)

## 2026-12-28 · 验收更新

维护者确认 macOS 微信文件发送场景复测通过。第十六轮的文件行选择、嵌套弹窗归属与停滞处理修复见 `2f5a502`。[双架构原生检查](https://github.com/Limingyang01/budingx-next/actions/runs/52215405782)在 Apple 芯片与 Intel 机器上完成 Swift 编译、XCTest 与协议冒烟。早期各轮的待验项以当时版本为准。完整权限、显示器和异常恢复矩阵仍按第 5 节补测。[0.13.5 集成自审](../test-report.md)

SP013 · 分支 `feature/SP013/0.13.5` · 目标版本 0.13.5（prepared） · [需求](requirements.md) · [设计](design/design.zh.md) · [计划](design/plan.zh.md)

## 2026-12-25 · Windows 和 macOS 统一开发测试入口

在 feature/SP013/0.13.5 拉取最新代码后运行 `npm run dev`。等待任务结束并用 `/exit` 退出，检查 Langfuse 上报成功和失败批次。最近三个回合含桌面调用时，终端会给出脱敏报告路径。本地报告与服务端入库分别核验。

Windows 开发构建、模块边界检查、合成采集自检通过。Langfuse 和观测模块回归 139/139 通过。隔离目录使用模拟构建和测试 CLI，核验 npm 参数透传、模型环境文件、健康检查、OTLP 接收和桌面报告导出。另用实际 TUI 的 `--version` 验证入口。macOS 和 Windows 服务启停采用命令模拟，真实 Docker、Colima、WSL、Langfuse 入库及 Mac 微信投递均为 UNVERIFIED。PRODUCT.md 已更新至 v1.95。

## 2026-12-24 · 第八轮场景 3 文件面板复测

修复提交 `7f4451b`。基线 `f7acc7f` 的脱敏 JSON 记录附件已就绪、前台 sheet 未识别为文件选择器，两次按键被 wrong_chat 拒绝且未调用引擎。随后的滚动失败使弹窗写保护持续到超时。未采集按键内容或 AX 标识，不能断言具体按键与原生面板类型。

- Windows 开发构建通过。桌面、附件、会话与 Langfuse 聚焦测试 253/253。npm test 共 2259 项，2257 通过、2 跳过、0 失败。
- [Intel](https://github.com/Limingyang01/budingx-next/actions/runs/51542487557/job/159294525525) Swift 编译、强制 XCTest 与启动检查通过。[Apple Silicon](https://github.com/Limingyang01/budingx-next/actions/runs/51542487557/job/159294526314) 本次未分配到托管机器，未执行测试。
- 实机使用 npm run dev。观察到 attachmentStage=file_ready 后，若 filePicker=false 且为同一聊天的附属弹窗，可核对截图后单独执行 Cmd+Shift+G。awaiting_picker 代表已请求导航。必须重新观察到 filePicker=true 并确认路径输入控件，才继续输入已核验路径。若仍未识别，请用户协助，不能靠重复尝试推进。
- 回到原会话重新截图核对附件，确认 send_attempted 后只观察 send_recheck 及新消息状态。测试回执不能证明真实文件送达，Mac 微信端到端 UNVERIFIED。

## 2026-12-24 · 第七轮场景 3 修复复测

版本 `feature/SP013/0.13.5` 的 `64d9d30`。基线第七轮用户已验收文本编辑和微信读消息。发送桌面文件时遇到 5 次结果未知的单击，未进入文件选择面板。保留两项已通过场景的通用路径，以最新版本回归结果为准。

- Windows 本地开发构建通过，聚焦 246/246。全仓 npm test 共 2252 项，2250 通过、2 跳过、0 失败。测试使用隔离目录、模拟窗口与协议回执，未发送实际文件。
- [Intel 任务](https://github.com/Limingyang01/budingx-next/actions/runs/51530200189/job/159254464453)的 Swift 构建、强制 XCTest 和 helper 启动检查均通过。[Apple Silicon 任务](https://github.com/Limingyang01/budingx-next/actions/runs/51530200189/job/159254464131)多次未取得托管机器，未执行编译，首次工作流整体未通过。
- 真机复测使用 npm run dev。先检查场景 1、2，再用测试文件和获授权的收件人验证场景 3。单击关注 engineMechanism 与 engineState；出现 partial、indeterminate 或未知结果时先观察，不重试。检查 prepare_attachment、file_ready、picker、path_entered、verify_attachment、send_attempted、send_recheck 及聊天界面中的新文件气泡。缺少证据时不能认定已送达。真机端到端 UNVERIFIED。

## 2026-12-24 · 功能分支重构复测

本节对应 `feature/SP013/0.13.5` 的 `2c57bff`，下文保留初版验收记录。

| 检查 | 结果与范围 |
| --- | --- |
| Windows 开发构建与 Node 全仓测试 | npm test 通过 2247 项，跳过 2 项，失败 0 项。包含 macOS 协议、通用桌面恢复与微信定位聚焦测试 143 项。 |
| [Intel 原生检查](https://github.com/Limingyang01/budingx-next/actions/runs/51504953871/job/159172310561) | Swift 构建、强制 XCTest 和 helper ping 成功。 |
| [Apple Silicon 原生检查](https://github.com/Limingyang01/budingx-next/actions/runs/51504953871/job/159172311821) | 此次未分配到托管机器，任务取消，未执行任何步骤。该次工作流整体未通过。 |
| 真实应用与收件人 | UNVERIFIED。未在真实微信中操作或发送文件。 |

真机复测先在已授权的普通编辑器中验证观察、精确窗口输入、重新观察和旧元素失效。再验证微信快捷操作返回未定位后，通用工具仍可定位和聚焦。发送前要独立核对收件人及文件，不能将引擎派发回执作为对端收到的证据。最后验证停止、撤销权限和不确定动作不重放。

## 1. 范围与结论

本轮按用户要求把 Peekaboo 调研方案落到 0.13.5：macOS 15+ 执行层以源码快照进仓（MIT，`PeekabooFoundation`、`PeekabooProtocols`、`PeekabooAutomationKit`、AXorcist、swift-algorithms、swift-log），本仓私有 Swift helper 由 CI 从该快照编译；Node 宿主复用现有平台无关权限/授权/窗口/观察/回执/急停/供给逻辑，macOS 与 Windows 共用 `/computer*` 命令、`/computer-permissions` 面板和 `computer_*` 原生工具名。没有上游运行时依赖，不新增 macOS 命令/页面，不把平台名暴露给用户。

**分级证据边界**：本地 Node/协议 fixture 与 Windows 既有回归 PASS；macOS CI 源码编译 PASS；**macOS 15+ 真机 TCC、AX、截图/输入、OCR、多屏/Retina、helper 崩溃恢复及真实模型端到端全部 UNVERIFIED**（当前会话环境为 Windows，无 Swift 工具链与 macOS 真机）。本报告不把 fixture 或编译通过当作真机通过。

## 2. AC 逐条结果

| AC | 结论 | 证据 | 说明 |
| --- | --- | --- | --- |
| AC-MC-01 平台与入口一致 | PASS（代码/协议层） | `src/computer/tools.ts` `platformSupported` 包含 `darwin`；`src/tui/runtime.ts` macOS 分支复用 `createComputerToolHost`/`createWindowsMcpToolHost`/同一 provisioning/命令；新增 `src/computer/test/macos-engine.test.mjs` 产品宿主 fixture 用例；既有 `computer-permissions-ui` 回归 | 无新命令/页面；真机入口行为另列 UNVERIFIED |
| AC-MC-02 源码进仓与许可 | PASS | 源码与依赖位于 `src/computer/macos/engine/`，`PROVENANCE.md`、`THIRD-PARTY.md`、`sources.json`（549 文件哈希）、4 份许可；测试校验清单/许可/无上游引用；`scripts/computer-macos-provenance.mjs` 可复算 | `sources.json` 校验 `Package.swift`、`Helper/Sources/main.swift`、`LICENSE` 等哈希；运行时不连上游 |
| AC-MC-03 工具面一致 | PASS | `macComputerToolDescriptors()` 21 个 `computer_*` 工具无平台名；产品宿主测试输出 `Computer` + `computer_*`，无 `windows_computer_use_*`；Windows 既有 native 回归改用公开中性名后通过 | Windows 引擎内部协议名保留在连接器内部映射 |
| AC-MC-04 授权与配置复用 | PASS（本地）/ UNVERIFIED（真机） | `computerAppPath`/`applicationPath` 的 `.app` 路径、排除终端/自身测试；`listMacApplications` 扫描/合并/过滤测试；宿主 fixture 应用授权；配置 schema 未变 | 真机 `/Applications` 扫描、TCC 与首次授权用户体验待真机验证 |
| AC-MC-05 安全与恢复不变量 | PASS（本地/代码）/ UNVERIFIED（真机） | 产品宿主 fixture 验证未观察拒绝、越界坐标拒绝、应用授权与 `BudingxActivate`；保留宿主 `target()`/`unprotected()`/`stop()` 逻辑；helper 协议测试终止挂起子进程与 pending reject；Windows 全量 Computer 回归 | 真机 AX 挂起急停、撤权与 helper 重启恢复待验证 |
| AC-MC-06 helper 协议与语义 | PASS（协议/编译）/ UNVERIFIED（真机） | 行 JSON fixture 测试：目标/路径字段传递、`drag.path` 不被覆盖、`BudingxActivate` 映射、`wait`、错误码映射（permission/not_found/invalid）、超时/中止杀死子进程、driver windows/displays/protectedContent；GitHub macOS 编译通过（见 §3） | 真实 AX/截图/点击/输入/OCR 语义待真机验证 |
| AC-MC-07 构建与发布链路 | PASS（构建脚本/工作流/CI 编译） | `scripts/build-macos-helper.mjs`、`scripts/computer-engine-files.mjs`、`scripts/release/tarball.mjs`、`pack-smoke.mjs`、`.github/workflows/publish-tui.yml` 新增 `native-macos` job + artifact + 冒烟，`workflow.test.mjs` 覆盖；本地 macOS CI 编译通过（见 §3） | 0.13.5 正式发布运行尚未触发；本地合并门禁因无 macOS 产物按脚本约定不要求二进制随本地 tarball |
| AC-MC-08 无感知文案与回归 | PASS | 全量 `npm test` 通过（见 §4）；工具描述断言无 Windows/macOS 字样；命令/面板/错误/核心能力文案已中性化；`PRODUCT.md`、`src/tui/README.md` 同步 | 发布说明与版本准备已同步到 0.13.5 prepared |
| AC-MC-09 未验证边界 | UNVERIFIED | 见 §5 恢复条件 | 当前环境为 Windows，无 macOS 真机；不冒充通过 |

## 3. macOS CI 编译与协议冒烟

- Run [49510047920](https://github.com/Limingyang01/budingx-next/actions/runs/49510047920)（branch `feature/SP013/macos-computer-use`，commit `0363382`）在 `macos-latest` 上完成 `swift --version`、`swift build -c release --package-path src/computer/macos/engine --product budingx-computer-helper`，全部步骤 success。该提交包含完整 vendored 源码、裁剪 manifest 与 `Helper/Sources/main.swift`。
- Run [49512166206](https://github.com/Limingyang01/budingx-next/actions/runs/49512166206)（commit `4d6060a`）在 `macos-latest` 执行 `node scripts/build-macos-helper.mjs`（Swift release 构建、产出 `artifacts/computer-engine-macos/budingx-computer-helper` 与哈希 manifest）及 `ping` 协议冒烟，全部步骤 success。临时编译检查 workflow 在合入前移除，正式 `publish-tui.yml` 的 `native-macos` job 保留同样构建与冒烟步骤。
- 注意：编译通过不代表 helper 能获得 TCC 或完成真实桌面操作；不代表 macOS 上的 Node 测试套件在该 runner 运行通过（verify matrix 仍为 Windows/Ubuntu，macOS 真机待验收）。

## 4. 本地自动化回归

最终门禁结果见本轮交付时 `artifacts/merge-gate/` 报告；本节记录开发期结果并在交付前更新。

- `npm run build`：通过（TypeScript 编译 + Windows 原生引擎校验 + 资源复制；非 macOS 开发构建提示需要 macOS helper artifact）。
- `npm test`（2026-12-15 最终本地运行，日志 `artifacts/macos-final-test.log`）：通过。技能 10/10、规格 11/11、产品单元 1896 项（1894 通过 / 0 失败 / 2 既有跳过）、checks 82/82、langfuse 70/70、release 10/10、merge 10/10，退出码 0。
- 新增/更新定向：`src/computer/test/macos-engine.test.mjs` 9/9 通过（工具面、协议映射、错误、超时/中止、driver、宿主集成、`.app` 路径、应用清单、来源/许可）；`src/computer/test/native-policy.test.mjs` 接受 macOS `method=window` 截图元数据；`src/computer/test/native-recovery.test.mjs` 39/39 通过（公开中性工具名调整后）；`computer-wincu` 2/2；`workflow.test.mjs` 通过；`sp013-computer-permissions-ui.test.mjs` 17/17；`npm run spec:check`、`skills:check`、模块边界检查通过。
- 这些证据只覆盖 Node 适配、fixture 协议、配置/路径/文案与 Windows 回归；不能证明 macOS 执行层效果。

## 5. UNVERIFIED 与恢复条件

| 项 | 状态 | 恢复条件 |
| --- | --- | --- |
| macOS 15+ 真机 Swift helper | UNVERIFIED（仅 macOS CI 编译通过） | 在 macOS 15+ 真机运行 `node scripts/build-macos-helper.mjs` 或使用发布包 helper，执行 `ping`/`permissions` 冒烟 |
| 屏幕录制/辅助功能/事件合成 TCC | UNVERIFIED | 从终端或编辑器启动 budingx，按提示在系统设置授予相应权限；记录各权限缺失/授予后的错误和成功行为及重启保持 |
| 窗口列表/截图/快照/AX 树/OCR | UNVERIFIED | 真机对 AppKit/Electron/WebKit 等授权窗口执行 `computer_snapshot`/`computer_screenshot`/`computer_accessibility_tree`/`computer_ocr`，核对元素 ID、bounds 与 image 坐标换算 |
| 输入/点击/滚动/拖拽/聚焦/触发/赋值/窗口操作 | UNVERIFIED | 真机合成窗口与真实应用执行点击、双击、移动、滚动、拖拽、输入（含中文/IME）、按键、focus/invoke/set_value、activate/close/move；验证敏感字段与未授权窗口拒绝 |
| 前台/焦点/多屏/Retina | UNVERIFIED | 真机多屏与 Retina 环境验证逻辑点坐标、窗口移动后失效重观察、最小化恢复、焦点变化拒绝与切前台 |
| 急停/崩溃/悬停 | UNVERIFIED | 真机注入 AX 挂起/helper 崩溃、`/computer stop`、Esc、撤销授权、关闭会话，验证 pending 拒绝、子进程退出、未确认状态不重放 |
| 真实模型任务与性能 | UNVERIFIED | 真机配置真实 Provider，跑通至少一组桌面任务并记录时延、失败分类与安全边界；不把 fixture 结果当作模型成功率 |
| 0.13.5 正式发布 | npm 已公开，台账仍为 prepared | 核验运行 #65 的回执、签名与独立安装结果，见[发布状态](../../../release-notes/v0.13.5.md#发布状态) |
| macOS 上 Node 全量测试 | UNVERIFIED | 在 macOS 真机/CI runner 安装 Node 22.18+ 后运行 `npm test`，由维护者确认后决定是否加入 verify matrix |

## 6. 已知限制与风险

- macOS 本轮不显示屏幕浮层（`overlay.ts` darwin 为空操作），但 Esc、`/computer stop`、撤销与取消回合仍通过宿主急停路径生效；如需视觉浮层另立需求。
- macOS 沿用现有前台受控语义（宿主 `target(..., foreground)` 校验），不支持后台不抢焦点或多 agent 并行；菜单/对话框/浏览器/剪贴板等非本仓 21 工具能力未开放。
- 上游核心包含 Spaces 私有 API、ScreenCaptureKit 协调逻辑等；本轮只链接自动化核心并在真机验证前不承诺所有上游内部路径不触发。已重定向数据/锁路径到 `BUDINGX_COMPUTER_DATA_DIR`/临时目录，避免 `~/.peekaboo` 与 Application Support/Peekaboo。
- helper 以终端/编辑器的 TCC 身份运行；从 launchd/SSH/后台会话启动可能无 TCC 或无权捕获；表现为明确错误而非静默降级。
- Node fixture 只模拟 helper 线协议，不能证明 Swift `AutomationKit` 调用在真实 macOS 上语义完全匹配；真机失败时按恢复条件修正适配层/来源层并补证据。

## 7. 交付记录

- 功能分支 `feature/SP013/macos-computer-use`（提交 `0363382`、`4d6060a`、`6c19789`）已通过门禁 GREEN 并以合并提交 `1e8d9e15abcc98a35960ac6d38fcb8363a300e2a` 合入 `master`、推送远端；`origin/master` 与本地一致。
- 门禁报告：功能分支 `artifacts/merge-gate/feature-SP013-macos-computer-use-2026-12-15T10-05-15-611Z.md`（GREEN，3 commits / 602 files，禁带路径 0，报告审计 FAIL 行 0、UNVERIFIED 行 11、恢复条件节有）；合入后 master 复跑 `artifacts/merge-gate/master-2026-12-15T10-13-40-635Z.md`（GREEN）。
- 版本：`src/tui/package.json` 0.13.5，台账 prepared，发行说明 `release-notes/v0.13.5.md` 已填写；`npm run version:check` 通过。实际 npm 发布未触发，等待维护者在真机验收后通过 `publish-tui.yml` 手动运行。

## 8. 2026-12-16 发布前修复与复审

基于 master 445652e 在当前工作区复审。修复连续按键目标校验、窗口查询范围、过期元素隔离和快照回收，限制拖动与其他工具参数，避免用不完整 OCR 确认文字消失。复审追加文字输入目标校验，并修正 Find 回退 OCR 时丢失目标的问题。PRODUCT.md 与 0.13.5 发行说明已同步限制，版本仍为 prepared。

- Windows / Node 22.22.0。新增协议回归先复现窗口身份不匹配、OCR 不完整、未支持参数仍派发、连续按键失焦、输入前进程代次变化。最终 TypeScript 编译通过。仓库根目录执行 node --test src/computer/test/*.test.mjs src/tui/test/sp013-computer-permissions-ui.test.mjs scripts/release/workflow.test.mjs 共 165 项，164 通过、0 失败、1 跳过（隔离 Windows 桌面浮层）。550 项源码清单哈希匹配。
- npm run merge:gate 的 7 个步骤通过，报告 artifacts/merge-gate/master-2026-12-16T01-17-34-723Z.md。门禁在最后一项文字输入修复前启动，最终代码的验证以以上聚焦复测为准。当前 master 无 outgoing 提交，门禁的提交范围检查未涵盖工作区差异。
- UNVERIFIED。macOS 构建脚本新增 Swift 快照测试。需在 macOS 15+ 运行 node scripts/build-macos-helper.mjs 并验证窗口切换、进程重启、同 ID 元素跨快照失效、受保护输入、按键中途失焦、长时间轮询内存与 OCR 回退。此前的 macOS 编译记录仅覆盖修复前源码。
