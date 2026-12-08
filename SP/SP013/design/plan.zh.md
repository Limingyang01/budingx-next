# SP013 · Computer Use 实施计划

版本 v0.1（实施依据）｜2026-12-08｜设计：[design.zh.md](design.zh.md)｜分支 `feature/SP013/computer-use`｜基线 master `41bbd47`

## 0. 约束

- 工作目录：仓库根 `D:/extra_project/budingx-next`。
- 不新增 npm 运行时依赖；helper 用 Windows 自带 PowerShell 5.1 + .NET Framework。
- 所有改动在 `feature/SP013/computer-use`；不碰 master（master 被另一 worktree 占用，不切换）。
- 每完成一个任务本地提交（中文说明），不提交产物/日志/截图。
- 真实 Windows 证据与真实模型证据分开记录；未执行记 UNVERIFIED。

## 1. 任务表

| ID | 任务 | AC | 文件（拟新增/修改） | Consumes | Produces | 验证 |
| --- | --- | --- | --- | --- | --- | --- |
| T1 | 模块边界 + 构建资源 + 配置骨架 | AC-CP-01/08 | `scripts/checks/module-boundaries.mjs`、`scripts/build-assets.mjs`、`src/tui/package.json` build、`src/computer/config.ts`、`src/computer/errors.ts` | 现有边界脚本、`~/.budingx` paths | 边界规则、dist 资源复制、config schema、错误码 | `npm run test:checks`、config 单测 |
| T2 | helper 骨架与协议 | AC-CP-01、AC-SA-01 | `scripts/computer/windows-helper.ps1`、`src/computer/driver.ts`、`src/computer/windows-driver.ts`、`src/computer/host.ts` | PowerShell 路径、浏览器 host 生命周期模式 | 启动/心跳/超时/重启、`displays`、`screenshot`、NDJSON | driver 协议单测 + 真机截图 |
| T3 | UIA 快照与坐标 | AC-SA-02/03/08/09 | `windows-helper.ps1`（UIA 遍历）、`src/computer/geometry.ts`、`src/computer/tools.ts`（snapshot/click 分派） | UIA COM | label 代次、裁剪、DPI/负坐标换算 | 单测（fixture 树 + 换算矩阵）+ 真机 |
| T4 | 动作集 | AC-SA-04/05/06/07/11/13 | `src/computer/tools.ts`、`windows-helper.ps1`（SendInput/UIA Pattern） | T2/T3 | click/type/key/scroll/drag/activate/launch/assert | 真机（记事本中文、计算器、资源管理器）+ 单测 |
| T5 | 授权、撤销、急停、审计 | AC-CP-02/03/04/05/06/07/09/10 | `src/computer/session.ts`、`src/computer/risk.ts`、`src/tui/commands/computer.ts`、`src/tui/runtime.ts` | 现有 `PermissionPolicy`、审批卡 | 应用授权、`/computer` 命令、stop、脱敏日志 | 真机审批流 + 单测（policy/redaction） |
| T6 | 高影响确认与密码字段 | AC-DR-05/06、AC-SA-10 | `src/computer/risk.ts`、`windows-helper.ps1`（IsPassword/遮罩）、`src/tui/commands/computer.ts` | T4/T5 | 分类器、遮罩、二次确认 | 真机负向 + 单测 |
| T7 | Journal、幂等、恢复 | AC-DR-01/04/07/08/09 | `src/computer/journal.ts`、`src/computer/session.ts`、`src/computer/windows-driver.ts` | T2/T5 | 动作日志、unknown 状态、helper 重启 | 单测 + 真机 kill/重启 |
| T8 | 运行指示与诊断 | AC-DR-02/03/10 | `src/tui/app.tsx`、`src/tui/commands/computer.ts`、`src/tui/diagnostics/*` | T5/T7 | 状态区、暂停提示、失败摘要 | 真机 TUI |
| T9 | 单元/fixture/真机 e2e | 全部 | `src/computer/test/*`、`test/fixtures/*`、opt-in e2e | T1–T8 | 测试套件与证据 | `node --test src/computer/test/*.test.mjs`、e2e |
| T10 | 30 条任务集与效果门槛 | AC-CU-PERF/DETECT/SPEED/SAFE | `scripts/eval/computer-use.mjs`、`src/computer/test/tasks/*.json` | T9、真实模型 | 30 条任务、runner、结果摘要 | 真机 `BUDINGX_COMPUTER_E2E=1` + 真实模型 |
| T11 | 测试收口与自审更新 | 全部 | `SP/SP013/test-report.md`、设计 §14、STATUS | T9/T10 | AC 证据表、UNVERIFIED 清单 | 人工核对 + 命令回执 |
| T12 | 交付、门禁、合入 master、推送 | 交付 | `SP/SP013/*`、`docs/*`、`PRODUCT.md`、路线图状态 | T11 | 交付记录、`npm run merge:gate` GREEN、merge + push | `npm run merge:gate`、`git log`/远端 SHA |

## 2. 顺序与依赖

T1 → T2 → T3 → T4 → T5 → T6 → T7 → T8 → T9 → T10 → T11 → T12。T5 可与 T3/T4 部分并行，但 T9 前必须全部完成。T10 依赖真实模型配置；不可用时记 UNVERIFIED 并写明恢复条件，不降低门槛。

## 3. 关键实现决定

1. **helper 资源**：`scripts/computer/windows-helper.ps1` 在 `npm run build` 时复制到 `src/tui/dist/computer/helper/`；运行时按 `import.meta.url` 解析；文件哈希写日志，便于诊断。`npm pack` 白名单保持不变（`dist/` 已含）。
2. **单工具多动作**：`Computer` 的 `action` 枚举；`preflight` 做平台/权限档位/禁止目标检查；`capability: 'execute'`；`requiresApproval` 仅首授权与高影响；`mandatoryApproval` 高影响/密码。
3. **会话级授权**：`ComputerSession` 内存保存 `grantedApps`；"始终允许"写 config（默认关闭）；`/computer revoke` 清内存与（可选）持久项。
4. **停止优先**：`AbortSignal` → stop → ack ≤1s → 释放键鼠；超时直接杀 helper 进程树。停止后所有未完成动作标 `unknown`。
5. **动作后取证**：默认每次副作用动作后截图；模型可显式 `assert`；截图失败不阻断动作，但结果标注 `evidence: missing`。
6. **不做逐调用审批**：CU 任务 20–50 步，逐调用审批不可用；通过"应用授权 + 高影响强制审批 + 急停 + 审计"达到安全目标。屏幕文本不授权。

## 4. 验证命令（预期）

```bash
npm run test:checks            # 模块边界
npm run build                  # tsc + 资源复制
node --test src/computer/test/*.test.mjs
BUDINGX_COMPUTER_E2E=1 node --test src/computer/test/e2e/*.test.mjs
node scripts/eval/computer-use.mjs --model <profile> --tasks 20
npm run merge:gate             # 交付前
```

真实 Windows 与真实模型的实际命令、cwd、数量、结果写入 `SP/SP013/test-report.md`；零测试/全 skip 不得记 PASS。

## 5. 风险与回退

- helper 起不来：`BUDINGX_COMPUTER_009`，`/computer status` 给诊断；不装配工具时产品其余功能不变。
- 双屏/DPI 环境不可用：相关 AC 记 UNVERIFIED，写明恢复条件（真实双屏机器）。
- 真实模型不可用：AC-CU-* 记 UNVERIFIED；不用 mock 冒充。
- 范围蔓延：后台/多 agent/长流程一律拒绝，留待 SP015 之后另立。

## 6. 批准与自审

设计 v0.1 自审通过（2026-12-08，见设计 §14）；本计划直接沿用，不再请求人工批准。实施中若实质改变范围/AC/架构，更新设计与本计划并记录。
