# SP012 · 浏览器操作设计

版本 v0.1（草稿，待用户审阅）｜2026-12-02｜输入基线 master `01ea04e`（npm 0.11.2 已发布）｜功能分支 `feature/SP012/browser-operations`

需求正本：[browser-session](../browser-session/requirements.md) · [page-actions](../page-actions/requirements.md) · [browser-artifacts](../browser-artifacts/requirements.md) · [tool-image-results](../tool-image-results/requirements.md)｜实施计划：[plan.zh.md](plan.zh.md)

身份：功能范围与验收门槛 USER_CONFIRMED（[路线图 r8](../../../docs/iteration-plan.md#迭代总表)、[高级能力计划](../../../docs/advanced-capabilities-plan.md#sp012--浏览器操作)）；技术方案、AC 与任务拆分 MODEL_PROPOSED；本文件为 Agent 自审对象，本轮按用户要求先交审阅。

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
- 权限策略以 `capability: read|write|execute|network` 判定（`src/core/permissions.ts:15`）；`network` 在完全权限档位自动允许、其余档位每次确认且可「本会话记住」（`src/workspace/policy.ts`）；`requiresApproval` 与 `mandatoryApproval` 可强制进入审批通道（`src/core/session.ts:2164`、`:2265`）。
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
| A. 自写 CDP 客户端 + 本机 Chromium 系浏览器 | 零新增运行时依赖；不随包分发浏览器；隔离 profile 与请求拦截完全可控；公开协议 | 需自实现连接、等待、动作、快照、下载事件；站点兼容性由真实浏览器承担 | **采用** |
| B. Playwright（playwright-core + 浏览器下载） | 定位/等待成熟，开发快 | 违反依赖白名单；npm 制品变大或需额外安装步骤；新增许可与版本面 | 否决 |
| C. 仅 WebFetch/网页抓取 | 实现最省 | 验收明令「不以网页抓取代替浏览器操作」，无法满足 | 否决 |

D1 为 MODEL_PROPOSED，需用户确认。A 案的失败模式是显式的：没有浏览器 → `BROWSER_BROWSER_NOT_FOUND`，不伪造成功。

### 3.2 会话与进程模型

- 每次 `open` 启动独立浏览器进程：`--headless=new`（可配置）、`--remote-debugging-port=0`、`--user-data-dir=<profile>`、`--no-first-run --no-default-browser-check --disable-background-networking --disable-sync --disable-extensions`；不改用户默认 profile，不传用户 Cookie/密码/扩展。
- profile 路径：`~/.budingx/browser/<ownerSessionId>/<browserSessionName>/profile`，0o700 目录、0o600 文件（Windows 下走现有 ACL 收敛助手）。DevTools 端口从 profile 内 `DevToolsActivePort` 读取，只接受回环地址；超时 `BROWSER_START_TIMEOUT`。`executablePath` 只接受能完成 CDP 握手的 Chromium 系浏览器；非 Chromium 或握手失败返回 `BROWSER_CDP_FAILED`/`BROWSER_UNSUPPORTED`，不静默换浏览器。
- 会话状态机：`starting → ready → closing → closed`，异常终态 `crashed`；`closed/crashed` 后动作一律失败并提示 `open`，不静默重启、不重放动作。
- 上限：每 owner `maxSessions`（默认 2），全局 `maxGlobalSessions`（默认 4）；超出返回 `BROWSER_SESSION_LIMIT`。
- 空闲：最后一次工具动作后 `idleTimeoutMs`（默认 600000）触发关闭：删 profile、保留 artifacts、状态记 `closed(idle)`。
- 关闭/崩溃/宿主 dispose 都必须终止整棵进程树（复用抽出的 `terminateProcessTree`），并等待进程退出；manager 的回收定时器在 dispose 时清除。

### 3.3 页面模型、导航与就绪

- 每个 browser 会话维护 `pages: Map<pageId, PageContext>` 与 `activePageId`；CDP `Target.setDiscoverTargets`/`attachToTarget(flatten)` 管理页面；`window.open`/target=_blank 生成新 page（`openerId` 记录来源），**新页不自动切换**，结果里返回 pageId 与 URL。
- 导航：`Page.navigate` + `Page.loadEventFired`/`Page.domContentEventFired`/`Page.lifecycleEvent`（`networkIdle`）；等待条件 `load|domcontentloaded|networkidle`，默认 `load`；导航超时 `BROWSER_NAVIGATION_TIMEOUT`（默认 30000ms）。
- 显式等待：`selector|text|url|network_idle`，条件由注入脚本或事件驱动，不用固定 sleep；每步有 `timeout`（默认 15000ms）与取消；超时 `BROWSER_TIMEOUT` 并返回当前 URL/标题。
- 代次：页面注入脚本在每次文档创建时建立 `generation`（每次顶层文档更新 +1），并用 `MutationObserver` 递增 `mutationSeq`；快照记录 `(generation, mutationSeq)`。动作前重查 ref 与代次，任一不匹配返回 `BROWSER_STALE_REF`。
- 弹窗：`Page.javascriptDialogOpening` 默认自动 `Page.handleJavaScriptDialog(accept:false)` 并在结果标注；显式 `dialog` 动作可 accept/dismiss/填 prompt 文本。动作进行中出现弹窗先记录再按默认策略处理。
- 请求策略（`intercept.ts`）：启用 Fetch 域逐请求判定；仅允许 http/https，回环与 localhost 默认允许，其他私网/非 http(s) 拒绝并 `failRequest`；重定向链每一跳重新判定；阻断与放行写入会话诊断环（脱敏、限长）。

### 3.4 定位与动作

- `snapshot` 注入脚本遍历可见交互元素（a/button/input/select/textarea/[role]/[contenteditable]/[onclick]），返回 `ref`（`e1`…）、角色、可访问名（aria-label/label/text/placeholder/title）、状态（disabled/checked/value 摘要）；密码字段不读取值，普通文本字段只返回长度或截断摘要；上限 200 个元素、文本 8000 字符、整体不超过 `TOOL_OUTPUT_CAP`，超限标注 `[truncated]`。
- ref 存于页面注入脚本的映射表，绑定 `(generation, mutationSeq)`；`click`/`type`/`select`/`scroll` 接受 `ref` 或 `selector`。选择器解析必须唯一，0 个 → `BROWSER_ELEMENT_NOT_FOUND`，多个 → `BROWSER_ELEMENT_AMBIGUOUS`，不默认第一个。
- 点击：`scrollIntoViewIfNeeded` → `DOM.getBoxModel` → 元素中心 `Input.dispatchMouseEvent`（mousePressed/mouseReleased，左键默认）；派发前后各查一次代次，变化则失败并报告（AC-PA-04）。不可见/被遮挡元素明确失败，不做坐标猜测。
- 输入：聚焦元素 → `clear`（Ctrl+A/Backspace 或 DOM 赋值）→ `Input.insertText`；`submit` 发送 Enter；`input[type=password]` 直接拒绝 `BROWSER_PASSWORD_FIELD`，值不进入日志/转录。
- 选择：`select` 动作按 `value` 或 `label` 设置并派发 `change`；滚动支持元素 `scrollIntoView` 与窗口方向滚动（`Input.dispatchMouseEvent` wheel 或 `window.scrollBy`），页数/像素有上限。
- 动作串行：同一 browser 会话一个动作队列；取消信号中止等待并 `Page.stopLoading`，返回 `BROWSER_CANCELLED` 与当前 URL。等待审批期间页面可能已变化：审批返回后先重查 origin/代次/ref，任何变化则返回 `BROWSER_STALE_REF` 或要求重新导航，不沿用审批时的旧元素与旧 origin。
- 覆盖边界：本轮支持主文档与同源 iframe 一层；Shadow DOM 只支持 open shadow root。跨域 iframe、closed shadow root 与画布内坐标不做猜测，返回 `BROWSER_UNSUPPORTED` 并说明原因。

### 3.5 权限、审批与不可信内容

- `Browser` 工具 `capability` 恒为 `network`（出网）：完全权限档位按现有策略自动允许；其他档位每次确认且可「本会话记住」——沿用现有策略，不新增 capability 枚举。
- **交互授权**（决策 D3）：使用点击/输入/选择/滚动/上传/下载等副作用动作前，需要 `(owner, browserSession, origin)` 的会话级 interact 授权：
  - 无授权时 `requiresApproval` 返回 true，进入宿主审批；预览显示动作、URL、元素描述与输入摘要（截断）。
  - 审批通过（`context.approved`）后记录授权，同 origin 后续动作不再逐次打断；跨 origin 导航、会话关闭、30 分钟 TTL、进程崩溃即失效。
  - 授权只能由审批通道建立；页面文本与页面脚本无法建立、扩大或复用授权（页面内容只是工具输出的不可信数据）。
  - headless/后台子代理的审批网关恒拒绝 → 交互动作被拒绝、回合自行结束，不挂起。
  - **只读模式**（`read_only`）下交互动作直接拒绝（`BROWSER_INTERACT_DENIED`），只能 open/navigate/snapshot/screenshot；避免「仅可查看」档位通过审批产生远端副作用。截图/产物写入 `~/.budingx` 私有目录，不修改工作区，因此只读模式允许。`createBrowserTools` 因此注入 `getMode(): PermissionMode`。
  - 完全权限档位仍需首次交互授权：这是对「完全权限＝自动执行」的**有意收紧**，理由是远端页面副作用不可撤销且页面内容不可信；用户可为该 origin 一次性确认后连续操作。
- URL 策略：仅 http/https；`localhost`/回环默认允许（`allowLocalhost=true`，本地开发验收需要）；其他私网、`file:`/`data:`/`devtools:`/`chrome:`、含凭据 URL 默认拒绝；`allowedOrigins`（非空时白名单）与 `allowPrivateHosts` 可显式放宽；重定向到被拒目标中止加载并报 `BROWSER_URL_BLOCKED`。
- 上传/下载：上传的路径校验由宿主注入 `validateUpload(path)`（TUI runtime 用 `workspace.resolve` 与凭据名地板规则实现，browser 不 import workspace），拒绝目录/越界/凭据类/超限；下载只允许 http(s)，落会话 downloads 目录，文件名净化、大小上限、结束状态明确，绝不自动打开。
- 审批预览与日志对输入值做截断（默认 80 字符），不打印 base64、Cookie、令牌。

### 3.6 截图、产物与证据

- 截图：`Page.captureScreenshot`（PNG；`full_page` 用 `Page.getLayoutMetrics` + clip，限制最大高度 20000px 与最大字节 8MB，超限返回 `BROWSER_SCREENSHOT_TOO_LARGE`）。写入 `artifacts/<seq>-<pageId>.png`，临时文件 + 原子重命名，私有权限；返回 `{artifactId, path, bytes, sha256, width, height, url, at}`。
- 模型图片：截图成功后按 `screenshot.modelMaxEdge=1568`、`modelMaxBytes=1572864` 生成模型图片（优先复用原 PNG；超限用 CDP 以 JPEG 质量 80 重截同视口），经工具图片通道附入下一请求；`vision=false` 时只回文本说明。
- 下载：`Browser.setDownloadBehavior({behavior:'allow', downloadPath})` + `Browser.downloadWillBegin/downloadProgress`；等待完成或取消/超时；`suggestedFilename` 净化（去掉路径分隔符与控制字符），冲突加序号；结束后校验位于 downloads 根内、大小上限 64MB、SHA-256。
- 上传：`DOM.setFileInputFiles` 前校验 ref 是 `input[type=file]`、文件在工作区内且非凭据类、≤25MB；结果返回文件大小与 SHA-256；服务端收到的哈希用于 e2e 断言。
- 证据链：每会话 `manifest.jsonl` 追加 `{seq, callId, action, pageId, url, at, artifact?}`；工具结果返回 `artifactId/sha256`，验收用 manifest + 磁盘 + 页面/服务端状态交叉核对（AC-BA-05）。manifest 不含凭据值。
- 清理：关闭会话删 profile；artifacts 默认保留 7 天，启动/空闲回收时按 `retentionDays` 清理并记录删除数量；manual 清理入口留到 SP015（本轮不做 `/browser` 命令）。

### 3.7 工具结果图片通道（关闭 R-05）

- `src/core/tools.ts`：
  - `ToolImage = { mediaType: 'image/png' | 'image/jpeg'; data: string; width: number; height: number; caption?: string }`（`data` 为 base64，单张 ≤1.5MB base64）。
  - `ToolResult = string | { text: string; images?: readonly ToolImage[] }`；`ToolHandler.execute` 与 `PreparedTool.execute` 返回 `Promise<ToolResult>`。
  - `ToolContext` 增加 `sessionId?: string`（Session 总会注入；可选是为了不破坏既有第三方/测试 handler），供 Browser 管理器按 owner 会话隔离。
- `MessageBlock` 增加 `{ type: 'tool_image'; callId: string; id: number; mediaType: string; data: string; width?: number; height?: number; caption?: string }`；工具结果消息同时保存 `tool_result` 与 `tool_image` 块，转录按现有 JSONL 持久化（图片体积受 1.5MB 上限约束）。
- `normalizeForApi`：tool 消息先输出 `role: 'tool'` 文本；按序收集其 `tool_image` 块，紧随其后输出一条 `role:'user'` 的消息（text 标签 `<tool_image call_id="…" caption="…"/>` + 图像 parts；caption 做 XML 属性转义并截断）。OpenAI 兼容与 Anthropic 均使用现有 `image_url` → 适配器路径；Anthropic 适配器新增相邻 user 消息合并，保证合法请求形状。
- 校验与降级：Session 校验 mediaType、base64 字节数与张数（每次 ≤2 张、单张 ≤1.5MB base64；单边 ≤1568 由产生方保证并由浏览器侧测试覆盖，Core 不解码图片）；非法图片拒绝并附文本说明；`vision=false`、单请求媒体上限已满、压缩淘汰 → 只保留文本说明，绝不静默丢图；图片数量计入单请求媒体上限（现有 100 张）与上下文统计。
- 恢复：转录恢复后同一 `tool_image` 块重建图片；数据损坏/缺失明确降级为文本占位。上下文压缩沿用现有按回合淘汰策略：工具图片随所属回合一起淘汰，不额外做跨回合图片保留；每回合图片数量预算沿用现有逻辑。
- TUI：工具卡沿用现有通用渲染，不打印 base64；附加图片的数量以工具结果文本尾注（`[N image(s) attached]`）呈现，终端不渲染图片。

### 3.8 工具面（决策 D2）

单一 `Browser` 工具（action 分派），减少工具表膨胀并让审批/结果形状统一：

| action | 参数 | 副作用 | 审批 |
| --- | --- | --- | --- |
| `open` | `session?`, `url?` | 启动进程 | 出网策略 |
| `list` / `status` | `session?` | 无 | 否 |
| `navigate` | `session?`, `url`, `wait?` | 导航 | 出网策略；跨 origin 记录 |
| `snapshot` | `session?`, `page?`, `include_text?` | 无 | 否 |
| `click` | `session?`, `page?`, `ref?`/`selector`, `button?` | 页面副作用 | 该 origin 交互授权 |
| `type` | `session?`, `ref?`/`selector`, `text`, `clear?`, `submit?` | 页面副作用 | 同上；密码字段拒绝 |
| `select` | `session?`, `ref?`/`selector`, `value?`/`label` | 页面副作用 | 同上 |
| `scroll` | `session?`, `ref?`/`selector?`, `direction`, `amount?` | 页面副作用 | 同上 |
| `wait` | `session?`, `page?`, `for`(selector\|text\|url\|network_idle), `value?`, `timeout?` | 无 | 否 |
| `back` / `forward` / `reload` | `session?` | 导航 | 出网策略 |
| `screenshot` | `session?`, `page?`, `full_page?` | 读 + 写产物 | 出网策略 + 产物写入 |
| `upload` | `session?`, `ref?`/`selector`, `path` | 副作用 | 交互授权 + 工作区文件校验 |
| `download` | `session?`, `ref?`/`selector?`, `url?` | 副作用 + 写产物 | 交互授权 + 大小/目录约束 |
| `dialog` | `session?`, `page?`, `accept`, `prompt_text?` | 页面副作用 | 交互授权 |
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
    <sessionName>/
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
| 工具图片膨胀转录/上下文 | 会话变大 | 1.5MB/2 张/单边 1568 上限；压缩保留最近 2 张；统计可见 |
| 下载恶意文件 | 用户风险 | 私有目录、不自动打开、大小上限、需交互授权、SHA-256 记录 |
| 抽取 imaging/process-tree 造成回归 | 现有图片/命令行为受扰 | 先搬移再改调用方，保留 re-export 与既有测试全绿 |

**待用户拍板（MODEL_PROPOSED 默认值，可在审阅时直接改）**：
D1 引擎＝自写 CDP + 本机 Chromium（否决 Playwright）；D2 工具面＝单一 `Browser` action 工具；D3 交互授权＝origin 级会话授权，30 分钟 TTL，不持久化；D4 本轮关闭 R-05，工具图片上限 1.5MB/2 张/1568px；D5 密码字段一律拒绝输入；D6 profile 关闭即删、artifacts 保留 7 天；D7 本轮不新增 `/browser` 命令（管理经 `Browser list/status/close`，命令面留给 SP015）。

## 7. 参考实现（budingWorkerSpace）对照

| 对照点 | 参考事实 | 本轮处理 |
| --- | --- | --- |
| 浏览器工具本体 | `WebBrowserTool` 为生成 stub，无导航/点击/截图实现（[排查 §4](../../../docs/reference-tui-replication-audit.md#sp012-浏览器操作)） | 无本地实现可参考；行为以高级能力计划、公开 CDP 协议与用户实际使用为准，全自写；不宣称对齐 |
| 工具注册与卡片 | 工具以 `ToolHandler` 名称/描述/参数注册，TUI 通用卡片渲染 | 沿用本仓 `ToolHandler` 与工具卡；新增 `Browser` 名称不与参考冲突，不复制参考工具 schema |
| 会话与权限 | 三档权限 + 审批网关；本仓已有 `network` 能力语义 | 复用现有权限/审批，不新增能力枚举；交互授权作为工具内部授权层，不改变权限语义 |
| 宿主 | TUI/headless/serve 共用 runtime | 复用现有装配与 dispose 纪律 |
| 偏离 | 参考无实现 | 允许优化与自研；偏离不涉及核心逻辑背离，因无核心逻辑可对照；`CAP-L2-15` 行为锚点保持不变 |

## 8. 文档与发布影响

- 用户可见变化：`Browser` 工具与动作面、`~/.budingx/browser` 数据路径、`browser.json` 配置与 `BUDINGX_BROWSER_EXECUTABLE`、截图图片进入模型、私有产物清理；交付时必须同步 PRODUCT.md（版本与功能、使用说明、已知限制、版本历史）、`docs/architecture.md`（新模块与依赖方向）、`docs/current-status.md`、`docs/iteration-plan.md` SP012 行注释、`docs/development.md`（e2e 命令与环境变量）、根 README 与 `src/tui/README.md`。
- 版本：本轮交付为重能力 minor → 0.12.0（按 buding-version-prepare 执行，未发布前写「已准备/待发布」，不写成 latest）。
- 产品说明书与文档同步在交付阶段完成；设计阶段不改说明书，理由是无已交付行为。
