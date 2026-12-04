# browser-session · 隔离浏览器会话与导航

状态：进入实施｜版本 v0.2｜迭代 SP012

## 来源与目标

- 来源：高级能力计划 SP012 的 browser-session 行（创建/选择/关闭隔离浏览器会话、导航和状态；不默认读取用户浏览器凭据；多会话隔离，断连可诊断；动态页面能等待就绪，不靠固定长 sleep）；能力清单 CAP-L2-15。
- 参考事实：参考副本 `WebBrowserTool` 为生成 stub（[reference-tui-replication-audit §4](../../../docs/reference-tui-replication-audit.md#sp012-浏览器操作)），本轮无本地实现可参考，行为以公开 CDP 协议与用户实际使用为准。
- 目标：在本机 Chromium 系浏览器上提供可创建、可观察、可回收、彼此隔离的浏览器会话，并给出稳定的导航与就绪语义。

## 范围与非目标

- 范围：会话启动/查询/关闭；隔离 profile；导航与等待条件；空闲回收；进程崩溃与断连诊断；宿主（TUI/无头/serve）可用边界；配置读取与错误码。
- 非目标：页面元素操作（page-actions）；截图/上传/下载（browser-artifacts）；远程浏览器或云端浏览器；导入用户浏览器 profile、Cookie、密码、扩展；系统后台常驻服务；Computer Use。

## 验收条件

| AC ID | 前置条件 / 输入 | 操作 | 可观察结果 | 验证方式 |
| --- | --- | --- | --- | --- |
| AC-BS-01 | 本机已安装 Chromium 系浏览器（Edge/Chrome/Chromium 任一），无 `browser.json` | 调用 `Browser` `open` | 使用配置/环境变量/标准安装路径解析浏览器；以全新 `--user-data-dir`（`~/.budingx/browser/<ownerSessionId>/<runId>/profile`，私有权限）启动；返回 sessionId、pageId、浏览器版本；关闭时删除 profile 且进程树退出 | 真实浏览器进程 + profile 目录断言；未安装时错误码 `BROWSER_BROWSER_NOT_FOUND` 且含安装/配置提示 |
| AC-BS-02 | 两个不同的宿主会话（含主会话与子代理） | 各自 `open` 后互相尝试 `status`/操作对方 session | 各自独立进程与 profile；跨 owner 访问返回 `BROWSER_NOT_OWNER`；同一 owner 超过 `maxSessions` 返回 `BROWSER_SESSION_LIMIT`；不同会话页面/授权/产物不串 | 单元（manager）+ 真实浏览器 e2e |
| AC-BS-03 | 一个本地 fixture 页面含延迟渲染与网络请求 | `navigate` 使用 `load`/`domcontentloaded`/`networkidle`；`wait` 使用 `selector`/`text`/`url`/`network_idle` | 条件满足才返回；超时返回 `BROWSER_TIMEOUT` 并保留当前 URL/标题/最后错误；不使用固定 `sleep` 作为就绪手段 | 真实浏览器 e2e；记录实际耗时与条件命中 |
| AC-BS-04 | 浏览器进程在导航或等待中被强制终止 | 进行中的动作与后续 `status` | 进行中动作以 `BROWSER_DISCONNECTED` 失败且不重放；会话状态为 `crashed`；`open` 重建全新会话并明确旧页面状态丢失；宿主 dispose 关闭全部进程与定时器 | 真实进程 kill + 状态断言；零残留进程检查 |
| AC-BS-05 | 会话空闲超过 `idleTimeoutMs` | 等待回收后 `status`；再次操作 | 会话被自动关闭并删除 profile，状态显示 `closed(idle)`；再次操作返回 `BROWSER_SESSION_CLOSED` 并提示 `open` | 可注入时钟的单元测试 + 真实浏览器短超时 e2e |
| AC-BS-06 | TUI、无头与 serve owner，分别设置三档权限 | 调用 Browser 的 open/status/click | 只有 full_access 可用。其他档统一提示“该命令只有全自动模式才能使用”，不发起审批，不创建进程或产物；后台首次交互缺少确认时返回拒绝 | 真实 Session 与宿主定向用例 |
| AC-BS-07 | 浏览器缺失、DevTools 端口未就绪、CDP 握手失败、启动即退出 | 调用 `open` | 分别返回稳定错误码与可读原因（路径、超时、退出码/stderr 摘要，脱敏截断）；不无限重试、不静默降级 | 单元注入失败路径 + 真实缺失/超时用例 |
| AC-BS-08 | TUI 用户与 Agent 工具；有无现成会话、切档或跨站 | /browser、单次动作、allow/revoke 或模型调用 | 全自动档下用户指令直接执行；只有显式 allow 或真实人工同意才能给模型建立站点授权。两种非全自动档均提示“该命令只有全自动模式才能使用”；退出全自动撤销授权、取消排队动作并回收资源 | 三档 × 两入口，检查提示、审批次数、页面事件、进程和文件 |
| AC-BS-09 | TUI 输入框显示且未打开弹层，先按 Shift+Tab 切换到全自动，再切回编辑 | 查看输入框上下方 | 全屏输入框上下边线均使用主题色 ACCENT，状态栏更新模式与快捷键，输入框上方无重复的成功提示；保存失败仍显示原因 | Ink 键盘输入及渲染帧回归 |
| AC-BS-10 | 全自动下在 TUI 输入 `/browser <自然语言>`，已有或尚无窗口 | Agent 接收提示词并使用 Browser 工具 | 可指定可见窗口和新标签。任务回合结束即收回该次授权；普通聊天的首次站点审批仍生效 | 命令路由、真实回环浏览器测试 |
| AC-BS-11 | 同一宿主会话已有浏览器及标签页 | 连续提交多个 `/browser` 任务，访问其他网址，再明确要求新增页签 | 默认在最近操作的标签页继续，访问其他网址沿用同一 pageId。明确要求新增时才创建一个独立页签。按已有会话或页面 ID 可继续操作原页 | TUI 多轮输入、真实 Chromium、回环网页和页签计数 |
| AC-BS-12 | Windows 已安装 Edge，使用新建隔离目录 | 通过 Browser 首次打开 Edge，续办两轮，最后关闭 | 独立 DevTools 会话启动成功，续办复用原页签，会话关闭后回收进程和 profile | 真实 Edge 的有头 TUI 和无头生命周期回归 |

补充场景：配置 `browser.json` 非法时返回 `BROWSER_CONFIG_INVALID` 并指出字段与文件路径；未知字段保留不报错（前向兼容）；`status` 不泄露 Cookie/令牌；会话关闭幂等。

## 依赖、风险与开放问题

- 依赖：Node.js 内建 `WebSocket`/`fetch`/`child_process`；本机浏览器二进制（不随 npm 分发）；CDP 协议（公开、稳定子集）。
- 风险：Edge/Chrome 版本差异与 CDP 域行为差异；Windows 进程树终止竞态；CI 无浏览器导致真实证据只能在验收机取得；企业策略禁止远程调试端口。
- OPEN-1（MODEL_PROPOSED 默认）：默认 `headless=true`、`maxSessions=2`、`idleTimeoutMs=600000`、`actionTimeoutMs=15000`、`navigationTimeoutMs=30000`、`viewport=1280x800`。
- OPEN-2：是否允许显式配置 `executablePath` 指向非 Chromium 系浏览器？默认只接受 Chromium 系并校验启动握手。

## 批准与变更

审阅后用户要求修订并直接实施；仅全自动模式允许使用浏览器。引擎决策与比较门槛见[设计 §3.1](../design/design.zh.md)。
