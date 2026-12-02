# SP011 · 多代理团队验证报告

状态：10/10 AC PASS（VERIFYING，待门禁与合入）｜更新：2026-11-30｜基线：master `0d567af`｜分支：`feature/SP011/multi-agent-team`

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
| 真实 Provider 三成员 | `node scripts/team/live-three-members.mjs --env <外部 env> --run-id sp011-live-4 --token-budget 250000` | **PASS**：4 个真实成员、2 次独立审查（detached 工作树真实 `node --test`）、2 次合并、主工作区 `node --test` 通过 | MiniMax-M3.1-Flash；阶段：09:37:04 spawn → 09:39:11 t-1 verified → 09:40:27 t-2 verified → 09:40:29 merged+tested；`artifacts/quality-runs/SP011/live/` |
| 真实运行时取消/关闭 | `node --test src/tui/test/sp011-team-cancel.test.mjs` | 1/1 通过 | 真实 Session/AgentRegistry + 挂起 Provider；取消后成员 stopped、agent 终止、租约清除；关闭团队停止成员；带工作树删除被拒 |
| 进程级崩溃与恢复 | `node scripts/team/e2e-recovery.mjs --run-id sp011-recovery-1` | PASS | 真实子进程崩溃：foreign host 拒绝、resume 后成员 lost、任务 pending、旧租约写入拒绝、消息游标跨进程保持、工作树保留后授权删除 |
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

## 3. 真实 Provider 三成员（PASS，`sp011-live-4`）

`node scripts/team/live-three-members.mjs --env <外部 .env.e2e.local> --run-id sp011-live-4 --token-budget 250000` 以 MiniMax-M3.1-Flash 运行通过：worker-a/worker-b 在独立 worktree 实现依赖任务，依赖完成后由消息+监督器唤醒；reviewer 与 reviewer2 在 detached 审查工作树真实执行 `node --test` 后核验；宿主合并两个提交并在主工作区运行 `node --test`（`# pass 2`）。证据见 `artifacts/quality-runs/SP011/live/sp011-live-4/summary.json`。

残余缺口：乱序投递与模型级提示注入未单独构造端到端场景；由单收件箱序号、消费侧去重和工具身份闭包覆盖，不宣称模型行为不可被诱导，只声明权限/角色/跨团队边界不被消息改变。

## 4. AC 状态

| AC | 状态 | 依据 |
| --- | --- | --- |
| AC-TEAM-LIFE-01 | PASS | 真实 4 成员（worker-a/worker-b/reviewer/reviewer2）运行；成员数/并发/预算上限单测；`/team` 状态与面板用例 |
| AC-TEAM-LIFE-02 | PASS | 进程级崩溃/接管（`sp011-recovery-1`）；关闭团队停止成员、带工作树删除被拒；关闭/删除需确认 |
| AC-TEAM-TASK-01 | PASS | 真实依赖任务：t-2 在 t-1 完成前 blocked，完成后唤醒；并发认领唯一由真实锁单测（T3-1）覆盖 |
| AC-TEAM-TASK-02 | PASS | 崩溃后任务回 pending、attempts 保留、旧租约写入 TEAM_LEASE_LOST；过期回收/重复提交幂等单测 |
| AC-TEAM-TASK-03 | PASS | 真实 Session/AgentRegistry 取消任务停止成员；关闭团队停止成员；取消鉴权与 `/team` 展示用例 |
| AC-TEAM-MSG-01 | PASS | 跨进程游标/确认（`sp011-recovery-1`）；重复读取/确认去重/广播/坏行单测 |
| AC-TEAM-MSG-02 | PASS | 恶意指令正文被读取后，成员审计他人收件箱仍被拒；跨团队/身份闭包单测 |
| AC-TEAM-WT-01 | PASS | 真实两成员独立 worktree；第三/第四成员 detached 审查运行真实测试；主工作区保留 |
| AC-TEAM-WT-02 | PASS | 真实合并需核验通过；冲突/脏区/提交变化/授权复核由真实 git 用例（T8-1/2/3/7）覆盖 |
| AC-TEAM-WT-03 | PASS | 崩溃后工作树保留、恢复后授权只删目标；取消/关闭停止运行；回收预览与授权单测/真实 git 用例 |

计划映射见[实施计划](design/plan.zh.md#测试收口映射)。

## 5. 残余风险与下一步

- 乱序/重复投递的现场网络级复现未构造；语义由单收件箱序号、游标与消息 id 去重覆盖。
- 工作树/消息规模上限（5 成员、1000 条/箱）未压测。
- T11：全量 `npm test`、`merge:gate`、PRODUCT 同步、版本准备、合入 master 与推送。

## 6. 集成与门禁

- 2026-11-30 `npm run merge:gate` **GATE GREEN**（分支 `feature/SP011/multi-agent-team` → master，outgoing 29 commits / 62 files，全部步骤退出码 0）。报告：`artifacts/merge-gate/feature-SP011-multi-agent-team-2026-11-30T10-02-57-009Z.md`。
- 合并提交 `23d87be`（`合入 SP011 多代理团队（0.11.0）`）已推送到 `origin/master`（`0d567af..23d87be`）。
- 版本 0.11.0 已准备（`src/tui/package.json`、`release-ledger.json` prepared、`release-notes/v0.11.0.md`）；npm `latest` 仍为 0.10.1，实际发布由维护者在 GitHub Actions 手动触发。

## 7. 2026-12-01 超限派发修复复验

- 本次复验覆盖 AC-TEAM-LIFE-01 和 AC-TEAM-WT-03。成员数及运行并发检查在团队锁内预留派发名额，Git 工作树在锁外准备。超限返回原错误码，Git 分支及工作树列表无多余条目。说明书已更新 §5.12「团队与成员」。
- 执行了 `node --test src/tui/test/sp011-team-spawn-limits.test.mjs`。修复前两例都因多出 Git 资源而失败，修复后两例通过。并发用例同时派发两名成员争用最后一个运行名额，只有获准成员获得分支和工作树。
- 端到端脚本 `e2e-three-members` 和 `e2e-recovery` 通过。分别覆盖两次真实 Git 审查和两次合并，以及进程退出后的接管、旧租约拒绝和工作树定向回收。伪 TTY 结合本地 HTTP Provider 验证三个成员同时运行、任务唯一认领、面板取消，以及 lead 工具派发超限时 Git 列表保持一致。
- Windows 聚焦回归 101 项通过，0 失败，0 跳过。Langfuse 脚本用例 81 项通过。模块边界与规格自洽检查通过。
- 团队观测扩展前，本机 Langfuse 4.78.0 通过 v2 Observations API 核对了两条 lead trace。每条有一个 agent.run、两个 model.request 和一个工具观测，父子层级及会话一致。TeamTask 列表成功，超限的 Team spawn 标为 ERROR，两条回合均正常结束。采集仅含元数据。三名团队成员均到达终态（两完成、一取消），其会话观测各为 0。核对源码后确认 AgentRegistry 创建的子 Session 尚未接入 tracer。
- 测试模型由本地 HTTP fixture 提供，未重跑外部模型。日志留在忽略的 artifacts/quality-runs/SP011/2026-12-01-spawn-limit-fix/。

## 8. 2026-12-01 团队 Langfuse 覆盖补验

- 首次平台回查只有 lead 的观测。补齐追踪后，lead、团队成员和普通子代理均由同一宿主追踪器导出独立会话。成员回合以自身会话 ID 区分，通过 parentSessionId 关联发起会话，模型和工具观测归属该回合。没有父句柄的观测直接丢弃。
- Team、TeamTask、TeamMessage 记录固定的动作名与结果。TUI 的团队面板及控制命令记录成功、取消和失败。系统记录预算耗尽、恢复、租约及锁等运行事件。PRODUCT §5.12 与本机 Langfuse 操作指南已同步。
- 使用本地 HTTP 模型 fixture 运行实际 TUI 和团队工作树，在 Langfuse 4.78.0 v2 API 回查指定测试会话。两条 lead 回合与四名成员各自的 trace 均可查。覆盖超限派发错误、唯一认领及竞争失败、团队消息发送、独立审查核验。两次真实 node:test 分别在审查树和合并后的主工作区通过。
- 平台回查确认团队面板打开、列表和状态、停止成员、取消任务、审核合并、工作树与审查树回收、团队关闭和删除、恢复接管及预算耗尽。取消和预算阻断标为 WARNING，预期的超限与认领冲突工具调用标为 ERROR。所有已回查观测的 Input/Output 均为空。
- 关闭功能追踪不会发送观测。网络不可用、上报队列超限或进程异常退出时，部分观测可能缺失。外部模型未重跑。
- 仓库外临时目录的全仓验证避免 Git 从上级目录继承仓库。初次错误隔离设置产生的一个测试分支和对应失效工作树登记已获授权精确移除。最终 npm test 退出 0，运行时套件 1560 项中 1559 通过、0 失败、1 项 POSIX 检查在 Windows 跳过。82 项 Langfuse 维护用例通过，隔离安装和 CLI 流式 smoke 通过。相关回归及本机平台原始回执保存在忽略的 artifacts 目录。

## 9. 2026-12-01 合并前自审

| 验收点 | 结论 | 本次证据 |
| --- | --- | --- |
| 成员数上限 | PASS | 真实 Git fixture 达到成员限额后返回 TEAM_LIMIT，成员、工作树和分支保持原状。 |
| 并发上限 | PASS | 并发派发争用最后一个名额，只有一方获准和获得工作树。准备工作树期间保留名额，其他团队写入仍可完成。 |
| 停止与关闭 | PASS | 延迟工作树准备的两条回归先因锁阻塞失败，改为短锁预留后通过。准备期间停止或关闭团队会阻止成员启动，已准备好的资源仍有成员记录。 |
| Agent 与团队 Langfuse | PASS | 本地 OTLP 接收器和实际 Langfuse v2 回查验证 2 条 lead 回合、4 个成员回合和 19 条团队操作，验证会话隔离、父会话 ID、动作和级别，且 Input/Output 为空。 |
| 外部模型与真终端 | UNVERIFIED | 本次使用本地 HTTP 模型 fixture 和 Ink 伪 TTY。 |

使用修订源代码运行 npm run build 和 15 项聚焦回归均通过。e2e-three-members 与 e2e-recovery 均退出 0，Langfuse 平台端到端复跑 1 项通过。原始回执目录为 artifacts/quality-runs/SP011/2026-12-01-spawn-limit-fix/，文件为 three-members-premerge.log、recovery-premerge.log 和 tui-langfuse-premerge.tap。

差异复核覆盖团队生命周期、TUI、Core Tracer、Langfuse 导出和本地回查、测试与相关文档。无新增依赖、许可变动、真实配置或生成产物。准备状态为旧记录可省略的字段，无数据迁移。参考项目只核对父子 Agent 登记机制。

### 恢复条件

需要补真实外部模型或真终端证据时，在同一版本上使用经授权的测试模型与真实终端复跑。团队已关闭且宿主在 Git 准备过程中异常退出时，需先核对团队记录和实际 Git 资源，再按授权处理，避免把准备中标记误当成可安全删除的资源。合入后需要整体回退时保留历史并撤销本次合并提交。

## 10. 2026-12-01 master 真实模型团队端到端复验

测试源码为 master 提交 `70a009f14c0b02896c7ac8f2dda352925f5e964f`。模型为 MiniMax-M3.1-Flash，使用隔离测试网关、系统临时 Git 仓库及本机 Langfuse 4.78.0。取消操作使用 Ink 伪终端。Langfuse 仅采集元数据。

### 分段续跑与请求上限

| 阶段 | 真实 HTTP 请求 | 结果 |
| --- | ---: | --- |
| a | 16 | lead 和两名成员的真实模型调用可在 Langfuse 查到。测试审批拦截了 Write，任务未进入提交阶段。 |
| b | 17 | 测试宿主放行经校验的 fixture 操作。任务 A 完成认领、编码、测试及 Git 提交，审查命令触发测试白名单。 |
| c | 19 | 从同一隔离仓库和 lead 会话续接。任务 A 通过独立审查并合并，任务 B 在依赖解除后完成提交。任务 B 的审查命令再次触发测试白名单。 |
| d | 8 | 保留既有提交并续接任务 B 审查。完成合并、测试、取消和工作树回收。测试宿主暂停 lead 通知触发的附加模型回合，lead 的团队状态查询已在前段使用真实模型完成。 |
| 合计 | 60 | 达到本轮授权上限。各段累计计数，单次最大输出设置为 1,024 token。 |

58 次响应返回用量，累计 115,673 输入 token、4,842 输出 token。本轮授权预算为 5 美元，实际账单未回查。末段脚本因累计请求达到上限退出平台索引等待，返回非零。另行执行的最终只读复核不发送模型请求，退出 0，结论 **PASS**。

### 最终只读复核

- 两项依赖任务均完成真实模型编码、测试、提交和独立审查，合并后在测试仓库主工作区运行 `node --test`，2 项通过、0 失败。
- 第三项任务经团队面板确认取消，成员停止，客户端中止正在等待的真实模型请求。三项任务终态为 `done`、`done`、`cancelled`，均无租约。
- Langfuse v2 回查到成功合并 2 条、审查工作树回收 2 条、成员工作树回收 2 条、任务取消 1 条。测试仓库只剩 `main` 分支和主工作树。
- lead 与 5 名成员的回合均可查询。每个成员的 `parentSessionId` 对应 lead，模型及工具观测归属各自的 `agent.run`。取消成员的回合级别为 `WARNING`，回查观测的 Input/Output 为空。

| 会话 | 模型观测 | 工具观测 | 关键动作 |
| --- | ---: | ---: | --- |
| lead | 12 | 3 | Team status |
| worker-a | 6 | 5 | 认领、写入、Bash 测试和提交 |
| worker-b | 6 | 5 | 认领、写入、Bash 测试和提交 |
| reviewer-a | 8 | 7 | Bash 测试和 TeamTask verify |
| reviewer-b | 7 | 5 | Bash 测试和 TeamTask verify |
| worker-cancel | 2 | 1 | 认领及真实模型调用取消 |

本节补齐 §9 的真实外部模型端到端证据。真终端仍为 UNVERIFIED，恢复条件见 §9。分段用量、只读回查和 Trace ID 保存在本机 Git 忽略目录 `artifacts/quality-runs/SP011/live/` 下，详细验收为 `sp011-master-live-70a009f-20261201d/acceptance.md` 和 `sp011-master-live-70a009f-20261201d/platform-verification.json`。

## 11. 2026-12-01 TUI 建队来源分支发布阻塞复验

此前的真实模型验收通过测试宿主显式指定来源分支，所以没有走模型调用 Team create 的产品入口。0.11.0 首次 dry-run 基线 d557f57 上，真实 Ink 会话选择命名分支并发起 Team create，紧接着 Team spawn 派发独立工作树成员，返回 WORKTREE_UNAVAILABLE。单独发布预演的成功没有覆盖这条业务路径。

修订后，TUI 宿主在创建团队时读取团队工作目录的命名 Git 分支，并随团队记录写入。宿主直接创建团队时保留显式来源分支。分离 HEAD 或非 Git 目录仍支持共享工作区成员。PRODUCT §5.12 与 0.11.0 发行说明已同步。

| 回归范围 | 结果 | 证据 |
| --- | --- | --- |
| TUI 建队和派发独立工作树 | PASS | 新验收先因旧错误失败，修订后通过。真实 Git 的来源分支为 isolated-origin，成员工作树位于独立分支且初始提交与来源一致。 |
| 分离 HEAD 的共享派发 | PASS | 记录无来源分支，Team create 和 Team spawn 仍成功，来源仓库继续保持分离 HEAD。 |
| 团队工具、超限派发、运行时及 Langfuse | PASS | 构建和 15 项聚焦测试通过，0 失败，0 跳过。 |

在 SP011 功能分支根目录运行 npm run build，再用 node --test 执行 src/tui/test/sp011-team-create-worktree.test.mjs、src/tui/test/sp011-team-spawn-limits.test.mjs、src/tui/test/sp011-team-runtime.test.mjs 和 src/team/test/team-tools.test.mjs。回归使用真实 Ink、Session、团队宿主与隔离 Git 仓库。工具调用由模型 fixture 驱动，本次不重复发送真实模型请求。

自审核对了 TUI 建队入口、显式来源分支、共享派发与真实 Git 工作树结果。变更限于宿主解析、数据写入、回归和文档。没有依赖、制品、凭据或 schema 迁移。修订适用于新建团队。旧验收数据中的缺失来源分支不作自动推断。

## 12. 2026-12-01 0.11.0 发布验证 fixture 修复

Actions #38 使用 master 提交 e57413f。Windows 与 Ubuntu 的候选包检查步骤失败，OIDC 发布步骤跳过。公开接口没有返回两端的详细失败日志。

在隔离 Linux 环境的旧版本完整 dry-run，以及 Windows 禁止自动推断 Git 身份的复现中，T8-3 都在执行真实合并时因缺少提交者身份退出，未进入冲突断言。旧 fixture 只向自建 Git 命令传递身份环境，生产合并使用独立子进程。修订改为在每个临时 Git 仓库写入本地 user.name 与 user.email。原有合并冲突和 MERGE_HEAD 断言保留。无生产代码、版本或依赖变更。

Windows 修订后运行 node --test src/team/test/team-integration.test.mjs。禁用 Git 身份自动推断时 7 项通过，0 失败。完整两端 dry-run 和合并门禁回执见本轮汇总的集成记录。

## 13. 2026-12-01 Windows 工作树路径断言复验

Actions #39 绑定 master 提交 2de37ec。维护者提供的运行日志显示 Ubuntu dry-run 通过，Windows 唯一失败项为 T7-2。失败发生在判断成员工作树路径是否包含 fixture 路径字符串的断言，OIDC 发布步骤被跳过。

成员工作树返回规范化后的实际路径，fixture 临时目录保留原输入拼写。在 Windows 使用同一个临时目录的小写路径作为 TEMP 和 TMP，可以在本机复现与 CI 日志相同的断言失败。修订对工作树与预期目录都读取实际路径，再用相对路径严格判断子目录关系。分支、主工作区脏文件、重复创建复用和工作区隔离断言均保留。只修改了测试及验收记录。

同一小写路径 fixture 在修订后运行 node --test src/team/test/team-worktree.test.mjs，7 项全部通过。原始附件仅用于确定错误，脱敏的本地 RED 和 GREEN 日志位于 artifacts/quality-runs/SP011/npm-0.11.0-windows-path/。完整两端发布预演和合并门禁见本轮汇总的集成记录。

## 14. 2026-12-01 0.11.0 公开发布回执与官方包 TUI 实测

[GitHub Actions #40](https://github.com/Limingyang01/budingx-next/actions/runs/46588467684) 使用源码 `4f4a2f90d3a4cf7adc9b7effd7906fd65df60b2f`。Windows、Ubuntu 和 OIDC 发布三个 job 均成功。官方 [npm dist-tags](https://registry.npmjs.org/-/package/budingx/dist-tags) 的 `latest` 已指向 `0.11.0`。发布时间为 2026-12-01 14:21:26（UTC+8），npm 发布身份为 GitHub Actions Trusted Publisher。

| 核验项 | 结果 |
| --- | --- |
| 官方制品完整性 | 从 registry 下载的 tarball 重算 SHA-1 和 SHA-512，与官方元数据完全一致。SHA-1 为 `bc843724bec27620a5fc1b1dd1c8d6d59f960587`，integrity 为 `sha512-s/NkIrfqh6mAA7f/+vyD1c54FGmELmJ/rlTI33sNzyv9VWmSu01vjbKwvn+Q6Q0WXEyU+T7wqLex1gwBS52U9A==`。 |
| 来源与签名 | 两份官方 attestation 的 subject 和 SHA-512 都匹配实际制品。SLSA provenance 绑定 `refs/heads/master`、源码 `4f4a2f9`、工作流 `.github/workflows/publish-tui.yml` 和运行 #40 的第 1 次尝试。隔离安装后 `npm audit signatures` 核验了 53 个包的 registry 签名和 7 个包的 attestation。 |
| 独立安装与启动 | 从官方源在仓库外隔离安装 `budingx@0.11.0`。锁文件的 tarball URL 和 integrity 均匹配官方制品。npm shim 返回 `0.11.0`，本地 HTTP 流式 smoke 通过。 |
| 官方包 TUI 工作树派发 | 从已安装官方包加载实际 Ink App、Session 与团队宿主。命名分支案例通过 `Team create` 记录来源分支，再通过 `Team spawn` 创建独立工作树。实查成员分支、初始提交和来源分支均正确。分离 HEAD 的共享派发对照也通过，合计 2 通过、0 失败。 |

官方包 TUI 实测用 fixture 驱动工具调用，真实 Git 和已安装的 TUI 代码实际执行。真实模型证据见 §10，真终端验证边界见 §9。已安装的团队、TUI 和追踪关键模块与已验证 tarball 的字节一致。

CI 原始 `tui-publication-receipt` 附件的未登录下载返回 HTTP 401。台账依据公开运行结果、registry 签名及来源证明、独立安装和 TUI 实测同步，`ciArtifactDownloaded=false`。独立回执和原始核验输出留在本机忽略目录 `artifacts/quality-runs/SP011/npm-0.11.0-46588467684/`。

## 15. 2026-12-02 · 0.11.1 本地复现、自审与回归

基线为已发布 0.11.0 的回执提交 `bde8493`。先在 `feature/SP011/team-runtime-feedback` 的隔离工作树复现，再修复和复测。用户确认管理入口收敛至 `/team` 面板，真实模型验收授权累计 60 次请求、单次最多 1,024 输出 token、预算 5 美元。源码与发布材料使用 0.11.1，公开 npm `latest` 仍为 0.11.0。

| 本地复现 | 复测证据 |
| --- | --- |
| 66×24 Ink 伪终端里，两名团队成员的常驻树和工具卡片共占 9 行。 | 同一场景缩为一行，2→1→0 随终态消失。`/tasks` 可打开已完成成员详情，普通后台 Agent 仍有工具卡片。 |
| 旧 `/team` 空面板无建队入口，经模型创建并派发时，本地 fixture 产生 3 次 lead 请求。 | `/team` 内 `N` 输入名称和限额再保存，5 次均为零模型请求。保存到显示成功中位耗时 365.6 ms，来源分支记录正确。`E` 可改名、改限额、清除预算或放弃草稿。 |
| 工作树派发执行 8 个 Git 子进程，其中包括无关的完整状态扫描。 | 同机交替各 5 次，独立派发中位耗时 1,318.3→751.0 ms，Git 调用 8→3。4,000 个未跟踪文件时 1,027.0→733.3 ms。均为隔离 Git 仓库与固定本地模型夹具。 |
| 并发创建同标题的活动任务得到两个 ID 和两份租约，未指派任务一次唤醒两个成员。 | 团队锁内拒绝规范化同标题的重复创建或重开，返回现有 ID。未指派任务保留公开认领，自动唤醒仅针对已指派的就绪任务或新消息，并遵守并发。不同标题的语义重叠由 lead 核对任务范围。 |
| 成员第二轮模型已运行，但 `/tasks` 仍显示完成。模型调用关闭团队后成员的中断信号未触发。 | 同一会话的每次成员回合独立进入运行与终态、用量只累计一次，第三轮可停止。模型工具和面板走同一关闭逻辑。 |
| 不同工作区列表混用，同一工作区另一个活跃会话可以尝试取消别人的任务。合并目标 HEAD 或工作树文件内容可在确认期间变化。 | 列表按工作区隔离，活跃团队的管理需当前会话持有。回收仍可处理当前工作区的已关闭团队。真实 Git 回归确认合并与回收在预览发生变化时拒绝执行，选中项以精确 ID 为准。 |

### AC 复核

| 验收点 | 复核依据 |
| --- | --- |
| AC-TEAM-LIFE-01 | `team-supervisor`、`sp011-team-spawn-limits`、`sp011-team-screen` 与真实运行时验证成员数、运行并发、预算、权限和状态可见性。 |
| AC-TEAM-LIFE-02 | `e2e-recovery` 实际终止子进程，恢复任务与游标。运行中成员取消和重新唤醒由 `sp011-team-runtime` 及 `sp011-team-cancel` 覆盖。 |
| AC-TEAM-TASK-01 | `team-tasks` 与 `team-tools` 通过真实锁覆盖任务去重、唯一认领和依赖；`e2e-three-members` 覆盖依赖阻断和后续唤醒。 |
| AC-TEAM-TASK-02 | `team-tasks` 复核租约过期与提交幂等。`e2e-recovery` 确认陈旧租约写入被拒。 |
| AC-TEAM-TASK-03 | 伪终端和真实运行时覆盖确认、取消、停止、保留终态及释放租约。关闭团队也会停止成员。 |
| AC-TEAM-MSG-01 | `team-mailbox` 覆盖发送、广播和游标单调；跨进程恢复脚本复核游标持久化。 |
| AC-TEAM-MSG-02 | `e2e-recovery` 与工具用例复核收件箱审计边界及不可信消息。 |
| AC-TEAM-WT-01 | `team-worktree`、`sp011-team-create-worktree`、团队管理面板回归和 `e2e-three-members` 覆盖来源分支、两份独立工作树、detached 审查和主工作区保护。 |
| AC-TEAM-WT-02 | `team-integration` 覆盖核验、Git 冲突、批准后的目标变化及源提交一致性；确定性端到端实合并两次。 |
| AC-TEAM-WT-03 | 工作树回收复核覆盖残留预览、拒绝/确认、源快照变更保护与定向移除；崩溃恢复保留工作树后经授权回收。 |

范围复核包括 Core、团队存储与协调、Git、TUI 以及说明书 §5.12。无运行时依赖、团队 schema 和存储目录迁移。旧仓只对照持久化建队、任务协调、后台会话及工作树机制。回归由本仓独立实现。确定性 `sp011-0111-three` 与 `sp011-0111-recovery` 均退出 0，两次 Git 合并、两次独立 `node --test` 和进程级恢复有回执。

### 恢复条件

物理终端的观感为 UNVERIFIED。需在 Windows Terminal 的 66×24 窗口中并行运行两个成员，核对聊天状态行、面板输入和回收预览，再用同一包核对主流 Linux 终端。发布与 provenance 证据等待维护者触发 npm 工作流后按官方回执补登。

## 16. 2026-12-02 · 0.11.1 真实模型分段验收与 Langfuse 只读复核

MiniMax-M3.1-Flash 真实 Provider 验收覆盖团队面板、模型工具、隔离 Git 仓库与实际 Langfuse。最终阶段从干净的 `e6c06b7` 构建运行。前置阶段保留并续用同一测试团队的工作树、任务与独立核验结果。首两次因测试脚本拒绝审查模型返回的本地命令形式停止。后两次中间续跑分别修正了脚本对已通过核验的任务状态和前一进程已结束 Agent 的等待条件。恢复时读取持久状态和原有模型证据，避免再次实现已提交工作。没有把脚本中断计为产品通过。

- 用 `/team` 的表单创建 `live-audit`，完成时真实模型请求为 0，团队记录来源分支 `main`。随后由真实 lead 调用 Team 派发 `worker-a`，并以 Team status 读回团队。
- `worker-a` 和 `worker-b` 分别在隔离工作树认领、写文件、运行 `node --test`、提交 Git commit，并提交任务。依赖任务在前置未完成时无租约。`worker-b` 被唤醒后在同一子会话产生第二条正常回合，两条回合在 Langfuse 分开记录。并发提交等竞态以本地确定性回归验证。
- 两位真实审查成员在各自 detached 审查树运行 `node --test` 并调用 TeamTask verify。宿主按确认流程合并两次，主工作区 `node --test` 两项通过。两处成员工作树和两处审查工作树完成定向回收，并复查成员分支及 Git 工作树列表。团队关闭后保留记录。
- `worker-b` 在恢复阶段先完成一次回合，再在同一子会话认领 `t-3`。已向模型服务发出下一请求，验收夹具暂缓把响应交还客户端。在 `/team` 确认取消后，任务为 `cancelled`、租约已清、成员为 `stopped`，客户端请求信号中断。Langfuse 回合及模型观测记录 `cancelled`。
- 五段累计请求 `16 + 14 + 12 + 2 + 8 = 52`。51 条响应报告了 113,219 输入 token 和 3,876 输出 token，单条已报告输出最多 344 token。各阶段沿用每次 1,024 输出 token 的请求上限。纳入无账量的取消请求预留后，预算计数为 127,886 token。按验收采用的每百万 token 10 美元估算约 1.28 美元，实际账单未查询。

最终另执行 Langfuse v2 Observations API 的只读复核，发送 0 次模型请求。6 个会话含 lead、两位开发成员、两位审查成员和 `worker-b` 恢复后的取消会话。各成员回合通过 `parentSessionId` 关联 lead，模型与工具归属各自回合，Input/Output 均为空。14 条团队操作包含建队、打开面板、恢复、取消、两次合并、四次回收和关闭。

| 会话 | Agent 回合 | 模型观测 | 工具观测 |
| --- | ---: | ---: | ---: |
| lead | 3 | 6 | 3 |
| worker-a | 1 | 5 | 5 |
| worker-b | 2 | 9 | 8 |
| reviewer-a | 1 | 3 | 2 |
| reviewer-b | 1 | 3 | 2 |
| worker-b 的恢复与取消会话 | 2 | 5 | 4 |

分段用量和平台证据在本机忽略目录 `artifacts/quality-runs/SP011/live/sp011-0111-live-20261202{a,b,c,d,e}/`。最终阶段的用量回执为 `sp011-0111-live-20261202e/summary.json`，只读回执为同目录的 `platform-verification.json`。提交范围只包含代码、回归与验收说明。

## 17. 2026-12-02 · 0.11.1 候选包与合并门禁

| 检查 | 结果 |
| --- | --- |
| Windows 发布预演 | Node 22.22.0、npm 11.21.2、`CI=true`。产品运行时 1,581 项中 1,580 通过，0 失败，1 项平台专属检查跳过。制品完整性、隔离安装与本地 HTTP 流式 smoke 通过。 |
| Ubuntu 24.04 发布预演 | Node 24.22.3、npm 11.21.2、`CI=true`。产品运行时 1,580 项中 1,578 通过，0 失败，2 项平台专属检查跳过。制品完整性、隔离安装与本地 HTTP 流式 smoke 通过。 |
| 候选包 TUI 实测 | Windows 重新隔离安装预演 tarball，CLI 返回 0.11.1。取实际已安装的产品模块运行 Ink，2 项通过，覆盖单行成员状态、`/team` 表单与独立工作树派发、编辑、切换及确认回收。模型由本地 fixture 驱动。 |
| 合并门禁 | Ubuntu 对产品候选 `e6c06b7`、Windows 对含完整验收报告的 `973b197` 分别 7 项全绿。合并提交 `2687254` 的文件树与 `973b197` 一致。 |

两端预演均从 `e6c06b7` 构建，203 个制品文件的 tarball SHA-512 完全一致。`973b197` 只追加 SP011 验收文档，制品来源文件相同。预演与合并门禁保存在本机忽略目录 `artifacts/quality-runs/SP011/npm-0.11.1/` 及对应工作树的 `artifacts/merge-gate/`。0.11.1 台账保持 prepared，公开 npm 最新发布仍为 0.11.0。

## 18. 0.11.1 发布阻塞复验（Actions #41）

`0cdef2e` 的 Windows 日志显示产品套件 1,581 项中 1,578 通过、2 失败、1 跳过。T9-8 和团队面板工作区隔离用例均在列出同工作区团队时返回空列表。Ubuntu 验证通过，OIDC 发布作业跳过。 [Actions #41](https://github.com/Limingyang01/budingx-next/actions/runs/46800017497)

将本机 Windows 的 TEMP 和 TMP 指向目录联接，在原代码上复现了两条相同断言。运行时工作区已经解析为真实路径，TeamStore 直接创建的记录保留了传入路径。修订复用工作区的真实路径解析函数，在新建记录时统一已有目录的身份。现有记录无迁移。T9-8 显式通过路径别名建队，再由真实目录的 TUI 读取并关闭；不同工作区和不同活跃会话的拒绝断言继续执行。相同联接环境下两例复测通过。日志没有记录托管 runner 的具体路径别名形式。

## 19. 0.11.1 正式发布回执与官方包实测

[GitHub Actions #42](https://github.com/Limingyang01/budingx-next/actions/runs/46802637480) 从 `master` 提交 `94e9c8a3aa66b3d6e5f706066b4aca2928669339` 发布，Windows、Ubuntu 与 OIDC 发布三个作业均成功。npm 发布时间为 2026-12-02 11:36:47（UTC+8），官方 `latest` 指向 `0.11.1`。

| 核验项 | 结果 |
| --- | --- |
| 制品来源 | npm 标记 GitHub Actions Trusted Publisher。发布证明和 SLSA provenance 的 subject 摘要均匹配官方 tarball。provenance 绑定本仓 `refs/heads/master`、上述提交、`.github/workflows/publish-tui.yml` 与运行 #42 第 1 次尝试。 |
| 完整性 | 重新计算 SHA-1 为 `88b89aaf327634ac0941ae772c5797b349fa8488`，integrity 为 `sha512-mZY4nE9a2BunEUbohjI/onjXBcte3IMLKyQbSMoqFeEczFvGnNseqPdxLjtdKbPzzzgcGkOlRJCV7oJPvdp1kg==`，均与 registry 一致。修复版 dry-run tarball 与官方包字节一致。 |
| 隔离安装 | 从官方 registry 精确安装 `budingx@0.11.1`。锁文件 URL 和 integrity 匹配，203 个安装文件逐个通过 SHA-512 比较。npm shim 返回 0.11.1，本地 HTTP 流式 smoke 通过。npm 验签通过 53 个包的 registry 签名和 7 个包的 attestation。 |
| 官方包 TUI | Ink 伪终端 3/3 通过。用 `/team` → `N` 在 `official-base` 建队，`E` 改名、将成员上限从 4 改为 6 并清除预算，团队 ID 保持一致。面板保存共 0 次模型调用。回到聊天后由 Team spawn 派发独立工作树，实查 Git 登记、独立分支、初始 HEAD 和来源仓库状态。另验证成员单行显示及工作树回收确认。 |

本次使用官方安装包、真实 Git 和本地模型 fixture。真实外部模型验收见 §16。GitHub CI 回执附件下载返回 HTTP 403。台账采用公开工作流、已验签的 npm 来源证明和隔离安装证据。 本机原始回执保存在忽略目录 `artifacts/quality-runs/SP011/npm-0.11.1-46802637480/`。

## 20. 0.11.2 命令发现与退出恢复提示

- 在 0.11.1 发布基线核对了 39 个内置命令、7 个别名和两种语言的帮助文本。真实 Ink 帧复现了输入 `/t` 后只有 `/tasks`。修订后同时出现 `/tasks` 与 `/team`，按 ↓、Enter 打开团队管理面板。定制菜单继续使用已有去重规则，动态技能继续由技能发现入口提供。
- 中英文帮助补齐 `/team` 和已有别名 `/quit`、`/bashes`，合并重复的 `/permissions` 帮助行。回归将补全和两种帮助文本分别与命令注册表核对。命令菜单、Enter 分发、注册表与团队画面的聚焦套件 17/17 通过。
- Windows 伪控制台中，有已保存消息时双击 Ctrl+C 可以正常退出。控制追踪请求迟迟不结束时，原版已恢复主屏却仍等后台清理才能打印恢复命令。修订将恢复提示移到主屏恢复之后、异步清理之前，继续以已保存的消息判断该会话是否有可恢复内容。
- 自审核对了菜单兼容入口、命令执行、终端恢复顺序及无历史会话边界。版本为 0.11.2 prepared，npm 当前已发布版本为 0.11.1。
- 初次预演发现 0.11.1 发布台账的 tag 错填为版本号，已对照官方发布回执更正为 latest。对应四项台账回归通过。CLI 退出套件 9 项通过，涵盖等待追踪清理时提示只打印一次及按提示恢复原问答。

## 21. 0.11.2 团队调研交接、WebFetch 和会话标题

复现使用独立测试会话、合成简报和本地 RSS 服务。对照参考 TUI 的成员投递、收件箱唤醒、路径展开和历史标题规则。用本仓持久化的 TeamTask 提交作为交接入口。

| 本地复现 | 修复与复测 |
| --- | --- |
| 两名只读成员的提交已持久化，lead 从任务详情读不到摘要。 | 成员提交后按任务 ID 通知 lead，用 get 取回摘要及可用核验依据；list 和状态通知保持简短。单条用户请求的端到端回归验证最终报告包含两份成员提交。 |
| 收到部分 RSS 后流停止，或底层请求迟迟不给响应头；已触发超时/取消仍可能在等待传输层。 | 响应头等待受期限约束；正文读者在中断时取消，丢弃正文不等待底层清理。工具回报超时后，lead 在下一次模型调用收到两条排队通知。13 项 WebFetch 回归通过。 |
| Windows Bash 能读取的盘符路径在 Read 中无法定位。 | 在共用路径入口规范化 Windows 的 Git Bash 盘符拼写，并复核实际目标和权限，保留 POSIX 路径语义。Windows 聚焦回归 56 项通过。 |
| 只有启动或权限记录的会话占用列表；有消息的旧占位标题未回退到提问，历史条数误取回合数。 | 真实 Ink 列表测试覆盖 73 条当前消息、两条历史消息、旧标题回退、导出和恢复。历史记录不作磁盘迁移，保留显式用户标题及按 ID 恢复能力。存储、导出、恢复和分支等 39 项通过。 |

截图中的计时从回合开始计算。指定单次现场记录能确认工具批次直到取消才结束，但没有记录等待发生在传输的哪一层。
真实模型使用隔离的两份测试资料和一次用户输入。14 次 HTTP 请求均返回 200（lead 8 次，两名成员各 3 次），合计 33,757 输入、2,053 输出 token，未超过本轮授权 20 次请求、单次最多 1,024 输出 token 和 2 美元预算。保守预留约 1.41 美元，实际账单未查询。已确认两人各自实际认领和提交，lead 两次按 ID 取回摘要，最终简报包含两份来源标记。整段脚本另因将可选 assignee 当作必填写入而断言失败；未保存简报全文，未单独核对日期与数字。原始回执和只读核对见本机忽略目录 artifacts/quality-runs/SP011/npm-0.11.2-team-handoff/live/news-real-model-01/。

## 22. 0.11.2 单提示词双成员新闻简报复验

**通过。** 在产品提交 `cfe20c1` 上使用 MiniMax-M3.1-Flash、真实团队运行时和两份隔离的虚构新闻资料。一次用户输入要求负责人组织两名成员，各自收集一份资料并汇总。lead 的工具范围不含文件读取；核对模型输入，确认它在读取成员提交前没有见过两份资料的来源编号。最终简报在其他验收断言前落盘，原文见[双成员新闻简报](team-news-acceptance-0.11.2.md)。

| 工作项 | 创建、派发和持久化交接 | 简报核对 |
| --- | --- | --- |
| 交通 `t-1` | transit 认领一次、提交一次，lead 按 ID 取回该提交 | BX-3147、12 月 12 日、14:20、23 分钟间隔及来源文件 |
| 市集 `t-2` | market 认领一次、提交一次，lead 按 ID 取回该提交 | BX-6821、12 月 16 日、Hall N7、284 人及来源文件 |

全程只有两次任务创建调用和两次成员派发调用，均成功。成员数、不同任务 ID 数、认领及提交事件均与这两项工作一致。验收脚本以认领事件、提交事件和实际提交人为依据，只在记录存在预指派字段时校验其一致性。

从发出提示词到保存最终简报用时 **23.263 秒**。从开始、各次模型请求启动至简报保存，相邻时间点最长间隔 **5.633 秒**，未出现达到 60 秒的无新请求或结果等待。真实模型调用 16 次（lead 7、transit 5、market 4），全部返回 HTTP 200，报告用量为输入 38,404 token、输出 1,909 token。按脚本保守口径预留 1.61 美元，未查询实际账单。该耗时包含团队编排、模型调用和本地资料读取；公网新闻检索的可用性与耗时另计。

复跑脚本为 `scripts/team/live-news.mjs`，需显式指定授权配置、唯一运行 ID 和预算标志。该次运行的提示词、时间、工具事件、请求台账和简报保存在忽略目录 `artifacts/quality-runs/SP011/live-news/news-single-prompt-02/`。

## 23. 0.11.2 发布前复审修复

| 风险 | 验证场景与修复 |
| --- | --- |
| 排队通知串读其他团队 | A 的 t-1 提交后切换至 B，消费时丢弃过期通知并继续处理有效输入。通知要求 get 携带 expected_team_id，工具执行时再次核对。接管团队先绑定通知路由，再重启成员。 |
| 损坏历史影响全部会话 | 临时数据同时包含健康会话与压缩记录结构异常的会话。读取时跳过无效行并计入损坏警告；健康历史可导出，受损历史的可用消息仍可恢复，原始字节保留。 |
| 旧核验批准新提交 | 原提交者用原租约重试可取得幂等结果。拒绝或重开后的新尝试不能复用旧提交 ID，过期核验无法接受新版本。另有旧记录兼容用例。 |
| 核验命令破坏工具结果 JSON | 超长 verification.command 在读取投影中限制到 500 字符并标识截断，保留磁盘证据、摘要和合法 JSON。 |
| 新闻资料归属错误仍通过 | 按两节各自的标题、来源文件、编号和事实单独验证。交换日期、文件名或来源编号均触发断言。 |
| 验收进程中断后遗留运行锁 | 真实子进程被中止后可接管锁；同时恢复仅一个进程取得所有权。活跃所有者与无法确认所有者的记录保留，旧释放句柄无法删除新锁。 |

本轮验证使用临时文件、真实任务存储、确定性 Provider 和伪终端；真实模型验收另行记录。0.11.2 为待发布补丁。

### 双成员真实模型复验

产品与脚本提交 `27d957a`，MiniMax-M3.1-Flash。一次用户输入，lead 创建两项任务、派发两名成员。transit 对 t-1、market 对 t-2 各认领一次、提交一次；lead 通过两次 TeamTask get 读取各自来源，产出[最终简报原文](team-news-review-fixes-0.11.2.md)。按分节检查来源文件、编号、日期、时间、地点和数量均通过，未观察到重复派发或重复完成。使用隔离的合成新闻资料。

从用户输入到保存简报 21.661 秒，相邻模型请求启动或简报落盘的最大间隔为 5.836 秒。完成轮 14 次真实请求均返回 HTTP 200，输入 37,614、输出 2,069 token。按验收保守口径预留约 1.55 美元，实际账单未查询。

前两轮分别被验收工具的提交附加字段校验和派发参数校验中止，未计为通过。第一轮实际发出 13 次请求，第二轮发出 3 次。随后明确派发参数的可选值，校验实际只读工具与取材路径；脚本失败时会停止后续请求。三轮共 30 次请求。最终回执见本机忽略目录 `artifacts/quality-runs/SP011/live-news/news-review-six-03/`。

### 平台监测与发布预演回执

- 在本机 Langfuse 4.78.0 对最终候选另跑一次真实运行时与确定性模型夹具。平台查询取得 37 条元数据观测（lead 17、alpha 10、beta 10），均无输入输出正文。两次有效派发只启动两名成员，重复派发返回 `TEAM_MEMBER_EXISTS`。两名成员争领同一任务，另一方返回 `TEAM_CLAIMED`，存储只有一条 `task_claimed`。
- alpha 向 beta 发送消息，beta 读取并 ack，之后收件箱为空。尝试读取其他成员的收件箱被拒。同一成员使用原租约与提交 ID 重试，平台记录两次工具调用，第二次返回 `duplicate=true`；存储只有一条 `task_submitted`，lead 收到一次交接通知，取回原摘要。该并发场景使用 0 次付费请求。原始回执位于本机 `artifacts/quality-runs/SP011/npm-0.11.2-review-release/langfuse/`。
- Windows 与 Ubuntu 对 `cf34dd1` 的 0.11.2 完整 dry-run 均通过，隔离安装成功，两端 tarball SHA-512 相同。两端分别执行 `npm run merge:gate`，各 7 项全绿。合并 `bb6c1b2` 后再次构建并运行聚焦回归，59/59 通过。证据目录 `artifacts/quality-runs/SP011/npm-0.11.2-review-release/final/`。npm 台账状态为 prepared。

## 24. 0.11.2 正式发布回执与官方包验收

[GitHub Actions #43](https://github.com/Limingyang01/budingx-next/actions/runs/46829684477) 从 `master` 提交 `a8d89f958deb4882c79088dcc01c682d5779941b` 发布。Windows 与 Ubuntu 验证均成功；OIDC 发布作业的上传与安装校验组合步骤返回失败，工作流结论为 failure。随后独立核实 npm 已公开该版本。npm 在 2026-12-02 15:18:18（UTC+8）发布 `budingx@0.11.2`，公开 `latest` 指向该版本。

| 核验 | 官方包实测结果 |
| --- | --- |
| 来源和摘要 | 发布身份为 GitHub Actions Trusted Publisher。发布证明及 SLSA provenance 的 subject 均匹配下载的 tarball；构建绑定本仓 `refs/heads/master`、上述 SHA、`.github/workflows/publish-tui.yml` 和运行 #43 的第 1 次尝试。SHA-1 为 `7da5c1e0bd5428ff9bb3ac9f25bc08f8091d6662`，integrity 为 `sha512-PxjPrKLLXGNMh0AuBgyUcbASAIxuC9kOgdosp5VmRtqETNC1V1XjE4DAjlWLQStovXaqFiHAon1eGjmtFTyC0w==`。 |
| 隔离安装 | 从官方 registry 按版本安装。锁文件 URL 与 integrity 均匹配，npm shim 返回 0.11.2，本地 HTTP 流式验证通过。逐一比较 203 个安装文件，全部与官方下载的 tarball 一致。与最后一次本地 dry-run 的 tarball 摘要一致。npm 验签通过 53 个包的 registry 签名及 7 个包的 attestation。 |
| 命令补全 | 已安装的 Ink 界面输入 `/t` 显示 `/tasks`、`/team`；按 ↓、Enter 打开团队管理面板。 |
| 退出与恢复 | 已安装 CLI 子进程的全屏会话使用本地 HTTP 模型 fixture 保存一轮问答。连续两次 Ctrl+C 恢复主屏，在追踪请求仍待清理时显示一次中文恢复提示；按提示运行 `--resume` 后恢复原问题及回答。与命令补全和普通退出用例合计 3/3 通过。 |
| 双成员新闻汇总 | 使用安装包运行 MiniMax-M3.1-Flash 和两个隔离的虚构资料源。一条用户提示词产生两个不同任务和两名成员，各认领、提交一次，lead 两次按 ID 读取成果。最终简报按分节核对来源、日期及数字通过。16 次模型请求，从输入到保存用时 32.596 秒，最长请求启动或成稿间隔 4.737 秒。 |

GitHub 发布回执附件下载返回 HTTP 401。台账依据公开工作流、已验签的 npm 来源证明和本机独立安装登记。 官方包的最终简报见[简报原文](official-0.11.2-news-brief.md)。原始核验输出保存在本机忽略目录 `artifacts/quality-runs/SP011/npm-0.11.2-46829684477/`。

## 25. Actions #43 上传后回执轮询复盘

维护者提供的 #43 发布步骤日志确认：2026-12-02 15:13:10（UTC+8），npm 输出包正在处理及 `+ budingx@0.11.2`。第 1 至 30 次查询仍待可见，第 31 次后于 15:18:19 以 `uploaded-awaiting-receipt` 退出。npm 元数据中的发布时间为 15:18:18.026；这一时间点与 runner 所见元数据完成传播的时间可以不同。作业在精确版本可见性轮询处结束，尚未进入 `registry-confirmed` 及官方安装校验。正式制品来源、独立安装和功能验收见 §24。

回归使用虚拟时钟和隔离的模拟 npm runner，先复现旧策略在第 31 次查询退出，再验证版本在 310 秒出现、标签在 320 秒更新后，流程进入 `published-and-installed`，台账登记成功且上传只调用一次。另验证慢查询计入等待窗口、摘要不符立即退出。测试期间没有真实上传。
