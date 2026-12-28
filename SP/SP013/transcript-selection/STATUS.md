# 全屏对话复制和顶部导航

2026-12-16 · 0.13.5 · `feature/SP013/0.13.5`

全屏原来接管鼠标但仅处理滚轮，Ctrl+Home 进入行首编辑逻辑。参考旧项目选区优先处理复制的机制，独立使用 Ink 布局和 SGR 拖选实现，未增加依赖。

- 在当前视口拖选用户或 AI 正文，Ctrl+C 或右键复制，Esc 取消。按终端显示行复制，不含用户消息前缀。未选择时保留中断和退出。沿用既有剪贴板端口。
- Ctrl+Home 或 Ctrl+↑ 回顶部，Ctrl+End 恢复跟随，保留输入草稿。PRODUCT.md、TUI README 和发行说明已同步。
- 先复现拖选和顶部按键测试失败，再实现并验证。npm run build 通过。app、editor、screen-e2e、sp009-transcript-render、sp006-resume-history 共 60 项通过。另补测滚动后复制流式回复 1 项通过，确认未中断回合。
- 伪 TTY 使用真实 Ink、脚本 Provider 和剪贴板替身。UNVERIFIED 包括真实 Windows Terminal 鼠标、系统剪贴板写入、其他平台终端和超长消息拖选性能。
