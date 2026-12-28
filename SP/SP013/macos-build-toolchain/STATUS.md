# macOS 开发构建与发布门禁

2026-12-16 · `feature/SP013/0.13.5` · 基线 `2de56e7`

用户提供的 macOS 测试报告中，Command Line Tools 环境的 Swift 产品构建通过，XCTest 导入失败使 npm run dev 在 npm start 前退出。按本次要求修改现有功能分支。未改动用户提供的文档或 Apple 系统工具配置。

本地默认 auto。仅当 xcrun 找不到 xctest 且独立 swiftc 导入探针明确缺少 XCTest 时，允许保留警告和 skipped-no-xctest 记录后继续编译 helper。测试断言失败、零用例、SDK 和编译失败仍中断。开发缓存核对源文件、工具链、产物大小和 SHA-256。纯 TUI 临时开关为 BUDINGX_SKIP_MACOS_HELPER=1。

CI、发布与显式 require 拒绝开发降级。两条 macOS 工作流均明确设置 BUDINGX_MACOS_HELPER_TESTS=require。打包使用的跨平台 helper 也要校验来源指纹、校验和与严格测试证据。使用说明见[开发指南](../../../docs/development.md)。

本地使用模拟 Swift 命令覆盖 CLT-only、完整 Xcode、测试失败、零用例、SDK 异常、损坏缓存、源码变化及严格模式，未把 Windows 构建当作 macOS 实测。尚需 CLT-only 真机执行 npm ci、npm run dev 和缓存复用验证。完整 Xcode 的分支 CI 结果以对应提交的实际运行记录为准。
