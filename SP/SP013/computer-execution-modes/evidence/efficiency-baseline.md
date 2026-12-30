# 0.13.6 桌面操作验证与配对基线

## 2026-12-30 · v0.7 通用效率复测

在 `673117f` 基础上迭代，Windows x64、Node.js 22.22.0。官方 DeepSeek Harness 的独立 CUA 模块和 MIT 许可与 npm 发行文件逐字节一致，详见 [复用台账](../../../../src/computer/dsh/PROVENANCE.md)。本轮未改变 master、包版本及发布配置。

**复现与修正**：此前开发入口一轮的脱敏观测为 33 次模型请求和 7 次独立截图，反映可选优化未自动采用，不能作为任何其他场景的基线。新增回归先复现普通回合没有合并结果、宿主不认识 run、查找后仍拒绝有效 ID；再覆盖截图误清元素、同窗焦点未交接、查询范围不一致、Auto 置前后回读失败与未确认派发后同组继续写入。全量中另发现 `/new` 后台任务测试在实际进程退出前清理临时目录引发 EBUSY；测试现在等待并断言任务已取消，不弱化产品断言。

| 验证 | 命令与实测结果 |
| --- | --- |
| 全量回归 | `npm test` 退出码 0，总计 2481 项，2476 通过、0 失败、5 跳过。产品回归 2261/2266，技能 11、规格 11、Langfuse 105、发布脚本 78、合并脚本 10 全通过。与专项结果存在重叠，不相加。 |
| 构建及专项 | `npm run build` 成功。PowerShell 本次子进程设 `$env:BUDINGX_COMPUTER_E2E='1'`，执行 `node --test --test-concurrency=1 src/computer/test/efficiency-engine.test.mjs src/computer/test/efficiency-host.test.mjs src/core/test/sp013-computer-mode.test.mjs src/computer/test/computer-general-live.test.mjs src/tui/test/sp013-new-session.test.mjs scripts/langfuse/wechat-diagnose.test.mjs src/tui/test/sp007-failure-boundaries.test.mjs src/tui/test/package.test.mjs scripts/release/computer-assets.test.mjs`：119/119 通过，无跳过。 |
| 隔离原生窗口 | 额外两轮单跑 `efficiency-engine.test.mjs`，每轮 5/5 全过。含原生安全拒绝、Auto 批次、官方 CUA 窗口对象 run。后两者各操作真实 Win32 Edit、WinForms TextBox，用 UIA 全树和夹具独立读值交叉检查。隔离桌面无系统前台，无法证明实体用户输入下的切换与并发干扰。 |
| 跨场景 | `node scripts/eval/computer-general-live.mjs --repeat 5`：15/15 独立终态正确。使用真实 Session、OpenAI 适配器与宿主，模型响应和窗口 peer 是脚本夹具。 |
| 安装 | `node scripts/release/pack-smoke.mjs`：318 个文件，隔离安装与 CLI 回环 smoke 通过，安装版本仍为 0.13.5，未做 npm 发布。 |
| 门禁与诊断 | `npm run skills:check`、`npm run spec:check`、`npm run test:checks`、`node scripts/langfuse/wechat-diagnose.mjs --self-test` 通过。诊断自测用合成数据，不是外部 Langfuse 回执。 |

| 脚本夹具场景 | 完成 | 每轮模型请求 / 对外工具 | 独立结果 |
| --- | --- | --- | --- |
| 三字段填写 | 5/5 | 3 / 2 | 控件顺序交替，3 个新值一致，未改其余字段 |
| 点击后输入 | 5/5 | 3 / 2 | 点击后内部核对编辑框焦点，文本一次写入，末尾一次回读 |
| 只读列表 | 5/5 | 2 / 1 | 从实际观察抽取第二项，零写入 |

**复测入口**：关闭旧进程后在功能分支执行 `npm run dev`。其他工作区应先按锁文件安装依赖。普通语言发起任务即可，结束后先用 `/doctor computer` 查看这轮数据，再发下一项。正常 `/exit` 后才落本地诊断。报告中的 `desktopEfficiencyMode` 区分 run / batch、默认或显式回读及查找恢复；步骤、合并回读和停止状态分开记录。不要把批次外层调用数当原生派发次数。

**UNVERIFIED**：未配置本次真实模型的计费单价上界，未发起付费调用。补齐授权的隔离模型配置和 `BUDINGX_E2E_PRICE_PER_1K_TOKENS` 等预算参数后可运行 `node --env-file=.env.e2e.local scripts/eval/computer-general-live.mjs --live --repeat 2`，仍为真实模型加隔离 peer。脚本路径不能证明自主选择、真实用户任务耗时、macOS、完整 PTC 或超越官方 Harness；相对性能仍需同机同任务配对测试。

## 2026-12-29 · v0.6 历史证据

基线为发布标签 `v0.13.5` 指向 `2ac8683c12c17df80f36e5c6479a87c047731a9f`。以下为 Windows x64（系统构建 26100、Node.js 26.13.0）上功能分支的验证，不是 npm 回执，也不是旧制品对照。命令均从仓库根目录执行。

| 证据 | 执行与结果 | 能证明什么 |
| --- | --- | --- |
| 构建 | `npm run build` · 退出码 0 | TypeScript、Windows 原生 helper 编译和资源完整性。macOS 真机构建未在本机执行。 |
| 本次专项与 E2E 组合 | `$env:BUDINGX_COMPUTER_E2E='1'; node --test --test-concurrency=1 src/computer/test/efficiency*.test.mjs src/computer/test/task-args.test.mjs src/computer/test/e2e/observation-isolation.test.mjs src/computer/test/quick*.test.mjs src/tui/test/sp013-new-session.test.mjs src/tui/test/sp013-computer-modes.test.mjs src/core/test/sp013-computer-mode.test.mjs src/core/test/sp013-new-session.test.mjs src/tui/test/sp0052-e2e.test.mjs` · 111/111 通过，0 失败，0 跳过 | 隔离 Windows 引擎与宿主、自有表单、Core 与脚本化 Provider、原生交接状态机、真实运行时/临时存储、两种 Ink TTY 渲染路径及非交互 CLI。 |
| 同一候选的回合计数 | `efficiency-host.test.mjs`「the same three writes require 2 tool calls with batch versus 7 sequential calls」 | 同一合成任务三次写入顺序一致；单步路径 8 次模型请求、7 次工具调用，批处理 3 次模型请求、2 次工具调用。假 Provider/引擎；不推断真实模型采用率、实际墙钟或 Token 收益。 |
| 隔离 Windows 后台写入 | `efficiency-engine.test.mjs` 两项显式 E2E | 原生路径对无效目标、旧值变化、截断和不合格控件安全拒绝；Auto → 批次对 Win32 普通编辑框和 WinForms 文本框逐步验证，两处实际值由独立夹具读回；未调用激活或系统输入回退。隔离桌面线程焦点、剪贴板序号不变，不代表真实用户桌面的系统焦点与指针。 |
| 聚合器 | `node scripts/eval/computer-efficiency.mjs --self-test`；`efficiency-eval.test.mjs` 含 CLI 子进程 | 预期样本、失败分母、样本不足、配对、甄别副作用和复现确定性计数；只有真实导入数据才能作发布对照。 |
| 规范和边界 | `npm run spec:check`、`npm run skills:check`、`npm run test:checks` | 各退出码 0；不是安装、真实模型或远端发布回执。 |
| 全量回归 | `npm test` · 2448 项，2444 通过，0 失败，4 跳过，退出码 0 | 产品回归 2231 通过、4 跳过；技能 11、规格 11、Langfuse 本地测试 103、发布脚本 78、合并脚本 10 全过。此轮全量在隔离桌面探测加固前执行；加固后重跑专项和 E2E，未执行合入 master 的门禁。 |
| 隔离探测复跑 | 连续两轮 `BUDINGX_COMPUTER_E2E=1` 下单独运行 `src/computer/test/efficiency-engine.test.mjs` · 每轮 4/4 通过 | 不读取系统外部前台来推断隔离。使用 Windows 桌面输入状态确认私有 Win32 桌面未接收输入，且目标属于该桌面。无法核实则拒绝，不以隔离规则替代真实交互桌面的防护。 |
| 制品白名单（未安装） | `npm pack --dry-run --ignore-scripts --json ./src/tui` · 38 个 Windows 引擎资源 | 核对包含原 MIT 许可证、来源文件、增量树模块及宿主代码。未打标签、未发布、不代表正式制品安装。 |

## 待复验与记录方式

- **UNVERIFIED · 真实桌面交互**：Windows 可控交互桌面上，人实际确认后第一次切换/指针命中/滚轮效果；并行实体输入下的系统焦点、指针、剪贴板。确认、切错、撤权和取消应分别跑，基于测试窗口事件计数，不用用户正在编辑的应用。
- **UNVERIFIED · macOS 真机**：在隔离账号下启动已授权夹具，通过预演、单步回读、批次及不支持能力的保守降级；Windows 证据不转为 macOS 成绩。macOS 不开放后台写入和快捷滚动。
- **UNVERIFIED · 真实模型及墙钟对照**：在授权的模型、测试账户和限额下，用固定任务运行标签基线与候选，每个配对场景至少 5 次，预热后按固定随机顺序运行，P95 须有 ≥20 样本。保持系统构建、显示缩放、应用版本、权限、模型、提示和输入一致。将逐次记录和计划清单保存到忽略的证据目录，运行 `node scripts/eval/computer-efficiency.mjs --input <runs.json> --baseline 2ac8683 --candidate <候选提交>`。字段格式与示例见 [聚合器测试](../../../../src/computer/test/efficiency-eval.test.mjs)。报告保留失败、缺失、重复提交和安全违规；工具/时间门槛不能由合成结果替代。
- **UNVERIFIED · 发行制品与监测**：未切版本、未发布。未使用真实 Langfuse 项目或 Provider 凭据；既有追踪逻辑可在合成回归中检查，但不证明远端收到数据。安装验收应从版本准备后的真实制品执行。
