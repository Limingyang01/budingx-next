# SP012 验收与自审 · 0.12.0

## 0.12.3 工具回合缓存与用量自审

| 验收项 | 结果 | 证据 |
| --- | --- | --- |
| 工具续请求复用前缀，会话恢复保留 hook 上下文 | PASS | 新回归先复现已发送用户消息被改写，再验证前次消息逐条一致。真实 MiniMax 两次工具续请求加权命中率为 9.38% → 86.46%。 |
| 压缩摘要复用前缀 | PASS | 基线摘要的系统消息断言失败，修复后主请求和摘要的系统文本、过滤后的工具和推理设置相同。上下文追加块不会切开当前回合。 |
| CLI 用量、页脚和会话累计 | PASS | 流式分帧、DeepSeek 缓存字段、缺失值及旧转录定向回归通过。真实请求的 6 个 SSE 用量、6 个 Ink 页脚百分比和两版 `/cost` 均完成对账。 |
| 其他真实协议与终端 | UNVERIFIED | 真实样本覆盖 MiniMax-M3.1-Flash。其他供应商由协议 fixture 验证，真终端观感待独立复测。 |

复核范围为工具回合、请求用量归一、CLI 诊断、回归测试和版本说明。沿用现有转录格式与依赖声明。真实模型对照只提交脱敏后的结果说明。[逐请求证据、首轮全量回归和恢复条件](prompt-cache-hit-rate/STATUS.md#0123-复核与优化) · [发行说明](../../release-notes/v0.12.3.md)

Linux 全量复验发现 Node 22 的控制字符过滤有时会残留包含 Unicode 的窗口标题。伪 TTY 采集器现在从可见帧中移除标题控制序列，并保留原始输出。新增回归先验证标题会覆盖最后一帧，再验证修复后标题仍写入终端。Linux 上受影响的 61 项定向用例全部通过，产品渲染与测试等待条件沿用原行为。

Linux 复跑还复现 WebSocket 双客户端用例先收到结束事件、后安装等待监听器的竞态。用例改为等待早已订阅的两个事件记录，仍逐项校验回合 ID、事件顺序、序列号和断开隔离。

恢复条件：其他真实供应商使用其独立测试档案和同一工具脚本复验原始用量。真终端观感用对应平台控制台验证。0.12.2 基线可复现的交互超时和本版本的集成门禁以实际执行回执为准。

日期 2026-12-02。功能分支 `feature/SP012/browser-operations`。本轮用户指定合入 master 与正式 npm 发布由维护者处理。

| 范围 | 检查与结果 |
| --- | --- |
| BS-01～08 | 临时用户目录下启动真实 Chrome，验证两个 owner、多页、容量、超时、断连、关闭、空闲与切档回收。真实 Session 和斜杠命令分别覆盖三档模式，非全自动提示、无二次审批及无浏览器副作用均有断言。 |
| BS-09 | Ink 渲染回归先观察到重复“权限模式：全自动”和下边线灰色 ANSI 90，再验证成功切档无额外提示，顶部及底部两条横线均为 RGB(175,135,255)。验证终端尺寸变化后状态栏仍可见。 |
| PA-01～11 | Chrome/Edge 实际定位、动作可执行性、替换与焦点变化、单次提交、弹窗、多页、键盘、悬停、按页诊断。真实重定向到未批准 origin 时目标服务请求数为零。临时 Web 功能从旧版修改、启动、操作到 DOM/服务端交叉断言，WebFetch 对照只取得静态外壳。 |
| BA-01～06 | 实际截图与模型图的来源哈希可关联；真实浏览器上传以服务端收件哈希核对；受控下载覆盖超限、取消、超时、污染文件名、类型和临时文件清理。回收分别核验过期、活动及其他 owner 的证据。 |
| TI-01～07 | Core 和两个 Provider 的请求形状、工具批次、输入脱敏、历史恢复与媒体预算。一次真实视觉模型调用成功识别截图像素中的随机标记；实际账单未查询。 |
| TM-01/02 | 跨工作区、临时用户级团队库，真实 Session + 脚本化 Provider 调用 Team 工具，复用后团队数不变、成员仍从登记的项目读文件。强匹配、弱/歧义匹配、其他会话占用和关闭队伍分别验证。外部模型样本的范围单独登记。 |
| TM-03/04 | 临时 Git 仓库和 TUI 键盘操作覆盖确认/取消、不可交互、长路径预览、工作树存在未提交改动、文件变化、同名路径替换、跨团队保护、共享审查工作树及失败后继续。普通成员分支保留。 |

完整命令、真实模型与 Langfuse trace ID 见[端到端证据](e2e-evidence.md)。引擎对照使用同一台机器和同一浏览器，另见[四组行为比较](engine-comparison.md)。

## 自审核对

- 宿主的 `full_access` 是浏览器入口条件；工具执行、直接命令和排队派发各自核对此约束。首次模型授权需真实用户来源，陈旧对象与结果未知不会建立持续授权。
- 团队发现从用户级注册表读取，工作树回收依据团队记录和 Git 真实登记。预览后重新核对内容与归属；模型不会自动删除团队。只用临时目录做删除验收。
- 本机系统临时目录位于另一个 Git 工作树内。最终仓库回归与制品预演使用仓库外、非 Git 的临时目录，保留所有原有非 Git fixture 断言。
- 当前浏览器下载限同源 HTTP(S) 且不带浏览器 Cookie。网络拦截、支持的交互面和图片大小边界见[产品说明](../../PRODUCT.md)。其他宿主平台的真实浏览器操作仍待对应平台验收。

## 版本与集成

产品与台账已准备 0.12.0。发布预演验证锁定依赖、测试、打包、临时安装与 CLI 回环 smoke，正式发布单独触发。当前验收覆盖 Windows，本次用户范围为功能分支提交和远端推送。


## 已知验证边界

真实模型自然语言团队复用已通过。在一个完整外部模型回合中，模型先查目录，再绑定原团队。Langfuse 的 Team.use 输出和宿主最终 activeTeamId 一致，前后持久化团队 ID 清单相同。此回执覆盖一个模型、一个明确的用途匹配场景；歧义候选等分支由 6 项定向回归覆盖。详见[端到端证据](e2e-evidence.md#真实模型自主复用已有团队--pass)。


## 联合端到端回归

在最终功能源码上构建后，启用 `BUDINGX_BROWSER_E2E=1`、本机 Langfuse 及 `BUDINGX_LANGFUSE_CAPTURE_CONTENT=0`，并运行 `node --test --test-concurrency=2 src/browser/test/e2e/*.test.mjs src/team/test/team-delete.test.mjs src/tui/test/team-discovery.test.mjs src/tui/test/sp011-team-command.test.mjs src/tui/test/sp011-team-screen.test.mjs`。共 51/51 通过，0 跳过，用时约 60 秒。该组合包含父测试与子测试，使用脚本化 Provider 检查工具结果；实际外部视觉模型及自然语言团队样本另见分项记录。


## 功能分支制品预演回执

产品源码提交 `590d67f394fc7ad34ecf08e1dd32d4222d286703`。以 `npm run publish -- --dry-run --expected-version 0.12.0 --tag latest` 执行完整测试、打包、隔离安装与模型回环 CLI smoke。最终本地报告为 `artifacts/release/0.12.0-1796205488766/report.json`，状态 `dry-run-complete`，制品含 221 个文件。安装后 CLI 报告版本 0.12.0，回环请求 1 次。压缩包 SHA-512 为 `sha512-opJFJGZjPLpMoWk6gB/A/ZOQILOAOWpVG2L9VxtlYASpR+cvqMeFpTmdxQmebHWkXSxBXW5cNwhPcJIWsQBB/g==`。

全量 npm test 各组依次通过 10、11、1649、82、67、10 项，总计 1829 项通过、0 失败、1 项跳过。跳过项为 Windows 上不适用的 POSIX 临时文件权限用例。版本一致性检查 7/7，规格检查与 Git 差异格式检查均通过。制品预演没有上传 npm。

## 2026-12-03 · 运行代理摘要与固定区域

截图反馈对应普通子代理同时绘制紫色运行树与白色明细卡。三代理的真实 Ink 终端用例在旧界面测到同一描述重复两次；现固定区保留紫色标题和每个可见代理的一行简况，矮窗口标出省略数。完整 agent 列表、最近三个工具和可用结果从 `/tasks` 的详情读取；独立团队计数继续链接 `/team`。已结束代理沿用工具结果归入历史。

同时检查计划与派生待办、命令输出、审批及追问。计划和待办曾重复固定渲染同一组步骤。当前默认显示进度，交互计划另显示当前步骤和操作提示；Ctrl+E 将完整步骤和展开的命令输出放入会话滚动区。审批及追问保留原有答复入口。

本地伪 TTY 覆盖 78×22 到 52×12 的三代理界面、混合团队/普通代理、`/tasks` 最近工具及 70×16 的 24 步计划。核对摘要仅一次、隐藏数、输入可见、计划详情翻页后审批键保留和收起后继续输入。终端人工观感待用户验收。

验证命令为 `npm run build` 后，在仓库外的隔离临时目录中运行 `node --test --test-concurrency=1 src/tui/test/sp007-agents-panel.test.mjs src/tui/test/sp011-team-screen.test.mjs src/tui/test/sp004-cards.test.mjs src/tui/test/sp006-command-card.test.mjs`（命令 cwd 为仓库根）。40/40 通过，0 跳过，45.62 秒。并行负载下旧团队管理面板测试曾等待超时，串行复跑通过，保留原断言和时限。

## 2026-12-03 浏览器与团队优化复验

- 最终构建通过。浏览器入口、回环 Chromium、标签页、中文输入及团队路由串行用例共 23 项通过、1 项外部模型浏览器用例跳过。终端布局与团队面板四组串行回归 40/40 通过。团队选择另有独立真实模型回执。
- 同轮全量 npm test 在最终几个定向修订前通过 1839 项，Windows 跳过 1 项 POSIX 权限用例。最终改动另以构建和定向用例复测。
- 有头窗口、百度页面与用户实际终端由用户验收。


## 2026-12-03 master 集成与发布准备

- 源分支提交 `472cdb792ad7034aa5a41cc6e9595686b24ecb8b`，目标原始提交 `01ea04ebea8fa11a281d69d4a9734af149f11e08`，合并提交 `b17d2075fb14ac170438c54818fc6c34f11b8e3e`。合并无冲突，结果树与合并预演一致，祖先检查确认包含源提交。
- 交叉门禁在干净副本执行，7 项通过，覆盖题集、全量测试、规格、技能、版本一致性、隔离安装与升级。源工作树的额外本地快照文件保留。另用独立于源码路径前缀的临时目录解决测试夹具的路径判定。门禁回执 `artifacts/merge-gate/feature-SP012-browser-operations-2026-12-03T02-42-23-865Z.md`。
- 从 master 合并提交在 Windows 的 CI 模式运行 `npm run publish -- --dry-run --expected-version 0.12.0 --tag latest`，使用 Node 22.22.0 和 npm 11.21.2。全量测试 1843 项通过、0 失败、1 项按平台条件跳过。制品共 219 个文件，隔离安装后 CLI 版本为 0.12.0，HTTP 回环请求 1 次。制品 SHA-512 为 `sha512-QlYCLa8AV7iDmrQiaJwBAHtwgj2c1yjR8OpciRM59A8hSDCxOQOHVvLyJmwRPOFxrX6bva1YV3ROUK5vRF8ygg==`，预演回执 `artifacts/release/0.12.0-1796266591371/report.json`。
- 恢复条件：有头百度流程及实际终端由用户验收。Ubuntu 托管验证和 npm Trusted Publishing 的成功回执按维护者触发后的 Actions 与官方源核对。

## Actions #44 Windows 验证失败

2026-12-03，[运行 #44](https://github.com/Limingyang01/budingx-next/actions/runs/47026359383) 使用 `master` 源码 `0a2b32937d56c274c5334c696e0c1cec8dade66e`。Ubuntu 完成验证和 dry-run 打包。Windows 的 `Check, pack and install the actual tarball` 在 `npm test` 阶段退出，单元测试 1,654 通过、9 失败、1 个平台跳过。OIDC 发布作业跳过。官方源查不到 `budingx@0.12.0`，`latest` 仍为 0.11.2。

| Windows 日志位置 | 证据 |
| --- | --- |
| `6_Check, pack and install the actual tarball.txt` 第 4238 行起 | `team-delete.test.mjs` 有 7 项失败，首个错误为 `WORKTREE_CONFLICT`（工作树根目录的真实路径发生变化）。 |
| 同文件第 9510 行起 | `sp011-team-screen.test.mjs` 等不到删除确认，面板显示同一条工作树根路径错误。 |
| 同文件第 9590、9604–9605 行 | `team-discovery.test.mjs` 预期路径含 `C:\Users\RUNNER~1`，实际路径含 `C:\Users\runneradmin`。 |

[团队删除](../../src/team/delete.ts) 的 `canonical(root)` 只做绝对化和大小写归一，`physical(root)` 则使用 `realpathSync.native`。直接比较时，Windows 的短路径和展开后的长路径并不相等。[团队存储](../../src/team/store.ts) 对工作区保存实路径，[团队复用测试](../../src/tui/test/team-discovery.test.mjs) 则用临时目录派生的原始路径做期望值。上述两条路径能解释日志中的失败与面板未显示确认。

本地长路径预演无法覆盖 Windows 8.3 短路径。修复验收应让同目录的两种写法通过，并让指向外部目录的 junction、其他团队的工作树及已变化的预览继续被拒绝。先在修复后的同一 master SHA 上通过两平台托管预演，再使用原 0.12.0 候选。原始日志压缩包留在本机。 [发布故障排查](../../docs/github-actions-npm.md#失败与恢复)

### Windows 路径修复与回归

- Windows 本地使用真实 8.3 短路径，修复前复现「工作树根目录的真实路径发生变化」。现在先检查路径各级目录是否包含 junction 或符号链接，再用解析后的真实路径核对管理根、当前工作区、源仓库和所属团队；复用测试的预期值也按真实路径比较。
- 真实 8.3 路径的删除测试先验证无授权及错误令牌被拒绝，再验证确认后只回收已登记的工作树，保留专用分支。负例覆盖外部目录链接、确认后管理根被换为 junction，以及现有的越界、跨团队、活动工作区、未提交内容变化和过期快照。Windows 本地团队删除、团队面板和复用定向回归 25/25；最后补充并复验的短路径和链接三项 3/3。
- 正式发版前在包含本次修复的同一 master 提交运行 Windows 和 Ubuntu 的托管预演，两项均成功后再手动触发 0.12.0。

## 正式发布回执

- [预演 #45](https://github.com/Limingyang01/budingx-next/actions/runs/47028571088) 在同一修复提交的两平台均通过。Windows 首轮通过，Ubuntu 因 registry 空闲超时在第二次尝试通过。
- [GitHub Actions #46](https://github.com/Limingyang01/budingx-next/actions/runs/47030253862) 发布源码 `2d167eda63cc29a87e760ff45cb7caec36a02d11`。npm 记录发布时间 `2026-12-03T03:59:49.561Z`，`latest` 指向 `0.12.0`。Windows、Ubuntu 与 OIDC 发布作业均 success。
- 官方制品共 219 个文件，SHA-512 为 `sha512-rayL64/GSMRyOEhmMZ32v11nQCAA00fV3rBNGgX+7i3D1rgGMlgWfIdkoeaqpWw1ENLsmUv6xskQxXTWXvcH6Q==`。制品下载字节与 registry integrity 一致。官方隔离安装、npm shim 版本、1 次本地 HTTP 流式请求以及 `npm audit signatures` 均通过。
- Trusted Publisher 身份为 GitHub Actions。经签名核验的 provenance 绑定本次工作流、源码 SHA 和制品摘要。[npm attestation](https://registry.npmjs.org/-/npm/v1/attestations/budingx@0.12.0)
- 已下载并导入 Actions 原始回执。

## 0.12.1 团队关闭与删除修复

在 0.12.0 官方包上只读探测确认，活动记录会拒绝删除预览。界面仅为已关闭团队显示 D，而从前一会话留下的活动记录又无法通过当前会话的归属校验。已关闭团队仍能生成删除预览。

补丁先确认关闭，再向用户展示实际工作树清单和第二次删除确认。本机旧进程已退出时，可在团队锁内关停并取消租约。归属验证继续拦截活跃其他会话与外部主机。删除仍由原预览与确认令牌控制，保留工作树目录、Git 登记、junction 和脏文件检查。

真实 Ink 案例在 0.12.0 基线因 D 没有响应而失败，新版本通过。覆盖取消首次确认、关闭后的租约取消、成员未重新启动、第二次取消保留工作树、重新确认回收，以及其他活跃会话和主机拒绝。

命令层回归覆盖已关闭团队一次确认与活动团队两次确认。全量检查曾发现旧用例以活动团队冒充已关闭团队，现已补齐两条真实状态路径；命令层 11/11 通过。拒绝活跃或外地主机团队，也拒绝异常的负责人进程记录。

恢复条件：正式发布前在同一 master SHA 完成 Windows、Ubuntu 托管 dry-run。用户自行发起 npm 正式发布。

托管预演 #47 的 Ubuntu 通过，Windows 的旧后台 Shell 用例 AC-TASKS-01/02 在调用停止前已经进入终态，报告 already-finished。测试曾把带嵌套引号的 JavaScript 放进 PowerShell 原生命令行，日志不足以确定这次子进程提前退出的具体原因。验收夹具改为执行单独的脚本文件，等待真实 Node 子进程写出就绪标记，再断言停止结果和两个任务的终态。保留原断言，不通过延长进程退出时间获取绿测。[#47 Windows 日志](https://github.com/Limingyang01/budingx-next/actions/runs/47101912255/job/144237599479)。

## 0.12.1 浏览器补丁自审

| 验收 | 结论 | 证据 |
| --- | --- | --- |
| AC-BS-10 浏览器入口与授权 | PASS | Ink 任务只提供 Browser，回合内免逐步确认，普通聊天首次站点交互仍要求审批 |
| AC-BS-11 多轮页签复用 | PASS | Windows Chrome 和 Edge 的有头与无头回合保持原页签 ID 和页面状态，访问其他网址时页签数量保持，明确新增后按 ID 可回原页 |
| AC-BS-12 Edge 首次启动与清理 | PASS | 本机复现启动进程退出后由另一 PID 接管。修复后 Edge 有头首次启动成功，无头生命周期覆盖关闭、闲置回收和崩溃恢复 |
| 上游真实模型与 Langfuse 联调 | UNVERIFIED | 本轮使用本地脚本模型与回环网页验证工具、浏览器和 TUI |

自审核对了隔离 profile、站点授权与宿主归属、`session` 兼容别名及显式新建页签入口。Windows Edge 启动参数仅作用于 `msedge.exe`。产品说明书、npm README 和发行说明已同步。[浏览器回归命令与证据](e2e-evidence.md#2026-12-04-浏览器多轮续办与默认复用页签)。

恢复条件：需要上游模型验收时，在隔离配置中开启已存在的真实模型与 Langfuse 用例。正式 npm 上传由维护者在当前 master 的两平台托管预演成功后手动触发。

## 0.12.1 正式发布回执

- 同一 master 源码 `c45f7b02a5605ee0facb8de9a425d0cb2ec1d9dd` 通过 Windows 和 Ubuntu 预演。正式运行的 Windows、Ubuntu 与 OIDC 发布作业均为 success。 [预演 #49](https://github.com/Limingyang01/budingx-next/actions/runs/47301474766) · [正式运行 #50](https://github.com/Limingyang01/budingx-next/actions/runs/47303143906)
- npm 记录发布时间 `2026-12-04T09:20:29.775Z`，`latest` 指向 0.12.1。已导入 CI 原始回执。CI 制品和官方下载的摘要一致，隔离安装、CLI 版本、一次本地 HTTP 请求、registry 签名及 provenance 均通过。 [制品与回执详情](../../release-notes/v0.12.1.md#正式发布回执)

## 0.12.3 正式发布回执

工作流从 `2e4e017` 完成 Windows、Ubuntu 验证和 OIDC 发布。npm `latest` 指向 0.12.3，制品摘要与 provenance 一致。官方包隔离安装、CLI 版本、回环 HTTP 请求和 npm 签名验证均通过。[GitHub Actions #52](https://github.com/Limingyang01/budingx-next/actions/runs/47807245990) · [回执详情](../../release-notes/v0.12.3.md#正式发布回执)
