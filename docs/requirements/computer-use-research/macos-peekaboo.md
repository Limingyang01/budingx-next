# macOS Computer Use 前置调研：Peekaboo 作为执行层来源

状态：调研报告 draft，**不是需求正本，不授权开发**｜日期：2026-12-15｜检索/上游基线：2026-12-15，[openclaw/Peekaboo](https://github.com/openclaw/Peekaboo) `main` @ `67080734f7e5b18527092e284fcdb2f8b013c0dd`（release v4.9.12，2026-12-13）

关联：[Computer Use 开源调研](research.md)、[参考仓实现盘点](reference-implementation.md)、[SP013 Computer Use](../../../SP/SP013/requirements-summary.md)、[产品说明书](../../../PRODUCT.md)。

> 结论提前：**Peekaboo 适合作为本仓 macOS Computer Use 的「执行层源码来源」，但不适合整仓照搬或依赖上游发行物。** 推荐只把它的自动化核心（`PeekabooAutomationKit` + `PeekabooFoundation` + `PeekabooProtocols` + `AXorcist` 及其 1–2 个 Swift 依赖）按 wincu 模式源码进仓、记录来源与许可，由本仓 CI 编译成私有 helper；Node 宿主继续持有权限、窗口授权、观察新鲜度、日志和急停逻辑。CLI 命令、权限页、工具面与文案保持与平台无关，用户不需要知道当前是 Windows 还是 macOS。

---

## 0. 用户约束（2026-12-15 确认）

| ID | 约束 | 身份 |
| --- | --- | --- |
| C-1 | 调研 Peekaboo 作为本仓 macOS Computer Use 是否合适 | USER_CONFIRMED |
| C-2 | 不依赖上游；可以照搬源码（与 Windows 内置引擎相同模式） | USER_CONFIRMED |
| C-3 | macOS 不新增 CLI 命令和权限页面，复用 Windows 现有 `/computer`、`/computer-permissions` 入口与交互 | USER_CONFIRMED |
| C-4 | 用户对 Computer Use 里的 Windows / macOS 操作无感知，只需要知道 CLI 在操作自己的电脑；CLI、工具面、权限面板和文案不暴露平台差异 | USER_CONFIRMED |
| C-5 | 技术选型、照搬范围与集成方式是调研结论 | MODEL_PROPOSED |

C-4 的边界：macOS 系统自身的 TCC 授权弹窗和「系统设置」页面无法由产品消除，但产品不额外增加自己的平台专属入口、页面、命令或命名。

---

## 1. 本仓现状（Windows 已实现的事实）

- 当前 Computer Use 仅 `win32` 可用：
  - `src/computer/tools.ts`、`src/computer/application-inventory.ts`、`src/computer/config.ts`、`src/computer/overlay.ts`、`src/computer/mcp-runtime.ts`、`src/computer/windows-driver.ts`、`src/tui/computer-mcp.ts` 等均有 `win32` 硬编码或 Windows 专用实现。
  - `src/computer/permissions.ts` 通过 `platformSupported` 控制是否暴露能力；`platformSupported` 当前只在 Windows 为真。
- 默认执行层是源码进仓的 wincu 快照：`src/computer/engine/`（[PROVENANCE.md](../../../src/computer/engine/PROVENANCE.md) 记录来自 `dsh-computer-use-win v0.6.11`，MIT；Node MCP + PowerShell/C# helper，原生组件由本仓 CI 在 `windows-latest` 上构建，不引入上游 DLL）。
- Node 宿主（`src/computer/windows-mcp.ts` 及相关 permission/tool 代码）负责：
  - 应用级授权（拒绝 / 仅本次 / 始终允许）、权限面板、撤销；
  - 只操作已授权窗口、窗口身份与边界校验、观察新鲜度、敏感界面保护；
  - 任务日志、未确认语义、急停/超时、输入校验与结果规整；
  - 后台供给（provisioning）状态机与面板进度。
- 模型可见工具：
  - `Computer` 协调工具（`status`/`windows`/`displays`/`snapshot`/`screenshot`/`click`/`type`/`key`/`scroll`/`drag`/`activate`/`launch`/`assert`/`stop` 等 action）；
  - 原生桌面工具由引擎提供，共 21 个（`snapshot`、`screenshot`、`click`、`double_click`、`move`、`drag`、`scroll`、`type_text`、`keypress`、`focus`、`invoke`、`set_value`、`wait`、`wait_for`、`ocr`、`find`、`element_info`、`accessibility_tree`、`activate_window`、`close_window`、`move_window`）；当前 MCP 工具名带 `windows_computer_use_` 前缀，产品侧再映射为 `Computer<native>` 描述。
- 发布链路目前没有 macOS 任务：`.github/workflows/publish-tui.yml` 只在 `windows-latest` 构建原生引擎、在 Windows + Ubuntu 验证；`src/tui/package.json` 未声明 `os` 限制，产品运行包只依赖 Node 与自带资源。
- 用户可见文案仍写 Windows（例如 HELP 的「操作已授权的 Windows 窗口」、错误「Computer Use 需要 Windows 交互会话」、`/computer-permissions` 里的 `.exe` 路径提示）。按 C-3/C-4，后续实现 macOS 时需在**共享层**统一成平台无关说法，而不是复制一套 macOS 命令/页面。

---

## 2. Peekaboo 事实盘点

### 2.1 仓库身份与许可

| 项 | 事实 |
| --- | --- |
| 仓库 | [openclaw/Peekaboo](https://github.com/openclaw/Peekaboo)（原 steipete/peekaboo），主分支 `main` |
| 版本 | release [v4.9.12](https://github.com/openclaw/Peekaboo/releases/tag/v4.9.12)（2026-12-13）；`package.json` 版本 `4.9.12` |
| 活跃度（检索日） | 5,619 stars、430 forks、8 open issues；最近 push 2026-12-13 |
| 根许可 | [MIT](https://github.com/openclaw/Peekaboo/blob/main/LICENSE)，Copyright (c) 2025 Peter Steinberger |
| 子模块许可 | 5 个子模块仓库均为 MIT：AXorcist / Tachikoma（openclaw，Copyright 2025/2026 Peter Steinberger）、Commander / TauTUI / Swiftdansi（steipete） |
| 形态 | macOS CLI（`peekaboo`）+ 菜单栏 App（`Peekaboo.app`）+ stdio MCP server（`peekaboo mcp`）+ 可复用 daemon / Bridge host |
| npm 包 | `@steipete/peekaboo` 4.9.12，`os: darwin`，`cpu: arm64/x64`，解包大小约 **79.5 MB**（tarball 约 31.2 MB） |

> 许可结论：根仓与直接子模块均为 MIT，**允许照搬源码并要求保留版权与许可声明**；SwiftPM 依赖需逐项登记（`swift-algorithms`、`swift-log` 为 Apache-2.0）。照搬不是法律洁净室结论，须按本仓 `THIRD-PARTY-NOTICES.md` 记录来源、许可和处理方式；不复制其 App 的 Sparkle、签名信任配置等。

### 2.2 平台与构建门槛

- 发布 CLI/App 与 `Apps/CLI` 包要求 **macOS 15.0+**；根包与内部核心库 manifest 声明 macOS 14（公共库 metadata），但文档明确屏幕捕获、AX、Spaces、输入等核心自动化依赖 Sequoia，实际按 15.0+ 支持。
- 源码构建：**Swift 6.2+**（CI 用 Xcode 27 / Swift 6.4 编译，`swift-tools-version: 6.2`）；完整上游构建还需要 Python 3.9+、Node 22.13+、pnpm、SwiftLint/SwiftFormat 等仓库脚本工具（核心 Swift 编译不需要 Node）。
- 上游构建依赖子模块 + SwiftPM 依赖 + 仓库内 workspace 初始化脚本（`scripts/setup-swift-workspace.py`）；CLI 链接 `Commander`、`swift-sdk`、`Spinner`、`TauTUI`、`PeekabooCore`、`PeekabooVisualizer`、`Tachikoma`、`Swiftdansi` 等。
- 发布物：universal CLI tarball 31.2 MB、arm64 tarball 15.0 MB、App zip 42.5 MB、dmg 47.4 MB（2026-12-13 资产清单）。
- 源码规模（GitHub tree，不含子模块）：总计约 **42.2 MB / 2,774 文件**，其中 Swift 2,124 文件 25.1 MB；仓库 `.git` 体积约 650 MB。
  - `Core/PeekabooAutomationKit`：624 个 Swift 文件 7.2 MB（含约 362 个 Sources 文件 3.74 MB）；
  - `Core/PeekabooCore`：695 个 Swift 文件 10.8 MB（含 AgentRuntime、MCP、Browser、Bridge 等）；
  - `Apps/CLI`：568 个 Swift 文件 5.8 MB；
  - `Apps/Mac`、`Apps/Playground`、`Apps/PeekabooInspector` 另计；
  - `AXorcist` 子模块（提交 `192906f`）：183 个 Swift 文件，Sources 126 文件约 0.84 MB。

### 2.3 能力覆盖（对照本仓现有工具面）

Peekaboo 的自动化能力明显覆盖本仓现有工具；但名字、参数和返回语义不同，需要薄适配层。

| 本仓现有能力 | Peekaboo 对应能力 | 适配说明 |
| --- | --- | --- |
| `snapshot`（UI 树 + 元素 id） | `see` / `inspect_ui`（AX 树 + 快照 id + 可选截图/元素表） | `see` 默认附截图；`inspect_ui` 只做 AX；均支持 `fresh` 强制新遍历 |
| `screenshot` | `image` / `see`（`capture_engine`: auto/modern/classic） | 支持按 app/window/屏幕/ROI；输出坐标上下文 |
| `accessibility_tree` | `inspect_ui` / `see` | 本仓的深度/节点预算需适配 |
| `find` / `element_info` | `see` / `inspect_ui` 的元素查询、AX 查询能力 | 本仓语义需在 helper 内做匹配/整理 |
| `click` / `double_click` | `click`（元素 `on` / 查询 / 坐标；double/right/middle/hold） | 背景走 AX，前台/坐标可走合成事件；快照引用校验严格 |
| `move` | `move` | 明确要求前台权限 + 合成事件权限 |
| `drag` | `drag` | 背景仅限精确窗口内，前台支持跨窗口/修饰键 |
| `scroll` | `scroll` | 背景 AX/精确窗口；前台 smooth/delayed 需显式同意 |
| `type_text` | `type`（支持 `clear`；AXValue 或事件送达） | MCP 背景打字要求新鲜的精确窗口快照 |
| `keypress` | `press`（chord 序列） | 背景需要快照引用，前台需显式同意 |
| `focus` / `activate_window` | `window focus` / `app focus` / 窗口/进程选择 | 操作以窗口/进程身份绑定 |
| `invoke` | `action`（AXPress 等命名 AX action） | |
| `set_value` | `set-value` | 仅可写 AX 值 |
| `close_window` / `move_window` | `window close` / `move` / `resize` / `set-bounds` | 关闭回退 Cmd-W 需前台；移动/调整有进程代际校验 |
| `wait` / `wait_for` | `sleep`；`click.query.wait_for`；其余需 helper 轮询 `see`/`inspect_ui` | 本仓 `WaitFor` 语义需适配 |
| `ocr` | `see --ocr` / OCR 元数据（Apple Vision 本地识别） | OCR 文本标记为不可直接操作，坐标走像素证据 |
| `displays` / `windows` / `app` 清单 | `screen list` / `window list` / `app list` | 应用清单需映射到本仓的授权标识 |
| 应用启动 | `app launch`（支持 bundle id/名称） | 本仓仍要求已登记应用授权 |
| 停止/健康 | 取消与 `permissions status`、`health` 类接口 | 急停由本仓宿主驱动 |

Peekaboo **额外**具备本仓不需要或暂不暴露的能力：agent 自然语言循环、AI Provider 视觉问答、浏览器 MCP（Chrome DevTools）、Spaces/Stage Manager、菜单栏/菜单/对话框/Dock 细粒度操作、剪贴板策略、视觉反馈 App、daemon/Bridge 签名信任链等。这些不属于本仓现有 Computer Use 工具面，C-4 要求不通过新增入口暴露给用户。

### 2.4 权限、安全与运行形态（关键事实）

- **macOS TCC 权限**：Screen Recording（必需，截图/窗口捕获）、Accessibility（必需，窗口/菜单/元素操作）、Event Synthesizing（可选；后台键盘、精确窗口滚轮、前台合成指针输入等）。不要求 Apple Events Automation 权限；剪贴板读取在 macOS 15.4+ 另有独立策略。
- **权限归属**：TCC 跟随真正执行捕获/输入的进程。Peekaboo 的 CLI 进程本地模式需要运行它的终端/编辑器已获授权；经 Bridge/daemon/App 路由时授权属于被选中的 host 进程。文档特别说明升级更换签名（3.9.6）会让 macOS 将其视为新的 TCC 客户端，需要重新授权。
- **默认安全姿态**：MCP/Agent 默认 background-only，前台操作需要显式 `--foreground` / `foreground: true` 或服务器级 `--allow-foreground`；快照引用 `ps1_...` 由生产者绑定；精确窗口/进程代际/边界/焦点校验贯穿动作前后；不可确认的派发标记 retry-unsafe。
- **运行形态**：
  - 本地 CLI/进程内：无需 daemon/App；MCP stdio 模式不发布 socket，只保留进程内支持。
  - 可复用 daemon / App Bridge：自签/未签名构建不能隐式使用受信任 daemon/Bridge（需 `PEEKABOO_ALLOW_UNSIGNED_DAEMON=1` 等开发开关），Bridge 按 Apple Team ID 白名单验证调用方；这套签名信任链绑定的是 OpenClaw Foundation，本仓照搬后不能沿用也不能依赖。
  - 捕获引擎：`auto` 优先 classic（CoreGraphics/CGWindowList）再尝试 modern（ScreenCaptureKit）；ScreenCaptureKit 存在进程所有权租约/并发互斥逻辑，原生截图超时并不必然中止底层调用。
- **数据/配置**：上游默认 `~/.peekaboo` 保存 provider 凭据和设置，`~/Library/Application Support/Peekaboo/` 下放 socket 等。照搬后不得读写 `~/.peekaboo`，不得带入上游凭据、配置或遥测。

---

## 3. 适配性判断

### 3.1 合适的部分

1. **许可允许**：MIT（根仓与子模块），保留声明即可源码进仓、修改、构建和再分发。
2. **能力完整**：截图、AX 树/元素、点击/输入/滚动/拖拽、窗口/应用/OCR、权限检查等核心原语齐全，覆盖本仓 21 个原生工具面所需基础；其中后台 AX 送达、元素快照绑定、精确窗口/进程代际校验与本仓现有安全方向一致且更成熟，可作为实现参照或直接复用核心服务。
3. **与「不依赖上游」可兼容**：所需核心是 Swift 源码 + 少量 SwiftPM 依赖，可以固定快照后将源码与依赖一起进仓，由本仓 CI 编译，运行时零上游网络/包/二进制依赖。
4. **运行时可无 App/daemon**：进程内/stdio 模式对 TCC 只依赖终端/编辑器授权，不需要用户安装 Peekaboo、Homebrew 或额外 App；这符合 C-3/C-4 的「无感知」目标。

### 3.2 不合适/需避免的部分

1. **不能整仓照搬**：仓库 42 MB 源码（含测试）/ 2,124 个 Swift 文件、5 个子模块和大量 SwiftPM 依赖，当前 npm 解包 79.5 MB；其中绝大多数（AgentRuntime、AI Provider、MCP 工具层、浏览器、App/Sparkle、daemon/Bridge 签名信任）与本仓 macOS 执行层无关，直接带入会显著增加体积、攻击面、审计和维护成本，并与本仓已有权限/工具策略冲突。
2. **不能依赖上游**：不能 `npx @steipete/peekaboo`、`brew install` 或运行时调用上游二进制；不能构建时动态拉上游源码（除非在仓库固定并记录）；需要照搬的子模块也要变成普通源码快照（本仓 AGENTS 禁止新增 Git submodule）。
3. **签名/TCC 身份需重新设计**：上游 CLI 内嵌 Info.plist、以 OpenClaw Foundation 签名，升级签名会改变 TCC 客户端；本仓不能沿用。进程本地模式下应依赖运行 budingx 的终端/编辑器 TCC 授权（和 Peekaboo 本地模式事实一致），或另行设计自有签名 App，但后者不符合「不开额外页面/App」的轻量目标，需实测。
4. **需要审计和改动的上游耦合**：
   - `PeekabooAutomationKit` 内含 Spaces/Stage Manager（含 `SpaceCGSPrivateAPI` 等私有/未公开 API）和其他非本仓工具面能力；照搬时要裁剪或保证不启用、不暴露。
   - `PeekabooAutomationKit` 的 ScreenCaptureKit 所有权租约按进程名/签名扫描同用户 Peekaboo 进程；照搬后进程名/标识不同，需改名/适配或优先走 classic 引擎。
   - 需要排查所有对 `~/.peekaboo`、Application Support/Peekaboo、上游日志/配置/遥测/AI Provider 的引用并移除或改接本仓私有数据目录。
   - Swift 6.2 并发（`MainActor` 默认隔离等）和 `unsafeFlags`、Info.plist 链接参数需要本仓自己的构建配置。
5. **工具面不完全等价**：本仓 `find`、`element_info`、`wait_for`、部分 `focus`/`close_window` 语义需要 Swift 薄适配；macOS 坐标为逻辑点 + Retina 缩放（Peekaboo 坐标约定为全局左上逻辑点，并提供 `coordinate_context`），与 Windows 物理像素/DPI 语义不同，Node 宿主必须保持模型可见坐标约定一致并做换算。
6. **平台下限**：按上游发布口径 macOS 15.0+；更低版本需要额外移植验证，不能默认支持。
7. **CI 与验证缺口**：本仓现有 CI 无 macOS runner，无法提供 TCC 自动化授权；宿主/GitHub 托管 runner 无法验证真实屏幕捕获、AX 和输入，必须真机验收并接受自动化测试只覆盖协议/单元层。

### 3.3 C-4「用户无感知」的落点

| 层面 | 要求 | 当前差距/待办 |
| --- | --- | --- |
| CLI 命令与快捷键 | 只保留 `/computer`、`/computer stop`、`/computer resolve`、`/computer-permissions`，macOS 不新增入口 | 现有命令文案含 "Windows 窗口"、"Windows 交互会话"、`.exe` 提示，需改成平台无关或按宿主 OS 动态但表述不暴露 OS（建议统一平台无关） |
| 权限页面 | 复用同一权限面板、应用授权流程、开关与撤销；macOS 上仅应用标识从 `.exe` 路径变为 `.app` bundle/路径 | `application-inventory.ts`、面板文案与授权格式当前仅 Windows；`config.ts` 的路径规范化仅 Win 路径 |
| 工具面 | 模型看到的工具名/参数/描述保持同一套，不带平台前缀，不出现 "windows_computer_use" 等词 | 当前引擎 MCP 名带 `windows_computer_use_` 前缀，`windows-mcp.ts` 的提示/错误含 "windows"；实现前需确定统一命名/别名策略（这是对共享层的修改，不只是 macOS 新增） |
| 错误与诊断 | 面向用户的错误只说明电脑操作/权限/目标窗口，不说明是 Windows 还是 macOS；平台细节进日志 | 现有 `COMPUTER_ERROR` 文案如「需要 Windows 交互会话」需中性化 |
| 数据与配置 | 继续使用 `~/.budingx/computer.json` 等现有路径与结构；macOS 不创建 `~/.peekaboo`，不暴露 Peekaboo 品牌 | 照搬源码必须清除上游路径与品牌配置；`application-inventory.ts` 的 Windows 路径识别需平台抽象 |
| 供给体验 | 沿用 `provisioning` 后台预装/进度/门控，macOS helper 随包提供无需用户安装工具链或上游运行时 | 需新增 macOS 构建产物与打包校验，面板流程复用现有 provisioning |

---

## 4. 推荐方案（MODEL_PROPOSED）

### 4.1 推荐：源码快照裁剪 + 自建薄 Swift helper（与 Windows 同构）

**纳入源码进仓的最小集合**（来自上游固定 commit `67080734...`）：

| 复制项 | 用途 | 许可 |
| --- | --- | --- |
| `Core/PeekabooFoundation`（Sources 约 34 文件） | 基础类型/错误/值类型 | MIT（根仓） |
| `Core/PeekabooProtocols`（2 个 Sources 文件） | 跨模块协议/模型 | MIT（根仓） |
| `Core/PeekabooAutomationKit`（Sources 约 362 文件，不含 Tests/TestSupport） | 捕获、X 观察、输入、应用/窗口/菜单/快照服务 | MIT（根仓） |
| `AXorcist` 源码子模块（提交 `192906f`，Sources 126 文件约 0.84 MB） | 可访问性（AXUIElement）封装、权限/元素操作 | MIT（openclaw/AXorcist） |
| SwiftPM 依赖：`swift-algorithms`（固定版本）、`swift-log`（AXorcist 的 Logging 依赖；固定版本） | 算法与日志 | Apache-2.0（保留许可证与声明） |

说明：以上是 `PeekabooAutomationKit/Package.swift` 在裁剪 `PeekabooCore` 后所需的全部生产依赖（Foundation/Protocols 无第三方依赖；AXorcist 库目标依赖 swift-log）。不复制 `Commander`/`Tachikoma`/`TauTUI`/`Swiftdansi`/`swift-sdk`/`Spinner`/`swift-subprocess`/`swift-configuration`/`swift-async-algorithms`/`swift-system`/`swift-collections`，因为推荐路径不编译 CLI、MCP 工具层、AgentRuntime 或 Browser。

**明确排除**：

- `Apps/Mac`（含 Sparkle 与 App 签名）、`Apps/PeekabooInspector`、`Apps/Playground`、`Apps/CLI`；
- `Core/PeekabooCore`（`PeekabooAgentRuntime`、`PeekabooAutomation` 配置/AI 解析、`PeekabooBridge`、MCP Tools/Server、Browser MCP、Agent 循环）；
- `PeekabooVisualizer`/`PeekabooUICore`（视觉反馈 App 组件）、上游文档/图标/脚本/测试夹具（除少量必要单元测试外）；
- pekaboo 的 daemon/Bridge/socket、签名 Team ID 校验、Ed25519 回执链、自动更新、Provider 凭据与 `~/.peekaboo` 配置；
- `Spaces`、`GameBridge`、菜单栏/对话框/Dock 等本仓现有工具面不需要的服务（若留在源码中必须确认不编译进最终 helper，或裁剪掉，尤其私有 API 文件）。

**新增/改动的本仓组件（实施阶段才做）**：

1. `src/computer/macos/`（拟新增）：放置上述源码快照、`PROVENANCE.md`、`LICENSE`、逐文件来源清单（风格对齐 `src/computer/engine/sources.json`）；
2. 私有 Swift 可执行 helper（建议名称与本仓相关，如 `budingx-macos-helper`，不沿用 Peekaboo 名称）：用源码快照直接调用 AutomationKit 服务，暴露与 Windows 引擎等价的私有 stdio 协议（优先复用现有 MCP JSON-RPC/工具 schema 形状），实现本仓现有 21 个桌面能力及 `ControlStatus`/健康检查；**不包含** agent/provider/network/browser/配置持久化；
3. `src/computer/` 平台抽象：把 `platformSupported`、应用清单、应用授权标识、路径规范化、overlay、driver、错误文案、配置文件访问改为平台无关 + 平台实现（Windows 行为保持不变）；`windows-driver.ts` 的 Windows 类型（`hwnd` 等）在内部保留，对外 identity 增加平台中性的 `windowId/pid/processStartedAt/path`（macOS：CGWindowID + PID + 进程启动时间 + bundle 路径）；
4. `src/tui/runtime.ts` / `src/tui/computer-mcp.ts` 选择 macOS connector，复用现有 `createWindowsMcpToolHost` 的授权/观察/停止/日志逻辑（重命名/抽象为平台无关宿主）或等价共用实现，确保 `/computer*` 命令和 `/computer-permissions` 面板代码路径完全一致；
5. Swift 构建接入 CI：新增 macOS job 编译 universal（arm64 + x86_64）release helper，校验哈希清单，随 dist 打包；生成 provenance/许可清单；**不**在用户机器上要求 Swift/Xcode/Homebrew/上游下载；
6. 错误与文案统一去平台化；`PRODUCT.md` 在真正实现后按文档约定同步更新（本轮调研不修改）。

### 4.2 结构

```text
模型
  └─ 现有 Computer 协调工具 / 原生桌面工具（名称、schema、描述跨平台统一）
       └─ Node Computer 宿主（本仓自有，跨平台共享）
            ├─ 应用授权 / TCC 检查提示 / 配置 ~/.budingx/computer.json
            ├─ 窗口授权、观察新鲜度、敏感界面保护、日志、急停、供给状态机
            ├─ 与平台无关的 driver/adapter
            ├─ Windows：现有 Node MCP 引擎（wincu 源码快照 + 本仓原生 DLL）
            └─ macOS：新 connector → stdio
                 └─ 本仓私有 Swift helper（编译自进仓的 Peekaboo 自动化核心源码）
                      └─ AXorcist/AXUIElement + CoreGraphics/ScreenCaptureKit + CGEvent/AX 动作 + Apple Vision OCR
```

### 4.3 与现有 Windows 实现的关键差异

| 维度 | Windows（已有） | macOS（拟新增） |
| --- | --- | --- |
| 编译产物 | .NET/PowerShell 组件在 Windows CI 构建 | Swift helper 在 macOS CI 构建；用户环境无需 Swift |
| 系统权限 | 无 OS 级 TCC；应用授权 + 交互桌面 | OS TCC（Screen Recording + Accessibility，必要时 Event Synthesizing）由终端/编辑器等宿主进程获得；产品仍走现有应用授权与面板，不新增页面 |
| 应用标识 | `.exe` 路径 | `.app` bundle/路径（及 bundle id）；配置结构保持 `computer.json` 并对旧数据兼容 |
| 输入送达 | UIA 优先 + 合成输入 | AX 后台动作（AXPress/AXValue/精确窗口）优先 + 前台合成输入；本仓工具语义不变 |
| 坐标 | 物理像素 / 截图坐标换算 | 逻辑点 + Retina；helper 返回坐标上下文，Node 宿主保持现有「截图坐标 / 屏幕坐标」模型契约并内部换算 |
| 停止/超时 | UIA worker 可终止 + 宿主状态机 | 需可取消/可终止的 Swift worker；AX/合成调用可能卡住，宿主按未确认处理并可重启 helper |
| 视觉提示 | PowerShell/C# 浮层 | 需自写轻量 AppKit/CALayer 浮层（不使用 Peekaboo.app）；保持与 Windows 相同的显示语义 |

### 4.4 不推荐的两条路线

| 方案 | 做法 | 判断 |
| --- | --- | --- |
| B. 整仓/整套 CLI 源码照搬 | 复制根仓 + 子模块 + CLI/Core，CI 构建 `peekaboo` 二进制，macOS 后端调用 `peekaboo mcp` 或 CLI | 原型最快，但带入 ~5.8 MB CLI 源码、AgentRuntime/AI Provider/MCP 工具层/Browser/视觉反馈和大量依赖；npm 体积与安全审计成本高（上游 npm 已 79.5 MB）；其签名信任链、配置文件、工具策略与本仓冲突，需要大面积二次裁剪；**不作为首选** |
| C. 运行时依赖上游发行物 | `npx @steipete/peekaboo`、brew 或下载上游二进制 | 明确违反 C-2「不依赖上游」，且引入版本漂移、TCC 身份/签名信任与供应链风险；**不采用** |
| D. 完全自研 Swift 执行层 | 不照搬 Peekaboo，自己封装 AX/CaptureKit/CGEvent | 控制力最强，但重复造已成熟且有 MIT 许可的底层实现，AX 细节和可靠性成本高；可作为备选而非首选 |

### 4.5 许可与来源合规

- 根仓和子模块是 MIT：保留上游 `LICENSE` 与版权声明（Peter Steinberger 2025/2026 等）；本仓新增的修改也按 MIT 发布。
- swift-algorithms、swift-log 是 Apache-2.0：保留 LICENSE/NOTICE，写入 `THIRD-PARTY-NOTICES.md` 的组件表。
- 源码快照应记录：上游仓库、commit `67080734f7e5b18527092e284fcdb2f8b013c0dd`、子模块 SHA、每个已复制文件的 blob/hash、本仓本地修改说明（类似 `sources.json` + `PROVENANCE.md`），并随 npm 制品分发相应许可文本。
- 不把 `budingx` 产品标注为 Peekaboo 官方发行版；产品命名与 CLI 保持自有、中性（C-4）。

---

## 5. 风险与未验证项

| 项 | 现状/风险 | 恢复验证条件 |
| --- | --- | --- |
| macOS 真机运行 | 本会话和本仓 CI 环境均为 Windows/Linux，**全部 macOS 运行时行为 UNVERIFIED** | 在 macOS 15+ 真机由终端授予 Screen Recording + Accessibility（必要时 Event Synthesizing），逐项运行 helper 工具冒烟与真实模型任务 |
| TCC 归属与持久性 | 进程本地 helper 依赖终端/编辑器 TCC 授权；不同终端/VS Code/tmux/launchd 行为需实测；签名变更/自建二进制可能影响 TCC 身份 | 真机记录「从终端/编辑器启动」与「从后台/launchd 启动」两种路径的授权与失败表现；失败必须给明确可执行提示，不静默返回壁纸/空图 |
| Swift 工具链/CI | 需要 macOS CI 与 Swift 6.2+（上游用 Xcode 27/Swift 6.4）；GitHub 托管 runner 版本、arm64 交叉编译、universal 构建与体积未验证 | 在目标 CI runner 实际构建 universal helper 并记录体积、启动耗时与哈希校验；若 runner 不具备 Swift 6.2+ 需固定工具链 |
| 打包体积/发布 | 上游 npm 解包 79.5 MB、universal CLI tar 31.2 MB；本仓若单包附带 universal Swift helper 预计十 MB 级（精确值未测），会影响所有平台下载 | 原型实测 helper 与 Swift runtime 依赖体积；决定单包载荷还是可选平台包（如平台 optionalDependencies），并同步发布/安装门禁 |
| 上游耦合审计 | AutomationKit 含 Spaces 私有 API、Peekaboo 进程名/路径/品牌引用、SCK 所有权租约、配置路径等，尚未逐文件审计 | 实施前做逐文件依赖/路径/私有 API 清单并裁剪；确认不读写 `~/.peekaboo`、不访问网络、不带入 provider 配置 |
| 工具语义缺口 | `find`、`element_info`、`wait_for`、`focus`、`close_window`、统一坐标约定等需 Swift 或 Node 适配 | 按现有 21 个原生工具 + Computer 协调工具逐项建立 AC 与真机行为回归 |
| 急停/挂起 | AX 原生调用不可保证受超时约束；Peekaboo 文档亦说明超时不一定停止底层调用 | 真机注入 AX 挂起/慢响应，验证 helper 可被终止重启、宿主未确认语义、已派发动作不重放 |
| 安全边界 | 需确认复制代码后仍遵守本仓：只操作授权窗口、禁止终端/自身/敏感界面、不读密码值、不把模型输入当路径/参数 | Node 宿主行为测试 + 真机敏感字段/未授权窗口负向用例 |
| 平台下限 | 上游发布要求 macOS 15.0+；更老版本不在既有证据内 | 产品明示支持范围；若要 14.x 需单独评估与实测（不默认承诺） |
| 文档与用户感知 | 现有 Windows 文案/工具前缀违背 C-4，尚未中性化；本轮只记录约束不修改实现 | 设计阶段列出用户可见字符串与工具名清单，统一中性命名/文案并回归 CLI 帮助、权限页、错误信息 |

---

## 6. 调研结论与下一步

1. **是否合适**：合适，但有条件——把 Peekaboo 当作 **macOS 自动化原语与安全机制的源码来源**，而不是产品整体或上游依赖。
2. **照搬建议**：照搬 `PeekabooFoundation` + `PeekabooProtocols` + `PeekabooAutomationKit` + `AXorcist`（含所需 `swift-algorithms`/`swift-log`）源码快照；本仓 CI 构建私有 Swift helper；Node 宿主统一平台抽象并保留现有 Windows 引擎。排除 CLI/App/AgentRuntime/MCP 工具层/Browser/daemon/Bridge/签名信任/AI Provider。
3. **用户感知**：不新增命令、页面、平台专属入口或品牌名；权限面板、应用授权、`/computer*`、`/computer stop`、provisioning 都走现有路径；面向用户的工具名/描述/文案/错误统一平台无关。macOS 系统 TCC 弹窗属系统行为，产品只负责检查与清晰失败提示。
4. **本轮不实施**：只落调研文档与导航链接，不改代码、不改 `PRODUCT.md`（尚无用户可见行为变化）。
5. **下一步（需另起正式 SDD/计划）**：确认 macOS 15.0+ 支持范围与打包策略 → 逐文件审计/裁剪 AutomationKit → 定义跨平台统一工具/文案契约 → 设计并实现 helper + Node macOS connector + 现有权限/供给复用 → macOS CI 构建与真机 TCC/动作/急停验收。

---

## 7. 来源与证据

上游（检索日 2026-12-15）：

- 仓库主页与 README（能力、版本、安装、许可）：<https://github.com/openclaw/Peekaboo>
- 根许可 MIT：<https://github.com/openclaw/Peekaboo/blob/main/LICENSE>
- 平台支持：<https://github.com/openclaw/Peekaboo/blob/main/docs/platform-support.md>
- 构建：<https://github.com/openclaw/Peekaboo/blob/main/docs/building.md>
- 架构与运行形态：<https://github.com/openclaw/Peekaboo/blob/main/docs/ARCHITECTURE.md>
- 权限/TCC：<https://github.com/openclaw/Peekaboo/blob/main/docs/permissions.md>
- 自动化/输入与快照：<https://github.com/openclaw/Peekaboo/blob/main/docs/automation.md>、<https://github.com/openclaw/Peekaboo/blob/main/docs/MCP.md>
- 捕获引擎：<https://github.com/openclaw/Peekaboo/blob/main/docs/engine.md>
- daemon/Bridge 信任与签名：<https://github.com/openclaw/Peekaboo/blob/main/docs/daemon.md>、<https://github.com/openclaw/Peekaboo/blob/main/docs/bridge-host.md>、<https://github.com/openclaw/Peekaboo/blob/main/docs/security.md>
- `Package.swift` 依赖与子模块：`Package.swift`、`Apps/CLI/Package.swift`、`Core/PeekabooAutomationKit/Package.swift`、`Core/PeekabooCore/Package.swift`、`Core/PeekabooExternalDependencies/Package.swift`、`.gitmodules`（同一 commit）
- GitHub API：`repos/openclaw/Peekaboo`、`git/trees/67080734...?...recursive=1`、`releases/latest`；npm registry `@steipete/peekaboo/latest`；子模块仓库许可（AXorcist/Commander/Tachikoma/TauTUI/Swiftdansi）；`apple/swift-algorithms`、`apple/swift-log`（Apache-2.0）
- 上游固定基线：`main` commit `67080734f7e5b18527092e284fcdb2f8b013c0dd`（2026-12-13T13:33:16Z）；子模块提交：AXorcist `192906f44700948e29c3568d32c685c19516d190`、Commander `e8572b84fae01c250d2d54396825a1adf052cb51`、Swiftdansi `b29644fdc0b5601faa4b210e33922c33b5b244f8`、Tachikoma `c17c0ba73434de4ebb78ac51530fdbd818b13f3c`、TauTUI `826d38bcaa401f24312f56e2749efbf657a5a132`

本仓现状（只读对照）：

- `src/computer/engine/PROVENANCE.md`、`src/computer/wincu.ts`、`src/computer/windows-mcp.ts`、`src/computer/tools.ts`、`src/computer/task-input.ts`、`src/computer/permissions.ts`、`src/computer/application-inventory.ts`、`src/computer/overlay.ts`、`src/computer/mcp-runtime.ts`、`src/tui/computer-mcp.ts`、`src/tui/runtime.ts`、`src/tui/commands.ts`、`src/tui/commands/index.ts`
- `.github/workflows/publish-tui.yml`、`package.json`、`src/tui/package.json`、`scripts/computer-engine-files.mjs`
- `docs/requirements/computer-use-research/research.md`、`reference-implementation.md`、`SP/SP013/requirements-summary.md`、`PRODUCT.md`

说明：上游仓库快照大小为 GitHub tree 统计（不含子模块、不包含完整 `.git` 历史）；本仓 Windows 现状仅做只读盘点，未在本次调研中修改任何产品代码或执行 macOS 运行测试。
