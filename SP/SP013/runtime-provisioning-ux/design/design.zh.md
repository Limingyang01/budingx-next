# 设计 v1（自审批准）：Computer Use 运行时预装与进度可见

- slug：runtime-provisioning-ux · SP013 · 目标版本 0.13.3 · 状态 approved（Agent 自审，2026-12-11 委托）
- 材料：[requirements.md](../requirements.md)；根因取证见需求 §原始材料 2。
- 参考对照：`budingWorkerSpace` 参考实现无 Windows 运行时供给对应物（SP013 已确立豁免）；本补丁保持 `/computer` 入口、权限面板键位（Space/Tab/r/Esc）与回合主循环行为不变，仅新增准备态与面板进度区，使用体验不下降。

## 1 背景与目标

现状：供给发生在首个 `/computer` 回合的 `prepareComputerTools` 内（session.ts:1467），处于 `requesting` 文案下且 `onProgress` 未接线，用户看到数分钟静默「正在思考」。目标：供给前移到开启权限时、进度可见、能力门控到成功；回合内等待显示独立准备态。

## 2 当前状态（已核对源码）

- `computer/mcp-runtime.ts`：`ensureWindowsMcpRuntime` 已有 `onProgress`（阶段开始/完成 + stderr），无结构化阶段事件；总预算 600s、单阶段 300s；安装锁与 stage 清理完备。
- `computer/tools.ts:80-195`：`createComputerToolHost` 拥有 permissions controller；`enabled` = supported()（平台 + config.enabled 意图）；`setEnabled` 写 config + revision，关闭时 interruptActive。
- `computer/windows-mcp.ts:80-130`：`supported()` = permissions.enabled && full_access && checkPolicy；`prepare` 先 supported 检查再 `options.connect`。
- `tui/computer-mcp.ts`：connector 内调用 ensureWindowsMcpRuntime（无 onProgress）后 McpClient.connect。
- `tui/runtime.ts:425-457,645-648`：装配两个 host；prepareComputerTools 仅 await prepare。
- `core/session.ts:1461-1491`、`core/events.ts:7-13`：状态机无 preparing；notice 经 reducer `LATEST_WINS_NOTICE_CODES`/`TRANSIENT_NOTICE_CODES` 渲染与收起。
- `tui/computer-permissions-panel.tsx`：Space 切换、pending 期间「正在更新…」、失败黄字 + r 刷新。
- 测试基线：computer/test/{mcp-runtime,windows-mcp,permissions-panel,application-permissions}.test.mjs、tui/test/{runtime,sp013-computer-permissions-ui}.test.mjs（node test runner + tty helper）。

## 3 方案

### 3.1 新增 provisioning 控制器（computer/provisioning.ts，拟新增）

状态机 `idle | provisioning | ready | failed`；单实例 per home，由 TUI composition root 创建并注入。

```ts
type ProvisionPhase = { id: string; index: number; total: number; label: string; status: 'running' | 'done' }
type ProvisionEvent = { state: ProvisionState; phase?: ProvisionPhase; text?: string; error?: string }
type ProvisioningController = {
  readonly state: ProvisionState; readonly phase?: ProvisionPhase; readonly error?: string
  subscribe(listener: (event: ProvisionEvent) => void): () => void
  start(): void                 // 幂等；provisioning 中重复调用无效果；failed 后调用=重试
  cancel(): void                // abort 在飞安装；state=idle
  ensureReady(signal?: AbortSignal): Promise<WindowsMcpRuntime>
}
```

- `start` 调 `ensureWindowsMcpRuntime(home, { signal, onProgress, onPhase })`；成功缓存 runtime 结果并置 ready；失败置 failed + error 文本（脱敏沿用 safeOutput）。
- `ensureReady`：ready→缓存值；provisioning→await 同一 promise（signal abort 只拒绝等待者，不取消供给）；failed→throw Error(error)；idle→start 后 await。
- 阶段表固定 7 步（mcp-runtime 导出 `RUNTIME_PHASES`）：网络路由 / 下载 uv / 解压 uv / 安装 Python / 创建 venv / 安装 Windows-MCP / 校验。条件跳过的阶段（如无代理时的网络路由、已缓存下载）立即补 done 事件，保证 n/7 单调。已安装快路径：无阶段事件直接 ready。
- 并发：start 幂等由在飞 promise 保证；cancel 后旧 promise 的结算不得覆盖新状态（generation 计数）。

### 3.2 mcp-runtime 结构化阶段（修改）

options 增加 `onPhase?: (phase: ProvisionPhase) => void`；在 proxy 探测、uv 下载（含 PyPI 回退）、解压、python install、venv、pip install、verify 各步发 running/done。`onProgress` 语义不变。不改动下载/校验/锁逻辑。

### 3.3 权限与能力门控（修改 computer/tools.ts、permissions.ts、windows-mcp.ts）

- `createComputerToolHost` options 增加 `provisioning?: ProvisioningController`。
- permissions controller 类型扩展：`provisioningState`、`provisioningPhase`、`provisioningError`、`subscribeProvisioning(listener)`、`startProvisioning()`。**`enabled` 保持意图语义不变**（兼容既有测试与面板切换逻辑）。
- `setEnabled(true)`：持久化后 `provisioning.start()`，立即返回；`setEnabled(false)`：持久化 + `provisioning.cancel()` + interruptActive（既有）。
- `windowsMcpHost.supported()` 追加 ready 门：`permissions.enabled && mode && policy && (provisioning?.state ?? 'ready') === 'ready'`。
- `windowsMcpHost.prepare`：先做 mode/policy 检查（不含 ready 门），再 `await provisioning.ensureReady(signal)`，再 supported() 与 connect。供给失败 → 既有 COMPUTER_EXECUTOR_UNAVAILABLE 路径带原因。
- `resolveComputerCapability` 返回 `{ supported, enabled: intent && ready, intentEnabled, provisioningState }`；session 的 computerUnavailable 改用 `intentEnabled === false` 判定意图关闭；意图开但未 ready 走 prepare 路径（等待或明确失败）。

### 3.4 回合准备态（修改 core/events.ts、core/session.ts）

- `SessionState` 增加 `'preparing'`；`NoticeCode` 增加 `'computer_provisioning'`。
- `prepareComputerTools` 端口签名追加第三参 `report?: (text: string) => void`；session 在 await 前 `setState('preparing')`，report 回调 emit notice（level info、code computer_provisioning），成功后 `setState('requesting')`；失败/取消沿用既有 finalize。
- reducer：`computer_provisioning` 加入 LATEST_WINS 与 TRANSIENT 集合（进度只留最新一条、回合结束收起）。

### 3.5 TUI 装配与面板（修改 tui/runtime.ts、computer-mcp.ts、computer-permissions-panel.tsx、app.tsx）

- runtime.ts 创建 provisioning controller；注入两个 host；connector 改为 `createWindowsMcpConnector(home, resolveRuntime)`，resolveRuntime = provisioning.ensureReady（安装职责移出 connector）。
- prepareComputerTools 实现内订阅 provisioning 事件 → report(格式化文本)；prepare 结束退订。
- 启动时若 `permissions.enabled`（意图）且 platformSupported → `provisioning.start()`（AC-PV-06）。
- 面板：意图开且 state=provisioning → 进度区：`准备中 [███░░░░] 3/7 安装受管 Python 3.14.2`（阶段未知时 loading  spinner 文案「正在准备桌面执行环境…」）+ 警示「准备期间请勿操作桌面或重复开关，完成后自动开启。」；Space 在 provisioning 期间忽略并提示；state=failed → 黄字原因 + 「按 r 重试准备」（r 调 startProvisioning）；state=ready → 既有 ON/清单 UI。意图关 → 既有 OFF UI。
- app.tsx STATUS_ZH/EN 增加 `preparing: '正在准备桌面执行环境…' / 'Preparing desktop runtime…'`。

## 4 失败 / 取消 / 恢复

- 安装失败：failed + 原因；面板 r 重试；回合明确错误；不静默回退旧引擎（SP013 边界保持）。
- 回合 Esc：interrupt 既有路径取消回合；ensureReady 的等待者被 signal 拒绝；后台供给继续（面板生命周期独立）。
- 关闭开关：cancel abort 安装；mcp-runtime finally 清 stage；再开启重新供给（uv/Python 缓存复用）。
- 进程退出：在飞安装随进程终止；安装锁既有 stale 语义不变（不自动删锁）。
- 重启：config 意图持久化；启动自动续供给（3.5）。

## 5 变更集

| 文件 | 动作 | 责任 |
| --- | --- | --- |
| src/computer/provisioning.ts | 新增 | 供给状态机/事件/ensureReady |
| src/computer/mcp-runtime.ts | 修改 | onPhase + RUNTIME_PHASES |
| src/computer/permissions.ts | 修改 | controller 类型扩展 |
| src/computer/tools.ts | 修改 | setEnabled 触发/取消、controller 暴露供给面 |
| src/computer/windows-mcp.ts | 修改 | ready 门 + prepare 先 ensureReady |
| src/core/events.ts | 修改 | preparing 状态 + notice code |
| src/core/session.ts | 修改 | 准备态/report 端口/capability 判定 |
| src/tui/computer-mcp.ts | 修改 | connector 接收 resolveRuntime |
| src/tui/runtime.ts | 修改 | 装配/订阅/启动续供给 |
| src/tui/computer-permissions-panel.tsx | 修改 | 进度条/loading/警示/重试 |
| src/tui/app.tsx、src/tui/render/reducer.ts | 修改 | 准备态文案、notice 集合 |
| PRODUCT.md、docs/current-status.md 等 | 修改 | 交付期同步 |

复用：既有 ensureWindowsMcpRuntime、McpClient、notice/reducer 机制、tty 测试 helper；无新第三方依赖。许可：全部自有 MIT 独立编写。

## 6 AC → 验证层

见 [plan.zh.md](plan.zh.md) 测试收口映射；单元（provisioning/mcp-runtime/windows-mcp/session）+ 功能（tty 面板、runtime 装配）+ live（真实供给完成 + MCP handshake；真实桌面回合视凭据与时间记 UNVERIFIED 或 PASS）。

## 7 风险

- 阶段表与 mcp-runtime 实际步骤漂移 → 单测断言阶段序列单调且覆盖全部 run() 调用。
- 面板订阅泄漏 → subscribe 返回退订，组件卸载调用；单测断言。
- 既有 `enabled` 语义消费者（serve/headless）不受门控影响：门控只加在 windows-mcp.supported 与 capability，headless 无 provisioning 注入时视为 ready（兼容）。
