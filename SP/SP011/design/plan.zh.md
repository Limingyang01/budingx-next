# SP011 · 多代理团队实施计划

版本 v1.1｜2026-11-30｜输入基线 master `0d567af`（SP010 已完成合入）｜实施分支 `feature/SP011/multi-agent-team`（已从 master `0d567af` 创建独立 worktree，本轮只提交文档）

目标：交付四份需求正本的 10 条 AC（LIFE-01～02、TASK-01～03、MSG-01～02、WT-01～03）。设计依据为[设计 v1.0](design.zh.md)；进度见[迭代汇总](../requirements-summary.md)与四项 STATUS。

## 架构与全局约束

沿用 Core、Storage、Workspace、Exec、Git 与宿主边界：TypeScript + Node test runner + Node 22.18+，不引入 Bun 与新运行时依赖。新增 `src/team` 能力层，依赖 core/storage/git/exec/workspace，不依赖 tui/host（`scripts/checks/module-boundaries.mjs` 新增规则）。每项行为改动先写有意义的失败用例（RED），再做最小实现，复跑到 GREEN，再跑定向套件与 `npm test`。命令 cwd 为仓库根；测试注入临时 `home` 与隔离 Git 仓；不读写真实 `~/.budingx`、不触碰 `~/.claude`。禁止自动 stash/reset、未授权推送与删除；破坏性操作只在命令面二次确认。消息正文、工作树路径与团队数据不进入日志或文档明文证据（只留脱敏摘要）。

**实施起点门（已解除）**：SP010 已完成并合入 master（`0d567af`），SP011 分支已基于该提交创建；T0 已完成，实施从 T1 开始。

## 任务表

| 任务 | 改动路径与责任 | Consumes → Produces | 单元 RED → GREEN | 功能 RED → GREEN |
| --- | --- | --- | --- | --- |
| T0 基线与起点门（前置，无 AC，**已完成**） | Git 与文档；`SP/SP011/requirements-summary.md` | master `0d567af`、SP010 状态 → 经核对的实施起点 | — | `git branch --contains bb295e6` 显示 master 含 SP010；SP011 分支基于 `0d567af`；工作区仅 SP011 文档改动；用户 2026-11-30 确认 SP010 完成 |
| T1 团队存储、锁与 schema（AC-TEAM-LIFE-02 存储面） | `src/team/types.ts`、`lock.ts`、`store.ts`、`index.ts`（均拟新增）、`src/storage/paths.ts`、`scripts/checks/module-boundaries.mjs`、`src/tui/tsconfig.json` | 数据根/私有文件/原子写 → 团队目录、`team.json`/任务/邮箱/游标/事件的读写与锁 | 锁：并发获取仅一个成功、陈旧锁接管、token 不符拒绝释放；schema 不支持拒绝；原子写失败不留半成品；revision CAS 失败不写盘 | 两个真实子进程并发写入同一团队文档 100 次，最终 revision 连续、无丢失更新；kill 持锁子进程后接管并记录事件 |
| T2 任务域：状态机、依赖、幂等（AC-TEAM-TASK-01、AC-TEAM-TASK-02 单元面） | `src/team/domain.ts`（拟新增）、`store.ts`、`src/team/test/domain.test.mjs` | 需求状态表与依赖语义 → 合法转移、readiness、环检测、幂等键 | 每个非法转移拒绝且 revision 不变；自依赖/环拒绝并报路径；依赖失败 → blocked；重复 submission.id 幂等；旧 revision 拒绝 | 脚本化直接调用域与存储：三任务链 A→B→C，A 未完成时 B 不可认领，A 失败后 B blocked、C 仍 waiting |
| T3 认领、租约与恢复（AC-TEAM-TASK-01、AC-TEAM-TASK-02、AC-TEAM-TASK-03 单元面） | `src/team/domain.ts`、`store.ts`、`supervisor.ts`（拟新增）、`src/team/test/lease.test.mjs` | 锁 + CAS + TTL/心跳 → 唯一认领、过期回收、fencing | 两成员并发认领仅一成功；过期后回收且旧 leaseId 写入被拒；续租延长；时钟注入下边界（TTL-1/精确 TTL）；stop 失败仍拒绝旧租约 | 真实子进程 A 持有租约后 kill，B 在 TTL 后认领成功；A 的迟到提交被拒且任务不被覆盖 |
| T4 团队工具与身份鉴权（AC-TEAM-TASK-03、AC-TEAM-MSG-02 鉴权、AC-TEAM-LIFE-01 限额面） | `src/team/tools.ts`（拟新增）、`src/tui/team.ts`（拟新增装配）、`src/core/agent-tools.ts`、`src/tui/runtime.ts` | 工具契约 + 闭包身份 → `Team`/`TeamTask`/`TeamMessage` 三工具与逐动作校验 | 缺参/未知 action/错误类型拒绝；非成员/跨团队/成员读他人邮箱拒绝；非 lead 不能 spawn/close；verifier 不能是 owner；工具不接受模型传入的 teamId/memberId | lead 工具调用创建团队与任务（脚本化直接调用工具 handler）；跨团队/成员越权调用被拒；成员工具表不含 `Team` 与再派发工具 |
| T5 消息邮箱、游标与提醒（AC-TEAM-MSG-01、AC-TEAM-MSG-02） | `src/team/store.ts`、`tools.ts`、`supervisor.ts`、`src/team/test/mailbox.test.mjs` | 邮箱 JSONL + 游标 → 点对点/广播、未读、ack、去重 | 重复 ack 幂等；ack 只能前进；未 ack 重读返回同 id；广播每成员一条共享 broadcastId；坏行跳过并记事件；收件人不存在拒绝 | 成员 A 发消息给 B，B 读取并 ack 后重启（新建 store 实例）不再返回；广播 3 成员各收到一次；lead 审计读取 B 收件箱不推进 B 游标 |
| T6 生命周期、成员派发与 AgentRegistry 扩展（AC-TEAM-LIFE-01、AC-TEAM-LIFE-02） | `src/team/supervisor.ts`、`member.ts`、`src/core/agent-runtime.ts`、`src/core/agent-tools.ts`、`src/tui/team.ts`、`src/team/test/supervisor.test.mjs` | AgentRegistry 现有并发/权限/取消/通知 → 成员身份、spawn/submit/stop、审批桥、预算与并发、reap | 超成员数/并发拒绝；权限档不得高于 lead；预算超限停止并 paused；成员 idle 后被消息/任务唤醒；`submit` 失败时重建 incarnation；reap 将非终态成员置 lost；审批超时按拒绝且成员不崩溃 | 脚本化 Provider 三成员并行运行并被监督器管理；停止成员传播到子代理；成员审批卡经 lead 网关批准/拒绝/超时；kill 进程重启后 `reap` 无孤儿，`resume` 重建；预算触发停止有事件 |
| T7 成员工作树与审查工作树（AC-TEAM-WT-01） | `src/git/worktree.ts`（拟新增 `createDetachedReviewWorktree` 等）、`src/team/member.ts`、`src/tui/team.ts`、`src/team/test/member-worktree.test.mjs` | SP009 worktree 原语 + workspace/exec 工厂 → 成员独立 cwd、分支、审查 checkout | 名称/分支冲突拒绝；越界路径拒绝；非 Git/分离 HEAD 报 `WORKTREE_UNAVAILABLE`；审查 commit 不属于仓库拒绝；清理只作用于授权路径；`read_only` 审查者不能运行测试时明确拒绝并提示档位 | 隔离 Git 仓中两成员各自 worktree 并行写文件：主工作区脏文件与暂存区不变、彼此不可见；`Bash` cwd 与 `@` 引用指向各自工作树；审查者在 detached 工作树检出成员提交，经审批桥运行真实测试 |
| T8 合并、清理与授权（AC-TEAM-WT-02、AC-TEAM-WT-03） | `src/tui/team.ts`、`src/team/member.ts`、`src/tui/worktree.ts`（复用合并/删除）、`src/tui/commands/builtin-team.ts`（拟新增）、`src/git/worktree.ts` | `prepareWorktreeMerge`/`mergeWorktree`/`prepareWorktreeRemoval`/`exitWorktree` + 团队核验状态 → `/team merge`、`/team remove` | 未核验/源目标不干净/Git 操作中/授权快照不符拒绝；冲突保留未合并路径；删除仅在非运行、无租约、授权匹配时执行；`--discard` 缺授权拒绝 | 隔离仓：成员提交 + 审查通过 → 确认后合并，主工作区保留无关改动；冲突时安全停下并可复核；拒绝清理不删任何目录；删除只影响授权工作树与分支 |
| T9 TUI `/team` 面板、`/tasks` 团队标签与通知（AC-TEAM-TASK-03 显示面、AC-TEAM-LIFE-01 可见面） | `src/tui/team-panel.tsx`（拟新增）、`src/tui/commands/builtin-team.ts`、`commands/index.ts`、`types.ts`、`app.tsx`、`runtime.ts`、`tasks-panel.tsx`、`src/tui/test/sp011-team-*.test.mjs` | 命令注册表/面板输入/通知渲染 → `/team` 六种入口、面板、类型标签 | 命令解析与参数校验；面板空态/团队详情/依赖与 owner 展示；`s`/`x` 需确认；取消确认不改变状态；团队行类型标签 | Ink 测试渲染面板并模拟按键；`/tasks` 中团队成员行显示「团队子代理 团队/成员」；submit/失败通知以系统消息渲染 |
| T10 三成员集成与真实 Provider 验收（AC-TEAM-LIFE-01、AC-TEAM-TASK-01、AC-TEAM-WT-01、AC-TEAM-WT-02 功能面） | `scripts/team/e2e-three-members.mjs`、`scripts/team/live-three-members.mjs`（拟新增，opt-in） | 全部实现 → 三成员真实并行、依赖、审查、合并与恢复证据 | 脚本化 Provider 端到端：两成员实现有依赖的两个功能 + 第三成员审查真实测试；篡改租约/依赖断言必须失败；审批拒绝/超时路径覆盖 | 真实模型与 Provider：3 个成员并行，任务唯一认领、依赖阻断、独立工作树、审查人运行真实测试并合并（命令审批由真实宿主确认，或以 full_access 无人值守运行）；记录请求数、token、耗时、冲突与恢复场景；不以脚本冒充 |
| T11 测试收口、文档与交付（全部 AC） | `SP/SP011/test-report.md`（拟新增）、四项 STATUS、迭代汇总、`docs/current-status.md`、`PRODUCT.md`、版本准备 | 实现 + T10 证据 → AC→文件→用例→命令/结果→证据 | — | `npm test` 与 `npm run merge:gate` GREEN；门禁回执与版本准备；按 buding-merge 规程合入 master 并推送（打标签/npm 发布不在授权内） |

T1→T2→T3 必须顺序完成（存储与域先稳定）；T4/T5 可并行；T6 依赖 T3、T4；T7 依赖 T6；T8 依赖 T7；T9 依赖 T4/T6；T10 依赖全部；T11 收口。任何任务范围变化（新增 AC、改数据模型或工具契约）必须先更新需求/设计并重新自审，格式修改不使批准失效。

已完成 T0、T1（13）、T2/T3（11）、T4（7）、T5（7）、T6（监督器 7 + Registry 扩展 5），团队层与核心扩展 50/50；全量单测 1516/1517 通过。提交 `47b4c8c`、`07df8d6`、`3a8bf59`、`eadc610`、`6c60716`；T7 工作树（7）、T8 合并/回收（7）、T9 TeamHost 与 `/team` 命令（命令 7 + 运行时 2）、T10 确定性三成员端到端（2 任务核验、2 次真实 `node:test` 审查、2 次合并）已完成；真实 Provider 三成员验收已 **PASS**（`sp011-live-4`，MiniMax-M3.1-Flash，4 成员、2 次独立审查、2 次合并、主工作区 `node --test` 通过）；`/team` 面板与 `/tasks` 团队标签已接入。下一步 T11：补齐真实崩溃/取消/消息恢复缺口或按证据边界登记，执行全量 `npm test`、`merge:gate`、文档与集成。

## 定向命令

现有命令（cwd 为仓库根）：

```bash
npm run build
node --test src/team/test/domain.test.mjs
node --test src/team/test/store-race.test.mjs
node --test src/tui/test/sp011-team-commands.test.mjs
npm test
npm run merge:gate
```

T1 起新增/可用：

```bash
node --test src/team/test/*.test.mjs          # 团队层单元与跨进程用例
node --test src/tui/test/sp011-team-*.test.mjs
```

T10 起（真实 Provider，需 `.env.e2e.local`；不入 `npm test`）：

```bash
node scripts/team/e2e-three-members.mjs --run-id sp011-e2e
node scripts/team/live-three-members.mjs --run-id sp011-live --members 3
```

真实 Provider 运行受既有请求/费用上限约束，触顶即停止并把受影响 AC 记 UNVERIFIED，写明恢复条件；重跑不用于提高通过率。

## 测试收口映射

| AC | 覆盖任务 | 单元用例 | 功能/端到端用例 |
| --- | --- | --- | --- |
| AC-TEAM-LIFE-01 | T4、T6、T9、T10 | 成员数/并发/预算拒绝；档位不得高于 lead；审批拒绝/超时后成员可继续或换策略；面板状态展示 | 真实 Provider 3 成员并行（审批由真实宿主或 full_access 完成）；TUI 查看成员与用量；超限停止原因可见 |
| AC-TEAM-LIFE-02 | T1、T6、T9、T10 | 停止传播、reap、resume 重建、关闭拒绝条件 | kill 进程后重启核对；lost 成员与过期租约不重复执行；未授权关闭/删除被拒且资源保留 |
| AC-TEAM-TASK-01 | T2、T3、T10 | 并发认领唯一；依赖 waiting/blocked 拒绝；依赖失败阻止后继 | 三成员真实运行中两成员抢同一任务仅一人成功；前置失败可见且后继不可执行 |
| AC-TEAM-TASK-02 | T2、T3、T6、T10 | 过期回收、旧 leaseId 拒绝、重复 submission 幂等、跨进程 kill 后接管 | 成员崩溃/租约过期后交接；重复进度/结果不覆盖；未核验不得 done |
| AC-TEAM-TASK-03 | T4、T6、T9、T10 | 取消鉴权；团队外拒绝；取消传播到成员 | 正确成员/发起者取消会停止对应运行；TUI 显示依赖、负责人、终态，入口与通用任务可区分 |
| AC-TEAM-MSG-01 | T5 | 重投/乱序/坏行/重复 ack/游标恢复 | 进程重启后未确认消息仍在、已确认不重复；广播每成员一次 |
| AC-TEAM-MSG-02 | T4、T5 | 跨团队/非成员拒绝；消息不改变权限与角色 | 恶意指令消息后工具仍拒绝提权与越界；不同团队消息互不可见 |
| AC-TEAM-WT-01 | T7、T10 | 命名/冲突/越界/审查 commit 校验；审查档位与命令审批 | 两成员独立 worktree 并行开发；主工作区脏区与暂存区保持；审查者真实运行测试（审批桥或 full_access） |
| AC-TEAM-WT-02 | T8、T10 | 未核验/不干净/冲突/授权不匹配拒绝 | 源/目标/差异/授权可核对；冲突安全停止；不自动丢弃或推送 |
| AC-TEAM-WT-03 | T6、T8、T10 | 回收前置条件与授权匹配；保留证据 | 取消/崩溃重启后按记录恢复；删除只作用于授权目标；失败显式报告 |

行为 AC 同时具备单元与功能证据；一次即绿的用例须核对确实能捕获对应行为；基础设施失败、零测试与全部 skip 不构成 RED 或 PASS。

## 完成事实

实施阶段逐项回填：实际变更文件、执行命令与 cwd、实际数量与结果、证据位置、缺口。T0 已完成（基线核对）；T1–T11 待执行。

## 复审重点

需要主动注入失败的路径：并发认领与锁接管竞态、假过期导致双执行、旧租约写入覆盖、依赖环与失败级联、重复 submission 覆盖、消息漏投/重复投递、跨团队越权、成员进程崩溃与孤儿、预算超限后的残留运行、成员审批拒绝/超时后挂起或越权、工作树越界与主工作区污染、合并冲突后的自动收尾、删除授权快照不符、TUI 确认被绕过、真实 Provider 用脚本冒充、`/tasks` 团队行与普通子代理混淆。

计划与设计同版；任一 AC 或范围变化须先更新需求正本并重新自审。

## 2026-12-01 团队 Agent 观测补充验证

1. 用真实 TUI runtime 和本地 OTLP 接收器证明原实现缺少成员会话、工具动作元数据和宿主操作观测。
2. 在 AgentRegistry 传递 Session tracer，验证并行回合的身份与父子层级。团队工具只记录枚举动作，验证内容关闭时无正文。
3. 接入 /team 命令、面板和后台系统事件，验证成功、取消、失败与预算终止。最后用本机 Langfuse v2 API 回查实际发送的观测，并复跑两条 SP011 端到端脚本。
