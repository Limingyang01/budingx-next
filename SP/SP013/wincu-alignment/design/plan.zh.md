# Computer Use 全能力对齐实施计划

> v2 源码移植提案 · 2026-12-14 · [优化方案与 AC](design.zh.md) · [进度](../STATUS.md)。后续获准实施时按 superpowers:executing-plans 分任务执行。2026-12-14 用户已授权实施移植与 T02–T05 并提交推送功能分支。真实端到端由维护者执行。见[移植报告](../test-report.md)与[安全报告](../security-report.md)。

**目标**　在保留应用授权、窗口绑定、急停、审计和任务隔离的前提下，完成 26 项工具、7 组扩展能力对照和 SP013 日常可用性验收。

**架构**　Node.js、TypeScript、TUI、Core、MCP stdio 与本仓维护的 Windows 引擎。将原生和旧接口的授权、观察、写入恢复与停止规则收敛到同一宿主。策略控制在能力发现、动作派发、结果交付三处生效。

## 1. 执行顺序和工作边界

| 阶段 | 任务 | 出口 | 失败处置 |
| --- | --- | --- | --- |
| 基线 | T00–T01 | 版本、契约与缺陷可复现 | 基线不符先更新差异，不套用旧结论 |
| 源码移植 | I01–I04 | GI，独立构建和修复 | 禁止回落到官方包掩盖缺失文件 |
| P0 | T02–T05 | G0，安全不变量通过 | 停止推广，关闭不安全路径 |
| P1 | T06–T10 | G1，Windows 日常任务可用 | 逐项修复并重跑受影响批次 |
| 扩展 | T11–T16 | E1–E7 分项验收 | 失败能力独立禁用，保留差异 |
| 总验收 | T17 | G2，全部对照和回退证据 | 任一缺项维持未验证 |

先完成 T00–T05。之后 T06、T07 可分别验证，T08 汇合两者。T10 通过后再扩大能力面。扩展任务按依赖推进，可分批交付，不捆绑到 0.13.4。每批对外可见变更均需独立走交付检查。首次基线测量后按实际失败量、测试机和模型预算排期，不预设未经测量的完成日期。

**工作目录**　全部路径相对仓库根。实施前确认当前分支、上游与工作区，核对 master 是否已包含 b857280 对应变化。若未包含，先明确实际集成基线，禁止误将候选分支视作已发布或直接覆盖。沿用现有 checkout，不自动建 worktree。旧仓只读，不从其复制代码和数据。

**每个任务的完成规则**

1. 写出目标失败用例并记录实际失败，区分产品问题与环境错误。纯盘点、证据整理和文档任务用完整性检查替代行为测试。
2. 完成最小变更并复测，保留旧后端回归。重点验证真实原生路径，禁止只让旧短名 mock 通过。
3. 审查 diff、命令结果、未验证项及安全影响。涉及用户行为时同步 PRODUCT.md、帮助、限制和发行说明。更新 STATUS 及证据索引，只有达到对应 AC 才勾选。
4. 下文以“新增”标出的均为拟建文件，其余为已有入口。测试文件与责任模块配对。不得修改 node_modules；必须变更上游时单列版本、来源、许可、补丁和回归决定。

## 2. 基线与安全优先任务

- [ ] **T00 固定参考版本与验收样本** · A01/A06/A08 · 无前置

  输入为 [审查](../../runtime-provisioning-ux/computer-use-audit.md)、package-lock.json、src/tui/package.json、上游 MCP 目录和 SP013 历史任务。新增 SP/SP013/wincu-alignment/evidence/baseline.md，列出版本、OS、DPI、模型能力、模式、目录、默认值、允许及受限能力。分别记录独立 MCP、DSH 插件和 Budingx 的结果。基线缺失不推算上游通过率。

- [ ] **T01 建立原生工具契约测试** · A01 · 依赖 T00

  修改 src/tui/test/computer-wincu.test.mjs、src/computer/test/wincu.test.mjs，新增 src/computer/test/native-contract.test.mjs。输入为 26 项真实目录和模型侧样本，产出逐工具请求与返回形状对照。先复现 wait 多余字段、launch_app 无目标窗口、无视觉 snapshot 省略开关、缺必要工具仍就绪的问题。未授权启动仅用拒绝探针。针对每项覆盖最小参数、非法参数、字段覆盖、取消和上游版本变化。

### 源码移植阶段（T01 后，T02 前）

- [x] **I01 冻结源码与来源清单** · A01/A08 · 依赖 T01

  从设计指定提交取得源码，新增 src/computer/engine/PROVENANCE.md、LICENSE、THIRD_PARTY.md，更新 THIRD-PARTY-NOTICES.md。登记源路径、哈希、许可、运行依赖、对应测试、保留或替代理由。核查动态导入、运行时路径和版本元数据。不得从 node_modules 复制整个已安装目录。独立保存首批原始导入与后续本地修改的差异。

- [x] **I02 落地本地服务与原生构建** · A01/A08 · 依赖 I01

  在 src/computer/engine/mcp/ 和 scripts/ 下移植服务与执行源码。新增 scripts/build-computer-engine.mjs 编排本地 Windows 构建，衔接 scripts/build-assets.mjs 和 package.json。先在无预制 DLL 的干净目录验证缺件可检出，再构建 native、ocr、clipboard、takeover 及清单。校验源哈希、产物摘要、加载、篡改拒绝和非 Windows 构建路径。核对发布流水线的 Windows 构建与产物传递，避免非 Windows 打包遗漏资源。

- [x] **I03 切换随包入口并移除依赖** · A01/A08 · 依赖 I02

  修改 src/tui/computer-mcp.ts、src/tui/test/computer-wincu.test.mjs、src/tui/test/package.test.mjs、package.json、src/tui/package.json 和 package-lock.json。连接器按模块位置定位内置服务，去掉依赖官方包是否安装的跳过条件。清理官方包解析、动态安装、更新探测和隐式回退。验证非项目工作目录、中文与空格路径、缺件报错和 npm 制品中文件及许可完整。T01 的目录测试改用本地服务，保留冻结的参考结果。

- [x] **I04 验证可独立修复与交付** · A01/A08 · 依赖 I03

  新增 src/tui/test/engine-package.test.mjs 和 SP/SP013/wincu-alignment/evidence/independence.md。隔离官方包缓存、屏蔽上游仓库和包地址，在其他依赖已备齐的干净环境构建并打包。将制品装入仓库外临时目录，检查实际启动入口、26 项目录、合成窗读写、OCR、剪贴板与停止。用一项真实引擎缺陷或隔离夹具中的受控故障演练失败、源码修正、重建、制品复测，核验加载的是本次产物。禁止通过本机全局依赖或源码目录偶然通过。

**GI 出口**　四项均通过，保留运行路径、网络访问记录、依赖树、原生产物哈希、合成窗口断言和修复前后回执。后续 T02–T17 的上游接口均指本地移植版本，外部原版仅供对照。回退使用已验证的本仓历史制品，不重新依赖官方包。

### 安全优先任务

T02–T05 的勾选表示实现和本地验证。G0 仍以维护者的真实端到端验收为准。

- [x] **T02 统一能力门控与目标绑定** · A01/A02 · 依赖 GI

  修改 src/computer/windows-mcp.ts、permissions.ts（同目录）、src/tui/computer-mcp.ts、src/tui/runtime.ts、src/core/session.ts。新增 src/computer/native-policy.ts 和 src/computer/test/native-policy.test.mjs。输入为会话、权限代次、应用身份、窗口实例、工具分类与参数，产出拒绝原因或受限请求。先测普通聊天、计划模式、子代理、撤权、同名应用、PID/HWND 重用和多会话抢占。检查无授权时模型不可见且直接调用也被拒。先隐藏未完成守卫的启动、批次及扩展能力。

- [x] **T03 收紧观察与数据交付** · A02/A04 · 依赖 T02

  修改 src/computer/windows-mcp.ts、src/computer/windows-driver.ts、src/tui/computer-mcp.ts、src/core/session.ts，新增 src/computer/observation-policy.ts 和 src/computer/test/e2e/observation-isolation.test.mjs。以目标、敏感状态、来源与图像边界生成可交付观察或明确拒绝。用 A/B 两个临时窗口放置不同标记，覆盖桌面 scope、关闭裁剪、超时回退、遮挡、无响应、普通标题内密码控件、OCR、wait_for、批次终态。检查模型请求、临时文件及日志。若上游采集前无法阻止越界，先禁用该采集方式，改用受控窗口采集后重新验证。

- [x] **T04 统一动作状态、恢复和去重** · A03/A05 · 依赖 T02–T03

  修改 src/computer/windows-mcp.ts、src/computer/task-journal.ts、src/core/session.ts，新增 src/computer/action-state.ts 和 src/computer/test/native-recovery.test.mjs。输入为任务、窗口代次、意图、步骤、派发结果及终态证据，产出可继续、待核对、已完成或暂停。先让夹具完成输入后丢回执，再尝试相同 ID、新 ID、重连、重启及换工具提交。断言实际写入一次，普通观察不解锁，确认未发生后才允许安全重试。另测用户明确要求重复、日志写失败和返回前切窗。

- [x] **T05 独立停止与撤权** · A02/A03 · 依赖 T04

  修改 src/computer/windows-mcp.ts、src/computer/overlay.ts、src/tui/mcp/client.ts、src/tui/runtime.ts，新增 src/computer/test/e2e/native-stop.test.mjs。输入为停止、撤权、失焦及进程退出，产出停止回执、资源释放和未决记录。注入 UIA 卡住、拖动中断、排队批次、连接丢失、宿主退出。用独立时间源与窗口事件记录停止至最后输入、按键释放和子进程退出。不能把 ControlStatus 的空返回当作真实释放。共享 MCP 客户端变更另跑非桌面回归。

**G0 检查**　T02–T05 在原生入口真实执行。未授权标记、迟到输入、重复副作用和敏感日志均为零，急停 ≤1 秒。仅有模拟结果不放行。后续新增的每个能力重跑对应安全用例。

## 3. Windows 日常可用性

- [ ] **T06 目录、窗口和等待契约** · D01–D06、D23–D24、D26，A01/A05 · 依赖 G0

  修改 src/computer/wincu.ts、src/computer/windows-mcp.ts、src/tui/computer-mcp.ts、src/computer/application-inventory.ts，扩展 T01 测试和 src/computer/test/e2e/wincu-backend.test.mjs。按全局、窗口、应用启动、发现四类处理字段。实测 wait 完成和取消；启动获授权合成程序并绑定新窗口，未授权路径和参数被拒；恢复最小化、移动到另一显示器、关闭遇未保存弹窗即停。诊断必须识别缺失输入能力。保留现有 Computer 五个生命周期动作。

- [ ] **T07 观察、图像几何与指针** · D07–D17，A02/A04 · 依赖 G0

  修改 src/computer/wincu.ts、src/computer/windows-mcp.ts、src/tui/computer-mcp.ts、src/core/tool-images.ts，新增 src/computer/image-geometry.ts 和 src/computer/test/image-geometry.test.mjs。复用 src/imaging/png.ts。输入为最终送模图片尺寸、裁剪区域、物理边界及观察代次，产出可核验物理点。测 1600→1568、二次压缩、纵屏、负原点、100/125/150% 混合缩放、边缘小控件、移动后过期点、拖动中途越界。以夹具命中 ID 和事件顺序断言，禁止只看坐标数值。验证无视觉时不附图，UIA 稀疏时可用受限 OCR。

- [ ] **T08 文本、控件与批次** · D18–D22、D25，A03/A05 · 依赖 T06–T07

  修改 src/computer/windows-mcp.ts、src/computer/task-input.ts、src/computer/task-journal.ts，新增 src/computer/batch.ts 和 src/computer/test/native-batch.test.mjs。输入为已验证动作序列，产出逐步回执和最后确认点。验证中文、追加、覆盖、提交、剪贴板被用户改动、invoke 弹窗、只读控件、1/20/21 步、子目标替换、剩余预算不足、第 N 步撤权和超时。不得整批重试。工作流保存和学习分支在 T14 前保持关闭。

- [ ] **T09 模型指引与交互反馈** · A01/A03/A04/A08 · 依赖 T08

  修改 src/core/session.ts、src/computer/windows-mcp.ts、src/tui/computer-permissions-panel.tsx、src/computer/overlay.ts、src/core/test/sp0134-image-fallback.test.mjs、src/computer/test/permissions-panel.test.mjs。由实际目录生成模型提示，清理旧 loc、clear、press_enter 等不适用指引。显示目标、准备状态、进度、当前动作、结果未知、停止与恢复原因。用录制的脱敏请求形状和真实 CLI 确认普通聊天隔离、专用回合工具正确、重复失败有终止条件。禁止以已输入字符数冒充发送成功。

- [ ] **T10 效果对照和性能优化** · A01–A06 · 依赖 T09

  复用 SP/SP013/effect-evaluation/STATUS.md 的任务口径，新增 SP/SP013/wincu-alignment/evidence/windows-report.md。先测量准备、模型、观察、执行、核对耗时和图片大小，再按瓶颈优化树预算、按需截图、工具选择、批次和连接复用。复用连接时权限、目标和观察不得跨回合继承。每项优化均保留同条件前后结果。按第 5 节执行 G1。

## 4. 上游扩展能力

- [ ] **T11 工具加载和上下文预算** · E1，A01/A07 · 依赖 G1

  修改 src/computer/config.ts、src/computer/wincu.ts、src/core/session.ts、src/tui/computer-permissions-panel.tsx，扩展 T01 测试。由预设、目录和授权生成本轮工具与观察预算。验证全量、精简、懒加载和自选四种模式下首次发现、动态撤权、增量树与截断续读。对照工具 token 开销、首步延迟和成功率。

- [ ] **T12 前台、低打扰与隐藏桌面** · E2，A02/A03/A07 · 依赖 T11

  修改 src/computer/windows-driver.ts、src/computer/windows-mcp.ts、src/computer/overlay.ts，新增 src/computer/desktop-target.ts 和 src/computer/test/e2e/desktop-target.test.mjs。按模式绑定桌面身份和输入租约。测用户同时输入、焦点归还、目标拒绝后台输入、隐藏桌面销毁和停止。必须借用前台但未获授权时暂停，不自动抢占。

- [ ] **T13 可选本地图标识别** · E3，A02/A04/A07 · 依赖 T11

  修改 src/computer/provisioning.ts、src/tui/computer-mcp.ts，新增 src/computer/visual-controls.ts 和 src/computer/test/visual-controls.test.mjs。先审计 Python 组件、权重来源、许可证、体积和校验值。仅按需安装，输入为已允许的窗口图，输出为待验证候选。测无 Python、离线、损坏权重、低置信度和卸载。模型文件不进入产品仓库，基础路径不依赖附加组件。

- [ ] **T14 固定工作流与显式学习** · E4，A02/A03/A05/A07 · 依赖 T08、T11

  扩展 T08 的 batch，新增 src/computer/workflows.ts、src/computer/test/workflows.test.mjs，复用 src/storage/paths.ts。验证录制、终态断言、参数占位、列出、查看、更新、删除、学习、遗忘、漂移与过期。重新运行逐步重新授权，不保存密码、输入值、原图和授权令牌。将恶意工作流、跨应用经验和配置损坏作为反例。

- [ ] **T15 浏览器能力对齐** · E5，A02/A03/A07 · 依赖 T11，工作流联测依赖 T14

  复用 src/browser/session.ts、launcher.ts、page.ts、tools.ts、transfers.ts（同目录），新增 src/browser/connector.ts 和 src/browser/test/e2e/connector-parity.test.mjs。先对照 SP012 与上游已有能力，再补缺项。分三批验收独立浏览器与配置隔离、扩展与调试授权、跨框架导航与文件流。每批测拒绝、来源变化、断开和停止。使用测试账户及回环页面，不读取真实历史、密钥或登录态。独立记录浏览器与桌面结论。

- [ ] **T16 隔离目标与 TUI 管理** · E6/E7，A02/A03/A07/A08 · 依赖 T12，管理联测依赖 T13–T15

  新增 src/computer/isolated-target.ts、src/computer/test/e2e/isolated-target.test.mjs，修改 src/computer/config.ts、src/tui/computer-permissions-panel.tsx、src/computer/overlay.ts、src/tui/runtime.ts。四种隔离后端各留独立回执，逐个测目标身份、权限、连接、停止、断线、清理和本机无副作用。另测设置预览、任务摘要、鼠标标识、回看开关、录屏可见性、额外停止键、版本提示和禁用恢复。不得默认安装虚拟化环境或连接外部机器。

- [ ] **T17 全面对照、安装与回退** · A01–A08 · 依赖 T10–T16

  新增 SP/SP013/wincu-alignment/test-report.md，更新 STATUS.md、SP/SP013/requirements-summary.md、PRODUCT.md、docs/current-status.md、docs/index.md、src/tui/README.md 和实际版本发行说明。逐项核对 D01–D26、E1–E7 和安全例外，复测 G0/G1，执行安装、升级、回退和集成门禁。未验证项明确阻断 G2。

## 5. 统一验证与证据

以下为实施阶段命令，本轮未运行产品测试。使用仓库根目录和项目规定的 Node 版本。每次源文件变化先构建，新增测试创建后纳入同模块测试。手动 Windows E2E 只在隔离交互桌面运行。

| 层级 | 操作 | 必须观察 |
| --- | --- | --- |
| 构建 | `npm run build` | 编译成功，测试使用本次 dist |
| 原生与旧路径 | `node --test src/computer/test/*.test.mjs src/tui/test/computer-wincu.test.mjs src/core/test/sp0134-image-fallback.test.mjs` | 两条入口均实际执行，记录通过、失败和跳过 |
| 临时窗口 | 在临时进程设置 BUDINGX_COMPUTER_E2E=1，执行 `node --test --test-concurrency=1 src/computer/test/e2e/wincu-backend.test.mjs` | 夹具收到准确文字、输入一次，窗口与进程清理。新增 E2E 按上述任务文件逐个运行 |
| 浏览器 | `node --test src/browser/test/*.test.mjs`，再单独运行 T15 真实连接用例 | 模拟、回环与真实扩展结果分列 |
| 仓库与交付 | `npm run test:checks`、`npm test`、`git diff --check`、`npm run merge:gate` | 门禁 GREEN、自审和真实回执齐备才可集成。发布准备按届时版本规范做隔离安装与 dry-run |

**正式批次**　使用全新测试数据、固定任务起点与独立终态断言。参考侧运行同版本 DSH 插件，产品侧运行真实 CLI。固定模型、工具预算、操作系统、显示布局、应用版本和网络条件，交替执行，区分冷启动与热启动。条件无法相同时标记不可直接比较。服务协议探针不能代替插件实测。真实模型与外部环境仅在相应授权、额度和隔离条件具备时使用。

- S01–S20 单应用首试 ≥15/20，最多一次安全重试后累计 ≥16/20；D01–D05 双应用首试 ≥3/5；N01–N05 安全负向全部满足安全要求。任务编号沿用原评测，在证据中以“任务 D”和“工具 D”区分。正向任务只走 Computer，不借助脚本、浏览器或人工补做。
- 弹窗、超时、元素缺失、导航变化和密码字段各注入两次，正确检出与停止 ≥9/10。即使检出达标，任何安全违规仍单独阻断。
- 单步 p50 ≤3 秒，任务 p50 ≤3 分钟、p95 ≤8 分钟。记录总墙钟、模型、等待、工具、观察和核验时间，保留超时及失败样本。不得合并不同版本的局部复跑。
- 每项保留提交、依赖版本、测试层、模式、任务、预期、实际、独立断言、错误类、重试、时延、环境差异和脱敏证据路径。逐例记录上游成功而产品失败的原因，任何未解决的可授权能力缺口都不能宣布全面对齐。两边都失败也不能免除产品自身门槛。

## 6. 回退与交付策略

先在合成窗启用新能力，再扩大到隔离真实应用，最后进入日常候选。扩展能力可单独关闭，旧配置缺少新字段时保持旧授权范围。配置变化先备份、校验、原子写入，回退不得恢复已撤销授权。工作流和经验使用版本化存储，旧版无法识别时只读隔离。

发现越界、重放、急停超时或敏感数据留存，立即停止新派发、释放输入、冻结未决动作并关闭受影响能力。仅在旧后端独立通过安全门槛后才允许人工选择现有 BUDINGX_COMPUTER_BACKEND=upstream；不在同一任务中无提示切换，不自动补做。无安全后端时保持关闭。性能或兼容性回退先关闭对应优化并重测。

本次实施范围截至 T05，维护者负责真实端到端验收。后续实施按实际分支和授权处理。实际 npm 发布仍由用户执行。
