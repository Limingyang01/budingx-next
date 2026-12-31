# 文档导航

**开发分支 `0.13.6_base`** 整合桌面、会话和记忆优化。查看和切换模型用 `/models`。本分支的功能见 [SP013 进度](../SP/SP013/requirements-summary.md)和[产品说明书](../PRODUCT.md)。

**npm `latest` 为 0.13.5（SP013）**。2026-12-28 发布，公开来源记录对应 `b4074ea`。发布作业结论为失败，官方源已确认版本和完整性摘要，仓库台账仍为 `prepared`。下一步是核对并同步回执。[0.13.5 核对记录](../release-notes/v0.13.5.md#发布状态)

**0.13.4（SP013）此前已发布。** Windows 默认使用内置桌面引擎，支持普通会话工具调用、应用授权和按需启动。已核验签名、来源证明及隔离安装。 [发行说明](../release-notes/v0.13.4.md) · [发布运行 #61](https://github.com/Limingyang01/budingx-next/actions/runs/49498815968)

0.12.3 此前已发布，修复工具回合的缓存复用和 CLI 用量统计。[发行说明](../release-notes/v0.12.3.md) · [真实端点对照](../SP/SP012/prompt-cache-hit-rate/STATUS.md#真实端点对照)

0.12.2 此前已发布，包含通用大模型提示词缓存、CLI 命中率和三桶用量。[发行说明与发布回执](../release-notes/v0.12.2.md)

0.12.0 交付了 SP012 浏览器操作与团队管理。 [发行说明](../release-notes/v0.12.0.md) · [SP012 需求与进度](../SP/SP012/requirements-summary.md)

0.11.2 此前已发布。 [发行说明与正式回执](../release-notes/v0.11.2.md)

budingx-next 当前交付独立终端 Coding Agent。产品功能、使用方式及当前限制见 [产品说明书](../PRODUCT.md)。

0. [产品说明书](../PRODUCT.md)：面向使用者的产品事实入口——版本号、按迭代归类的功能表、使用说明、已知限制与版本历史；产品变更须同步更新它。
1. [当前状态](current-status.md)：已有资产、未实现内容及真实验证范围。
2. [产品目标](product-brief.md)：用户确认目标、建议 MVP 与待决定项。
3. [独立实现与复用边界](independent-development.md)：参考实现定位（未开源参考仍读机制不抄代码；MIT 开源实现可按许可照搬复用）、来源台账、许可声明及开发隔离。
4. [架构与依赖边界](architecture.md) 介绍当前模块、会话持久化、模型协议和宿主契约。
5. [开发指南](development.md) 收录本地开发、构建、测试与打包命令。
6. [文档约定](documentation.md)：需求、设计、计划、证据和历史材料的身份。
7. [迭代路线图](iteration-plan.md)：r8 当前 SP001–SP016 的目标、依赖与验收门槛，TUI 单端交付及通用宿主契约。
8. [SP 管理与模板](../SP/README.md)：统一按迭代及功能/优化记录。
9. [SP001 迭代汇总](../SP/SP001/requirements-summary.md)：能力基线、核心边界与发布范围（规格轮，已验收，未启动实现）。
10. [迁移记录](migration/README.md)：本次取舍、来源和检查结果。
11. [剩余 SP 参考复刻排查](reference-tui-replication-audit.md)：对照参考仓 TUI 的逐轮排查、缺口与独立实现周旋点（r1 draft 待审）。
12. [TUI 还原度差距基线](tui-fidelity-gap-baseline.md)：对照参考仓的规模差距、分层差距、落地机制与 P0–P3 优先级；还原度判定口径（结构覆盖率 + 行为用例）。
13. [TUI 命令路线图](tui-command-roadmap.md) 覆盖 40 个内置命令、交互按键与管道差异。
14. [集成门禁与自审流程](integration-gate.md)：2026-11-17 委托——Agent 自审、交叉验证门禁 GREEN 才合入 master、自动化命令与报告。
15. [Computer Use 开源调研](requirements/computer-use-research/research.md)：SP013 前置调研——开源 CU 能力上限、Codex CU 边界、Windows 执行层选型、效果门槛；不授权开发。
16. [SP013 桌面操作、会话与记忆优化](../SP/SP013/requirements-summary.md) 汇总 Windows 和 macOS 执行能力、0.13.6 开发进度及验收证据。
17. [参考仓 Computer Use 实现盘点](requirements/computer-use-research/reference-implementation.md)：参考副本确有 vendor CU（Codex 风格 20 工具 + pyautogui/mss helper），但无 LICENSE、不可复制；只读机制。
18. [macOS Computer Use 前置调研：Peekaboo 作为执行层来源](requirements/computer-use-research/macos-peekaboo.md)：MIT 自动化核心可源码进仓，但只裁剪 AutomationKit/AXorcist 等并自建 helper；沿用现有命令/权限页/平台无关工具面，不依赖上游，不授权开发。
19. [记忆系统工程优化需求](requirements/memory-engineering-optimization/README.md) 记录三层记忆、固定上游与验收目标。子代理授权、模型提议、逐轮召回与 Pi 实机对照见[验证记录](requirements/memory-engineering-optimization/STATUS.md)。

开发约定见 [AGENTS.md](../AGENTS.md)，开发技能入口见 [skills/README.md](../skills/README.md)，第三方许可见 [声明](../THIRD-PARTY-NOTICES.md)。

规划配套必读：[Agent 能力与验收矩阵](agent-capability-matrix.md)、[TUI npm 一键发布方案](npm-release-plan.md)、[剩余 SP 参考复刻排查](reference-tui-replication-audit.md)。

完整替代必读：[高级能力功能拆分与验收](advanced-capabilities-plan.md)。

首发使用与交付：[TUI README](../src/tui/README.md)、[版本管理](versioning.md)、[首发状态](requirements/tui-bootstrap/STATUS.md)。

上一补丁为 [0.9.1](../release-notes/v0.9.1.md)（主循环、上下文、子代理与技能更新）。上一版本为 [0.9.0 · TUI 独立交付和 npm 发布工程](../release-notes/v0.9.0.md)。此前 [0.8.0 · 多端架构入口与共享边界](../release-notes/v0.8.0.md)（SP008，由 [运行 #45010118350](https://github.com/Limingyang01/budingx-next/actions/runs/45010118350) 发布）、[0.7.0 · Agent 质量与扩展](../release-notes/v0.7.0.md)（SP007，由 [运行 #27](https://github.com/Limingyang01/budingx-next/actions/runs/44921288352) 发布），进度见 [SP009 迭代汇总](../SP/SP009/requirements-summary.md)。历史发布见 [0.6.0 发行说明](../release-notes/v0.6.0.md)、[0.5.4 发行说明](../release-notes/v0.5.4.md)、[0.5.3 发行说明](../release-notes/v0.5.3.md)、[0.5.2 发行说明](../release-notes/v0.5.2.md)和 [0.5.0 发行说明](../release-notes/v0.5.0.md)。

源码模块组织见 [仓库布局](repository-layout.md)。

构建与发布手册：[GitHub Actions + npm Trusted Publishing](github-actions-npm.md)；Agent 执行入口：[buding-npm-release](../skills/buding-npm-release/SKILL.md)。
