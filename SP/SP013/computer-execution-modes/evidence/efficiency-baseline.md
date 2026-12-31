# 0.13.6 桌面操作验证与配对基线

<a id="ac-24"></a>

## 2026-12-31 · AC-24 最终发送与两态反馈

用户提供的画面中，最新文件气泡和列表预览均已更新，宿主只认同一窗口唯一 StatusBar 从旧文本变为明确成功，截图路径缺少这类控件。最终动作停在 attempted，原答复和页脚都使用了缺少状态栏时的兜底文案。用户确认以发出为完成条件。设计和计划自审提交 `98e42e8`，实现 `6ddab14`。

- Windows 宿主根据最终发送标记、实际发送控件或指定提交快捷键识别最后一步。它把最终操作进度与本次调用的成功派发回执关联。选文件窗口、已知打开文件按钮、普通导航及失败或未知派发均不能提供完成回执。已验证的附件流程还会检查发送阶段。发送已完成后单独查询接收状态。只读追问不触发第二次发送。
- 最新同窗状态栏报告发送失败、画面仍在草稿或明确提示错误时报告失败。覆盖原状态栏已成功、此前无状态栏、否定失败提示和另一收件人的追问。只有正常结束的任务显示完成或失败，用户中断保留中断状态。发送已经完成而补充答复异常时仍保留发送回执。
- 根目录执行 `npm test`。AC24 命名的 9 项、双回合伪终端和历史保护用例通过。先前复现的问题包括准备操作被错误提升、负面状态被忽略和诊断不同步。9 个独立审查探针中本项占 6 个，复测全部通过。核心测试使用宿主和模拟驱动，伪终端断言可见正文、页脚和点击次数。
- 在 Windows 单独启用 `BUDINGX_COMPUTER_E2E=1` 和 `BUDINGX_COMPUTER_OVERLAY_E2E=1`，串行执行 `efficiency-engine.test.mjs` 和 `overlay.test.mjs` 的隔离桌面场景。后台原生写入、Auto 批次、CUA 连续编辑和浮层停止共 4/4 通过。真微信外发、接收端和 macOS 真机为 UNVERIFIED。

<a id="ac-23"></a>

## 2026-12-31 · AC-23 桌面操作结果反馈（历史行为，以 AC-24 收尾规则为准）

用户截图中的发送与“查看发送成功了吗”构成两个回合。此前结果过滤会把描述画面的句子和缺乏依据的成功结论一起删掉。修复后按分句检查证据，保留本轮有效观察和结构化派发状态。仅当实际观察可用且没有可用正文时，允许一次关闭工具的描述请求。追问绑定相应操作的回执，忙时在独立只读回合核对。

- 伪终端重放先派发一次点击，追问时 OCR 失败，重新观察后模型首次仅返回思考，补充回答包含事实和无依据的送达结论。断言用户看到聊天对象匹配、文件气泡和勾、已派发、发送未核实及接收状态未确认。执行序列为 `computer_click → computer_ocr → Computer`，没有第二次点击。见 [TUI 回归](../../../../src/tui/test/sp013-computer-modes.test.mjs)。
- [Core 回归](../../../../src/core/test/sp013-computer-mode.test.mjs)覆盖中英文追问、跨操作回执、零工具调用、无观察、同句否定、关闭能力、普通开发请求、补充回答失败和用户取消。[宿主回归](../../../../src/computer/test/efficiency-host.test.mjs)通过模拟驱动验证 Windows 排队切换及 macOS 观察失效。实际发送、对方送达和真实桌面为 UNVERIFIED。

发送后的普通模型请求失败或达到迭代上限时，宿主直接生成派发回执，同时保留原错误或上限终态。新增两条失败回归验证公开回答、历史记录、一次执行和一次终态。用户主动取消沿用中断语义。实现与测试见 `c3f771e`。

<a id="ac-22"></a>

## 2026-12-31 · AC-22 模型入口与文档复核

用户指定直接在 `0.13.6_base` 上修改。基线 `1682455`，需求、设计 v0.12 与计划 `4f90733` 先推送。AC-22 取代 AC-21 保留两个旧命令的决定。后续优化继续使用该集成分支。

| 验证 | 结果 |
| --- | --- |
| T22.1 失败回归 | 仓库根构建后运行计划中的 3 个测试文件，29 项中 7 项按预期失败。旧注册表有 42 项，伪终端仍展示两行旧入口，管道返回成功。另验证旧配置回显和无头缺模型提示均触发失败。 |
| T22.2 模型与命令 | `npm run build` 通过。下列 15 个文件共 140 项通过。伪 TTY 按 ↑↓、Enter 切换，Esc 取消。回环 HTTP 验证跨进程恢复、档案分组密钥、覆盖优先级和跨端点对话连续性。 |
| T22.2 用户路径 | 单独输入前缀 `/model` 时，菜单仅匹配 `/models`，按 Enter 打开模型面板。无同名技能时，直接解析两条旧命令均返回未知命令。伪 TTY 中带档案参数的旧命令和原配置命令发起 0 次模型请求，选中档案未改变。 |
| T22.3 文档与内置帮助 | 40 个注册名与补全、交互和管道两种场景的中英文帮助完全一致。根和包 README、PRODUCT.md 使用区、命令路线图各覆盖 40 项。独立复核纠正了 `/status` 的整体来源、`/context` 的网格估算和管道限制。启动帮助与双语帮助的权限、规划、工作树、MCP 和导出提示经复查。 |
| 版本与文档 | 按真实源码、依赖清单和公开记录更新架构、开发指南、[记忆复核](../../../../docs/requirements/memory-engineering-optimization/STATUS.md)和[发布状态](../../../../release-notes/v0.13.5.md#发布状态)。`npm run release:resolve` 确认 0.13.5 已公开，仓库回执待同步。 |
| 全量回归 | 首轮 `npm test` 中 TU-10 外部状态栏等待更新超时，内置行已显示新模型。保持原断言和时限，单独复跑通过。后续两次完整复跑均为 2,624 项，2,619 通过、0 失败、5 跳过。跳过项为四个隔离 Windows 桌面场景与一项平台文件权限检查。 |
| 检查与安装 | `npm run test:install` 两次通过，包含最终帮助文本对应的构建。`npm run version:check`、`npm run spec:check`、`npm run skills:check` 和 `git diff --check` 通过。校验了 14 个源码模块、8 个直接运行依赖及 13 个文档引用的 npm 脚本。 |

定向回归命令在仓库根目录执行。

```powershell
node --test --test-concurrency=4 src/tui/test/sp006-command-registry.test.mjs src/tui/test/sp0054-command-menu.test.mjs src/tui/test/cli.test.mjs src/tui/test/commands.test.mjs src/tui/test/commands-zh.test.mjs src/tui/test/local-start.test.mjs src/tui/test/runtime.test.mjs src/tui/test/sp013-model-status.test.mjs src/tui/test/model-manager.test.mjs src/tui/test/app.test.mjs src/tui/test/screen-e2e.test.mjs src/tui/test/sp006-tui-frames.test.mjs src/tui/test/wire-e2e.test.mjs src/tui/test/completion.test.mjs src/tui/test/sp006-headless.test.mjs
```

`e2d3c9b32173f137798e457a22a4d22650c8c591` 已提交到 `0.13.6_base`。第一次推送连接中断，复查远端后重试，`git ls-remote` 已核实实现提交。验证日志保存在本地 `artifacts/ac22-*.log`。

真终端人工验收、外部模型效果和 Pi 同语料 A/B 为 UNVERIFIED。隔离安装验证使用本地构建，证据与 npm 官方制品的回执分开记录。

## 2026-12-31 · AC-21 八项会话复核

| 复核项 | 实际现象与处理 |
| --- | --- |
| 文件隔离 | 原 `prepareWorkspace` 已重建工具；新建和派生不能撤销来源文件，未复现串用旧栈。复现恢复后栈为空、渲染层可能保留旧改动；恢复目标会话的有效检查点和改动清单，不给派生会话复制快照。 |
| 对话回退 | 原回退只改内存。复用有序 compaction，先落盘再切换，恢复后不能靠后续顺序引用复活丢弃项。显式标题和原始账单记录不删除。 |
| 文件回退 | 原面板按消息数循环撤销，可能误撤销无关回合。首次提问绑定真实 turnId，按会话变更索引匹配独立私有快照；复核工作树、写锁、读写权限、前后指纹及多次编辑链。遇外改、快照缺失或错误归属不向前猜；旧记录仅对话。跨转录和多文件不是单个事务，执行期 I/O 异常报告部分进度。仅覆盖被跟踪的工作区 Write/Edit，不逆转 Shell、网络、桌面等外部副作用。 |
| 统计 | 复现恢复后仍有上个会话的请求数。用量、缓存比率、耗时和性能样本从本次激活算起，历史统计单独保留。 |
| 压缩 | 复现原估算忽略真实用量、动态上下文、系统和工具，可能过早或过晚。稳定请求前缀以实测账单输入为锚，只估追加量；首请求、模型/端点/提示/工具变化、历史替换或压缩后重新估算。测试包含视觉分块、文字降级、缓存三桶和 hook 只消费一次。仍是估算，非供应商分词器。 |
| 命令语义 | `/undo` 仅文件；`/rewind` 仅无参交互，带路径和管道调用实测只提示、不写盘。 |
| 继续 | 原选择条件会选中有回合的自身。改为按最近排序排除自己；无其他会话时返回明确提示。 |
| 入口 | AC-21 时为 42 个正式内置命令、两种语言 × 交互/管道帮助、补全完全一致，说明书覆盖检查无缺项。当时保留提供不同操作的 `/config`、`/model`、`/continue` 等，移除内置记忆命令，不删数据。AC-22 将模型入口统一到 `/models`，内置命令调整为 40 个。 |

- 先红后绿：隔离回退、统计、压缩、权限/缺失快照、帮助与命令分发等。相邻回归 346/346。首轮全量暴露同身份重载清除了读基线，导致 CAN 重放场景未能实际写入；仅同一会话同一工作区保留读基线，跨会话重新 Read，原 CAN 断言未放宽，专项复测 17/17。
- 独立临时 home、真实 Windows 终端和回环 HTTP 脚本 Provider：两轮每轮三个进程。首次写入临时文件，重启恢复后确认用量归零，面板回退 4 条消息，文件消失且再次撤销无对象；再次重启后核验磁盘与实际请求，仅含保留前缀及新内容。另测同进程、跨进程清空和新建隔离通过。合成转录做两次回退与后续压缩旧 ID 引用，不复活。
- `spec:check`、`skills:check`、`test:checks` 和 `git diff --check` 通过；独立打包安装冒烟通过（0.13.5，含独立 CUA，无外部 Harness）。同步 PRODUCT.md 与 README：命令入口、文件检查点路径、回退边界、用量与压缩口径。未改发布版本。

- 最终 `npm test` 共 2,618 项，2,613 通过、0 失败、5 跳过。显式启用隔离 Windows 引擎 6/6 和浮层 4/4，覆盖其中 4 项；余下是仅非 Windows 运行的 POSIX 模式位检查。合并本轮代码后的 AC20 定向 15/15、三场景脚本复跑 15/15。UNVERIFIED：真实计费 Provider、真实外发与 macOS 真机，不把隔离回环当作生产成功率或速度对照。

## 2026-12-31 · AC-20 桌面完成证据与失败恢复

- 以 10:55 诊断为依据，先验证草稿误报、显式回读、错误原因等失败，再补三组误判反例（相似子串、代码需求和如实说明）。最终 AC20 定向 15/15。相对 7f26fba，普通任务 22 个工具的 wire 哈希一致（32,074 字节）；系统说明增加 468 字节，未删减字段或降档。仅识别出的 Windows 最终操作增加单步标志。核验仅代表原窗口的稳定状态栏出现匹配的新结果，不等价于外部业务送达。
- 真实隔离 Windows 引擎三轮各 6/6，独立浮层 4/4；脚本 Provider + 隔离 peer 三场景各 5 次，共 15/15。临时附件选择夹具 + 本机 Langfuse 关正文回查 11 条，6 个模型请求、4 个工具、根回合 prepared、reviewCount=1；仅一次点击，未自动重发，未触碰真实联系人。
- npm test：2,609 项，2,604 通过、0 失败、5 跳过；spec:check、skills:check、diff --check 通过。PRODUCT.md/README 同步选择、尝试与界面核验边界。UNVERIFIED：真实计费模型速度与成功率对照、真实发送和 macOS 真机；不以脚本时长宣称提速。

## 2026-12-31 · 桌面复测诊断（仅排查，未修改桌面行为）

**范围**：10:55:42.876–10:57:19.035（UTC+8），本机 Langfuse 按会话 ID 取 3 页，41 条去重记录，1 个根回合、20 个主模型请求、20 次工具调用（19 次桌面，1 次 PowerShell）。未调取会话正文、截图、参数值、推理原文或凭据。界面结论来自用户提供的两张截图，不能据此推断首帧内容。

**结论**：模型回合正常结束，非用户取消。最后一项写操作是选择文件后切窗时的点击，之后只有截图和最终模型回答；没有后续发送操作。用户提供的最终画面中附件仍在编辑区。这里的 sent 是输入事件已派发，不是文件已发送，更不是送达。历史消息中存在另一条已发内容，不能证明本次附件已发。模型把待发卡片当成成功凭证；TUI 另把回合 completed 标成「已完成」，但根记录同时显示 desktopExecutionOutcome=tool_failed、desktopStopSource=none。没有本任务可用的独立发送成功证据。

| 工具序号 | 观测 | 结论与限制 |
| --- | --- | --- |
| 1–2 | PowerShell 5.726 s；observe(app) 6.551 s，其中列窗 1.305 s、应用匹配 5 ms、窗口解析 34 ms、原生激活 2.362 s、快照引擎 1.440 s。下一请求 1 张图。 | 未见全量清单、授权或启动等待字段。首次点击从回合开始算 21.537 s。无法从字段名确认命令做了什么、首图是否足以唯一定位目标。 |
| 3–6 | 坐标点击带 compact → 单独截图 → 输入一次（未确认，核验计时 10 ms，compact 未完成）→ 单独截图。 | 与用户所述主动搜索相符，但未读取输入内容。已有明确目标可见优先直达的指引；视觉判断、选择依据仍不可测。 |
| 7–11 | #7 点击 016，点被遮挡或不属窗口，派发未知；#8 observe(window) 在激活阶段 004，派发未知；#9 列窗；#10 按键在窗口检查阶段 004，未进引擎；#11 截图确认窗口变化。 | 004 汇集多种目标拒绝原因，不据此推断用户未授权或特定控件受保护。列窗不等于已核实新的可操作前台。恢复应优先只读观察，不盲按键、不重放。 |
| 12–15 | #12 点击，compact 完成；#13 截图；#14 点击已派发，compact 未完成；#15 新窗口截图。 | 回读未完成不能等同于动作未执行。缺少细分失败原因，不能断言 #14 仅由窗口变化导致。 |
| 16–18 | #16 set_value 被引擎拒绝，015，明确未派发；#17 重新观察；#18 run(click,click) 在宿主预检报 018 program_sequence，耗时 5 ms，0 次点击。 | #16 按失败提示重新观察是正确恢复，具体拒绝子原因不可测。#17 后工具结果累计增加 31,949 字节，随后请求输入增加 10,908 Token、耗时 11.465 s，不能据此断定增长是耗时的唯一原因。#18 已有参数说明与单步提示，仍缺针对两次点击的纠正示例。 |
| 19–20 | 单次元素点击 → 核验切窗并返回紧凑观察 → 单独截图；最终回答前有 1 张图。 | 截图到达不等于模型识别对了。应区分选择、待提交、尝试提交和提交后核验。 |

**耗时与机制**：总计 96.159 s。主请求计时 64.105 s，首段前累计 44.765 s，响应头 42.419 s（包含关系，不能相加），请求准备 166 ms。工具累计 30.336 s。20 次实发均为 medium，均提供 run、batch 和点击后输入的工具组合，12 次请求前有有效观察；仅尝试 1 次 run，未通过校验。5 次显式 compact（#3、5、12、14、19）全部紧接着独立截图；其中 2 次未完成，另 3 次完成。5 次决定补图的模型调用共 7.914 s，5 次截图 4.485 s，合计 12.399 s 是可分析的链路耗时，不是可直接节省的时间。

**隔离复现与改进建议（待确认）**：

1. 当前普通 Windows 任务没有把“输入区有附件”和“已发送”分开的通用完成校验。建议引入可核验的操作阶段；只看到草稿就报告「已选未发」。明确目标、授权及仍未提交后才能首次提交；提交结果不确定时只核验，不自动重发。TUI 回合结束与业务结果分别表示。
2. 相同模拟窗口与同一未确认输入，默认回读可带回截图；显式 compact 或 screenshot 都可能返回 observation_required。宿主传给 afterAction 的原窗证据在这两条路径不同。建议统一同窗、同代、同几何和权限复核，受阻时明确指出安全的只读恢复方式；不能用删除前台和授权保护来降低错误数。
3. 对唯一可见对象优先直达，已选中先核验；仅在缺失或有歧义时查找。视觉动作需要看结果时一次带图，控件值足够时使用紧凑回读。隔离重放两次点击确认预检拦截、无原生写入；若确需双击，应指明专用 double_click，不能自动将两次点击改成双击。建议补记 004、015 和未完成回读的脱敏子原因。以上均非针对特定应用的适配。

## 2026-12-31 · AC-19 清空后上下文恢复隔离

- **修复前**：在 `d1fd2b7` 用 Windows 真实终端、独立 home 与工作区、回环 HTTP 服务，观察合成消息请求。发送 A → 清空 → B，B 请求不含 A；进程内恢复后 C 请求又含 A、B；再次清空并退出后，`--resume` 的 D 请求又含 A、B、C。两次清空均无转录边界。`/new` 独立对照正常。
- **修复后**：相同终端流程，C 只含 B 的问答与本次问题；第二次清空后重启，D 只有本次问题；`/new` 只有新问题。原始 6 条消息保留，新增 2 个明确标记，两次进程退出均为 0。用内存加载的 `d1fd2b7` 转录读取器和新版交叉读写 v1 夹具，清空后均返回空，续写后均只读到新消息，无损坏行。原文件不重写，无历史数据迁移。没有标记的旧清空操作无法自动追溯。
- **自审和回归**：6 项先失败再通过（含延迟 hook、队列、压缩摘要和旧 ID、恢复与派生、残缺尾行、失败及忙态）；使用量比较区分动态经过时间和固定计数。Windows / Node.js 22.22.0 仓库根目录运行 Core、存储、TUI 会话与恢复、导出、hook 和桌面续接相关测试 169/169，0 跳过。PRODUCT.md、两份 README 和本轮需求、设计、计划、状态已同步。仅验证合成会话和本机流程；没有操作实际联系人、真实文件或外部模型。

- **最终门禁**：`npm test` 退出 0，2,594 项，2,589 通过、0 失败、5 跳过（3 项 Windows 隔离引擎、1 项隔离浮层需单独开关，1 项非 Windows 文件权限）。专项与全量不重复累计。`npm run spec:check`、`npm run skills:check`、`npm run test:checks`、`git diff --check` 均通过。本次不更改版本、标签或 master。

## 2026-12-31 · AC-18 移除内置同功能别名

- **最新决定**：取代 AC-17 盘点时的保留决定。保留 `/exit`、`/clear`、`/cost`、`/tasks`，工具权限面板的主命令改成 `/allowed-tools`。只移除同功能拼写，不改权限、会话与任务逻辑。保留 `/permission` 的模式操作、`/rules` 的增删、`/computer-permissions` 的应用授权；技能的 allowed-tools 元数据不是命令别名。
- **注册与帮助**：编译后扫描 43 个正式定义、0 个内置别名，37 个菜单入口均对应唯一正式命令。中英文帮助与补全中没有旧拼写，CLI 帮助同步。面板命令在管道中列出规则，普通管道退出使用注册表回执。无头输入只认独立一行 `/exit` 为结束标记，旧拼写不再终止输入。已同步 PRODUCT.md 的功能、命令、脚本注意事项和版本历史、两份 README 与命令路线图。
- **验证**：Windows，Node.js 22.22.0，仓库根目录。旧构建专项 6 失败、1 原有面板行为通过；更正测试对无效 stream-json 行的退出码预期（1，CLI 参数错误才是 2）后 7/7。最终 `npm run build` 及命令、会话、工作树、技能、权限、CLI 与无头专项 199/199、无跳过。临时 home 与回环 HTTP 下运行真实交互终端：五个旧拼写均提示未知命令，`/allowed-tools` 补全并打开规则面板，Esc 返回、`/help`、`/exit` 正常，退出 0，0 次模型请求。未重跑无关产品全量和 macOS 真机。

## 2026-12-31 · AC-17 会话派生与斜杠命令排查

- **根因**：旧命令注册为 branch，fork 是其别名；手写补全清单又额外列出 fork，同一个处理函数显示两行。改为只注册 `/fork [会话 ID]`，不保留内置旧名。会话存储、Git 工作树及原有派生行为未改。PRODUCT.md、根和 TUI README、中英文帮助及当前 SP 已同步，历史发行记录和参考仓盘点不改写。
- **排查范围**：检查全仓命令入口，在编译后注册表与菜单逐项比对。43 个正式命令，菜单由 38 项减到 37 项，全部指向不同的正式定义，无重复名称、别名并列或中英文同描述。1 个可手动调用的随包技能及 24 个项目技能目录名与内置命令无冲突。未读取用户目录中的技能；自定义技能若与内置命令同名，执行仍优先走内置命令。
- **保留项**：另有 5 组兼容别名：`/quit → /exit`、`/reset → /clear`、`/usage → /cost`、`/allowed-tools → /permissions`、`/bashes → /tasks`。它们不在菜单单独占行。无参时同开的权限面板不能代表 `/rules`、`/permission` 参数语义相同；`/model` 与 `/models`、`/continue` 与 `/resume`、`/new` 与 `/clear` 也不同。已纠正帮助误称 `/undo` 是 `/rewind` 别名的问题：前者直接撤销文件，后者交互无参打开检查点。
- **专项验证**：旧构建 4/4 RED，修复后 4/4 GREEN。`npm run build` 后从根目录跑命令、恢复、工作树、技能、会话和模型相关测试 169/169，0 跳过；规格、技能同步、模块边界及 diff 检查通过。Windows 真实终端 + 隔离目录 + 回环 HTTP：首轮一条合成请求，旧名报告未知命令，`/fork` 与 `/fork <原会话 ID>` 分别切换至两个独立会话，`/sessions` 显示原会话与两条新记录，命令不触发模型调用，退出码 0。AC-16 全量成绩不作为本次专项成绩。

## 2026-12-31 · AC-16 档位、缓存、窗口往返与输入核验

**基线**：修复前 `5cd73af`，本机 Langfuse 09:12:37.169–09:15:24.846（UTC+8）。按会话分页 4 页去重，共 54 条：1 根、27 模型、26 工具。全程 167.677 s，主请求计时 114.655 s，首段前累计 84.094 s，其中请求准备仅 174 ms。25 次桌面调用、6 次报错、1 次合并回读未完成。第 2 次调用 `observe(app)` 用时 20.738 s，只有 validation 证据，不能从旧记录分辨匹配、清单、授权或启动等待。第 12 次选窗已经换应用，13–15 次模型请求仍携旧图；两次带 window 的激活参数被拒。没有获取对话、控件值、业务参数或图片。

**档位和缓存**：该轮 27 次请求实发均为 low；原先 TUI 显示中档但未提供参数，MiniMax Flash 适配器自行补低档。27 个用量样本全部满足账单输入 = 未缓存 + 缓存读 + 缓存写。最后一次 49,152 / 51,535 = 95.38%，整轮 1,164,544 / 1,236,313 = 94.19%。不能拿请求百分比直接平均。平台截图 88.2% 缺少同范围明细，未确认平台统计集合，不据此更改公式。底栏展示单次，`/cost` 按会话可测样本加权；`/doctor computer` 只在会话和回合都匹配且整轮不缺测时展示读数。

**连续操作排查**：旧记录 27/27 提供 Computer，桌面声明字节数稳定；没有逐项动作供给证据。实际 run、batch 都是 0，14 次窗口相关工具调用不适合同窗程序。第 16–17、24–25 次均为坐标点击、画面改变后输入、输入未确认；仅凭元数据不能判定模型事前就能确定目标和内容。补充截图坐标点击后输入的适用条件及焦点检查提示，不强制把两步拼接。按真实请求工具表记录 run、batch、点击输入所需组合及最近有效观察，另列实际进入执行的次数（含中途停止），以后可区分未提供、未调用和执行失败。

### 分层验证与自审

Windows、Node.js 22.22.0，仓库根目录运行，使用临时 home、回环端点、合成回合与独立桌面；本轮结果不和历史或不同层的重复用例相加。

| 范围 | 实际结果 |
| --- | --- |
| 红绿验证 | 旧构建复现档位/缓存、撤图、激活断言、应用发现、回读和监测问题。相邻回归发现将参数拒绝误作窗口失效，已收窄并复测；保留 Auto 确认及受保护窗口检查。最终针对性构建测试 24/24。 |
| 档位 | Windows 真实终端启动编译后 CLI，临时配置、回环 HTTP、合成用量，4 个回合 5 次发送：medium → low → high → medium → omitted；最后模拟显式 400 拒参，保留流式用量。菜单及底栏显示上次未发送、单次及同值会话缓存 95.38%，退出 0。另测 Anthropic 兼容的推理预算、显式输出上限与两类拒参，不声称端点内部一定执行。 |
| 窗口与清单 | 内存加载 `5cd73af` 与本次宿主，相同已授权登记名、运行窗口和模拟清单，分别执行 5 次 observe，完整清单调用 5 → 0，宿主枚举 15 → 5，均完成 5 次原生快照调用。未模拟 20 秒等待，也未缩短授权许可。多候选、撤权、拒绝、前台变化、停用会话及无追踪路径均有回归。 |
| 工具契约 | 对照 `d6d84ac` 和本轮隔离 Windows 连接构造的 HTTP 请求。22 个工具、32,074 字节、参数/说明及顺序 SHA-256 同为 `6ee059365156b6cda0a30048455baaa7aa05d844df7c0646ed003a870219ddc2`；夹具系统消息本轮 5,459 字节。未裁剪说明，未接入外部 Harness。 |
| 本地 Langfuse | 两个合成场景各重复两轮，回环脚本 Provider + 模拟窗口 + 真实 Session/OTLP/本机回查，正文采集关闭。每次第一场景 10 条：5 次模型均为 medium，验证分段字段和点击去重。每次第二场景 12 条：windows → observe → select → activate → run；6 次请求带图数 0、0、1、0、1、1；激活一次，run 合并坐标点击、焦点核对、一次输入和一次最终回读。 |
| 输入与隔离引擎 | PowerShell 解析和模拟缓存控件测试覆盖全值、大小写、密码、失焦、进程、代次与前台。原始粘贴回执仍未核验，不依靠 OCR。并行测试期间一次隔离用例在写入前检查到剪贴板序号改变，来源不明，未降低断言。之后单独运行 `BUDINGX_COMPUTER_E2E=1` 的 efficiency-engine.test.mjs 两组、每组 3 轮各 5/5；最终隔离浮层 `BUDINGX_COMPUTER_OVERLAY_E2E=1` 的 overlay.test.mjs 4/4。未在用户应用操作。 |
| 通用脚本与制品 | `node scripts/eval/computer-general-live.mjs --repeat 5` 两组各 15/15，覆盖多字段赋值、点击输入和只读列表；分别 3、3、2 个脚本模型请求。独立安装 `node scripts/release/pack-smoke.mjs` 通过，319 个文件、0.13.5、未安装 Harness。 |
| 最终全量 | `npm test` 退出 0，2,583 项，2,578 通过、0 失败、5 跳过。产品 2,359/2,364，技能 11、规格 11、Langfuse 109、发布 78、合并脚本 10 均通过。跳过的 3 项原生引擎和 1 项浮层已单独运行通过；剩余 1 项为非 Windows 文件权限。另跑 `npm run spec:check`、`npm run skills:check`、`npm run test:checks`、`git diff --check` 通过。 |

**未验证及复测**：缺少自动评测单价上界，未发真实计费请求。真实模型是否主动采用 run、真实应用是否提供可读聚焦框、历史 20.738 s 的细分、物理桌面端到端提速与 macOS 真机均为 UNVERIFIED。用 `npm run dev`、同一模型、同一推理档和相同窗口初态复测，核对最终界面、重复输入、第一次有效动作、总耗时及 `/doctor computer`。PRODUCT.md 已同步档位/拒参、缓存范围、窗口与输入、监测和限制。只交付原功能分支，不合入 master、不打标签、不发布。

## 2026-12-30 · AC-15 决策质量与监测

**触发原因**：本机 17:02:45–17:05:18（UTC+8）被取消的 Session，3 页 40 条记录，20 次模型请求 130.182 s，19 次工具共 21.489 s。9 次按坐标点击均派发并回读，不能据此证明业务成功或断言点在同一位置。首段响应、画面有无变化及真实传输档位在当时不可测。

**用户决定**：优先质量，不为缩减 Token 删除模型使用工具所需的解释。撤回中间实验的工具说明裁剪。保留既有项目指令、技能可用时的目录、用户推理设置和前台授权；不引入 Harness 服务或依赖。

| 验证 | 结果 |
| --- | --- |
| 真实工具声明对照 | 在当前检出以临时 home 和隔离 Windows 连接只加载目录，在内存加载 `d6d84ac` 的原始 Windows 宿主、参数策略与 Session，对比本轮构建。用同一任务，拦截 OpenAI 兼容适配器构造的出站请求，不访问真实模型。两版 22 个工具的整个 `JSON.stringify(body.tools)` 均为 32,074 字节，SHA-256 均为 `6ee059365156b6cda0a30048455baaa7aa05d844df7c0646ed003a870219ddc2`，含说明、参数及顺序。该夹具的系统消息数组 4,865 → 5,093 字节，只增补查窗与无变化核验指引。未把字节变化解释成提速。 |
| 复核与红绿验证 | 初测暴露将单击与双击错误合并；独立复核另查出布局变化、run 自动回读与受限子集监测的边界。失败夹具复现后修正。针对性回归 8/8 及 6/6，覆盖说明完整、窗口歧义、工具受限、跨布局、显式截图与无进展拦截等。 |
| 合成链路与真实 Langfuse | 两轮使用本地脚本 Provider、模拟窗口及真实 Session、OpenAI 适配器、OTLP 转发和本机 Langfuse。每轮按独立合成会话 ID 回查 10 条记录：根 1，模型 5，工具 4；3 次同点请求只派发 2 次，帧状态依次 unchanged、unchanged、blocked，图片命中复用 2 次。验证请求体大小、响应头、首段前后耗时、工具声明与图片计数。禁用正文采集；没有上传真实用户内容。 |
| Windows 引擎和跨场景 | `BUDINGX_COMPUTER_E2E=1` 仅在独立子进程运行 `node --test src/computer/test/efficiency-engine.test.mjs`，3 轮各 5/5。实际隔离 Win32、WinForms 和 UIA。另跑 `node scripts/eval/computer-general-live.mjs --repeat 5` 三种脚本任务 15/15，终态独立核对。 |
| 制品与边界 | `node scripts/release/pack-smoke.mjs` 319 个文件，版本 0.13.5，独立安装及无 Harness 环境验证通过。更新 PRODUCT.md 的窗口决策、重复点击、图片复用、诊断及测量限制。 |
| 全量与门禁 | 首轮 `npm test` 在 Git 归属测试 T7-3 的夹具建仓阶段失败，未改该模块，单独重跑 8/8 通过。最终构建完整重跑 `npm test` 退出码 0：2563 项，2558 通过、0 失败、5 跳过（产品 2340/2345、技能 11、规格 11、Langfuse 108、发布 78、合并脚本 10），不与专项叠加。另跑 `npm run spec:check`、`npm run skills:check`、`npm run test:checks`、`git diff --check` 均通过。未合并、打标签或发布。 |

**读数说明**：`firstDeltaMs` 从本次请求准备开始到首个非空思考、文本或工具片段，`afterFirstDeltaMs` 为其余时间，`firstToolMs` 到首个非空工具名称或参数。未收到增量不补零。OpenAI 兼容适配器的 `wireEffort`、`wireBytes` 和 `responseHeadersMs` 取最后一次实际发送，`httpAttempts` 含兼容重发；响应头不是首 Token。系统、项目、工具、历史、工具结果和图片按 UTF-8 长度计量，项目是系统的子集，桌面工具是工具声明的子集；分项不等于整个请求体或模型 Token。保留相同图片在上下文中的位置不等于网络请求不再包含图片，也不保证供应商缓存命中。

**UNVERIFIED**：未配置真实模型评测计费单价上界，未发起付费模型调用。上述验证不证明模型自主选择、真实目标达成、物理桌面和 macOS 行为，不能承诺相对旧版的耗时。用户复测请对照相同模型、应用初始状态和任务，核对最终界面、实际执行次数、首次有效动作与总耗时。

## 2026-12-30 · AC-14 整轮复测与修复

**复测基线**：用户批准「按照你查出的问题优化修复」。按 15:09:37（UTC+8）的 Langfuse Session 逐页只读核验，7 页共 61 条不同观测，与该会话唯一 trace 的记录集合一致。对照 `717bc4f`，未读取业务正文、命令、真实参数值或图片。150.589 s 中，30 次模型请求 76.878 s，6 次 PowerShell 46.393 s，22 次桌面工具 22.448 s，其他工具与间隙 4.870 s。10 次 run：7 次校验拒绝，1 次执行一步后中止，2 次各完成一步；另有一次坐标失效。6 次独立截图不全是重复，仍须保留发送后确认。

**已证实与未知**：前三次 run 在顶层提供 window 即被拒，另外 4 次内部步骤未记录。默认控件回读后，旧图坐标失效但图片仍可能在模型上下文中；隔离 Session 已复现。三次约 15 秒是转后台前的等待，TaskOutput 原来只查询子代理。不能从元数据反推三个命令相同、TaskOutput 的实参或用户业务终态。修复只使用通用规则。

**实现取舍**：复用随包 CUA Window.click 的 clickCount 和已验证的窗口归属链，不把两次不确定点击合并成双击；不引入新的 SDK、CLI、服务或权限。保持单步、批次和提交的界限，不放宽旧坐标校验。同一回合两次 run 参数拒绝后撤掉该动作，原有失败熔断仍然有效。自动移交由同一进程和原超时计时器接管，查询只走当前会话 runner 和原工具权限。

| 证据 | 结果与边界 |
| --- | --- |
| 先红后绿 | 旧构建 135 项中 23 项失败。另复现真实 Windows 驱动没有显式 platform、切换会话查询、旧图仍在模型上下文、批次失败回执不再是合法 JSON。修正后聚焦 326/326（包含登录态无关的本地进程、模拟 Provider、原生恢复和查询隔离）。 |
| Windows 原生隔离进程 | `BUDINGX_COMPUTER_E2E=1` 仅对 `node --test src/computer/test/efficiency-engine.test.mjs` 启用，3 轮各 5/5。真实 Win32、WinForms、UIA，Auto run 两个控件逐一验证；非用户前台应用。 |
| 模拟模型与窗口 | `node scripts/eval/computer-general-live.mjs --repeat 5`，3 类场景共 15/15 终态通过。点击输入实际 peer 顺序为 snapshot → click → element_info → type_text → accessibility_tree，外层 observe + run 两次工具、3 次模型请求。另用模拟窗口验证带 window 的视觉 run、后续双击、末步所属弹窗和中间换窗停步。 |
| Windows PowerShell 对照 | 同一构建、同一台电脑，普通与桌面短等待路径各串行调用 3 条不同标记的本地命令，每条使用 16 秒计时后输出标记。前台等待分别为 15018/15019/15026 ms（合计 45063 ms）和 2017/2014/2017 ms（合计 6048 ms）；6 个任务均通过 TaskOutput 核对退出码 0 和对应标记，进程总时长各 16.30–16.44 秒。该对照只测前台等待，并非新旧制品端到端对照。 |
| 观测 | `node scripts/langfuse/wechat-diagnose.mjs --self-test` 通过。脚本 Session 经本机 OTLP 采集步骤种类、停止位置、回读模式；历史和实时诊断验证移交状态与 TaskOutput，丢弃未识别字段；没有用用户真实业务做回放。 |
| 独立复核 | 首次复核的 4 项均已复现。修正成功换窗仍有同组按键、中止或校验失败后继续派发、显式末步与回读不匹配、共享 runner 的创建者隔离、回合结束残留图像和附图标记。最后一组 7/7 通过，未更改全局熔断阈值。 |
| 最终构建复验 | 再跑隔离引擎 3 轮各 5/5，通用脚本 15/15，PowerShell 3 条对照前台等待 45104 ms → 6074 ms，6 个进程均正常结束并从原任务取回输出。`node scripts/release/pack-smoke.mjs` 319 个文件、隔离安装、无 Harness 运行依赖检查通过，版本 0.13.5。 |
| 全量与收口 | Windows，Node.js 22.22.0。两次 `npm test` 退出码 0，最后一次 2544 通过、0 失败、5 跳过（产品 2327/2332，技能 11、规格 11、Langfuse 107、发行 78、合并脚本 10 全过，专项与全量有交集）。`npm run spec:check`、`npm run skills:check`、`npm run test:checks`、`git diff --check` 通过。PRODUCT.md 同步回读、降级、命令等待、任务查询和诊断。未执行合入、打标签或发布。 |

**UNVERIFIED**：真实模型的隔离评测被 `BOUNDED_LIVE_CONFIG_REQUIRED` 拦截，缺少 `BUDINGX_E2E_PRICE_PER_1K_TOKENS`，未发起付费请求。真实应用、macOS 真机、同条件相对 0.13.5 提速与用户复测尚未验证。复测请重启 `npm run dev`，完成相同任务后用 `/doctor computer` 与同 Session 的 Langfuse 记录比较等待时间、错误、中止、实际多步完成率和总时间。

## 2026-12-30 · AC-13.4 精简模型管理并恢复上次选择

起点 `d2685be`。本条覆盖上轮关于默认标记、快捷键与探测的验收行为。保留原档案和密钥存储，不删除用户数据。

- RED：未关联密钥在启动时仍提示按 O；列表仍有旧快捷键和默认标记；「保存并使用」后退出未能恢复选择。修复后三例通过。
- 专项：`node --test --test-concurrency=3 src/tui/test/model-manager.test.mjs src/tui/test/sp013-model-status.test.mjs src/tui/test/commands.test.mjs src/tui/test/cli.test.mjs src/tui/test/runtime.test.mjs src/tui/test/wire-e2e.test.mjs src/tui/test/app.test.mjs src/tui/test/local-start.test.mjs src/storage/test/config-store*.test.mjs src/storage/test/profiles.test.mjs src/storage/test/credentials.test.mjs scripts/langfuse/wechat-diagnose.test.mjs src/tui/test/sp006-tui-frames.test.mjs src/tui/test/commands-zh.test.mjs src/tui/test/screen-e2e.test.mjs`，150/150 通过。包含伪 TTY、跨进程 CLI、切换失败、旧配置、共享密钥、删除替代、网络等待和真实本地 HTTP 回环。原来依赖 T 键的队列用例改用异步模型列表请求，先修正中英文选择器再复跑。
- 独立启动：用临时 home、模拟凭据和本地开发文件，连续四次执行开发启动器 `wechat-diagnose.mjs --dev`。首次读取开发文件并手动选择第二个档案；第二次恢复所选模型与端点且未串用开发密钥；第三次用 `--model` 临时覆盖；第四次仍为手动选择。临时夹具初次缺少启动器的导入文件，补齐后通过。另验证正式 CLI 和 `npm start` 的启动路径。
- 界面：用截图中的五个模型名和虚拟端点，中文全屏、英文普通模式各在 98、42 和 80 列验证一行当前标记和精简后的操作提示，无 A/T/O/S。未对用户个人配置、外部供应商或真实终端做操作。
- 制品：`node scripts/release/pack-smoke.mjs` 通过，319 个文件，隔离安装版本仍为 0.13.5。没有发布或合并。
- 全量：`npm test` 未全绿。技能 11/11、规范 11/11、产品 2,300 通过 / 0 失败 / 5 跳过、模块边界通过；Langfuse 95/105，10 个失败均在未改动的 `scripts/langfuse/init-local.test.mjs` 的 Windows ACL 操作。另起独立临时目录同样失败，`icacls.exe /?` 无输出且返回 -1。本次未改 ACL 或放宽门禁。修复主机工具环境后重跑 `npm run test:langfuse` 与 `npm test`。
- 被中断的后续脚本单跑：`npm run test:release` 78/78、`npm run merge:test` 10/10。`npm run spec:check`、`npm run skills:check`、`npm run test:checks`、`git diff --check` 均通过。未运行合并操作。

## 2026-12-30 · AC-13.3 开发环境模型面板复测

- 起点 `829d6b4`。合成启动配置复现：环境模型覆盖默认档案时标题显示真实模型，光标却落在首行且无当前标记。另复现窄屏裁掉标记、无关快捷键常驻、清理确认范围变化。新增五例先失败再通过。面板匹配只用于显示，运行时绑定不变。
- `npm run build` 成功。`node --test --test-concurrency=2 src/tui/test/sp013-model-status.test.mjs src/tui/test/model-manager.test.mjs src/tui/test/cli.test.mjs src/tui/test/app.test.mjs src/tui/test/runtime.test.mjs src/tui/test/sp006-tui-frames.test.mjs` 50/50 通过；`node --test src/storage/test/credentials.test.mjs src/storage/test/profiles.test.mjs` 11/11 通过。
- 额外伪 TTY 两例通过：按用户截图的五个模型名构造两个虚拟端点，中文全屏、英文普通终端在 98、42、80 列均保留唯一当前、默认标记。另用本地 HTTP 回环通过 T 键检查：开启工具时发送一次聊天和一次模拟工具请求，关闭工具时仅发送聊天请求，不切换当前或默认模型。
- 测试使用临时配置和模拟密钥，未访问个人档案、真实供应商或用户终端。以下全量成绩为上轮结果，不当作本次全量验证。

## 2026-12-30 · v0.8 通用修复与底栏当前模型

Windows x64、Node.js 22.22.0，起点 `a177692`。本轮只交付功能分支。下列回归均使用临时目录、合成值和自有控件，不操作用户真实应用或联系人。

**原故障**：用户复测对应的 2026-12-30 10:30（UTC+8）Langfuse 脱敏统计为 120,998 ms、32 次模型请求（共 97,598 ms）、31 次桌面工具调用，13 次报错中 11 次在派发前，其中 8 次为参数校验错误。观察和程序参数接受范围与工具声明不一致，错误被归到目标禁止；三次输入均未确认，之后截图成功也不能证明文字没有写入。该记录只能说明修复前的行为，不是修复后的实测速度。

**失败先行与复核**：重放未知输入、切换调用 ID 和输入方式、重复截图，确认旧逻辑存在追加风险。修复后同任务同目标只派发一次，另一个有稳定身份的输入框和独立任务仍可使用相同文本。另复现了无权请求的单步回读发生在写入后、增量基线不匹配、摘要控件状态遗漏、图像与控件参数混用、模型启动覆盖后仍标记旧档案等。全量首轮有三项团队工具测试失败，原因是两份模拟档案缺少真实档案必填的模型或端点。只补齐夹具，不放松档案识别或修改原断言，团队与模型复测 22/22 通过。

| 检查 | 结果和边界 |
| --- | --- |
| 专项 | `node --test --test-concurrency=3 src/computer/test/efficiency-host.test.mjs src/computer/test/efficiency.test.mjs src/computer/test/native-policy.test.mjs src/computer/test/windows-mcp.test.mjs src/core/test/sp013-computer-mode.test.mjs src/core/test/desktop-readback.test.mjs src/core/test/sp013-new-session.test.mjs src/tui/test/sp013-model-status.test.mjs src/tui/test/sp013-computer-modes.test.mjs src/tui/test/sp013-new-session.test.mjs src/tui/test/cli.test.mjs src/tui/test/runtime.test.mjs src/tui/test/sp006-tui-frames.test.mjs`：190/190 通过，含非交互 CLI 与本地 HTTP、Ink 伪 TTY、工具准备失败、权限、回读、重复输入和新会话。 |
| 状态栏 | 额外用伪 TTY 和脚本 Provider 检查 120→80→46→32→120 列，缓存命中 99.61%、上下文 3.8%，模型、推理强度在同一行，完整宽度恢复后模型与请求一致。 |
| Windows 隔离原生桌面 | 设置 `BUDINGX_COMPUTER_E2E=1`，单独运行 `node --test src/computer/test/efficiency-engine.test.mjs`，三轮各 5/5 通过（两项策略测试、三项原生测试）。自动化窗口中以 UIA 全树和夹具独立读值交叉核实两次编辑；不是用户桌面上的前台交互。 |
| 跨任务 | `node scripts/eval/computer-general-live.mjs --repeat 5`：15/15 终态通过。表单和点击后输入各 3 次模型请求、2 次工具调用，列表读取 2 次请求、1 次调用。真实 Session 和适配器，响应及窗口均为脚本夹具。 |
| 描述体积 | 用相同的 21 个 `WINCU_NATIVE_TOOLS` 逐项调用 `desktopSummary(name, true, 'Windows')` 并按 UTF-8 计量，10,114 → 6,112 字节。只计工具说明，不等于总体 token 或延时降幅。 |
| 独立安装 | `node scripts/release/pack-smoke.mjs`：319 个文件，隔离安装与本地 HTTP 回环通过。另在子进程清空 PATH，断言三个 Harness 包均不可解析，直接执行随包 CUA 对象与图像坐标转换，验证交给模拟派发器的坐标。未新增依赖，保留既有 Zod；包版本仍为 0.13.5。 |
| 全量与门禁 | `npm test`：2,508 通过、0 失败、5 跳过。构建、模块边界、Langfuse 夹具、发布与集成脚本测试均通过。`npm run spec:check`、`npm run skills:check`、`npm run test:checks`、`git diff --check` 通过。没有执行集成合并或发布。 |

**UNVERIFIED**：本轮未使用真实模型执行用户桌面动作，未在真实 macOS、Windows Terminal 或用户账户复现，不保证模型一定选择首屏目标。模型端耗时、真实工具错误率、相对 0.13.5 或官方 Harness 的速度差异需要用户同条件复测。不使用一轮历史追踪或脚本场景代替速度结论。

**手工复测**：在功能分支重启 `npm run dev`，核对底栏和 `/models` 的实际模型。检查启动覆盖、切换档案和 `/new`。在已授权测试窗口使用一个首屏可见的唯一条目，要求选中并核实，不发送消息；再用空白测试字段输入一次，检查内容只出现一次。用 `/doctor computer` 记录回合耗时和工具次数，以实际终态为准。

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
