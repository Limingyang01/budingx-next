# budingx-next

**源码候选 0.13.5（SP013，prepared）。** macOS 15+ Computer Use 文件发送已通过维护者真机复测。此版本还支持运行中补充指令、浏览器下载与工作区图片读取。正式发布由维护者在 GitHub Actions 手动触发。[发行说明](release-notes/v0.13.5.md)

**0.13.4（SP013）已发布至 npm latest。** Windows 默认使用内置桌面引擎，支持普通会话工具调用、应用授权和按需启动。已核验签名、来源证明及隔离安装。 [发行说明](release-notes/v0.13.4.md) · [发布运行 #61](https://github.com/Limingyang01/budingx-next/actions/runs/49498815968)

**0.12.3 此前已发布。** 工具续请求的缓存前缀复用和 CLI 用量显示已修正。[0.12.3 发行说明](release-notes/v0.12.3.md)

**0.12.2 此前已发布。** 此版本加入底部缓存命中率和三桶用量。[0.12.2 发行说明与发布回执](release-notes/v0.12.2.md)

0.12.0 交付了 SP012 浏览器操作与团队管理。全自动模式下可用 `/browser` 驱动本机 Chromium，填写表单、查看页面错误、上传下载并保存截图证据。 [0.12.0 发行说明](release-notes/v0.12.0.md)

0.12.0 同步更新团队管理：跨工作区发现并复用用户级团队，删除已关闭团队时确认回收其工作树。

此前的 0.11.2 支持从 `/t` 选择 `/team`、团队成果交接和退出时提示恢复命令。 [0.11.2 发行说明与回执](release-notes/v0.11.2.md)

独立开发 Coding Agent 的仓库。0.9.1（SP009 补丁：主循环去固定回合上限、上下文窗口动态化与模型摘要压缩、子代理默认无预算与通知系统化、技能多级别与 `/skillify` `/reload-skills`）。0.9.0 交付 SP009 TUI 独立交付和 npm 发布工程：触发技能不再把提示词打进会话、`/export` 可选择导出哪个会话、全自动档位不再被工作区边界拦截，并交付干净安装/升级/卸载/回退门禁与发布判定工具链。SP008 能力包括 `budingx serve` 宿主入口（进程内/stdio/WebSocket）、版本化 NDJSON 宿主契约、活动会话归属与崩溃接管、共享配置/历史并发安全，owner 进程与交互 TUI 共用同一份 MCP/hooks 配置。SP007 能力包括：子代理执行（Agent/TaskOutput/TaskStop、`/agents` 面板与代理卡片）、多模态上下文（图片粘贴、`/image` 附件入口、PNG 缩放）、Anthropic 协议适配、ToolSearch 延迟加载、运行时诊断（`/status` `/stats` `/doctor`）与评估回归 runner；并延续 SP006 的四区终端骨架与帧级刷新、上下文键位、状态栏外部命令、项目指令、技能发现、MCP 客户端、受控 hooks、WebFetch、无头 stream-json 与命令注册表三型。**0.9.0 已由 [GitHub Actions 运行 #45100998785](https://github.com/Limingyang01/budingx-next/actions/runs/45100998785) 发布**（此前 0.8.0 由 [运行 #45010118350](https://github.com/Limingyang01/budingx-next/actions/runs/45010118350) 发布，0.7.0 由 [运行 #27](https://github.com/Limingyang01/budingx-next/actions/runs/44921288352) 发布）。 产品全貌见 [产品说明书](PRODUCT.md)，使用说明见 [TUI README](src/tui/README.md)。

默认主分支为 `master`；新项目统一使用 Node.js + TypeScript，不引入 Bun。

目标是从自己的需求与公开协议出发实现核心，**当前交付为 TUI 单端（路线图 r8）**。Desktop、VS Code、远程/H5 与 IM 已移出当前 SP，SP008 保留通用宿主边界。现有项目的界面、工具和模块必须经过来源/许可/依赖审计，不能直接视为可复用实现。

- [产品说明书](PRODUCT.md)
- [文档导航](docs/index.md)
- [产品目标与待确认项](docs/product-brief.md)
- [独立实现边界](docs/independent-development.md)
- [架构方向草案](docs/architecture.md)
- [开发与技能维护](docs/development.md)
- [迁移记录](docs/migration/README.md)
- [协作约定](AGENTS.md)
- [第三方声明](THIRD-PARTY-NOTICES.md)

本次不包含旧产品源码、构建产物、系统提示词、用户配置或聊天历史。自有新增内容采用 [MIT + NO CLAUDE（MITNC-1.0）](LICENSE) 源码可用许可。历史 MIT 内容与第三方组件沿用原许可。当前发布状态以 release-ledger.json 为准。已迁入的第三方开发技能按各自许可证保留声明。

迭代统一按 [SP 管理说明](SP/README.md)执行；[16 轮迭代路线图 r8](docs/iteration-plan.md)记录当前交付及依赖。SP001 已验收；SP002 已发布；SP003 已发布至 0.3.6；SP004 随 0.4.0 发布；SP005 随 0.5.0 发布，0.5.1 为同轮复审修复，0.5.2 为同轮长会话优化，均已发布。

当前单仓布局：外层管理文档/SP/Skills 和编排，产品统一放 src/，不建子仓或 packages/；见 [仓库布局](docs/repository-layout.md)。产品用户数据统一使用当前用户 home 下 ~/.budingx，不读取 ~/.claude。版本按 [SemVer/SP 规范](docs/versioning.md)管理。

推荐 TUI 发布方式现为 [GitHub Actions + npm Trusted Publishing](docs/github-actions-npm.md)：在 Actions 手动 Run workflow，无需 NPM_TOKEN secret。首次建包及账号授信仍需维护者在个人可信设备上验证，未配置前不宣称可发布。

使用 `npm install -g budingx@latest` 安装或升级。当前公开版本为 [budingx@0.12.3](https://www.npmjs.com/package/budingx/v/0.12.3)。发布历史见 [发布台账](release-ledger.json)。
