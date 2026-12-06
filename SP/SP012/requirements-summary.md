# SP012 · 浏览器操作

状态：已合入 master，0.12.1 已发布到 npm `latest`｜更新：2026-12-04｜输入基线：master `01ea04e`（npm 0.11.2 已发布）｜功能分支：`feature/SP012/browser-operations`

本轮依据[路线图 r8](../../docs/iteration-plan.md#迭代总表)的 SP012 行与[高级能力计划](../../docs/advanced-capabilities-plan.md#sp012--浏览器操作)：交付 browser-session、page-actions、browser-artifacts，并承接 [SP010 交接](../../SP/SP010/core-reliability/readiness.md)的 R-05（工具返回图片只有元数据进模型），新增 tool-image-results。范围 USER_CONFIRMED（路线图与高级能力计划）；技术方案、AC 与实施拆分为 MODEL_PROPOSED，随设计文档审阅。

## 本轮目标与边界

- 目标：在 TUI 宿主中真实驱动本机 Chromium 系浏览器完成「导航 → 定位 → 点击/输入/选择/滚动 → 等待 → 截图/上传/下载」的闭环；会话隔离、权限与不可信内容可控，失败与断连可诊断；截图等工具图片可进入模型上下文。
- 不包含：Computer Use（SP013）；定时任务（SP014）；全能力制品打包与组合验收（SP015）；Desktop/VS Code/远程/IM（范围外）；参考仓无实现的浏览器行为不宣称对齐。
- 输入基线：master `01ea04e`，TUI 0.11.2；本机已安装 Chromium 系浏览器（本仓验收机存在 Edge 与 Chrome），没有安装时按错误码明确失败，不用网页抓取冒充。
- 依赖与启动条件：SP010 中期基线；Node.js ≥ 22.18 内建 `WebSocket`/`fetch`；不新增运行时 npm 依赖；浏览器二进制由用户环境提供，不随 npm 包分发。
- 计划/批准身份：功能范围 USER_CONFIRMED；技术方案、AC、任务拆分 MODEL_PROPOSED；设计文档为 Agent 自审对象，用户要求按审核结果修订并直接实施。

## 需求索引（迭代进度入口）

每阶段完成或停等时更新本表；断线或换会话的 Agent 先读本表，再进对应 STATUS 续接。

| 功能/优化目录 | 来源 / 身份 | 验收目标 | 责任范围 | 阶段 | 需求 / 设计 / 计划 / STATUS | 验证 | 集成状态 | 下一步 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| browser-session | 高级能力计划 SP012；路线图 SP012 行 | 隔离浏览器会话、导航与就绪、断连诊断、空闲回收、宿主边界（AC-BS-01～09） | 新增 `src/browser/`（cdp、launcher、manager、url-policy、config、命令入口） | 实施及定向验收完成 | [需求](browser-session/requirements.md) · [状态](browser-session/STATUS.md) | 见[验收报告](test-report.md) | 功能分支 | 发布由维护者操作 |
| page-actions | 高级能力计划 SP012；CAP-L2-15 | 定位/点击/输入/选择/滚动/弹窗/新页；过期定位不误点；页面内容不授权（AC-PA-01～11） | `src/browser/`（page、snapshot、actions、grants、intercept） | 实施及定向验收完成 | [需求](page-actions/requirements.md) · [状态](page-actions/STATUS.md) | 见[验收报告](test-report.md) | 功能分支 | 同上 |
| browser-artifacts | 高级能力计划 SP012 | 截图、上传/下载约束、证据链与清理（AC-BA-01～06） | `src/browser/`（artifacts、image）＋ `src/imaging/` | 实施及定向验收完成 | [需求](browser-artifacts/requirements.md) · [状态](browser-artifacts/STATUS.md) | 见[验收报告](test-report.md) | 功能分支 | 同上 |
| tool-image-results | SP010 readiness R-05 交接 | 工具结果图片契约、模型映射、转录恢复与回归（AC-TI-01～07） | `src/core/`（tools、events、session、normalize）＋ provider 适配器 | 实施及定向验收完成 | [需求](tool-image-results/requirements.md) · [状态](tool-image-results/STATUS.md) | 见[验收报告](test-report.md) | 功能分支 | 同上 |
| team-management | 2026-12-02 用户追加 | 用户级团队发现、复用、歧义选择；确认后清理团队工作树 | Team 工具、团队存储、Git 维护、TUI | 实施及定向验收完成 | [需求](team-management/requirements.md) · [状态](team-management/STATUS.md) | 见[验收报告](test-report.md) | 功能分支 | 同上 |
| prompt-cache-hit-rate | 2026-12-05 用户追加 | 通用大模型前缀缓存命中率优化 + 底部实时 `缓存命中 xx.xx%` + 用量三桶（PC-01～PC-14） | `src/core`（usage/分段/指纹）＋ `src/provider`（归一/断点）＋ `src/tui`（页脚/统计） | 已合入 master，0.12.2 准备中 | [需求](prompt-cache-hit-rate/requirements.md) · [设计](prompt-cache-hit-rate/design/design.zh.md) · [计划](prompt-cache-hit-rate/design/plan.zh.md) · [自审](prompt-cache-hit-rate/design/review.zh.md) · [状态](prompt-cache-hit-rate/STATUS.md) | 见[验收报告](prompt-cache-hit-rate/test-report.md)（PC-13 live 因 402 UNVERIFIED） | master `9cc6ca6` 已推送 | 维护者触发 0.12.2 发布；额度恢复后补 live ≥92% |

设计正本：[design.zh.md](design/design.zh.md)。计划正本：[plan.zh.md](design/plan.zh.md)。

## v0.2 审核处置

本次修订涉及全自动模式门槛、斜杠命令与站点授权来源、调用入参脱敏、稳定元素定位、已派发动作的结果、弹窗与多页、文件传输限额、同帧截图证据及真实编码任务验收。新增键盘、悬停、按页诊断；引擎比较覆盖原生 CDP 与复用已安装浏览器的 playwright-core。用户要求改完直接实施，实际检查、真实端点和隔离环境的区别见[验收报告](test-report.md)。

## 验收与交接

- 本轮出口门槛：四条功能的 AC 逐条 PASS（单元/协议 fixture 与真实浏览器证据分开记录）；至少完成一个真实本地 Web 功能的「修改→启动→操作→断言」；过期定位、导航变化、弹窗不误点；页面内容不能建立授权；截图、上传、下载的范围/大小/目录约束生效；断连、取消、超时、空闲回收与权限拒绝有可观察结果。没有真实浏览器证据的能力不得写成已交付。
- 参考对照：参考副本 `WebBrowserTool` 为生成 stub，无导航/点击/截图实现 → 本轮无本地浏览器实现可参考，行为规格以高级能力计划、公开 CDP 协议与用户实际使用为准，代码全自写（见[参考排查 §4](../../docs/reference-tui-replication-audit.md#sp012-浏览器操作)）。
- 无新增运行时依赖：继续使用 Node 内建能力与已安装浏览器；模块边界、依赖白名单与制品白名单保持不变（`src/browser`、`src/imaging` 仅增加源码模块）。
- 下一轮输入：SP015 以本条真实会话/动作/证据链与截图图片通道做组合验收与全能力制品打包；SP013 复用本轮的权限、审批与不可信内容边界。
- 风险/回退：本机缺少浏览器或 CDP 版本漂移时对应能力记 UNVERIFIED，不用 WebFetch 冒充；回退方式是不装配 `Browser` 工具，其余产品行为不变。
- Git/产品发布：本轮文档提交 `9b71a2d`（`feature/SP012/browser-operations`，基于 master `01ea04e`）；审核修订提交 `35335df`。用户要求完成端到端检查、回查 Langfuse、只提交并推送功能分支；master 与 npm 正式发布由用户处理。
- 产品说明书：本轮用户可见行为变化（新增 `Browser` 工具、`~/.budingx/browser` 数据路径、`browser.json` 配置、截图图片进入模型）已同步 PRODUCT.md，同时补录团队管理和终端样式。

## 变更记录

| 日期 | 范围或状态变化 | 原因/来源 | 影响及处理 |
| --- | --- | --- | --- |
| 2026-12-02 | 建立本轮汇总、四份需求与 STATUS，设计/计划文档待审阅 | 用户 2026-12-02 指令：生成 SP12 设计文档与计划文档并交审阅；路线图 r8 与高级能力计划 | 需求与设计为 MODEL_PROPOSED，未开始实施；无产品代码与发布动作 |
| 2026-12-05 | 新增 prompt-cache-hit-rate：需求、设计 v0.1、计划 v0.1、STATUS | 用户 2026-12-05：缓存命中率低，结合 `buding-worker-space` 与 `deepseek-harness` 优化，目标 0.12.2；底部实时 `缓存命中 xx.xx%`；限定通用大模型 | 只读盘点与文档 |
| 2026-12-06 | 设计/计划升 v0.2 + 自审 review.zh.md（R1–R9）；用户批准实施 | 用户「审核一下这个设计文档」「实现它，作为 0.12.2 单独从 master 拉功能分支，提交推送、合并 master、做发布前准备」 | 从 master `b737e1a` 建 `feature/SP012/0.12.2-prompt-cache`，按 T1–T12 实施 |

- 交付源码 `590d67f`，最终制品预演通过，联合 E2E 51/51；外部模型已自主发现并绑定原团队，新增团队 0 个，详见[验收报告](test-report.md)。

- 2026-12-03 继续修订自然语言浏览器命令、有头窗口与标签页、团队选择自由输入、终端固定区和预算行为。验收入口见[浏览器会话需求](browser-session/requirements.md)、[团队需求](team-management/requirements.md)和[端到端记录](e2e-evidence.md)。

- 2026-12-03 合入 master，合并提交 `b17d207`。门禁 7 项通过，master 发布预演通过。正式发布已完成，详见[验收报告](test-report.md#正式发布回执)。

- 2026-12-03 **0.12.0 已发布到 npm `latest`。** [GitHub Actions #46](https://github.com/Limingyang01/budingx-next/actions/runs/47030253862) 从 `2d167ed` 构建，Windows、Ubuntu 和 OIDC 发布作业全部成功。 [正式发布回执](test-report.md#正式发布回执)

- 2026-12-03，0.12.1 候选补齐活动及本机失联团队的关闭与删除入口。关闭和永久删除各有独立确认。详见[补丁验收](test-report.md#0121-团队关闭与删除修复)。
- 2026-12-04，0.12.1 正式发布到 npm `latest`，包含团队关停与删除、Windows Edge 首次启动和多轮页签复用修复。 [浏览器验收](e2e-evidence.md#2026-12-04-浏览器多轮续办与默认复用页签) · [正式发布回执](test-report.md#0121-正式发布回执)
