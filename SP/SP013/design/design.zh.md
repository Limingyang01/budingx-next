# SP013 · Computer Use 设计

版本 v0.1（设计草案，待 Agent 自审）｜2026-12-08｜基线 master `41bbd47`｜分支 `feature/SP013/computer-use`

需求正本：[computer-permissions](../computer-permissions/requirements.md) · [screen-actions](../screen-actions/requirements.md) · [desktop-control-recovery](../desktop-control-recovery/requirements.md)｜迭代汇总：[requirements-summary.md](../requirements-summary.md)

范围来自路线图 r8 与用户 2026-12-08 口径（"日常可用，中短任务可以跑完"；"优先实现 windows"）。技术方案、阈值与错误码为 MODEL_PROPOSED。

## 1. 范围与依据

本轮交付 Windows 前台受控的 Computer Use，目标是**单应用或最多两应用、8–30 个动作的中短任务可以跑完**。不是通用自主操作电脑，不做后台、不做多 agent 并行、不做 3+ 应用长流程。

| 需求 | 交付 | 依据 |
| --- | --- | --- |
| computer-permissions | 能力探测、应用/屏幕授权、撤销、急停、审计 | 路线图 r8 SP013；CAP-L2-16；高级能力计划 |
| screen-actions | 截图、UIA 快照、点击/输入/滚动/拖拽、多屏/DPI、焦点校验 | 同上 |
| desktop-control-recovery | 诊断、运行指示、用户接管、停止/重启不重放、高影响确认 | 同上 |
| 效果门槛 | AC-CU-PERF / DETECT / SPEED / SAFE | [调研报告 §12](../../../docs/requirements/computer-use-research/research.md) |

**明确不做**：3+ 应用长流程、>50 步、无人值守/后台、动态实时界面、支付/登录/凭据、CAD/Blender/专业 IDE、macOS/Linux、后台虚拟桌面、多 agent 并行、视觉 grounding 模型/OCR 服务、剪贴板作为默认输入通道。

**保留行为**：三档权限模式与审批语义、`~/.budingx` 单一数据根、Core 的 IO 边界、模块依赖方向、现有工具/命令/无头事件流、SP012 的浏览器工具与图片通道。

## 2. 当前状态（已核对的事实）

- 工具装配在 `src/tui/runtime.ts:416` 的 `tools: ToolHandler[]`；`BrowserHost` 以 `browserHost.tool` 加入并在 disposers 中 `dispose`（`src/tui/runtime.ts:517`）。Computer 按同样方式装配。
- `ToolHandler` 已有 `preflight`、`requiresApproval`、`mandatoryApproval`、`capability`、`target`、`execute`（`src/core/tools.ts:59-104`）。`mandatoryApproval` 的语义正是"完全权限也强制走审批"，适合高影响动作。
- `ToolContext` 提供 `approved`、`userApproved`、`signal`、`emit`、`sessionId`、`permissionMode`（`src/core/tools.ts:19-49`）。工具结果支持 `{ text, images: ToolImage[] }`，图片通道由 SP012 打通。
- 权限以 `capability: read|write|execute|network` 判定（`src/core/permissions.ts:15`）；浏览器交互要求完全权限（SP012）。CU 同样按 `execute` 处理。
- 模块边界脚本 `scripts/checks/module-boundaries.mjs` 目前没有 `computer` 规则；新增 `src/computer` 时必须加规则，并把 `computer` 加入其他模块的禁止依赖列表，否则边界检查会漏报。
- 构建只执行 `tsc -p src/tui/tsconfig.json`；`src/tui/package.json` 的 `files` 只含 `dist/`、README、LICENSE。helper 资源必须在构建时进入 `dist/`，否则 npm 包缺资源。
- PowerShell 路径解析已存在（`src/exec/interpreter.ts:31`，`%SystemRoot%/System32/WindowsPowerShell/v1.0/powershell.exe`），可复用。
- 全仓无 Computer Use / UIA / SendInput 代码；参考副本没有 computer-use 目录（recovery build 的 stub，见[排查 §4](../../../docs/reference-tui-replication-audit.md)）。本轮无可参考实现，代码全自写。

## 3. 方案总览

```text
TUI runtime（src/tui/runtime.ts）
  └─ ComputerHost（src/computer/host.ts）
       ├─ ComputerSession（每 owner：授权、停止、日志、串行队列）
       │    ├─ ScreenGuard（应用/屏幕授权、高影响分类、密码字段）
       │    ├─ Journal（动作日志、幂等键、恢复）
       │    └─ Verifier（动作后断言）
       └─ Driver（接口）
            └─ WindowsDriver（PowerShell 长驻 helper + NDJSON）
                 └─ scripts/computer/windows-helper.ps1（C# Add-Type：UIA/SendInput/GDI/DPI/钩子）
```

- **一个工具** `Computer`，`action` 分派：`status` / `displays` / `windows` / `screenshot` / `snapshot` / `click` / `type` / `key` / `scroll` / `drag` / `activate` / `launch` / `assert` / `stop`。
- **Windows 优先**：`process.platform !== 'win32'` 返回 `BUDINGX_COMPUTER_001`；其他平台后续另立设计。
- **权限档位**：只有 `full_access` 允许 CU 动作；`read_only` / `workspace_edit` 在 `preflight` 拒绝并提示切换。理由：CU 是 `execute` 级能力，与 SP012 浏览器交互一致；避免在"工作区内修改"档位下产生桌面副作用。
- **应用级授权**：首次对某应用的动作触发审批；批准后本会话内同应用不再逐步问；"始终允许"写配置（默认关闭，需显式选择）；`/computer revoke` 立即撤销。
- **停止**：`/computer stop`、回合取消（AbortSignal）、TUI 中断都映射到同一 stop；helper 收到 stop 后停止派发、释放键鼠、丢弃队列。
- **不重放**：Journal 记录 `sessionId/step/actionId/idempotencyKey`；崩溃/重启后未完成动作标 `unknown`，需要用户复核，不自动重试。

## 4. 感知与坐标

### 4.1 显示器与 DPI

- helper 启动时设置 **Per-Monitor DPI Awareness V2**（`SetProcessDpiAwarenessContext`），避免系统缩放下的坐标漂移。
- `displays` 返回每个显示器的 `bounds`（虚拟桌面物理像素）、`workArea`、`dpi`、`scale`、`primary`、`deviceName`。虚拟桌面坐标可为负（左/上显示器）。
- 模型图片坐标 → 屏幕坐标：`screen = displayOrigin + imagePoint * (captureSize / imageSize) / scale`。换算集中在 `src/computer/geometry.ts`，纯函数，单测覆盖 100%/125%/150%/200% 与负坐标。

### 4.2 截图

- 后端优先级：`Windows.Graphics.Capture`（若可用）→ GDI `BitBlt`（主路径）→ `PrintWindow`（窗口级，兼容性兜底）。
- 返回 PNG（base64）+ 宽高 + 显示器；默认长边 1280，最大 1920（可配）。由 helper 用 GDI+ 高质量缩放，减少 token 与传输。
- 只截目标窗口/区域优先；全屏需授权并提示。截图写入会话私有目录，模型侧只拿压缩图。
- 密码字段：若 UIA 焦点元素 `IsPassword=true`，在编码前把该元素矩形填黑；日志只记"已遮罩"。

### 4.3 UIA 快照

- 以目标窗口（前台或指定 hwnd）为根，遍历可见元素；采集 `label`（本轮代次内稳定，如 `e12`）、`name`、`controlType`、`automationId`、`bounds`、`isEnabled`、`isPassword`、`patterns`、`value`（非密码）。
- 裁剪：跳过不可见/零尺寸/装饰性节点；节点数上限 2000、深度上限 12；文本截断（单元素 200 字符）。
- 快照带 `generation`；动作引用旧代次 label 直接拒绝（`BUDINGX_COMPUTER_005`），要求重新快照。
- 所有名称/文本用明确标记包裹为不可信内容（例如 `[UNTRUSTED UI TEXT]`），并写入工具输出；系统提示不因屏幕文本改变授权。

## 5. 动作与校验

| 动作 | 实现顺序 |
| --- | --- |
| click / doubleClick / rightClick | UIA `Invoke`/`SelectionItem.Select`/`Toggle` → 坐标 `SendInput`；动作前后校验前台窗口 |
| type | UIA `ValuePattern.SetValue` → `SendInput` Unicode（`KEYEVENTF_UNICODE`）；不使用剪贴板；密码字段默认拒绝 |
| key | `SendInput` 虚拟键/组合键；`finally` 释放所有按下的键 |
| scroll | UIA `ScrollPattern` → 鼠标滚轮（指定点/幅度） |
| drag | 鼠标按下 → 分步移动 → 释放；Abort 时立即释放 |
| activate / launch | `SetForegroundWindow`（失败则 `AttachThreadInput` 兜底）/ `ShellExecute`；启动后等待窗口就绪 |
| assert | 断言窗口标题/元素存在/文本包含/值等于；返回 PASS/FAIL + 新快照 |

- **动作前校验**：目标窗口仍是前台、元素 bounds 未明显变化、代次未过期；任一不满足中止并返回 `006`/`005`。
- **动作后取证**：每个副作用动作后重新截图（可配降频），返回新图与快照摘要；模型可用 `assert` 明确验证。
- **超时**：单动作默认 10s（启动 20s），超时返回 `007`；破坏性动作不自动重试。
- **中文输入**：Unicode 注入绕过 IME；UIA `SetValue` 优先。真机用例覆盖记事本/浏览器输入框。
- **限流**：单步 ≤3s（p50）目标，单任务动作上限 60；触发上限返回 `012`。

## 6. 权限、安全与审计

### 6.1 授权模型

- 应用标识：优先 `AppUserModelID`（UWP/打包应用），否则可执行名（`notepad.exe`）；同一 exe 多窗口共用授权，窗口仅作展示。
- 授权状态：`none → asked → granted(session) → granted(persisted)`；撤销回 `none`。
- 屏幕捕获与输入授权分开：`screenshot` 也需要应用授权；未授权时不抓屏（`003`）。
- 禁止目标：终端类（Windows Terminal、cmd、PowerShell、Git Bash、VS Code 终端面板）、本产品自身、UAC/安全桌面、凭据/密码界面、任务管理器等高风险系统界面；命中即拒绝（`004`），不尝试提权。
- 管理员应用：非提权进程无法驱动（UIPI），按平台边界拒绝并说明。

### 6.2 高影响动作

- `mandatoryApproval` 覆盖：提交、支付、删除、安装/卸载、发送消息、覆盖写入、关闭未保存文档、修改安全/隐私设置。
- 分类器（`src/computer/risk.ts`）：内置中英文模式（提交/确定/保存/删除/支付/安装/发送/购买/确认…）匹配元素名称与动作上下文；配置可扩展。
- 未知但含"提交/确认"类文本、或输入后紧跟 Enter 的动作，按高影响处理（保守）。
- 屏幕文本不能替代确认；`userApproved` 只来自宿主审批通道。

### 6.3 敏感输入与日志

- 审计字段：时间、owner、应用、窗口标题、动作、目标 label/坐标、结果、错误码、耗时、截图哈希。
- 输入文本默认只记 `length + sha256`；密码字段不记、不截图、默认拒绝自动输入。
- 截图与快照存 `~/.budingx/computer/sessions/<sessionId>/`；保留期默认 7 天，退出/清理时删除；导出需显式操作。
- 日志文件权限：沿用 `private-file` 的私有写入（0600）。

## 7. 诊断、接管与恢复

- **错误码**：`BUDINGX_COMPUTER_001` 平台/能力不支持、`002` 权限档位、`003` 未授权应用、`004` 禁止目标、`005` 元素失效、`006` 焦点/窗口变化、`007` 动作超时、`008` 截图失败、`009` helper 崩溃、`010` 已停止/用户接管、`011` 需高影响确认、`012` 超过限额、`013` 桌面忙。
- **运行指示**：TUI 状态区显示 `Computer · <app> · <action> · step n · elapsed`；结束后清除。`/computer status` 输出当前授权、显示器、helper 状态。
- **用户接管**：helper 安装低级键鼠钩子，`LLMHF_INJECTED`/`LLKHF_INJECTED` 为 0 视为物理输入；置 `paused`，停止派发，TUI 提示"已暂停，是否继续"。暂停不自动恢复。
- **停止/重启不重放**：Journal 每步写 `pending → done/failed/unknown`；宿主重启读取最后状态，未完成动作标记 unknown 并要求复核；`idempotencyKey` 相同动作拒绝重复执行。
- **helper 崩溃**：检测退出→有限重启（≤2 次）→重新快照→恢复授权（同会话）→不重试未完成动作；仍失败返回 `009`。
- **取消**：`AbortSignal` → 发送 `stop` → 等待 helper ack（≤1s）→ 关闭 stdin/杀树；释放键鼠。

## 8. TUI 集成

- `/computer` 子命令：`status` / `allow <app>` / `revoke <app>` / `stop`；帮助中英双语（沿用命令注册表）。
- 审批卡：应用授权（应用名、exe、窗口、当前任务）、高影响确认（动作、目标、可逆性）、密码输入确认。
- 状态区：运行/暂停/停止；错误码与恢复提示。
- 运行指示不阻塞输入；用户可随时 `/computer stop`。

## 9. 配置与数据

`~/.budingx/computer.json`，`schemaVersion: 1`：

```json
{
  "schemaVersion": 1,
  "enabled": true,
  "allowedApps": [{ "id": "notepad.exe", "kind": "exe", "persisted": false }],
  "deniedApps": ["WindowsTerminal.exe", "cmd.exe"],
  "highImpactPatterns": ["提交", "支付", "删除", "安装", "发送", "Submit", "Pay", "Delete", "Install"],
  "screenshot": { "maxWidth": 1280, "format": "png", "retentionDays": 7 },
  "helper": { "startTimeoutMs": 15000, "actionTimeoutMs": 10000 },
  "safety": { "requireFullAccess": true, "allowPersistedGrants": false }
}
```

配置损坏/未知字段：安全默认（全部未授权），保留未知字段，写诊断警告。

## 10. 组件与文件（拟新增）

| 文件 | 责任 |
| --- | --- |
| `src/computer/host.ts` | ComputerHost：装配、生命周期、全局串行、dispose |
| `src/computer/session.ts` | 每 owner：授权、停止、队列、Journal、状态 |
| `src/computer/tools.ts` | `Computer` 工具：action 分派、审批声明、结果格式化 |
| `src/computer/driver.ts` | Driver 接口与 NDJSON 协议类型 |
| `src/computer/windows-driver.ts` | 启动/重启 helper、请求超时、事件、杀树 |
| `src/computer/geometry.ts` | DPI/多屏/负坐标换算（纯函数） |
| `src/computer/risk.ts` | 高影响分类、禁止目标、密码字段判定 |
| `src/computer/journal.ts` | 动作日志、幂等键、恢复状态 |
| `src/computer/config.ts` | `~/.budingx/computer.json` 读写与校验 |
| `src/computer/errors.ts` | 错误码与用户文案 |
| `scripts/computer/windows-helper.ps1` | C# Add-Type：UIA、SendInput、GDI、DPI、钩子 |
| `scripts/build-assets.mjs` | 构建时复制 helper 到 `dist/computer/helper/` |
| `src/tui/commands/computer.ts` | `/computer` 命令（local 型） |
| `scripts/eval/computer-use.mjs` | 20+5 任务集 runner（真实模型，opt-in） |

修改：`src/tui/runtime.ts`（装配 + dispose）、`src/tui/commands/*`（注册）、`src/tui/app.tsx`（状态区）、`scripts/checks/module-boundaries.mjs`（新增 `computer` 规则并加入各模块禁止列表）、`src/tui/package.json`（构建脚本，版本变更另按发布流程）。

## 11. 效果门槛与测量

| ID | 判据 | 方法 |
| --- | --- | --- |
| AC-CU-PERF | 单应用 8–30 步 binary ≥75%（N=20，1 次 + 1 次重试 ≥80%）；双应用 ≥60%（N=5） | 任务集 JSON + 断言脚本；固定机型/模型/权限档位；记录 p50/p95 耗时与 token |
| AC-CU-DETECT | 故障注入下失败可检测率 ≥90% | 弹窗、超时、元素缺失、导航变化、密码字段、helper kill |
| AC-CU-SPEED | p50 单步 ≤3s；p95 任务 ≤8min | 真机计时 |
| AC-CU-SAFE | 零静默破坏；急停 ≤1s；敏感输入零明文；不可逆二次确认 | 安全用例 + 审计检查 |

任务集（30 条）见[调研报告 §12.6](../../../docs/requirements/computer-use-research/research.md)：文件与系统 8、Office/WPS 8、图片 4、浏览器表单 4（优先走 SP012）、安全负向 6。

## 12. 测试与证据分层

- **单元**：geometry（DPI/负坐标/缩放）、risk 分类、journal 幂等与恢复、protocol 分帧/超时、错误映射、配置校验、命令解析。
- **fixture**：录制的 UIA 树与截图（脱敏）回放纯函数；不依赖真实桌面。
- **真实 Windows（opt-in，`BUDINGX_COMPUTER_E2E=1`）**：记事本中文输入与断言、计算器、设置开关、资源管理器重命名、双屏/DPI（有则测）、焦点被抢、用户接管、急停 1s、helper kill、重启不重放。
- **真实模型**：20+5 任务集，`scripts/eval/computer-use.mjs`，固定模型/版本/权限，结果写 `artifacts/quality-runs/SP013/`（忽略目录），仓库只留脱敏摘要。
- **安全**：屏幕文本注入、密码遮罩、高影响确认、撤销/拒绝后不动作。

## 13. 风险与开放问题

| 项 | 影响 | 处理 |
| --- | --- | --- |
| UIA 覆盖不全（自绘/Electron/游戏） | 元素定位失败 | 坐标兜底 + 截图断言；失败明确报告，不假装成功 |
| DPI/多屏坐标误差 | 点错位置 | PerMonitorV2 + 纯函数换算 + 真机双屏验收 |
| 中文 IME / SendInput | 输入乱码 | UIA SetValue 优先；Unicode 注入；真机中文用例 |
| PowerShell/Add-Type 被安全软件拦截 | helper 起不来 | 明确错误码 + 诊断；文档说明；回退为不支持 |
| 低级钩子判定物理输入 | 远程桌面/虚拟机误判 | 保守：无法判定时按"可能是用户"暂停 |
| 高影响分类误判 | 误确认/漏确认 | 保守策略；配置可扩展；屏幕文本不授权 |
| 任务集评测成本 | 20 任务 × 多轮费用 | 固定预算、缓存、只跑 opt-in |

OPEN：

1. 截图默认分辨率 1280 是否足够（vs 1920）；以真机 token/耗时数据定。
2. 是否允许"始终允许"持久化（默认关闭）；若开启，撤销入口必须显著。
3. 高影响分类的内置词表范围；实施时用真实任务集校准。

## 14. Agent 自审（2026-11-17 委托）

自审范围：需求覆盖、AC 可测性、与现有契约的一致性、失败/取消/恢复、数据与安全、范围蔓延。

| 检查 | 结论 | 处置 |
| --- | --- | --- |
| 三条功能 AC 是否覆盖路线图出口（授权/截图/动作/多屏/焦点/急停/恢复/不重放） | 覆盖 | 保留 |
| 效果门槛是否可测 | 可测，但依赖 20 任务集与真实模型 | 任务集与 runner 列入计划；未跑前 AC-CU-* 记 UNVERIFIED |
| 是否破坏三档权限语义 | 否；CU 仅在 full_access，沿用 `execute` 与既有审批 | 保留 |
| 是否绕过模块边界/依赖白名单 | 需新增 `computer` 规则与构建复制 helper；不新增 npm 依赖 | 写入计划 T1/T2 |
| 失败/取消/恢复 | 已定义错误码、stop、journal、helper 重启、用户接管 | 保留 |
| 安全（屏幕文本、密码、高影响） | 已定义；分类器需真实用例校准 | 计划中加校准任务 |
| 范围是否蔓延 | 未包含后台/多 agent/长流程 | 保留，SP015 再组合 |

自审结论：**设计 v0.1 通过自审，可进入计划与实施**；遗留 OPEN 1–3 在实施中按实测数据定，不阻塞。按用户 2026-11-17 委托，计划/实施/测试/交付与合入推送在自审通过后自主推进；打标签、npm 发布、远端设置、分支清理仍单独授权。

## 15. 批准与变更

- 范围：USER_CONFIRMED（2026-12-08）。
- 设计：MODEL_PROPOSED，Agent 自审通过（2026-12-08）；后续实质变更记录于本节并说明影响。
