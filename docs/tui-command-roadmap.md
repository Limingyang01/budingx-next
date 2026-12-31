# TUI 命令路线图（对照参考仓 buding-worker-space）

2026-12-31 · `0.13.6_base`。第 2 节对照[内置命令注册表](../src/tui/commands/index.ts)、[中英文帮助](../src/tui/commands.ts)和[交互补全](../src/tui/app.tsx)。用户最初清单及参考机制用于追溯需求，当前操作见[产品说明书](../PRODUCT.md)。

## 1. 目的与边界

- 把用户列出的全部命令安排进 SP：已实现的归还原迭代（SP002–SP005），缺口排入 SP006/SP007/SP011，不回收已用编号。
- 「像素级参考」指用户可见行为、别名、快捷键、面板结构对照参考仓；实现遵守 SP001 决定 3「读机制、不抄代码」与 [独立实现边界](independent-development.md)：不复制源码、提示词、内部 SDK 类型或 bundle，注册表与面板自写。
- 命令注册表三型契约（local / local-jsx / prompt）与模态槽是 SP006 P1 前置（还原度基线 M3）；下表面板类命令统一依赖该机制，不再新增内联 if-else。

## 2. 命令总表

| 命令与快捷键 | 用户可见行为 | 参考机制事实（只读对照） | 本仓现状 | 迭代 |
| --- | --- | --- | --- | --- |
| /new、/clear | 新开会话、清空当前会话 | clear 为 local 型，aliases 含 new/reset | SP013 0.13.6 功能分支：/new 开启独立会话，/clear 保留身份，不再注册同功能别名 | 维持 |
| /resume、/continue | 恢复当前工作区的会话 | 参考以 resume 选择器和别名实现 | /resume 支持搜索或指定 ID，加 --summary 可携带离开分支的摘要，/continue 恢复最近的其他会话 | SP005、SP009、SP013 |
| /rewind、/undo | 回退对话及文件，或单独撤销文件 | 参考使用消息选择器 | /rewind 或 Esc+Esc 打开交互检查点面板，/undo 可指定文件。恢复时核验会话、工作树和快照 | SP003、SP013 |
| /plan | 进入或退出只读规划 | 参考用 local-jsx 面板 | 规划审批后执行。Shift+Tab 退出规划并切换权限 | SP004、SP005 |
| /context [memory] | 按来源查看请求占用 | 参考提供网格和文本 | 网格和管道按请求估算并列出上次模型输入。附 memory 查看上次请求与当前预览的条目、原因和事件 | SP005、SP006、SP013 |
| /compact [指令] | 手动把冗长历史压缩为摘要释放 Token | compact 为 local 型，可选自定义摘要指令 | 自动压缩已实现（SP005）；/compact 手动命令已注册 | 维持 |
| /init | 生成项目级 AGENTS.md 骨架 | 参考使用多阶段扫描 | 写入需通过权限检查，已有文件受保护 | SP006 |
| /diff | 当前工作区所有未提交变更对比 | diff 为 local-jsx，未提交变更 + 逐回合 diff | 已实现（SP003，含 Git 工作区差异，交互开对话框） | 维持 |
| /btw <问题> | 旁路临时提问，不打断主任务、不写入主历史 | btw 为 local-jsx，独立侧会话 | 已实现：旁路提问，不写入主会话上下文 | 维持 |
| /cost | 查看账单输入、输出、缓存和预估费用 | 参考按会话统计 | 本次激活以来的用量，清空后重新累计。历史费用见 /stats | SP005、SP013 |
| /help | 内置命令 + 已加载自定义 Skill 命令 | help 为 local-jsx，聚合技能/插件命令 | 已实现并列出已发现技能（0.9.1 起） | 维持 |
| /worktree | 创建、切换、合并、清理 Git 工作树 | 参考使用工具与团队隔离 | 支持 list、create、enter、exit、merge、remove。绑定随会话恢复，合并与移除单独确认 | SP009、SP011 |
| /tasks | 后台任务查看、日志和停止 | 参考使用任务面板 | 管理当前会话的后台 Shell 与子代理，Enter 查详情，S 请求停止 | SP009 |
| /agents | 查看/调用 .budingx/agents/*.md 子智能体 | agents 为 local-jsx 管理面板 | 已实现：子代理管理面板（查看、创建、编辑、删除 .budingx/agents/*.md） | 维持 |
| /mcp | 查看连接和工具，启停或重连 | 参考使用服务器面板 | 支持 stdio、HTTP、SSE 和 WebSocket，提供 start、stop、reconnect，支持资源读取与简单确认 | SP009 |
| /skills、/reload-skills | 列出和刷新技能 | 参考使用技能面板 | 用户、项目和内置来源。支持资源引用、手动与模型调用开关及 allowed-tools 限制 | SP009 |
| /allowed-tools、/rules、/permission | 权限规则与模式 | 参考有权限管理面板 | 无参在 TUI 打开规则面板。/rules 可增删规则，/permission 可选 edit 或 full | SP013 |
| /export | 导出当前或已保存的会话 | 参考可选文件名 | JSONL、文本和 Markdown。Markdown 列出可归属的文件改动，说明缺少记录的情况 | SP009 |
| /models | 查看、切换和管理模型 | 参考有模型选择面板 | ↑↓ 选择，Enter 切换并记住档案，Esc 返回。管道只列出档案，/status 可查看 API 主机和配置来源 | SP002、SP013 |

其余正式命令按用途如下。当前共 40 个内置命令，另有动态发现的技能。主 Agent 提供六种记忆作用域、会话待办和模型候选审批。独立 CLI `budingx memory --help` 说明管理方式。子代理和共享团队的只读范围分别通过 `--agent-scopes` 和 `--team-scopes` 配置。

| 用途 | 入口 |
| --- | --- |
| 会话列表、派生、改名、退出 | `/sessions [--tree]`、`/fork [sessionId] [--at messageId]`、`/rename`、`/exit` |
| 推理强度、图片、拒绝记录 | `/effort`、`/image`、`/denials` |
| 子代理、团队、浏览器、桌面与应用授权 | `/agent`、`/team`、`/browser`、`/computer`、`/computer-permissions` |
| 状态、用量与诊断 | `/status`、`/stats`、`/doctor` |

## 3. 迭代归属与依赖

- SP005（已收口）提供 /rewind、/compact、/cost、/resume 的地基：转录检查点、确定性压缩、真实用量上报、会话 cwd 隔离。
- 0.5.4 提前交付一批命令及快捷键。历史兼容名称见[当时的发行说明](../release-notes/v0.5.4.md)。0.13.6 的正式入口见第 2 节。
- SP006 出口门槛补充：命令注册表三型 + 模态槽；上表除 /agents 外的缺口全部在本轮落地；/init、/skills、/mcp、/help 技能清单随 project-instructions 与 skills-and-mcp。
- SP007：/agents 的定义加载、权限/预算/取消传播与真实子代理链路。
- SP011：worktree 团队隔离复用 /worktree 命令面与 SP004 安全边界。
- SP015/SP016：命令面以本表为分母（用户清单 18 项 + /models）公布 PASS/PARTIAL/MISS。

### 2026-11-24 差距补排

下表记录 2026-11-24 基于 `4f3fb55` 制定的交付安排。SP009 与 SP011 的实际能力见第 2 节，SP015 的设置面板仍属规划。[差距补排](iteration-plan.md#tui-差距补排2026-11-24) · [0.9.2 需求](../SP/SP009/tui-gap-optimizations/requirements.md)

| 入口 | 后续交付 |
| --- | --- |
| `/resume`、会话分支与改名 | SP009 0.9.2 交付当前工作区搜索、分支隔离和命名持久化。 |
| `/export` | SP009 0.9.2 补 Markdown、可归属改动记录和旧会话无快照反馈。 |
| `/mcp`、`/skills` | SP009 0.9.2 补 MCP 协议、资源和启停/重连，以及技能资源、禁用和触发约束。 |
| `/tasks`、`/worktree` | SP009 0.9.2 补通用任务详情/日志/终止与单会话 worktree；SP011 承接团队调度和成员隔离。 |
| Shell 输入与设置 | SP015 规划直接 Shell 输入和统一设置面板，具体入口待该轮设计。 |

SP015/SP016 继续按既有命令验收清单和 TUI 结构口径登记证据。

## 4. 当前设计决策

- D1 用 `/plan` 切换规划。Shift+Tab 在「仅可查看」「允许编辑」「全自动」之间轮换。
- D2 用 `/cost` 统计当前激活期的消耗，用 `/stats` 查看历史。
- D3 `/worktree` 管理单会话工作树，`/team` 管理团队成员和审查工作树。
- D4 /rewind 回滚边界：只回滚转录与文件检查点，不回滚已发生的外部副作用（网络/已执行命令），与 SP005「不盲重放副作用」一致。

## 5. 验收与证据

- 每个命令落地随行为回归（真实 Ink 帧或管道输出）与别名/快捷键矩阵；面板类命令以模态槽 P1 门禁为前置。
- 机制对照只登记行为事实（类型/别名/参数提示/面板结构/键位），来源为参考仓只读盘点；不把参考测试成绩当作本仓证据。

## 6. MIT/AST 边界

- 注册表、三型契约、模态槽、各面板与键位分发均独立编写；参考仓无 LICENSE，视为未开源，仅参考机制与行为事实。许可与来源台账见 [第三方声明](../THIRD-PARTY-NOTICES.md)。
