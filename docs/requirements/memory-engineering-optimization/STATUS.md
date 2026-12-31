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

### v2.0 实测 · 2026-12-31

实现提交 `c3f771ed7dab228aaea72f7c35c2f453236ba076`。Windows，Node 22.22.0，隔离 home，固定 Pi 1.12.0 与 pi-memory 0.4.2 的源码片段。三个重复轮次均使用相同顺序和预算。冻结实现之后追加 14 条新问题，包括 2 条负例，见 [verificationQueries](../../../scripts/eval/memory-field-cases.mjs)。语料 SHA-256 为 `2eca9920603cd2ab50974e1eedc9ebebef3941171550eaefd5248eecb238e4e6`。复核报告与 18 个编译模块的摘要一致。

| 组件指标 | 第一轮 | 第二轮 | 第三轮 |
|---|---|---|---|
| 14 题开发集，正确返回 / 应返回 ID | 13/13 | 13/13 | 13/13 |
| 18 题中英文自然问法，正确返回 / 应返回 ID | 17/17 | 17/17 | 17/17 |
| 冻结后新增 14 题，正确返回 / 应返回 ID | 13/13 | 13/13 | 13/13 |
| 三组各自的 precision / recall / MRR | 1 / 1 / 1 | 1 / 1 / 1 | 1 / 1 / 1 |
| 三组共 7 条负例错误召回 | 0/7 | 0/7 | 0/7 |
| 上游 15 题静态上下文含预期关键词，Pi / 本仓 | 13 / 13 | 13 / 13 | 13 / 13 |
| 上游 15 题，显式 workspace 检索 Top 3 含预期关键词 | 15/15 | 15/15 | 15/15 |
| 跨项目泄漏探针，包含 5 个隔离范围并另验全局正对照 | 0/5 | 0/5 | 0/5 |
| 本仓跨进程压缩、恢复和继续请求的工作集哈希 | 一致 | 一致 | 一致 |

每轮 38 次序列化请求，共 114 次，传输层使用合成 SSE。覆盖 OpenAI、Anthropic、压缩摘要以及新进程恢复。两边静态上下文均缺少 `older_orm` 和 `older_monorepo` 的预期关键词，显式跨 31 天检索后本仓可找到相应材料。上游题库按原评分口径寻找任一预期词，存在常用词偶然命中的可能。14 项独立评测测试加 1 项冻结后验证共 15/15，通过脚本检查。

设计时登记的两个指标只支持组件结论。第一组 11 个正例直接调用检索时，本仓命中 11/11，固定上游 `searchRelevantMemories` 在 `qmdAvailable=false` 时返回空，命中 0/11，precision 无分母。对同一组 14 条提示，包含记忆正文的系统角色消息本仓 0/14，固定上游 `before_agent_start` 返回的系统提示 14/14。两边在提供相同摘要后的活动路径与保留工具步骤投影均符合预期。真实服务、外部检索、模型作答和完整 PB-01 至 PB-10 等价仍需独立验证。

| 本机耗时，毫秒 | 样本数 | P50 | P95 |
|---|---:|---:|---:|
| 恢复进程启动至 runtime 就绪 | 3 | 523.1 | 550.4 |
| 会话恢复 | 3 | 21.3 | 24.5 |
| 稳定预览，每组 10 次取均值 | 3 | 11.0 | 12.3 |
| 本地存储检索 | 42 | 2.2 | 8.8 |
| 本地写入 | 33 | 34.2 | 53.8 |
| 恢复归档 | 3 | 25.8 | 39.1 |
| 合成摘要与交接 | 3 | 443.6 | 463.5 |
| 带待办的退出交接 | 3 | 382.6 | 384.0 |

计时与本地回归并行。P95 用 nearest rank，3 样本时取最大值。真实缓存命中率、费用和线上模型延迟为 UNVERIFIED。

**容量复核**。在临时目录准备项目和会话两份旧格式文件，各 200 条，每条 20,000 个字符。共 8,000,000 字符、24,031,980 字节。两次常规请求均选中 10 条，快照 6,068 字节、估算 1,921 token，哈希一致。系统消息和 Anthropic 顶层 system 的正文标记计数均为 0。两次合成回合分别耗时 610、552 ms。旧格式在首个成功变更前仍需解析原文件。

**安装与说明书**。本地打包安装成功，包清单为 0.13.5。用仅含临时 home 的环境和空 PATH 执行 16 次已安装 CLI，验证管理帮助、写入、读取、更新、归档、恢复、清除、导出失效、开关与管道诊断。加载安装包内的九个记忆工具、分支与压缩模块，实测自动写入、待办、工作区检索、快照和退出日志。包内两份 MIT 原文核对一致。根 README、包 README、产品说明书、架构、命令路线图和导航已同步。产品说明书补齐六个范围、开关、数据路径、迁移、恢复期限、预算、分支与桌面反馈。

**复核修正**。早期失败集中在旧单段摘要 fixture、分支回合归属、相同调用 ID 的隔离、跨日查找、已完成待办、同分类决策误覆盖与旧版分叉的用量去重。一次临时 Git worktree 枚举失败，整组 66 个定向测试复测通过。最后补测带 UTF-8 BOM 和 CRLF 的旧文件时发现备份少了 BOM，现按字节保留原始文本，在解析时处理前缀。

### 交付检查

- 代码 `c3f771ed7dab228aaea72f7c35c2f453236ba076` 已推送到 `origin/0.13.6_base`，`git ls-remote` 实查一致。随后仅追加评测样本、评测断言及验收记录。
- `npm test` 全量共 2,799 项，2,794 通过、0 失败、5 跳过。覆盖 skills 11、spec 11、产品单测 2,578、Langfuse 110、制品 79、集成工具 10。模块边界检查通过。4 项 Windows 隔离桌面和 1 项文件权限测试跳过。
- `npm run test:install`、`npm run spec:check`、`npm run skills:check`、`npm run version:check`、`git diff --check` 通过。双语帮助、交互与管道、菜单和四份使用文档均覆盖 40 个内置命令。
- `node --test scripts/eval/memory-eval.test.mjs` 单独 15 项通过。三轮离线组件基准每轮 46 个带条目标注的查询、15 个上游问题。真实桌面、付费模型、完整 Pi 宿主与线上发布均为 UNVERIFIED。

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
