# 工具反馈、网页提交与 macOS 真机报告跟进

2026-12-16 · `feature/SP013/0.13.5` · 本地基线 `cc2610a`

## 证据与范围

用户提供的两份 macOS 验收记录针对 `8b70ab4`。24 项中 3 项通过、A03 失败、20 项未验证。受测机缺少辅助功能权限，代码不能代替系统授权。未改动用户的原始报告、真实应用或模型决策逻辑。

- 真实 Chrome 复现显式 Enter 触发的默认按钮点击被拦截，结果仍停留在上一次查询。仅允许已聚焦输入框的同一表单中预先确认的默认按钮响应键盘提交。替换按钮时阻止提交。单纯输入不会自动提交。补充搜索框角色、按钮名称与 enterSent 回执。
- 桌面 select 报告前后台，调用历史仅标记常用字段名，未派发时保留安全的参数类别。失焦和密码保护使旧观察失效，不会自动重放输入。截图中的具体业务下载由桌面工具完成，无法据此确定选错文件是 Browser 回车问题。
- A03/B01 在 macOS 通过现有 permissions 协议区分辅助功能、屏幕录制和事件权限。B03 拒绝授权后不派发。B07 仅对选定窗口的元数据等待允许后台核验，不激活目标，不提供截图或输入权限。C08 校验授权和登记路径后请求前台启动，再按应用真实路径重新发现窗口。修复 macOS 路径大小写和单次授权匹配。补充连续失败摘要、缺少目标窗口和手动打开提示。
- PRODUCT.md、TUI README、发行说明、macOS 验收清单及 helper 源码摘要已更新。未修改第三方依赖。

## 本地验证

新增用例先复现失败再修复。Windows 构建和 git diff --check 通过。启用 BUDINGX_COMPUTER_OVERLAY_E2E 和 BUDINGX_BROWSER_E2E 后运行

```sh
node --test --test-concurrency=3 --test-reporter=spec src/browser/test/*.test.mjs src/browser/test/e2e/*.test.mjs src/computer/test/*.test.mjs src/computer/test/e2e/observation-isolation.test.mjs src/core/test/sp013*.test.mjs src/core/test/tool-loop-breaker.test.mjs src/core/test/desktop-readback.test.mjs src/tui/test/computer-wincu.test.mjs src/core/test/tool-guidance.test.mjs
```

280 项中 279 通过、0 失败、1 跳过。覆盖真实 Chromium 本地页面、Windows MCP 参数拒绝和隔离浮层、macOS Node 协议替身、重复调用保护。

UNVERIFIED 包括本次 Swift helper 编译和 XCTest、macOS 真机 TCC、冷启动、OCR、微信和业务站点、真实模型与 Langfuse、合入和发布。按[真机验收清单](../macos-computer-use/manual-test-0.13.5.md)重新核对，旧 CI 不覆盖本次修改。
