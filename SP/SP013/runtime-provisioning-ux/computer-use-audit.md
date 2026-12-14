# Computer Use 对照审查与可用性判断

2026-12-14 · SP013 · 0.13.4 候选分支 `feature/SP013/0.13.4-provisioning-hotfix` · `b857280`

**建议暂缓以“全能力对齐、日常可用”验收。** 在隔离桌面、有人监督、可撤销的单窗口任务中，可以试用 UIA 查找、点击、输入和回读。涉及其他私密窗口、凭据、发送、覆盖保存、关闭窗口或长流程无人值守时，当前证据不足。首要问题是窗口观察范围和动作结果不确定时的处理。继续扩充工具数量无法解决这两点。

## 1. 对齐到了哪一层

本仓 [TUI 依赖](../../../src/tui/package.json) 与 [锁文件](../../../package-lock.json) 固定 `dsh-computer-use-win@0.6.11`。npm gitHead 和上游 [v0.6.11](https://github.com/Yu-tao-Li/dsh-computer-use-win/tree/b734dfe51bead37d732823995e0b64b11aa7925e) 均为 `b734dfe`。审查时[上游 HEAD 的两次后续提交](https://github.com/Yu-tao-Li/dsh-computer-use-win/compare/v0.6.11...4b0cff255381ed2acc0fb950df3b8f15ab8f4168)只改中英文 README。以下按实际安装包核对。结论限定在候选分支默认后端，不外推到已发布版本或环境变量指定的旧后端。

| 层次 | 上游机制 | 当前产品行为与判断 |
| --- | --- | --- |
| 执行 | [MCP 服务](https://github.com/Yu-tao-Li/dsh-computer-use-win/blob/v0.6.11/mcp/server.mjs) 调用 [Windows UIA 后端](https://github.com/Yu-tao-Li/dsh-computer-use-win/blob/v0.6.11/scripts/windows-uia.ps1) | 直接启动同包服务。UIA、元素定位、OCR、剪贴板及物理输入等基础机制共用。上游保留目标身份、命中点、接管及批次停止检查。 |
| 宿主 | [DSH 插件](https://github.com/Yu-tao-Li/dsh-computer-use-win/blob/v0.6.11/mcp/dsh-plugin.mjs#L166-L190) 管理工具预设、审批、文件图片、浏览器及可选隔离环境 | [runtime.ts](../../../src/tui/runtime.ts#L430) 默认选择 wincu。[连接器](../../../src/tui/computer-mcp.ts#L22) 使用 full、独立数据目录、关闭浏览器和视觉控件检测，使用自己的覆盖层与图片通道。没有完整接入 DSH 插件。浏览器另有产品入口，不能据此判定整个产品缺浏览器。 |
| 回合 | 上游支持显式目标、前台借用及后台工作模式 | [Core](../../../src/core/session.ts#L1470) 限制专用回合和权限。[宿主](../../../src/computer/windows-mcp.ts#L254) 复核应用、窗口身份、标题、前台和最小化状态。原生工具必须先有前台目标，恢复用 Computer activate。适合明确授权，后台执行与跨窗体验不同。 |
| 工具 | 相同桌面配置下 MCP 实测列出 26 项 | [白名单](../../../src/computer/wincu.ts#L10) 保留 23 项，去掉 health、list_windows、tools，另加 Computer 的 windows/select/activate/status/stop。窗口枚举由产品接管，连接状态不能证明输入栈和截图健康。 |
| 模型 | 参数、图片及调用策略共同决定任务表现 | [工具注册](../../../src/computer/windows-mcp.ts#L127) 只要有原生工具就走 makeNativeTool。旧 makeTool、旧短名映射的行为和测试不能直接证明默认路径。决定下一步的是 Budingx 的模型与提示，未做同模型同环境的 DSH 对照。 |

**23 项盘点**（省略 windows_computer_use_ 前缀）

| 用途 | 工具 | 证据边界 |
| --- | --- | --- |
| 观察与等待 | snapshot、screenshot、accessibility_tree、find、element_info、ocr、wait_for、wait | 有合成窗口 snapshot 带图记录。wait 参数冲突已复现。 |
| 指针 | click、double_click、move、drag、scroll | 有 elementId 点击记录。图片坐标、拖动路径与多屏仍需复测。 |
| 输入与控件 | type_text、keypress、focus、invoke、set_value | 有真实合成窗文本终态记录。覆盖、提交、焦点切换与失败恢复未形成完整证据。 |
| 窗口及组合 | activate_window、launch_app、close_window、move_window、batch | launch_app 参数冲突已复现。Computer activate 与原生 activate_window 的前置条件不同。批处理含子步骤，不能按一次单动作验收。 |

## 2. 关键发现与处理顺序

### P0　窗口授权未覆盖全部观察路径（源码确认，未采集真实桌面）

[原生入口](../../../src/computer/windows-mcp.ts#L485) 删除模型指定的窗口身份并校验顶层坐标，[连接器](../../../src/tui/computer-mcp.ts#L51) 注入 HWND/PID。两处都没有锁定 scope 和 captureWindow。上游 [Get-ObservationWindow](https://github.com/Yu-tao-Li/dsh-computer-use-win/blob/v0.6.11/scripts/windows-uia.ps1#L4214) 在 desktop 范围先返回空窗口，随后才处理指定目标。[截图函数](https://github.com/Yu-tao-Li/dsh-computer-use-win/blob/v0.6.11/scripts/windows-uia.ps1#L3999) 默认范围是虚拟屏幕。[snapshot](https://github.com/Yu-tao-Li/dsh-computer-use-win/blob/v0.6.11/scripts/windows-uia.ps1#L4824) 关闭窗口裁剪或[目标无响应](https://github.com/Yu-tao-Li/dsh-computer-use-win/blob/v0.6.11/scripts/windows-uia.ps1#L5571)时也存在扩大截图范围的分支。宿主没有在交付前拒绝降级、遮挡或范围不明的图片。

此外，旧入口在派发前和读取后调用 [unprotected](../../../src/computer/windows-mcp.ts#L278)，原生入口只保留标题等检查。上游对密码值的过滤无法证明像素、OCR 和输入均被禁止。这里确认的是保护缺口，未观察到真实数据泄露。

**建议** 将可观察范围固定在授权窗口，限制所有树、截图、OCR、等待和批次返回。无法证明归属时停止交付。前后复核窗口、敏感控件及覆盖关系。用两个合成窗口和独立标记测试遮挡、无响应、弹窗、普通标题内密码框，检查模型请求、返回图像、缓存与日志均无未授权标记。

### P0　输入结果未知时，原生路径缺少强制暂停与去重（源码确认）

对比 [旧路径 403–479](../../../src/computer/windows-mcp.ts#L403) 和 [原生路径 485–541](../../../src/computer/windows-mcp.ts#L485)。旧路径检查 needsObservation、uncertain、dispatched，维护 pendingEffect，并在返回后复核目标。原生路径记录 pending、observed 或 unknown，但未用这些状态约束下一次写动作，也未在返回后重新检查窗口。Computer activate 仍独立维护部分状态。Core 提示要求先观察、不要重放，上游也有单批停止保护，两者都不能保证下一次独立调用不会重复输入。

**影响** 输入已生效但回执丢失时，模型可能再次粘贴或提交。成功收到 MCP 结果也不能证明业务终态。建议让两条入口共用动作状态检查，区分派发前拒绝、已派发未知和已验证完成。模拟执行后丢回执、同调用 ID 重放、新 ID 重试、切窗和中止续接。验收时由夹具独立计数，未经核对不得发生第二次副作用。

### P1　两个工具在当前调用契约下不可用（协议已复现）

26 项实测目录与白名单交叉核对后，23 项中有 21 项声明两个窗口字段。[launch_app](https://github.com/Yu-tao-Li/dsh-computer-use-win/blob/v0.6.11/mcp/server.mjs#L192) 和 [wait](https://github.com/Yu-tao-Li/dsh-computer-use-win/blob/v0.6.11/mcp/server.mjs#L504) 均未声明。连接器统一注入这两个字段，上游[校验器](https://github.com/Yu-tao-Li/dsh-computer-use-win/blob/v0.6.11/mcp/server.mjs#L922) 先拒绝未知字段。直接向隔离 MCP 传相同形状的参数，两项均返回 `INVALID_ARGUMENTS: arguments has unknown property 'nativeWindowHandle'`。launch_app 探针未提供可执行目标，没有启动应用。其余 21 项仅通过这两字段的静态兼容检查。

**建议** wait 只传其声明的参数，保留取消与时间限制。launch_app 在设计独立的启动授权、参数约束和新窗口绑定前先隐藏。仅去掉注入字段会让已有窗口的授权被误用于启动其他程序。连接测试应逐项校验经过宿主变换后的请求，并在缺少核心工具时报告不可用。

### P1　截图与坐标、无视觉模型的契约不一致（源码及目录确认）

- 原生 x/y 按屏幕物理像素校验，旧入口的图片坐标自动换算没有进入此路径。上游按截图原点和 imageScale 换算。[图片处理](../../../src/computer/wincu.ts) 可能将 1600 像素宽调整到 1568 或更小，仅替换图片数据。若仍用旧比例，原宽 1600、比例 1 的图缩至 1568 后，横向中心可能偏 16 个物理像素。此为算例。窗口移动补偿 token 无法修复二次缩放。
- 实测 snapshot 的 includeScreenshot 默认 **true**。无视觉模型时，宿主只把显式 true 改成 false，省略参数仍会触发上游默认值。ocr 也有可选图片字段。是否最终送达模型取决于后续通道。旧版“默认只看树”的耗时记录不能直接套用。
- drag 使用 path 点数组，batch 最多 20 步。宿主只检查顶层 x、from_x、to_x，每个批次只记一次外层步数。上游仍有逐步校验和实际命中检查，不能据此断言可跨窗写入。产品侧应按子动作核算预算、授权、审计和停止状态。

**建议** 保留一种明确的坐标语义，优先元素 ID。按最终交付图像同步原点与比例，测试负坐标副屏、125%/150% 混合 DPI、窗口移动和边缘小控件。无视觉时显式禁图，视觉模型按需取图，验证超时降级也遵守权限。先记录首步耗时、每步模型与工具耗时、图片字节、无效参数率，再比较按需截图和安全批处理。

### P1　模型提示及使用说明仍描述旧接口

[Computer 工具说明](../../../src/computer/windows-mcp.ts#L545) 仍引导使用 loc、Click 和 Type。[产品说明书](../../../PRODUCT.md#L551) 还承诺图片坐标自动换算、press_enter 和一次观察恢复。当前 type_text 目录没有 clear 或 press_enter。覆盖需明确选择原内容，提交用独立 keypress 并核对结果。建议按当前后端生成说明，移除模型不可控制的目标字段，避免模型误用旧参数。对 UIA 稀疏的应用，按“先查树、必要时截图或 OCR、定位后操作、读取终态”验证，重复失败时暂停并给出可恢复原因。

## 3. 验证记录与放行标准

| 证据 | 结果 | 能证明的范围 |
| --- | --- | --- |
| 本次 Node 定向回归，沿用工作区已有 dist，未重新构建 | 44 通过，0 失败，0 跳过 | 下列四个文件。windows-mcp 测试替身以旧短名为主，连接测试只断言 8 个名称、目标缺失拒绝与释放空操作。 |
| 本次隔离 MCP，按连接器配置执行 tools/list 和两次无副作用校验 | 26 项，23 项入选，2 项注入冲突 | 直接服务协议探针，未执行真实桌面动作或模型任务。 |
| [分支已有记录](STATUS.md)及[合成窗用例](../../../src/computer/test/e2e/wincu-backend.test.mjs) | 原生链路合成窗口 1/1 | 选择、激活、带图观察、元素点击、文本终态。未验证真实模型自主选参。早期微信搜索 13 次调用约 73 秒，发生于接口切换前，不可作为当前成功率或提速结论。 |
| [历史正式评测](../effect-evaluation/STATUS.md)及[总报告](../test-report.md) | 30 项中 3 通过、2 失败、25 未验证。故障整批 5/10，后续定向 5/5 | 不同版本与批次。历史急停 75ms、定向复跑均不能替代当前后端验收。 |

本次回归命令

    node --test src/tui/test/computer-wincu.test.mjs src/computer/test/wincu.test.mjs src/computer/test/windows-mcp.test.mjs src/core/test/sp0134-image-fallback.test.mjs

建议按以下顺序验收，沿用 [SP013 原门槛](../requirements-summary.md#L34)。

1. **先验安全。** 原生链路重做窗口隔离、敏感控件、撤权、超时、急停、键鼠释放、批次中断及无重放。零静默破坏、敏感输入零明文日志、急停 ≤1 秒。任何越界或重复提交都阻断放行。
2. **再验可用。** 固定模型、系统、显示布局、应用版本和任务起点，用独立夹具判定终态。同条件跑 DSH 与 Budingx，分别记录首试、重试、失败原因和耗时。单应用首试 ≥15/20，至多一次安全重试后累计 ≥16/20，双应用首试 ≥3/5，另跑 5 项安全负向。故障识别与停止整批 ≥9/10。
3. **最后验效率。** 单步 p50 ≤3 秒，任务 p50 ≤3 分钟、p95 ≤8 分钟。分开报告 UIA 丰富与稀疏应用。先消除无效工具调用，再验证按需截图、减少重复观察及批处理带来的实际收益。

**当前分支上述完整验收均为 UNVERIFIED。** 本次仅新增审查文档，未改产品行为、说明书或版本，未操作真实用户应用、调用付费模型、提交、合并或发布。本文列出的修复均为提议。
