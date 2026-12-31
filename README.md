# budingx

[![npm](https://img.shields.io/npm/v/budingx.svg?label=npm)](https://www.npmjs.com/package/budingx)
![Node](https://img.shields.io/badge/node-%3E%3D22.18-339933)
![License](https://img.shields.io/badge/license-MITNC--1.0-blue)

**在终端里完成定位问题、修改代码、运行测试与提交前审查的 Coding Agent。**

budingx 是一个独立实现的终端 Coding Agent，面向 OpenAI 兼容 API，也支持 Anthropic Messages 协议。它把多轮对话、文件/命令工具、权限控制、会话持久化、子代理、技能、MCP 与 Computer Use 收在同一个交互式 TUI 中；同一套核心也支持无头 CLI 与 `budingx serve` 宿主入口。

**开发分支 `0.13.6_base`** 已集成桌面、会话和记忆优化，包清单仍为 0.13.5。npm `latest` 指向 2026-12-28 发布的 0.13.5，仓库台账待同步回执。[发行说明](release-notes/v0.13.5.md) · [当前开发进度](SP/SP013/requirements-summary.md)

## 安装与快速开始

需要 **Node.js >=22.18** 与 npm，不需要 Bun，也不需要常驻桌面应用。

```powershell
npm install -g budingx@latest
budingx --help
```

配置模型端点后运行 `budingx` 进入交互界面（PowerShell 示例，数值替换为你的真实配置）：

```powershell
$env:BUDINGX_BASE_URL = "https://api.example.com/v1"
$env:BUDINGX_MODEL = "your-model"
$env:BUDINGX_API_KEY = "your-api-key"
budingx
```

也可在 TUI 内通过 `/models` 管理模型档案与凭据。配置优先级为 **命令行参数 > `BUDINGX_*` 环境变量 > 已保存档案**；不要提交真实密钥或将其放进命令参数。`BUDINGX_BASE_URL` 是 API 前缀（客户端会追加 `/chat/completions`），需要 SSE 流式响应与 `[DONE]` 终止符。安装版不会加载仓库根目录的 `.env.e2e.local`，该文件仅用于本地开发测试。

## 功能概览

- **终端优先的交互体验**：四区终端布局、帧级差分渲染、多行输入、`@` 引用文件、图片粘贴与 `/image`、`/plan` 规划模式、`/btw` 旁路提问、`/rewind` 检查点、`/context` 上下文占用、`/compact` 手动压缩。
- **完整编码闭环**：工作区文件读取/搜索/编辑（改动预览与 `/undo`）、受控命令执行、Git 工作树管理、三档权限（仅可查看 / 工作区内修改 / 完全权限）、审批、规则 `/rules` 与拒绝记录；支持无头 `--prompt` 与 `--output-format text|json|stream-json`。
- **会话与多任务**：会话持久化、`/resume`/`/continue` 恢复、`/fork` 派生、`/rename`、`/sessions`、`/export`；`/tasks` 管理后台命令与子代理；`/agents` 面板；`/team` 团队任务与工作树协作。功能分支中，`/new` 开启独立会话，`/clear` 只清空当前会话。
- **记忆（0.13.6 开发分支）**。会话待办、分支摘要和长期记忆配合使用。可直接说“以后用中文回复”或“下次继续：检查迁移”，用 `/context memory` 核对召回明细。`budingx memory --help` 列出本地查看、编辑、导出、恢复、清除和开关用法。 模型可提出附原话和来源的保存建议，确认后写入。用 `budingx memory config --agent-scopes project` 授权子代理只读项目记忆，团队使用独立的 `--team-scopes`。
- **桌面与浏览器操作**：全自动模式下可用 `/browser` 驱动本机 Chromium；`/computer-permissions` 授权应用后，模型可通过 `Computer` 与 `computer_*` 工具在已授权窗口操作，也支持用 `/computer <任务>` 发起任务。支持 Windows 与 macOS 15+，内置按 MIT 来源维护的引擎/组件，运行时无需另装 Python、Swift 或编译器。
- **扩展能力**：项目/用户/内置技能与 `/skills`、`/reload-skills`；MCP 客户端（`/mcp`，含 stdio 与远程连接）；受控 hooks；状态栏外部命令；`budingx serve` 的进程内/stdio/WebSocket 宿主契约。
- **多模型与多模态**：模型档案管理、流式工具调用、OpenAI 兼容与 Anthropic 协议适配、图片输入与终端图片缩放、用量与缓存指标展示。

桌面任务正常收尾显示“已完成”或“失败”。最终发送动作成功派发后显示“发送已完成”。发送失败或文件仍在草稿时会指出具体问题。追问“查看发送成功了吗”会触发只读核对。

> Computer Use 需要当前交互桌面会话与完全权限；锁屏、UAC 或更高权限运行的应用会阻止操作。macOS 需为运行 budingx 的终端/编辑器授予“屏幕录制”“辅助功能”（部分输入路径还需要事件合成/输入监控）权限。完整功能、限制与数据说明见 [产品说明书](PRODUCT.md)。

## 常用命令

以下命令对应 `0.13.6_base` 的交互终端。运行 `/help` 可同时查看本地技能。普通管道中的 `/models` 只列档案，临时指定模型 ID 可用 `--model` 或 `BUDINGX_MODEL`。

| 命令 | 作用 |
| --- | --- |
| `/help` | 查看会话命令与已发现技能 |
| `/models` | 查看当前模型，按 ↑↓ 选择档案，Enter 切换并记住选择。N 新建、E 编辑、D 删除。 |
| `/effort` | 查看或设置低、中、高推理强度 |
| `/permission`、`/denials` | 打开权限规则面板、查看拒绝记录。用 `/permission edit` 或 `/permission full` 切换，Shift+Tab 可循环选择三档权限。 |
| `/plan` | 进入/退出只读规划模式 |
| `/context [memory]`、`/compact`、`/cost` | 查看实际请求选中的记忆、上下文预算和本次激活用量，手动压缩历史 |
| `/init`、`/worktree` | 生成项目指令骨架，管理当前会话的 Git 工作树 |
| `/agents`、`/agent <类型> <任务>` | 管理或派发子代理 |
| `/new` | 开启新会话，已保存的旧会话可用 `/resume` 恢复（0.13.6 功能分支） |
| `/clear` | 清空当前对话上下文（ID 不变，恢复时只读取清空后的对话，原始记录仍在） |
| `/resume 会话ID [--summary]`、`/continue`、`/sessions [--tree]` | 查看会话树，恢复目标会话，可选带入离开分支的摘要。`/continue` 选最近的其他会话 |
| `/fork [会话ID] [--at 消息ID]`、`/rename`、`/export` | 从可用节点派生独立会话、命名、导出 |
| `/allowed-tools`、`/rules` | 打开工具权限面板、查看或修改权限规则 |
| `/undo`、`/diff`、`/rewind` | 仅撤销文件、查看改动、交互式回退对话和关联文件。新建及派生不继承文件检查点，恢复按原会话和工作树核验 |
| `/computer-permissions`、`/computer <任务>` | 管理 Computer Use 应用授权、执行桌面任务或急停 |
| 普通聊天、`/computer <任务>` | Windows 默认合并动作和回读，优先使用已可见的唯一目标，拦截未确认的同目标重复输入。区分选好附件、已尝试提交和界面核验，不把回合结束当作发送成功。开源代码随包提供，不需安装或运行 DeepSeek Harness（0.13.6 功能分支） |
| `/computer --auto <任务>`、`/computer --dry-run <任务>` | 优先后台操作或只读预演（0.13.6 功能分支） |
| `/computer --quick screenshot`、`/computer --quick scroll up` 或 `down`、`/doctor computer` | 本地窗口截图摘要、单步滚动和效率统计，不调用模型（0.13.6 功能分支） |
| `/browser`、`/team`、`/tasks` | 浏览器任务、团队协作、后台任务/子代理 |
| `/status`、`/stats`、`/doctor` | 查看模型、API 主机与配置来源，统计用量，诊断安装和配置 |
| `/exit` | 退出。有保存记录时显示恢复命令。 |

完整命令表与参数见 [产品说明书](PRODUCT.md)；版本历史见 [发行说明](release-notes/)。

## 文档

- [产品说明书](PRODUCT.md)：功能、使用说明、限制与版本历史（面向使用者的单份事实入口）
- [文档导航](docs/index.md)：架构、开发、验证与迭代文档索引
- [TUI 详细说明](src/tui/README.md)：Computer Use、团队、浏览器等较新能力的说明
- [开发与发布](docs/development.md)：构建、测试、打包与发布前验证
- [独立实现与复用边界](docs/independent-development.md)：来源、许可与第三方资产规则
- [第三方声明](THIRD-PARTY-NOTICES.md)：第三方组件、源码复用与许可证

## 开发与验证

需要 Node.js >=22.18。仓库为单仓布局：文档、SP 迭代与技能在外层，产品源码统一在 `src/`（`core`、`provider`、`storage`、`host`、`tui` 等），不建立子包或子模块。

```powershell
npm ci
npm run build
npm run dev       # 构建后启动本地 TUI（开发用，可读取 .env.e2e.local）
npm test          # 产品单元/协议/进程回归 + 模块边界与维护检查
npm run spec:check
npm run skills:check
npm run merge:gate
```

`npm start` 仅用于本地开发测试（`.env.e2e.local` 中的模型配置仅在没有已记住的档案时生效，`npm run dev` 同样适用）；安装后的 `budingx` 不读取该文件。仓库外真实打包/安装验证使用 `node scripts/release/pack-smoke.mjs`；发布由维护者在 GitHub Actions 手动触发，使用 npm Trusted Publishing，不需要 `NPM_TOKEN` secret。更多验证层次与平台要求见 [开发指南](docs/development.md)。

## 数据与许可

- 产品数据统一存放在当前用户 home 下的 `~/.budingx`（配置、凭据、会话、记忆、浏览器与桌面运行数据等），不会读取或自动迁移 `~/.claude`。卸载程序不会删除 `~/.budingx`，请按需自行清理。
- 当前交付范围是 **TUI 单端**（路线图 r8）；Desktop、VS Code、远程/H5 与 IM 不在当前 SP 范围，SP008 保留通用宿主契约。
- 自有新增内容采用 [MIT + NO CLAUDE（MITNC-1.0）](LICENSE)；历史 MIT 内容与第三方组件保留各自许可。第三方声明与源码复用记录见 [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md)。
- 协作与仓库约定见 [AGENTS.md](AGENTS.md)，迭代按 [SP 管理说明](SP/README.md) 与 [迭代路线图](docs/iteration-plan.md) 执行。
