# SP013 · Computer Use 实施计划

版本 v0.4｜2026-12-11｜设计：[design.zh.md](design.zh.md)｜分支 `feature/SP013/0.13.2-computer-reliability`｜基线 master `d5c9666`

## 0.13.2 修复执行计划（优先于以下历史计划）

- R1 / AC-R01：`src/core/session.ts` 保存有界私有目标/最终答复，识别相邻短续接，换话题及会话边界清理。先运行 `src/core/test/sp013-computer-continuation.test.mjs` 确认原目标丢失，再修复；公开历史、转录、hook 和 trace 不泄露桌面数据。
- R2 / AC-R02：新增 `src/computer/windows-mcp.ts` 与 Python scope shim，复用现有 stdio MCP client、上游工具 schema 和 text/image；`mcp-runtime.ts` 负责固定版本、隔离依赖准备。将 `src/tui/runtime.ts` 默认产品接线切换为 MCP；不影响内部旧驱动 fixture。先协议 RED/GREEN，再真实依赖启动、临时窗口与真实模型任务。禁止用户应用。
- R3 / AC-R03：preflight 失败接入既有同参数/同码熔断；缺 text、拒绝、超时和取消的测试分别覆盖。Session 支持桌面工具动态准备并仅暴露 computerTaskOnly 工具，冻结回合工具集合；初始化失败不泄露到普通回合。
- R4 / AC-R04：`src/tui/render/reducer.ts` 过滤 prefix notice，`sp013-cache-notice.test.mjs` 验证真实 Ink 帧与缓存统计。与 R1/R2 独立，可并行。
- R5 / AC-R05：`config.ts` 增量字段 applicationPermissions、原子写且保留未知字段；`permissions.ts`/`tools.ts` 提供完整 app 开关；面板只展示 app switch。覆盖配置/CLI/进程重启、不同路径同名拒绝、撤权、总开关不清选择、旧字段不提权。与 R2 新模块通过权限 controller 接口组合。
- R6：更新 PRODUCT、三个原功能 STATUS、迭代索引和发布文档，记录本轮精确检查数量、耗时及限制。通过自审与 `npm run merge:gate` 后按长期委托集成；版本准备/制品 dry-run 验证，实际 npm 发布由维护者执行。

自审范围：用户 2026-12-11 的三项修复及后续明确决策。R2/R5 实质更新旧选型与权限模型，已同步设计 v0.4；测试只用临时数据，不把依赖或单层测试成功写成完整桌面验收。

## 0. 约束

- 工作目录：仓库根 `D:/extra_project/budingx-next`。
- 不新增 npm 运行时依赖；helper 用 Windows 自带 PowerShell 5.1 + .NET Framework。
- 所有改动在 `feature/SP013/computer-use`；不碰 master（master 被另一 worktree 占用，不切换）。
- 每完成一个任务本地提交（中文说明），不提交产物/日志/截图。
- 真实 Windows 证据与真实模型证据分开记录；未执行记 UNVERIFIED。

## 1. 任务表

| ID | 任务 | AC | 文件（拟新增/修改） | Consumes | Produces | 验证 |
| --- | --- | --- | --- | --- | --- | --- |
| T1 | 模块边界 + 构建资源 + 配置骨架 | AC-CP-01/08 | `scripts/checks/module-boundaries.mjs`、`scripts/build-assets.mjs`、根 `package.json` build、`src/computer/config.ts`、`src/computer/errors.ts` | 现有边界脚本、`~/.budingx` paths | 边界规则、dist 资源复制、config schema、错误码 | `npm run test:checks`、config 单测 |
| T2 | helper 骨架与协议 | AC-CP-01、AC-SA-01、AC-CP-05 的停止链路 | `src/computer/helper/`、`src/computer/driver.ts`、`src/computer/windows-driver.ts`、`src/computer/host.ts` | PowerShell 路径、浏览器 host 生命周期模式 | 启动/心跳/超时/重启、`displays`、`screenshot`、NDJSON | 协议单测、隔离测试窗口截图、UIA 阻塞时独立急停、pack 内加载 helper。已注入键鼠的释放在 T4/T5 验证 |
| T3 | UIA 快照与坐标 | AC-SA-02/03/08/09 | `windows-helper.ps1`（UIA 遍历）、`src/computer/geometry.ts`、`src/computer/tools.ts`（snapshot/click 分派） | UIA COM | label 代次、绑定捕获矩形与帧代次、目标命中复核、物理像素换算 | 单测（fixture 树 + 换算矩阵）+ 真机 |
| T4 | 动作集 | AC-SA-04/05/06/07/11/13 | `src/computer/tools.ts`、`windows-helper.ps1`（SendInput/UIA Pattern） | T2/T3 | click/type/key/scroll/drag/activate/launch/assert | 后置断言及丢证据即暂停；真机（记事本中文、计算器、资源管理器）+ 单测 |
| T5 | 授权、撤销、急停、审计 | AC-CP-02/03/04/05/06/07/08/09/10、AC-SA-12 | `src/computer/`、`src/tui/computer-permissions-panel.tsx`、`src/tui/runtime.ts`、`src/core/session.ts` | 现有 `PermissionPolicy`、审批卡、Windows 开始菜单与窗口枚举 | `/computer-permissions` 默认关闭、应用与窗口清单、窗口观察与输入、`/computer`、stop、脱敏日志 | 关闭时零枚举、目标身份复核、仅观察与独立输入、高影响确认、撤销、旧配置、转录和追踪 |
| T6 | 高影响确认与密码字段 | AC-DR-05/06、AC-SA-10 | `src/computer/risk.ts`、`windows-helper.ps1`（IsPassword/遮罩）、`src/tui/commands/computer.ts` | T4/T5 | 分类器、遮罩、二次确认 | 真机负向 + 单测 |
| T7 | Journal、幂等、恢复 | AC-DR-01/04/07/08/09 | `src/computer/journal.ts`、`src/computer/session.ts`、`src/computer/windows-driver.ts` | T2/T5 | 动作日志、unknown 状态、helper 重启 | 已生效后丢回执、重启复核、零重复提交 |
| T8 | Windows 屏幕提示、TUI 运行指示与诊断 | AC-DR-02/03/10 | `src/computer/helper/`、`src/tui/app.tsx`、`src/tui/commands/computer.ts`、`src/tui/diagnostics/*` | T2/T5/T7 | 渐变边框、顶部单行状态条、Esc 和点击独立停止、TUI 状态区、暂停和失败摘要 | 真机核对双屏与混合 DPI、暂停/结束时边框变化、不激活或打开终端面板、不抢焦点及 UIA 挂起时急停 |
| T9 | 单元/fixture/真机 e2e | 全部 | `src/computer/test/*`、`test/fixtures/*`、opt-in e2e | T1–T8 | 测试套件与证据 | `node --test src/computer/test/*.test.mjs`、e2e |
| T10 | 30 条任务集与效果门槛 | AC-CU-PERF/DETECT/SPEED/SAFE | `scripts/eval/computer-use.mjs`、`src/computer/test/tasks/*.json` | T9、真实模型 | 30 条任务、10 次故障注入、runner、逐条结果 | 真机 `BUDINGX_COMPUTER_E2E=1` + 真实模型 |
| T11 | 测试收口与自审更新 | 全部 | `SP/SP013/test-report.md`、设计 §14、STATUS | T9/T10 | AC 证据表、UNVERIFIED 清单 | 人工核对 + 命令回执 |
| T12 | 交付、门禁、合入 master、推送 | 交付 | `SP/SP013/*`、`docs/*`、`PRODUCT.md`、路线图状态 | T11 | 交付记录、`npm run merge:gate` GREEN、merge + push | `npm run merge:gate`、`git log`/远端 SHA |

## 2. 顺序与依赖

T1 → T2 → T3 → T4 → T5 → T6 → T7 → T8 → T9 → T10 → T11 → T12。T2–T4 仅限显式选定的测试窗口和合成 fixture，产品入口待 T5/T6 授权与强制确认接入后才开放。T5 可与 T3/T4 部分并行，但 T9 前必须全部完成。T10 依赖真实模型配置；不可用时记 UNVERIFIED 并写明恢复条件，不降低门槛。

## 3. 关键实现决定

1. **helper 资源**：`src/computer/helper/windows-helper.ps1` 在 `npm run build` 时复制到 `src/tui/dist/computer/helper/`；运行时按 `import.meta.url` 解析；文件哈希写日志，便于诊断。`npm pack` 白名单保持不变（`dist/` 已含）。
2. **动作授权**。T5 绑定 owner、窗口身份和观察/输入能力。前置授权在面板操作。完全权限与窗口授权同时成立时直接执行，派发前重验目标、权限和代次。用指定 Codex 窗口补测真实模型经 `/computer` 单回合发送一次测试消息，记录各步实际耗时。
3. **控制通道**。T2 建立分进程的控制循环和工作循环。挂起 UIA 时验证封闭派发、取消在途/排队请求和停止回执的次序与耗时。T4/T5 接入键鼠注入和释放后再验证拖拽中断与物理接管。
4. **定位与重试**。T3 使用设计 §6.3 的帧矩形换算。T4/T7 在每次副作用后验证状态；证据缺失即记 unknown 并暂停，按 §8 只读复核及决定是否可安全重试。
5. **证据与留存**。T5/T9 检查截图长边 1568 和 Base64 长度上限、无视觉模型、普通会话转录与全部追踪出口。用唯一标记和图片校验七天清理及重启后的重新授权。
6. **评测**。T10 锁定 §10 的 20 个单应用、5 个双应用、5 个安全负向任务，另跑 10 次故障注入。正向任务使用 Computer，验收器独立读取产物，按初试、累计、耗时和故障记录复算。

## 4. 验证命令（预期）

以下为 PowerShell 验证命令。T10 当前探针使用专用 E2E 模型配置，输出按实际请求记账。完整 30 项与 10 次故障注入仍须使用冻结的任务、初始夹具和独立断言。

```powershell
npm run test:checks            # 模块边界
npm run build                  # tsc + 资源复制
node --test src/computer/test/*.test.mjs
$env:BUDINGX_COMPUTER_E2E='1'
node --test src/computer/test/e2e/*.test.mjs
node --env-file=.env.e2e.local scripts/eval/computer-use.mjs --live --vision-fixture
npm run merge:gate             # 交付前
```

故障注入与本地表单评测入口分别为 `scripts/eval/computer-use-faults.mjs` 和 `scripts/eval/computer-use-forms.mjs`。本批次固定用例、执行结果及恢复条件见 [T10 逐项 STATUS](../effect-evaluation/STATUS.md)。

真实 Windows 与真实模型的实际命令、cwd、数量、结果写入 `SP/SP013/test-report.md`；零测试/全 skip 不得记 PASS。

## 5. 风险与回退

- helper 起不来：`BUDINGX_COMPUTER_009`，`/computer status` 给诊断；不装配工具时产品其余功能不变。
- 双屏/DPI 环境不可用：相关 AC 记 UNVERIFIED，写明恢复条件（真实双屏机器）。
- 真实模型不可用：AC-CU-* 记 UNVERIFIED；不用 mock 冒充。
- 范围蔓延：后台/多 agent/长流程一律拒绝，留待 SP015 之后另立。

## 6. 批准与自审

用户要求直接按 SDD 继续实施，端到端验收只在可丢弃的应用或测试数据中执行。设计自审见 §14，执行状态及证据见[验收报告](../test-report.md)。
