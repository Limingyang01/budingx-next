# macOS Computer Use STATUS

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
