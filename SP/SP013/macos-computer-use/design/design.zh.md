# macOS Computer Use 补充能力设计

2026-12-15 · SP013 · draft（Agent 自审对象）· [需求](../requirements.md) · [计划](plan.zh.md)

## 1. 方案摘要

1. **执行层源码进仓（0.13.5）**：把 Peekaboo（MIT，固定 commit `67080734f7e5b18527092e284fcdb2f8b013c0dd`）的自动化核心源码快照进 `src/computer/macos/engine/`：
   - `Core/PeekabooFoundation`、`Core/PeekabooProtocols`、`Core/PeekabooAutomationKit`（仅 Sources）；
   - `AXorcist` 子模块源码（提交 `192906f44700948e29c3568d32c685c19516d190`）；
   - SwiftPM 依赖源码 `swift-algorithms`（1.2.1 / `87e50f483c54e6efd60e885f7f5aa946cee68023`）、`swift-log`（1.17.2 / `c7413d967b97aae67c46452bf7645bdb7b200e8e`）；
   - 保留根 LICENSE、各依赖许可、`PROVENANCE.md`、`THIRD_PARTY.md`、逐文件 SHA-256/来源清单。
   不复制 App、CLI、AgentRuntime、Provider、MCP 工具层、Browser、daemon/Bridge、Visualizer/UICore、测试夹具；不建 Git submodule；来源清单随制品分发。
2. **私有 Swift helper**：`src/computer/macos/engine/Helper/Sources/main.swift` 作为唯一可执行目标 `budingx-computer-helper`，使用 AutomationKit 服务（`ApplicationService`、`WindowManagementService`、`ScreenCaptureService`、`UIAutomationService`、`SnapshotManager`、`ScreenService`、`PermissionsService`、`OCRService`）实现本仓工具操作；行分隔 JSON 协议（请求 `{id,op,params}`，响应 `{id,ok,result,error}`）。helper 无网络、无上游配置/凭据、无 shell/agent/provider/browser/daemon，不持久化除内部快照管理所需外的工作数据，启动目录由宿主私有目录指定。
3. **Node 平台抽象**：
   - `src/computer/macos/`（Node）新增 helper 协议客户端、macOS native driver、macOS connector 与工具描述/映射；`src/tui/computer-mcp.ts` / `runtime.ts` 按平台选择 Windows（现有 `createWincuConnector`/Windows-MCP 回退）或 macOS backend。
   - `src/computer/windows-mcp.ts` 继续承担产品授权/窗口/观察/日志/急停/供给逻辑，抽象成平台无关 Computer 工具宿主；macOS 复用同一实例逻辑，仅替换 native driver、connector 与 overlay（macOS 本轮使用无副作用占位 overlay）。
   - `application-inventory`、`config`（应用路径/身份）、`tools.ts`、`errors.ts`、`commands`、`computer-permissions-panel`、`overlay` 按平台分支，macOS 使用 `.app` bundle 路径与现有 `~/.budingx/computer.json`；`application-inventory` 新增 macOS 应用扫描（`/Applications`、`/System/Applications`、`~/Applications` 及运行中应用）与 helper 启动。
   - 模型工具面统一为 `computer_<short>` 21 个原生工具 + `Computer` 协调工具；Windows 引擎仍以内部 `windows_computer_use_*` 名称通信，宿主在边界映射。用户可见文案去除平台名（Windows/macOS）与 `.exe` 专指。
4. **构建与打包**：`scripts/build-computer-engine.mjs` 在 macOS 上用 SwiftPM 离线构建 release helper 到 `artifacts/computer-engine-macos/budingx-computer-helper` 并写 SHA-256 清单；构建脚本把 helper 放进 `dist/computer/macos/`，源码不要求用户机器有 Swift 工具链。发布工作流新增 macOS 构建 job 并把 artifact 带入 Windows/Linux 验证与发布；Windows/Linux 构建来源不变。
5. **TCC 运行模式**：helper 作为 budingx 子进程在终端/编辑器会话中运行，Screen Recording/Accessibility（及需要时 Event Synthesizing）由该终端/编辑器获得；不要求 Peekaboo App、daemon 或额外签名身份。helper 健康检查返回 TCC 权限状态；缺失时动作以明确错误失败，不静默降级。程序不创建 `~/.peekaboo`。

## 2. 责任、契约与状态

| 项 | 责任方 / 状态 |
| --- | --- |
| 行为拥有者 | Node 宿主：`src/computer/windows-mcp.ts`（授权/窗口/观察/回执/急停）、`tools.ts`（配置/权限面板/应用授权）、`application-inventory.ts`（应用身份）；执行原语：Swift helper + 进仓 AutomationKit |
| 平台契约 | `NativeDesktopDriver`（现有 `ComputerDriver` 子集）提供 windows/displays/inspectWindow/hasProtectedContent/stop/close；`WindowsMcpConnection`（保留类型名以减小改动）提供工具描述、callTool、close |
| 工具协议 | helper 行 JSON：`ping`、`windows`、`displays`、`applications`、`launch`、`snapshot`、`screenshot`、`click`、`double_click`、`move`、`drag`、`scroll`、`type_text`、`keypress`、`focus`、`invoke`、`set_value`、`ocr`、`find`、`element_info`、`accessibility_tree`、`hasProtectedContent`、`activate_window`、`close_window`、`move_window`、`permissions`；`wait`/`wait_for` 由 Node 连接层实现 |
| 状态归属 | 授权/窗口/观察代次/日志/任务在 Node；helper 只持有进程内服务与快照缓存，进程结束即丢失；不使用上游持久化配置/凭据 |
| 错误模型 | helper `{ok:false,error:{code:"invalid"|"not_found"|"permission"|"timeout"|"unsupported"|"failed", message}}`；Node 映射为 `ComputerError`（`invalid/not_found`→TARGET_DENIED，`permission`→PERMISSION_MODE，`timeout`→ACTION_TIMEOUT，其余→HELPER_CRASHED）；动作派发后的失败由宿主按未确认处理 |
| 取消/急停 | 宿主 `close()`/`stop()` 终止 helper 进程并清理监听；挂起请求按异常结束；宿主按未确认语义刷新观察，不自动重放 |

## 3. 关键实现细节

### 3.1 工具与坐标

- 公共工具名：`Computer` + `computer_<short>`（21 个）。`nativeToolShortName()` 同时识别 Windows 引擎内部前缀 `windows_computer_use_` 与中性前缀 `computer_`；`makeNativeTool` 的 handler 名使用 `computer_<short>`，调用引擎时使用原始描述符名。
- 坐标：helper/窗口 bounds 使用 macOS 全局左上逻辑点；Node 宿主保留现有模型契约（屏幕坐标默认，`coordinateSpace=image` 按最新截图像素与窗口 bounds 比例换算），对 macOS 即换算到逻辑点；RediScale 由 Peekaboo 捕获引擎处理（CaptureScalePreference.logical1x）。
- 快照：helper 每次 `snapshot`/`accessibility_tree`/`find` 创建快照管理器快照、捕获窗口、`detectElements(in:snapshotId:windowContext:)` 并保存元素 ID→快照映射；动作使用对应快照 ID 调 `UIAutomationService`；`screenshot` 只捕获返回 PNG 与元数据；`element_info` 与 `find` 从最新快照/元素缓存解析。
- `validateObservation` 适配平台：macOS 截图元数据 `screenshot.method = "window"`；保留对来源/窗口/降级/失败/预算溢出字段的拒绝规则。

### 3.2 行为映射要点

- `click`/`double_click`：`ClickTarget.elementId`（带快照）或 `.coordinates(CGPoint)`→`ClickType.single/double/right/middle`。
- `type_text`：`UIAutomationService.type(text:target:clearExisting:typingDelay:snapshotId:)`，目标为空时使用最近快照/当前焦点；忽略 Windows 专属 `method/focusMode/restoreClipboard` 但接受参数。
- `keypress`：把 `keys`/`thenKeys` 逐 chord 映射到 `hotkey(keys:holdDuration:)`（cmd/ctrl/alt/option/shift/return/enter/esc/tab 等别名）；`chordsSent` 计入结果。
- `scroll`：元素目标或窗口内坐标（需最新快照）→ `ScrollRequest`；`drag`：首末点→`DragOperationRequest`；`move`：`moveMouse`。
- `focus`：`focusExactElementWithOutcome(target:.elementId, snapshotId:, expectedWindowIdentity: SystemIdentityResolver.windowMutationIdentity(windowID:), expectedWindowBounds:)`（缺失身份时返回预派发拒绝）；`invoke`：`performAction(target:actionName: AXPress/AXExpand/AXCollapse)`；`set_value`：`setValue(target: UIElementValue.string(value))`。
- `activate_window`：`restoreWindow`（若 minimized）+ `focusWindow(windowId)`；`close_window`：`closeWindow(target:.windowId)`；`move_window`：`moveWindow(target:.windowId,to:)`。
- `ocr`：`OCRService.recognizeText` 输出文本与屏幕坐标矩形；`snapshot` 元素带 role/label/value/bounds/enabled/focused（secure text field 不返回值）。
- `hasProtectedContent`：用 `inspectAccessibilityTree` 检查 AXSecureTextField/密码角色；无法读取时 fail closed。

### 3.3 平台切换、配置与安装

- `runtime.ts`：`platform === 'darwin'` 时创建 `createMacComputerBackend(home)`，`connect`/`nativeDriver`/`inventory`/`launchApp` 使用该 backend；`BUDINGX_COMPUTER_BACKEND=upstream` 仍只用于 Windows。provisioning 的 ensureRuntime 在 macOS 仅校验 helper 资源存在/可执行并快速返回 ready，沿用既有进度面板。
- `computerAppPath`/`applicationPath`：Windows 保持原逻辑；macOS 接受绝对 `.app` 路径（posix 规范化、排除终端/编辑器/自身等）；`matchesApplication` 支持去除 `.app` 名称。配置结构不新增字段；`applicationPermissions` 路径在 macOS 存 `.app` 路径；`localFileIdentity` 在 macOS 使用 bundle 路径 stat 结果。
- 应用扫描：Node 扫描常见应用目录（深度受限）合并 helper 返回的运行中应用；`registered` 表示路径存在可启动；启动通过 helper `ApplicationService.launchApplication(request: applicationIdentifier: path, activates: false)`，宿主仍只允许已授权/登记应用。
- overlay.ts：Windows 现有 PowerShell 浮层保持；darwin 返回无副作用 overlay（prepare/show/close 立即 resolve），不改变现有命令与急停路径；在限制中说明。
- 文案/名称：清理用户可见的 "Windows"、`.exe`、`windows_computer_use_` 展示；`PRODUCT.md`、README 与帮助同步为跨平台说明；系统能力块改称「Computer Use」。

## 4. 失败、取消与恢复

- helper 启动失败/资源缺失：供给/工具准备失败返回明确错误，不降级为 Windows 调用；无关普通聊天继续可用。
- TCC 缺失：helper `permissions`/动作返回 `permission` 错误并带缺失项说明；宿主显示可执行错误，不产生副作用。
- helper 崩溃/超时/急停：Node 连接层 reject 所有 pending、杀进程；宿主将任务标记需要重新观察/未确认，后续动作不能盲目重放；下次调用重新启动 helper。
- macOS 上不支持的后台/浮层/专用特性不暴露新的入口，用户可见行为与现有 Windows 前台受控一致。

## 5. 验证层级

- Windows 本地：Node 单测（平台路径/配置、macOS helper 协议客户端用 fixture、工具名/文案、授权回归、全量回归）、`npm run build`、`npm test`、交叉验证门禁。
- macOS CI（托管 runner）：Swift helper 编译、复制脚本/哈希清单校验；因无 TCC 自动化授权，不把 CI 编译当作真机操作通过。
- 真机 macOS 15+（本轮环境不具备，标 UNVERIFIED）：TCC 授权、每个工具、窗口/多屏/Retina 坐标、OCR、停止/崩溃恢复、更新后的权限保持。

## 6. 自审

- 许可：根仓/子模块 MIT，依赖 Apache-2.0；保留许可与版权，记录来源，不沿用上游签名身份/Team ID/更新器。
- 安全：宿主边界不外包给 helper；helper 只接受宿主给出的目标与参数；不引入网络/shell/AI provider；敏感字段不返回值；无上游凭据/配置读取。
- 兼容：Windows 行为除统一平台无关工具名/文案外保持不变；旧的 internal 引擎协议名不变；配置 schema 不变。
- 用户约束：0.13.5 交付；不依赖上游；可照搬源码；不新增 macOS 命令/权限页；用户只需知道 CLI 操作电脑。
- 结论：通过自审，按 plan.zh.md 实施。
