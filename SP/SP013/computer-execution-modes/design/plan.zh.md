# 0.13.6 Computer Use 效率优化实施计划

> **面向执行者：** 必需子技能：使用 `superpowers:subagent-driven-development`（推荐）或 `superpowers:executing-plans` 逐任务执行本计划。步骤用复选符（`- [ ]`）跟踪。已获用户授权，按设计 §1.1 实施、自测、端到端测试后提交并仅推送功能分支，禁止合入 master。

**Goal**　在保持现有 Computer Use 权限、前台确认、停止/接管与预算不变的前提下，用「动作+回读、有界批处理、观察复用/增量观察、按需读取、本地快捷操作」减少模型往返与界面传输，交付可验证的 0.13.6 效率优化，并补齐 `/new` 开启真正新会话的能力。

**Architecture**　保持现有 `Computer` 协调工具 + `computer_*` 原生工具面。新增纯策略/计数模块 `src/computer/efficiency.ts`；在 `windows-mcp.ts` 宿主内部实现模式门控、`observeAfter` 回读、`Computer batch` 顺序执行、观察复用与 `showDiff`；TUI 命令解析并把模式透传到 Session/ToolContext；`/new` 由 runtime 新开会话身份与写入者/转录（空闲时切换、失败回滚），`/clear` 保持原语义；宿主统计效率计数，`/doctor computer` 读取本会话最近任务摘要；评测脚本与聚合器独立于产品路径。

**Tech Stack**　Node.js ≥22.18、TypeScript（2 空格、ESM、无分号）、`node:test`、Ink 8 TUI、现有 Windows wincu / macOS native 引擎、`scripts/eval/` 夹具。

**Spec**　[design.zh.md](design.zh.md) v0.12；需求 [requirements.md](../requirements.md)

## 复测修订执行顺序（v0.8）

- [x] TC-06-R1：以一轮脱敏计数锁定参数报错；在 `efficiency-host.test.mjs` 覆盖顶层模式、只读、末步观察复用和写前能力拒绝。由 `windows-mcp.ts` 统一解析和校验。
- [x] TC-07-R1/R2：对照 MIT 源码与本仓快照生命周期，复用截图映射，验证坐标边界、增量归属和未确认输入跨工具防重。检查连续任务、独立目标、主动重复、撤权与急停。补充普通、Auto、复合、受限工具的可见目标优先指导。
- [x] TC-13-01/02：伪 TTY 复现启动覆盖、当前项和默认项错位；修复页脚布局与有效档案解析。用 CLI 回环服务检查请求模型、能力和切换，验证覆盖密钥不会写回。
- [x] TC-13-04：移除 A/T/O/S 及表单对应操作，复测 Enter、保存并使用、直接命令、仅保存、取消、写入失败与删除替代。用隔离用户目录验证开发与正式入口多次重启、临时覆盖及共享密钥保护。
- [x] TC-11-R1：使用 `node scripts/release/pack-smoke.mjs` 验证制品在没有 Harness 的条件下运行。复跑隔离原生桌面及三类脚本场景，记录失败与未验证项；完整命令和最终门禁见[验证记录](../evidence/efficiency-baseline.md)。

## Global Constraints

- 工作分支 `feature/SP013/0.13.6-computer-efficiency`，基线 master `2ac8683`；实施前核对 `git status --short`，保留用户未提交改动；每个任务完成后本地提交（中文提交说明），不自动合入 master、推送、打标签、发布或清理分支/worktree，除非用户明确授权。
- 不改现有权限模型：不新增系统输入授权、审批类型、子智能体权限规则或确认弹窗；继续使用应用授权、完全权限门禁、Computer Use 总开关、既有单次前台确认、停止/撤权/接管、敏感界面/高影响规则与每轮 120 步/15 分钟上限。
- 不引入 PTC/任意代码执行、Python、MCP 服务、常驻服务、实时预览或动画；v0.7 加入官方对象模块所需的 Zod，不替换引擎。Windows 后台原生写入继续复用已登记的社区引擎，操作对象直接复用 MIT 授权的 DeepSeek Harness 独立模块；保留原许可和来源，macOS helper 不改。
- 测试命令以真实 `package.json` 为准：修改 TypeScript 后先 `npm run build`（产物在 `src/tui/dist`），再运行 `node --test …`；不手改 `dist`；不提交依赖、日志、截图、凭据、缓存或构建产物。
- 测试只用临时 home/临时配置与合成夹具窗口；禁止读取或操作用户真实 API Key、会话、微信/邮件/终端/密码管理器；不得把历史成绩当作本次通过证明。
- 用户可见命令新增 `/computer --auto`、`--dry-run`、`--quick …`、`--` 转义与 `/doctor computer`；保持既有 `/computer status|stop|revoke|allow|resolve` 与 `/computer <任务>` 行为。不在输入框上方新增被动提示行。
- 许可：直接复用官方 DSH CUA 对象 API，按 AGENTS 规则保留版权声明与许可文本，并在 `THIRD-PARTY-NOTICES.md` 与来源台账登记来源/版本/改动范围。v0.7 的官方代码与原许可按字节校验，禁止替换为本仓许可。
- 效率数字均为待验证预估，只有实际运行的配对基准才可报告为结果；缺少环境/真实模型时标 `UNVERIFIED` 并记录恢复条件。

## 执行依赖与验收索引（v0.6）

对照 budingWorkerSpace 的本地命令分流、串行桌面锁和回合回填机制（CAP-L1-07、CAP-L2-16、CAP-L4-01）。以设计 §1.1 的取舍修正原步骤，工作目录为仓库根目录。每组先用合成输入验证行为失败，再最小实现、跑同区域回归和 `git diff --check`；合并同一文件的提交，避免中间提交无法编译。Task 12 记录真实检查数量和未验证项。

| AC / 同编号 TC | 前置 → 责任任务 | 单元 / 端到端判据 |
| --- | --- | --- |
| 06.1–06.2 | 1、2 → 3、4 | 白名单与拒绝分支 / 宿主+真实引擎、拒绝或失效零派发 |
| 06.3–06.4、07.1–07.3 | 1–4 → 5、7 → 6 | 参数、代次、预算 / 真实工具调用与脚本化 Provider 捕获，批内失效不续跑、回读不重放 |
| 08.1–08.2 | 2 → 3 | 只读白名单 / Session 工具可见性和实际调用双重拒绝，未启动目标不走授权或启动 |
| 09.1–09.2 | 2、4 → 8 | 命令解析、焦点状态机 / 本地确认和宿主调用，无模型请求，切错窗口零输入 |
| 10.1–10.2 | 1–8 → 9 | 计数脱敏 / 实际命令分派，快捷与会话切换不串旧记录 |
| 11.1–11.3 | 9 → 10 | 漏跑、重复、阈值 / CLI 导入固定样本；真机、真实模型成对证据不得用自测替代 |
| 12.1–12.3 | 独立 11 | 重置、锁和失败分支 / runtime、临时存储、伪 TTY、新请求和旧会话恢复 |

## Review Focus

1. `batch` 中途失败、超时、取消或结果未知时：后续步骤零派发、已成功步骤保留、永不自动重试或换路径。
2. 不传 `observeAfter`/`showDiff` 且未启用模型效率信号时，旧工具参数与正常返回保持兼容；回读/增量观察失败不能改变已派发动作的语义。
3. `--auto` 下后台语义写入不激活、不占用全局焦点/指针/剪贴板；需要前台时必须先走既有单次确认，任何拒绝/跳过/超时路径零激活零输入；不新增任何权限类型。
4. `showDiff` 与观察复用失效后旧元素 ID/旧坐标零误派发，截断/不可读/回退完整树时不得把「缺失」当「不存在」。
5. 快捷操作与 `/doctor computer` 不创建模型回合、不增加模型请求/Token；截图不落盘、不进模型附件；摘要、日志与工具结果不含输入内容、标题、路径、控件值、截图内容或凭据。
6. `/new` 忙碌/排队/计划/运行 Agent/后台任务时拒绝且不改旧会话、不取消任务；持久化创建或加锁失败必须回滚；旧会话保留可恢复；`/clear` 语义不变。

---

### Task 1: 效率策略、解析器与计数纯模块

**Files:**
- Create: `src/computer/efficiency.ts`
- Create: `src/computer/test/efficiency.test.mjs`

**Interfaces:**
- Consumes: `WINCU_NATIVE_TOOLS`（`src/computer/wincu.ts`）、`nativeReads`（`src/computer/native-policy.ts`）的既有名称集合；避免循环导入时可复制常量表并在测试中对照两者一致。
- Produces:
  - `type ComputerMode = 'normal' | 'auto' | 'dry-run'`
  - `type ObserveAfter = { mode?: 'compact' | 'full' | 'screenshot'; maxNodes?: number }`
  - `type BatchStep = { tool: string; input: Record<string, unknown> }`
  - `const DEFAULT_BATCH_LIMIT = 12`
  - `normalizeObserveAfter(raw: unknown): ObserveAfter | undefined`（`true`→`{ mode: 'compact' }`，非法值抛出带可读消息的 `ComputerError`/Error）
  - `normalizeBatchSteps(raw: unknown, limit?: number): BatchStep[]`（拒绝空、超限、非对象、未知工具、嵌套 `batch`/`Computer`、缺 `input`）
  - `dryRunAllowsTool(short: string): boolean`（仅 `nativeReads` 的 8 个只读工具）
  - `autoBackgroundAllowsTool(short: string): boolean`（只读集合 + 受验证的 `set_value`）
  - `type EfficiencyCounters`（`toolCalls`、`readCalls`、`writeCalls`、`batchCalls`、`batchSteps`、`observeAfterCalls`、`readbacks`、`diffRequests`、`diffFallbacks`、`screenshots`、`treeBytes`、`imageBytes`、`windowListCalls`、`windowReuseHits`、`phaseMs: { observation; dispatch; readback; wait }`）
  - `createEfficiencyCounters(): EfficiencyCounters`

- [ ] **Step 1: 写失败测试** `src/computer/test/efficiency.test.mjs`
  - 断言 `normalizeObserveAfter` 接受 `undefined`/`true`/`false`/`'compact'`/`{ mode: 'full', maxNodes: 200 }`，拒绝未知 mode、非整数/越界 `maxNodes`、随意字符串。
  - 断言 `normalizeBatchSteps` 接受 1 步与恰好 12 步；拒绝 0、13、`null`、字符串、数组元素缺 `tool`/`input`、`tool` 不是 `computer_*`、`computer_batch`、`Computer`、未知短名；每条返回只含 `{ tool, input }`。
  - 断言两个 allow 函数：`dryRunAllowsTool` 仅 8 个只读短名；`autoBackgroundAllowsTool` 另含 `set_value`，不含 `invoke`、 `click`、`type_text`、`keypress`、`scroll`、`drag`、`move`、`focus`、`close_window`、`move_window`、`activate_window`。核对 `autoBackgroundAllowsTool` 的只读集合与 `nativeReads` 一致。
  - 断言 `createEfficiencyCounters()` 返回独立对象（两次创建互不影响），初值全 0、`phaseMs` 四个键为 0。
- [ ] **Step 2: 运行确认失败**
  Run: `npm run build && node --test src/computer/test/efficiency.test.mjs`
  Expected: 因 `efficiency.js`/函数缺失或断言不成立而 FAIL（不是语法/环境错误）。
- [ ] **Step 3: 实现** `src/computer/efficiency.ts`：纯函数、无名状态、无 I/O；抛错统一 `ComputerError(COMPUTER_ERROR.INVALID_INPUT, …)`（必要时导入 `./errors.js`）；`normalizeObserveAfter` 返回新对象，不修改输入。
- [ ] **Step 4: 复跑通过**
  Run: `npm run build && node --test src/computer/test/efficiency.test.mjs`
  Expected: 全部通过，测试数 > 0。
- [ ] **Step 5: 提交**
  ```bash
  git add src/computer/efficiency.ts src/computer/test/efficiency.test.mjs
  git commit -m "feat: 增加 Computer Use 效率策略与计数模块"
  ```

---

### Task 2: `/computer` 参数解析、模式透传与 `/doctor computer` 入口

**Files:**
- Create: `src/computer/task-args.ts`
- Create: `src/computer/test/task-args.test.mjs`
- Modify: `src/tui/commands/index.ts`、`src/tui/commands/types.ts`、`src/tui/commands/builtin-diagnostics.ts`（仅接入 `computerEfficiencyReport` 调用，报告实现见 Task 9）、`src/tui/computer-mcp.ts`（若需把 `computerQuick` 透传）、`src/tui/cli.ts`、`src/tui/commands.ts`（帮助文案）、`src/core/session.ts`、`src/core/tools.ts`、`src/tui/runtime.ts`
- Create tests: `src/core/test/sp013-computer-mode.test.mjs`、`src/tui/test/sp013-computer-modes.test.mjs`

**Interfaces:**
- Consumes: 现有 `computerParameters`/命令注册 `context.computer(task)`、`SubmitOptions`、`Session` 的 `prepareComputerTools` 上下文、`ToolContext`。
- Produces:
  - `type ComputerQuickRequest = { kind: 'screenshot' } | { kind: 'scroll'; direction: 'up' | 'down' }`
  - `type ParsedComputerCommand = { kind: 'control'; args: string } | { kind: 'quick'; request: ComputerQuickRequest } | { kind: 'task'; text: string; mode: ComputerMode } | { kind: 'invalid'; usage: string }`
  - `parseComputerCommand(raw: string): ParsedComputerCommand`
  - `SubmitOptions.computerMode?: 'auto' | 'dry-run'`；`ActiveTurn.computerMode`；`ToolContext.computerMode?: ComputerMode`
  - `prepareComputerTools(signal, context, report)` 的上下文增加 `mode: ComputerMode`（沿用到 `WindowsMcpPreparationContext.mode`）
  - `CommandContext.computerQuick?: (request: ComputerQuickRequest) => Promise<string>`
  - `CommandContext.computerEfficiencyReport?: () => string`
  - 命令结果：控制命令继续走 `await context.computer(args)`；快捷命令只调 `context.computerQuick`，不经模型、不产生 `prompt`；普通/auto/dry-run 任务返回 `prompt.options = { computerTask: true, ...(mode === 'normal' ? {} : { computerMode: mode }) }`。
- [ ] **Step 1: 写失败测试**
  - `src/computer/test/task-args.test.mjs` 覆盖：空/控制词（`status`、`stop`、`revoke`、`allow …`、`resolve`）→ control 原参数；`--auto 在记事本填写` → task/auto；`--dry-run 任务` → task/dry-run；三种 `--quick` 精确形式 → quick；`--quick`、`--quick click`、`--quick scroll left`、多余参数、`--auto --dry-run x`、`--auto`、`--dry-run`、`--unknown x` → invalid 且带用法文本；`-- --auto 原文` → task/normal 且 text 为 `--auto 原文`；保证解析不调用任何回调。
  - `src/tui/test/sp013-computer-modes.test.mjs` 用真实命令注册表 + 假 `CommandContext`：`--auto` 任务返回 prompt options 且不调用 `context.computer`；`--quick screenshot` 调 `context.computerQuick({kind:'screenshot'})` 且无 prompt；非法参数不调用 `computer`/`computerQuick` 且无 prompt；遗留 `status/stop/revoke` 仍走 `context.computer`；缺权限/计划模式/关闭开关时任务与快捷均不执行。帮助文案包含新参数且保留旧命令。
  - `src/core/test/sp013-computer-mode.test.mjs` 用真实 `Session` + 假 `prepareComputerTools`/假工具：`submit(marker, { computerTask: true, computerMode: 'auto' })` 时准备上下文 `mode==='auto'`、模型工具上下文 `computerMode==='auto'`；`dry-run` 同理；未指定时 `normal`；排队的同选项保留。
- [ ] **Step 2: 运行确认失败**
  Run: `npm run build && node --test src/computer/test/task-args.test.mjs src/tui/test/sp013-computer-modes.test.mjs src/core/test/sp013-computer-mode.test.mjs`
  Expected: 新能力相关断言 FAIL，旧回归仍 PASS。
- [ ] **Step 3: 实现**
  - `task-args.ts` 按上述语法解析；未知 `--…` 参数一律 invalid（保留 `-- <原文>` 转义）；错误文案同时含中文用法与英文字段可读（沿用现有命令风格）。
  - 修改命令注册：使用 `parseComputerCommand`；在 `Computer Use` 关闭/非完全权限/计划模式检查后再分流任务与快捷；控制命令不经过这些新增检查之前的旧行为保持不变。
  - `CommandContext` 增加两个可选端口；`runtime.ts` 至少声明并透传（具体实现 Task 8/9）；`cli.ts` 把 runtime 的新方法注入命令上下文；`commands.ts` 帮助文案补 `--auto/--dry-run/--quick/--` 与 `/doctor computer`。
  - `session.ts`：`startTurn` 读取 `options.computerMode ?? 'normal'` 存 `turn.computerMode`；`toolContext` 带 `computerMode`；`prepareComputerTools` 调用携带 `mode`；`ActiveTurn.finalize` 保留（Task 9 使用）。
  - `core/tools.ts`：`ToolContext.computerMode?: ComputerMode`（可用结构化字符串联合避免 core 依赖 computer 模块）。
- [ ] **Step 4: 复跑通过**（同上命令）Expected: 全部通过。
- [ ] **Step 5: 提交**
  ```bash
  git add src/computer/task-args.ts src/computer/test/task-args.test.mjs src/tui/commands/index.ts src/tui/commands/types.ts src/tui/commands/builtin-diagnostics.ts src/tui/computer-mcp.ts src/tui/cli.ts src/tui/commands.ts src/core/session.ts src/core/tools.ts src/tui/runtime.ts src/core/test/sp013-computer-mode.test.mjs src/tui/test/sp013-computer-modes.test.mjs
  git commit -m "feat: 解析 Computer 任务模式并透传到回合与工具"
  ```
  若某文件本任务未实际改动，不要强行加入提交；以 `git status --short` 为准。

---

### Task 3: 预演 `--dry-run` 只读门控

**Files:**
- Modify: `src/computer/windows-mcp.ts`、`src/tui/runtime.ts`
- Create test: `src/computer/test/efficiency-host.test.mjs`
- Test fixture 复用/扩展：`src/computer/test/windows-mcp.test.mjs` 已有 fake peer/nativeDriver 模式（可复制 setup 到新文件；不 mock 被测校验逻辑）。

**Interfaces:**
- Consumes: Task 1 `dryRunAllowsTool`；Task 2 `ToolContext.computerMode`、`prepareComputerTools` 的 `mode`。
- Produces:
  - `createWindowsMcpToolHost` 返回对象增加 `toolsFor(mode: ComputerMode): readonly ToolHandler[]`：`normal`/`auto` 返回 `tools`；`dry-run` 返回 `[Computer, ...只读原生工具]`（不暴露所有写工具）。
  - `WindowsMcpPreparationContext` 增加 `mode: ComputerMode`。
  - `runtime.prepareComputerTools` 返回 `windowsMcpHost.toolsFor(context.mode ?? 'normal')`。
  - `windows-mcp.ts` 的 `Task` 增加 `mode: ComputerMode`（从首次 `ctx.computerMode ?? 'normal'` 记录；同一 active task 模式不一致时抛出 `STOPPED`/`INVALID_INPUT`）。
  - dry-run 下 coordinator 仅允许：`observe`、`windows`、`list_windows`、`select`、`status`、`stop`；禁止 `activate`、`launch` 及一切写工具；`observe` 不得调用激活/恢复（背景窗口可读则读，不可读或最小化时返回不可见/受限，不改状态、不激活）。
- [ ] **Step 1: 写失败测试** `efficiency-dry-run.test.mjs`
  - `host.prepare({... mode:'dry-run'})` 后 `host.toolsFor('dry-run')` 的工具名恰为 `Computer` + 8 个只读名（以真实 `nativeReads` 为准）；`normal` 仍返回完整集合。
  - 直接调用隐藏写工具或 native 动作（`computer_set_value` 等）带 `{ computerMode: 'dry-run' }`，在 `peer.callTool`/`nativeDriver.perform` 之前被拒绝（引擎调用计数 0）。
  - `Computer { action:'activate' }` / `launch` 在 dry-run 被拒，零激活/零启动调用；`observe` 一个后台（`foreground:false`）窗口不会调用 `BudingxActivate`/`activate_window`/`native.perform`，返回只读结果或明确受限。
  - normal 模式原回归（写工具仍可用、前台检查不变）。
- [ ] **Step 2: 运行确认失败**
  Run: `npm run build && node --test src/computer/test/efficiency-host.test.mjs`
  Expected: 新断言 FAIL。
- [ ] **Step 3: 实现**
  - 在 `windows-mcp.ts` 的 `serialize` 之后/`execute` 内（覆盖 coordinator 与 native 工具）加入模式门控：dry-run 下 coordinator 动作白名单、native 短名白名单；拒绝发生在任何引擎调用、激活、日志写副作用之前（读工具仍按既有检查）。
  - `begin(ctx)` 记录/校验 `mode`；`toolsFor(mode)` 过滤；`runtime.prepareComputerTools` 改用 `toolsFor`。
  - dry-run 的 observe 分支：不调用激活路径；背景可读的只读观察复用既有 `observationTarget`/`target(task, false)`；最小化窗口不可读时返回说明而非激活。
  - 在 dry-run 的工具/回合指引中注明预演结束后不自动续执行；不改变普通模式行为（同时用脚本化模型检查预演事实/假设/步骤，Task 10 再作 live 验证）。
- [ ] **Step 4: 复跑通过**（同上命令）。
- [ ] **Step 5: 提交**
  ```bash
  git add src/computer/windows-mcp.ts src/tui/runtime.ts src/computer/test/efficiency-host.test.mjs
  git commit -m "feat: 增加 Computer 预演只读门控"
  ```

---

### Task 4: Auto 后台语义写入与前台确认

**Files:**
- Modify: `src/computer/windows-mcp.ts`、`src/computer/native-policy.ts`（如需显式允许后台语义参数）、`src/tui/runtime.ts`（注入 `confirmForeground`）
- Create test: `src/computer/test/efficiency-host.test.mjs`

**Interfaces:**
- Consumes: Task 1 `autoBackgroundAllowsTool`；Task 2 `computerMode`；现有 `windows-mcp.ts` `target()/observationTarget()/makeNativeTool()` 与 fake peer 测试模式。
- Produces:
  - `WindowsMcpOptions.confirmForeground?(request: { app: string; title: string; path: string; action: string }, ctx: ToolContext): Promise<'allow-once' | 'skip-step' | 'stop-task'>`
  - Auto 行为：`Computer observe`/只读工具可在后台已选窗口执行（不激活）；Windows 下 满足 §1.1 的 `computer_set_value` 在后台窗口执行且不激活（使用引擎后台语义，显式禁止前台 fallback；引擎若声明不支持/需要前台则视为不可后台执行、零派发）；其余会产生窗口副作用或需要焦点的工具（`click`/`double_click`/`move`/`drag`/`scroll`/`type_text`/`keypress`/`focus`/`close_window`/`move_window`/`activate_window`）在后台目标上先调 `confirmForeground`：`allow-once` 后走现有激活+观察+动作路径一次，`skip-step` 返回未执行且零派发，`stop-task` 终止当前任务且零派发；已在前台则沿用现有前台检查、不额外询问；macOS 的语义写入同样需前台确认。
  - `runtime.ts`：`confirmForeground` 用现有 `session.askQuestionOutcome` 显示「允许一次 / 跳过此步 / 停止任务」；取消/无交互按拒绝处理；不新增权限存储或审批类型。
- [ ] **Step 1: 写失败测试** `efficiency-auto.test.mjs`
  - fake peer/nativeDriver 初始目标 `foreground:false`，`autoBackgroundAllowsTool` 的读/写工具集合：`Computer observe`、`computer_snapshot`、满足条件的 `computer_set_value` 不触发 `BudingxActivate`/`native.perform`，引擎按批处理路径收到正确窗口范围与语义参数，读回/验证结果正常。
  - `computer_set_value` 的引擎回执为 `unconfirmed` 时不自动重试、不尝试前台 fallback；`computer_click` 在后台且 `confirmForeground` 返回 `skip-step` 时零激活、零点击、零询问重复；`allow-once` 时 `BudingxActivate`/激活仅一次且点击只派发一次；`stop-task` 时任务停止、零派发；已在后台且用户拒绝时下一次同调用仍按规则重新询问或拒绝（不缓存确认）。
  - normal 模式对后台窗口写入仍按原前台规则拒绝（旧回归不变）；macOS 平台语义写入需 `confirmForeground` 且允许前零派发。
- [ ] **Step 2: 运行确认失败**
  Run: `npm run build && node --test src/computer/test/efficiency-host.test.mjs`
  Expected: 新断言 FAIL。
- [ ] **Step 3: 实现**
  - `makeNativeTool`/`makeTool`/coordinator 的目标检查按 `task.mode === 'auto'` 放宽到 `target(task, false)` 并补 `needsObservation`/观察代次/敏感内容/授权检查；写工具设置 `windows-mcp.ts` 所需的引擎后台参数（检查引擎 schema；显式禁用 fallback，补齐 Windows 引擎原生 ValuePattern 校验与读回；不将 invoke 直接当成后台写入）。
  - 在所有需要前台的入口前集中调用 `confirmForeground`（每动作一次），`stop-task` 走现有停止路径；确保确认前无 `overlay.show` 之外的副作用（不移动、不激活）；不再自动升级或尝试键盘。
  - `runtime.ts` 实现确认适配器（中文/英文文案沿用现有 `pick`/命令语言）；不新增存储。
- [ ] **Step 4: 复跑通过**（同上命令；再跑 `node --test src/computer/test/windows-mcp.test.mjs src/computer/test/native-recovery.test.mjs` 防回归）。
- [ ] **Step 5: 提交**
  ```bash
  git add src/computer/windows-mcp.ts src/computer/native-policy.ts src/tui/runtime.ts src/computer/test/efficiency-host.test.mjs
  git commit -m "feat: Auto 模式支持后台语义写入与前台确认"
  ```

---

### Task 5: `observeAfter` 动作 + 回读

**Files:**
- Modify: `src/computer/windows-mcp.ts`、`src/computer/native-policy.ts`（工具 schema 增加可选 `observeAfter`）、`src/computer/efficiency.ts`（若需结构调整）
- Create test: `src/computer/test/efficiency-host.test.mjs`

**Interfaces:**
- Consumes: Task 1 `normalizeObserveAfter`；`windows-mcp.ts` 的 `makeNativeTool`/`makeTool` 与 `peer.callTool`/`ensure` 观察路径。
- Produces:
  - 原生效果工具（至少 `computer_click`、`computer_double_click`、`computer_invoke`、`computer_set_value`、`computer_type_text`、`computer_keypress`、`computer_drag`、`computer_scroll`、`computer_focus`、`computer_activate_window`、`computer_move_window`、`computer_close_window`）与 `Computer` 协调工具 schema 接受可选 `observeAfter`；不传时参数 schema 与执行路径保持兼容。
  - 行为：动作成功并完成既有派发后检查后，在同一工具调用内执行一次回读：`compact`（布尔 `true` 亦为 compact）默认调用该窗口的 `accessibility_tree`（不可用/平台不符时回退 `snapshot` 且不含截图，`maxNodes` 默认 250）；`full` 调用 `snapshot`；`screenshot` 调用 `screenshot` 并附图。回读属于内部观察，不额外增加 `task.steps`/模型请求；失败时保留原回执并在结果中报告 `readback.error`，不把已派发变为未派发。
  - 返回文本统一为 JSON 字符串：`{ receipt: <原工具结果文本>, observation: <回读文本>, readback: { mode: 'compact' | 'full' | 'screenshot', error?: string } }`（若原结果非字符串则包装为字符串；回读图片附在 ToolResult.images）。回读更新 `task.needsObservation`/`observedBounds`/截图帧与观察代次，旧观察 ID 失效。
- [ ] **Step 1: 写失败测试** `efficiency-observe-after.test.mjs`
  - 一次 `computer_set_value`（带 `observeAfter: true`）的 fake peer 调用序列为 `set_value` 后恰好一次 `accessibility_tree`（或声明的回退快照），返回 JSON 含 `receipt`、`observation`、`readback.mode==='compact'`，`task.steps` 只加一次；随后可直接用新观察继续动作。
  - 低层无效率标志且不传 `observeAfter` 时 peer 调用与结果与旧用例一致（旧用例全部继续通过）。
  - 非法 `observeAfter` 在派发前被拒（引擎调用 0）；`screenshot` 模式返回图片且模型不支持视觉时不强行请求图片；`full` 使用 snapshot；回读抛错时原动作结果仍在、`readback.error` 存在且不重复派发。
  - 回读后旧元素 ID/旧截图失效（用另一个动作验证 `STALE_ELEMENT` 且零派发）。
- [ ] **Step 2: 运行确认失败**
  Run: `npm run build && node --test src/computer/test/efficiency-host.test.mjs`
  Expected: 新断言 FAIL。
- [ ] **Step 3: 实现**
  - 在 `makeNativeTool`/coordinator 校验前从输入取出并校验 `observeAfter`（不得把该字段透传给引擎，引擎 schema 会拒绝）；在 `makeNativeTool`/`makeTool` 的 `preflight`/`visibleSchema` 中同步加入可选 schema（统一由 helper 生成，避免只给一种工具加）。
  - 抽出内部 `readbackAfterAction(task, ctx, options)`（复用既有观察/快照处理，如需要为内部调用传标记避免重入 `serialize` 的 BUSY 与重复计数）；在成功返回前调用；错误仅记录回执。
  - 为 `Computer` coordinator（`observe`? 写动作由 native 工具承担；至少给 `Computer` 的参数 schema 接受 `observeAfter`，对其允许的动作生效；非法组合在派发前拒绝）。
  - 计数 `counters.observeAfterCalls/readbacks/screenshots/treeBytes`。
- [ ] **Step 4: 复跑通过**（同上命令；再跑 `node --test src/computer/test/windows-mcp.test.mjs src/computer/test/macos-engine.test.mjs`）。
- [ ] **Step 5: 提交**
  ```bash
  git add src/computer/windows-mcp.ts src/computer/native-policy.ts src/computer/efficiency.ts src/computer/test/efficiency-host.test.mjs
  git commit -m "feat: 效果工具支持 observeAfter 合并回读"
  ```

---

### Task 6: 有界批处理 `Computer batch`

**Files:**
- Modify: `src/computer/windows-mcp.ts`、`src/computer/config.ts`（新增 `batchLimit` 默认 12，旧配置读取兼容）
- Create test: `src/computer/test/efficiency-host.test.mjs`
- Modify test: `src/computer/test/config.test.mjs`（默认值与旧配置字段保留）

**Interfaces:**
- Consumes: Task 1 `normalizeBatchSteps`、`DEFAULT_BATCH_LIMIT`；Task 2/3/4 的模式门控；Task 5 的 observeAfter 读取；`windows-mcp.ts` 内部的 raw native handlers（需将 `installNativeTools` 同时记入不经 `serialize` 的内部表，供 batch 顺序调用）。
- Produces:
  - `Computer` 参数 schema 新增 `action: 'batch'` 与 `steps: Array<{ tool: string; input: object }>`；批内只允许 `computer_*` 原生工具短名，拒绝 `Computer`/`computer_batch`/未知/超限；`config.batchLimit` 默认 12（2–20 可配；旧配置无该字段仍可加载）。
  - 执行：单次工具调用内顺序调用内部 native handler；每步唯一 `ctx.callId + ':batch:' + index`；每步正常计入 `task.steps`（120 步预算与 15 分钟总时限不变）；默认每步后做轻量回读（可复用 observeAfter 的内部读取）；任一步抛出错误、`task.uncertain`、`task.needsObservation` 因失效/变化置真时立即停止，剩余步 `skipped`；不重试、不换路径、不并发。
  - Auto 任务：批内只执行 `autoBackgroundAllowsTool` 的步骤；遇到其他步骤在派发前停止且不调用 `confirmForeground`，返回 `stoppedReason: 'requires_foreground'` 与该步索引；normal 任务沿用各工具既有规则（需要前台/敏感/授权检查失败即停止）。
  - 返回文本 JSON：`{ ok: boolean; completed: number; skipped: number; stoppedReason?: string; results: Array<{ tool: string; ok: boolean; error?: string }> }`；错误码沿用稳定 code，不含输入/控件值；结果长度受现有 `TOOL_OUTPUT_CAP` 限制。
- [ ] **Step 1: 写失败测试** `efficiency-batch.test.mjs`
  - 一次 `Computer {action:'batch', steps:[三个 computer_set_value]}`：fake peer `set_value` 被调用 3 次、工具调用层只调 1 次、`task.steps` 增 3、结果 `ok:true, completed:3, skipped:0`；未触发额外模型请求（在 L1 用假 Provider 断言）。
  - 边界：`steps: []`、13 步（默认上限）、`steps` 元素含 `Computer`/`computer_batch`/未知工具/缺 input → 在引擎调用前拒绝（peer 计数 0）；100 步附近验证第 121 步被 120 步上限拒绝。
  - 中途失败：第 2 步 fake peer 抛错 → 第 3 步零调用、`skipped:1`、结果含失败步与 `stoppedReason`；第 2 步返回 `unconfirmed`/`verification: unconfirmed` 同样停止且不重试；`task.needsObservation` 变为真时停止。
  - Auto 批含后续 `computer_click`：前段后台 `set_value` 成功，`click` 零派发、`confirmForeground` 零调用、结果 `requires_foreground`；normal 批内 click 按既有前台/确认规则处理。
  - 嵌套/重入调用不产生无限递归（batch 不在 raw handlers 白名单内）。
- [ ] **Step 2: 运行确认失败**
  Run: `npm run build && node --test src/computer/test/efficiency-host.test.mjs src/computer/test/config.test.mjs`
  Expected: 新断言 FAIL，既有 config 测试仅因新字段需更新。
- [ ] **Step 3: 实现**
  - `config.ts`：`ComputerConfig.batchLimit` 加入默认 12、加载校验 2–20 正整数、损坏/未知旧值回退并保留旧字段；同步 `config.test.mjs` 默认值与读写断言。
  - `windows-mcp.ts`：`installNativeTools` 保存 raw handlers 映射；coordinator actions/参数 schema 增加 `batch`/`steps`；实现顺序执行与停止规则；在 Auto 批内按白名单预检，避免进入确认流程；每步回执合并为紧凑 JSON；更新 `counters.batchCalls/batchSteps`。
  - 协调工具描述说明 batch 仅用于已观察、确定性、不需要用户决策的连续步骤，遇变即停，最多默认 12 步；该说明不得承诺任意代码/循环。
- [ ] **Step 4: 复跑通过**
  Run: `npm run build && node --test src/computer/test/efficiency-host.test.mjs src/computer/test/config.test.mjs src/computer/test/efficiency-host.test.mjs`
  Expected: 全部通过。
- [ ] **Step 5: 提交**
  ```bash
  git add src/computer/windows-mcp.ts src/computer/config.ts src/computer/test/efficiency-host.test.mjs src/computer/test/config.test.mjs
  git commit -m "feat: 支持有界 Computer batch 顺序执行"
  ```

---

### Task 7: 观察复用、`showDiff` 增量与紧凑结果

**Files:**
- Modify: `src/computer/windows-mcp.ts`、`src/computer/native-policy.ts`、`src/computer/efficiency.ts`
- Create test: `src/computer/test/efficiency-host.test.mjs`

**Interfaces:**
- Consumes: 现有 `task.selected`、`task.windows`、`task.needsObservation`、`task.observedBounds`、`scopedInput`、`windowsMcpResult`、fake peer 的 `accessibility_tree` 描述；Task 1 counters；Task 5 readback helper。
- Produces:
  - `computer_accessibility_tree` 可见参数增加 `showDiff?: boolean`；host 在 Windows/wincu 平台：首次 `showDiff: true` 时向引擎发 `treeDeltaBase: 'start'` 并保存结果中的 `treeId`（按窗口/选择/view 维度保存）；后续同窗口 `showDiff: true` 发送上次 `treeId`；若引擎返回 `delta.fallback`、没有新 `treeId`、目标/观察代次/几何/权限变化或显式重新观察，则清空 base 并按完整树处理；macOS/其他不支持者忽略并回退完整树、结果标明 `diff: false` 或等价字段。
  - host 对 `showDiff` 字段不透传给引擎（引擎 schema 只认 `treeDeltaBase`）；`treeDeltaBase` 仍为 reserved 字段，模型不可直接设置。
  - 观察/批处理复用：同一任务内连续工具/批处理步骤复用已选窗口与观察状态，不重复调用 `discover`/列窗口；`windowReuseHits`/`windowListCalls` 计数；任务结束/目标失效/撤权照旧清空。
  - 紧凑结果：`observeAfter` compact 不请求截图；`screenshot` 以外的普通操作不把整树/整图重复塞进结果（按现有 `TOOL_OUTPUT_CAP` 截断）；模型历史只保留最新桌面图由既有 `pushToolResult` 逻辑验证（Task 10 L1 假 Provider 复核请求体）。
- [ ] **Step 1: 写失败测试** `efficiency-observation.test.mjs`
  - fake peer 返回带 `treeId` 的 accessibility_tree JSON：第一次 `computer_accessibility_tree {showDiff:true}` 的引擎参数含 `treeDeltaBase:'start'` 且不含 `showDiff`；第二次同窗口传回该 `treeId`；第三次结果含 `delta.fallback` 时回退完整树、清空 base 且 `diffFallbacks` +1；新观察/窗口变化后重新从 `start` 开始。
  - macOS/不支持平台调用 `showDiff` 不发送 `treeDeltaBase`、返回完整树并有回退标记。
  - 初始 observe 后连续 3 步 batch（Task 6）中 `task.native.windows`/peer 列窗口调用不随步数增长；`windowReuseHits` 增长；目标失效后重新列窗口/重新观察。
  - 普通 observeAfter compact（Task 5）不产生 images；`TOOL_OUTPUT_CAP` 仍生效；新增 `showDiff` schema 不破坏不传该参数的旧测试。
- [ ] **Step 2: 运行确认失败**
  Run: `npm run build && node --test src/computer/test/efficiency-host.test.mjs`
  Expected: 新断言 FAIL。
- [ ] **Step 3: 实现**
  - `native-policy.ts` 的 `visibleSchema` 为 `accessibility_tree` 增加 `showDiff` 布尔字段与简短说明（只在增量可用时建议使用；截断/首次会回退完整树）；`scopedInput` 不把 `showDiff` 当 reserved 或透传字段。
  - `windows-mcp.ts` 中为 `accessibility_tree` 执行路径注入/回读 `treeDeltaBase`，保存 `treeDeltaBase`/相关 key 到 `Task`；解析 `windowsMcpResult` 的 JSON 文本抓取 `treeId` 与 `delta.fallback`；在 `invalidateObservation`/窗口切换/关闭/重新观察时清空；计数器按 Task 1 字段更新。
  - 复用现有 `target(task,false)`/`needsObservation` 逻辑减少重复 `discover`；不要把一次无效缓存沿用超过一次动作；显式 `Computer windows/list_windows` 仍强制刷新。
  - 保持 `observeAfter` 回读与 `showDiff` 兼容（compact 可自动带上次 treeId；若无则全量并标回退）。
- [ ] **Step 4: 复跑通过**
  Run: `npm run build && node --test src/computer/test/efficiency-host.test.mjs src/computer/test/macos-engine.test.mjs src/computer/test/efficiency-host.test.mjs`
  Expected: 全部通过。
- [ ] **Step 5: 提交**
  ```bash
  git add src/computer/windows-mcp.ts src/computer/native-policy.ts src/computer/efficiency.ts src/computer/test/efficiency-host.test.mjs
  git commit -m "feat: 增加观察复用与增量树观察"
  ```

---

### Task 8: 快捷操作（截图/滚动）与 TUI 本地流程

**Files:**
- Create: `src/computer/quick.ts`
- Create: `src/computer/test/quick.test.mjs`
- Modify: `src/computer/windows-mcp.ts`（或新增宿主内部 quick 入口）、`src/tui/runtime.ts`、`src/tui/cli.ts`、`src/tui/commands/index.ts`（使用 Task 2 的 parser 已接入快捷端口）
- Create test: `src/tui/test/sp013-computer-modes.test.mjs`

**Interfaces:**
- Consumes: Task 2 `ComputerQuickRequest`、`CommandContext.computerQuick`；Task 3/4 的权限/模式检查；现有 `Driver`/native 工具与窗口状态；`session.id`、`policy`、`provisioning`。
- Produces:
  - `src/computer/quick.ts`：
    - `type QuickScrollGate = { evaluate(windows: readonly DesktopWindow[], now: number): 'wait' | 'ready' | 'cancelled' }`
    - `createQuickScrollGate(target: DesktopWindow, timeoutMs = 5000): QuickScrollGate`（首次 evaluate 记录当前前台窗口；看到目标在前台 → `ready`；在目标之前出现其他非初始前台窗口 → `cancelled`；超过 `timeoutMs` → `cancelled`；最小化/目标消失/身份变化 → `cancelled`；`ready`/`cancelled` 后不再改变）
  - `windowsMcpHost.quick(request: ComputerQuickRequest, ctx: { sessionId: string; signal: AbortSignal; vision?: boolean }): Promise<string>`：
    - 仅当 Computer Use 已开启、完全权限、计划模式不活动且有当前会话最近授权窗口（由观察/选择记录）时执行；不创建模型回合、不调用模型 Provider、不写会话消息、不增加模型请求/Token/步骤；
    - `screenshot`：读取该窗口图像，不激活、不置前、不写文件、不作为模型附件；返回本地文本（应用、窗口标题、像素尺寸、短 SHA-256 前缀）；
    - `scroll`：仅当目标当前在前台、窗口/指针命中/授权/观察仍有效时调用现有单步滚动一次；失败/不可派发返回文本且不重试；不新增系统输入授权层。
  - `runtime.ts` 的 `computerQuick`：`screenshot` 同步调 host.quick 并返回文本；`scroll` 先主动确认，确认后限 5 秒，以原生焦点事件和最终检查驱动交接，不依赖窗口轮询，`ready` 且目标前台有效时调用 `host.quick({kind:'scroll',direction}, …)` 一次；被新快捷、`/computer stop`、撤权、关闭开关、接管、任务切换或超时取消；不产生被动提示行（只可在命令结果/状态中有依据地显示）。
  - `/computer --quick screenshot` 返回本地文本，不返回 prompt；`scroll` 返回已确认提示，模型请求数保持 0（L1 假 Provider 捕获）。
- [ ] **Step 1: 写失败测试**
  - `src/computer/test/quick.test.mjs`：门状态机：未经确认或未观察交接→拒绝；其他窗口先于目标成为前台→cancelled；目标在 5 秒内成为前台→ready；超时→cancelled；目标最小化/消失→cancelled；ready 后再次 evaluate 不变；边界 `now` 由调用方传入（不读真实时钟）。
  - `src/tui/test/sp013-computer-quick.test.mjs`：用假 `CommandContext` 调 `/computer --quick screenshot` 与 `--quick scroll down`，断言 `computerQuick` 被调用、命令结果不含 `prompt`、模型 Provider 请求数/Tokens 不增加；`--quick bad` 不调用、不进入模型；通过 fake host 单元验证 `quick` 的 screenshot 不调用任何激活/写入且不返回图片附件；scroll 仅当目标在前台且 gate ready 时调用滚动一次，切错窗口/超时零滚动。按现有 TUI 命令测试入口构造，不 mock 被测命令解析。
- [ ] **Step 2: 运行确认失败**
  Run: `npm run build && node --test src/computer/test/quick.test.mjs src/tui/test/sp013-computer-modes.test.mjs`
  Expected: 功能断言 FAIL（文件/接口未实现）。
- [ ] **Step 3: 实现**
  - `quick.ts` 纯状态机，接受 `DesktopWindow` 身份比较（沿用 `hwnd`/`pid`/`processStartedAt`/`path`）与注入时间；不访问系统时钟。
  - `windows-mcp.ts` 为 quick 提供独立的短生命周期任务/不进入模型 turn 计数器；复用现有授权、敏感内容、窗口身份与归属校验，但不要求前台观察即可 screenshot；scroll 必须前台；结束后关闭该任务并释放锁；不污染 `previous`/会话计数（或在成功后更新当前观察但不生成模型内容）。
  - `runtime.ts` 实现 `computerQuick` 与滚动 watcher；`cli.ts` 注入该端口；确保 `app.tsx`/会话的模型请求计数不变；取消清理在 `close`/dispose 上；不新增 UI 被动行。若实现时发现需要 TUI 交互卡，优先复用现有确认组件而不是新建持久提示。
- [ ] **Step 4: 复跑通过**
  Run: `npm run build && node --test src/computer/test/quick.test.mjs src/tui/test/sp013-computer-modes.test.mjs`
  Expected: 全部通过；真机焦点交接未实跑时在 STATUS/报告标 UNVERIFIED，而不宣称已验收。
- [ ] **Step 5: 提交**
  ```bash
  git add src/computer/quick.ts src/computer/windows-mcp.ts src/tui/runtime.ts src/tui/cli.ts src/tui/commands/index.ts src/computer/test/quick.test.mjs src/tui/test/sp013-computer-modes.test.mjs
  git commit -m "feat: 增加本地快捷截图与滚动流程"
  ```

---

### Task 9: 效率诊断与 `/doctor computer`

**Files:**
- Create: `src/computer/efficiency-report.ts`
- Create: `src/computer/test/efficiency-host.test.mjs`
- Modify: `src/computer/windows-mcp.ts`、`src/core/session.ts`、`src/tui/runtime.ts`、`src/tui/commands/builtin-diagnostics.ts`
- Create test: `src/tui/test/sp013-computer-modes.test.mjs`

**Interfaces:**
- Consumes: Task 1 `EfficiencyCounters`；`windows-mcp.ts` host 计数；Session 的 `totalUsage`（`requests`、四桶 token）与 `turn.desktopToolCalls/desktopToolErrors`；`CommandContext.computerEfficiencyReport`。
- Produces:
  - host 方法 `efficiency(sessionId: string): EfficiencyCounters | undefined`（返回当前/最近一次任务计数，任务结束/关闭后仍可读；新任务开始时重置；不跨会话串数据）。
  - Session 方法 `computerUsageSummary(): { mode: ComputerMode; modelRequests: number; inputTokens: number; outputTokens: number; cachedTokens: number; toolCalls: number; toolErrors: number } | undefined`：在包含桌面工具调用的回合开始时记录 `totalUsage` 与开始时间，回合 finalize 时计算差值并保存为「最近电脑任务」；`clear()`/重置时清除；不更改既有用量累计与 footer。
  - `efficiency-report.ts`：`formatEfficiencyReport({ session, host }): string` 生成脱敏文本：模式、模型请求数、工具调用数、批处理调用/步数、回读、增量请求/回退、截图数、树字节、回读合并、分段时间（observation/dispatch/readback/wait，缺失标「不可测」）、成功/失败/取消结果；无可用数据返回「暂无最近电脑任务」类文本。
  - `runtime.ts` 暴露 `computerEfficiencyReport = () => 格式化合并结果`；`builtin-diagnostics.ts` 的 `doctor` 命令：`args.trim() === 'computer'` 时调用该报告返回文本（handled，不打开 DoctorDialog）；其他参数保持原行为。
- [ ] **Step 1: 写失败测试** `src/computer/test/efficiency-host.test.mjs`
  - 给定人工 session/host 计数，断言输出含模型请求/工具/批处理步数/增量命中回退/截图/树字节/分段时间与缺失「不可测」；断言输出不含输入文本、窗口标题、路径、控件值、截图内容；`host` 缺失或 session 无记录时返回无数据文本。
  - 断言计数 `createEfficiencyCounters` 与 formatter 对未记录段不填 0；`phaseMs` 出现多段时只按记录求和展示（不伪造重叠）。
  - `src/tui/test/sp013-computer-modes.test.mjs`：注册命令后 `/doctor computer` 返回文本且带 `handled`、`openDoctor` 为假；不带参数 `/doctor` 仍返回原有对话框 outcome；报告端口缺失时给出不可用文本；清空会话后（假 Session）返回无数据。
- [ ] **Step 2: 运行确认失败**
  Run: `npm run build && node --test src/computer/test/efficiency-host.test.mjs src/tui/test/sp013-computer-modes.test.mjs`
  Expected: 新断言 FAIL。
- [ ] **Step 3: 实现**
  - host 在 Task 上保存 `counters` 并在动作/批处理/回读/增量/快捷成功或失败时更新；`efficiency(sessionId)` 读取最近任务并复制返回，避免外部修改内部对象。
  - Session 在 `ActiveTurn` 增加桌面用量基线/模式字段；只在 `desktopToolCalls>0` 时写入 `lastComputerUsage`；`clear`/会话重建清空；不改变现有 token/usage 语义。
  - `efficiency-report.ts` 纯函数格式化（不做 I/O、不写日志）；`runtime` 共享 session + host 汇总；`builtin-diagnostics.ts` 分支 `/doctor computer`，保持 `/doctor`/`/status` 原有行为；**不新增操作事件总线**。
  - 同步添加 `/doctor computer` 到命令帮助与补全文案；若工具卡/状态区已显示 Computer 状态不重复添加被动提示。
- [ ] **Step 4: 复跑通过**
  Run: `npm run build && node --test src/computer/test/efficiency-host.test.mjs src/tui/test/sp013-computer-modes.test.mjs src/tui/test/sp007-diagnostics-ui.test.mjs`
  Expected: 全部通过。
- [ ] **Step 5: 提交**
  ```bash
  git add src/computer/efficiency-report.ts src/computer/test/efficiency-host.test.mjs src/computer/windows-mcp.ts src/core/session.ts src/tui/runtime.ts src/tui/commands/builtin-diagnostics.ts src/tui/test/sp013-computer-modes.test.mjs
  git commit -m "feat: 汇总 Computer Use 效率指标并接入 doctor"
  ```

---

### Task 10: 评测聚合器、固定任务与基线对照

**Files:**
- Create: `scripts/eval/computer-efficiency.mjs`
- Create: `src/computer/test/efficiency-eval.test.mjs`
- Create: `SP/SP013/computer-execution-modes/evidence/efficiency-baseline.md`（执行时记录实际环境；未跑项明确 UNVERIFIED）
- Reuse: `scripts/eval/computer-use-forms.mjs`、`computer-use-faults.mjs`、`sp013-isolation.ps1`、`src/computer/test/fixtures/`；不修改真实用户应用/账号。

**Interfaces:**
- Consumes: 设计 §6.1 任务集与 §8 AC-11；固定平台/模型/输入协议；Task 1–9 的确定性计数输出（或测试夹具 run 数据）。
- Produces:
  - `scripts/eval/computer-efficiency.mjs` 导出纯函数（可直接被测试导入）：
    - `type EfficiencyRun = { scenario: string; platform: string; evidence: 'fixture' | 'desktop' | 'live'; variant: 'baseline' | 'candidate'; run: number; success: boolean; modelRequests: number; toolCalls: number; batchSteps: number; wallMs: number; inputTokens: number; outputTokens: number; interference: { focusChanges: number; pointerChanges: number; clipboardChanges: number; nonTargetInputs: number }; duplicateSubmits: number; repeat?: number }`
    - `summarizeRuns(runs: EfficiencyRun[]): { groups: Array<{ scenario; platform; evidence; variant; runs: number; success: { passed: number; total: number; rate: number }; medians: {...}; p95: { wallMs: number | null; samples: number; sufficient: boolean }; gates: {...} }>; failures: string[] }`
    - 规则：按 scenario/platform/evidence/variant 分组；成功率用 passed/total（失败/漏跑计入分母并在 failures 标记缺样本）；中位数用有效样本；P95 仅在 ≥20 个有效样本时计算，否则 `null` 且 `sufficient:false`；拒绝重复提交（`duplicateSubmits>0` 标记 gate 失败）并去重完全相同的 `(scenario,platform,evidence,variant,run)` 重复记录；`evidence` 三表分开且不互相合并；不得把 fixture 结果当作 desktop/live。
    - CLI：`node scripts/eval/computer-efficiency.mjs --input <runs.json> [--baseline <sha>] [--candidate <sha>]` 打印报告/JSON；`--self-test` 用内置固定样本验证聚合器（不访问真实桌面/模型/网络）。
  - 固定任务集与执行协议：可批处理后台表单（5–10 字段）、自适应 5–10 步、观察密集小变化、观察后窗口变化恢复、快捷截图/滚动、预演；基线 `2ac8683` 与候选版本同机配对、随机顺序、warm-up；成功判定用应用终态/测试窗口事件或服务端记录；真实桌面/真实模型需要用户授权环境，未执行标 UNVERIFIED。
  - `efficiency-baseline.md` 记录执行环境（OS 构建、显示缩放、应用版本、模型、分支/commit）、每条场景逐次 run JSON 路径/摘要、成功率分子/分母、中位数、P95 样本数、安全计数（焦点/指针/剪贴板/重复提交）、对照结论与缺项；不允许只填「提升 x%」而无原始 run。
- [ ] **Step 1: 写失败测试** `src/computer/test/efficiency-eval.test.mjs`
  - 用内存 run 数组断言：按 scenario/platform/evidence/variant 分组；失败/漏跑计入分母；重复完全相同记录按约定处理并报告；`evidence` 不同不合并；成功率 0/1 边界；中位数奇数/偶数；19 个有效样本 P95=null/sufficient=false，20 个样本计算；`duplicateSubmits>0` 或干扰计数>0 使安全 gate 失败；`modelRequests`/`toolCalls` 的候选相对基线下降达标/不达标判定；`--self-test` 或导出函数可在不启动桌面/模型的情况下运行。
  - 断言固定任务集定义包含设计 §6.1 的六类场景名称（便于报告对齐）。
- [ ] **Step 2: 运行确认失败**
  Run: `npm run build && node --test src/computer/test/efficiency-eval.test.mjs`
  Expected: 新断言 FAIL（脚本不存在或缺少规则）。
- [ ] **Step 3: 实现**
  - 编写 `computer-efficiency.mjs` 纯聚合/CLI；不引入新依赖；默认不联网、不启动应用；真实运行作为显式参数/外部 run 导入，需要真实环境时由维护者执行并留存原始 JSON。
  - 把固定任务集/判据写进脚本常量与 `efficiency-baseline.md` 模板；用确定性 fixture（内存 run/假 Provider/引擎计数）先证明聚合器；真实桌面/模型 run 未执行时明确 `UNVERIFIED`，不可填造样本。
  - 对照建议门槛：可批处理任务工具往返下降 ≥30%、端到端墙钟中位数下降 ≥20%、成功率不低于基线、安全失败为 0；报告同时给出分子/分母与样本量。
- [ ] **Step 4: 复核** `node scripts/eval/computer-efficiency.mjs --self-test` 与上面的 `node --test` 通过；再跑既有 `scripts/eval` 相关离线自测（如仓库提供）。真实环境步骤未授权/未具备时只记录待运行命令。
- [ ] **Step 5: 提交**
  ```bash
  git add scripts/eval/computer-efficiency.mjs src/computer/test/efficiency-eval.test.mjs SP/SP013/computer-execution-modes/evidence/efficiency-baseline.md
  git commit -m "test: 增加 Computer Use 效率评测聚合与基线记录"
  ```

---

### Task 11: `/new` 开启新会话（需求 12）

**Files:**
- Modify: `src/tui/commands/builtin-session.ts`、`src/tui/commands.ts`、`src/tui/commands/types.ts`、`src/tui/runtime.ts`、`src/tui/cli.ts`、`src/core/session.ts`、`src/storage/session-store.ts`
- Create test: `src/core/test/sp013-new-session.test.mjs`、`src/tui/test/sp013-new-session.test.mjs`

**Interfaces:**
- Consumes: 现有 `clear` 命令注册、`runtime.sessions`/`resumeSession()`/`canSwitchSession()`、`Session.adoptIdentity({ id, transcript? })`、`Session.clearHistory()`、`SessionWriterLock`、`sessionStore.fork/resume` 与现有会话测试夹具（参考 `src/tui/test/sp009-session-branches.test.mjs`、`sp006-commands-extended.test.mjs`）。
- Produces:
  - `CommandContext.newSession?: () => { ok: boolean; sessionId?: string; message?: string }`
  - `builtin-session.ts`：`clear` 仅保留 `aliases: ['reset']`；独立注册 `new`（`local`、`immediate`、`supportsNonInteractive`，无别名），调用 `context.newSession`；成功文本中文 `已开启新会话` / 英文等效，失败返回 `error`；端口缺失给出明确不可用文本。
  - `runtime.newSession(): { ok: boolean; sessionId?: string; message?: string }`，并注入 CLI 的 `CommandContext.newSession`：
    - `!canSwitchSession()` → `ok:false` 且带原因，不改 ID/历史/写入者，不取消运行中任务。
    - 有持久化与 `writer`：生成新 UUID，调用 `sessionStore.create({ permissionMode })`（或等价新会话创建 API）创建全新转录与写入锁，再切换到新会话（沿用/抽取 `resumeSession` 的切换步骤：`session.adoptIdentity({ id, transcript })`、释放旧 writer、`teamHost.unbindSession`、保持权限模式、清空历史/使用量）；任一步失败→释放新锁/清理未用新转录、旧会话与写入者不变、返回 `ok:false`。
    - 固定身份宿主拒绝切换；无持久化：调用 `Session.resetForNewSession(newId)`，在内存中换新 ID、清消息/用量/缓存并发出让 TUI 刷新的现有事件；返回 `ok:true` 并在消息中说明未保存。
  - `Session.resetForNewSession(id: string): void`：仅在 `state==='idle'`、无未完成回合/待处理问题时执行；复用 `clearHistory()` 的重置规则但换新 ID、不依赖 transcript；`clearHistory()` 原行为不变。
  - `SessionStore.create(options?: { permissionMode?: PermissionMode }): SessionChangeResult`：不读取/复制来源历史，生成新 UUID，写入带 `session_started`（新会话默认标题）与所需 `permission_mode` 的新转录；不写消息/工具步骤；旧会话文件不改动；失败不留下污染旧会话的状态。
- [ ] **Step 1: 写失败测试**
  - `src/core/test/sp013-new-session.test.mjs`：真实 `Session` + 临时 home + 假 Provider 先产生一轮对话；`resetForNewSession(newId)` 后 `id===newId`、`history` 为空、用量/请求计数归零；再次 `submit` 时假 Provider 请求体只含新系统上下文与新用户消息；`clearHistory()` 仍保持同 ID；非 idle 调用不改变状态。允许用 `clearHistory` 的既有刷新事件断言 TUI 可感知。
  - `src/tui/test/sp013-new-session.test.mjs`：
    1. 命令注册：`/new` 调 `context.newSession`、返回成功文本、无 `prompt`；`/clear` 仍调 `session.clearHistory()` 且 ID 不变；旧别名不再清空或新建会话；缺端口时明确错误；中英文文案。
    2. 真实 runtime + 临时 home 持久化（参考 `sp009-session-branches.test.mjs`）：先产生一轮消息；`runtime.newSession()` 成功后 `session.id` 变化；旧会话 `runtime.sessions.resume(oldId)` 恢复原消息；假 Provider 捕获新会话请求体不含旧用户/助手/工具消息；`/sessions` 列表包含旧会话且新会话在产生内容后可见；旧转录文件内容不变；再次 `/new` 得到另一个独立 ID。
    3. 保留/清除：新会话后工作区/权限模式/模型设置/项目指令/技能/MCP/hooks 引用保留（在 runtime 夹具断言可见部分）；会话级 usage、标题、计划/待办等临时状态清零；会话内临时审批记忆清除、持久规则保留。
    4. 忙时拒绝：构造 `session.isBusy` 或排队/运行中 task/agent/plan，`newSession()` 返回 `ok:false` 且 ID/历史/任务不变；注入 store 创建或锁失败，返回 `ok:false`，当前会话可继续 submit、旧转录仍在；新会话创建失败不产生半切换。
    5. 非交互命令结果确定，模型请求数为零。
  - 测试可注入失败点，不 mock `Session.resetForNewSession`/`canSwitchSession` 的断言本身。
- [ ] **Step 2: 运行确认失败**
  Run: `npm run build && node --test src/core/test/sp013-new-session.test.mjs src/tui/test/sp013-new-session.test.mjs`
  Expected: 新断言 FAIL（当前 `new` 仍是 `clear` 别名、无 `newSession`、无新身份）。
- [ ] **Step 3: 实现**
  - `builtin-session.ts`：`clear` 不注册别名；新增 `new` 命令注册；`commands.ts` 帮助分开 `/new` 与 `/clear`；`commands/types.ts` 增 `newSession` 端口；`cli.ts` 注入 `runtime.newSession`。
  - `runtime.ts`：实现 `newSession`；抽取/复用 `resumeSession` 的会话切换步骤避免复制；持久化路径先建新会话/锁再切换，失败回滚并释放资源；内存路径走 `Session.resetForNewSession`；不调用模型、不写消息、不取消其它任务（因前置拒绝）。
  - `core/session.ts`：`resetForNewSession(id)` 复用 `clearHistory` 的重置逻辑并换 ID、置空闲保护；保持 `clearHistory()` 兼容；确保 TUI 收到可见刷新事件（已有 `conversation_cleared` 或明确新事件，需同步渲染测试）。
  - `storage/session-store.ts`：实现 `create`（新 UUID、空转录、会话开始/权限记录），复用现有原子写入/锁/摘要规则；不改 `fork`/`resume`/`rename`/列表兼容；失败不污染旧会话。
  - 同步 `PRODUCT.md` 的命令表只在 Task 12 文档步骤做；本任务不启动版本准备。
- [ ] **Step 4: 复跑通过**
  Run: `npm run build && node --test src/core/test/sp013-new-session.test.mjs src/tui/test/sp013-new-session.test.mjs src/tui/test/sp009-session-branches.test.mjs src/tui/test/sp006-commands-extended.test.mjs src/core/test/session-persistence.test.mjs`
  Expected: 全部通过。
- [ ] **Step 5: 提交**
  ```bash
  git add src/tui/commands/builtin-session.ts src/tui/commands.ts src/tui/commands/types.ts src/tui/runtime.ts src/tui/cli.ts src/core/session.ts src/storage/session-store.ts src/core/test/sp013-new-session.test.mjs src/tui/test/sp013-new-session.test.mjs
  git commit -m "feat: 新增 /new 开启独立会话"
  ```

---

### Task 12: 产品文档同步与总验证收口

**Files:**
- Modify: `PRODUCT.md`（`/computer --auto`、`--dry-run`、`--quick`、`--` 转义、`/doctor computer`、限制与预期未验证项）、`docs/current-status.md`（若用户要求版本记录，本任务不启动发布）、`SP/SP013/computer-execution-modes/STATUS.md`、`SP/SP013/requirements-summary.md`
- 不改：`release-ledger.json`、版本号、发布工作流（版本准备与发布另行授权）。

**Interfaces:**
- Consumes: Task 1–11 实际实现与测试结果；设计 §8 的 AC→TC 映射；仓库文档约定。
- Produces: 用户可见命令/参数/限制/诊断文档；`STATUS.md` 记录实际验证数、通过/失败/跳过、UNVERIFIED 项、环境与恢复条件；不把未跑的真机/live 写成 PASS；不把 est 收益写成实测。

- [ ] **Step 1: 全量受影响回归**
  Run（按仓库实际脚本）：
  - `npm run build`
  - `node --test src/computer/test/efficiency*.test.mjs src/computer/test/task-args.test.mjs src/computer/test/quick*.test.mjs src/computer/test/windows-mcp.test.mjs src/computer/test/config.test.mjs src/computer/test/native-recovery.test.mjs src/computer/test/macos-engine.test.mjs src/core/test/sp013*.test.mjs src/tui/test/sp013*.test.mjs`
  - 按环境执行 `npm test`（或届时配置的合并门禁）与 `npm run spec:check`、`npm run skills:check`；记录真实数量/退出码。环境不允许的真机/live 层单列 UNVERIFIED（恢复条件：具备隔离桌面/授权模型后按 Task 10 运行）。
- [ ] **Step 2: 对照设计检查**
  - 逐条核对 AC-06.1–AC-12.3 与 TC-06-01–TC-12-03：每条至少有实现/测试或明确 UNVERIFIED；确认未新增权限/审批类型、未改默认关闭与预算、新增依赖仅 Zod，未引入新的外部服务、未把被动提示塞进输入区上方；确认 `/new` 与 `/clear` 语义分界、旧会话恢复、忙时拒绝与失败回滚有测试证据。
  - 核对 Task 1–11 的接口名、参数名、返回形状一致（`normalizeObserveAfter`/`normalizeBatchSteps`/`dryRunAllowsTool`/`autoBackgroundAllowsTool`/`toolsFor`/`confirmForeground`/`efficiency`/`computerUsageSummary`/`formatEfficiencyReport`/`createQuickScrollGate`/`summarizeRuns`/`newSession`/`resetForNewSession`/`SessionStore.create`）。
- [ ] **Step 3: 更新文档**
  - 同步 `PRODUCT.md` 对应章节（命令表/使用说明/限制/诊断，含 `/new` 新会话语义与 `/clear` 区别）与 `src/tui/README.md`；在 `STATUS.md` 与 `SP/SP013/requirements-summary.md` 记录实现、测试证据、未验证项、分支与提交范围；若任务仅为文档/计划阶段，不填实现 PASS。
  - 不提交 `artifacts/`、临时截图、用户数据；若直接复用任何 MIT 代码，更新 `THIRD-PARTY-NOTICES.md` 与来源台账后再提交。
- [ ] **Step 4: 收口提交与交接**
  - `git diff --check`、`git status --short` 核对变更范围；按用户授权决定提交/推送/合入（默认不自动合入/推送/发布）。
  - 交付摘要：任务完成清单、真实测试命令/数量/结果、估算与实测的区分、真机/live UNVERIFIED 与恢复条件、可回退点（功能分支/开关默认 normal/自动模式不影响普通回合）。
  ```bash
  git add PRODUCT.md docs/current-status.md SP/SP013/computer-execution-modes/STATUS.md SP/SP013/requirements-summary.md
  git commit -m "docs: 同步 0.13.6 Computer Use 效率优化说明与验收状态"
  ```

---

## 通用效率增量（v0.7）

- [x] G1（06/07）：`src/computer/dsh/` 保留官方 API、许可、来源和哈希，`src/computer/cua-program.ts` 适配 CUA 窗口对象；`scripts/build-assets.mjs` 与制品白名单保证打包。只在 Windows 的已授权宿主 dispatch，不直接使用另一个 Agent 或任意代码执行器。
- [x] G2（06/07）：`src/computer/windows-mcp.ts`、`observation-state.ts` 增加 run、默认回读、查找恢复与图/树独立失效。先验证旧主机拒绝 run、无合并、有效查找后仍失效；再以 `efficiency-host.test.mjs` 覆盖导航、滚动、表单、按控件和图片坐标输入、撤销与失效。
- [x] G3（10）：Core 依据本轮真实工具和平台注入稳定指导，`desktopEfficiency` 和 `desktopEfficiencyResult` 对接单步和序列，脱敏元数据在 `scripts/langfuse/wechat-diagnose.mjs` 投影。检验禁用、预演、受限技能、普通及混合任务、输入值不泄漏。
- [x] G4（11）：`node scripts/eval/computer-general-live.mjs --repeat 5` 验证三类输入和终态。Windows 另用 `BUDINGX_COMPUTER_E2E=1` 单独跑 `efficiency-engine.test.mjs`，不自动开启实体桌面。真实模型需要隔离测试的授权预算和价格上界；没有时保持 UNVERIFIED。

## 复测修复（v0.9，AC-14）

- [x] 14.1–2：以 src/computer/test/efficiency-host.test.mjs 复现当前窗口、回读、坐标与弹窗问题；在 cua-program.ts、windows-mcp.ts 复用现有 CUA 和验证过的目标，只读回读而不重放动作。
- [x] 14.3：以 src/core/test/sp013-computer-mode.test.mjs 和 scripts/langfuse/wechat-diagnose.test.mjs 验证 session.ts 的回合降级、状态分离与脱敏投影。
- [x] 14.4：用 src/exec/test 和 src/core/test/agent-tools.test.mjs 复现等待及查询断点，复用当前 runner 实现短等待、去重、隔离查询，核对 /doctor computer。
- [x] 14.5：仓库根目录执行 npm run build、对应 node --test、隔离 Windows 引擎、通用场景多轮、npm test 和安装 smoke；区分脚本、真实进程与真实模型证据。仅提交并推送原功能分支。真实模型仍需配置授权价格上界，详见[验证记录](../evidence/efficiency-baseline.md)。

## 决策成本（v0.10，AC-15）

- [x] 15.1：用户明确以质量为先，恢复全部 Windows 工具声明，比较实际兼容请求中 tools 的完整序列化内容。session.ts 仅补充窗口与回读判断边界；runtime.ts 不向禁止使用 Skill 的任务提供该目录，保留项目指令。
- [x] 15.2：efficiency-host.test.mjs 覆盖相同/变化帧、重复与改点、跨窗和回合，利用宿主已校验目标和现有会话图片，不额外派发。
- [x] 15.3：用合成 Session 与 Provider 事件覆盖首段时间、兼容回退和取消；接入 /doctor computer 及 Langfuse 脱敏投影，单测禁止泄露。
- [x] 15.4：仓库根目录运行 npm test、隔离窗口、通用场景、脚本自检及安装 smoke；仅推送功能分支，真实模型受预算保护。分层结果与局限见[验证记录](../evidence/efficiency-baseline.md)。

## 档位、窗口与缓存对账（v0.11，AC-16）

- [x] 16.1：先红后绿验证 Session、TUI、两类 Provider 的默认值、手动覆盖、冻结与去参，使用回环 HTTP 和 TTY 比对请求及显示。
- [x] 16.2–3：重放跨窗、失焦、activate 与应用名发现形状；以受限窗口夹具和已授权名称核对选择、权限、脱敏阶段耗时、旧图撤回及无重放。
- [x] 16.4：以 27 条脱敏用量和缺失样本复算单次与整轮命中，验证页脚和诊断展示。
- [x] 16.5：覆盖 UIA 同控件精确匹配、失焦、不可读、密码、截断、换窗、未知结果和禁用回读。坐标点击后输入另测聚焦值与重复派发保护。
- [x] 16.6：对照工具表、旧版清单调用次数、切窗前后实际请求图片计数、合并输入与本地 Langfuse 脱敏字段。
- [x] 交付检查：仓库根目录执行 npm test、隔离引擎、通用脚本、诊断与安装门禁，分开记录模型、窗口及制品验证，只推送原功能分支。见[验收记录](../evidence/efficiency-baseline.md)。

## 会话派生命令去重（AC-17）

- [x] 对照参考仓会话派生语义，先复现菜单重复、旧名仍可执行和帮助冲突，再统一为 `/fork`，保留无参和指定来源的派生行为。
- [x] 交叉比对注册表全部名称和别名、补全、双语帮助和技能入口，验证非交互、交互及会话隔离。见[验证记录](../evidence/efficiency-baseline.md)。

## 内置命令别名收口（AC-18）

- [x] 以注册表、无副作用、双语帮助、补全菜单、管道和无头输入用例验证旧名退出路径与清空风险。
- [x] 保留不同语义的命令；移除五个旧拼写并核对 `/allowed-tools` 打开面板和列出规则，结果见[验证记录](../evidence/efficiency-baseline.md)。

## 清空后恢复隔离（AC-19）

- [x] 修复前用隔离终端复现同进程恢复及重启后上下文回流；先写 6 项失败用例覆盖清空、异常尾行、压缩、写入失败、忙态和延迟 hook。
- [x] 在回合边界同步追加清空标记，复用消息重建入口，区分当前上下文与历史用量。验证写锁、会话身份、派生和人工核对记录。
- [x] 复测 CLI 真实进程与回环请求；另记录本轮用户桌面任务的工具链和结论，不操作真实应用。见[验收记录](../evidence/efficiency-baseline.md)。

## 桌面完成与恢复（AC-20）

- [x] 先重放待发误报、失败回读和窗口切换，再验证只读恢复、守卫及无重复派发。
- [x] 对照实际工具契约，分别验证可见目标、连续操作、未核验文案与可信状态变更。
- [x] 跑定向测试、隔离 Windows、脚本任务、脱敏回查及全量回归，记录验证范围。

## 实际实施与验证入口

- Task 3–7 共用 `src/computer/windows-mcp.ts`、`src/computer/observation-state.ts` 与 `src/computer/test/efficiency-host.test.mjs`。紧凑回读复用随包引擎的增量游标；运行时不新增独立观察引擎。Auto 串行批次锁定后台目标，只有合格的 Windows RuntimeId 能写入，事件竞争、截断、未确认和回读工具不可用时安全停止。
- Task 4 的后台输入由 `src/tui/computer-mcp.ts` 与随包 Windows 引擎完成。复用已有 `Set-NativeEditText`，新增可写性、旧值与读回校验；不引入官方 Harness 的 SDK、权限或 PTC。 `src/computer/test/efficiency-engine.test.mjs` 的隔离窗口验证了单次写入和整套宿主批次。早期 ValuePattern 派发即使偶尔通过仍出现焦点变化和不确定回执，未沿用。
- Task 2/3 同时隔离显式模式的执行型 hooks，并保留普通回合；Task 8 使用 `armQuickScroll` / `quickScroll` 原生事件交接及 TUI 既有确认。Task 9 基于相同会话与回合合并摘要，记录实际四段耗时，不填造缺失阶段。
- Task 10 使用 `summarizeRuns(runs, { expected, baseline, candidate })`；评测 CLI、预期样本与配对格式见 `src/computer/test/efficiency-eval.test.mjs`。Task 11 的实现用 `Session.resetForNewSession(id, transcript?)` 和 `SessionStore.create(options, activate?)` 原子切换。
- 前面各步骤保留原任务分解和红绿判据；实际测试文件、命令、运行数量与环境边界以 [验证记录](../evidence/efficiency-baseline.md) 为准。未运行真实模型或实体焦点交接，不作为本地 E2E 的等价证据。

**计划自审**
- 需求覆盖：§8 的 19 条子 AC 与 19 个 TC 都至少映射到 Task 1–12；Task 10 覆盖 AC-11 三层证据；Task 11 覆盖 AC-12 新会话；Task 12 收口。
- 类型/接口一致：`ComputerMode`、`ObserveAfter`、`BatchStep`、`EfficiencyCounters`、`ParsedComputerCommand`、`ComputerQuickRequest`、`QuickScrollGate`、`EfficiencyRun` 在各任务 Consumes/Produces 中同名；实现时如改名需同步设计与测试。
- 步骤可执行性：每任务先写失败测试、确认失败、实现、复跑、提交；真机/live 缺环境时标 UNVERIFIED，不伪造 PASS。
- 风险写入：计划注明的 6 个 Review Focus 每个都有落点测试（Task 6/5/4/7/8+9/11）。

## 会话复核（AC-21）

- [x] 用真实临时工作区复现恢复、回退、写失败、外改与统计串账，对照新建和派生隔离。
- [x] 保存回合映射和私有快照，重放边界，校验权限和整组指纹，再测跨进程和旧记录。
- [x] 验证请求增量与完整表面压力、命令发现和输出，跑全量与隔离回环，更新说明书。

## 模型入口与文档（AC-22，仓库根目录，0.13.6_base）

- [x] T22.1 用 `npm run build` 和 `node --test src/tui/test/sp006-command-registry.test.mjs src/tui/test/sp0054-command-menu.test.mjs src/tui/test/cli.test.mjs` 验证移除前注册表、伪终端、管道及帮助仍能命中旧入口。
- [x] T22.2 按 T22.1 的断言清理 `src/tui/commands/builtin-config.ts`、`commands.ts`、`app.tsx`、`render/completion.ts`、`cli.ts` 和 `headless.ts`。用面板选择和回环 HTTP 覆盖原有档案、重启、会话与密钥隔离用例，重新构建并复测。
- [x] T22.3 对照注册表、包脚本、存储和发布证据同步 `PRODUCT.md`、两份 README、项目导航及现行指南。核对命令覆盖与链接，运行 `npm test`，在 STATUS 和迭代索引留证。

## 桌面结果反馈（AC-23）

### AC-24 追加验收

- [x] 根目录。先在 `src/core/test/sp013-computer-mode.test.mjs`、`src/computer/test/efficiency-host.test.mjs` 与 TUI 伪终端复现最终派发后误判。调整 `src/core/desktop-result.ts`、`src/core/session.ts` 和 `src/computer/efficiency-report.ts`，消费宿主派发状态与最新观察，输出统一终态及原因。测试成功、失败、过期观察、历史同名文件、只读追问、禁止重复发送。运行 `node --test src/core/test/sp013-computer-mode.test.mjs src/tui/test/sp013-*.test.mjs src/computer/test/efficiency-host.test.mjs` 及全量门禁。

- [x] 对照截图，先复现模型给出观察但最终缺少反馈。检查 `src/core/desktop-result.ts`、`src/core/session.ts` 的结果校验和输出。用 `node --test src/core/test/sp013-computer-mode.test.mjs src/tui/test/sp013-computer-modes.test.mjs` 验证事实、回执、只读追问和失败路径。
