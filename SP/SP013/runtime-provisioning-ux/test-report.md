# 验证报告：runtime-provisioning-ux（0.13.3）

更新：2026-12-11 · 分支 `feature/SP013/0.13.3-provisioning-progress` · 设计/计划 v1。

## 单元与功能（node test runner，cwd 仓库根）

| 套件 | 命令 | 结果 |
| --- | --- | --- |
| 供给状态机 | `node --test src/computer/test/provisioning.test.mjs` | 6/6 PASS |
| 运行时阶段事件 | `node --test src/computer/test/mcp-runtime.test.mjs` | 14/14 PASS（含新增 2） |
| computer 全量 | `node --test src/computer/test/*.test.mjs` | 87 项：86 PASS / 1 既有 POSIX 跳过 |
| 回合准备态 | `node --test src/core/test/sp0133-preparing-state.test.mjs src/core/test/sp013-computer-continuation.test.mjs` | 30/30 PASS |
| runtime 装配 | `node --test src/tui/test/runtime.test.mjs` | 8/8 PASS（含新增 2） |
| 面板 UI（tty pixel） | `node --test src/tui/test/sp0133-provisioning-ui.test.mjs src/tui/test/sp013-computer-permissions-ui.test.mjs` | 3/3 PASS |
| 全量单测 | `npm run test:unit` | **1835 项：1833 PASS / 0 FAIL / 2 既有跳过**（artifacts/sp0133-unit-full.log，本地忽略） |
| 模块边界 | `npm run test:checks` | PASS |

RED 证据：T1/T2 首跑 3 失败（模块缺失 + 阶段断言）；T3 首跑 3 失败；T4 首跑 3 失败；T6 对 HEAD 旧面板复跑 1 失败后恢复新面板 GREEN（防止空转用例）。

## AC 映射

| AC | 用例 | 结果 |
| --- | --- | --- |
| AC-PV-01 | provisioning「start once/cached」、application-permissions「enable triggers start」、runtime「startup resumes」、live | PASS |
| AC-PV-02 | sp0133-provisioning-ui（进度条 `[███░░░░] 4/7`、loading 文案、警示文案） | PASS |
| AC-PV-03 | windows-mcp「prepare waits/connects once ready」、UI「ON 门控到 ready」、core preparing | PASS |
| AC-PV-04 | provisioning「failure/retry」、UI「failed + r 重试」 | PASS |
| AC-PV-05 | core「preparing + notice」「failure finalize」、runtime「turn during provisioning」 | PASS |
| AC-PV-06 | runtime「startup resumes provisioning」 | PASS |
| AC-PV-07 | provisioning「cancel ignores stale settlement」、application-permissions「disable cancels」 | PASS |
| AC-PV-08 | core「Esc during preparing」 | PASS |
| AC-PV-09 | provisioning「phase forwarding」、mcp-runtime「monotonic phases/skip/fast-path/failure stop」 | PASS |
| AC-PV-10 | 全量 1833 PASS + 边界 PASS + 旧面板/continuation 回归绿 | PASS |

## live 取证（真实进程，不操作桌面）

`node artifacts/sp0133-live-provision.mjs`（脚本与日志本地忽略：artifacts/quality-runs/sp0133-provisioning/live-provision.log）：
真实受管供给从中断缓存续装 **256.2s 完成**，7 阶段 running/done 事件齐全；真实上游 MCP handshake 成功，工具面 `ControlStatus,Snapshot,Screenshot,Click,Type,Scroll,Move,Shortcut,WaitFor,BudingxActivate`；只读、无桌面输入。**PASS**。

## 发布前准备验证（0.13.3）

- 0.13.2 回执：registry 0.13.2 integrity/provenance（SLSA v1，builder github-hosted，workflow publish-tui.yml ref master）、run 48732897512（Verify ubuntu/windows + Publish 均 success）、隔离安装 + CLI 版本 + 本地 HTTP 流 smoke PASS；CI artifact 未下载，按公开证据登记并标注缺口。
- 干净副本（`git clone`@6399559，仓库外）：`npm ci --ignore-scripts --no-audit --no-fund` exit 0；`CI=true npm run publish -- --dry-run --expected-version 0.13.3 --tag latest` exit 0 —— state `dry-run-complete`、tarball 243 files、integrity `sha512-oLmLnavTN4kcRuWog7t3H/5tdRJgQLjKK6U0l8fNuFg9NCjD5pW7iOqlkeV+lLskKdWr/CwFTX4ulYoDw+NMng==`、安装后 CLI 0.13.3 与本地 HTTP 流 smoke PASS；externalProvider UNVERIFIED（无真实 Provider 凭据，恢复条件：维护者用真实 Provider 凭据跑一轮识别/回合）。临时副本已清理。

## 证据缺口汇总

| 项 | 状态 | 恢复条件 |
| --- | --- | --- |
| 真实 Provider 发布 smoke | UNVERIFIED | 维护者以真实凭据执行 dry-run 或发布后独立安装实跑 |
| 0.13.3 registry 回执 | 待发布 | 维护者触发工作流后按 buding-npm-release 收尾 |

## 实现侧 UNVERIFIED 与恢复条件

| 项 | 恢复条件 |
| --- | --- |
| 修复后真实模型 /computer 桌面回合（原记事本任务） | 用户在已就绪环境重跑 `/computer 使用记事本新建txt…`；预期不再出现静默「正在思考」 |
| 真实终端观感（进度条字符/配色） | tty pixel 策略已断言文本；人工目视复核可选 |
| 首次全新安装（无缓存）全链路耗时 | 本机为续装；全新机器首装耗时以 10 分钟预算为上限，面板全程可见 |

## 0.13.4 热修验证（供给 home 兜底与免配置自动安装）

- 全量单测 **1837 项：1835 PASS / 0 FAIL / 2 既有 POSIX 跳过**；模块边界 PASS；`version:check` OK（published 0.13.3 / source 0.13.4）。
- 新增 RED→GREEN：`provisioning.test.mjs`「默认 home 解析」（首跑因「缺少 home 配置」失败）；`application-permissions.test.mjs`「重复开启重试」；面板 tty 用例扩展「失败态 Space 重试且不关闭意图」。
- computer 套件 + 面板 tty：89 PASS / 1 跳过（90 项）。
- 0.13.4 干净副本 dry-run：见 STATUS 回填。
- 0.13.4 干净副本 dry-run：`npm ci --ignore-scripts` exit 0；`CI=true npm run publish -- --dry-run --expected-version 0.13.4 --tag latest` exit 0，state `dry-run-complete`（临时副本已清理；tarball integrity 以 CI 发布阶段为准）。
- 0.13.4 普通聊天引导：系统提示断言 `/computer <原任务>` 与「不要用 Shell」；临时移除提示行时该用例 1 失败（RED），恢复后 runtime 套件 8/8（GREEN）。
- 0.13.4 同应用弹层：`windows-mcp-scope.py` 新增同 exe 覆盖放行（RED：旧 shim `capture obscured by another window`）→ 通过；`windows-mcp-boundary.py` 8/8 OK（外来窗口仍拒绝）；`node --test src/computer/test/windows-mcp.test.mjs` 通过。
- 0.13.4 wincu 对齐：`windows-mcp.test.mjs` 37/37（新增图片坐标换算与观察解锁；旧「观察不解锁」用例按新语义更新）；`windows-mcp-scope.py` 增加同应用弹层落点/前台放行；`windows-mcp-boundary.py` 8/8 OK（外来窗口、凭据窗口仍拒绝）。
- 0.13.4 中文输入：journal sha 与「你好，我是budingx」一致，证明上游短文本 SendKeys 经 IME 串字；强制剪贴板粘贴后，scope fixture 阈值断言 RED→GREEN；截图参数从 schema 移除并有断言。
- 0.13.4 A 路线（wincu 后端）：mapping 单测 2/2；真实 MCP 握手 1/1（工具面/作用域/ControlStatus 空操作）；全量单测 1841 项 1839 通过 / 0 失败 / 2 跳过；模块边界待复跑。
- 0.13.4 A 路线真实端到端：`BUDINGX_COMPUTER_E2E=1 node --test src/computer/test/e2e/wincu-backend.test.mjs` 1/1 PASS（8.3s；真实窗口、真实输入、合成 fixture 回执校验）。真实微信任务仍待用户环境实测。
- 0.13.4 A 路线门禁/打包：merge:gate GREEN（f20cf2d）；干净副本 dry-run exit 0（244 files，integrity 已记录，CLI 0.13.4 + HTTP smoke PASS）。
- 0.13.4 真实模型端到端（用户授权，本机 MiniMax-M4 + 真实微信）：PASS，24 工具调用/142s，消息「你好，我是budingx」已送达「憨憨」（截图证据）；4 次参数缺失被拒为浪费步数，非功能失败。
