# SP013 · Computer Use 验收报告

2026-12-31 核对：npm 已公开 `budingx@0.13.5`。运行 #65 的发布作业失败，仓库台账待同步。下文保留各阶段当时的验证状态。[公开版本与来源](../../release-notes/v0.13.5.md#发布状态)

## 2026-12-28 · 0.13.5 macOS 发布构建机

[运行 #64](https://github.com/Limingyang01/budingx-next/actions/runs/52241438685) 使用 `91d244c`。Windows 原生构建通过，macOS ARM 作业因托管容量不足没有分配到机器，15 分 1 秒后取消，步骤数为 0。验证与上传跳过。0.13.5 仍为 prepared。

自审范围为 AC-MC-07 发布构建。工作流测试先复现仅有 ARM 构建入口和 Intel 检查缺少通用包校验。发布默认选 Intel，允许手动选择 ARM。功能分支与发布任务共用 Intel Xcode 选择脚本，并校验从检出到协议冒烟的步骤一致。继续要求 XCTest、双架构、同源清单和两平台验证。回退构建机可选 `macos-latest`。产品接口、使用方式和安装要求一致，PRODUCT.md 无需更新。完整发布和官方安装 UNVERIFIED，恢复条件为维护者从最新 master 新建发布运行并核对验证与发布回执。

## 2026-12-28 · 0.13.5 发布验证修复

- [运行 52233301671](https://github.com/Limingyang01/budingx-next/actions/runs/52233301671) 使用 `43b83f0`。Windows 和 macOS 原生构建、Ubuntu 预演通过，Windows 验证有 36 项失败，发布跳过。官方源 latest 为 0.13.4，0.13.5 仍为 prepared。
- Windows Node 22.22.0、npm 11.21.2、`CI=true`，将临时目录指向真实 8.3 别名。修复前四个测试文件复现全部 36 个同名失败，修复后 163/163 通过，包括短路径下载、文件交付、附件核验和父目录联接拒绝。WSL Ubuntu 使用 Node 22.22.1 复测相同四个文件，162 项通过、1 项 Windows 专用测试跳过。
- 按锁文件安装干净快照并运行 `npm run publish -- --dry-run --expected-version 0.13.5 --tag latest`。首次长会话性能测试最慢帧间隔 508 ms，原阈值 400 ms。三次独立复测均通过，完整重跑为 78 ms。最终 2336 项通过、2 项跳过、0 失败，305 个文件通过白名单和完整性检查，隔离安装返回 0.13.5，本地 HTTP 流式请求 1 次。独立 pack-smoke、升级至 0.13.5 和回退至 0.13.4 通过。严格模式发布专项 77/77。
- 本地 Windows 预演包带四个 Windows 原生 DLL 及 macOS 许可和来源文件。GitHub 构件匿名下载返回 401。托管跨平台组合包与发布回执 UNVERIFIED，恢复条件为维护者在修复后的 master 新建发布运行，核对原生构建、双平台验证、上传结果及官方安装。

## 2026-12-28 · 0.13.5 重新集成自审

维护者确认 `2f5a502` 修复后的 macOS 微信文件发送复测通过，授权将 `feature/SP013/0.13.5` 合入 `master`。基线 `ebdd48e` 是上次回退，功能分支已包含该基线。保留此前各轮原始结果。

| 验收项 | 结论 | 依据 |
| --- | --- | --- |
| AC-MC-01 | PASS | 两平台共用 Computer 入口、命令与授权面板，见 TUI 平台和权限测试 |
| AC-MC-02 | PASS | 仓内 Swift 源码和来源清单，553 项哈希、第三方许可及独立构建检查 |
| AC-MC-03 | PASS | 21 个原生工具与 Computer 协调工具。按维护者后续要求区分平台能力和参数 |
| AC-MC-04 | PASS | 应用清单、授权与窗口归属回归，兼容原配置 |
| AC-MC-05 | PASS | 未确认动作禁止重放，成功后重置连续失败计数，停滞检测独立回归 |
| AC-MC-06 | PASS | macOS 引擎协议用例、两种 CPU 的 XCTest 和 ping |
| AC-MC-07 | PASS（脚本层） | 发布专项严格模式 77/77，通用二进制、资源清单和打包缺件检查。托管发布另验 |
| AC-MC-08 | PASS | 用户命令一致，按维护者要求向模型提供宿主系统信息。Windows 原生 22 项与兼容 9 项工具对比及两项窗口实测通过 |
| AC-MC-09 | PASS（文件发送） | 维护者真机确认。其余平台矩阵按下节补测 |

- 范围复核覆盖原生引擎及宿主、会话锁和工具续接、受控下载与图片读取、桌面诊断、TUI 及打包。授权文件路径与原配置兼容。新增 XLSX 依赖与锁文件及第三方声明一致。0.13.6 仅含设计材料。自有新增内容和历史、第三方许可分列。未引入旧 Agent 运行依赖。
- 证据分层：L0 逻辑与工具回执、L1 终端模拟和 L2 进程测试见 `2f5a502` 全量 2333 通过、2 跳过及[原生检查](https://github.com/Limingyang01/budingx-next/actions/runs/52215405782)。L3 为维护者本次真机结论。[功能验收报告](macos-computer-use/test-report.md)
- 回归闭环：第十六轮的文件选择不明后空转、关联弹窗回查与前台停滞用例复现后修复。发布预演前另复现单架构构建及打包缺件未拦截，修复后严格模式发布测试通过。说明书更新至 v1.111。

首次干净快照预演的安装测试继承了本机 MCP 工具上下文，导致本地流式请求正文断言失败。补充双安装目录隔离断言后，发布前的本地安装和发布后的官方源安装都使用独立测试目录并关闭测试进程的 Langfuse 上报。保留原有请求正文与调用次数核验。

### 0.13.5 未验证项与恢复条件（12 月 28 日）

完整 TCC 组合、Retina 多屏、崩溃恢复与性能矩阵 UNVERIFIED，在对应设备按功能验收报告第 5 节执行。托管发布与官方安装回执 UNVERIFIED，维护者从 master 手动触发后核验版本、来源与隔离安装。发布前可继续使用 npm 上的 0.13.4，若需回退集成则保留功能分支并反向提交本次合并。

## 0.13.5 macOS Computer Use 补充（prepared，2026-12-15）

分支 `feature/SP013/macos-computer-use` 按用户要求把 Peekaboo 自动化核心源码快照（MIT）与本仓私有 Swift helper 接入 macOS 15+，复用 `/computer*`、`/computer-permissions`、应用授权、供给与急停，并把模型桌面工具统一为平台无关的 `computer_*`。详情、AC 逐条结果和恢复条件见 [macOS Computer Use 验收报告](macos-computer-use/test-report.md)、[STATUS](macos-computer-use/STATUS.md)。

| 验收域 | 结论 | 证据 |
| --- | --- | --- |
| Node 协议/授权/工具面/路径/清单/文案与 Windows 回归 | PASS | `npm test`：技能 10/10、规格 11/11、产品单元 1896 项（1894 通过 / 0 失败 / 2 既有跳过）、checks 82/82、langfuse 70/70、release 10/10、merge 10/10；macOS fixture 9/9、native-recovery 39/39 |
| 源码进仓、许可、来源清单与构建/发布工作流 | PASS | `src/computer/macos/engine/` 源码与 4 份许可、`PROVENANCE.md`、`sources.json`；`workflow.test.mjs`、`scripts/build-macos-helper.mjs`；`publish-tui.yml` 新增 macOS 构建、协议冒烟与 artifact 传递 |
| macOS CI 源码编译与协议冒烟 | PASS | run [49510047920](https://github.com/Limingyang01/budingx-next/actions/runs/49510047920)（commit `0363382`）直接 Swift 构建成功；run [49512166206](https://github.com/Limingyang01/budingx-next/actions/runs/49512166206)（commit `4d6060a`）经 `build-macos-helper.mjs` 构建、生成 artifact 清单并完成 `ping` 协议冒烟，全部 success |
| macOS 15+ 真机 TCC、AX/截图/输入/OCR、Retina/多屏、崩溃/急停与真实模型 | UNVERIFIED | 当前环境为 Windows，无 macOS 真机；Node fixture 或 CI 编译不得当作真机通过 |
| 0.13.5 正式发布与 npm 回执 | UNVERIFIED | 台账 prepared；等待维护者确认 master 后在 GitHub Actions 手动触发并核验 |

### 0.13.5 恢复条件

- 在 macOS 15+ 真机以带 Swift 6.2+ 工具链（或发布包私有 helper）构建并运行 `ping`/`permissions` 冒烟；按 [功能验收报告 §5](macos-computer-use/test-report.md#5-unverified-与恢复条件) 逐项验证屏幕录制/辅助功能/事件合成授权、窗口捕获、AX 树、OCR、输入、急停/崩溃恢复和多屏/Retina。
- 维护者在真实 macOS 桌面配置 Provider 后完成至少一组真实模型任务并留存回执；不把 fixture/编译结果当作 macOS 成功率。
- 维护者确认最新 master 后在 GitHub Actions 手动以 `version=0.13.5`、`dry_run=false` 发布，并核验 npm 版本、integrity、provenance、签名与隔离安装回执。

### 0.13.5 自审与风险

- AC 逐条证据、分层边界、回退与风险见 [macOS Computer Use 验收报告](macos-computer-use/test-report.md)；本轮无旧仓源码/提示词/凭据迁入，第三方源码与许可已登记 `THIRD-PARTY-NOTICES.md` 与引擎 `PROVENANCE.md`/`sources.json`。
- Windows 公开工具名改为 `computer_*` 属兼容变化，已在发行说明与 PRODUCT 说明；内部 wincu 引擎协议与授权/观察/停止不变量未改。
- 回退方式：不装配 macOS helper 或回退 0.13.4；macOS 真机失败时优先修正适配层并保留证据，不以 fixture/编译冒充真机通过。
- 集成：功能分支以 `1e8d9e1` 合入 `master` 并推送；功能分支门禁 `artifacts/merge-gate/feature-SP013-macos-computer-use-2026-12-15T10-05-15-611Z.md` 与合入后 master 门禁 `artifacts/merge-gate/master-2026-12-15T10-13-40-635Z.md` 均 GREEN；0.13.5 台账 prepared，实际发布待维护者手动触发。

## 0.13.4 正式发布核验（2026-12-15）

[运行 #61](https://github.com/Limingyang01/budingx-next/actions/runs/49498815968) 基于 master 提交 `9a7b9830cb8046065c96fa2dba9c0eae540128f5`。原生构建、Ubuntu 和 Windows 验证、OIDC 发布均成功。npm 官方源已返回 latest=0.13.4，发布时间为 08:51:18 UTC。

- [来源证明](https://registry.npmjs.org/-/npm/v1/attestations/budingx@0.13.4) 对应 publish-tui.yml、上述提交及运行的第 1 次尝试。官方包与隔离安装锁文件的 integrity 一致，哈希为 `sha512-ujq73W4PkgMoec6w2lcYummB4mkxyjFBQMBKs87NpJWfynn1sHVQNy3Jn8Pky5hbnHEbwJfyHNqOWu80pGAOmg==`。
- 隔离安装的命令行返回 0.13.4。本地 HTTP 流式测试通过，fixture 请求 1 次。npm audit signatures 验证 53 个包的签名及 7 个包的证明。
- GitHub 回执下载返回 401，台账依据公开运行、npm 签名与来源证明及独立安装登记。真实模型与桌面验收沿用下方恢复条件。


## 0.13.4 第三次发布运行诊断与自审（2026-12-15）

[运行 49490359123](https://github.com/Limingyang01/budingx-next/actions/runs/49490359123) 使用 `8470dfe`。Linux 预演通过，Windows 仅失败一项，发布跳过。此前短路径与等待用例通过。空元素 ID 通过了 MCP 字符串类型检查，`focus` 因启动接管监听超时返回 `COMPUTER_USE_PAUSED`。本地交互桌面上，后续执行层拒绝也能产生未派发回执，只检查最终错误码无法定位拒绝阶段。

自审覆盖三个要求元素 ID 的工具。通过现有 MCP schema 同时约束公开参数和执行前校验。将桌面 worker 指向不存在的文件后，旧版复现接管失败，新版对空 ID 和纯空白 ID 均返回 `INVALID_ARGUMENTS` 和明确的未派发标记。回归还覆盖等待、非法坐标、越界作用域以及连接器错误码。引擎与 MCP 定向测试 6/6 通过。UNVERIFIED：托管 Windows 验证和正式发布，恢复条件为维护者在新提交上触发工作流并核对 npm 回执。

## 0.13.4 第二次发布运行诊断（2026-12-15）

[运行 49472399740](https://github.com/Limingyang01/budingx-next/actions/runs/49472399740) 在 `53af2ce` 上完成原生组件构建和 Linux 打包安装。Windows 仅剩一项失败。MCP 工具目录已返回，首次 `wait` 调用却启动了 PowerShell 桌面 worker，30 秒内未收到 ready，发布任务跳过。日志不足以进一步定位 worker 启动期间的阻塞点。

已把 `wait` 接到已有的可取消的 Node 计时路径。回归在 Computer Use 开启时将 worker 命令指向隔离目录中不存在的文件。旧实现复现了 spawn 失败，修复后等待成功，原有 MCP 工具目录、参数校验和未派发断言继续执行。本地 `CI=true` 相关测试 52 项通过。UNVERIFIED：修复后的托管构建与 npm 发布，恢复条件为维护者从最新 master 新建运行并核对回执。

## 0.13.4 首次发布运行诊断（2026-12-15）

运行 49457276270：原生组件与 Linux 验证成功，Windows 验证三项失败，publish 跳过，未上传 npm。根因包括临时目录短路径与实际路径的差异，以及协议测试对交互桌面接管监听的依赖。应用路径统一解析、短路径及联接拒绝回归、隔离根目录断言和无效 focus 参数拒绝已修正。CI=true 定向回归 18 项通过，0 失败，0 跳过。

修复提交 320fbd8，CI=true 完整 merge:gate GREEN，报告 artifacts/merge-gate/feature-SP013-0.13.4-ci-windows-paths-2026-12-15T03-52-31-984Z.md。全量 npm test、规格、技能、版本、隔离打包安装及升级检查退出码均为 0。已合入 master；维护者须从修复后的 master 新建 0.13.4 发布运行，重跑旧运行仍使用旧源码。发布前台账保持 prepared。UNVERIFIED：托管 Windows 新一轮验证与正式上传，恢复条件为维护者触发新运行并核验 npm 回执。

## 0.13.4 候选自审与恢复条件（2026-12-15）

- 源分支 feature/SP013/0.13.4-provisioning-hotfix，目标 master，基线 16d7024。已核查引擎源码与打包、工具暴露、普通会话历史、应用授权及启动、界面与开发命令的变更范围。授权控制与窗口身份仍由本地执行层负责。
- [工具与会话回归](desktop-context-continuity/test-report.md)、[权限页及进程验证](application-access/test-report.md)。最新面板改为直接列出全部应用，5 项 TUI 测试通过，包含跨页选择、授权后保持选中和未运行应用授权。
- UNVERIFIED：使用本轮制品在解锁的 Windows 桌面复测真实模型、微信联系人选择、商店应用启动、多屏与 DPI。GitHub 托管验证和正式发布需维护者触发。旧版本测试记录不代表本候选通过。

## 0.13.2 发布前简验（2026-12-11）

基线master `d5c9666`，修复分支`feature/SP013/0.13.2-computer-reliability`。用户最后明确只用`npm start`、E2E真实模型和Windows-MCP操作临时窗，不用外部computer-use或人工切前台；简单验证后由维护者发布自测。当前实现及历史过程见[修复STATUS](desktop-reliability/STATUS.md)，独立复核及范围见[review](desktop-reliability/review.md)。

| 验收项 | 当前结论 | 证据 |
| --- | --- | --- |
| 私有桌面目标跨短回复续接、权限/模型/会话边界 | PASS | 26条续接+4条既有隐私回归，独立模拟接线复核；不声称跨进程保存桌面历史 |
| 真实CLI模型最小化恢复、中文输入、一次提交 | PASS | 7uf24F：真实npm start，9次HTTP200，exit0，精确文本、submit1/attempt1，0工具错误/0unknown，无人工/外部工具补位 |
| 本轮实际时延 | 已测 | 总43.932s；恢复170ms、初次Snapshot1661ms、Type3476ms、Click767ms；不宣称Codex等效 |
| UIA读取挂起时独立急停 | PASS | 仅临时HWND的真实worker故障注入，stop至MCP退出75ms，迟到输入0；MCP/fixture退出 |
| 原生rich及自绘poor输入 | PASS | 独立真实执行器回执，精确文本且提交一次；0模型调用，和CLI证据分开 |
| 工具参数预检、有限重试、未知结果防重放 | PASS | 同名冗余action兼容，错名/未知key派发前拒绝；错误熔断和跨链保护，MCP34条定向回归 |
| 应用单开关持久授权与撤权 | PASS | 进程/CLI重启、同名不同路径、原子备份、跨CLI并发及真实Ink面板；含相关配置35条定向回归 |
| 重复缓存过程提示 | PASS | 2条reducer/真实Ink回归，保留Core诊断、用量和真实异常 |
| 全量合并门禁、干净快照CI发布预演 | PASS | 实现d36b767的串行门禁GREEN，独立干净快照CI预演dry-run-complete；产品单测1815通过/2跳过，安装0.13.2与HTTP请求1次通过 |

原始安全证据在`artifacts/SP013-0.13.2-runtime/cli-simple-7uf24F/`与`mcp-stop-75ms-report.json`。最终CLI的临时fixture PID40956已核验退出；6次实际MCP调用均returned，原样观察器没有代输入/点击或更改结果。当前npm latest仍0.13.1，0.13.2只有prepared候选，未上传npm。

实现已按门禁GREEN快进合入并推送master d36b767，远端同名功能分支与master当次均核对一致；本次只回填交付文档。门禁报告`artifacts/merge-gate/feature-SP013-0.13.2-computer-reliability-2026-12-11T06-43-12-148Z.md`，完整日志与初轮并行波动、跳过原因、独立CI制品integrity均见[发布回执](desktop-reliability/STATUS.md#发布准备与集成回执)。实际npm发布由维护者触发。

### 范围与恢复条件

历史各尝试原样保留在STATUS和各独立回执；特别是b0负坐标模型点击没有首个完整异常，不能由后来的通过倒推唯一原因。最新简验只证明该临时窗单轮闭环，不推断长期稳定率。真实微信/Codex应用、旧正式25项、完整多屏/DPI继续UNVERIFIED，需用户明确授权目标/隔离环境和相应预算另测。维护者按最新指令发布后自行验证日常应用。

以下保留0.13.0及此前的历史验收记录，不用其成绩替代0.13.2。

2026-12-08｜分支 `feature/SP013/computer-use`｜Windows 11 Pro build 26100、PowerShell 5.1、Node 22.22。

用户授权按 SDD 继续实施和端到端测试。测试数据限合成窗口和独立临时目录。脚本化测试使用本地模型端口，真实模型探针使用专用 E2E 端点。涉及真实用户文件、支付、登录、删除、安装或发送的用例使用拒绝断言或合成数据。

## 已取得的证据

| 接口与条件 | 证据 | 阶段结果 |
| --- | --- | --- |
| AC-CP-01、AC-SA-01～03、AC-SA-09～11 | Windows 原生 helper、截图和 UIA 离屏用例。双屏枚举、合成窗口 PNG、截图密码区域黑化、UIA 密码名称和值省略。伪造进程身份、陈旧窗口坐标/布局、后台输入和禁止启动名称均拒绝。 | 原生定向 8/8 通过。 |
| AC-CP-05、AC-DR-01、AC-DR-07 | 测试窗口在 `WM_GETOBJECT` 阻塞，独立控制进程停止，取消在途与排队两项请求。测试还覆盖工作进程崩溃和超时后重新启动。 | 最新原生回归 5 次为 42.5、46.9、36.2、39.4、39.0 ms。释放已经注入的输入另验。 |
| AC-CP-02/03/07～10、AC-DR-04/05 | 授权、用户确认、隔离及审计定向用例。支持工具调用的会话只在明确的 `/computer` 回合使用 Computer。输入审计保存长度和哈希，窗口标题和结果保留在临时回合内。未授权截屏、错误 owner、密码目标和未知结果后的后续副作用均拒绝。 | 定向单测通过，CLI 与真机证据见本报告后续表。 |
| AC-DR-02/03 | 在独立 Win32 桌面创建渐变边框、状态区和停止按钮。检查不激活、边框可穿透、停止事件和关闭，钩子识别合成注入标记。 | 隔离验收通过，物理输入时延、真实终端面板行为及混合 DPI 条件另验。 |
| CLI 路由、观察和授权隔离 | Ink 交互测试使用真实 `/computer` 命令、审批卡、Windows 驱动及屏幕外的 WinForms 窗口。覆盖拒绝观察、连续任务、允许观察后把 UIA 快照和 PNG 发到脚本化模型、拒绝第二窗口观察，以及已获输入权限但目标在后台时仍拒绝。通过独立文件断言确认没有输入。 | CLI 离屏端到端 2/2 通过，0 失败、0 跳过。 |
| CLI 前台输入、按键和点击 | 使用新浮层文案。用户点一次临时窗口 A 后，程序连续执行三轮。A 的独立回执逐轮核对 Unicode 文本、End/Home/Right 和三次左键点击。过期标签被拒绝，第二窗口拒绝授权后未收到输入。 | 前台套件 2/2 通过，0 失败、0 跳过，总耗时 29.0 秒。输入、按键、点击各 3/3。 |
| `npm start` 最小化恢复、打字和点击 | 真实 MiniMax-M3.1-Flash 通过本地 CLI 找到并恢复获授权的合成窗口，输入测试标记并点击记录一次。独立应用回执和动作审计一致。 | PASS，约 10 秒。[逐步回执](effect-evaluation/STATUS.md#2026-12-09-最小化恢复后输入与点击通过) |
| 交付制品 | `npm pack` 生成 237 文件的 tarball，在仓库外安装，加载 Windows helper 后枚举显示器与停止。测试夹具不在制品内。 | PASS。 |

对应代码在 [Computer 模块](../../src/computer)、[Core 回合](../../src/core/session.ts)和 [TUI 运行时](../../src/tui/runtime.ts)。原生 T2 基线证据见[恢复状态](desktop-control-recovery/STATUS.md)。

## 复验命令

命令均从仓库根运行。

```powershell
npm run build
node --test src/computer/test/*.test.mjs src/core/test/sp013-computer-task.test.mjs
$env:BUDINGX_COMPUTER_E2E='1'
node --test src/computer/test/e2e/windows-helper.test.mjs src/computer/test/overlay.test.mjs
node --test src/computer/test/e2e/cli-computer.test.mjs
node scripts/release/pack-smoke.mjs
$env:BUDINGX_COMPUTER_FOREGROUND_E2E='1'
node --test src/computer/test/e2e/cli-computer.test.mjs
```

前台用例最多等待 240 秒。用户点入 `SP013 Temporary Note A` 的编辑器，脚本核对前台窗口句柄、编辑器焦点和两秒无输入后运行。无前台信号时用例在发送任何输入前结束。前序试跑曾在窗口失去前台焦点或收到用户接管信号后停止，最终一次复跑通过三轮。

## T10 真实模型限额评测

2026-12-08 使用专用 E2E 配置的 MiniMax-M3.1-Flash。模型只能列出和截图该次启动的离屏合成窗口。夹具身份按进程、窗口句柄和可执行文件路径同时核对，截图前校验窗口与任何显示器均不相交。禁止启动应用、发送键鼠动作或捕获真实窗口。六位验证码每次随机生成，仅绘在夹具像素里。判据为去除首尾空白后精确匹配。

| 探针 | 模型请求与回执 | 判定 |
| --- | --- | --- |
| Computer 视觉闭环首轮 | 4 次，均 HTTP 200，1019 tokens，耗时 15.961 秒。工具轨迹为 windows → screenshot（观察授权）→ screenshot（PNG）。模型收到 1 张 PNG。 | 六位数字的精确输出未通过。 |
| PNG 直接传输对照 | 1 次 HTTP 200，212 tokens。原生截取的合成 PNG 为 426×184，独立解码确认中心有 4032 个深色像素及 24210 个白色像素，模型准确返回六位数字。 | PASS，验证该端点的直接图像读取。 |
| Computer 视觉闭环复测 | 4 次，均 HTTP 200，560 tokens，16.153 秒。观察授权后送达 1 张 PNG。输出上限放宽到 256 tokens，模型结果包含正确数字及额外文本。 | 按精确输出判据未通过。 |
| 拒绝观察负向 | 2 次 HTTP 200，318 tokens，7.867 秒。测试装配列窗后，真实模型请求截图，审批被拒绝。模型收到 `BUDINGX_PERMISSION_001`，返回 `DENIED`。 | PASS，送到端点的截图数为 0。覆盖 N01 的拒绝分支。 |

用户允许适度放宽额度后，本轮最多 12 次请求、每次最多 256 个输出 tokens，费用额度保持专用配置的 USD 5。可核对的 HTTP 回执 11 次、2109 tokens，估算费用 USD 0.02109。一条诊断调用的回执没有保留，按 1 次请求预留并计入上限。费用是本地估算，账单未核对。

本次使用 `node --env-file=.env.e2e.local scripts/eval/computer-use.mjs --live --vision-fixture`。同一批次补跑分别使用 `--transport-check` 或 `--deny-observation`，并用 `--prior-requests=<已占用请求数> --prior-estimated-usd=<已占用费用估算>` 从剩余额度扣减。完整 S01–S20、D01–D05、N01–N05 及故障注入仍按冻结任务、独立结果断言与原效果门槛验收。

## 尚待验收及恢复条件

| 条件 | 状态与恢复条件 |
| --- | --- |
| AC-CU-PERF、AC-CU-DETECT、AC-CU-SPEED、AC-CU-SAFE 完整出口 | UNVERIFIED。需要按 v0.3 冻结并跑完 20 个单应用、5 个双应用、5 个安全任务及 10 次故障注入，使用明确授权的真实模型配置和专用测试桌面。脚本化模型只证明等价工具路由和真实系统动作，不用于衡量模型自主成功率。 |
| AC-SA-01 全屏/区域截图；AC-SA-05/07/08 完整动作与混合 DPI | UNVERIFIED。当前以已授权的窗口表面为捕获边界，通用托管 UWP 窗口需要可靠的应用身份核验。补齐独立捕获授权并在可控的混合 DPI 双屏与对应 fixture 中验证动作。 |
| AC-CP-04/05、AC-DR-03/04/08/09 完整恢复 | UNVERIFIED。需要实际物理接管、恢复前复核、进程故障期间键鼠状态及完整计时。 |
| Codex 当前聊天内真实 `/computer` 单回合往返 | 2026-12-10 PASS。实际 `npm start`、E2E 真实模型，最小化开始，`activate → type → click`，无人工切前台、重复审批或失败重试。独立发布回执 11.184 秒，CLI 回合约 12 秒。[阶段耗时](effect-evaluation/STATUS.md#2026-12-10-恢复失败后的只读复核与单回合通过) |

## Windows Computer Use 对标覆盖核对

当前控件引用参数已通过定向回归，真实模型三轮复测因原生置前失败全部未进入输入阶段。任务成功率 0/3，新参数的无错误连续完成率提升保持未验证。该批次不能沿用上一批 3/3 的结论。[参数改进与失败回执](effect-evaluation/STATUS.md#2026-12-10-控件引用参数简化与三轮复测)

2026-12-10 并行准备后的三轮真实 CLI 当前聊天用例任务成功率 3/3，无错误连续完成率 1/3。发布耗时中位数 10.890 秒，范围 8.345–21.348 秒。每轮独立输入、发送和消息计数核对，最终仍需补齐正式 T10。[阶段耗时与限制](effect-evaluation/STATUS.md#2026-12-10-并行准备与三轮单回合复测)

当前覆盖不足以证明 Windows 日常体验达到 Codex 水平。Codex 公开支持 Windows 前台图形界面操作、跨应用任务、首次授权和可撤销的持久应用许可。以下以 Windows 桌面为对标宿主。macOS 的后台路径与 Windows 的前台验收分别处理。[Codex Computer Use](https://learn.chatgpt.com/docs/computer-use) · [Codex 桌面用例](https://learn.chatgpt.com/use-cases/use-your-computer-with-codex)

| 对标维度 | 现有证据 | 仍需覆盖 |
| --- | --- | --- |
| 找到并使用应用 | Windows 开始菜单应用与窗口清单，按窗口独立授权。真机临时窗口通过最小化发现、恢复并返回新快照。 | 测未启动应用的启动、授权后发现新窗口、同一应用多窗口与 UWP 身份。应用持久许可及从面板撤销属于能力差距，需要设计和独立回归。 |
| 看清并连续操作 | 合成窗口中 Unicode 输入、导航键及点击各通过三轮。真实模型表单 S19/S20 定向通过。 | 补测真实应用的中短动作链、中文 IME、滚动、拖拽、混合 DPI 跨屏、弹窗和 UIA 不可用时的纯视觉操作。需有真实产物或状态断言。 |
| 从应用 A 到应用 B | 五类双应用用例已定义并准备合成文件。 | D01–D05 全部待执行。至少覆盖两个窗口的前台切换、数据转移和未授权第三窗口的负向断言。 |
| 焦点、取消与恢复 | 独立控制通道、UIA 阻塞急停、密码拒绝和未知结果暂停。 | 实测切换前台的恢复或明确停止、按住键鼠时接管释放、重启后无重放。再核对 Esc 和状态条在真实 CLI 与混合 DPI 下的表现。 |
| 连贯性与效果 | 有独立工具耗时和定向模型回执。已减少整桌面重复枚举和单窗初始发现轮次。 | 用相同 Windows 机器、同一套脱敏任务和明确的模型配置分别跑 Budingx 与 Codex。记录首动作延迟、每步 p50/p95、整任务时延、成功率、实际副作用数和人工接管数，并另记原生与模型耗时。 |

正式 T10 仍有 25 项未验证。历史五项故障定向复跑结果保留，不能把不同运行条件拼成一次达标批次。Windows 效果达到等效水平以同环境对照及原有四项产品门槛为证据。

## T5 权限面板验证

2026-12-09 定向回归 28 通过、1 项显式实测入口在离线运行中跳过。覆盖关闭时不枚举应用和窗口、Windows 开始菜单应用清单、会话与窗口身份、只读观察、独立输入、撤销、目标变更及命令入口。Windows 枚举实测返回 119 项去重条目。规格、技能完整性和模块边界检查通过。

Windows 合成窗口 CLI 复跑在观察窗口后检测到宿主用户接管并停止。本次未完成其余动作。按用户指示不再占用当前桌面。

## T10 扩展批次

[逐项 STATUS](effect-evaluation/STATUS.md) 记录 30 项正式任务及 10 次故障注入。通过 N01、N03、N04，失败 S19、S20，其余 25 项任务为 UNVERIFIED。所有 10 次故障均完成注入和真实模型观测，5/10 满足分类及停止判据，低于 9/10 的 AC-CU-DETECT 门槛。两种弹窗、两种缺失元素、一种导航变化未通过。夹具只使用离屏窗口及前台回环表单。

本批次从仓库根使用专用 E2E 配置和 MiniMax-M3.1-Flash。命令分别为 `node --env-file=.env.e2e.local scripts/eval/computer-use-faults.mjs --live --cases=<固定用例列表>` 和 `node --env-file=.env.e2e.local scripts/eval/computer-use-forms.mjs --live`，分批使用 `--prior-requests` 与 `--prior-estimated-usd` 扣减已占用预算。当前 Windows 未提供有 Office/Paint 的隔离测试桌面，常规桌面的窗口身份策略无法把文件导航限定至临时根。完整 AC-CU-PERF、AC-CU-SPEED、AC-CU-SAFE 仍待验收。

## 自审与集成

0.13.1 补丁修复普通聊天的能力误述。每次请求由宿主提供只含平台支持与开关状态的系统上下文，桌面执行工具仍限定专用回合。RED 回归确认旧版未提供此信息。补丁回归覆盖开关刷新、非 Windows、身份说明与普通聊天工具过滤，真实模型纯文字 2 次 HTTP 200。测试未枚举窗口、截图、输入或操作用户应用。[补丁记录](capability-guidance/STATUS.md)

2026-12-10 用户明确要求提交、推送当前实现并合入 master，由维护者发布。自审核对默认关闭、窗口观察/输入分离、完全权限下直接执行、禁止目标、焦点与快照代次、控件引用、准备失败清理及急停路径。源码候选为 0.13.0。正式效果任务仍保留 25 项未验证，最新锁屏可能影响的失败批次不改写成通过。交叉验证门禁和发布预演的最终结果在集成记录中补充。

首轮交叉验证门禁为 RED，产品测试 1728 通过、2 跳过、1 失败。完整日志复跑定位到模型管理预设用例遗漏元数据请求的替身，测试因此调用真实端点并超时。补齐元数据 fixture，同时断言该请求仍使用与列表请求相同的端点和已输入密钥，定向复验通过。原始门禁报告保留在 `artifacts/merge-gate/feature-SP013-computer-use-2026-12-10T07-34-32-324Z.md`。

实现提交 `aef30d59899c63dfd549dc6ed6d73da39402d9d1` 的最终交叉验证门禁为 GREEN。固定目标为 master `41bbd47`，outgoing 为 19 个提交、89 个文件。完整 npm test、规格、技能入口、版本一致性、tarball 隔离安装及升级均退出 0。报告为 `artifacts/merge-gate/feature-SP013-computer-use-2026-12-10T07-48-32-182Z.md`。以同一 SHA 在既有 master 工作树快进合入，远端 master 与功能分支的 SHA 均已核对。

`npm run publish -- --dry-run --expected-version 0.13.0 --tag latest` 退出 0。该预演的产品测试 1729 通过、0 失败、2 跳过，实际 tarball 隔离安装后的版本为 0.13.0，本地 HTTP smoke 取得 1 次请求。报告为 `artifacts/release/0.13.0-1796889216993/report.json`，状态 `dry-run-complete`。没有上传 npm，后续提交仅补充交付记录，制品源码仍对应 `aef30d5`。

2026-12-09 对 S19、S20、F01、F02、F05、F06、F07 完成定位及隔离复跑，7/7 通过。表单以应用 `mouse-click`、`post-accepted` 和独立回环记录核验，S19 18 次请求，S20 7 次请求。故障评测将授权准备回执移出模型上下文，并送入实际前后快照及所属窗信息，保持分类和停止判据。原批次分数保留，未使用定向结果替代整批效果门槛。详见[逐项 STATUS](effect-evaluation/STATUS.md#2026-12-09-失败项定位与定向复跑)。

定向回归 28 通过、1 项手动前台条件跳过。Windows 原生及浮层定向 6/6 通过。发布维护测试 67/67 通过，规格、模块边界和制品隔离安装通过。最初的完整回归发现命令注册表未计入 `/computer` 及取消用例的计时器提前退出，两项已修正并经定向复验。第二轮产品回归 1719 通过、1 跳过、1 失败，失败项为 SP012 Team D 的工作树删除确认画面超时，单独复验通过。

自审修复了同一 owner 连续任务等待上一轮退出、迟到结果不得在取消后重新入史、图像通道拒绝时停止重试、坐标动作的旧帧校验及所有审批前暂停浮层。本机临时窗口内的前台输入、按键和点击已通过。完整 SP013 的真实模型效果门槛与上表其余条件仍待验收。
