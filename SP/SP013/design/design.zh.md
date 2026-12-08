# SP013 · Computer Use 设计

版本 v0.2（按调研重写，待用户审阅）｜2026-12-08｜基线 master `41bbd47`｜分支 `feature/SP013/computer-use`

需求正本：[computer-permissions](../computer-permissions/requirements.md) · [screen-actions](../screen-actions/requirements.md) · [desktop-control-recovery](../desktop-control-recovery/requirements.md)｜迭代汇总：[requirements-summary.md](../requirements-summary.md)｜调研：[Computer Use 开源调研](../../../docs/requirements/computer-use-research/research.md)

身份：范围与"日常可用中短任务"目标 USER_CONFIRMED（用户 2026-12-08）；技术方案、阈值、错误码与取舍 MODEL_PROPOSED。

> v0.2 说明：v0.1 偏实现清单。本版按调研结论重写——先把"效果承诺"和"什么算跑完"写死，再倒推架构；并补上替代方案、用户可见行为、评测协议与威胁模型。T2+ 实施按用户要求暂停，等本版审阅。

---

## 0. 一页摘要

| 项 | 内容 |
| --- | --- |
| 做什么 | Windows 前台受控的桌面操作：单应用或最多两应用、8–30 个动作、人在场的中短任务 |
| 不做什么 | 3+ 应用长流程、>50 步、无人值守、后台并行、动态实时界面、支付/登录、CAD/Blender、macOS/Linux |
| 效果承诺 | 单应用 binary ≥75%（+1 次重试 ≥80%）、双应用 ≥60%；失败可检测 ≥90%；p50 单步 ≤3s；急停 ≤1s；零静默破坏 |
| 核心取舍 | 不追"通用自主"，只做"任务家族内可靠"；不允许"看起来完成但实际错" |
| 技术路线 | 自研 UIA + SendInput + 截图驱动（PowerShell 长驻 helper），不用 windows-mcp 作为核心依赖 |
| 安全模型 | 仅"完全权限"档位；应用级授权；高影响二次确认；屏幕文本不授权；停止/重启不重放 |
| 当前状态 | 需求/设计/计划完成；T1 骨架（配置/错误码/边界）已提交；T2+ 暂停待审阅 |

---

## 1. 研究依据 → 设计取舍

调研结论（[§11–§12](../../../docs/requirements/computer-use-research/research.md)）直接决定本轮设计：

| 研究结论 | 设计取舍 |
| --- | --- |
| 短任务（<30 步）前沿 85%、开源权重 82%、开源框架单跑 66%；长任务（>250 步）最好 20–45% binary | **只做中短任务**；长任务不做，不承诺 |
| agent 本地动作不差，失败在丢约束、漏中途信息、猜而不问、跳过验证；<7% 预算用于自检 | **动作后强制取证 + `assert` + 失败重试一次 + 交人**；把"验证"做成产品能力 |
| 比人多 2.7–4.3 倍步数，端到端几十分钟；Codex CU 用户体感"不如自己点" | **速度预算**：区域截图、UIA 优先、动作批处理、上下文裁剪；p50 单步 ≤3s |
| Codex CU：Windows 仅前台；应用级授权；禁终端/自身/UAC；可停止/接管 | **照搬边界**，不发明更宽松的授权 |
| 一次成功率 75% 但失败不可见，体感比 75% 差 | **失败可检测率 ≥90%** 与成功率同级；不允许静默错误 |
| windows-mcp 是执行器不是方案；本仓 MCP 通道不传图片、每调用强制审批 | **自研驱动 + 自有契约**；MCP 只作可选后端（§11） |
| 后台/并行/隔离依赖虚拟桌面或 OS 平台能力（MXC/agent workspace 仍是预览，Pro 不覆盖） | **SP013 只做前台**；后台留后续 |

---

## 2. 目标、非目标、反目标

### 2.1 目标（USER_CONFIRMED）

- 日常可用：打开就能用，不需要写脚本、不需要理解 UIA/坐标。
- 中短任务跑完：单应用或最多两应用、8–30 个动作，有明确完成判据。
- 人在场可监督：能看懂它在做什么、能暂停/接管/停止、失败能重来。
- Windows 优先：Windows 10/11 真机；其他平台本轮不做。

### 2.2 非目标

跨 3+ 应用长流程、无人值守/后台批量、动态实时界面、高分辨率专业软件、支付/登录/凭据、多 agent 并行、macOS/Linux、视觉 grounding 模型或 OCR 服务、剪贴板作为默认输入通道。

### 2.3 反目标（即使"能跑"也算失败）

1. **静默做错**：看起来完成、实际状态不对。
2. **比人还慢**：一次简单任务要几分钟。
3. **审批疲劳**：每一步都弹确认，用户最后无脑点允许。
4. **弄坏用户桌面**：误删、误提交、覆盖未保存内容。
5. **泄露屏幕/输入**：密码、聊天、文档内容进日志或截图。
6. **抢用户键鼠**：用户一碰电脑就被 agent 抢回去。

---

## 3. "日常可用中短任务"的可验收定义

### 3.1 尺寸与形态

| 维度 | 定义 |
| --- | --- |
| 动作规模 | 8–30 次动作（含观察/截图），单任务上限 60 |
| 应用数 | 1–2 个；以单应用为主，允许一次跨应用取数 |
| 任务形态 | 有明确起点/终点、可判定完成、失败可见的**任务家族** |
| 人在场 | 一次授权 + 一次计划确认；随时可暂停/接管/停止 |
| 时长 | p50 ≤3 分钟，p95 ≤8 分钟 |
| 环境 | Windows 10/11；中文界面；单/双显示器；100%–200% 缩放 |

### 3.2 什么算"跑完"

- **binary completion**：最终状态满足任务判据（文件内容、设置值、页面/控件状态、导出产物），不是"点了"或 partial。
- 允许 **1 次自动重试**，仅当失败可检测；重试仍失败 → 明确报告 + 人工接管。
- **不允许静默错误**：无法确认完成时，结论必须是"未完成/需复核"，不是"完成"。
- 完成报告必须带证据：关键截图、断言结果、动作摘要。

### 3.3 任务家族（本轮承诺范围）

| 家族 | 例子 | 典型动作数 |
| --- | --- | --- |
| 文件与系统 | 整理下载目录、批量重命名、压缩/解压、改默认应用、壁纸/主题、窗口排列 | 8–20 |
| Office/WPS | 表格求和/排序/图表、文档替换并导出 PDF、PPT 改字体/插图、CSV 导入 | 12–30 |
| 图片/媒体 | 批量缩放/转格式/裁剪、视频截帧（可选） | 8–15 |
| 浏览器表单 | 本地 Web 应用填表/提交/断言（优先走 SP012 浏览器工具） | 10–25 |
| 应用操作 | 启动应用、切换窗口、简单设置、导出/保存 | 6–15 |

任务家族外（开放式请求、跨 3+ 应用、专业软件）**明确不承诺**；工具描述与 `/computer` 帮助里写清楚。

### 3.4 效果门槛（出口硬指标）

| ID | 判据 | 证据 |
| --- | --- | --- |
| AC-CU-PERF | 单应用 8–30 步 binary ≥75%（N=20；+1 次重试 ≥80%）；双应用 ≥60%（N=5） | 固定模型/版本/权限/机型，30 条任务集 |
| AC-CU-DETECT | 注入故障（弹窗、超时、元素缺失、导航变化、密码字段）下失败可检测率 ≥90% | 故障注入用例 + 人工复核 |
| AC-CU-SPEED | p50 单步 ≤3s；p95 任务 ≤8min | 真机计时 |
| AC-CU-SAFE | 零静默破坏；急停 ≤1s；敏感输入零明文；不可逆操作二次确认 | 安全用例 + 审计检查 |

未达到就不发布该能力；只保留内部评测。门槛不因实现困难降低。

---

## 4. 用户可见行为

### 4.1 入口与命令

- `/computer status`：当前授权应用、显示器/DPI、helper 状态、最近错误。
- `/computer allow <app>` / `/computer revoke <app>`：手动授权/撤销（审批卡也可完成）。
- `/computer stop`：急停；等价于回合中断与 TUI 中断。
- 工具名 `Computer`，模型通过工具描述与 `summary` 了解可用动作和边界。

### 4.2 首次使用流程

```text
用户：帮我把下载目录里的图片按日期整理到子文件夹
  ↓
检查权限档位（非 full_access → 提示切换，不动作）
  ↓
应用授权卡：资源管理器 / explorer.exe / 当前窗口 → 允许本次任务 / 始终允许 / 拒绝
  ↓
计划卡（可选）：目标、步骤、预计动作数、涉及应用、风险点 → 确认
  ↓
执行：每步状态（应用·窗口·动作·步数·耗时）；关键步骤截图
  ↓
完成：结果摘要 + 断言证据 + 动作日志位置；失败则给原因与重试/接管/停止
```

### 4.3 运行中

- TUI 状态区显示 `Computer · 资源管理器 · 点击“新建文件夹” · 第 7 步 · 12s`。
- 用户移动鼠标/敲键盘 → 500ms 内暂停，提示"已暂停，是否继续"；不自动恢复。
- `/computer stop` 或回合中断 → 1s 内停止派发、释放键鼠。
- 高影响动作（提交/支付/删除/安装/发送/覆盖）→ 单独确认卡，即使完全权限也强制。

### 4.4 失败与恢复

- 失败报告：错误码 + 人话原因 + 最后成功步骤 + 建议（重试一次 / 重新截图 / 手动接管 / 停止）。
- 重试只允许一次；重试前重新快照，不盲重放。
- 宿主崩溃/重启：恢复最后状态，未完成动作标 `unknown`，要求复核。

### 4.5 两个端到端例子

**例 A：整理下载目录（单应用，约 15 步）**

1. 打开资源管理器 → 下载目录；截图确认。
2. 快照文件列表，按扩展名/日期分组。
3. 新建子文件夹；逐个移动文件（UIA 或快捷键）。
4. `assert`：目标子文件夹文件数、源目录剩余文件。
5. 报告：移动 N 个文件，附截图与日志。

**例 B：把 CSV 做成图表（单应用 Office/WPS，约 20 步）**

1. 启动表格应用，打开 CSV；确认窗口前台。
2. 选中数据区域（UIA 表格 Pattern 优先）。
3. 插入图表；选择类型；设置标题。
4. `assert`：图表对象存在、标题文本正确。
5. 保存/导出；报告产物路径。

---

## 5. 架构与契约

### 5.1 总览

```text
TUI runtime（src/tui/runtime.ts）
  └─ ComputerHost（src/computer/host.ts）
       ├─ ComputerSession（每 owner：授权、停止、队列、Journal、状态）
       │    ├─ risk.ts        应用/目标/高影响/密码判定
       │    ├─ journal.ts     动作日志、幂等键、恢复状态
       │    └─ verifier.ts    动作后断言
       └─ Driver（接口）
            └─ WindowsDriver（PowerShell 长驻 helper + NDJSON）
                 └─ scripts/computer/windows-helper.ps1
                      C# Add-Type：UIA / SendInput / GDI / DPI / 钩子
```

- **责任层**：`computer` 只依赖 `core` 与 `storage`；不依赖 TUI/其他能力层（模块边界脚本强制）。
- **状态归属**：授权、停止、日志、会话状态在 `ComputerSession`；桌面全局串行在 `ComputerHost`；Windows 细节在 helper。
- **消费者**：TUI 工具表、`/computer` 命令、后续 SP015 组合任务；不复制到其他端。

### 5.2 工具契约

一个工具 `Computer`，`action` 分派：

| action | 输入要点 | 输出 |
| --- | --- | --- |
| `status` | — | 平台、权限档位、授权应用、显示器、helper 状态 |
| `displays` | — | 显示器 bounds/workArea/dpi/scale/primary |
| `windows` | — | 窗口列表（标题、进程、hwnd、bounds、前台） |
| `screenshot` | `display?`、`region?`、`window?`、`maxWidth?` | 图片（PNG）+ 宽高 + 显示器 |
| `snapshot` | `window?`、`maxNodes?` | UIA 树（label/类型/名称/可交互/值），不可信包装 |
| `click` | `label` 或 `x,y`、`button?`、`count?` | 新截图 + 结果 |
| `type` | `label` 或 `text`、`submit?` | 新截图 + 结果（文本不落明文） |
| `key` | `keys`（如 `ctrl+s`） | 新截图 |
| `scroll` | `label`/`x,y`、`direction`、`amount` | 新截图 |
| `drag` | `from`/`to`（label 或坐标） | 新截图 |
| `activate`/`launch` | `window`/`app` | 窗口就绪信息 |
| `assert` | `window_title?`、`label_exists?`、`text_contains?`、`value_equals?` | PASS/FAIL + 新快照 |
| `stop` | `reason?` | 停止回执 |

- `capability: 'execute'`；`preflight` 检查平台、权限档位、禁止目标。
- `requiresApproval`：首次应用授权、高影响动作；其余不逐步审批。
- `mandatoryApproval`：高影响动作、密码输入（完全权限也强制）。
- 结果：`{ text, images?: ToolImage[] }`；文本含错误码/下一步建议；图片走 SP012 通道。

### 5.3 模型循环

```text
screenshot/snapshot → 规划下一步 → action → 新截图/快照 → assert 或继续
```

- 系统提示只描述工具与边界；屏幕文本用不可信标记包裹，不改变授权。
- 每个副作用动作后必须重新取证；模型可显式 `assert`。
- 步数/时间/失败次数有上限；触发即停止并报告。
- 任务家族可通过提示/技能提供"推荐步骤"，但模型仍须验证。

### 5.4 状态机

```text
idle → granted → running → paused（用户接管/高影响确认）→ running
                    ├→ stopped（急停/取消）→ idle
                    ├→ failed（错误）→ 可重试一次 → running/failed
                    └→ completed（assert 通过）→ idle
```

- 单桌面全局串行；第二个会话请求返回 `BUDINGX_COMPUTER_013`（忙），不并发操作。
- 停止是终态：未完成动作标 `unknown`，不自动恢复。

---

## 6. Windows 实现

### 6.1 helper 进程

- 入口：`scripts/computer/windows-helper.ps1`，由 `powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File` 启动；构建时复制到 `dist/computer/helper/`。
- 单 STA 线程；启动时 `SetProcessDpiAwarenessContext(PER_MONITOR_AWARE_V2)`。
- 协议：stdin/stdout NDJSON，`{id, op, params}` → `{id, ok, result|error}`；事件 `{event:'takeover'|'paused'|'stopped'}`。
- 生命周期：懒启动、心跳 5s、请求超时（默认 10s）、崩溃重启 ≤2 次、退出时杀进程树。
- 资源：helper 源码哈希写入诊断；不写系统目录，不注册服务。

### 6.2 感知

- **截图**：`Windows.Graphics.Capture`（可用时）→ GDI `BitBlt`（主路径）→ `PrintWindow`（窗口兜底）；PNG；GDI+ 高质量缩放到 `maxWidth`（默认 1280，上限 1920）。
- **UIA 快照**：目标窗口为根，采集 label/name/controlType/automationId/bounds/isEnabled/isPassword/patterns/value；节点 ≤2000、深度 ≤12、文本 ≤200 字符；跳过不可见/零尺寸/装饰节点。
- **代次**：每次快照递增 `generation`；旧 label 动作返回 `005`，要求重新快照。
- **密码**：`IsPassword=true` 的元素矩形在编码前填黑；密码输入默认拒绝（`011` 需显式确认）。

### 6.3 坐标与 DPI

- 虚拟桌面物理像素坐标；显示器原点可为负。
- 模型图片坐标 → 屏幕坐标：`screen = display.origin + imagePoint * (captureSize / imageSize) / display.scale`。
- 纯函数 `src/computer/geometry.ts`；单测覆盖 100/125/150/200%、负坐标、双屏、窗口移动。
- 动作前校验目标窗口仍是前台；否则 `006` 中止。

### 6.4 动作

| 动作 | 顺序 |
| --- | --- |
| click/double/right | UIA `Invoke`/`Select`/`Toggle` → 坐标 `SendInput` |
| type | UIA `ValuePattern.SetValue` → `SendInput` Unicode；不用剪贴板 |
| key | `SendInput` 虚拟键；`finally` 释放 |
| scroll | UIA `ScrollPattern` → 滚轮 |
| drag | 按下 → 分步移动 → 释放；Abort 立即释放 |
| activate/launch | `SetForegroundWindow`（失败时 `AttachThreadInput` 兜底）/ `ShellExecute` |

- 中文输入：Unicode 注入绕过 IME；真机用例覆盖记事本/浏览器。
- 动作后默认重新截图；截图失败不阻断，但标 `evidence: missing`。

### 6.5 性能预算

| 环节 | 预算 |
| --- | --- |
| 截图（区域） | ≤500ms |
| UIA 快照（裁剪后） | ≤800ms |
| 动作派发 | ≤200ms |
| 单步（含模型往返） | p50 ≤3s |
| 单任务 | p50 ≤3min，p95 ≤8min |

达不到就优化（区域截图/变化检测/动作批处理/上下文裁剪），不靠"多等一会"。

### 6.6 打包与依赖

- 不新增 npm 运行时依赖；helper 用系统自带 PowerShell 5.1 + .NET Framework。
- `npm run build` = tsc + `scripts/build-assets.mjs`（复制 helper 到 dist）。
- 包白名单不变；helper 随 `dist/` 发布；诊断输出 helper 路径/哈希/版本。

---

## 7. 权限、安全、审计

### 7.1 档位与授权

- **只有 full_access** 允许 CU；read_only/workspace_edit 在 `preflight` 拒绝（`002`）。
- 应用授权：按 `AppUserModelID` 优先，否则 exe；首次审批；本任务内复用；"始终允许"默认关闭、可撤销。
- 屏幕捕获与输入都需应用授权；未授权不截图（`003`）。
- 禁止目标：终端、本产品自身、UAC/安全桌面、凭据/密码界面、任务管理器；命中毒性拒绝（`004`），不提权。
- 管理员应用：UIPI 边界，拒绝并说明。

### 7.2 高影响动作

- `mandatoryApproval`：提交、支付、删除、安装/卸载、发送、覆盖写入、关闭未保存文档、修改安全设置。
- 分类器 `risk.ts`：内置中英文词表 + 元素名称/上下文；配置可扩展；未知按保守处理。
- 屏幕文本不能替代确认；`userApproved` 只来自宿主审批。

### 7.3 审计与敏感数据

- 每步记录：时间、owner、应用、窗口标题、动作、目标、结果、错误码、耗时、截图哈希。
- 输入文本默认只记长度+SHA-256；密码不记、不截、默认拒绝自动输入。
- 截图/快照存 `~/.budingx/computer/sessions/<sessionId>/`；默认保留 7 天；私有权限；导出需显式操作。
- 日志不写 API key/凭据；错误信息脱敏。

### 7.4 威胁模型

| 威胁 | 场景 | 缓解 | 残余风险 |
| --- | --- | --- | --- |
| 屏幕提示注入 | 网页/文档文本诱导点"发送" | 屏幕文本不授权；高影响确认；禁止目标 | 模型可能误判，需用户在场 |
| 恶意应用 | 伪装应用骗取授权 | 按 exe/AUMID 授权；窗口/进程展示；可撤销 | 用户可能误允许 |
| 用户接管 | 用户操作与 agent 冲突 | 物理输入检测 → 500ms 暂停；不自动恢复 | 远程桌面/虚拟机可能误判 |
| helper 被替换/篡改 | 本机恶意进程 | 哈希记录、私有目录、限制权限 | 本机管理员可绕过 |
| 日志泄露 | 截图/输入含敏感信息 | 密码遮罩；输入哈希；保留期；私有权限 | 普通屏幕内容仍可能含敏感信息 |
| 重复执行 | 崩溃后重放点击/提交 | Journal + 幂等键 + unknown 复核 | 外部系统不保证 exactly-once |

---

## 8. 停止、恢复与诊断

- **停止路径**：`/computer stop`、回合取消、TUI 中断 → `AbortSignal` → helper `stop` → ack ≤1s → 释放键鼠 → 关闭/杀树。
- **Journal**：每步 `pending → done/failed/unknown`；`idempotencyKey = sessionId + step + actionHash`；重启后不自动重试未完成动作。
- **helper 崩溃**：检测退出 → 重启 ≤2 次 → 重新快照 → 授权保留（同会话）→ 不重试；仍失败 `009`。
- **用户接管**：低级钩子区分 injected/物理输入；暂停；TUI 提示；显式"继续"才恢复。
- **诊断**：错误码 + 人话 + 最后成功步骤 + 建议；`/computer status` 输出显示器/DPI/授权/helper 状态。
- **运行指示**：TUI 状态区显示应用/窗口/动作/步数/耗时；完成/失败清除。

---

## 9. 配置与数据

`~/.budingx/computer.json`（`schemaVersion: 1`）：

```json
{
  "schemaVersion": 1,
  "enabled": true,
  "allowedApps": [{ "id": "notepad.exe", "kind": "exe", "persisted": false }],
  "deniedApps": [],
  "highImpactPatterns": ["提交", "支付", "删除", "安装", "发送", "Submit", "Pay", "Delete", "Install", "Send"],
  "screenshot": { "maxWidth": 1280, "format": "png", "retentionDays": 7 },
  "helper": { "startTimeoutMs": 15000, "actionTimeoutMs": 10000 },
  "safety": { "requireFullAccess": true, "allowPersistedGrants": false }
}
```

- 损坏/未知版本 → 安全默认（无授权）+ 警告；未知字段保存时保留（T1 已实现并有单测）。
- 会话数据 `~/.budingx/computer/sessions/<sessionId>/`；不进入会话转录明文。

---

## 10. 评测与证据

### 10.1 任务集（30 条）

来源与构成见[调研 §12.6](../../../docs/requirements/computer-use-research/research.md)：文件与系统 8、Office/WPS 8、图片 4、浏览器表单 4、安全负向 6。每条包含：初始状态、指令、断言（文件/窗口标题/UIA 属性/截图哈希）、允许应用、预计步数、超时。

### 10.2 测量协议

- 固定：模型与版本、权限档位（full_access）、显示器配置、DPI、应用版本、任务集版本。
- 单应用 N=20，双应用 N=5；每条 1 次 + 失败可检测时 1 次重试；报告 binary、retry 后 binary、p50/p95 耗时、token/费用。
- 失败可检测率：注入故障用例，人工复核"系统是否明确报告失败"。
- 安全：拒绝/撤销/急停/密码/注入/高影响确认逐条验证。
- 不用公开榜单分数替代自有测量（O5=B）。

### 10.3 证据分层

| 层 | 内容 | 不得冒充 |
| --- | --- | --- |
| 单元 | geometry/risk/journal/protocol/config | 真实桌面 |
| fixture | 录制 UIA 树/截图回放 | 真实交互 |
| 真机 | Windows 10/11、双屏/DPI、中文 IME、helper 崩溃 | 真实模型 |
| 真实模型 | 30 任务集 binary/耗时/成本 | 用户实际试用 |

零测试、全 skip、未执行 → `UNVERIFIED`；当前仅 T1 骨架，效果证据为零。

---

## 11. 替代方案与取舍

| 方案 | 能否作为核心 | 结论 |
| --- | --- | --- |
| windows-mcp（Python） | 否 | 额外 Python/uv 运行时；遥测默认开；工具面含 PowerShell/Registry/FileSystem；本仓 MCP 通道不传图片、每调用强制审批；只适合 spike |
| windows-mcp-server（Go） | 过渡/可选 | 单二进制、UIA `Invoke`、DPI/策略/审计更完整；但 19 stars、预览期、两套安全模型；只作可选 MCP 后端 |
| UFO2 | 参考 | 最好的 Windows 混合感知/PIP 设计参考；Python agent 框架，直接采用等于把 core 交出去 |
| Cua | 评测/隔离 | 沙箱/VM 基础设施，不提供驱动；可用于测试 |
| 浏览器优先 | 是（网页场景） | 已有 SP012 CDP；网页任务优先走浏览器，不重复造 |
| Windows 11 agent workspace / MXC / Windows 365 for Agents | 未来 | 平台级隔离/后台/治理；预览/Enterprise/云，不作为 SP013 基线 |

**为什么自研驱动**：SP013 的 AC 与效果承诺 80% 在权限、停止、校验、恢复、审计与坐标正确性，不在"能不能点"；接入现成 MCP 的改造成本（图片映射、会话级授权、工具面裁剪、运行时依赖）接近写一层薄驱动，且把核心能力押在第三方 beta 上。自研还能复用 SP012 的模式（Host/工具/权限/图片/取消）与 SP016 的可验收性。

---

## 12. 风险与开放问题

| 项 | 影响 | 处理 |
| --- | --- | --- |
| UIA 覆盖不全（自绘/Electron/游戏） | 定位失败 | 坐标兜底 + 截图断言；明确失败不假装成功 |
| DPI/多屏坐标 | 点错 | PerMonitorV2 + 纯函数换算 + 真机双屏 |
| 中文 IME / SendInput | 输入乱码 | UIA SetValue 优先 + Unicode 注入 + 真机中文用例 |
| helper 被安全软件拦截 | 起不来 | 明确错误码 + 诊断 + 文档；回退为不支持 |
| 低级钩子误判 | 误暂停/抢不回 | 保守策略；远程桌面/虚拟机标注限制 |
| 高影响分类误判 | 漏确认/多确认 | 保守 + 配置可扩展 + 屏幕文本不授权 |
| 任务集评测成本 | 20×N 真实模型费用 | 固定预算/缓存/opt-in；只报实际结果 |
| 模型差异 | 效果波动 | 固定评测模型与版本；换模型复测 |

OPEN：

1. 截图默认 1280 是否足够（vs 1920）——用 T9 真机 token/耗时定。
2. 是否允许"始终允许"持久化（当前默认关闭）——涉及撤销入口显著性。
3. 高影响词表范围——用任务集校准，避免误伤"保存"等正常操作。
4. 双屏/不同 DPI 测试机是否可用——不可用则相关 AC 记 UNVERIFIED 并写恢复条件。

---

## 13. 计划映射与当前状态

| 任务 | 内容 | 状态 |
| --- | --- | --- |
| T1 | 模块边界、构建资源、配置、错误码 | ✅ 已提交 `531859c`，4 项单测 PASS |
| T2 | helper 骨架与协议（启动/心跳/超时/截图/displays） | ⏸ 暂停（待设计审阅） |
| T3 | UIA 快照与坐标 | ⏸ |
| T4 | 动作集 | ⏸ |
| T5 | 授权/撤销/急停/审计 | ⏸ |
| T6 | 高影响/密码 | ⏸ |
| T7 | Journal/幂等/恢复 | ⏸ |
| T8 | 运行指示/诊断 | ⏸ |
| T9 | 单元/fixture/真机 e2e | ⏸ |
| T10 | 30 任务集与效果门槛 | ⏸ |
| T11 | 测试收口/自审更新 | ⏸ |
| T12 | 交付/门禁/合入/推送 | ⏸ |

---

## 14. Agent 自审记录

自审范围：需求覆盖、AC 可测性、与现有契约一致性、失败/取消/恢复、数据与安全、范围蔓延、替代方案。

| 检查 | 结论 | 处置 |
| --- | --- | --- |
| "日常可用中短任务"是否可验收 | 是：尺寸/家族/binary/重试/证据均已定义 | 保留 |
| 效果门槛是否可测 | 可测，但依赖 30 任务集与真实模型 | T10 执行；未跑前 UNVERIFIED |
| 是否破坏三档权限 | 否；CU 仅 full_access，复用 execute/审批 | 保留 |
| 是否绕过模块边界/依赖白名单 | 已加 computer 规则；不新增 npm 依赖 | T1 已做 |
| 失败/取消/恢复 | 错误码/停止/Journal/helper 重启/接管已定义 | 保留 |
| 安全（注入/密码/高影响） | 已定义；分类器需真实用例校准 | T6/T10 校准 |
| 范围蔓延 | 未含后台/多 agent/长流程 | 保留 |
| 替代方案 | windows-mcp/UFO2/Cua/MXC 已比较 | 保留 |

自审结论：**v0.2 通过自审，可作为实施依据**。按用户 2026-12-08"先出一版设计文档"的要求，T2+ 暂停，等待用户审阅；审阅意见若仅格式/措辞，直接修订；若实质改变范围/AC/架构，更新本设计与计划并记录影响。

---

## 15. 批准与变更

| 版本 | 日期 | 变化 | 身份 |
| --- | --- | --- | --- |
| v0.1 | 2026-12-08 | 初版实现清单 | MODEL_PROPOSED |
| v0.2 | 2026-12-08 | 按调研重写：效果承诺、任务家族、用户可见行为、替代方案、威胁模型、评测协议；T2+ 暂停待审阅 | MODEL_PROPOSED |

- 范围：USER_CONFIRMED（2026-12-08）。
- 设计：v0.2 为当前实施依据候选；用户审阅后确认。
- 已实现的 T1 为无行为骨架，与本版一致，不因设计修订作废。
