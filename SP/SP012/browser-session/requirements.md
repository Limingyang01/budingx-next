# browser-session · 隔离浏览器会话与导航

状态：DRAFT（设计待审阅）｜版本：v0.1｜迭代：SP012｜来源身份：功能范围 USER_CONFIRMED；AC 与技术方案 MODEL_PROPOSED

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
| AC-BS-01 | 本机已安装 Chromium 系浏览器（Edge/Chrome/Chromium 任一），无 `browser.json` | 调用 `Browser` `open` | 使用配置/环境变量/标准安装路径解析浏览器；以全新 `--user-data-dir`（`~/.budingx/browser/<ownerSessionId>/<name>/profile`，私有权限）启动；返回 sessionId、pageId、浏览器版本；关闭时删除 profile 且进程树退出 | 真实浏览器进程 + profile 目录断言；未安装时错误码 `BROWSER_BROWSER_NOT_FOUND` 且含安装/配置提示 |
| AC-BS-02 | 两个不同的宿主会话（含主会话与子代理） | 各自 `open` 后互相尝试 `status`/操作对方 session | 各自独立进程与 profile；跨 owner 访问返回 `BROWSER_NOT_OWNER`；同一 owner 超过 `maxSessions` 返回 `BROWSER_SESSION_LIMIT`；不同会话页面/授权/产物不串 | 单元（manager）+ 真实浏览器 e2e |
| AC-BS-03 | 一个本地 fixture 页面含延迟渲染与网络请求 | `navigate` 使用 `load`/`domcontentloaded`/`networkidle`；`wait` 使用 `selector`/`text`/`url`/`network_idle` | 条件满足才返回；超时返回 `BROWSER_TIMEOUT` 并保留当前 URL/标题/最后错误；不使用固定 `sleep` 作为就绪手段 | 真实浏览器 e2e；记录实际耗时与条件命中 |
| AC-BS-04 | 浏览器进程在导航或等待中被强制终止 | 进行中的动作与后续 `status` | 进行中动作以 `BROWSER_DISCONNECTED` 失败且不重放；会话状态为 `crashed`；`open` 重建全新会话并明确旧页面状态丢失；宿主 dispose 关闭全部进程与定时器 | 真实进程 kill + 状态断言；零残留进程检查 |
| AC-BS-05 | 会话空闲超过 `idleTimeoutMs` | 等待回收后 `status`；再次操作 | 会话被自动关闭并删除 profile，状态显示 `closed(idle)`；再次操作返回 `BROWSER_SESSION_CLOSED` 并提示 `open` | 可注入时钟的单元测试 + 真实浏览器短超时 e2e |
| AC-BS-06 | headless（只读、审批恒拒绝）、TUI 只读与 TUI 交互三种入口 | 分别调用 `open`/`navigate`/`click` | TUI 交互入口可用；TUI 只读与 headless 下需审批的导航被拒绝、只读下交互动作直接拒绝（`BROWSER_INTERACT_DENIED`）、回合自行结束且不挂起；三档权限语义不变 | 三档模式矩阵单测 + 无头事件流回归 + TUI 定向用例 |
| AC-BS-07 | 浏览器缺失、DevTools 端口未就绪、CDP 握手失败、启动即退出 | 调用 `open` | 分别返回稳定错误码与可读原因（路径、超时、退出码/stderr 摘要，脱敏截断）；不无限重试、不静默降级 | 单元注入失败路径 + 真实缺失/超时用例 |

补充场景：配置 `browser.json` 非法时返回 `BROWSER_CONFIG_INVALID` 并指出字段与文件路径；未知字段保留不报错（前向兼容）；`status` 不泄露 Cookie/令牌；会话关闭幂等。

## 依赖、风险与开放问题

- 依赖：Node.js 内建 `WebSocket`/`fetch`/`child_process`；本机浏览器二进制（不随 npm 分发）；CDP 协议（公开、稳定子集）。
- 风险：Edge/Chrome 版本差异与 CDP 域行为差异；Windows 进程树终止竞态；CI 无浏览器导致真实证据只能在验收机取得；企业策略禁止远程调试端口。
- OPEN-1（MODEL_PROPOSED 默认）：默认 `headless=true`、`maxSessions=2`、`idleTimeoutMs=600000`、`actionTimeoutMs=15000`、`navigationTimeoutMs=30000`、`viewport=1280x800`。
- OPEN-2：是否允许显式配置 `executablePath` 指向非 Chromium 系浏览器？默认只接受 Chromium 系并校验启动握手。

## 批准与变更

未批准实施。功能范围 USER_CONFIRMED（路线图 r8 / 高级能力计划）；AC 与技术选择随[设计文档](../design/design.zh.md)由 Agent 自审并交用户审阅。被替代内容保留原因与新记录链接。
