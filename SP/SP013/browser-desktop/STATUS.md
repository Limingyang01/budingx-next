# 浏览器和桌面复合任务

2026-12-16 · 0.13.5 · `feature/SP013/0.13.5`

原有 /browser 仅开放 Browser，动态菜单触发裸 BROWSER_DOWNLOAD_DENIED。回归先复现菜单拒绝、链接子元素无法下载、HTTP 401 缺少说明，以及桌面观察和后续工具被回合范围拒绝。

沿用现有 Computer 协调工具和 observe 后的工具发现，开启且可用时允许 /browser 调用，应用授权仍独立。受限技能不扩大范围。复合操作提示覆盖普通聊天与浏览器任务。旧项目 WebBrowserTool 为占位实现，本次沿用 SP012 和 SP013 本仓机制，未引入第三方代码。说明书、TUI README 和发行说明已更新。

下载只接受同源 HTTP(S) 链接或显式 URL，保留内容校验、无 Cookie 和原生下载禁存。快照标识链接候选。同回合、同页文档的明确下载拒绝按有效目标去重。重复请求仍作为错误反馈，通用循环保护保持生效。模型自行选择桌面工具，不能保证脚本菜单可导出。

Windows 构建通过。开启 BUDINGX_BROWSER_E2E 后执行浏览器单测与 E2E、Core 工具循环和 SP0133/0134、桌面策略与 wincu 测试，80 项中 79 通过、0 失败、1 跳过。Chrome 159.0.8154.59 实际下载 CSV，桌面替身读取 artifact.path 并核对内容，返回同一标签页。另用脚本 Provider 验证菜单失败后调用 Computer observe、桌面工具和 Browser snapshot。

UNVERIFIED 包括真实模型与 Langfuse、业务站点导出、桌面实机与微信发送、跨平台和发布。
