# SP011 · 多代理团队

状态：ACCEPTED（10/10 AC PASS；已合入 master `23d87be` 并推送；0.11.2 已公开发布）｜更新：2026-12-02｜输入基线：master `0d567af`（0.10.1；SP010 已完成并合入）。整轮规划见[路线图](../../docs/iteration-plan.md#迭代总表)及[高级能力计划](../../docs/advanced-capabilities-plan.md#sp011--多代理团队)。

## 本轮目标与边界

- 目标：至少三成员真实并行，团队共享任务可唯一认领、可交接、依赖可阻断，成员在独立工作树互不污染，审查后按授权整合，崩溃与重启后可核对且无孤儿执行。
- 不包含：浏览器、Computer Use、定时调度与全能力制品打包（属 SP012–SP016）；通用后台任务操作与单会话 Worktree 闭环（属 [SP009 0.9.2](../SP009/tui-gap-optimizations/requirements.md)）；远程/IM（已移出 r8）。
- 输入基线：master `0d567af`（含 SP010 全部提交；用户 2026-11-30 确认完成）；SP009 0.9.2 已合入并发布（`74c5156`）。
- 依赖与启动条件：SP009 0.9.2 的通用任务与 Worktree 已可用；SP010 已完成并合入 master，起点门解除，T0 核对通过，T1 起进入实施。
- 计划/批准身份：范围 USER_CONFIRMED（高级能力计划；2026-11-24 补排；2026-11-30 开轮指令）；AC 细化与设计为 MODEL_PROPOSED。设计为 Agent 自审对象（2026-11-17 委托），v1.0 自审通过；设计与计划 v1.0 自审通过；T0 后进入实施。

## 需求索引

| 功能目录 | 来源 / 身份 | 交付范围 | 阶段 | 需求与状态 | 验证 |
| --- | --- | --- | --- | --- | --- |
| team-lifecycle | 高级能力计划 SP011、2026-11-24 补排、2026-11-30 开轮。AC 细化 MODEL_PROPOSED | 团队创建/关闭、角色、成员派发/唤醒/停止、存活与孤儿、并发/预算、权限上限、TUI 可见 | 实施中 | [需求](team-lifecycle/requirements.md) · [状态](team-lifecycle/STATUS.md) | UNVERIFIED |
| task-coordination | 高级能力计划、盘点 #36、2026-11-24 补排。AC 细化 MODEL_PROPOSED | 团队共享任务、依赖、分派/认领、租约、交接与核验 | 实施中 | [需求](task-coordination/requirements.md) · [状态](task-coordination/STATUS.md) | UNVERIFIED |
| team-messaging | 高级能力计划 SP011 team-messaging、2026-11-24 补排。AC 细化 MODEL_PROPOSED | 点对点/广播、消息 ID 与序号、持久游标、确认去重、隔离与不可信边界 | 设计/计划完成，实施中 | [需求](team-messaging/requirements.md) · [状态](team-messaging/STATUS.md) | UNVERIFIED |
| worktree-isolation | 高级能力计划、盘点 #39、2026-11-24 补排。AC 细化 MODEL_PROPOSED | 成员独立工作树、审查工作树、合并授权、冲突停止与受控回收 | 设计/计划完成，实施中 | [需求](worktree-isolation/requirements.md) · [状态](worktree-isolation/STATUS.md) | UNVERIFIED |

设计与计划正文：[设计 v1.1](design/design.zh.md) · [实施计划 v1.1](design/plan.zh.md) · [验证报告](test-report.md)。10 条 AC：AC-TEAM-LIFE-01～02、AC-TEAM-TASK-01～03、AC-TEAM-MSG-01～02、AC-TEAM-WT-01～03。

## 验收与交接

- 本轮出口门槛：10 条 AC 逐条 PASS（真实进程与真实 Git 证据，不用模拟请求冒充团队运行）；至少三成员真实并行，任务认领唯一、租约可恢复、依赖可阻断，成员隔离下互不污染；不得用 SP009 的通用能力冒充团队能力。
- 实际验收：**10/10 AC PASS**。T1–T10 相关用例 77/77；恢复 e2e（`sp011-recovery-1`）补齐进程崩溃/租约/游标/恶意消息证据；T10 确定性 e2e 与真实 Provider 三成员（`sp011-live-4`，MiniMax-M3.1-Flash，4 成员、2 审查、2 合并）PASS。见[验证报告](test-report.md)。
- 实施顺序：T0 起点门（SP010 合入后基线复核）→ T1 存储/锁 → T2 任务域 → T3 租约 → T4/T5 工具与消息 → T6 生命周期与派发 → T7 成员/审查工作树 → T8 合并与回收 → T9 TUI → T10 三成员验收 → T11 收口与集成。
- 未完成/延期项：全部 T1–T11 实施与验证；T0 已完成，无当前阻塞。
- 下一轮输入：SP015 以团队任务与成员工作树的实际交付做组合验收。
- 风险/回退：同进程成员随进程崩溃、空闲唤醒依赖子会话可复用、团队预算只能按请求边界停止；回退方式是保留 SP009 既有行为，团队能力单独回退（新模块不改变既有子代理/Worktree 语义）。
- Git/产品发布：`feature/SP011/multi-agent-team` 经 `npm run merge:gate` GREEN 后以合并提交 `23d87be` 合入 master 并推送 `origin/master`（`0d567af..23d87be`）。0.11.0 已由 [GitHub Actions #40](https://github.com/Limingyang01/budingx-next/actions/runs/46588467684) 发布，源码为 `4f4a2f9`。官方包的隔离安装和 TUI 建队派发通过，详见[验收报告](test-report.md)。

## 变更记录

| 日期 | 范围或状态变化 | 原因/来源 | 影响及处理 |
| --- | --- | --- | --- |
| 2026-11-24 | 建立本轮汇总与两项交接需求 | 用户 2026-11-24 补排指令；盘点 #36、#39 | 需求登记，未授权实施 |
| 2026-11-30 | 开轮：补写 team-lifecycle/team-messaging 需求；设计 v1.0、计划 v1.0；四项 STATUS 与汇总同步 | 用户 2026-11-30「进行 SP11 开发工作，先完成设计文档和计划文档，不要开始写代码」 | 阶段进入 DESIGNED；本轮无产品代码 |
| 2026-11-30 16:37 | 起点门解除：SP010 完成并合入 master；设计/计划升 v1.1；T0 完成，进入 T1 | 用户 2026-11-30「SP010已经完成」；实时 refs 核对 | 阶段进入 ACTIVE；基线 `0d567af`；开始实施 |
| 2026-11-30 17:40 | T1 存储/锁、T2/T3 任务域与租约、T5 消息完成（31 用例）；T4/T6–T11 待做 | 设计 §4/§5/§7；计划 T1–T3/T5 | 提交 `47b4c8c`、`07df8d6`；无 AC 取证 |
| 2026-11-30 18:05 | T4 团队工具与身份鉴权完成（38 用例）；全量单测 1516/1517；新增验证报告 | 设计 §6.2/§9.1；计划 T4 | 提交 `3a8bf59`；AC 仍未取证 |
| 2026-11-30 18:35 | T6 监督器与 AgentRegistry 成员扩展完成（12 用例） | 设计 §6；计划 T6 | 提交 `eadc610`；TUI 装配并入 T9 |
| 2026-11-30 19:05 | T7 成员与审查工作树原语完成（7 用例，真实 git） | 设计 §8；计划 T7 | 提交 `6c60716`；T8 合并/回收待做 |
| 2026-11-30 19:35 | T8 合并、成员/审查工作树受控回收完成（7 用例，真实 git） | 设计 §8.4–8.6；计划 T8 | 提交 `08189d3`；T9 命令面待做 |
| 2026-11-30 20:05 | T9 TUI TeamHost、`/team` 命令与协调器工具隔离完成（命令 7 例 + 核心 6 例） | 设计 §6.2/§9；计划 T9 | 提交 `c0f07b6`；面板与 `/tasks` 标签待收尾 |
| 2026-11-30 20:40 | T10 确定性三成员端到端 PASS；真实 Provider 脚本就绪未执行 | 设计 §8；计划 T10 | 提交 `eaabf11`；真实模型验收与 T11 待做 |
| 2026-11-30 20:55 | 真实 Provider 三成员 PASS（sp011-live-4）；面板/标签与 live 脚本修复；4/10 AC PASS | 设计 §9/§10；计划 T10 | 提交 `dceb0cc`；6 条 AC 保留 UNVERIFIED |
| 2026-11-30 21:20 | 进程级崩溃/恢复与取消/关闭传播完成；10/10 AC PASS，进入 VERIFYING | 设计 §5/§6/§7/§8；计划 T10 | 待全量门禁、版本文档与合入 |
| 2026-11-30 22:05 | 合并入 master 并推送；版本 0.11.0 prepared | `npm run merge:gate` GREEN；buding-merge 规程 | 合并提交 `23d87be`；进入 ACCEPTED，发布待维护者触发 |
| 2026-12-01 | 超限派发修复与 Langfuse 团队观测合入 master | 功能提交 `cba88c3`；门禁 `artifacts/merge-gate/feature-SP011-reject-spawn-before-worktree-2026-12-01T02-00-26-466Z.md` 七项 GREEN | 合并提交 `c7ddc65`；文件树与门禁版本一致，master 聚焦复验 50 项通过。详见[验证报告](test-report.md) |
| 2026-12-01 | TUI 建队来源分支修复合入 master | 功能提交 55bea64 与两条 TUI 回归。门禁 artifacts/merge-gate/feature-SP011-team-create-origin-branch-2026-12-01T03-10-40-617Z.md 七项 GREEN | 合并提交 900a176，文件树与门禁版本一致。独立工作树派发与分离 HEAD 共享派发已复验 |
| 2026-12-01 | 发布验证 fixture 修复合入 master | 功能提交 bd3235c。Windows Node 22.22.0 与 Ubuntu 24.04 Node 24.22.3 均使用 npm 11.21.2 完成 0.11.0 dry-run。合并门禁七项 GREEN | 合并提交 d6c30f6，文件树与门禁版本一致。两端预演和门禁证据见本机 artifacts/quality-runs/SP011/npm-0.11.0-ci-repair/ |
| 2026-12-01 | Windows 工作树路径断言修复合入 master | 按 Actions #39 日志定位 T7-2，提交 9bdad01。Windows 和 Ubuntu 24.04 的 0.11.0 dry-run 均通过。合并门禁七项 GREEN | 合并提交 ef94d5c，文件树与门禁版本一致。验证回执见本机 artifacts/quality-runs/SP011/npm-0.11.0-windows-path/ |
| 2026-12-02 | 0.11.1 团队管理与运行修复 | 用户反馈常驻卡片、建队慢、重复派工，并确认 `/team` 作为面板入口。复现后修订管理、派发、唤醒、任务协调及确认保护。 | 源码和台账为 0.11.1 prepared，发布待维护者触发。自审、真实模型与发布预演见[验证报告](test-report.md#15-2026-12-02--0111-本地复现自审与回归)。 |
| 2026-12-02 | 0.11.1 真实模型和平台核对完成 | 五段累计 52 次真实模型请求，合并两项任务，从面板取消复用成员的在途请求，定向回收四处工作树。 | 最终阶段绑定 `e6c06b7`。Langfuse 只读复核 6 个会话和 14 条团队操作，未发模型请求。见[验证报告 §16](test-report.md#16-2026-12-02--0111-真实模型分段验收与-langfuse-只读复核)。 |
| 2026-12-02 | 0.11.1 通过发布预演和合并门禁 | Windows、Ubuntu 的制品内容和 SHA-512 一致，候选包隔离安装后的 TUI 回归 2 项通过。 | 合并提交 `2687254`，发布台账 prepared。见[验证报告 §17](test-report.md#17-2026-12-02--0111-候选包与合并门禁)。 |
| 2026-12-02 | 0.11.1 正式发布 | [GitHub Actions #42](https://github.com/Limingyang01/budingx-next/actions/runs/46802637480) 从 `94e9c8a` 发布，npm latest、来源和隔离安装均已核实。 | 官方包团队面板与独立工作树回归 3/3 通过。见[验收报告 §19](test-report.md#19-0111-正式发布回执与官方包实测)。 |
| 2026-12-02 | 0.11.2 补丁 | 修复团队命令发现、补齐双语帮助，并修复终端退出时恢复提示受异步清理延迟的问题。 | 回归和自审见[验收报告 §20](test-report.md#20-0112-命令发现与退出恢复提示)。 |
| 2026-12-02 | 追加 0.11.2 团队与历史修复 | 修复成员提交交接、WebFetch 取消和超时、Windows 工具路径与导出标题显示。 | 见[验证报告 §21](test-report.md)。 |
| 2026-12-02 | 0.11.2 发布前复审修复 | 修复跨团队通知、受损历史发现、提交版本和证据截断，加固简报归属与验收锁。 | 见[验收报告 §23](test-report.md)。 |
| 2026-12-02 | 六项复审修复合入 master | Windows 与 Ubuntu 发布预演及两端合并门禁通过；真实模型双成员简报通过，Langfuse 另行验证通信、竞争认领、重复派发与重复提交。 | 合并 bb6c1b2。见[验收报告 §23](test-report.md)。 |
| 2026-12-02 | 0.11.2 正式发布 | [GitHub Actions #43](https://github.com/Limingyang01/budingx-next/actions/runs/46829684477) 从 `a8d89f9` 发布，官方 npm latest 和来源核对通过。 | 官方包隔离安装后通过命令补全、真实模型双成员简报与退出恢复验收。见[验证报告 §24](test-report.md#24-0112-正式发布回执与官方包验收)。 |
