# 0.13.6 桌面操作验证与配对基线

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
