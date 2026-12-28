# 0.13.5 实施计划

2026-12-17 · 基线 c049be1 · [已审设计](design/design.zh.md)。用户已明确通过并要求执行，只推送 feature/SP013/0.13.5。现有检出中按独立模块并行，先写失败用例，再实现和回归。

|任务|输入 → 产出|验证|
|---|---|---|
|B01–04|src/browser 的 session、native-download、artifacts、tools、page、snapshot 接收受权动作，输出可核验的持久文件和页面验证|本地 Chromium 与测试页，覆盖异步、重名、取消、慢导出与异常|
|MO、R01|src/computer 的 macos-engine、windows-mcp、Swift helper 与宿主连接处理接管、停止、窗口切换及错误|模拟协议、npm run build、Swift 由 macOS CI 核验，真机另记|
|PL、R01|src/tui 和 src/storage 消费运行平台和写锁，提供中性显示与安全恢复|TUI、双进程恢复用例|
|C01、L01|src/core、src/tui/runtime.ts、src/computer、scripts/langfuse 消费请求范围和下载证据，输出工具限制、文件回执及分阶段诊断|会话重放、桌面夹具、脱敏断言|

合并模块后执行 npm test、BUDINGX_BROWSER_E2E=1 的 Browser E2E、git diff --check。更新 PRODUCT.md、STATUS 与索引。只提交明确变更，真实外发及无实机验证标记 UNVERIFIED。
