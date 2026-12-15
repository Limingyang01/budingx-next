# STATUS：runtime-provisioning-ux（SP013 · 0.13.3）

> 2026-12-15 · 0.13.4 已发布。当前版本采用内置 Windows 引擎和统一应用授权，权限页直接列出全部可识别应用。参见[应用授权状态](../application-access/STATUS.md)和[0.13.4 发布核验](../test-report.md)。以下为各阶段记录。

- 有效范围：requirements.md AC-PV-01…10；设计 v1 / 计划 v1（2026-12-11）。
- 批准来源：用户 2026-12-11 15:41「那你修复一下，建议在开启computer use的权限的时候就进行下载，并且最好给出用户提示以及相关进度条即可，如果没办法拿到进度，那就处于loading状态，提示用户不要误操作，下载成功后才能开启computer use的能力」；版本/分支「修复在0.13.3版本即可，单独拉出分支修复」。设计自审（Agent，2026-12-11 委托）通过：状态机单一事实源、意图语义兼容、headless 无注入视为 ready、阶段表单调性有单测约束。
- 允许动作：feature 分支、计划/实施/测试/交付、各阶段中文本地提交、门禁 GREEN 后合入 master 并推送、0.13.3 发布前准备；不含打标签/npm 发布/远端设置/分支删除。
- 基线：master `86e4187`；分支 `feature/SP013/0.13.3-provisioning-progress`。

## 阶段

- [x] 需求（requirements.md）
- [x] 设计 v1 自审（design/design.zh.md）
- [x] 计划 v1（design/plan.zh.md）
- [x] 实施 T1–T6（提交 a6d33b7 / 13cf7f9 / 18a6ba4 / 878f57c / 5e273a6）
- [x] 测试收口 T7：全量 1835 项 1833 PASS / 0 FAIL / 2 既有跳过；边界 PASS；live 供给+handshake PASS（[test-report.md](test-report.md)）
- [x] 交付 T8：记录、门禁 GREEN、合入 master、推送；0.13.3 prepared + 干净副本 dry-run PASS

停点：无。下一步：维护者在 GitHub 手动触发发布（branch=master，version=0.13.3，tag=latest）。

## 任务证据

| 任务 | 文件 | 命令/cwd | 结果 |
| --- | --- | --- | --- |
| T1 | src/computer/provisioning.ts、test/provisioning.test.mjs | `node --test src/computer/test/provisioning.test.mjs`（仓库根） | 6/6 PASS（RED 3 失败首跑） |
| T2 | src/computer/mcp-runtime.ts、test/mcp-runtime.test.mjs | 同上换文件 | 14/14 PASS |
| T3 | permissions.ts / tools.ts / windows-mcp.ts + 两测试 | `node --test src/computer/test/*.test.mjs` | 86 PASS / 1 既有跳过 |
| T4 | core/events.ts / core/session.ts + sp0133-preparing-state.test.mjs | `node --test src/core/test/sp0133-… sp013-computer-continuation…` | 30/30 PASS |
| T5 | tui/runtime.ts / tui/computer-mcp.ts + runtime.test.mjs | `node --test src/tui/test/runtime.test.mjs` | 8/8 PASS |
| T6 | 面板/app.tsx/reducer.ts + sp0133-provisioning-ui.test.mjs | tty pixel 套件 | 3/3 PASS（旧面板 RED 1 失败） |
| T7 | 全量 | `npm run test:unit` / `npm run test:checks` / live 脚本 | 1833 PASS / 0 FAIL / 2 跳过；边界 PASS；live PASS |

live 日志：artifacts/quality-runs/sp0133-provisioning/live-provision.log（本地忽略）。全量日志：artifacts/sp0133-unit-full.log（本地忽略）。

## 集成与发布

- 门禁：`npm run merge:gate` **GREEN**（2026-12-11T08:13:53Z；报告 artifacts/merge-gate/feature-SP013-0.13.3-provisioning-progress-2026-12-11T08-13-53-239Z.md，本地忽略）。
- 预演：`git merge-tree --write-tree 86e4187 75f5e48` 退出 0 无冲突；outgoing 6 commits / 26 files。
- 合入：master 被旧 codex worktree 占用，经用户 2026-12-11 16:3x 明确授权在该干净 worktree 内 `merge --ff-only`（86e4187..75f5e48）；本仓未接管其他 checkout。
- 推送：`git push origin master` 成功；远端 master = `75f5e4812b2d409bce6c74eca28de56ccd1634d3`；`merge-base --is-ancestor 75f5e48 origin/master` OK。
- 版本准备：0.13.2 回执收尾（registry integrity sha512-5EdV66SJ…、provenance SLSA v1、run 48732897512 三作业 success、隔离安装+HTTP smoke PASS；CI artifact 未下载记缺口）→ `npm run version:prepare -- patch --iteration SP013` 生成 0.13.3；发行说明与入口文档同步（提交 6399559）。
- 发布 dry-run：干净副本 `git clone`@6399559 + `npm ci --ignore-scripts`（exit 0）+ `CI=true npm run publish -- --dry-run --expected-version 0.13.3 --tag latest`（exit 0）：state `dry-run-complete`、tarball 243 files、integrity `sha512-oLmLnavTN4kcRuWog7t3H/5tdRJgQLjKK6U0l8fNuFg9NCjD5pW7iOqlkeV+lLskKdWr/CwFTX4ulYoDw+NMng==`、安装后 CLI 0.13.3 + 本地 HTTP 流 smoke PASS、externalProvider UNVERIFIED（无真实 Provider 凭据）。临时副本已删除。
- 首次发布尝试（run 48751648856，源 `8bfc1c9`）：publish 作业在 npm 上传阶段返回 `TLOG_CREATE_ENTRY_ERROR (500) unexpected result from transparency log`，命中 npm 官方事件「Delays in package publish with provenance」（09:05 UTC 起，09:21 UTC 仍在修复）；`release:resolve -- --version 0.13.3` 确认 `not-published`，未产生半成品版本、版本号未被占用。处置：待事件恢复后以相同参数重跑（branch=master，version=0.13.3，tag=latest，dry_run=false），成功后按 buding-npm-release 收尾。
- 最终状态：实现+版本准备均已合入并推送 master——源提交 `beeee75`（`git merge --ff-only 75f5e48..beeee75`），远端 master = `beeee75f8282543c7e3e273cebbf7b1f0c6bd620`；门禁复跑 GREEN（含 version:check 0.13.3，2026-12-11T09:02:10Z）。0.13.3 prepared，未发布，待维护者触发工作流。

## 0.13.4 热修（功能分支，待用户测试）

- 用户现场报告（2026-12-11 20:40）：面板显示「准备失败：Windows-MCP 供给缺少 home 配置」，无法自动安装。
- 根因：`createProvisioningController` 的默认 ensure 在 runtime 装配未传 `home`（生产 `options.home` 为 undefined）时直接报错；其他存储模块均有 `homedir()` 默认，仅该新控制器漏了兜底。
- 修复：默认解析当前用户 home；`setEnabled(true)` 在意图已开启（如上次失败）时仍调用 `start()` 重试；面板 Space 在失败态改为触发重试而不是关闭意图，提示改为「按 r 或 Space 重试准备」。
- 行为目标（用户 2026-12-11 指示）：打开/开启即自动下载安装，安装完成自动处于开启状态，无需手动配置。
- RED→GREEN：provisioning「默认 home」与 application-permissions「重复开启重试」各 1 例首跑失败后通过；面板 tty 用例扩展 Space 重试断言。
- 版本：0.13.3 已发布（回执 run 48756867426，已登记 ledger）；本热修进入 0.13.4（prepared，功能分支 `feature/SP013/0.13.4-provisioning-hotfix`，**不自动合入，待用户测试通过**）。
- 0.13.4 干净副本 dry-run（`git clone`@6228ef8 + `npm ci --ignore-scripts` + `CI=true npm run publish -- --dry-run --expected-version 0.13.4 --tag latest`）：CI 安装 exit 0、dry-run exit 0、日志 `Dry run passed; no publication`（tarball 与 integrity 由 CI 发布时复核）。

## 0.13.4 普通聊天桌面任务引导（用户现场 21:00 报告，功能分支）

- 现象：普通聊天发送「打开微信给憨憨发一条你好，我是budingx的信息」，模型未使用 Computer（普通聊天按设计不暴露电脑工具），改用 PowerShell/UIA/OCR 自拼桌面自动化并启动 upstream Windows-MCP，4 分钟无结果、弹出「AI is about to take control」确认框。
- 修复：普通聊天系统提示增加硬性引导——桌面任务直接让用户发送 `/computer <原任务>`，禁止 Shell/PowerShell/UIA/OCR/自写脚本拼装桌面自动化或启动 Windows-MCP 等外部桌面工具。
- RED→GREEN：runtime 能力测试新增提示词断言（移除该提示行 1 失败 → 恢复后通过）。

## 0.13.4 同应用弹层截图修复（用户现场 21:10 报告，功能分支）

- 现象：`/computer` 微信任务中，首个 Snapshot 成功后，Type 触发的搜索弹层/第二 Weixin 窗口被判「capture obscured by another window」，之后所有截图/Snapshot 失败，3 次同参熔断。
- 根因：shim 的 `verify_uncovered` 只信任本进程 UI 与 overlay，未区分「同一已授权可执行文件的其他顶层窗口」；应用级授权应覆盖同应用弹层。
- 修复：新增 `same_app_window`——同路径 exe 的窗口重叠放行（凭据类标题仍拒绝），外来窗口仍按 Z 序遮挡拒绝。
- RED→GREEN：scope fixture 新增「同应用窗口覆盖允许」用例（旧 shim 报 obscured 失败）→ 通过；boundary fixture「外来窗口伪造 overlay 仍拒绝」保持 8/8 OK。

## 0.13.4 对齐 wincu 的坐标/恢复/弹层语义（用户 2026-12-11「直接参考 wincu」授权）

- 现象（用户实测）：/computer 微信任务中模型用截图图片坐标点击（忘加窗口原点 x=200）→「坐标必须位于窗口内」；一次点击被弹层判定遮挡后任务被 `BUDINGX_COMPUTER_010` 永久锁死，后续点击全拒，只能反复搜索。
- 对齐 wincu：
  1. 图片坐标：最新截图（PNG 宽高 + 捕获窗口几何）记录到任务；loc 落在窗口外但落在截图范围内时按比例换算为屏幕坐标；屏幕坐标仍有效。
  2. 恢复语义：任何成功的 Snapshot/Screenshot 重新建立已知状态（清除 uncertain/pendingEffect），取代「未知输入即熔断」；旧调用仍不重放。
  3. 同应用弹层：shim 的遮挡、点击落点、前台校验放行同一可执行文件的窗口；凭据标题与外来窗口保持拒绝。
- RED→GREEN：新增 windows-mcp 用例（图片坐标换算 + 观察解锁）首跑失败→通过；两个旧用例按新语义更新（观察后可继续；续接回合观察后允许新动作）；scope fixture 增加同应用落点/前台放行；boundary fixture 8/8 保持。

## 0.13.4 中文输入与截图参数修复（用户现场 21:54 报告，功能分支）

- 现象：模型反复输入同一句仍显示错字（「你好，，是budingx」），并反复传 region 截图失败。
- 取证：computer journal 记录的 Type 输入长度 12、SHA-256 `0752ad013b7f`，与「你好，我是budingx」完全一致——工具边界文本正确；上游对 <20 字符文本逐键 SendKeys，中文经活动 IME 串字。
- 修复：shim 将上游 `_LONG_TEXT_PASTE_THRESHOLD` 置 0，纯文本全走剪贴板粘贴（保存/恢复剪贴板）；Type 摘要提示 clear/press_enter；截图 schema 移除 region/display/save_path，误传返回 CAPTURE_FAILED。
- RED→GREEN：scope fixture 新增阈值断言（旧 shim 失败）→ 通过；capture 用例新增 schema 断言；boundary 8/8；windows-mcp 37/37。

## 0.13.4 A 路线：执行后端替换为 wincu（用户 2026-12-14 确认）

- 决策：用户明确「直接参考别人已经实现的做法」，并选择 A：桌面执行层替换为 dsh-computer-use-win（MIT，Node MCP server），保留产品的授权面板/回合/审计/停止。
- 实现：`src/computer/wincu.ts` 映射层（8 个产品工具 → `windows_computer_use_*`，注入 nativeWindowHandle/processId 作用域）；`createWincuConnector`（独立 DSH_HOME=`~/.budingx/computer/wincu`，关闭 wincu 浮窗/指示/自动更新）；runtime 默认 wincu，`BUDINGX_COMPUTER_BACKEND=upstream` 回退；宿主支持 elementId 与 Type(text/press_enter) 语义。
- 依赖：产品 package.json 增加 `dsh-computer-use-win@0.6.11`；根 devDependencies 同步用于测试。
- 验证：wincu mapping 单测 2/2；真实 MCP 握手（工具面 8 个、ControlStatus 空操作、未授权调用拒绝）；真实窗口只读 Snapshot（135 节点、元素 id、PNG 1030KB）通过；全量单测待回填。
- 全量回归（A 路线）：**1841 项 1839 通过 / 0 失败 / 2 既有跳过**；依赖白名单用例按显式新增 wincu 更新；`/team` 用例为负载偶发超时，单独复跑通过。
- **真实端到端（合成窗口）：PASS**。`BUDINGX_COMPUTER_E2E=1 node --test src/computer/test/e2e/wincu-backend.test.mjs`：产品宿主 + wincu 后端 + 临时窗口 fixture，完成 windows→select→activate→Snapshot（元素 id + PNG 截图）→Click(elementId)→Type(中文文本)，fixture 回执逐字符一致（`SP013 wincu 你好，我是budingx`），8.3s。
- 剩余：真实微信任务需用户环境实测（需在面板授权 Weixin.exe）；用户通过后跑门禁合入 master 并发布 0.13.4。
- 门禁与打包（A 路线，最终树 `f20cf2d`）：`npm run merge:gate` **GREEN**（2026-12-14T01:41:07Z）；干净副本 `git clone`@f20cf2d + `npm ci --ignore-scripts` + `CI=true npm run publish -- --dry-run --expected-version 0.13.4 --tag latest` **exit 0**：state `dry-run-complete`、tarball 244 files、integrity `sha512-y3Jl7Npb/4kPQBnZ8rNTVV/63xu8TvK8Ydnc93Tn10CD8VCEGdfvburJmJp28p9GbS7z/lXER+aQWRNP2OJifw==`、安装后 CLI 0.13.4 + 本地 HTTP 流 smoke PASS、externalProvider UNVERIFIED。
- 阻塞点：真实微信任务需用户实测（面板授权 Weixin.exe）；用户确认后合入 master 并发布 0.13.4。
- 微信只读探测（2026-12-14，未输入、未发送）：wincu 能定位微信主窗口（hwnd 39325074 / pid 14568）；UIA 仅 6 个节点（4.0 自绘界面），OCR 可读出聊天列表中文文本并给出**屏幕坐标**（coordinateSpace=screen、imageScale=1），截图正常。结论：微信必须走「截图 + 视觉/OCR 定位」；产品已默认让视觉模型获得 Snapshot 截图，Click 支持图片坐标与元素 id。Ctrl+F 未能唤出微信 4.0 搜索框，模型应直接点击截图中的搜索框。
- 用户实测反馈（2026-12-14 10:40）：/computer 回合反复报 `Computer 截图未能交付，请重新观察（BUDINGX_CORE_002）`。根因：wincu 截图默认 1600px 宽，超过产品 `tool-images` 的 MAX_EDGE=1568，图片被丢弃后会话触发交付校验。修复：对照 wincu 原仓库——其默认截图 1600px，DSH 适配层用 `WCU_IMAGE_MODE=file` 只回路径，内部视觉 helper 用 1280；我们不改引擎参数，在适配层用产品既有 `deriveModelPng`（与粘贴图片同一管线）压到 1568px/1.5MB base64。回归：wincu mapping 3/3（含超限 1600px 派生、合格图原样透传）、computer 套件 92/93（1 既有跳过）、真实 e2e 1/1、连接器 1/1。全量单测与门禁在合入前重跑。

## 0.13.4 真实模型端到端（2026-12-14 10:56，用户授权本地执行）

- 环境：本机默认 MiniMax-M4，/computer 回合（computerTask），真实微信窗口，WeChat 已在面板授权；产品宿主 + wincu 后端。
- 结果：**PASS**。24 次工具调用、142s、turn completed；6 截图 / 5 点击 / 3 输入 / 2 按键 + 观察/激活。截图确认「憨憨」会话出现绿色消息「你好，我是budingx」（10:56）。
- 过程问题（不阻塞）：4 次无效调用被拒（Click 无 elementId/loc、Type 无 text，`BUDINGX_PERMISSION_001`），白耗 4 个模型回合；微信 4.0 UIA 仅 2 节点，观察依赖截图。
- 平均每步约 6s（MiniMax-M4 单次请求含推理 4–7s + 工具执行）；有效动作 ~10 个，观察/验证 ~10 个，无效 4 个。
- 对齐原仓（Snapshot 默认不带截图，按需 use_vision/Screenshot）后真实端到端复测（2026-12-14 11:11，不发送消息的搜索/进入会话任务）：**13 次工具调用、73s、0 次参数错误**；对照对齐前发送任务 24 次/142s/4 次参数错误。扣除发送步骤（约 4–5 次调用）后仍约少 25% 步数、快约 30%。
- 用户 11:49 复测仍见 `Computer 截图未能交付（BUDINGX_CORE_002）`：本机用副屏真实截图（1600x860）验证派生/交付均正常，判断其 TUI 仍加载旧 dist；同时按原仓对齐取消硬断言——图片未附加时保留文本并说明，连接器加一次 `maxWidth=1280` 重取兜底。新增 core 用例（超大图 → 工具结果非错误 + 提示）与 wincu `oversizedImage` 用例；定向 42/42。
- 用户 13:41 复测：新构建下 Computer windows/select/activate/Snapshot 均正常，随后模型请求 **Provider HTTP 400**。为定位，provider 非 2xx 错误现在附带服务端脱敏原因（截断）；provider 测试 60/60 通过。
- 用户 14:20 复测：模型把 Type 结果里的 `length: 2` 误判为「没带 text」，重复输入导致微信搜索框变「憨憨×8」。修复：Type 成功回执追加明确说明（已输入 N 字符/重复会追加/覆盖用 clear）、Type 新增 clear（Ctrl+A 覆盖）；wincu mapping 5/5、连接器 1/1、合成窗口 e2e 1/1。

- 用户 14:2x：Computer Use 进行中的提示样式不好看且只在单屏出现。按原仓做法重做 Overlay：EnumDisplayMonitors 枚举全部屏幕、每屏绘制呼吸边缘光（win32 编译冒烟 2.5s 通过），状态胶囊圆角渐变+描边+发光点并放在目标窗口屏幕；overlay 单测 2/2。
- 用户 14:33：模型打开正确会话后，点击输入框连续失败 3 次（`必须提供 elementId、loc 或 label`，模型实际传了 x/y），退回搜索。修复：Click/Scroll/Move 接受 wincu 原生 x/y，宿主按截图几何换算，错误文案改为「elementId、loc 或 x/y」；定向 42/42、合成 e2e 1/1。
- 用户确认「Computer Use 全部能力对齐原仓」：Computer 回合改为直接暴露 wincu 原生工具面（23 个桌面工具，名称/schema/描述原样），移除自造包装；宿主注入 nativeWindowHandle/processId、校验 x/y 在授权窗口内、保留回合/审计/停止/覆盖层；保留 windows/select/activate/status/stop 生命周期。证据：连接器原生工具名 1/1、真实合成窗口 e2e（snapshot 截图+elementId 点击+type_text）1/1。
