# SP012 · 浏览器操作

状态：ACTIVE｜更新：2026-12-02｜输入基线：master `01ea04e`（npm 0.11.2 已发布）｜功能分支：`feature/SP012/browser-operations`

本轮依据[路线图 r8](../../docs/iteration-plan.md#迭代总表)的 SP012 行与[高级能力计划](../../docs/advanced-capabilities-plan.md#sp012--浏览器操作)：交付 browser-session、page-actions、browser-artifacts，并承接 [SP010 交接](../../SP/SP010/core-reliability/readiness.md)的 R-05（工具返回图片只有元数据进模型），新增 tool-image-results。范围 USER_CONFIRMED（路线图与高级能力计划）；技术方案、AC 与实施拆分为 MODEL_PROPOSED，随设计文档审阅。

## 本轮目标与边界

- 目标：在 TUI 宿主中真实驱动本机 Chromium 系浏览器完成「导航 → 定位 → 点击/输入/选择/滚动 → 等待 → 截图/上传/下载」的闭环；会话隔离、权限与不可信内容可控，失败与断连可诊断；截图等工具图片可进入模型上下文。
- 不包含：Computer Use（SP013）；定时任务（SP014）；全能力制品打包与组合验收（SP015）；Desktop/VS Code/远程/IM（范围外）；参考仓无实现的浏览器行为不宣称对齐。
- 输入基线：master `01ea04e`，TUI 0.11.2；本机已安装 Chromium 系浏览器（本仓验收机存在 Edge 与 Chrome），没有安装时按错误码明确失败，不用网页抓取冒充。
- 依赖与启动条件：SP010 中期基线；Node.js ≥ 22.18 内建 `WebSocket`/`fetch`；不新增运行时 npm 依赖；浏览器二进制由用户环境提供，不随 npm 包分发。
- 计划/批准身份：功能范围 USER_CONFIRMED；技术方案、AC、任务拆分 MODEL_PROPOSED；设计文档为 Agent 自审对象，用户本轮要求先审阅设计/计划。

## 需求索引（迭代进度入口）

每阶段完成或停等时更新本表；断线或换会话的 Agent 先读本表，再进对应 STATUS 续接。

| 功能/优化目录 | 来源 / 身份 | 验收目标 | 责任范围 | 阶段 | 需求 / 设计 / 计划 / STATUS | 验证 | 集成状态 | 下一步 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| browser-session | 高级能力计划 SP012；路线图 SP012 行 | 隔离浏览器会话、导航与就绪、断连诊断、空闲回收、宿主边界（AC-BS-01～07） | 新增 `src/browser/`（cdp、launcher、manager、url-policy、config） | ✅需求 → ✅设计/计划草稿（待审阅） | [需求](browser-session/requirements.md) · [状态](browser-session/STATUS.md) | UNVERIFIED | `9b71a2d`（文档） | 设计审阅通过后进计划/实施 |
| page-actions | 高级能力计划 SP012；CAP-L2-15 | 定位/点击/输入/选择/滚动/弹窗/新页；过期定位不误点；页面内容不授权（AC-PA-01～09） | `src/browser/`（page、snapshot、actions、grants、intercept） | ✅需求 → ✅设计/计划草稿（待审阅） | [需求](page-actions/requirements.md) · [状态](page-actions/STATUS.md) | UNVERIFIED | `9b71a2d`（文档） | 同上 |
| browser-artifacts | 高级能力计划 SP012 | 截图、上传/下载约束、证据链与清理（AC-BA-01～06） | `src/browser/`（artifacts、image）＋ `src/imaging/` | ✅需求 → ✅设计/计划草稿（待审阅） | [需求](browser-artifacts/requirements.md) · [状态](browser-artifacts/STATUS.md) | UNVERIFIED | `9b71a2d`（文档） | 同上 |
| tool-image-results | SP010 readiness R-05 交接 | 工具结果图片契约、模型映射、转录恢复与回归（AC-TI-01～05） | `src/core/`（tools、events、session、normalize）＋ provider 适配器 | ✅需求 → ✅设计/计划草稿（待审阅） | [需求](tool-image-results/requirements.md) · [状态](tool-image-results/STATUS.md) | UNVERIFIED | `9b71a2d`（文档） | 同上 |

设计正本：[design.zh.md](design/design.zh.md)。计划正本：[plan.zh.md](design/plan.zh.md)。

## 设计自审（Agent，2026-12-02）

- 对象：`design.zh.md` v0.1（SHA-256 `e0efb638487449a7b6ad2d9d45721c2b5fe874ccf9734c973be8afde813ffa8e`）、`plan.zh.md` v0.1（SHA-256 `aff9b28022145ede4afadf45e0d9741c4f7b7cd5e1a5e933519c24af97ac9d0d`）。
- 核对项：设计大纲 1–7 项（文档头、背景与目标、当前状态、方案、变更集、AC、风险与开放项）齐全；责任层、契约、状态归属、消费者、失败/取消/恢复、兼容性逐项有结论；参考对照见设计 §7（参考副本为 stub，不宣称对齐）；依赖与许可无新增第三方；27 条 AC 均有需求正本、设计验证层与计划任务映射（计划末尾「AC → 任务 → 测试文件映射」）；相对链接检查与 `npm run spec:check` 通过。
- 结论：MODEL_PROPOSED 草稿自审通过，**等待用户审阅**；审阅前不写产品代码、不装配 Browser 工具、不改产品说明书。

## 验收与交接

- 本轮出口门槛：四条功能的 AC 逐条 PASS（单元/协议 fixture 与真实浏览器证据分开记录）；至少完成一个真实本地 Web 功能的「修改→启动→操作→断言」；过期定位、导航变化、弹窗不误点；页面内容不能建立授权；截图、上传、下载的范围/大小/目录约束生效；断连、取消、超时、空闲回收与权限拒绝有可观察结果。没有真实浏览器证据的能力不得写成已交付。
- 参考对照：参考副本 `WebBrowserTool` 为生成 stub，无导航/点击/截图实现 → 本轮无本地浏览器实现可参考，行为规格以高级能力计划、公开 CDP 协议与用户实际使用为准，代码全自写（见[参考排查 §4](../../docs/reference-tui-replication-audit.md#sp012-浏览器操作)）。
- 无新增运行时依赖：继续使用 Node 内建能力与已安装浏览器；模块边界、依赖白名单与制品白名单保持不变（`src/browser`、`src/imaging` 仅增加源码模块）。
- 下一轮输入：SP015 以本条真实会话/动作/证据链与截图图片通道做组合验收与全能力制品打包；SP013 复用本轮的权限、审批与不可信内容边界。
- 风险/回退：本机缺少浏览器或 CDP 版本漂移时对应能力记 UNVERIFIED，不用 WebFetch 冒充；回退方式是不装配 `Browser` 工具，其余产品行为不变。
- Git/产品发布：本轮文档提交 `9b71a2d`（`feature/SP012/browser-operations`，基于 master `01ea04e`）；后续按 buding-merge 规程推进，实际合入、推送、版本准备与发布回执在交付阶段记录，未执行前写「未执行」。
- 产品说明书：本轮用户可见行为变化（新增 `Browser` 工具、`~/.budingx/browser` 数据路径、`browser.json` 配置、截图图片进入模型）在交付时同步 PRODUCT.md 对应章节；设计阶段不改说明书，理由是无已交付行为。

## 变更记录

| 日期 | 范围或状态变化 | 原因/来源 | 影响及处理 |
| --- | --- | --- | --- |
| 2026-12-02 | 建立本轮汇总、四份需求与 STATUS，设计/计划文档待审阅 | 用户 2026-12-02 指令：生成 SP12 设计文档与计划文档并交审阅；路线图 r8 与高级能力计划 | 需求与设计为 MODEL_PROPOSED，未开始实施；无产品代码与发布动作 |
