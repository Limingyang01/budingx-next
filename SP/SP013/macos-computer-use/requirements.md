# macOS Computer Use 补充能力

2026-12-15 · SP013 · 目标版本 0.13.5 · USER_CONFIRMED（用户要求把 Peekaboo 执行层方案设计进 0.13.5，作为 Computer Use 能力的补充；不依赖上游，可照搬源码；macOS 不新增 CLI 命令和权限页面，复用 Windows 现有入口；用户对 Computer Use 里的 Windows/macOS 操作无感知，只需要知道 CLI 在操作自己的电脑）· MODEL_PROPOSED（具体实现）

## 背景

0.13.4 的 Computer Use 只有 Windows 执行层（wincu 源码进仓 + Node 宿主策略）。前置调研 [macOS Computer Use 前置调研](../../../docs/requirements/computer-use-research/macos-peekaboo.md) 判定 Peekaboo（MIT）的自动化核心适合作为 macOS 执行层源码来源，但不应整仓照搬或依赖上游发行物。

本功能在 0.13.5 补齐 macOS 执行层，并保持用户已在 Windows 上使用的全部入口、权限模型、授权流程和工具能力不变。

## 目标

- macOS 15+ 上通过本仓私有 Swift helper 提供与 Windows 等价的 Computer Use 执行能力：窗口/屏幕发现、观察、截图、点击/双击/移动/拖拽/滚动、输入/按键、元素聚焦/触发/设值、OCR、查找/元素信息/AX 树、等待、激活/关闭/移动窗口、应用清单与启动。
- 照搬 Peekaboo 自动化核心源码快照（`PeekabooFoundation`、`PeekabooProtocols`、`PeekabooAutomationKit`、`AXorcist` 及必要的 `swift-algorithms`、`swift-log`），记录来源/许可；由本仓构建系统编译私有 helper，运行时不安装或连接上游。
- 复用现有平台无关入口与页面：`/computer`、`/computer stop`、`/computer resolve`、`/computer-permissions`、应用授权对话、配置 `~/.budingx/computer.json`、provisioning 体验。macOS 不新增命令、面板或页面。
- 用户对平台无感知：CLI 帮助/状态/错误、权限面板、工具名称与描述、Computer 协调工具文案都不写 Windows 或 macOS 专属内容，用户只看到「CLI 在操作电脑」。
- Node 宿主继续持有全部产品安全边界：完全权限、Computer Use 开关、应用级授权与撤销、授权窗口身份校验、观察新鲜度、敏感界面保护、任务日志、未确认语义、急停/超时与引擎生命周期。

## 非目标

- 不引入上游 npm/Homebrew/二进制运行时依赖，不新增 Git submodule。
- 不复制 Peekaboo 的 App、CLI、AgentRuntime、AI Provider、MCP 工具层、Browser、daemon/Bridge 签名信任链、更新器、配置与凭据存储。
- 不新增 macOS 专属命令、权限页面、应用浮层交互或后台并行 Computer Use；前台受控、单任务语义与 Windows 一致。
- 不保证本轮在有真机 macOS 环境验证（当前环境为 Windows）；macOS 运行时编译与真机行为按 AC-MC-09 记录 UNVERIFIED 和恢复条件。

## 稳定 AC

- AC-MC-01（平台与入口一致）：`platformSupported` 在 `win32` 和 `darwin` 为真；macOS 复用现有 `/computer`、`/computer stop|resolve`、`/computer-permissions` 及其按键、授权流程、配置路径与 provisioning 状态机；不存在新的 macOS 专属命令/页面入口。
- AC-MC-02（源码进仓与许可）：所需 Peekaboo 自动化核心源码、依赖源码、根 LICENSE、各组件许可和逐文件来源清单进入仓库；`THIRD-PARTY-NOTICES.md` 登记；构建与运行不下载或调用上游包/仓库；不新增子模块，不读写 `~/.peekaboo`、`~/Library/Application Support/Peekaboo`。
- AC-MC-03（工具面一致）：模型可用 `Computer` 协调工具和 21 个原生桌面工具（`computer_snapshot`、`computer_screenshot`、`computer_click`、`computer_double_click`、`computer_move`、`computer_drag`、`computer_scroll`、`computer_type_text`、`computer_keypress`、`computer_focus`、`computer_invoke`、`computer_set_value`、`computer_wait`、`computer_wait_for`、`computer_ocr`、`computer_find`、`computer_element_info`、`computer_accessibility_tree`、`computer_activate_window`、`computer_close_window`、`computer_move_window`）；名称、参数与展示跨平台一致，不出现平台前缀；Windows 引擎内部协议名保留映射。
- AC-MC-04（授权与配置复用）：macOS 应用清单识别 `.app` bundle 路径，`~/.budingx/computer.json` 的开关/应用授权/撤销结构兼容；首次使用应用仍询问「拒绝/仅本次/始终允许」，`/computer-permissions` 列出应用并开关；未授权应用、窗口、终端/自身、敏感界面拒绝操作；provider/配置不写上游目录。
- AC-MC-05（安全与恢复不变量）：macOS 工具调用仍经过 `full_access`、Computer Use 开启、应用授权、授权窗口身份与边界校验、观察新鲜度、未确认语义、日志、急停/撤权/超时；所有效果动作需要先观察；宿主可在急停/关闭时终止 helper 并使待定动作按未确认处理；helper 不提供 shell、任意应用启动或绕过宿主授权的入口。
- AC-MC-06（helper 协议与语义映射）：私有 helper 以行分隔 JSON 协议提供上述操作；snapshot/screenshot 返回 PNG 与带窗口 bounds 的 JSON 元数据；OCR/查找/元素信息/AX 树返回可用元素 ID 与坐标；动作返回 `ok`/结果并正确映射预派发拒绝、超时、权限缺失与不可确认结果；Node 适配层用 Windows 可运行的 fixture helper 测试协议与工具映射。
- AC-MC-07（构建与发布链路）：新增源码复制/构建脚本，macOS CI job 编译 Swift release helper 并产出带哈希清单的 artifact；Windows/Linux/发布验证与产物流程能携带该 helper；不引入上游预编译文件、凭据或用户数据；`npm test`、`npm run build`、`package`/发布门禁保持通过。
- AC-MC-08（无感知文案与回归）：用户可见的 CLI 帮助、状态、错误、权限面板、PRODUCT.md/README 中 Computer Use 说明不再声称仅 Windows；系统能力说明/工具描述不泄露平台；Windows 现有 Computer Use 功能与安全回归（应用授权、窗口校验、观察、停止、回执、普通工具暴露与上下文连续）保持通过；受影响的测试/文档同步。
- AC-MC-09（未验证边界）：macOS 15+ 真机上的 Swift 编译、TCC（Screen Recording/Accessibility/Event Synthesizing）、窗口/AX/输入/OCR、helper 停止与恢复、Retina/多屏坐标需真机证据；未取得时在 STATUS/test-report 明确 UNVERIFIED 及恢复条件，不把 Node fixture 当作真机通过。

## 开放问题（不阻塞推进）

- macOS 15.0+ 为默认支持下限（与上游发布口径一致）；更低版本不在本轮。
- 是否需要后续在 macOS 上增加屏幕浮层/视觉指示：本轮先复用现有 provisioning/状态与急停入口，浮层不作为验收前置。
- macOS 是否需要后续支持后台（不抢焦点）操作：本轮沿用现有前台受控语义。
