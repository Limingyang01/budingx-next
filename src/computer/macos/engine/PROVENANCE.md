# Budingx macOS engine

本目录是 [openclaw/Peekaboo](https://github.com/openclaw/Peekaboo) 自动化核心的源码快照，供本仓私有 macOS Computer Use helper 离线构建。运行时不连接或依赖上游仓库、npm 包、Homebrew 或预编译二进制。

- 上游根仓 commit：`67080734f7e5b18527092e284fcdb2f8b013c0dd`（v4.9.12，2026-12-13）；根许可 MIT，Copyright (c) 2025 Peter Steinberger，见 `LICENSE`。
- 复制的源码：
  - `Core/PeekabooFoundation`（仅 Sources；移除 TestSupport）；
  - `Core/PeekabooProtocols`（仅 Sources）；
  - `Core/PeekabooAutomationKit`（仅生产 Sources，移除测试、TestSupport 与未使用服务文件）；
  - `Dependencies/AXorcist`（子模块 `192906f44700948e29c3568d32c685c19516d190` 的 Sources/AXorcist，MIT）；
  - `Dependencies/swift-algorithms`（1.2.1 / `87e50f483c54e6efd60e885f7f5aa946cee68023`，Apache-2.0；仅 Algorithms 源码，省略依赖 swift-numerics 的 `RandomSample.swift`）；
  - `Dependencies/swift-log`（1.17.2 / `c7413d967b97aae67c46452bf7645bdb7b200e8e`，Apache-2.0；仅 Logging 源码）。
- 本地调整 ObservationOCRService.swift 的小字识别高度与 Vision 语言优先级，仅选当前识别模式支持的简体中文、繁体中文及英语，不可用时沿用系统默认。上游 MIT 许可与版权信息不变。
- DialogService+FileDialogs.swift 为已准备附件复用精确窗口文件导航、选中项校验及打开操作，增加原面板复核，排除另存为路径。
- BackgroundInputDriver.swift 在前台精确窗口缺少可操作 AX 目标时复用已有 WindowRoutedPointerDriver 单击路径。仅在派发前选择一次，不对已调用的 AX 动作重试。
- 本地裁剪/修改（见 `sources.json` 的 `modifications`）：
  - 用本仓最小 SwiftPM manifest 替换上游 manifest，移除 App/CLI/AgentRuntime/Provider/MCP/Browser/daemon/Bridge/Visualizer/UICore/测试与测试支撑目标；仅保留私有 helper 所需库目标和本仓 `Helper/Sources/`。
  - `BudingxDataPaths.swift` 与 SnapshotManager/FileService/DesktopOperationLaneCoordinator 改用 `BUDINGX_COMPUTER_DATA_DIR` 私有数据目录，避免读写上游 `~/.peekaboo`。
  - ScreenCaptureKit 锁/能力文件名从 `boo.peekaboo` 改为 `budingx.computer`（临时目录下协调文件）；未改动 Apple 系统框架调用和自动化语义。
  - `Helper/Sources/BudingxComputerHelper.swift`、`Helper/Sources/TaskOverlay.swift` 与 `Helper/Tests/` 为本仓独立编写的私有 helper 入口、协议适配、AppKit 浮层与测试，不属于上游源码。
- 上游运行模式中与签名信任、Team ID 白名单、Bridge/daemon、Ed25519 回执、Provider 凭据、自动更新相关的逻辑未被复制或启用。
- 逐文件 SHA-256 与上游文件对应关系（未修改文件使用上游 blob SHA-1，本地修改/新增文件标记）见 `sources.json`。重新生成：`node scripts/computer-macos-provenance.mjs`。
- 构建：在 macOS 15+ 且 Swift 6.2+ 环境运行 `node scripts/build-macos-helper.mjs`（或 `npm run build`）；产物只应放在 `artifacts/`，不要提交构建输出。更新随包运行时文件时同步 `scripts/computer-engine-files.mjs`、`scripts/release/tarball.mjs` 与本目录许可/来源文件。
