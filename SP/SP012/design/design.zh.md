# SP012 · 浏览器操作设计

版本 v0.2（实施依据）｜2026-12-02｜基线 master `01ea04e`｜分支 `feature/SP012/browser-operations`

需求正本：[browser-session](../browser-session/requirements.md) · [page-actions](../page-actions/requirements.md) · [browser-artifacts](../browser-artifacts/requirements.md) · [tool-image-results](../tool-image-results/requirements.md)｜实施计划：[plan.zh.md](plan.zh.md)

范围来自路线图 r8。用户在审核后要求修订并直接实施，追加全自动模式限制与斜杠命令免重复审批偏好。下列接口与阈值属于本轮工程决定。

## 1. 范围与依据

背景：浏览器操作是能力清单 CAP-L2-15 的必交项，也是 SP015/SP016 组合验收的前置；参考副本没有可用的浏览器实现，本仓现有工具只能做静态抓取，无法操作 JS 渲染、表单与多步页面流程。本轮目标是在 TUI 单端真实驱动本机浏览器完成可复核的页面操作，并把截图等工具图片接入模型上下文。

SP012 交付浏览器操作三项能力，并关闭 SP010 交接的 R-05 图片通道缺口：

| 需求 | 交付 | 依据 |
| --- | --- | --- |
| browser-session | 隔离浏览器会话、导航与就绪、状态/断连诊断、空闲回收 | 高级能力计划 SP012；CAP-L2-15 |
| page-actions | 页面快照与定位、点击/输入/选择/滚动、弹窗/新页、交互授权、URL 策略 | 同左 |
| browser-artifacts | 截图与模型可见、上传/下载约束、证据 manifest、清理 | 同左 |
| tool-image-results | 工具图片契约 → Core → 模型/转录 | [SP010 readiness R-05](../../SP010/core-reliability/readiness.md) |

**明确不做**：Computer Use（SP013）、定时任务（SP014）、全能力制品与组合验收（SP015）、Desktop/VS Code/远程/IM（范围外）、登录/验证码绕过、反检测、云端浏览器、导入用户浏览器 profile/Cookie/密码/扩展、把下载文件自动打开或执行。

**保留行为**：三档权限模式与审批语义、`~/.budingx` 单一数据根、Core 的 IO 边界、模块依赖方向、现有工具/命令/无头事件流、SP010 的媒体完整性校验口径。本轮不修改三档权限的语义，只新增工具与工具结果类型。

## 2. 当前状态（已核对的事实）

- 仓库在 master `01ea04e`（0.11.2 已发布）；`src/` 无任何浏览器/Playwright/CDP 代码（全仓 `browser|playwright|puppeteer|cdp` 检索仅一条无关测试字符串）。
- 工具装配在 `src/tui/runtime.ts:374` 的 `tools: ToolHandler[]`；子代理复用同一工具表（`src/core/agent-runtime.ts` 的 `trimTools`），子会话 `id = agentId`，但 `ToolContext` 目前没有会话身份字段。
- `ToolHandler.execute` 返回 `Promise<string>`（`src/core/tools.ts:72`）；唯一两处调用为 `src/core/session.ts:2411` 与 `src/core/side-question.ts:97`。
- `MessageBlock` 只有用户消息的 `image` 块（`src/core/events.ts:112`）；`normalizeForApi` 仅把 user 图片映射为 `image_url`（`src/core/normalize.ts:52`），tool 消息只映射文本；OpenAI 与 Anthropic 适配器均未处理工具图片。
- 权限策略以 `capability: read|write|execute|network` 判定（`src/core/permissions.ts:15`）；`network` 在完全权限档位自动允许、其余档位每次确认且可「本会话记住」（`src/workspace/policy.ts`）；有策略时 requiresApproval 服从策略判定，mandatoryApproval 可强制进入审批通道。
- 模块边界脚本严格限制 `src/*` 依赖方向并把产品运行时依赖白名单钉死为 ink/lowlight/marked/react/string-width（`scripts/checks/module-boundaries.mjs`）。新增 npm 运行时依赖必须同步改白名单，属于本设计刻意避免的变更。
- 纯 JS PNG 编解码已存在于 `src/tui/image-resize.ts`（SP007，`node:zlib`、无原生依赖），但位于 UI 模块，浏览器模块不能反向依赖它。
- 进程树终止逻辑已存在于 `src/exec/runner.ts` 的私有 `killTree`，浏览器启动器需要同样的纪律。
- 本机已安装 Edge 与 Chrome（`C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe`、`C:/Program Files/Google/Chrome/Application/chrome.exe`）；Node 22.18 提供内建 `WebSocket`/`fetch`。
- 参考副本 `WebBrowserTool` 为生成 stub，无导航/点击/截图实现（[排查 §4](../../../docs/reference-tui-replication-audit.md#sp012-浏览器操作)）；本轮没有可对照的本地浏览器实现，门槛不降。

## 3. 方案总览

```text
TUI / headless / serve owner（同一 runtime）
        │  tools: ToolHandler[]（含 Browser）
        ▼
src/browser/
  tools.ts        Browser 工具（action 分派、审批声明、结果格式化）
  manager.ts      按 owner 会话登记 BrowserSession；上限/空闲/回收/dispose
  session.ts      单浏览器会话：进程、页面集、授权、产物、串行队列
  launcher.ts     解析浏览器、隔离 profile、DevToolsActivePort、进程树终止
  cdp.ts          CDP over WebSocket：请求/响应/事件/超时/关闭
  page.ts         页面上下文、代次、ref 解析、动作派发
  snapshot.ts     快照与不可信文本包装
  intercept.ts    Fetch 域请求策略（scheme/主机/日志）
  grants.ts       (owner, session, origin) 交互授权
  url-policy.ts   URL/主机/重定向策略
  artifacts.ts    截图/下载目录、manifest、清理、SHA-256
  image.ts        产物 → 模型图片（JPEG/PNG 上限校验）
  config.ts       ~/.budingx/browser.json（schemaVersion 1）
  test/           单元 + 真实浏览器 e2e（opt-in）
src/imaging/      从 src/tui/image-resize.ts 抽出的纯 JS PNG 编解码 + JPEG 尺寸解析
src/exec/process-tree.ts  从 runner.ts 抽出的进程树终止助手
```

依赖方向：`browser → core（类型）`、`browser → storage（dataRoot/私有文件）`、`browser → imaging`、`browser → exec/process-tree`、`browser → provider/web-fetch（isPrivateHost）`；`tui → browser`；core 不反向依赖 browser。模块边界脚本新增 `browser`、`imaging` 规则并同步禁止反向依赖。

### 3.1 引擎选择（决策 D1）

| 方案 | 优点 | 代价 | 结论 |
| --- | --- | --- | --- |
| A. 自写 CDP + 本机 Chromium | 沿用当前依赖白名单，独立会话和协议拦截可控 | 自行维护元素动作性、弹窗、多页、下载与版本兼容性 | 采用。完成本轮动态定位、原生弹窗、多页和下载上限实测 |
| B. playwright-core + 已安装 Chrome/Edge | 可用 channel 或可执行文件复用本机浏览器，已有 Locator 自动等待、弹窗事件与多页 API | 增加 npm 运行时依赖、制品大小和更新维护；用户安装的浏览器仍需验证版本兼容性 | 已完成对照。三个页面场景通过，下载落盘硬上限需要额外宿主实现 |
| C. 仅 WebFetch/网页抓取 | 实现最省 | 验收明令「不以网页抓取代替浏览器操作」，无法满足 | 否决 |

选用 A。两种驱动在同一台机器的 Chrome 158 上都完成了动态页面点击、一次性确认和子页填表。SP012 受控传输在 65,536 字节限额处阻断，临时目录清空；Playwright 默认浏览器下载在应用读取流前已落满 524,288 字节，满足本仓硬上限仍需额外传输层。A 保留零新增 npm 运行时依赖，继续承担 CDP 兼容维护。原始条件、可复测步骤和各项结果见[引擎对比实测](../engine-comparison.md)。官方行为基准见 [Playwright 本机 Chrome/Edge](https://playwright.dev/docs/browsers#google-chrome--microsoft-edge)、[动作就绪](https://playwright.dev/docs/actionability)、[Playwright MCP](https://github.com/microsoft/playwright-mcp#tools) 和 [Chrome DevTools MCP](https://github.com/ChromeDevTools/chrome-devtools-mcp/blob/main/docs/tool-reference.md)。

### 3.2 会话与进程模型

- 每次 `open` 启动独立浏览器进程：`--headless=new`（可配置）、`--remote-debugging-port=0`、`--user-data-dir=<profile>`、`--no-first-run --no-default-browser-check --disable-background-networking --disable-sync --disable-extensions`；不改用户默认 profile，不传用户 Cookie/密码/扩展。
- profile 路径：`~/.budingx/browser/<ownerSessionId>/<runId>/profile`，0o700 目录、0o600 文件（Windows 下走现有 ACL 收敛助手）。DevTools 端口从 profile 内 `DevToolsActivePort` 读取，只接受回环地址；超时 `BROWSER_START_TIMEOUT`。`executablePath` 只接受能完成 CDP 握手的 Chromium 系浏览器；非 Chromium 或握手失败返回 `BROWSER_CDP_FAILED`/`BROWSER_UNSUPPORTED`，不静默换浏览器。
- 会话状态机：`starting → ready → closing → closed`，异常终态 `crashed`；`closed/crashed` 后动作一律失败并提示 `open`，不静默重启、不重放动作。
- 上限：每 owner `maxSessions`（默认 2），全局 `maxGlobalSessions`（默认 4）；超出返回 `BROWSER_SESSION_LIMIT`。
- 空闲：最后一次工具动作后 `idleTimeoutMs`（默认 600000）触发关闭：删 profile、保留 artifacts、状态记 `closed(idle)`。
- 关闭/崩溃/宿主 dispose 都必须终止整棵进程树（复用抽出的 `terminateProcessTree`），并等待进程退出；manager 的回收定时器在 dispose 时清除。

### 3.3 页面模型、导航与就绪

- 每个 browser 会话维护 `pages: Map<pageId, PageContext>` 与 `activePageId`；CDP `Target.setDiscoverTargets`/`attachToTarget(flatten)` 管理页面；`window.open`/target=_blank 生成新 page（`openerId` 记录来源），**新页不自动切换**，结果里返回 pageId 与 URL。
- 导航：`Page.navigate` + `Page.loadEventFired`/`Page.domContentEventFired`/`Page.lifecycleEvent`（`networkIdle`）；等待条件 `load|domcontentloaded|networkidle`，默认 `load`；导航超时 `BROWSER_NAVIGATION_TIMEOUT`（默认 30000ms）。
- 显式等待：`selector|text|url|network_idle`，条件由注入脚本或事件驱动，不用固定 sleep；每步有 `timeout`（默认 15000ms）与取消；超时 `BROWSER_TIMEOUT` 并返回当前 URL/标题。
- ref 绑定 pageId、frame、文档身份和实际元素。无关 DOM 刷新不使它失效；目标被替换、脱离或文档变化则立即失效。
- 触发动作可携带一次性的 onDialog={type,accept,promptText?}。派发前绑定当前页，匹配时处理一次，未匹配默认 dismiss，完成、取消、超时均清除。返回对话类型与处理结果。
- 请求策略（`intercept.ts`）：启用 Fetch 域逐请求判定；仅允许 http/https，回环与 localhost 默认允许，其他私网/非 http(s) 拒绝并 `failRequest`；重定向链每一跳重新判定；阻断与放行写入会话诊断环（脱敏、限长）。

### 3.4 定位与动作

- `snapshot` 注入脚本遍历可见交互元素（a/button/input/select/textarea/[role]/[contenteditable]/[onclick]），返回 `ref`（`e1`…）、角色、可访问名（aria-label/label/text/placeholder/title）、状态（disabled/checked/value 摘要）；密码字段不读取值，普通文本字段只返回长度；上限 200 个元素、文本 8000 字符、整体不超过 `TOOL_OUTPUT_CAP`，超限标注 `[truncated]`。
- ref 存于页面注入脚本的映射表，绑定页面、文档与节点身份；`click`/`type`/`select`/`scroll` 接受 `ref` 或 `selector`。选择器解析必须唯一，0 个 → `BROWSER_ELEMENT_NOT_FOUND`，多个 → `BROWSER_ELEMENT_AMBIGUOUS`，不默认第一个。
- 点击前等待唯一目标可见、启用、位置稳定、命中测试可接收事件。事件尚未派发时可重新等待；一旦派发，只返回 completed、navigated 或 outcome_unknown。已提交后跳转应保留成功信息，结果未知时禁止自动重放。
- 输入：聚焦元素 → `clear`（Ctrl+A/Backspace 或 DOM 赋值）→ `Input.insertText`；`submit` 发送 Enter；`input[type=password]` 直接拒绝 `BROWSER_PASSWORD_FIELD`，值不进入日志/转录。
- 选择：`select` 动作按 `value` 或 `label` 设置并派发 `change`；滚动支持元素 `scrollIntoView` 与窗口方向滚动（`Input.dispatchMouseEvent` wheel 或 `window.scrollBy`），页数/像素有上限。
- 同一会话动作串行。每次实际派发前重新检查模式、页面、origin、文档与元素；取消或断连需区分已派发与未派发。pressKey 支持导航键与 Escape，hover 按目标节点执行。
- 覆盖边界：本轮支持主文档与同源 iframe 一层；Shadow DOM 只支持 open shadow root。跨域 iframe、closed shadow root 与画布内坐标不做猜测，返回 `BROWSER_UNSUPPORTED` 并说明原因。

### 3.5 权限、审批与不可信内容

- 命令和工具共用宿主实时权限模式。仅 full_access 可用。read_only、workspace_edit 下任何动作在启动、审批、网络、落盘之前返回「该命令只有全自动模式才能使用」。命令不会自行切档。队列取出及异步审批返回时再查模式；退出全自动撤销站点授权并回收浏览器。
- 直接输入的 TUI `/browser` 展示状态，`/browser <action> [JSON参数]` 表达用户对单次动作的指令。宿主执行回调传递可信来源，模型工具参数、粘贴的网页内容和页面脚本均不能伪造来源。直接指令免二次审批。输入值不进入命令历史。
- `/browser allow` 明确授予当前页面 origin 的会话级交互权限，`/browser revoke` 立即撤销；省略目标取当前页。直接执行其他命令不自动建立持续授权。
- Agent 的首次未授权交互通过 mandatoryApproval(input,{sessionId}) 请求用户确认，只有 userApproved（审批结果 via=user）才能新建授权。未授权的模型动作若通过 selector 指定元素，先要求 snapshot 的稳定 ref，避免审批等候时同名节点被替换。普通 approved 也可能来自策略放行，不能用于此判断。
- 按 owner、浏览器会话和 origin 隔离，30 分钟过期，跨站、关闭、切档或崩溃后失效。拒绝后目标事件数为零。既有宿主拒绝规则仍适用。
- 无头或后台没有可响应的人工审批时，有审批需求的调用返回拒绝，不能挂起。
- 每页维护固定容量的诊断记录（JS 异常类别、失败请求、HTTP 状态）。只保留脱敏来源路径和摘要，排除 query、片段、请求体、Cookie 和工具输入。diagnostics 仅返回指定页面记录。
- Browser.type.text 和 onDialog.promptText 在进入工具调用历史、转录、追踪、事件、hooks 与预览前投影为字段长度。原值仅供当次实际执行使用。
- URL 策略：仅 http/https；`localhost`/回环默认允许（`allowLocalhost=true`，本地开发验收需要）；其他私网、`file:`/`data:`/`devtools:`/`chrome:`、含凭据 URL 默认拒绝；`allowedOrigins`（非空时白名单）与 `allowPrivateHosts` 可显式放宽；重定向到被拒目标中止加载并报 `BROWSER_URL_BLOCKED`。
- 上传/下载：上传的路径校验由宿主注入 `validateUpload(path)`（TUI runtime 用 `workspace.resolve` 与凭据名地板规则实现，browser 不 import workspace），拒绝目录/越界/凭据类/超限；下载只允许 http(s)，落会话 downloads 目录，文件名净化、大小上限、结束状态明确，绝不自动打开。
- 预览显示动作、脱敏 URL、元素及输入长度；页面文字与诊断作为不可信工具结果。

- `/browser <自然语言>` 把原提示词提交给 Agent，宿主单独标记该回合。该回合仅提供 Browser 工具，使用全自动权限，操作不建立普通聊天的站点授权。Enter 提交空命令或原有结构化动作继续走直接命令。
- `open` 可指定 `headless:false` 选用有头窗口并回报 sessionId。默认复用最近使用的就绪会话及其当前标签页，其他网址在原标签页导航。同一宿主内可用返回的 `sessionId` 或 `pageId` 选中已有会话或标签。用户明确要求新增时，`newTab` 在同一会话中返回新 pageId。若模型在普通续办任务中调用 `newTab`，宿主复用标签页。

### 3.6 截图、产物与证据

- 截图：`Page.captureScreenshot`（PNG；`full_page` 用 `Page.getLayoutMetrics` + clip，限制最大高度 20000px 与最大字节 8MB，超限返回 `BROWSER_SCREENSHOT_TOO_LARGE`）。写入 `artifacts/<seq>-<pageId>.png`，临时文件 + 原子重命名，私有权限；返回 `{artifactId, path, bytes, sha256, width, height, url, at}`。
- 模型图片由刚写入的同一份 PNG 派生；用现有自研 PNG 缩放，长边 ≤1568、base64 长度 ≤1572864 字节。记录证据图和派生图的尺寸及各自哈希，超限显式退回文字。
- 下载默认禁用浏览器自行保存。显式 download 独占传输，从受控 HTTP(S) 响应流逐块校验类型和累计字节，越限块写入前取消。仅在完整成功后将私有临时文件发布，失败/取消/超时均清理临时文件；见 AC-BA-04。
- 上传解析工作区内的真实文件，检查类型、大小与凭据边界，在受控快照上计算哈希并交给同一页 file input。内容或路径变化需重新校验。允许与拒绝类型以产物需求中的矩阵为准。
- 证据链：每会话 `manifest.jsonl` 追加 `{seq, callId, action, pageId, url, at, artifact?}`；工具结果返回 `artifactId/sha256`，验收用 manifest + 磁盘 + 页面/服务端状态交叉核对（AC-BA-05）。manifest 不含凭据值。
- 清理：关闭会话删 profile；artifacts 默认保留 7 天，启动/空闲回收时按 `retentionDays` 清理并记录删除数量。

### 3.7 工具结果图片通道（关闭 R-05）

- `src/core/tools.ts`：
  - `ToolImage = { mediaType: 'image/png' | 'image/jpeg'; data: string; width: number; height: number; caption?: string }`（`data` 为 base64，单张 ≤1.5MB base64）。
  - `ToolResult = string | { text: string; images?: readonly ToolImage[] }`；`ToolHandler.execute` 与 `PreparedTool.execute` 返回 `Promise<ToolResult>`。
  - `ToolContext` 增加 `sessionId?: string`（Session 总会注入；可选是为了不破坏既有第三方/测试 handler），供 Browser 管理器按 owner 会话隔离。
- `MessageBlock` 增加 `{ type: 'tool_image'; callId: string; id: number; mediaType: string; data: string; width?: number; height?: number; caption?: string }`；工具结果消息同时保存 `tool_result` 与 `tool_image` 块，转录按现有 JSONL 持久化（图片体积受 1.5MB 上限约束）。
- normalizeForApi 先完整输出同一批所有工具结果，包括缺失结果占位，再按调用顺序发送带 callId 标签的图片。OpenAI 与 Anthropic 分别以真实请求形状验序，恢复时不能执行工具。
- 校验与降级：Session 校验 mediaType、base64 字节数与张数（每次 ≤2 张、单张 ≤1.5MB base64；单边 ≤1568 由产生方保证并由浏览器侧测试覆盖，Core 不解码图片）；非法图片拒绝并附文本说明；`vision=false`、单请求媒体上限已满、压缩淘汰 → 只保留文本说明，绝不静默丢图；图片数量计入单请求媒体上限（现有 100 张）与上下文统计。
- 恢复：转录恢复后同一 `tool_image` 块重建图片；数据损坏/缺失明确降级为文本占位。上下文压缩沿用现有按回合淘汰策略：工具图片随所属回合一起淘汰，不额外做跨回合图片保留；每回合图片数量预算沿用现有逻辑。
- TUI：工具卡沿用现有通用渲染，不打印 base64；附加图片的数量以工具结果文本尾注（`[N image(s) attached]`）呈现，终端不渲染图片。

### 3.8 工具面（决策 D2）

Agent 使用一个 Browser 工具。TUI /browser 与它共享动作分派与受控会话；allow/revoke 只供真实 TUI 命令。所有页面动作均可显式传 pageId；省略时取活动页，新页不自动成为活动页。

| action | 参数 | 副作用 | 审批 |
| --- | --- | --- | --- |
| `open` | `session?`, `url?` | 启动进程 | 出网策略 |
| `list` / `status` | `session?` | 无 | 否 |
| `navigate` | `session?`, `url`, `wait?` | 导航 | 出网策略；跨 origin 记录 |
| `snapshot` | `session?`, `pageId?`, `include_text?` | 无 | 否 |
| `click` | `session?`, `pageId?`, `ref?`/`selector`, `button?` | 页面副作用 | 该 origin 交互授权 |
| `type` | `session?`, `ref?`/`selector`, `text`, `clear?`, `submit?` | 页面副作用 | 同上；密码字段拒绝 |
| `select` | `session?`, `ref?`/`selector`, `value?`/`label` | 页面副作用 | 同上 |
| `scroll` | `session?`, `ref?`/`selector?`, `direction`, `amount?` | 页面副作用 | 同上 |
| `wait` | `session?`, `pageId?`, `for`(selector\|text\|url\|network_idle), `value?`, `timeout?` | 无 | 否 |
| `back` / `forward` / `reload` | `session?` | 导航 | 出网策略 |
| `screenshot` | `session?`, `pageId?`, `full_pageId?` | 读 + 写产物 | 出网策略 + 产物写入 |
| `upload` | `session?`, `ref?`/`selector`, `path` | 副作用 | 交互授权 + 工作区文件校验 |
| `download` | `session?`, `ref?`/`selector?`, `url?` | 副作用 + 写产物 | 交互授权 + 大小/目录约束 |
| `hover` / `pressKey` / `diagnostics` | `pageId?`、目标或键；诊断可限量 | 悬停/按键为交互，诊断只读 | 同 §3.5；触发动作可带一次性 onDialog |
| `close` | `session?` | 回收 | 否 |

结果统一为 JSON 文本（首行 `{"ok":true|false,...}` 可解析块 + 人读摘要），字段固定：`action, sessionId, pageId, url, title, state, refs?, text?, artifacts?, pages?, dialogs?, note?, hint?`；错误统一 `{ok:false, code, message}`，错误码前缀 `BROWSER_`（见 §4.4）。结果总长受 `TOOL_OUTPUT_CAP` 约束。

### 3.9 配置与数据路径

`~/.budingx/browser.json`（schemaVersion 1，未知字段保留，非法值拒绝并指出字段；默认值如下）：

```json
{
  "schemaVersion": 1,
  "executablePath": null,
  "headless": true,
  "maxSessions": 2,
  "maxGlobalSessions": 4,
  "idleTimeoutMs": 600000,
  "actionTimeoutMs": 15000,
  "navigationTimeoutMs": 30000,
  "viewport": { "width": 1280, "height": 800 },
  "allowLocalhost": true,
  "allowPrivateHosts": false,
  "allowedOrigins": [],
  "interactGrantTtlMs": 1800000,
  "downloads": { "enabled": true, "maxBytes": 67108864 },
  "uploads": { "maxBytes": 26214400 },
  "artifacts": { "retentionDays": 7, "maxScreenshotBytes": 8388608 },
  "screenshot": { "modelMaxEdge": 1568, "modelMaxBytes": 1572864 }
}
```

数据布局：

```text
~/.budingx/browser/
  <ownerSessionId>/
    <runId>/             # 每次 open 独立 UUID，逻辑会话名可重用
      profile/            # 关闭/空闲/崩溃后删除
      artifacts/<seq>-<pageId>.png
      downloads/<sanitized-name>
      manifest.jsonl
```

环境变量：`BUDINGX_BROWSER_EXECUTABLE`（覆盖 executablePath，测试与非常规安装用）。

### 3.10 失败、取消、恢复与兼容

| 场景 | 行为 |
| --- | --- |
| 未安装/不可执行浏览器 | `BROWSER_BROWSER_NOT_FOUND`，给路径与配置提示；不降级为 WebFetch |
| 启动超时/端口未就绪/握手失败 | `BROWSER_START_TIMEOUT`/`BROWSER_CDP_FAILED`，含脱敏 stderr 摘要 |
| 动作超时、等待不满足 | `BROWSER_TIMEOUT`，保留当前 URL/标题与最后条件 |
| 取消（用户中断/父信号） | `BROWSER_CANCELLED`，停止加载并报告当前 URL；不重放 |
| 浏览器进程崩溃 | `BROWSER_DISCONNECTED`；会话 `crashed`；不自动重建、不重放；`open` 得到全新会话 |
| 权限拒绝（含 headless） | 现有 `BUDINGX_PERMISSION_001` 路径；回合自行结束；不挂起、不越权 |
| 升级/迁移 | 本轮新增配置与数据目录，不迁移旧数据；旧版本无浏览器状态可读，缺失即按无配置默认启动 |
| 兼容性 | 旧 transcript 无 `tool_image` 块照常读取；工具返回字符串的老工具不受影响 |

### 3.11 宿主与子代理

- 工具在 `src/tui/runtime.ts` 装配一次，TUI/headless/serve owner 共用；`Session` 把自身 `id` 注入 `ToolContext.sessionId`，子代理会话以自己的 `agentId` 作为 owner，互不串会话。
- 子代理结束（Session dispose）时管理器清理其 owner 的全部浏览器会话；后台子代理的审批恒拒绝 → 交互动作失败而不是等待。
- observer 会话不装配可写工具，保持只读。

## 4. 变更集

### 4.1 新增文件（拟新增）

| 路径 | 责任 |
| --- | --- |
| `src/browser/types.ts` | BrowserConfig、动作参数、快照/结果/状态类型、错误码 |
| `src/browser/errors.ts` | `BrowserError`（code/message/hint） |
| `src/browser/config.ts` | 读取/校验 `browser.json`；默认值；未知字段保留 |
| `src/browser/url-policy.ts` | scheme/主机/凭据/重定向策略；复用 `isPrivateHost` |
| `src/browser/cdp.ts` | CDP over WebSocket：id 匹配、事件分发、超时、关闭、消息上限 |
| `src/browser/launcher.ts` | 浏览器解析、参数、profile、DevToolsActivePort、版本、终止 |
| `src/browser/manager.ts` | owner 登记、上限、空闲回收、dispose |
| `src/browser/session.ts` | 单会话：页面/队列/授权/产物/状态机 |
| `src/browser/page.ts` | 页面上下文、代次、ref/selector 解析、动作派发 |
| `src/browser/snapshot.ts` | 快照脚本与不可信文本包装、上限 |
| `src/browser/intercept.ts` | Fetch 域请求允许/阻断/诊断环 |
| `src/browser/grants.ts` | interact 授权生命周期（origin/TTL/失效） |
| `src/browser/artifacts.ts` | 截图/下载目录、原子写、manifest、清理 |
| `src/browser/image.ts` | 截图 → 模型图片（尺寸/字节/JPEG） |
| `src/browser/tools.ts` | `createBrowserTools(manager, { getMode, validateUpload })`；审批声明与结果格式 |
| `src/browser/test/*.test.mjs` | 单元/协议 fixture（cdp、策略、快照、授权、产物、上限） |
| `src/browser/test/e2e/*.test.mjs` + `fixture/` | 真实浏览器 e2e（opt-in）与本地 Web fixture |
| `src/imaging/png.ts`、`jpeg.ts`、`index.ts` | 从 `src/tui/image-resize.ts` 抽出的纯 JS 编解码 + JPEG 尺寸 |
| `src/imaging/test/*.test.mjs` | 抽离后的编解码回归（沿用现有断言） |
| `src/exec/process-tree.ts` | 进程树终止助手（从 runner.ts 抽取） |

### 4.2 修改文件

| 路径 | 变更 |
| --- | --- |
| `src/core/tools.ts` | `ToolImage`/`ToolResult`/`ToolContext.sessionId`；execute 返回类型 |
| `src/core/events.ts` | `tool_image` 块类型 |
| `src/core/session.ts` | 注入 sessionId；工具结果与图片校验/上限/降级；图片预算与统计；消息块写入 |
| `src/core/normalize.ts` | 工具图片 → 后续 user 图片消息 |
| `src/core/side-question.ts` | 适配 `ToolResult`（仅取文本；图片不进入旁路问答） |
| `src/provider/anthropic.ts` | 合并相邻 user 消息；保持 image source 映射 |
| `src/provider/openai.ts` | 无需改动（复用 `image_url`） |
| `src/tui/runtime.ts` | 装配 manager/tool；注入 `getMode`/`validateUpload`；注册 disposer；子代理沿用 |
| `src/tui/headless.ts` | 核对只读/拒绝审批行为（预期不改代码或最小改动） |
| `src/tui/image-resize.ts` | 改为 `src/imaging` 的薄 re-export（现有测试路径不变） |
| `src/tui/tsconfig.json` | include `../browser`、`../imaging` |
| `src/exec/runner.ts` | 使用抽出的 `terminateProcessTree` |
| `scripts/checks/module-boundaries.mjs` | 新增 browser/imaging 规则与反向依赖禁令 |
| `src/tui/package.json` | 交付阶段版本升至 0.12.0；依赖不变 |
| `PRODUCT.md`、`README.md`、`src/tui/README.md`、`docs/architecture.md`、`docs/current-status.md`、`docs/iteration-plan.md`、`docs/development.md` | 交付阶段同步用户可见行为、数据路径、配置、已知限制与版本 |
| `THIRD-PARTY-NOTICES.md` | 记录 CDP 为公开协议、浏览器二进制由用户环境提供、不新增第三方代码 |
| `release-notes/v0.12.0.md`、`release-ledger.json` | 版本准备阶段按 buding-version-prepare |

### 4.3 依赖、来源与许可

- 不新增运行时 npm 依赖；`src/tui/package.json` 依赖与白名单不变（仅版本号变化）。
- 新增代码全部本仓独立编写；CDP 依据公开协议文档实现，不复制第三方客户端源码；浏览器二进制不随包分发、不嵌入。
- 复用的是本仓已核对符号：`isPrivateHost`（provider/web-fetch）、`Workspace.resolve`/凭据名地板规则、`dataRoot`/私有文件助手、`terminateProcessTree`（抽取后）、PNG 编解码（原有 SP007 自研实现）。
- 许可：无新增第三方许可面；`THIRD-PARTY-NOTICES.md` 不新增组件行。

### 4.4 错误码

`BROWSER_BROWSER_NOT_FOUND`、`BROWSER_START_TIMEOUT`、`BROWSER_CDP_FAILED`、`BROWSER_DISCONNECTED`、`BROWSER_SESSION_LIMIT`、`BROWSER_SESSION_CLOSED`、`BROWSER_NOT_OWNER`、`BROWSER_UNKNOWN_SESSION`、`BROWSER_CONFIG_INVALID`、`BROWSER_URL_BLOCKED`、`BROWSER_APPROVAL_REQUIRED`、`BROWSER_INTERACT_DENIED`、`BROWSER_STALE_REF`、`BROWSER_ELEMENT_NOT_FOUND`、`BROWSER_ELEMENT_AMBIGUOUS`、`BROWSER_ELEMENT_NOT_VISIBLE`、`BROWSER_PASSWORD_FIELD`、`BROWSER_TIMEOUT`、`BROWSER_NAVIGATION_TIMEOUT`、`BROWSER_CANCELLED`、`BROWSER_SCREENSHOT_TOO_LARGE`、`BROWSER_ARTIFACT_WRITE_FAILED`、`BROWSER_UPLOAD_DENIED`、`BROWSER_UPLOAD_TOO_LARGE`、`BROWSER_DOWNLOAD_DENIED`、`BROWSER_DOWNLOAD_TOO_LARGE`、`BROWSER_DOWNLOAD_FAILED`、`BROWSER_UNSUPPORTED`。

## 5. AC 与验证层

AC 正本见四份需求文档；本设计的验证分配如下（每条 AC 至少一个单元/协议用例，关键路径另有真实浏览器或真实进程证据）：

| AC | 设计决策 | 最小测试层 | 真实证据 |
| --- | --- | --- | --- |
| AC-BS-01、AC-BS-02、AC-BS-04、AC-BS-05、AC-BS-06、AC-BS-07 | §3.1–3.2、§3.10 | 协议 fixture（cdp/launcher/manager）+ 可注入时钟 | 真实浏览器进程、profile 目录、kill/重启 |
| AC-BS-03 | §3.3 | 等待条件单元 | 真实本地 fixture 延迟页 |
| AC-PA-01、AC-PA-02、AC-PA-03、AC-PA-04、AC-PA-05、AC-PA-09 | §3.3–3.4 | 快照/ref/选择器单元 | 真实浏览器 e2e（DOM + `/api/state`） |
| AC-PA-06、AC-PA-07、AC-PA-08 | §3.5 | 授权生命周期/审批矩阵/URL 策略/密码拒绝单元 | 真实浏览器注入诱导文本与密码字段 |
| AC-BA-01、AC-BA-03、AC-BA-04、AC-BA-05、AC-BA-06 | §3.6 | 产物命名/上限/清理/manifest 单元 | 真实浏览器截图/上传/下载 + 磁盘哈希 |
| AC-BA-02、AC-TI-01、AC-TI-02、AC-TI-03、AC-TI-04、AC-TI-05 | §3.7 | Session/normalize/适配器/转录 roundtrip 单元 | 真实 Provider 图片识别轨迹；无凭据时 UNVERIFIED |
| 交叉：模块边界/依赖/回归 | §4 | `npm run test:checks`、`npm test` | 门禁 GREEN |

验证命令（真实存在，cwd 仓库根）：`npm run build`、`npm run test:unit`、`npm run test:checks`、`npm test`、`npm run merge:gate`；真实浏览器 e2e 为 opt-in：`BUDINGX_BROWSER_E2E=1 node --test src/browser/test/e2e/browser-e2e.test.mjs`（见计划 T15）。零测试、全 skip、基础设施失败不记 PASS。

## 6. 风险与开放项

| 风险 | 影响 | 缓解/恢复条件 |
| --- | --- | --- |
| 无浏览器或企业策略禁用远程调试 | 浏览器能力无法验收 | 明确错误码；在装有浏览器的验收机取证；CI 不把缺证记 PASS |
| CDP 域/事件在 Edge/Chrome 版本间漂移 | 动作或等待失败 | 只用稳定子集；握手校验 version；失败诊断附版本 |
| 交互授权粒度过粗/过细 | 多步流程打断或安全边界模糊 | origin 级 + 30 分钟 TTL + 显式审批预览；后续按用户反馈调整 |
| 请求拦截遗漏 WebSocket/Worker 出网 | 页面脚本可外联 | 拦截 HTTP(S) 请求；诊断记录；已知限制写入 PRODUCT；SP015 再评估 |
| 工具图片膨胀转录/上下文 | 会话变大 | 每次 ≤2 张，按回合淘汰，统一单请求媒体上限 |
| 下载恶意文件 | 用户风险 | 私有目录、不自动打开、大小上限、需交互授权、SHA-256 记录 |
| 抽取 imaging/process-tree 造成回归 | 现有图片/命令行为受扰 | 先搬移再改调用方，保留 re-export 与既有测试全绿 |

**v0.2 决策**
D1 先实现原生 CDP，并保留与 playwright-core + 本机浏览器的实测比较。D2/D7 采用 Browser 工具与 /browser 命令。D3 使用全自动模式门槛和 §3.5 的直接指令与站点授权。D4/D5/D6 沿用受限工具图片、密码字段拒绝和七天产物保留。

## 7. 参考实现（budingWorkerSpace）对照

| 对照点 | 参考事实 | 本轮处理 |
| --- | --- | --- |
| 浏览器工具本体 | `WebBrowserTool` 为生成 stub，无导航/点击/截图实现（[排查 §4](../../../docs/reference-tui-replication-audit.md#sp012-浏览器操作)） | 无本地实现可参考；行为以高级能力计划、公开 CDP 协议与用户实际使用为准，全自写；不宣称对齐 |
| 工具注册与卡片 | 工具以 `ToolHandler` 名称/描述/参数注册，TUI 通用卡片渲染 | 沿用本仓 `ToolHandler` 与工具卡；新增 `Browser` 名称不与参考冲突，不复制参考工具 schema |
| 会话与权限 | 本仓已有三档权限、审批来源与工具输出版面 | 共用实时 full_access 门槛，直接命令与 Agent 调用按 §3.5 区分来源 |
| 宿主 | TUI/headless/serve 共用 runtime | 复用现有装配与 dispose 纪律 |
| 偏离 | 参考无实现 | 允许优化与自研；偏离不涉及核心逻辑背离，因无核心逻辑可对照；`CAP-L2-15` 行为锚点保持不变 |

## 8. 文档与发布影响

- 用户可见变化：`Browser` 工具与动作面、`~/.budingx/browser` 数据路径、`browser.json` 配置与 `BUDINGX_BROWSER_EXECUTABLE`、截图图片进入模型、私有产物清理；交付时必须同步 PRODUCT.md（版本与功能、使用说明、已知限制、版本历史）、`docs/architecture.md`（新模块与依赖方向）、`docs/current-status.md`、`docs/iteration-plan.md` SP012 行注释、`docs/development.md`（e2e 命令与环境变量）、根 README 与 `src/tui/README.md`。
- 版本：本轮交付为重能力 minor → 0.12.0（按 buding-version-prepare 执行，未发布前写「已准备/待发布」，不写成 latest）。
- 产品说明书与文档同步在交付阶段完成；设计阶段不改说明书，理由是无已交付行为。


## 9. 0.12.0 追加的团队和终端行为

- 团队目录沿用 `teamsDir(home)`，参考仓 `src/utils/envUtils.ts` 的 `getTeamsDir` 也从用户配置根定位 teams。工具的 list/use 根据用户目录列出身份、状态、角色和近期任务，允许从其他 cwd 发现团队。执行位置与会话归属仍从团队记录取得。
- 已有候选先复用。不能判断用途时让模型向用户显示候选并询问；匹配、创建并发与旧会话见[需求与用例](../team-management/requirements.md)。
- 面板和命令共用删除预览。用户确认后在锁内重新检查团队、Git 登记、目录身份和未提交内容；逐项记录回收结果后删除团队元数据。取消不写入状态，失败后可重新预览剩余目标。
- 全屏输入框的上下边线共用 ACCENT。成功切档时保留状态栏徽标及快捷键，保存失败仍提示。
