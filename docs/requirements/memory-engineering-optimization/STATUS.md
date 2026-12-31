# 记忆系统工程优化状态

## v2.0 · 三层记忆工程

用户要求先处理八项问题，完成后由用户评估。按指定分支 `0.13.6_base`（`91f87bc`）直接实施、验证并推送。需求与[设计 v2.0](design/design.zh.md)已自审，保留旧文件、用户授权和回合边界，按[计划 T6–T11](design/plan.zh.md)执行。实现和效果待核实。

| 项 | 值 |
|---|---|
| 迭代 | SP013 · 0.13.6 |
| 当前分支 | `0.13.6_base`，后续优化直接在该分支进行 |
| 开发工作树 | 原记忆优化工作树已移除，使用主检出目录 |
| 基线 | `7f26fba3bf68fa943797f8be70d347c000e553ae` |
| 生命周期 | 基础闭环已集成，三层总需求部分完成 |
| 范围 | 基础闭环以 MEM-01 至 MEM-12 为设计目标，验收差距见下表 |
| 合并 | 记忆分支 `9389e9a` 经 `7ecf12a` 合入 `0.13.6_base`，随后 `1682455` 合入桌面与会话优化 |
| 基础实现 | `866b49a01b76e5a4ba8e22f3cd80a0690dd1e1b0` |

## 2026-12-31 · 集成分支复核

项目和会话记忆已可存储、检索、更新、归档删除及恢复，已验证记忆工具与 Provider 请求装配。完整三层工程仍有缺口。下一轮先处理独立预算和消息角色，再补作用域、主题索引、自动写入与压缩交接。[总需求与优先级](README.md#2-当前状态与缺口0136_base) · [上游来源台账](README.md#源码复用台账2026-12-31)

| 核对项 | 当前代码与证据 | 待完成 |
| --- | --- | --- |
| 注入与计量 | 用临时 home、启用持久化的 `createAgentRuntime` 和 Provider fixture 写入 2 条项目记忆、1 条会话记忆。每条正文含 2,600 次“ 清单 ”。3 条正文均进入 `system` 消息。提交首条提示前，`context.budget().estimatedTokens` 在写入前后均为 0，`memory.snapshot` 明细为 19,641 个估算 token（含临时路径，数值会变）。 | `memoryContextText()` 遍历全部条目。`trust="untrusted"` 是文本标记。交互式 `/context` 仅显示固定的 System、Tools 估值和历史估算，未展示内部记忆分项。应验证低权限角色、独立预算和请求对账。普通回合的 `requestPressure` 已单独使用完整请求及可复用的 usage 锚点。 |
| 容量 | `write()` 限每个文件 200 条，单条正文最多 20,000 个 UTF-16 码元。按两份文件写满估算，正文合计可到 8,000,000 个码元，另有标题和元数据。 | 这些是写入限制。恢复路径和外部编辑的数据还需单独校验，不能用该估值充当请求预算。 |
| 检索与诊断 | `memory_search` 按空白分词，标题命中权重 3、正文 1，同分按时间及 ID 排序。默认 5 条，最多 10 条。 | MEM-07 的命中原因、MEM-12 的读取失败降级与诊断仍缺完整证据。 |
| 恢复与审批 | 主文件和归档分别原子替换。后写失败时尝试回写主文件。`restore()` 校验 ID 冲突，直接使用归档条目。 | MEM-08 恢复时重新校验凭据样式、容量，以及跨文件崩溃一致性均待验证或补齐。 |
| 来源与评测 | `runtime-memory.test.mjs` 在 Provider 接口处捕获请求，`memory-tools.test.mjs` 检查工具行为。 | 真实外部模型、多轮跨分支任务和与 Pi 同语料 A/B 均为 UNVERIFIED。 |

## 授权来源

- 用户要求从当前 0.13.6 功能分支创建独立 worktree 开发，保护当前未提交内容。
- 用户要求先提交并推送记忆需求文档，再按 SDD 开发。
- 初始交付限定为功能分支。后续用户指定合入 `0.13.6_base`、移除工作树，并明确后续优化直接在该分支进行。

## 基线验证

- `npm ci --ignore-scripts --no-audit --no-fund` 已完成。
- `npm test` 首次运行记录 2375 tests、2368 pass、5 skipped、2 fail。
- 两个失败出现在团队集成临时 Git 提交步骤，单独运行 `node --test src/team/test/team-integration.test.mjs` 后 11/11 通过。
- 现有 project-memory PM-01 至 PM-08 在全量测试中通过。

## 原功能分支阶段记录

- 需求审核 ✅
- Graphify 源码定位 ✅
- 设计文档 ✅
- 实施计划 ✅
- 项目与会话记忆基础实现 ✅，验收差距见集成分支复核
- 定向测试 ✅
- 全量验证 ⚠️（1 个 Windows PowerShell AuthorizationManager 环境失败）
- 提交 ✅
- 推送 ✅

## 实现内容

- `projectKeyOf()` 按文件系统语义处理大小写和 realpath。
- `MemoryFileLock` 使用私有 O_EXCL 锁，保护项目/会话记忆的读改写操作。
- `ProjectMemory` 增加关键词检索、更新、可恢复删除、恢复归档和更新时间元数据。
- runtime 将记忆带入 `system` 上下文。同一输入内容的连续请求中，前缀字节一致。角色与预算限制见本页集成复核。
- 新增 `memory_read`、`memory_search`、`memory_write`、`memory_update`、`memory_forget`、`memory_restore` 和 `memory_status`。
- 移除 `/memory` 的帮助、补全、注册、处理器和产品当前命令说明，旧文件继续作为迁移来源。

## 原功能分支验证结果

- `npm run build` PASS。
- `npm run test:checks` PASS。
- 记忆、命令、runtime 及会话恢复定向回归 66/66 PASS。
- 完整 TUI 命令回归 329/329 PASS。
- `npm run test:unit` 2377 tests，2371 PASS，5 SKIP，1 FAIL。
- 唯一失败为 `src/tui/test/engine-package.test.mjs` 的 Windows PowerShell `AuthorizationManager` 阻断，发生在 native helper 私有数据根验证，和本轮记忆改动无关。

原功能分支曾核对到 `eca3678f153c2e54f2c6c587934eac50297e162d`，回执记录提交为 `9389e9a`。后续合并见页首。
