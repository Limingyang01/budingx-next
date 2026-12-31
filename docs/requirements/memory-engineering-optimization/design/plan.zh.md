# 记忆系统工程优化实施计划

## v2.1 · 从 39946f15 继续

目标是补齐 [五项复核条件](../README.md)。工作目录为仓库根目录。设计与计划同版自审通过。对照参考主循环、调用裁剪及工具审批，先复现，再实施，最后由主检出统一构建和验证。

- [x] T12 · AC-45、I-12。修改 `src/core/agent-runtime.ts`、`src/tui/runtime.ts`、`memory-settings.ts`、`memory-manager.ts`，新增只读适配器。消费父配置、策略和子身份，产出裁剪后的只读工具和审计。验证普通、后台与团队、越权和动态撤销，运行 `node --test src/tui/test/*memory*.test.mjs`。
- [x] T13 · AC-46、L-03。修改 `src/tui/runtime-memory.ts`、`src/core/session.ts`、`memory-context.ts` 等，新增候选工具。消费本轮直接输入和可核对来源，经真实写入门控生成带元数据的项目记忆。验证用户自然表达、引用、伪造、拒绝、重复、取消和错误回合。运行 `node --test src/tui/test/*memory*.test.mjs`。
- [x] T14 · AC-47、W-03。修改 `src/tui/scratchpad.ts`、`src/tui/memory-tools.ts`，从清单行和审批生成原子更新，运行 `node --test src/tui/test/scratchpad.test.mjs`。
- [x] T15 · AC-48。修改 `src/tui/memory-projection.ts`、`src/core/context-pressure.ts` 和 `session.ts` 的装配段，消费召回模式和消息边界，验证两种协议的前缀、计量和配对。运行 `node --test src/tui/test/*memory*.test.mjs src/core/test/*context*.test.mjs`。
- [x] T16 · AC-49。完成 T12 至 T15 后从 `npm run build` 产物运行独立的 `scripts/eval/memory-live.mjs` 对照，复核上游及身份隔离。运行 `npm test`、`npm run test:install`、`node --test scripts/eval/memory*.test.mjs` 及可用平台实测。核对说明书、状态、命令、制品、源文件和远端。仅交付指定集成分支。

## v2.0 实施计划 · 0.13.6_base

从仓库根目录执行，按 [v2.0 设计](design.zh.md) 和[需求](../README.md)分工。共用 `src/storage/project-memory.ts` 与 `src/core/transcript.ts` 类型，TUI 负责装配，Core 依赖注入。每项先构造失败回归，构建后重跑并核对实际断言。

- [x] T6 存储 · AC-13–19、32–38。在 `src/storage/project-memory.ts`、`memory-lock.ts` 及相邻模块完成主题索引、作用域、检索和生命周期。运行 `node --test src/storage/test/*memory*.test.mjs`，覆盖并发、损坏、权限、恢复冲突和旧格式。
- [x] T7 记忆操作 · AC-12–15、30–34。用 `src/tui/memory-tools.ts` 和工作集模块实现有来源的工具、scratchpad、自动规则及交接。独立的本地管理入口支持用户控制。运行 `node --test src/tui/test/*memory*.test.mjs`。
- [x] T8 请求装配 · AC-01–05、11、33、39–40。在 `src/core/session.ts`、`context-pressure.ts`、`src/tui/runtime.ts` 和 `panels.tsx` 接入低权限投影、预算、刷新和诊断。抓取两种协议的实际请求，覆盖超长、禁用、清空与权限变化。
- [x] T9 会话和分支 · AC-06、25–26。在 `src/storage/session-store.ts`、`session-transcript.ts` 和 `src/tui/commands/builtin-session.ts` 支持分支查看、切换与摘要。用临时目录验证跨进程恢复、分支隔离和失败回滚。
- [x] T10 压缩 · AC-07–11、27–29。在 `src/core/context-budget.ts`、`compact-summary.ts` 和 `session.ts` 适配分段、摘要校验、用量及恢复元数据。运行 `node --test src/core/test/*compact*.test.mjs`，验证配对、失败、取消和多次压缩。
- [x] T11 来源和评测 · AC-20–24、41–44。核检固定上游许可与制品，使用合成测试数据重复评测。运行 `npm run build`、`npm test`、`npm run test:install` 与文档核对，更新说明书和迭代记录，中文提交推送并验证分支。 [本轮结果与待实测项](../STATUS.md)。

## v1.0 · 基础闭环原计划

> 对应设计：`design.zh.md` v1.0
> 原实施分支为 `feature/SP013/0.13.6-memory-optimization`，已合入 `0.13.6_base`。
> 下列为基础闭环的原计划。后续优化直接在 `0.13.6_base` 进行。当前证据和未满足项见 [STATUS](../STATUS.md)。

## T1 存储身份与并发写保护

- AC：MEM-01、MEM-02、MEM-03、MEM-04、MEM-08
- 文件：`src/storage/project-memory.ts`、`src/storage/memory-lock.ts`、`src/storage/test/project-memory.test.mjs`、新增跨进程 fixture
- Consumes：现有 `ProjectMemory`、`private-file.ts`、`atomic.ts`
- Produces：平台语义项目 key、记忆文件锁、更新/恢复/搜索 API、兼容旧 Markdown 的新字段
- 验证：定向 storage tests、并发子进程测试、损坏和凭据负向用例

## T2 Core 工具契约与 TUI memory adapter

- AC：MEM-07、MEM-08、MEM-09、MEM-10
- 文件：`src/tui/memory-tools.ts`、`src/core/tools.ts` 如需最小类型扩展、`src/tui/runtime.ts`、`src/tui/test/memory-tools.test.mjs`
- Consumes：`ToolHandler`、`PermissionPolicy`、`ProjectMemory`
- Produces：七个 memory tools、bounded result、强制审批、coordinatorOnly 隔离
- 验证：工具 schema、真实 dispatch、审批和子代理工具表测试

## T3 请求上下文接入

- AC：MEM-05、MEM-06、MEM-12
- 文件：`src/tui/runtime.ts`、`src/core/session.ts`。实际请求形状用例为 `src/tui/test/runtime-memory.test.mjs`。
- Consumes：`resolveSystemContext`、系统 context cache、Provider fixture
- Produces：项目/会话记忆快照、hash 稳定前缀、记忆读取失败降级和诊断
- 已验证 Provider fixture 请求包含项目记忆，未改内容时连续两次系统消息字节相同。读取失败继续执行与诊断保留为待验收项。

## T4 移除旧命令与文档同步

- AC：MEM-11
- 文件：`src/tui/commands.ts`、`src/tui/commands/builtin-permission.ts`、`src/tui/commands/types.ts`、`src/tui/app.tsx`、`src/tui/render/completion.ts`、`PRODUCT.md`、相关命令测试
- Consumes：现有 command registry、help、completion 和产品说明
- Produces：无 `/memory` 用户入口，旧文件仍由 storage 读取
- 验证：命令注册、帮助、补全、产品文档和 storage 迁移回归

## T5 回归与交付

- 先执行 T1 至 T4 定向测试，再执行 `npm run build`、`npm run test:unit` 和适用的 `npm run merge:gate` 检查
- 记录 baseline 的两个临时 Git 集成失败以及重跑结果，不能把首次全量失败改写为 PASS
- 检查 `git diff --check`、模块边界、依赖变化、制品内容和本轮 scoped diff
- 创建中文提交并推送 `feature/SP013/0.13.6-memory-optimization`
- 交付记录写明测试数量、失败和重跑结果、远端 SHA、未实现的总需求后续条目和未验证项
