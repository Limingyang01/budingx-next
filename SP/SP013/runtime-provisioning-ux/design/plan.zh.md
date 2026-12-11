# 实施计划 v1：Computer Use 运行时预装与进度可见（0.13.3）

沿用 [design.zh.md](design.zh.md) v1 自审批准。分支：`feature/SP013/0.13.3-provisioning-progress`（自 master `86e4187`）。cwd 均为仓库根 `D:\extra_project\budingx-next`。

Goal：供给前移 + 进度可见 + 能力门控 + 回合准备态（AC-PV-01…10）。
Architecture：computer/provisioning 状态机为单一事实源；mcp-runtime 发结构化阶段；permissions/windows-mcp/session/TUI 消费事件与 ready 门。
Global Constraints：不改上游引擎与安装脚本内容；不伪造百分比；`enabled` 意图语义不变；无新依赖；ESM/2 空格/无分号；提交说明中文。
Review Focus：状态机 generation/退订/信号语义；ready 门不破坏 headless/serve 兼容；notice 集合收起行为。

## 任务

### T1 供给状态机（AC-PV-01/04/07/08/09）
- Create `src/computer/provisioning.ts`；Create `src/computer/test/provisioning.test.mjs`。
- Consumes：ensureWindowsMcpRuntime（注入 fake ensure 做单测）；Produces：ProvisioningController 契约（设计 §3.1）。
- RED：fake ensure 延迟 resolve/reject；断言 start 幂等、事件序列、ensureReady 等待/失败 throw、cancel 回 idle、turn signal abort 不取消供给、failed 后 start 重试。
- 验证：`npm run build && node --test src/computer/test/provisioning.test.mjs`。

### T2 mcp-runtime 阶段事件（AC-PV-09）
- Modify `src/computer/mcp-runtime.ts`（onPhase + RUNTIME_PHASES）；Modify `src/computer/test/mcp-runtime.test.mjs`。
- RED：注入 execute/download 的既有 harness 断言 onPhase 序列单调、7 步覆盖、跳过阶段补 done、快路径无阶段。
- 验证：同 T1 命令换 mcp-runtime.test.mjs。

### T3 权限触发与能力门控（AC-PV-01/03/04/06/07/10）
- Modify `src/computer/permissions.ts`、`src/computer/tools.ts`、`src/computer/windows-mcp.ts`；Modify `src/computer/test/windows-mcp.test.mjs`、`src/computer/test/application-permissions.test.mjs`。
- RED：setEnabled(true) 触发 start 且立即返回；supported/prepare 在 provisioning 中拒绝或等待；failed 时 prepare 明确错误；无 provisioning 注入视为 ready（兼容）。
- 验证：`node --test src/computer/test/windows-mcp.test.mjs src/computer/test/application-permissions.test.mjs src/computer/test/permissions-panel.test.mjs`。

### T4 回合准备态（AC-PV-05/08/10）
- Modify `src/core/events.ts`、`src/core/session.ts`；Create `src/core/test/sp0133-preparing-state.test.mjs`。
- RED：fake prepareComputerTools 挂起 + report；断言 state=preparing、notice code、成功后 requesting、失败 finalize 带原因、Esc 取消回合不取消供给。
- 验证：`node --test src/core/test/sp0133-preparing-state.test.mjs`。

### T5 TUI 装配与 connector（AC-PV-01/03/05/06）
- Modify `src/tui/computer-mcp.ts`、`src/tui/runtime.ts`；Modify `src/tui/test/runtime.test.mjs`。
- RED：fake provisioning 注入；断言启动续供给、capability.enabled 门控、prepareComputerTools 转发进度、connector 不再自行 ensure。
- 验证：`node --test src/tui/test/runtime.test.mjs`。

### T6 面板进度 UI 与状态文案（AC-PV-02/03/04）
- Modify `src/tui/computer-permissions-panel.tsx`、`src/tui/app.tsx`、`src/tui/render/reducer.ts`；Create `src/tui/test/sp0133-provisioning-ui.test.mjs`（tty helper，仿 sp013-computer-permissions-ui.test.mjs）。
- RED：fake controller 发 provisioning 事件；断言进度条 n/7、loading 态、警示文案、Space 忽略、failed 黄字 + r 重试、ready 后 ON/清单；preparing 状态文案。
- 验证：`node --test src/tui/test/sp0133-provisioning-ui.test.mjs src/tui/test/sp013-computer-permissions-ui.test.mjs src/tui/test/sp0054-status-wording.test.mjs`。

### T7 回归与 live 取证（AC-PV-10 + live）
- `npm run test:unit`（全量）、`npm run test:checks`。
- live：真实 `ensureWindowsMcpRuntime` 完成本机供给（Python 已缓存）+ 真实 MCP handshake（复用 SP013 handshake 脚本模式，artifacts 留证）；真实 /computer 桌面回合视凭据执行，未执行记 UNVERIFIED。

### T8 交付与发布准备
- 更新 PRODUCT.md、docs/current-status.md、SP013 requirements-summary、STATUS/test-report；`npm run merge:gate`；合入 master + 推送（委托内）。
- `npm run version:prepare -- patch --iteration SP013` → 0.13.3；版本文档同步；`npm ci --ignore-scripts --no-audit --no-fund` + `npm run publish -- --dry-run --expected-version 0.13.3 --tag latest`；提交推送；交接发布参数（用户手动触发）。

## 测试收口映射

| AC | 单元 | 功能/e2e | live |
| --- | --- | --- | --- |
| 01 | T1、T3 | T5 | T7 |
| 02 | — | T6 | — |
| 03 | T3 | T5、T6 | T7 |
| 04 | T1、T3 | T6 | — |
| 05 | T4 | T5、T6 | T7（可选） |
| 06 | T3 | T5 | — |
| 07 | T1、T3 | — | — |
| 08 | T4 | — | — |
| 09 | T1、T2 | — | — |
| 10 | T3、T4 | T7 全量 | — |
