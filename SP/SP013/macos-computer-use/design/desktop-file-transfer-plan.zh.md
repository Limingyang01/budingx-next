# macOS 桌面文件传输实施计划

版本 1.0 · 2026-12-25 · 基线 `e9f1247` · [自审后的设计](desktop-file-transfer.zh.md)

目标是在现有 Computer 工具中补齐文件入口操作、原生选择和回读的衔接。保留 0.13.5 分支及现有 Windows 提供方。

## 1. 复现 21:11 故障（AC1、AC2）

- 在 `src/computer/test/native-recovery.test.mjs` 重建原窗口、桌面文件和已验证的收件人。按准备、提前选择、再次观察、重复准备、点击入口、再观察并选择执行。
- 新增普通应用用例，覆盖未命名文件、路径注入、歧义、无面板、错误归属、文件改变、选择结果未知。先用 `node --test --test-name-pattern="desktop transfer" src/computer/test/native-recovery.test.mjs` 确认旧代码失败。
- 检查 Windows 工具列表，冻结 `e9f1247` 的模型可见接口作为对比基线。

## 2. 统一解析并保留发送约束（AC1、AC2、AC3）

- 在 `src/browser/desktop-download.ts` 复用既有文件读取与 availability 复核。让相同来源、窗口、收件人和指纹的准备可以刷新。严格区分普通本地选择与受控下载。
- 由 `src/core/tools.ts`、`src/core/session.ts` 和 `src/tui/runtime.ts` 传递只读解析、工作区检查、传输状态。只给 Mac 注册新的通用操作。
- 选择时重验前台、面板归属、观察、指纹。明确未派发可以恢复，未知不得重放。保留发送前最后一次核验与发送后的只读回查。

## 3. 工具契约与回执（AC1、AC2、AC3）

- 调整 `src/computer/macos-tool-policy.ts`、`src/computer/windows-mcp.ts`。解析和准备返回开面板的明确操作，在 observe、snapshot、screenshot、status 里提供面板状态及下一步。
- 复用已进仓的 Peekaboo 选择动作与核验，不扩展原生路径权限。模型禁传 path。保留旧名称，两个选择入口共用一个选择凭据。
- 复测完整回合与现有原生协议、发送防重、下载测试。

## 4. 可观测性与交付（AC4、AC5）

- 在 Core 与 Langfuse 导出白名单同步固定枚举，验证正确传出及隐私隔离。同步 PRODUCT、发行说明、SP 状态。
- 构建后运行桌面、Core、浏览器和 TUI 定向测试。对比真实 Windows 原生和兼容工具目录，检查 git diff。用中文提交并推送功能分支，核对远端 SHA。
- Mac 真机以 `npm run dev` 测试。需要看到入口操作、面板开启、一次选择、原窗口回读和发送结果。用 `/exit` 导出元数据。另测未开面板、重复准备和未知选择。协议模拟与真机证据分开记录。
