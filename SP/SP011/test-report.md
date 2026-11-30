# SP011 · 多代理团队验证报告

状态：UNVERIFIED（AC 尚未取证，实施进行中）｜更新：2026-11-30｜基线：master `0d567af`｜分支：`feature/SP011/multi-agent-team`

## 1. 已执行检查

| 层 | 命令（cwd = 仓库根） | 结果 | 证据 |
| --- | --- | --- | --- |
| 团队层单元/跨进程 | `npm run build` + `node --test src/team/test/*.test.mjs` | 45/45 通过 | `team-store`（13）、`team-tasks`（11）、`team-mailbox`（7）、`team-tools`（7）、`team-supervisor`（7） |
| AgentRegistry 成员扩展 | `node --test src/core/test/agent-runtime-options.test.mjs` | 6/6 通过 | 宿主工具表/环境/策略/审批覆盖、档位上限、协调器工具不继承 |
| 成员/审查工作树 | `node --test src/team/test/team-worktree.test.mjs` | 7/7 通过（真实 git） | 独立路径/分支、脏主工作区保持、冲突不覆盖、detached 审查检出与提交校验 |
| 合并与回收 | `node --test src/team/test/team-integration.test.mjs` | 7/7 通过（真实 git） | 合并预览/执行、未核验/脏区/冲突拒绝、核验后提交变化拒绝、成员/审查树上残留与授权、只删目标 |
| TUI `/team` 命令 | `node --test src/tui/test/sp011-team-command.test.mjs` | 7/7 通过 | 列表/状态（依赖/负责人/租约）、合并与回收确认、拒绝不执行、授权 id、命令注册 |
| 运行时团队端口 | `node --test src/tui/test/sp011-team-runtime.test.mjs` | 2/2 通过 | 数据根共享、团队端口读取/关闭/删除、lead 工具注册 |
| 三成员确定性端到端 | `node scripts/team/e2e-three-members.mjs --run-id sp011-e2e-check` | PASS：2 任务核验、2 次真实 `node --test` 审查、2 次合并 | 真实 Git 工作树 + 监督器；依赖阻断后消息唤醒；主工作区忽略文件保留；`artifacts/quality-runs/SP011/e2e/` |
| 全量单测 | `npm run test:unit` | 1517 项 / 1516 通过 / 0 失败 / 1 跳过（POSIX 专属） | 构建 + `src/*/test` 与 host transport；耗时约 206 s |
| 模块边界 | `npm run test:checks` | 通过 | 新增 `team` 层规则与反向依赖禁止 |
| 规格自洽 | `npm run spec:check` | OK | 路线图、能力清单、任务清单自洽 |

团队层用例使用真实临时数据根、真实文件锁与真实子进程；时间通过注入时钟推进，不用 mock 替代被锁/被写的契约。测试文件：`src/team/test/team-store.test.mjs`、`team-tasks.test.mjs`、`team-mailbox.test.mjs`、`team-tools.test.mjs`；辅助进程：`src/team/test/support/lock-holder.mjs`、`create-team.mjs`。

## 2. 变异校验（一次即绿用例的有效性）

对构建产物逐个注入单项缺陷，确认对应用例转红后再恢复并复跑全绿。T8 的「未核验」与「残留缺授权」单点变异未转红，因为任务状态检查与 SP009 `exitWorktree` 各自独立拦截（纵深防御），测试仍验证最终行为：

| 注入缺陷 | 目标用例 | 观察 |
| --- | --- | --- |
| 关闭团队 revision CAS | T1-4 | 失败 |
| 陈旧锁不再接管 | T1-9 | 失败（`TEAM_BUSY`） |
| 依赖 blocked 恒定放行 | T2-3 | 失败 |
| 关闭租约 leaseId 校验 | T3-3 | 失败 |
| 关闭游标单调 | T5-2 | 失败 |
| 关闭 lead 审计限制 | T5-5 | 失败 |
| 关闭成员并发上限 | T6-6 | 失败 |
| 关闭心跳续租 | T6-7 | 失败 |
| 关闭核验后源提交一致性检查 | T8-7 | 失败 |
| 移除「不能核验自己」 | T4-4 | 失败 |

## 3. 真实 Provider 三成员（UNVERIFIED）

`node scripts/team/live-three-members.mjs --env <外部 .env.e2e.local> --run-id <id>` 已实现（真实模型、独立工作树、reviewer detached 审查、宿主合并）。本轮**未执行**：需要真实凭据与请求/费用预算。恢复条件：提供外部 env 文件与额度后运行并回填证据；在此之前 AC-TEAM-LIFE-01 及真实模型部分不得记 PASS。

## 4. AC 状态

10 条 AC 全部 UNVERIFIED（无真实三成员运行与 TUI 证据）：AC-TEAM-LIFE-01～02、AC-TEAM-TASK-01～03、AC-TEAM-MSG-01～02、AC-TEAM-WT-01～03。计划映射见[实施计划](design/plan.zh.md#测试收口映射)。

## 5. 未验证与下一步

- T6 生命周期/成员派发/审批桥与 AgentRegistry 扩展；T7 成员与审查工作树；T8 合并与回收授权；T9 TUI 团队面板与通知；T10 三成员端到端与真实 Provider；T11 收口。
- 真实 Provider 三成员、TUI Ink 交互、真实 Git 工作树、崩溃重启与跨进程 kill 接管均未取证，不得据现有团队层用例宣称 AC 通过。
