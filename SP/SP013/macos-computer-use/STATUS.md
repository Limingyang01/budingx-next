# macOS Computer Use STATUS

2026-12-31 核对：npm 已公开 `budingx@0.13.5`。运行 #65 的发布作业失败，仓库台账待同步。下文保留各阶段当时的验证状态。[公开版本与来源](../../../release-notes/v0.13.5.md#发布状态)

## 2026-12-28 · 第 64 次发布运行的构建机修复

- `91d244c` 上的发布运行因 ARM 托管容量不足取消。已将 `05d1207` 合入 master，合并提交 `ac63a16`。两份门禁报告均为 GREEN，见 `artifacts/merge-gate/feature-SP013-0.13.5-2026-12-28T07-08-19-157Z.md` 与 `artifacts/merge-gate/master-2026-12-28T07-17-59-948Z.md`。
- [Intel Mac 验证](https://github.com/Limingyang01/budingx-next/actions/runs/52245182257/job/161563487163)用时 22 分 43 秒，Xcode 26 选择、原生 XCTest、通用文件构建、双架构检查和协议冒烟通过。ARM 对照任务因容量不足取消。正式工作流默认仅使用 Intel 构建机，另可手动选择 ARM。
- Windows Node 22.22.0、npm 11.21.2、真实 8.3 临时目录下锁定安装与发布预演通过。2337 项通过、2 项跳过。305 个文件通过完整性验证，CLI 版本 0.13.5，本地请求 1 次。本地包和托管 Mac 构件分别验证。组合包与正式上传等待维护者新建运行。

## 2026-12-28 · 0.13.5 合入与预演

- 从 `ebdd48e` 合入 `feature/SP013/0.13.5` 的 `852e28c`，合并提交 `ad91410`，预演与合入后的文件树均为 `57c71df`。功能分支和 master 交叉验证均为 GREEN，报告分别为 `artifacts/merge-gate/feature-SP013-0.13.5-2026-12-28T04-09-09-520Z.md`、`artifacts/merge-gate/master-2026-12-28T04-23-24-334Z.md`。隔离升级与回退覆盖 0.13.4 → 0.13.5 → 0.13.4。
- Windows 干净源码快照运行锁定安装和 `CI=true` 发布预演。并行测试期间 SO-03 曾失败，单项和串行完整复测通过。总计 2335 通过、2 跳过、0 失败。包内 305 个文件，校验文件白名单与 SHA-512 后隔离安装，CLI 返回 0.13.5，本地流式请求 1 次。Windows 本地预演包只带 macOS 许可和来源文件，正式工作流另装配双架构可执行文件。
- [35914dd 原生构建](https://github.com/Limingyang01/budingx-next/actions/runs/52220613693)的通用 helper 构建、架构核验、Intel 构建、XCTest 和协议冒烟通过。[852e28c 复跑](https://github.com/Limingyang01/budingx-next/actions/runs/52221958449)的 Intel 任务通过，ARM 任务因托管容量不足在分配机器前取消。两次的 Swift 目录、构建脚本和检查工作流 Git 对象相同。
- 0.13.5 保持 prepared，官方 npm latest 为 0.13.4。托管组合包、上传、来源证明和正式安装回执待维护者从 master 触发发布后核验。

## 2026-12-28 · 文件发送验收与发布准备

- 维护者确认第十六轮修复后的 macOS 微信文件发送复测通过，并要求重新合入 master、准备 0.13.5。该结论覆盖本次任务。此前各轮的问题与证据按发生时间保留。
- `2f5a502` 的 [双架构原生检查](https://github.com/Limingyang01/budingx-next/actions/runs/52215405782)通过 Swift 编译、XCTest 和协议冒烟。本地全套 2333 项通过、2 项跳过，额外两项 Windows 合成窗口实测通过。
- 发布构建增加通用二进制检查，打包要求包含 helper、许可和来源文件。版本台账沿用 0.13.5 prepared，正式回执待维护者触发工作流后核验。详见 [集成自审](../test-report.md)。

## 2026-12-28 · 第十六轮原生文件选择和停滞处理

- 基线 1d0ebac。回合 A 在前台核验期间接管。回合 B 第 23 次桌面调用在 sheet_discovery 返回 014，累计一个全局事件单位。后续 75 次桌面调用没有获得选择凭据，903.831 秒由看门狗结束。路径高亮不能证明本轮已输入或提交。
- 原生文件面板优先尝试完整 AXURL 匹配的文件行，要求列表支持选中行写入，打开前复查选中项与路径。无直接候选时从焦点编辑框反查 AXParent，并保留原有层级发现。在发现期限内只读重试暂时不可读的层级。已尝试选择后不切换路径重放。
- 选择结果不明时尝试一次已核实归属的只读回查并收尾。前台受阻后 12 次桌面调用无有效观察或操作回执时停止。普通失败熔断与 120 步、15 分钟预算独立。新增诊断阶段，更新 PRODUCT v1.110、发行说明、Langfuse 指南及来源清单。
- Windows 本地构建、模块边界通过。定向测试 496 项，495 通过、1 跳过。Windows 原生 22 项、兼容 9 项工具与基线对比一致。Swift 构建与 XCTest 以本次提交的 macOS helper compile check 为准。真实 Mac 原生文件选择、微信发送和送达 UNVERIFIED。

## 2026-12-25 · 22:09 / 22:11 收件人识别和连续失败计数

- 基线 439cb01。原始指令中渠道名直接连接姓名，旧规则拒绝完整姓名。已改为识别唯一发送目标，省略扩展名时仍核对文件主干唯一性。已观察的聊天窗口中 resolve_file 和 prepare_attachment 使用同一收件人、文件与窗口核验。提前打开面板又没有凭据时，提示按 Escape 取消面板，重新观察原窗口。
- 旧计数每轮开始清零，但在同轮内按动作保留过往同参失败。macOS 桌面调用现在记录相邻失败，成功结果清零。Langfuse 的 consecutiveSameArgs、consecutiveSameError 和整轮 desktopToolErrors 分开记录。已同步 PRODUCT v1.109、发行说明和诊断说明。
- 7 个初始复现用例修改前失败，修复后通过。构建、模块边界检查通过。最终定向测试 492 项，491 通过、1 跳过。CLI 模拟覆盖 21:11 和 22:11 指令，核验选择、发送各一次并回读。Windows 原生 22 项、兼容 9 项工具定义与基线一致，两项 Windows 原生窗口测试通过。macOS 实际联系人选择、附件发送及送达 UNVERIFIED。

## 2026-12-25 · 21:11 文件面板未开与重复准备

- 用户要求先审查附件设计、编写实施计划，再修复并隔离 Windows。基线 e9f1247，交付到 feature/SP013/0.13.5。[设计 v1.0](design/desktop-file-transfer.zh.md) 和 [实施计划](design/desktop-file-transfer-plan.zh.md) 已自审。修订覆盖面板入口归属、重复解析、自动上传风险、文件与进程绑定、实际回读和一次派发。设计 SHA-256 为 `0f276cafaf4e164b48bfb868d4212d502c6447f4e9d863cf92135d061024a65a`。
- 准备和解析返回可见面板状态与下一步，提前选择会引导打开入口。同窗口、同收件人、同指纹可重新准备。通用 file_dialog_select 复用现有 Peekaboo 私有操作，选择不明或回执冲突禁止重放。新增四项诊断枚举，已更新 PRODUCT v1.108、发行说明和 Langfuse 指南。
- 旧代码复现准备回执缺失面板事实、无通用解析入口。npm test 共 2321 项，2319 通过、2 跳过，含构建与模块边界检查。随后补充 CLI 模拟回合，文件传输专项共 6 项通过，含前述全量测试中的 5 项。模拟回合提前选择、重复准备三次后可打开面板、选择一次、发送一次并回读。
- Windows 与基线模型可见目录比对，原生 22 项、兼容 9 项一致。独立追加的 2 项真实 Windows 窗口测试遇到 004，单独运行原 helper 的 DefaultDesktop() 也返回 004。当前会话无法访问普通交互桌面，Windows 真窗复测 UNVERIFIED。Mac 真机应用入口、附件选择、发送及送达 UNVERIFIED。

## 2026-12-25 · 20:10 回合与平台隔离

- 报告显示 13 次桌面工具调用有 9 次报错。应用激活后，目标窗口仍未核实置前。旧宿主阻断同窗恢复，且把控件检查失败描述成需要手动启动。该回合没有进入发送阶段。
- 对照 Peekaboo v4.9.12 的 ClickTool、WindowTool、DialogTool 和 SpaceTool。模型使用本项目的窗口标识、坐标和按键契约。复用仓内 SpaceManagementService 的精确窗口切换及进程身份校验。Langfuse 允许记录 activationPhase 和 spaceState，Space 服务错误写入 OSLog。
- macOS 协调器和原生参数规则集中在 macos-tool-policy.ts。刷新已授权窗口清单后，同窗可额外恢复一次。仅接受桌面唯一同名文件，保留原会话、收件人、文件内容和单次发送核验。PRODUCT v1.107 与版本说明已同步。
- Windows 原生连接器 22 个工具与兼容连接器 9 个工具的名称、参数、说明和动作列表均与 4ce0f50 对比一致。macOS 的 21 个原生工具已用协议模拟进程分别检查有效和无效参数。真实 Mac 的跨空间切换、窗口观察、附件选择和送达仍待验证。

## 2026-12-25 · 通用原生文件面板复测

- TUI 截图显示“前往”仍在前台，观察成功后输入被弹窗保护拦截。旧观察失效提示诱导模型重试，最终触发同参熔断。缺少此次原生首个错误回执，首次失败阶段待核实。
- 优先读取原面板 AXSheets 关系，保留层次遍历回退。路径支持组合框，系统焦点必须匹配原进程内同一编辑控件。完整路径已填好时跳过重输，仍须稳定读回再确认一次。弹窗保护提示保留失败阶段。
- PRODUCT v1.106。本地构建通过，定向测试 469 通过、1 跳过。Swift 编译、XCTest、Mac 原生文件选择与实际发送 UNVERIFIED。

## 2026-12-25 · 第十四轮原生文件选择

- Mac 基线 967e44b。第 22 步选择附件只记录 1 个全局输入单位，随后 4 次写入被拦截。现有证据无法区分弹窗发现失败与焦点核验失败，也无法确认发送。
- 复用 Peekaboo 的窗口、面板和字段身份核验，在发现预算内等待同一字段获得焦点。系统报告父面板时仍须确认原有子弹窗内的精确焦点字段。回车前连续核对完整路径，选择失败通过 pickerAction 返回固定阶段。未知结果继续阻止重放。
- Windows 端新增第十四轮回执和防重用例，已由 RED 转为 GREEN。Swift 编译、焦点和路径 XCTest、Mac 真机发送均为 UNVERIFIED。

## 2026-12-25 · 第十三轮前台点击、焦点与窗口选择

- Mac 基线 3ff0ce2。198.758 秒，33 次模型请求、33 次桌面调用。第 20 步观察到主窗口，随后 heading_missing。三次点击均为后台事件投递，三次输入均为 no_text_receiver，未派发文字。没有进入附件选择。这条轨迹无法证明当时焦点位于搜索框或聊天编辑器。
- 参考 Windows 前台坐标点击和 Peekaboo 实时焦点复查机制。macOS 按应用路径识别隐藏辅助窗口，普通前台窗口的左键坐标单击复用现有前台命中核验。应用焦点不可编辑时复查同进程、同窗口系统焦点。微信缺标题时可凭两次一致的左侧完整姓名、预览与时间行定位，最终核验仍要求标题。PRODUCT.md v1.99 和 v0.13.5 发行说明已同步。
- Windows 对照 v0.13.4，内置引擎目录和 windows-driver.ts 相同。旧版 POINT_COVERED 被归为 004，旧截图继续使用导致 005，工具参数展示为空来自脱敏。0.13.5 已有 016 与关联窗口恢复。本轮新增 Windows 隔离回归，检查窗口列表、选择及点击派发。
- 本地构建、模块边界通过。Computer、Browser 附件、Core SP013、Langfuse、TUI 相关回归及 Windows 原生停止和观察隔离检查共 438 项，437 通过、0 失败、1 跳过。首轮发现临时缺标题的确认次数回归，修正后复测通过。Mac Swift 编译、真实应用输入和附件收件、Windows 微信实际遮挡窗口身份 UNVERIFIED。

## 2026-12-25 · 第十二轮多进程微信选窗

- 基线 2952d10。39.840 秒内 8 次模型请求用时 15.551 秒，4 次正常返回工具用时 4.419 秒，5 次失败用时 19.692 秒。两次 window_changed 均在 activation 阶段，第一次有 foreground_protection_check。未进入联系人、附件和发送流程。事后清单中 3 个进程各有首选窗口，5 个窗口中仅一个可见。旧诊断缺少 select 窗口属性，无法确定两次实际选中的句柄或消失原因。
- 对照事后清单模拟多窗口。列窗及按应用观察时优先提供唯一可见的主窗口或首选窗口，保留具名聊天和多可见窗口的选择。可见首选窗口减少激活前重复枚举。激活读回短暂缺失时分别等待 100、200 毫秒复查相同身份，不重放激活。select 和诊断导出增加首选标记，导出激活分段耗时。PRODUCT.md v1.97 已同步。
- Windows 开发构建、模块边界、合成诊断采集通过。Computer、Browser 附件、Core SP013、Langfuse 回归 414 项，413 通过、0 失败、1 跳过，其中第十二轮 5 项均通过。Mac 真机自动选窗、发送及性能 UNVERIFIED。按原场景运行 npm run dev，核对选窗和激活后首张快照，再验收新文件气泡和收件端。

## 2026-12-25 · 第十一轮附件发送与耗时

- 基线 3ac2c63。87 条观测共 482.113 秒，43 次模型请求 198.394 秒，27 次正常返回的工具调用 134.418 秒，16 次失败工具调用 148.642 秒。第 20 步原生选文件完成后仍耗时 317.6 秒。5 次收件人核验通过后的点击均明确未派发，合计 121.805 秒（包含核验）。另有 proof_mismatch 两次、observe_chat 三次、旧观察失效一次。旧日志无法确定每次原生拒绝的细因。
- 模拟复现窗口标题为微信时嵌套 OCR 核验将浮层切到 observing，Swift 输入要求 acting，导致 015。核验成功后恢复外层操作状态，保留 Peekaboo 原生点击和发送后回读。已选窗口检查通过 Peekaboo 按 PID 查询并校验进程代次、路径和窗口，完整发现仍列举授权窗口。新增 recipientCheckMs、attachmentDispatchMs 以及 overlay_not_ready、native_refused 诊断。PRODUCT.md 更新至 v1.96。
- Windows 构建、模块边界、诊断合成自检通过。Computer、浏览器附件、Core SP013 和 Langfuse Node 回归 409 项，408 通过，0 失败，1 跳过。覆盖 OCR、AX 复核、未派发后重新观察、结果未知阻止重发，以及目标进程限定与诊断导出。
- 在 Mac 使用 npm run dev 复测，确认一次发送后的新文件气泡和测试端收件，比较 select_attachment 结束至回读的耗时及两个新字段。Swift 编译、真实微信送达和加速幅度 UNVERIFIED。

## 2026-12-25 · 第十轮自动选窗、激活与普通聊天隔离

- 两次 023 都发生在 protection 阶段，foreground、mainWindow、onScreen 均为 false，dispatchState 为 not_attempted。旧日志无法区分 AX 查询异常、树被截断等细因。两次观察成功时三项窗口标志均为 true。
- helper 直接复用仓内 Peekaboo v4.9.12 的 ObservationTargetResolver、WindowCandidateSelector、ApplicationService 和 WindowManagementService。原生来源清单已更新。选到微信隐藏辅助窗口时重新核对同进程主窗口或首选窗口。屏幕外目标的控件树不可读时可先置前，前台复查通过才观察和输入。诊断关注 main_window_selected、foreground_protection_check 和 window_check_unavailable。
- macOS 普通聊天从本地工具定义准备能力，首次执行桌面工具时才握手。运行时只连接随包 helper。覆盖组件缺失、进程异常退出、握手超时及后续普通聊天。Swift 包依赖检查限定在仓内来源清单。PRODUCT.md v1.94 已同步。
- Windows 开发构建、模块边界、合成诊断采集和 git diff --check 通过。Node 回归覆盖 Core、Computer、Langfuse、macOS helper 构建脚本及 TUI runtime、SP013 和 computer-wincu，共 718 项，717 通过、0 失败、1 跳过。扩展后的来源清单检查单独复跑 1/1 通过。模拟子进程验证激活前后检查顺序。
- Swift 编译、XCTest、真实微信投递均 UNVERIFIED。真机首先验证无需人工切窗的一轮流程，分别在微信后台、多窗口和其他桌面空间测试，核对窗口、聊天对象、附件与单次收件结果。手动切窗续接仅作异常恢复测试。

## 2026-12-25 · 第十轮手动切窗后的微信附件续接

- 基线 5f86300。首轮 observe 返回 023，模型正常结束，桌面执行为 tool_failed。续轮观察成功后，打开会话两次 contact_not_named，准备附件三次 018，最后触发 CORE_010。旧诊断无法细分三次附件失败。会话回归复现了续轮仅用切窗回复做校验、缺少附件指引的问题。
- 仅在 macOS 微信桌面文件任务选窗受阻后，下一轮明确回复已切换到微信时，打开会话、准备附件的原文校验和模型指引可复用首轮指令。回执、窗口和附件均重新核验。附件诊断新增 transfer_not_named、attachment_unavailable，并区分 invalid_parameters。PRODUCT.md v1.93 已同步。
- Windows 下 npm run build、npm run test:checks、微信诊断合成自检通过。node --test --test-concurrency=4 src/core/test/*.test.mjs src/computer/test/*.test.mjs scripts/langfuse/*.test.mjs 共 683 项，682 通过，0 失败，1 跳过。覆盖首轮准备失败、列窗、选窗、观察受阻和续轮两处校验，以及取消、改目标、清空和重复确认。
- macOS 微信端到端 UNVERIFIED。用测试账号和无敏感内容的桌面样本复测。观察返回 023 并结束后，手动置前微信，回复“我已切换到微信窗口”。确认重新观察并核对聊天标题，准备附件后识别文件面板、选择附件，回到聊天再核对收件人、文件名和大小。以单次发送后的界面回读及测试端收件为准。

## 2026-12-24 · 第九轮场景 3 原生文件选择

- 基线 4e9e514 的回合 C 在文件就绪、面板已识别后单击结果未知，随后三次按键在 window_check 被拒。原始 JSON 没有按键值，无法断言这三次都请求前往文件夹。此前清除保护仅支持回主窗口，导致同一面板内无恢复路径。
- 已准备的桌面文件优先通过 Computer select_attachment 选择。仅使用宿主绑定路径，核验摘要、当前截图、窗口与进程代次，复用 Peekaboo DialogService 精确文件导航、选择验证及打开。仅确认文件选择，不调用聊天发送。选择与发送均防重放，独立保留发送前原聊天、文件与收件人校验。
- 仅前台文件面板的未确认单击可在同一面板重新截图后由附件守卫授权替代导航。自动补图、非文件弹窗、重复点击、组合发送、未知选择结果均不得借此绕行。补充导航类别、目标行诊断和后台 023 收敛。同步来源清单及 PRODUCT.md v1.92。
- 本地先复现面板锁和缺失原生操作，Windows 开发构建与 261/261 聚焦回归通过。覆盖第八轮、第九轮、原生协议模拟、状态切换和错误路径。Swift 原生编译与 XCTest 由功能分支 CI 验证。未向真实联系人发送文件，真实微信端到端 UNVERIFIED。

## 2026-12-24 · 第八轮场景 3 文件面板导航

- 对照基线 f7acc7f 的回合 C 脱敏诊断。prepare_attachment 成功，附件阶段为 file_ready。两次按键的窗口角色为 sheet，filePicker 为 false，附件检查以 wrong_chat 拒绝，未进入引擎。截图后滚动出现 017，随后 sheet_unconfirmed 拒绝后续操作。日志未记录具体按键或 AX 标识，无法确认该弹窗的真实内容。
- 区分文件回执和面板身份。已准备本地文件、同进程、原聊天同窗或有明确父子关系且已截图时，只允许一次独立 Cmd+Shift+G 请求。原生面板身份确认前继续禁止路径输入与提交。支持 Peekaboo 的 open-panel、NSOpenPanel 标识及路径控件证据。截图后后台滚动按需补取当前窗口的 AX 快照。滚动失败作废旧帧，不设置写操作未知锁。未改变用户接管、敏感控件、收件人、文件摘要和防重发要求。
- Windows 开发构建通过。针对 wrong_chat、滚动后锁定及缺少恢复提示先复现再修复，新增 Node 聚焦检查 7/7 通过。覆盖未识别弹窗、单次授权、嵌套文件面板、错误归属、明确拒绝、诊断导出。PRODUCT.md v1.91 已同步。Swift XCTest 随分支 CI 验证，真实微信附件送达 UNVERIFIED，未向实际联系人发送文件。

## 2026-12-24 · 第七轮场景 3 桌面文件发送

- 基线 d7d0a6e。用户已确认文本编辑、会话读取通过，发文件在进入选择面板前连续五次点击结果未知。原 trace 无底层失败证据，不能断言五次都未派发。未调整熔断阈值。
- 单击保留 Peekaboo 原有 AX 优先级。无可操作目标时，在首次派发前复用 WindowRoutedPointerDriver 单击，确认前台和精确窗口，保留原双击与弹窗路径。失败回执和截断原因按固定字段进入诊断。同步来源、校验清单与 PRODUCT.md v1.90。
- 新增按需 prepare_attachment，限本轮点名的桌面普通文件和收件人。核验路径、摘要、文件面板、原聊天窗口及发送前确认。尝试发送后重新观察，不自动重发。仅准备附件才进入本地附件流程。
- Windows 开发构建通过。先复现缺少准备动作、底层失败证据丢失和收件人歧义，聚焦回归 246/246。模拟文件和窗口覆盖内容被替换、错误路径、收件人变化、同 ID 选择器、重复发送与回读。Swift 原生编译与测试由分支 CI 执行。场景 3 Mac 真机与实际送达 UNVERIFIED，未操作真实微信或发送文件。

## 2026-12-24 · 0.13.5 Peekaboo 执行层重构

- 用户授权在现有功能分支重构并推送，包含本地 dcee60a、a0395ba 两笔已有提交。只以锁定的 Peekaboo v4.9.12 为参考，不修改上游 Core，不引入上游 CLI 或服务。此前方案的待评估标记保留为历史。
- 观察改用 DesktopObservationService，内存快照核对窗口与进程代次，截图、AX 和 OCR 通过同一服务获取。OCR 文本不冒充控件 ID。AX 截断不能证明元素消失，保护检查截断扩大预算再查。主窗口使用精确窗口点击和有焦点凭据的定向输入，复用 WithOutcome 回执，保留前台授权、弹窗归属、自绘输入适配、急停、附件确认和不自动重放。
- 微信仅保留可选 open_conversation 与自身的未确认防重放。移除通用操作的微信输入锁和私有 OCR 姓名提示。通用操作不自动验证聊天对象，发送前仍需核对。弱搜索锚点与标题置信度分离，冲突标题不确认。PRODUCT.md v1.89 已同步。
- Windows 构建通过，143 项聚焦回归通过。先复现快捷工具锁住通用输入、截断误判、标题冲突和部分按键继续派发。Swift 编译与 XCTest 由分支双架构 CI 验证。Mac 真实窗口、微信会话及文件发送 UNVERIFIED，未向联系人发送消息。

2026-12-24 · [macOS Computer Use 走通方案修订](solution-plan-2026-12-24.md)（仅方案，待评估；不授权开发或合入）。

2026-12-16 · [真机报告跟进与工具修复](../tool-feedback/STATUS.md)。报告针对 `8b70ab4`，3 项通过、1 项失败、20 项未验证。当前修订修改了 Swift helper，需重新构建并按[验收清单](manual-test-0.13.5.md)复测。

2026-12-15 · SP013 · 目标版本 0.13.5 · 功能分支 `feature/SP013/macos-computer-use`（基线 master `14bdd62`）

- 授权：用户要求把 Peekaboo 调研方案设计进 0.13.5 作为 Computer Use 能力补充；不依赖上游、可照搬源码；macOS 不新增命令/权限页、复用 Windows；用户对平台无感知。
- 需求：[requirements.md](requirements.md)；设计：[design/design.zh.md](design/design.zh.md)（Agent 自审通过）；计划：[design/plan.zh.md](design/plan.zh.md)。
- 目标版本：0.13.5（同 SP013 补丁）。

## 阶段

- [x] 需求与现状调查（调研文档 + 仓库只读盘点）
- [x] 设计与自审
- [x] 计划
- [x] 实施（源码进仓、helper、Node 适配、平台抽象、文案）
- [x] 测试收口与证据（本地 Node/协议/Windows 回归已完成；macOS 真机 UNVERIFIED，见 test-report）
- [x] 文档、本地提交、门禁 GREEN、合入并推送 master（合并提交 `1e8d9e1`，远端 master 已核对）
- [x] 0.13.5 版本准备（`src/tui/package.json`、台账 prepared、发行说明与版本文档同步；实际 npm 发布由维护者触发）

## 当前验证边界

- 本会话环境为 Windows，无 macOS 真机与本地 Swift 编译器；已通过 GitHub `macos-latest` 从进仓源码完成 Swift helper 编译（run 49510047920，commit `0363382`，success），并以 `scripts/build-macos-helper.mjs` 重新构建、生成 artifact 清单并完成 `ping` 协议冒烟（run 49512166206，commit `4d6060a`，success）。临时编译检查 workflow 已在合入前移除，正式 `publish-tui.yml` 的 `native-macos` 构建与冒烟步骤保留。TCC、AX/捕获/输入/OCR、多屏/Retina 与停止恢复仍为 UNVERIFIED，恢复条件见 [test-report](test-report.md#5-unverified-与恢复条件)。
- 文档与 0.13.5 版本准备完成状态在合入 master 后更新；当前 npm latest 仍为 0.13.4，0.13.5 台账 prepared。
- 最新一次本地全量 `npm test`（2026-12-15，日志 `artifacts/macos-final-test.log`）退出码 0：技能 10/10、规格 11/11、产品单元 1896 项（1894 通过 / 0 失败 / 2 既有跳过）、checks 82/82、langfuse 70/70、release 10/10、merge 10/10。

## 集成与交付

- 源分支 `feature/SP013/macos-computer-use`（`6c19789`）→ `master`，合并提交 `1e8d9e15abcc98a35960ac6d38fcb8363a300e2a`；已推送并核对 `origin/master` 一致。
- 功能分支门禁 GREEN：`artifacts/merge-gate/feature-SP013-macos-computer-use-2026-12-15T10-05-15-611Z.md`；合入后 master 复跑门禁 GREEN：`artifacts/merge-gate/master-2026-12-15T10-13-40-635Z.md`（`npm test`、`spec:check`、`skills:check`、`version:check`、`pack-smoke`、`test:upgrade` 全部退出码 0，禁带路径违规 0）。
- 0.13.5 已准备（`release-ledger.json` prepared、`release-notes/v0.13.5.md`、版本文档同步）；实际 npm 发布与正式回执由维护者在 GitHub Actions 手动触发，macOS 真机验收仍按 test-report §5 保留 UNVERIFIED。
