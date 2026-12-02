# SP012 浏览器操作实施计划

> **For agentic workers:** 本计划按任务逐条实施；每个任务先写失败用例（RED）、再最小实现、复测（GREEN）后本地提交（提交说明中文）。执行方式按 `superpowers:executing-plans` 或用户指定方式；不得跳过真实浏览器证据或把 skip 记为 PASS。

**Goal:** 在 TUI 宿主中提供隔离、可控、可诊断的真实浏览器操作（会话/导航、定位与交互、截图/上传/下载与证据），并打通工具结果图片进入模型上下文的通道，关闭 SP010 R-05。

**Architecture:** 新增 `src/browser` 能力层（自写 CDP over WebSocket + 本机 Chromium 系浏览器，零新增运行时依赖），经单一 `Browser` 工具接入现有 `ToolHandler`/权限审批/工具卡；`src/core` 扩展 `ToolResult`/`tool_image` 块与 `ToolContext.sessionId`，`src/imaging` 承接 TUI 自研 PNG 编解码；模块边界脚本登记新模块与禁止反向依赖。

**Tech Stack:** Node.js ≥ 22.18（内建 `WebSocket`/`fetch`/`zlib`/`crypto`/`child_process`）、TypeScript 5.9.3、Node test runner、Ink 8（仅既有 TUI 层）、本机 Edge/Chrome/Chromium。不引入 Playwright/Puppeteer/Bun。

**Spec:** [design.zh.md](design.zh.md)（v0.1 待审阅）｜需求：[browser-session](../browser-session/requirements.md)、[page-actions](../page-actions/requirements.md)、[browser-artifacts](../browser-artifacts/requirements.md)、[tool-image-results](../tool-image-results/requirements.md)

## Global Constraints

- 默认分支 master；本轮功能分支 `feature/SP012/browser-operations`（已从 master `01ea04e` 创建），全部本地提交在本分支，提交说明中文。
- Node.js ≥ 22.18，ESM，TypeScript，2 空格、无分号，匹配现有文件；禁止 Bun。
- **不新增运行时 npm 依赖**；`src/tui/package.json` 依赖白名单保持 `ink/lowlight/marked/react/string-width`，只允许交付阶段改版本号。
- `src/core` 不 import `src/browser`/`src/tui`/IO 模块；`src/browser` 不得 import `src/tui`；`src/imaging` 不得 import 其它能力层；模块边界由 `npm run test:checks` 强制。
- 用户数据只经 `os.homedir()` 落到 `~/.budingx`；禁止读写 `~/.claude`；不导入用户浏览器 profile/Cookie/密码/扩展。
- 三档权限（read_only/workspace_edit/full_access）与现有审批语义不变；交互授权只能由审批通道建立。
- 浏览器二进制由用户环境提供，不随 npm 分发；不得把下载文件自动打开或执行。
- 真实浏览器证据与 fixture/单元证据分开记录；没有执行、全部 skip、基础设施失败均记 UNVERIFIED，不记 PASS。
- 所有面向模型的工具文本用英文 + 稳定错误码；错误码以 `BROWSER_` 开头。
- 产品说明书（PRODUCT.md）与版本文档在交付任务中同步；未发布版本写「已准备/待发布」。

## Review Focus

1. 动作解析与派发之间页面导航或重渲染 → 必须失败（stale/race），不能把事件发给新页面或错误元素。
2. 跨 origin、私网、非 http(s) 或带凭据 URL → 必须阻断或要求对应 origin 授权；页面正文不能建立或扩大授权。
3. 超大截图、上传、下载或工具图片 → 必须有上限、明确降级与清理，不静默截断、不撑爆上下文/转录。
4. 浏览器崩溃、空闲回收、宿主退出、子代理结束 → 无孤儿进程、无重放、无跨会话串写。
5. 工具图片在 vision=false、转录恢复、上下文压缩、旁路问答下 → 明确降级或重建，不丢图、不伪图、不报成功。

---

## 任务总览与依赖

| 任务 | 内容 | AC | 依赖 |
| --- | --- | --- | --- |
| T0 | 立项、需求/设计/计划与基线登记 | — | — |
| T1 | `src/imaging` 抽取（PNG/JPEG） | TI-05 | T0 |
| T2 | 进程树终止助手抽取 | BS-04 | T0 |
| T3 | 配置与 URL/主机策略 | BS-07、PA-07 | T0 |
| T4 | CDP 客户端与协议 fixture | BS-01/04/07 | T3 |
| T5 | 浏览器启动器与真实启动 smoke | BS-01、BS-07 | T2、T4 |
| T6 | Core 工具结果图片契约与映射 | TI-01～05 | T1 |
| T7 | 浏览器会话管理器（owner/上限/空闲/dispose） | BS-02、BS-05、BS-06 | T5 |
| T8 | 页面上下文、快照与 ref | PA-01、PA-03 | T5、T7 |
| T9 | 导航、等待、弹窗/新页、请求拦截 | BS-03、PA-04/05/07 | T7、T8 |
| T10 | 点击/输入/选择/滚动与过期定位 | PA-02、PA-03、PA-08 | T8 |
| T11 | 交互授权与审批矩阵 | PA-06、BS-06 | T7、T10 |
| T12 | 截图与模型图片 | BA-01、BA-02 | T6、T9、T11 |
| T13 | 上传与下载 | BA-03、BA-04 | T11、T12 |
| T14 | `Browser` 工具装配与宿主接线 | BS-06、PA-09 支撑 | T7–T13 |
| T15 | 真实浏览器 e2e 与证据 | PA-09、BA-05、BS-01/03/04 | T14 |
| T16 | 文档、产品说明书与 0.12.0 版本准备 | 交叉 | T15 |
| T17 | 交付收口、门禁、合入与推送 | 交叉 | T16 |

---

### Task 0: 立项、文档与基线登记

**AC:** —（流程任务）
**依赖:** 无
**Files:**
- Create: `SP/SP012/requirements-summary.md`
- Create: `SP/SP012/browser-session/{requirements.md,STATUS.md}`、`SP/SP012/page-actions/{requirements.md,STATUS.md}`、`SP/SP012/browser-artifacts/{requirements.md,STATUS.md}`、`SP/SP012/tool-image-results/{requirements.md,STATUS.md}`
- Create: `SP/SP012/design/{design.zh.md,plan.zh.md}`

**Consumes:** 路线图 r8、高级能力计划、SP010 readiness R-05、参考排查 §4。
**Produces:** 需求/设计/计划正本与阶段状态；基线 `master 01ea04e`、分支 `feature/SP012/browser-operations`。

- [ ] **Step 1:** `git status --short` 为空、`git log -1 --oneline` 记录基线；确认分支基于 master。
- [ ] **Step 2:** 写四份需求、迭代汇总、STATUS 与设计/计划；逐项标注 USER_CONFIRMED/MODEL_PROPOSED/OPEN。
- [ ] **Step 3:** 设计自审：对照[设计大纲](../../../skills/buding-sdd/references/design-and-plan.md)，检查责任层、契约、状态归属、失败/取消/恢复、验证分层与 AC 覆盖。
- [ ] **Step 4:** 本地提交：`git add SP/SP012 && git commit -m "docs(SP012): 建立浏览器操作需求、设计与实施计划草稿"`。
- [ ] **Step 5:** 交用户审阅设计与计划，按审阅意见更新版本后再进入 T1；未获审阅前不写产品代码。

**验证:** `git log -1 --oneline`、文档相对链接检查（`npm run spec:check` 可在文档阶段运行）。**证据:** 提交 SHA 与审阅记录。

---

### Task 1: 抽取 `src/imaging`（PNG 编解码 + JPEG 尺寸）

**AC:** AC-TI-05；AC-BA-01、AC-BA-02 支撑
**依赖:** T0
**Files:**
- Create: `src/imaging/png.ts`、`src/imaging/jpeg.ts`、`src/imaging/index.ts`
- Create: `src/imaging/test/png.test.mjs`（从 `src/tui/test/sp010-media-integrity.test.mjs` 的编解码断言迁移最小集）
- Modify: `src/tui/image-resize.ts`（改为从 `../imaging/index.js` re-export 全部现有导出）
- Modify: `src/tui/tsconfig.json`（include `../imaging/**/*.ts`）

**Consumes:** `src/tui/image-resize.ts` 现有导出 `isPng/imageDimensions/decodePng/encodePng/resizeRgba/prepareImage` 与常量 `IMAGE_MAX_BASE64_BYTES/IMAGE_TARGET_RAW_BYTES/IMAGE_MAX_DIMENSION`。
**Produces:** `src/imaging/index.ts` 导出同名 API；新增 `jpegDimensions(buffer: Buffer): { width: number; height: number } | undefined`（解析 SOF0/SOF2，校验 0xFFD8 头）。

- [ ] **Step 1:** 新建 `src/imaging/test/png.test.mjs`：8-bit RGB/RGBA 往返、非法签名拒绝、尺寸解析；JPEG 头尺寸（构造最小 SOF 段）。预期 RED：模块不存在。
- [ ] **Step 2:** 把 `src/tui/image-resize.ts` 实现搬到 `src/imaging/png.ts`（仅改 import 路径与注释来源），`src/imaging/index.ts` 汇总导出；`src/tui/image-resize.ts` 改为 `export * from '../imaging/index.js'`。
- [ ] **Step 3:** 实现 `jpegDimensions`，只读字节，不依赖第三方。
- [ ] **Step 4:** 验证：`npm run build`；`node --test src/imaging/test/png.test.mjs`；`node --test src/tui/test/sp010-media-integrity.test.mjs src/tui/test/sp007-image-command.test.mjs src/tui/test/sp007-image-paste.test.mjs src/tui/test/sp007-image-ui.test.mjs`（预期全绿，现有导入路径不变）。
- [ ] **Step 5:** 提交：`git add src/imaging src/tui/image-resize.ts src/tui/tsconfig.json src/imaging/test && git commit -m "refactor(SP012): 抽取纯 JS 影像编解码与 JPEG 尺寸解析"`。

**RED 判据:** 新测试因模块不存在失败。**GREEN 判据:** 新测试与四个既有图片测试全绿；`git diff` 仅路径/导出调整，无行为改动。

---

### Task 2: 抽取进程树终止助手

**AC:** AC-BS-04 支撑
**依赖:** T0
**Files:**
- Create: `src/exec/process-tree.ts`、`src/exec/test/process-tree.test.mjs`
- Modify: `src/exec/runner.ts`（删除私有 `killTree`，改用 `terminateProcessTree`）
- Modify: `scripts/checks/module-boundaries.mjs`（`browser` 规则允许依赖 `exec/process-tree`，其余 exec 目录仍禁止）

**Consumes:** `src/exec/runner.ts` 现有 `killTree`（Windows `taskkill /PID … /T /F` + POSIX 进程组 + child.kill 兜底）。
**Produces:** `export function terminateProcessTree(child: ChildProcess, spawnFn?: typeof nodeSpawn, platform?: NodeJS.Platform): void`；`export async function waitForExit(child, timeoutMs): Promise<boolean>`。

- [ ] **Step 1:** 写失败测试：mock `spawnFn` 断言 Windows 调用 `taskkill` 参数与兜底调用顺序、POSIX `SIGKILL` 进程组；`waitForExit` 超时返回 false。预期 RED。
- [ ] **Step 2:** 把实现移入 `process-tree.ts`（保持行为逐字等价），runner 改为调用。
- [ ] **Step 3:** 验证：`npm run build`；`node --test src/exec/test/*.test.mjs`；`npm run test:checks`。
- [ ] **Step 4:** 提交：`git commit -m "refactor(SP012): 抽取进程树终止助手供浏览器启动器复用"`。

---

### Task 3: 浏览器配置与 URL/主机策略

**AC:** AC-BS-07（配置非法）、AC-PA-07
**依赖:** T0
**Files:**
- Create: `src/browser/types.ts`、`src/browser/errors.ts`、`src/browser/config.ts`、`src/browser/url-policy.ts`
- Create: `src/browser/test/browser-config.test.mjs`、`src/browser/test/browser-url-policy.test.mjs`
- Modify: `src/tui/tsconfig.json`（include `../browser/**/*.ts`）

**Consumes:** `src/provider/web-fetch.ts` 的 `isPrivateHost`；`src/storage/paths.ts` 的 `dataRoot`。
**Produces:**
- `BrowserConfig` 字段与默认值见设计 §3.9；`readBrowserConfig(options?): BrowserConfig`（非法 → `BrowserError('BROWSER_CONFIG_INVALID', field, path)`；未知字段保留在 `raw`）。
- `type UrlDecision = { allowed: true } | { allowed: false; code: 'BROWSER_URL_BLOCKED'; reason: string }`
- `decideUrl(url: string, config: BrowserConfig, context: { navigation: boolean }): UrlDecision`
- `BrowserErrorCode` 联合类型（设计 §4.4）。

- [ ] **Step 1:** 写失败测试（RED）：
  - 默认允许 `http://127.0.0.1:3000/app`、`http://localhost:3000`、`https://example.com`；
  - 拒绝 `file:///etc/passwd`、`data:text/html,x`、`javascript:alert(1)`、`chrome://settings`、`https://user:pass@host/`、`http://10.0.0.5`、`http://172.20.1.1`、`http://[fe80::1]`；
  - `allowPrivateHosts:true` 放开私网但文件协议仍拒绝；`allowedOrigins:['https://a.dev']` 非空时只允许该 origin + loopback；
  - 配置非法 JSON/字段类型错误 → `BROWSER_CONFIG_INVALID` 且 message 指出字段；未知字段保留。
- [ ] **Step 2:** 实现 `types.ts`/`errors.ts`/`config.ts`/`url-policy.ts`（不启动浏览器）。
- [ ] **Step 3:** 验证：`npm run build`；`node --test src/browser/test/browser-config.test.mjs src/browser/test/browser-url-policy.test.mjs`。
- [ ] **Step 4:** 提交：`git commit -m "feat(SP012): 增加浏览器配置与 URL/主机策略"`。

---

### Task 4: CDP 客户端（WebSocket 协议层）

**AC:** AC-BS-01、AC-BS-04、AC-BS-07 支撑
**依赖:** T3
**Files:**
- Create: `src/browser/cdp.ts`、`src/browser/test/cdp-client.test.mjs`、`src/browser/test/fixtures/fake-cdp-server.mjs`
**Consumes:** Node 内建 `WebSocket`；`BrowserError`。
**Produces:**
- `createCdpConnection(url: string, options: { timeoutMs?: number }): Promise<CdpConnection>`
- `CdpConnection.send(method: string, params?: object, sessionId?: string): Promise<unknown>`
- `CdpConnection.on(event: string, listener: (params: unknown, sessionId?: string) => void): () => void`
- `CdpConnection.close(): void`；属性 `connected: boolean`、`browserVersion?: string`（`Browser.getVersion` 结果）。
- 消息上限 16MB；未匹配响应/事件丢弃但计入诊断计数；请求超时 `BROWSER_TIMEOUT`；关闭时所有 pending 以 `BROWSER_DISCONNECTED` 拒绝。

- [ ] **Step 1:** 写 `fake-cdp-server.mjs`（优先复用 `src/host/transport/ws.ts` 的 RFC6455 服务端实现，避免自写帧协议；测试进程内监听 127.0.0.1 随机端口）。测试：id 匹配（乱序响应）、事件带 sessionId、超时、连接关闭拒绝 pending、16MB 上限、协议错误不崩溃。预期 RED。
- [ ] **Step 2:** 实现 `cdp.ts`（纯协议，不含浏览器知识）。
- [ ] **Step 3:** 验证：`npm run build`；`node --test src/browser/test/cdp-client.test.mjs`。
- [ ] **Step 4:** 提交：`git commit -m "feat(SP012): 实现 CDP WebSocket 协议客户端"`。

---

### Task 5: 浏览器启动器

**AC:** AC-BS-01、AC-BS-07
**依赖:** T2、T4
**Files:**
- Create: `src/browser/launcher.ts`、`src/browser/test/browser-launcher.test.mjs`、`src/browser/test/e2e/launcher-smoke.test.mjs`（opt-in）
**Consumes:** `terminateProcessTree`、`createCdpConnection`、`BrowserConfig`、`storage/private-file` 助手。
**Produces:**
- `resolveBrowserExecutable(config, env): { path: string; source: 'config'|'env'|'path'|'known' }`，候选：`config.executablePath` → `BUDINGX_BROWSER_EXECUTABLE` → PATH 内 `msedge/chrome/chromium/google-chrome/microsoft-edge` → 平台标准安装路径（Windows Edge/Chrome，macOS/Linux 常见路径）；不存在 → `BROWSER_BROWSER_NOT_FOUND`。
- `launchBrowser(options: { executable: string; profileDir: string; headless: boolean; viewport; env? }): Promise<LaunchedBrowser>`，返回 `{ process, wsUrl, version, close(): Promise<void>, stderrTail(): string }`。
- 启动参数固定（设计 §3.2）；读取 `DevToolsActivePort`（首行端口、次行路径）超时 15s；只接受 `127.0.0.1`/`[::1]`；退出/超时/握手失败分别错误码。

- [ ] **Step 1:** 单元 RED：mock spawn/fs 断言参数、DevToolsActivePort 解析（合法/空/非回环/超时）、`BROWSER_BROWSER_NOT_FOUND`、stderr 摘要截断脱敏。
- [ ] **Step 2:** 实现 `launcher.ts`。
- [ ] **Step 3:** 真实 smoke（opt-in，`BUDINGX_BROWSER_E2E=1`）：`open` 级启动 → `Browser.getVersion` → 关闭 → 进程退出、profile 保留由调用方删除。CI/无浏览器时整文件 skip 并记录原因（不得作为 PASS 证据）。
- [ ] **Step 4:** 验证：`npm run build`；`node --test src/browser/test/browser-launcher.test.mjs`；有浏览器时 `BUDINGX_BROWSER_E2E=1 node --test src/browser/test/e2e/launcher-smoke.test.mjs`。
- [ ] **Step 5:** 提交：`git commit -m "feat(SP012): 实现本机 Chromium 启动与隔离 profile"`。

---

### Task 6: Core 工具结果图片契约与模型映射（关闭 R-05）

**AC:** AC-TI-01、AC-TI-02、AC-TI-03、AC-TI-04、AC-TI-05
**依赖:** T1
**Files:**
- Modify: `src/core/tools.ts`、`src/core/events.ts`、`src/core/session.ts`、`src/core/normalize.ts`、`src/core/side-question.ts`
- Modify: `src/provider/anthropic.ts`
- Create: `src/core/test/sp012-tool-image-results.test.mjs`
- Modify: `src/core/test/image-blocks.test.mjs`（仅新增用例，不改既有断言）、`src/core/test/context-budget.test.mjs`（图片随回合淘汰、不重复发送）

**Consumes:** 现有 `MessageBlock`/`normalizeForApi`/`Session` 工具结果路径（`src/core/session.ts:2411`、`src/core/side-question.ts:97`）。
**Produces:**
- `ToolImage`、`ToolResult`、`TOOL_IMAGE_MAX_PER_RESULT = 2`、`TOOL_IMAGE_MAX_BASE64_BYTES = 1_500_000`；`ToolHandler.execute`/`PreparedTool.execute` 返回 `Promise<ToolResult>`；`ToolContext.sessionId?: string`（Session 总注入）。
- `MessageBlock` 新增 `tool_image`（字段见设计 §3.7）；Session 把工具结果对象拆为 `tool_result` 文本 + `tool_image` 块；校验 mediaType/base64 字节数/张数并截断/降级附说明（不解码图片，尺寸由产生方保证）。
- `normalizeForApi`：tool 文本后紧接一条 user 消息（`<tool_image call_id="…" caption="…"/>` + image parts），每张图只出现一次。
- Anthropic `toAnthropicBody`：相邻 user 消息合并为一条（保持 tool_result 在前、图片在后）；OpenAI 不动。

- [ ] **Step 1:** 写 RED：
  - `ToolResult` 图片合法进入 history（`tool_result` + 2 个 `tool_image`）；3 张时只保留 2 张并附 `[truncated]`；非法 mediaType/空 data 拒绝且文本仍在；
  - `normalizeForApi` 输出顺序：assistant tool_calls → tool 文本 → user(`<tool_image…>`+image_url)；纯文本路径字节不变；
  - `vision=false` 时 Session 不产生 `tool_image` 块且结果说明「image withheld」；
  - 转录 roundtrip 后恢复同一图片；损坏数据降级为文本占位；
  - Anthropic：`toAnthropicBody` 相邻 user 合并，tool_result 与图片同属一条 user 消息。
- [ ] **Step 2:** 实现类型与 Session 校验/映射；更新两处 `execute` 调用点（对象结果取 `text`）。
- [ ] **Step 3:** 验证：`npm run build`；`node --test src/core/test/sp012-tool-image-results.test.mjs src/core/test/image-blocks.test.mjs`；随后 `npm run test:unit`（预期除后续任务新增外全绿）。
- [ ] **Step 4:** 提交：`git commit -m "feat(SP012): 打通工具结果图片进入模型上下文"`。

**注意:** 不改既有「assistant/tool 中的 `image` 块不进 API」契约；新行为只对 `tool_image` 生效。上下文压缩沿用按回合淘汰（图片随所属回合淘汰），需在压缩测试中确认不会把图片块错误升级为文本或造成重复发送。

---

### Task 7: 浏览器会话管理器

**AC:** AC-BS-02、AC-BS-05、AC-BS-06 支撑
**依赖:** T5
**Files:**
- Create: `src/browser/session.ts`（本任务先建最小状态机骨架：start/close/status/queue，不含导航）、`src/browser/manager.ts`、`src/browser/test/browser-manager.test.mjs`
**Consumes:** `launchBrowser`、`BrowserConfig`、`BrowserSession` 接口（本任务由 `session.ts` 骨架提供，测试可注入 fake launch）。
**Produces:**
- `createBrowserManager(options: { config; home?; launch?; now?; onClosed? }): BrowserManager`
- `manager.open(ownerSessionId, name?): Promise<BrowserSession>`；`manager.get(owner, name)`；`manager.close(owner, name)`；`manager.list(owner)`；`manager.disposeOwner(owner)`；`manager.dispose()`；`manager.reapIdle()`。
- 上限：owner `maxSessions`、全局 `maxGlobalSessions`；空闲判定注入 `now()`；状态 `starting/ready/closing/closed/crashed`；关闭删除 profile。

- [ ] **Step 1:** RED：两个 owner 隔离；跨 owner `get` 返回 undefined/拿不到引用（工具层报 `BROWSER_NOT_OWNER`）；超限错误；注入时钟推进 `idleTimeoutMs` → 关闭且 profile 删除；`disposeOwner`/`dispose` 调用 launch 的 close 且清定时器；launch 失败不登记残留。
- [ ] **Step 2:** 实现 manager 与 session 骨架（测试用 fake launch/连接）。
- [ ] **Step 3:** 验证：`npm run build`；`node --test src/browser/test/browser-manager.test.mjs`。
- [ ] **Step 4:** 提交：`git commit -m "feat(SP012): 实现浏览器会话管理与空闲回收"`。

---

### Task 8: 页面上下文、快照与 ref

**AC:** AC-PA-01、AC-PA-03 支撑
**依赖:** T5、T7
**Files:**
- Create: `src/browser/page.ts`、`src/browser/snapshot.ts`、`src/browser/test/page-snapshot.test.mjs`
**Consumes:** `CdpConnection`、`BrowserError`。
**Produces:**
- `PageContext`：`attach(cdp, targetId)`、`pageId`、`url`、`title`、`generation`、`mutationSeq`、`snapshot(options)`、`resolveRef(ref)`、`resolveSelector(selector)`、`invalidateRefs()`。
- 注入脚本（`Runtime.addBinding` 或 evaluate 常驻闭包）维护 ref 表与代次；快照返回 `{url,title,elements:[{ref,role,name,valueHint?,checked?,disabled?,visible}],truncated}`（密码字段不读值，文本字段只给长度/截断摘要）；元素上限 200、文本 8000、总长 ≤ `TOOL_OUTPUT_CAP`。覆盖边界：主文档 + 同源 iframe 一层 + open shadow root；跨域 iframe/closed shadow root 返回 `BROWSER_UNSUPPORTED`。
- `renderSnapshot`：`<untrusted_page>…</untrusted_page>` 包裹可见文本；ref/角色/名称行在包裹外（结构化元数据）。

- [ ] **Step 1:** RED（fake CDP 返回预置 evaluate 结果）：快照上限与截断标记；隐藏/禁用区分；ref 在 `generation`/`mutationSeq` 变化后解析失败 `BROWSER_STALE_REF`；选择器 0/1/多匹配分别 `NOT_FOUND`/成功/`AMBIGUOUS`；不可信文本被包裹。
- [ ] **Step 2:** 实现 page/snapshot（动作派发留给 T10）。
- [ ] **Step 3:** 验证：`npm run build`；`node --test src/browser/test/page-snapshot.test.mjs`。
- [ ] **Step 4:** 提交：`git commit -m "feat(SP012): 实现页面快照、ref 与过期定位检测"`。

---

### Task 9: 导航、等待、弹窗/新页与请求拦截

**AC:** AC-BS-03、AC-PA-04、AC-PA-05、AC-PA-07
**依赖:** T7、T8
**Files:**
- Modify: `src/browser/session.ts`（补导航、等待、页面/弹窗、取消与动作队列）
- Create: `src/browser/intercept.ts`、`src/browser/test/browser-navigation.test.mjs`
**Consumes:** launcher、page、url-policy、manager（注入）。
**Produces:**
- `BrowserSession`：`navigate(url, wait)`、`waitFor(condition)`、`status()`、`pages()`、`handleDialog(accept, promptText?)`、`close()`、`onEvent`、动作队列与取消。
- 目标发现：`Target.setDiscoverTargets`、`Target.attachToTarget(flatten)`；新页不入 active，返回 pageId。
- 等待：`load|domcontentloaded|networkidle`；`selector|text|url|network_idle`；全部有超时与取消。
- `createRequestInterceptor({ config, decide })`：Fetch 域逐请求放行/`failRequest`，记录最近 50 条诊断（脱敏）。

- [ ] **Step 1:** RED（fake CDP 事件序列）：导航事件满足后返回；等待 selector/text/url 超时；`window.open` → 新 page 不自动切换；dialog 默认关闭并标注；被 URL 策略拒绝的导航在 `Page.navigate` 前失败；重定向到被拒目标的请求被 failRequest 且诊断可读；取消中止等待。
- [ ] **Step 2:** 补全 session 导航/等待与 intercept。
- [ ] **Step 3:** 验证：`npm run build`；`node --test src/browser/test/browser-navigation.test.mjs`。
- [ ] **Step 4:** 提交：`git commit -m "feat(SP012): 实现浏览器导航、等待、弹窗与请求拦截"`。

---

### Task 10: 点击、输入、选择、滚动

**AC:** AC-PA-02、AC-PA-03、AC-PA-08
**依赖:** T8（+T9 的 session 队列）
**Files:**
- Modify: `src/browser/page.ts`（动作派发）
- Create: `src/browser/test/page-actions.test.mjs`
**Consumes:** `PageContext.resolveRef/resolveSelector`。
**Produces:**
- `click(refOrSelector, { button })`：`scrollIntoViewIfNeeded` → `DOM.getBoxModel` → 中心 `Input.dispatchMouseEvent`；派发前重查代次/ref。
- `type(refOrSelector, { text, clear, submit })`：密码字段拒绝；`Input.insertText`；可选 Enter。
- `select(refOrSelector, { value | label })`；`scroll({ ref?, direction, amount })`。
- 每个动作返回 `{ changedUrl?, openedPages?, dialogs?, stale? }` 供工具结果格式化。

- [ ] **Step 1:** RED（fake CDP 断言调用序列与参数）：点击坐标=元素中心、按压/释放成对；ref 陈旧时不派发点击；密码字段不调用 `insertText` 且错误码正确；clear/submit/select/scroll 参数正确；不可见元素 `BROWSER_ELEMENT_NOT_VISIBLE`。
- [ ] **Step 2:** 实现动作派发（真实效果留给 e2e）。
- [ ] **Step 3:** 验证：`npm run build`；`node --test src/browser/test/page-actions.test.mjs`。
- [ ] **Step 4:** 提交：`git commit -m "feat(SP012): 实现页面点击、输入、选择与滚动动作"`。

---

### Task 11: 交互授权与审批矩阵

**AC:** AC-PA-06、AC-BS-06
**依赖:** T7、T10
**Files:**
- Create: `src/browser/grants.ts`、`src/browser/test/browser-grants.test.mjs`、`src/browser/test/browser-tools-approval.test.mjs`（工具层在 T14 前先以最小 handler 测试 `requiresApproval`）
**Consumes:** `BrowserSession.origin`、`now()` 注入、`ToolHandler.requiresApproval/mandatoryApproval`。
**Produces:**
- `createGrantStore({ now, ttlMs })`：`has(owner, session, origin, 'interact')`、`grant(...)`、`dropOrigin(...)`、`dropSession(...)`、`prune()`。
- origin 变化/导航/会话关闭/崩溃/超时即失效；不持久化。

- [ ] **Step 1:** RED：无授权 → `requiresApproval` true；执行后授权存在 → 同 origin 免审；跨 origin 需重新审批；TTL 过期；会话关闭清空；页面文本/参数不能构造授权；headless 审批拒绝时动作失败且不挂起；只读模式下交互动作在审批之前即被拒绝（三档模式矩阵）。
- [ ] **Step 2:** 实现 grants 与工具层审批判定。
- [ ] **Step 3:** 验证：`npm run build`；`node --test src/browser/test/browser-grants.test.mjs src/browser/test/browser-tools-approval.test.mjs`。
- [ ] **Step 4:** 提交：`git commit -m "feat(SP012): 增加按 origin 的浏览器交互授权"`。

---

### Task 12: 截图与模型图片

**AC:** AC-BA-01、AC-BA-02
**依赖:** T6、T9、T11
**Files:**
- Create: `src/browser/artifacts.ts`（截图部分）、`src/browser/image.ts`、`src/browser/test/browser-artifacts.test.mjs`
**Consumes:** `src/imaging`（PNG 尺寸/解码、JPEG 尺寸）、`crypto`、`storage/private-file`。
**Produces:**
- `createArtifactStore({ owner, session, home, config, now })`：`writeScreenshot(pageId, pngBuffer)`、`manifest()`、`cleanupExpired()`；原子写 + `sha256` + 尺寸 + 私有权限。
- `toModelImage(buffer, config, captureJpeg)`：优先原 PNG（≤modelMaxBytes 且单边 ≤modelMaxEdge）；否则请求同视口 JPEG（质量 80、scale 缩放）；返回 `ToolImage | { withheld: string }`。

- [ ] **Step 1:** RED：PNG 写入路径/权限/哈希/尺寸；超 8MB 或超高度 → `BROWSER_SCREENSHOT_TOO_LARGE`；manifest 行字段与 seq 递增；7 天清理（注入时钟）；模型图片在超限时降级并写说明（vision 判定在 Session，T6 覆盖）。
- [ ] **Step 2:** 实现 artifacts/image（下载部分留 T13）。
- [ ] **Step 3:** 验证：`npm run build`；`node --test src/browser/test/browser-artifacts.test.mjs`。
- [ ] **Step 4:** 提交：`git commit -m "feat(SP012): 实现浏览器截图、证据产物与模型图片"`。

---

### Task 13: 上传与下载

**AC:** AC-BA-03、AC-BA-04
**依赖:** T11、T12
**Files:**
- Modify: `src/browser/artifacts.ts`、`src/browser/page.ts`（upload 动作）、`src/browser/session.ts`（下载事件）
- Create: `src/browser/test/browser-transfers.test.mjs`
**Consumes:** 注入的 `validateUpload(path)`（宿主用 workspace 规则实现）、`Browser.setDownloadBehavior`、`DOM.setFileInputFiles`、`crypto`。
**Produces:** `upload(refOrSelector, path, { validateUpload })`、`download({ refOrSelector? | url? })`；下载事件表与完成/取消/超时判定；文件名净化与冲突命名。

- [ ] **Step 1:** RED（`validateUpload` 注入 fake）：工作区外/目录/凭据类/超 25MB 上传分别被拒绝且不调用 CDP；合法上传返回大小/SHA-256；下载 `suggestedFilename` 含 `../`/控制字符被净化；超 64MB/取消/超时分别错误码；落盘位于 downloads 根内且哈希一致。
- [ ] **Step 2:** 实现。
- [ ] **Step 3:** 验证：`npm run build`；`node --test src/browser/test/browser-transfers.test.mjs`。
- [ ] **Step 4:** 提交：`git commit -m "feat(SP012): 实现浏览器上传下载与范围约束"`。

---

### Task 14: `Browser` 工具装配与宿主接线

**AC:** AC-BS-06；AC-PA-09 支撑；全部动作可达
**依赖:** T7–T13
**Files:**
- Create: `src/browser/tools.ts`、`src/browser/test/browser-tool.test.mjs`
- Modify: `src/tui/runtime.ts`（创建 manager + `createBrowserTools(manager, { getMode })` + disposer）、`scripts/checks/module-boundaries.mjs`、`src/tui/tsconfig.json`
- Modify: `src/tui/headless.ts`（仅在需要时最小对齐）

**Consumes:** 全部 browser 模块、`ToolHandler`、`ToolContext.sessionId`（T6 提供）、权限策略 `getMode()`。
**Produces:**
- `createBrowserTools(manager: BrowserManager, options: { getMode: () => PermissionMode; validateUpload: (path: string) => { ok: true; realPath: string } | { ok: false; code: string; reason: string } }): ToolHandler[]`（仅 `Browser`），`summary`/`parameters` 见设计 §3.8；`capability: () => 'network'`；`describe`/`prepareApproval` 输出动作、URL、元素与输入摘要（截断）；`requiresApproval` 使用 grants；只读模式下交互动作返回 `BROWSER_INTERACT_DENIED`；`mandatoryApproval` 用于 `download`；结果 JSON 文本 + 人读摘要。
- runtime：`const browserManager = createBrowserManager({...})`；`validateUpload` 用 `workspace.resolve` + 凭据名规则实现；tools 数组追加；`disposers.push(() => browserManager.dispose())`；子代理沿用（owner=`context.sessionId`=子会话 id）。
- 模块边界：`browser` 可依赖 core/storage/imaging/exec/process-tree/provider；禁止 tui/host/workspace/observability/git/plan；`imaging` 允许 `node:zlib`，禁止其余能力层；各既有规则目录追加 `browser`/`imaging` 反向禁止。

- [ ] **Step 1:** RED：工具表包含 `Browser`；`open`/`list`/`status`/`close` 经 manager；未知 session → `BROWSER_UNKNOWN_SESSION`；跨 owner → `BROWSER_NOT_OWNER`；动作 JSON 结果字段齐全；`download` 触发 mandatory approval；headless 只读下 `open` 被拒且无进程启动。
- [ ] **Step 2:** 实现 tools 与 runtime/模块边界接线。
- [ ] **Step 3:** 验证：`npm run build`；`node --test src/browser/test/*.test.mjs`；`npm run test:checks`；`npm run test:unit`（全量）；`npm test`（首次全量，作为回归基线）。
- [ ] **Step 4:** 提交：`git commit -m "feat(SP012): 接入 Browser 工具与浏览器会话生命周期"`。

---

### Task 15: 真实浏览器 e2e 与证据

**AC:** AC-PA-09、AC-BA-05、AC-BS-01、AC-BS-03、AC-BS-04；其余 AC 的真实证据
**依赖:** T14
**Files:**
- Create: `src/browser/test/e2e/browser-e2e.test.mjs`、`src/browser/test/e2e/fixture/server.mjs`、`src/browser/test/e2e/fixture/app/{index.html,app.js,style.css}`、`src/browser/test/e2e/fixture/download.txt`
- Create: `SP/SP012/e2e-evidence.md`（脱敏摘要，不含真实路径/凭据）

**Consumes:** 已构建的 `dist/browser/*`、真实浏览器、本地 HTTP fixture（绑定 127.0.0.1 随机端口）。
**Produces:** 可重复执行的 opt-in e2e；覆盖：

1. session：open → 版本 → status → 双会话隔离 → 关闭后 profile 删除 → 进程退出；
2. navigation/wait：延迟卡片 800ms、`wait selector/text/url`、`networkidle`、超时；
3. actions：点击计数 → DOM + `/api/state` 同步；输入表单 → 服务端状态；select；scroll；旧 ref → `BROWSER_STALE_REF`；密码字段拒绝；
4. dialog/popup：alert 自动关闭、显式 dialog、`window.open` 新页；
5. URL 策略：`file:`/私网/重定向被拒且诊断可读；
6. artifacts：截图 PNG 尺寸/哈希/manifest、模型图片（若 vision 不可用则记录 withheld）、上传服务端哈希一致、下载落盘哈希一致；
7. 崩溃：kill 浏览器 → `BROWSER_DISCONNECTED`、无重放、`open` 重建；空闲回收短超时；
8. 取消：等待中 abort → `BROWSER_CANCELLED`。

- [ ] **Step 1:** 写 fixture server（仅 `node:http`；提供 `/api/state`、上传接收并计算 SHA-256、下载 `Content-Disposition`、延迟渲染与 SPA 路由）与 e2e 用例；未设 `BUDINGX_BROWSER_E2E=1` 时整文件 skip。
- [ ] **Step 2:** 在验收机（本机 Edge/Chrome）实际运行，记录用例数、通过数、跳过原因、浏览器版本、耗时与证据摘要到 `SP/SP012/e2e-evidence.md`（脱敏）。
- [ ] **Step 3:** 验证：`npm run build`；`BUDINGX_BROWSER_E2E=1 node --test src/browser/test/e2e/browser-e2e.test.mjs`（预期全部通过；失败即修，不用 sleep 掩盖）。
- [ ] **Step 4:** 提交：`git commit -m "test(SP012): 增加真实浏览器 e2e 与本地 Web fixture"`。

**UNVERIFIED 条件:** 验收机无浏览器或 headless 启动被策略阻止时，记录原因与恢复条件；不以单元 fixture 冒充真实浏览器证据。

---

### Task 16: 文档、产品说明书与 0.12.0 版本准备

**AC:** 交叉（用户可见变化与版本）
**依赖:** T15
**Files:**
- Modify: `PRODUCT.md`、`README.md`、`src/tui/README.md`、`docs/architecture.md`、`docs/current-status.md`、`docs/iteration-plan.md`（SP012 行注释）、`docs/development.md`、`SP/SP012/requirements-summary.md`、四份 `STATUS.md`
- Create: `release-notes/v0.12.0.md`
- Modify: `src/tui/package.json`（0.12.0）、`release-ledger.json`
- Modify: `THIRD-PARTY-NOTICES.md`（说明无新增第三方代码/依赖，CDP 为公开协议）
- Create: `SP/SP012/test-report.md`

- [ ] **Step 1:** 按[文档约定](../../../docs/documentation.md#产品说明书同步)更新说明书：版本与功能（SP012 行状态与 Browser 工具）、使用说明（`Browser` 动作表、`browser.json`、`BUDINGX_BROWSER_EXECUTABLE`、数据路径、已知限制）、版本历史。
- [ ] **Step 2:** 更新架构与开发文档（模块拓扑、依赖方向、e2e 命令）；更新 current-status 与迭代汇总/STATUS；写 `test-report.md` 的 AC→任务→文件→命令→数量/结果→证据。
- [ ] **Step 3:** 版本准备：`npm run version:prepare -- minor --iteration SP012`，写 `release-notes/v0.12.0.md` 五小节；`npm run version:check`。
- [ ] **Step 4:** 验证：`npm run version:check`；`npm run test:install`（发布前准备范围）；文档链接与命令反查。
- [ ] **Step 5:** 提交：`git commit -m "docs(SP012): 同步浏览器能力文档并准备 0.12.0"`。

---

### Task 17: 交付收口、门禁、合入与推送

**AC:** 交叉
**依赖:** T16
**Files:**
- Modify: `SP/SP012/{requirements-summary.md,test-report.md}`、四份 `STATUS.md`、`docs/current-status.md`、`docs/iteration-plan.md`

- [ ] **Step 1:** 逐条核对 AC 证据：单元/协议/真实浏览器/真实 Provider 分开记录；未执行写 UNVERIFIED 与恢复条件；零测试不写 PASS。
- [ ] **Step 2:** 运行 `npm test` 与 `npm run merge:gate`（GREEN 才继续），记录真实计数与时间；RED 则修复后重跑。
- [ ] **Step 3:** 按 [buding-merge](../../../skills/buding-merge/SKILL.md) 固定源/目标与 outgoing 范围，合入 master（非 fast-forward 合并提交，提交说明中文），记录合并 SHA。
- [ ] **Step 4:** 推送 master 并核对远端 SHA；在 STATUS 与迭代汇总记录合并/推送真实回执。
- [ ] **Step 5:** 发布前准备：版本与文档版本号已同步、dry-run（`npm run publish -- --dry-run --expected-version 0.12.0 --tag latest`）、台账 state=prepared；**不触发 npm 发布**，把 GitHub Actions 参数交给用户。
- [ ] **Step 6:** 交付说明：改动、执行/通过数量、未验证项、风险、下一轮（SP013/SP015）输入。

---

## AC → 任务 → 测试文件映射

| AC | 任务 | 主要测试文件（拟新增） | 真实证据 |
| --- | --- | --- | --- |
| AC-BS-01 | T5、T14、T15 | `browser-launcher.test.mjs`、`browser-tool.test.mjs` | e2e 启动/profile/版本 |
| AC-BS-02 | T7、T14 | `browser-manager.test.mjs`、`browser-tool.test.mjs` | e2e 双会话隔离 |
| AC-BS-03 | T9、T15 | `browser-navigation.test.mjs` | e2e 延迟页/等待/超时 |
| AC-BS-04 | T7、T15 | `browser-manager.test.mjs`、`process-tree.test.mjs` | e2e kill/重建/无残留 |
| AC-BS-05 | T7、T15 | `browser-manager.test.mjs` | e2e 短空闲回收 |
| AC-BS-06 | T11、T14 | `browser-tools-approval.test.mjs`、`browser-tool.test.mjs` | headless/TUI 定向用例 |
| AC-BS-07 | T3、T5 | `browser-config.test.mjs`、`browser-launcher.test.mjs` | 缺失/超时用例 |
| AC-PA-01 | T8 | `page-snapshot.test.mjs` | e2e 快照/上限 |
| AC-PA-02 | T10、T15 | `page-actions.test.mjs` | e2e DOM + `/api/state` |
| AC-PA-03 | T8、T10、T15 | `page-snapshot.test.mjs`、`page-actions.test.mjs` | e2e 旧 ref/歧义选择器 |
| AC-PA-04 | T9、T15 | `browser-navigation.test.mjs` | e2e 导航竞态 |
| AC-PA-05 | T9、T15 | `browser-navigation.test.mjs` | e2e 弹窗/新页 |
| AC-PA-06 | T11、T15 | `browser-grants.test.mjs`、`browser-tools-approval.test.mjs` | e2e 诱导文本 |
| AC-PA-07 | T3、T9 | `browser-url-policy.test.mjs`、`browser-navigation.test.mjs` | e2e 重定向阻断 |
| AC-PA-08 | T10 | `page-actions.test.mjs` | e2e 密码字段拒绝 |
| AC-PA-09 | T15 | `browser-e2e.test.mjs` | 本地 fixture 修改→启动→操作→断言 |
| AC-BA-01 | T12、T15 | `browser-artifacts.test.mjs` | e2e 截图/哈希/权限 |
| AC-BA-02 | T6、T12 | `sp012-tool-image-results.test.mjs`、`browser-artifacts.test.mjs` | 真实 Provider 轨迹或 UNVERIFIED |
| AC-BA-03 | T13、T15 | `browser-transfers.test.mjs` | e2e 上传服务端哈希 |
| AC-BA-04 | T13、T15 | `browser-transfers.test.mjs` | e2e 下载哈希/取消 |
| AC-BA-05 | T12、T15 | `browser-artifacts.test.mjs` | e2e manifest 交叉断言 |
| AC-BA-06 | T12 | `browser-artifacts.test.mjs` | e2e 关闭删 profile/清理 |
| AC-TI-01 | T6 | `sp012-tool-image-results.test.mjs` | —（逻辑层） |
| AC-TI-02 | T6 | `sp012-tool-image-results.test.mjs` | 真实端点（无凭据 UNVERIFIED） |
| AC-TI-03 | T6 | `sp012-tool-image-results.test.mjs` | 无头事件流 |
| AC-TI-04 | T6 | `sp012-tool-image-results.test.mjs` | 转录恢复回归 |
| AC-TI-05 | T1、T6、T14 | `png.test.mjs`、`sp012-tool-image-results.test.mjs` | `npm test` 全量 |

## 执行与审阅交接

- 本轮按用户要求**先交设计与计划审阅**；审阅意见若改变范围、AC 或架构（如引擎换成 Playwright、增加 `/browser` 命令、改变授权粒度），先更新设计版本与 STATUS，再调整计划。
- 审阅通过后按本计划 T1→T17 顺序推进；每个任务完成即本地提交，测试与证据随任务记录，不预填 PASS。
- 计划自审：AC 覆盖检查通过（BS-01～07、PA-01～09、BA-01～06、TI-01～05 均至少映射一个任务与一种测试层）；未覆盖的输入类见 Review Focus，已分别落在 T8/T9/T10/T11/T12/T13/T15。
