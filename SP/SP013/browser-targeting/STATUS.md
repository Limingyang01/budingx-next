# 0.13.5 浏览器定位和操作纠错

2026-12-16，`feature/SP013/0.13.5` 本地验证通过。沿用 SP012 的独立浏览器、页面引用、站点授权和重复失败保护。参考项目的 WebBrowserTool 入口是占位模块，本次依据本仓浏览器契约和 Chromium 实测独立实现，无新依赖。

## 复现与修复

- 原生 CSS 查询拒绝 Playwright 文本语法。原有历史省略 selector，模型难以区分未传参和已脱敏。保留脱敏标记，补充选择器、等待等工具参数约束和纠错提示。
- 快照补充手型光标卡片。click 支持唯一可见文本精确匹配，合并空白，冲突目标、重名或移入后改名均不派发点击。首次站点批准沿用 ref 限制。
- Chromium 实测发现等待无效 CSS 仅报通用错误、禁用选项组仍可被选中、负数滚动距离返回成功。已加入回归并修复。

## 证据

- 新增用例先观察到失败，再修复。Windows 下 npm run build 成功。
- 设置 `BUDINGX_BROWSER_E2E=1` 后执行 `node --test --test-reporter=spec src/core/test/tool-loop-breaker.test.mjs src/browser/test/*.test.mjs src/browser/test/e2e/*.test.mjs`。Chrome 159.0.8154.59，54 项中 53 通过，0 失败，1 跳过。脚本 Provider 在错误 CSS 后改用文本点击，两个本地服务计数分别为 0 和 1。覆盖页面操作、站点权限、会话与标签页、重定向、制品、命令和重复失败保护。
- PRODUCT.md 已同步浏览器用法和版本历史。UNVERIFIED 包括真实模型与 Langfuse、用户业务页、超大 DOM 性能、跨平台、完整集成门禁与发布。
