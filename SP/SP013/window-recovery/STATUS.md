# Windows 窗口切换与恢复

2026-12-16，分支 `feature/SP013/0.13.5`，基线 `7a37067`。

## 现象与边界

用户报告文件弹窗前后台切换出现 004、006、016。未读取用户历史，也未还原实际微信句柄变化。用受控样例先复现激活旧窗口、弹窗关闭后观察失效、遮挡后没有关联目标、遗漏选择参数及截图期间换窗。对照参考项目的工具授权边界和本仓 Windows 引擎的窗口归属机制独立实现，未引入依赖。

## 修复

- Windows 辅助程序读取原生 GW_OWNER，仅传回同进程的直接所有者。核对进程、启动时间、应用路径、前台唯一性、授权和受保护内容。明确绑定的续接任务不自动扩大窗口范围。
- 切换时清除旧坐标与观察记录。确认打开或关闭关联弹窗后，保留原动作回执并要求观察。截图期间换窗丢弃旧结果，最多补读一次。显式指定观察窗口时不改选。跨应用、无归属、身份变化、受保护及不确定情形不自动跟随。
- 016 仍如实报告，关联弹窗可成为下一观察目标。未携带句柄的 select 返回候选及 selectionRequired，不宣称完成选择，不允许沿用旧观察直接输入。不会重放点击、按键或发送。
- PRODUCT.md、TUI README 和发行说明已同步。该能力依赖 Windows 的窗口归属数据，应用自绘且没有可核实归属的浮窗仍可能需要手动选择。

## 验证

Windows 构建及 git diff --check 通过。启用 BUDINGX_COMPUTER_OVERLAY_E2E 和 BUDINGX_BROWSER_E2E 后运行

```sh
node --test --test-concurrency=3 --test-reporter=spec src/browser/test/*.test.mjs src/browser/test/e2e/*.test.mjs src/computer/test/*.test.mjs src/computer/test/e2e/observation-isolation.test.mjs src/core/test/sp013*.test.mjs src/core/test/tool-loop-breaker.test.mjs
```

259 项中 258 通过、0 失败、1 跳过。使用隐藏 WinForms 窗体核验真实所有者关系的设置和解除，使用模拟窗口驱动测试多层弹窗、激活期间换窗、读操作的重试上限和禁止重复派发。含隔离浮层与真实 Chromium 回归。

UNVERIFIED 包括真实模型与 Langfuse、微信及业务页面联动、macOS 实机、完整合入和发布门禁。
