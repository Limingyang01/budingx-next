# 记忆系统工程优化状态

## v2.0 · 三层记忆工程

用户指定直接在 `0.13.6_base`（`91f87bc`）优化。三层记忆的[设计](design/design.zh.md)与[计划](design/plan.zh.md)自审后在 `f588790` 先行推送。以下记录对应本轮源代码，历史基础闭环另列在后面。

### 验收范围与复核

| 验收 | 实现与验证 | 证据边界 |
|---|---|---|
| AC-01–05、11、33、40 | 常规请求使用单独的用户级记忆快照。预算含工具、媒体、规则、历史和工作集。回归验证两种协议、窗口上限、过长正文、稳定哈希、清除、审批、复用工具 ID 和同轮清除。只读权限下模拟模型根据记忆请求 Write，文件写入被拒绝。 | [实际请求与权限](../../../src/tui/test/runtime-memory.test.mjs) · [协议检查](../../../scripts/eval/memory-eval.test.mjs)。传输为合成 SSE。 |
| AC-06–10、25–29 | 会话树、派生、按分支恢复、摘要交接、超长回合分段、连续压缩、文件来源、未知工具状态与费用归属。校验失败、超时和取消时保留历史。历史分支与失败回合均有回归。 | [分支](../../../src/storage/test/session-tree.test.mjs) · [命令](../../../src/tui/test/session-tree-commands.test.mjs) · [压缩](../../../src/core/test/compaction-v2.test.mjs) · [统计](../../../src/tui/test/sp007-diagnostics.test.mjs)。覆盖本地进程重启，模型答题质量待验。 |
| AC-12–15、30–32、34、39 | 自动保存明确偏好、纠正、项目决策与下次交接，验证开关、权限、相同分类下不同决策、候选版本冲突。九个工具和管理 CLI 提供清单、检索和生命周期操作，检查历史日期、超时与降级。 | [工具](../../../src/tui/test/memory-tools-v2.test.mjs) · [取消](../../../src/tui/test/memory-tools-choice.test.mjs) · [管理](../../../src/tui/test/memory-manager.test.mjs)。自动提取依赖本地规则。直接的本地设置与索引读取仍为同步 I/O，设备挂起的硬时限为 UNVERIFIED。 |
| AC-16–19、35–38 | 真实临时 Git 仓库验证工作树共享、克隆隔离、嵌套仓库和跨进程互斥。覆盖旧版迁移、无损备份、更新过期、损坏、重试、归档期限、清除、受管导出与权限。记忆工具标记为主 Agent 专用。 | [存储](../../../src/storage/test/memory-v2.test.mjs) · [真实进程与工作树](../../../src/storage/test/memory-mutations.test.mjs)。Windows 执行。完整 Linux、macOS 和跨团队授权矩阵为 UNVERIFIED。 |
| AC-20–24 | 命令注册、帮助、补全、管理入口、打包内容和两份原 MIT 许可。 | [来源与适配](README.md#源码复用台账2026-12-31) · [制品检查](../../../scripts/release/computer-assets.test.mjs)。在本地开发制品验证，正式发布另行核验。 |
| AC-41–44 | 固定 Pi 及 pi-memory 源码的组件对照、离线检索、跨进程、序列化请求与安全探针。 | 真实 Pi 宿主、qmd 和同模型 A/B 仍为 UNVERIFIED。产品整体等价与超越结论待实测。 |

### v2.0 评测方法

从根目录执行 `npm run build`，首次运行 `node scripts/eval/memory-eval.mjs --prepare` 取得固定提交、逐个校验摘要并保留两份许可。运行 `node --test scripts/eval/memory-eval.test.mjs` 及 `node scripts/eval/memory-eval.mjs`。报告、每轮指标、命中 ID、缺失与误召回样本写入忽略目录 `artifacts/mem-v2-eval/run-*/`。语料、评分与版本锁见[评测脚本](../../../scripts/eval/memory-eval.mjs)和[输入校验](../../../scripts/eval/memory-pi.mjs)。

两组回归集分别有 14 条与 18 条问题。后者最初 precision 0.44、recall 0.647、MRR 0.59375，错误召回率 1。加入中文分词、中英文近义词和多词覆盖率排序后继续用作开发回归。固定上游 25 条记录、15 个问题按原标签判定证据中是否出现期望关键词。首次本仓启动快照 13/15，主动搜索 11/15，合计 14/15。随后修复英文助词、缩略词复数和常用软件术语召回，三组均按已调优语料记录。

### 历史 · v1.0 基础闭环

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

## 2026-12-31 · 集成分支实施前复核（历史）

以下是 `91f87bc` 的复核结果。现行状态见本页 v2.0 验收与[总需求](README.md#2-当前状态与缺口0136_base)。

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

## 原功能分支实现内容（历史）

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
