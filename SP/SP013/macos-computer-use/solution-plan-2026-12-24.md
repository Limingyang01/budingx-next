# macOS Computer Use 走通方案（2026-12-24 修订）

状态：MODEL_PROPOSED 方案修订，供评估；不授权继续开发、提交或合入 master  
分支：`feature/SP013/0.13.5`；参考基线：`dcee60a`（含 `1f8241b` 及本地 OCR/AX 预算修复）  
目标版本：0.13.5 功能分支；master 已于 `ebdd48e` 回退至 0.13.4，等待真机验收  
依据：2026-12-23 外部落地方案（下称“旧方案”）、当前分支源码与测试、最近五轮 macOS 真机反馈记录（[STATUS](../browser-desktop-reliability/STATUS.md)）  
约束：不依赖上游运行时、可照搬 MIT 源码；不新增 CLI 命令与权限页面；用户对 Windows/macOS 无感知；Windows 既有安全回归不退化

---

## 0. 先看结论

**目前 macOS Computer Use 仍无法走通。根因不是旧方案里的单个 OCR 阈值，而是“宿主安全状态机 + 只走前台/AX 接收器的输入层 + 微信专用流程的碎片化补丁”叠加：定位失败后守卫会封死后续动作，输入层在自绘控件与附属弹窗上又要求过强的 AX 证据，导致模型反复收到同一错误并被熔断。**

旧方案的以下判断需要修正后再使用：

1. **不能把“执行层一次都没失手”当作事实。** 当前 helper 的 `typeText`/`keypress`/`click` 仍要求前台窗口、AX 接收器、焦点归属与命中检查；日志和递归现状不足以证明失败都在宿主层。
2. **不能直接按旧方案 §5.3 放行 `click`/`type`/`invoke`。** 当前产品契约和回归测试明确要求微信核验收件人前不能发送，且没有独立、可靠的“发送动作”识别器；全面放行会重新引入错发风险。
3. **旧方案的文件与行号已过时。** Helper 已演进为 `Helper/Sources/BudingxComputerHelper.swift`，并已有观察 token、原生浮层、鼠标命中检测、AX 回退、sheet 暂停、附件回执等保护；不能用旧行号直接打补丁。
4. **OCR 阈值 0.6→0.3 与 AX 预算 12/1000 已在本分支修复**（本地提交 `dcee60a`），但真机验证尚未完成，不能把它们当成“已走通”。

建议的路线是：**停止继续叠加微信专用条件分支；先把“微信单会话文本操作”一条端到端链路做通并固化为可重复证据，再把附件/文件选择器纳入同一状态机。**

---

## 1. 当前事实盘点（只列核对过的事实）

### 1.1 当前分支已有改动

- `feature/SP013/0.13.5` 最新提交 `dcee60a`（未推送）：
  - `src/computer/wechat-conversation.ts`：顶部 OCR 过滤阈值从 `0.6` 调整为 `0.3`，保留位置、完整姓名、时间戳/预览、歧义与最终候选置信度校验；
  - `Helper/Sources/BudingxComputerHelper.swift` 与 `src/computer/macos-engine.ts`：默认 AX 预算统一为 `12/1000`；
  - 重新生成 `sources.json`；
  - 新增低置信度搜索锚点单测。
- 之前提交已有：
  - `1f8241b`：解除会话核验对搜索栏的强依赖，支持 AX 标题/行回退，追问期间暂停桌面计时；
  - `e955845`、`dbb67ea`、`ecb8dfa`、`4d68027` 等：附属弹窗归属校验、鼠标命中检测、拒绝后绕行拦截、未确认不重放、问询/截图诊断等。

### 1.2 当前实现的关键约束

- **宿主策略层（Node）**：`src/computer/windows-mcp.ts`
  - 每个非只读动作前要求目标窗口在前台且已观察（`target()`、`needsObservation`、`observedBounds`）；
  - macOS 微信调用过 `open_conversation` 后设置 `task.conversationRequired`，在 `open_conversation` 核验通过前，除滚动、移动指针、已验证搜索框的 Cmd+F、向已确认搜索框输入联系人全名外，坐标点击/输入/按键/`invoke` 均被拦截（`conversation_required`）；
  - 附属弹窗（包括文件选择器）结果未知/未确认时，通过 `uncertainSheets` 暂停同进程后续输入；
  - 附件场景由 `createAttachmentGuard` 校验文件回执、文件面板、返回聊天后的确认信息与唯一发送。
- **执行层（Swift helper）**：`src/computer/macos/engine/Helper/Sources/BudingxComputerHelper.swift`
  - 前台主窗口/附属弹窗坐标点击走 `foregroundClick`，要求 app/window/进程代次匹配、目标点命中当前窗口、浮层/停止按钮不遮挡；
  - 文本输入要求通过 `checkFront` 找到焦点输入控件且满足 `textReceiver`（标准可编辑角色，或自绘 `AXGroup/AXUnknown` 同时具备焦点与可写选区证据），随后走 AX 写入或短文本 Unicode 按键；
  - `keypress`/`type_text` 在无 AX 接收器、焦点变化或自绘控件不满足条件时返回 `focus` / `no_text_receiver` / 未派发，而不是继续派发；
  - 已包含观察 token（快照 + 元素 ID 绑定）、窗口代次、截图命中检测与文件面板/弹窗角色识别；
  - 仍以**前台受控**为主，未接入 Peekaboo 的后台 pid 路由输入作为默认路径。
- **产品契约**：`PRODUCT.md` 已写明 macOS 核验前不得发送消息/附件；只允许导航与已验证搜索框输入。旧方案要求放行的动作与这条契约冲突。

### 1.3 最近真机反馈中仍成立的问题（来自 STATUS 与本分支记录）

- 定位阶段曾出现 `search_missing`、`ocr_incomplete`、`heading_missing`、`not_found`、`ambiguous`；
- 输入阶段曾出现 `focus`、`no_text_receiver`、`006`、`005`、`017`、鼠标命中相关 `016`；
- `open_conversation` 失败后，模型继续尝试普通 `click`/`type_text`，触发 `conversation_required`，重复同错误后触发回合级熔断；
- 附属弹窗/文件选择器曾出现重复派发与归属不确定；
- 目前没有一条完整的“定位 → 输入 → 发送/附件 → 校验”真机证据链；旧版本报告与现代码差异较大，不能复用旧结果。

---

## 2. 为什么走不通：按阶段拆解

### 2.1 定位层：仍有架构性单点

- OCR 阈值修复只解决“搜索锚点被低阈值过滤”的一类问题；`locateConversation` 仍依赖固定比例的布局启发式（标题、列表列、预览行、时间戳）与 OCR 完整帧。
- 微信是自绘界面，AX 是否暴露会话行、标题在目标机器上仍未证实；旧方案记录过 `accessibility_tree` 返回 `truncated:true, elements:0`，且可能只是无辅助功能权限的进程链，需要在有权限环境重测。
- `open_conversation` 通过后仍要再执行一次宿主点击并复核标题；其中任何一次 OCR/AX 读取失败都会把任务推入守卫。

### 2.2 输入层：前台 + AX 接收器约束过强

- 自绘输入框、微信搜索/聊天输入、附属弹窗往往无法满足 `textReceiver` 的 AX 选区/角色证据；当前实现会直接拒绝输入。
- 前台要求导致系统弹窗、同进程 sheet 或焦点短暂变化时返回 `focus`/`006`；这些错误又被宿主记为需重新观察，模型容易循环。
- 当前 helper 只使用 Peekaboo 的捕获、检测、滚动、hotkey、拖拽等部分能力；Peekaboo 中已存在的后台 pid 路由输入、精确窗口发送、输入回执/前缀状态没有接入。
- 直接原因不是“点击完全不工作”，而是输入动作缺少多条可验证送达路径与可解释的失败回执。

### 2.3 守卫状态机：安全目标正确，但恢复路径闭塞

- `conversationRequired` 本身是为了防止未核验收件人就发送；问题在于：
  1. `open_conversation` 定位失败后，模型没有安全的“导航后重新核验”路径；
  2. 失败提示与工具状态没有把“只能导航、不能发送”变成可执行的步骤；
  3. 同一错误反复触发后被熔断，用户只看到失败而没有机会手动纠偏。
- 因此不能简单删守卫；需要把“导航/观察”与“提交/发送”显式分层，并给模型一条确定的恢复路径。

### 2.4 弹窗/文件选择：尚未进入可验证阶段

- 当前已有 `filePicker` 识别、命中归属、附件回执校验和 `createAttachmentGuard`，但五轮实测均未走到附件阶段；这些代码只有模拟测试，没有真实系统文件面板与微信文件传输助手的端到端证据。
- 旧方案建议接入完整 `DialogService`，但当前 helper 还没有调用；需要先确认现有 `filePicker` + `open`/`Cmd+Shift+G`/路径输入方案是否能覆盖目标 macOS 版本，再决定是否接入。

### 2.5 诊断、回执与熔断

- 当前错误码 014 仍主要是一条平铺提示；失败后的 `completedPrefix`、`retrySafety`、派发前/后边界与结构化回执没有统一给模型。
- 观测的 `truncated` 仍只有布尔值，没有 Peekaboo 的五类截断原因（深度、元素数、子节点数、超时、AX 读取不完整），难以区分“AX 不支持”与“预算用尽”。
- 没有稳定的脚本化真机回放来验证一条完整链路，因此每次真机问题只能靠录屏和零散日志推断。

---

## 3. 对旧方案逐项判断

| 旧方案项 | 旧判断 | 当前事实与结论 |
| --- | --- | --- |
| P0 OCR 阈值 0.6→0.3 | 必做，一行 | 判断成立；已在 `dcee60a` 完成，仍需真机帧验证 |
| P0 快照回执绑定 | open_conversation 用 OCR 坐标需绑定快照 | 部分成立：当前已有观察 token/窗口代际/命中检查，但前景坐标点击未显式消费 token；作为第二阶段统一动作回执的一部分补齐，不要单独重写 |
| P0 守卫只拦发送，放行 click/type/invoke | 解死锁关键 | **不直接采纳**：与当前“未核验不发送”契约冲突且缺发送识别器；改为“核验前仅允许受限导航（含左侧列表行点击）+ 强制重新核验”，不开放任意输入/按钮触发 |
| P1 四级确定性选择器 | 替换单级门槛 | 方向成立但需分层落地：先做归一化/标点折叠/`matchKind`/候选摘要与歧义，不要盲目加入 partial 以免错选联系人 |
| P1 `014` 三段状态 | 升级未确认错误 | 有价值；与现有 `desktopReceipt`、附件守卫、macSheet 状态统一为一份动作回执，避免只改错误码文案 |
| P2 pid 路由后台输入 | 默认后台输入解决 sheet/焦点 | 优先解决输入层；先真机确认当前 `focus`/`no_text_receiver` 具体来自哪条路径，再决定是否将前台输入改为 Peekaboo 精确窗口/后台输入，保留宿主授权边界 |
| P2 接入 DialogService | 文件选择器不要自研 | 暂缓直接大改：当前已有 filePicker 方案，先用真机验证；不足时再以 vendored Peekaboo DialogService 补齐 |
| P3 守卫放行可逆动作 | 小改动 | 与 P0 重复，按上面的受限导航方案处理，不放宽发送边界 |
| AX 预算 12/1000 | 1 行 | 已在 `dcee60a` 完成；不能替代真机 AX 可用性验证 |
| 观测补 5 种截断原因 | 小改 | 建议做；在 helper snapshot/accessibility_tree 输出结构化 truncation，便于定位 |
| “执行层一次都没失手” | 方案前提 | **不成立/未证实**：前台 AX 接收器与焦点约束本身可能就是失败来源；需以日志为准 |

---

## 4. 推荐落地方案

### 4.1 原则

1. **先做通一条链路，再扩展广度**：先在 macOS 15+ 真机用微信测试账号走通“观察 → 打开指定会话 → 输入一条测试文本 → 发送并核对”，再覆盖文件选择和附件；不要在定位链路未通时继续加附件/多应用逻辑。
2. **安全边界不降级**：未核验收件人不得发送文本/附件；结果未确认不重放；停止、撤权、窗口/进程代际校验保留。
3. **复用已有 Peekaboo 核心能力而不是继续包一层前台专用特例**：优先接入 vendored 核心已有的精确窗口输入、后台 pid 路由、输入回执语义，能力不足时再在 helper 里补薄适配。
4. **回执结构化、失败可执行**：每个动作返回 `dispatched / verification / retrySafety / completedPrefix / receipt`；错误给模型下一步允许动作，而不是只给“操作未确认”。

### 4.2 统一观察与动作绑定（Phase A）

- 把 `snapshot`/`ocr`/`accessibility_tree`/`find` 的观察统一为一份带 `snapshotId`、窗口代际、bounds、元素 token 的观察记录；坐标动作必须携带当前观察引用。
- 打开会话的定位结果使用同一观察记录：连续两帧一致的候选行 → 点击 → 同一窗口/进程代际下复核标题；失败只允许重新观察，不重放已派发点击。
- 在 helper 的 `snapshot`/`accessibility_tree` 输出中增加 `truncation` 详情（depth/elements/children/deadline/AX incomplete），模型和诊断可据此区分“没有 AX”与“预算不够”。
- 将默认 AX 预算 12/1000 保留；对微信先实测有权限时 AX 是否可用，再决定是否需要继续增大或裁剪。

### 4.3 输入层改造（Phase B，重点）

目标：解决自绘输入框、搜索框、协议弹窗和焦点短暂变化的输入失败，同时不绕过前台/归属安全校验。

建议按以下顺序改：

1. **真机定位输入失败点**：给 helper 的 `type_text`、`keypress`、`click` 回执增加具体 reason（`no_text_receiver`、`focus_changed`、`receiver_missing`、`sheet_unowned`、`protected` 等），在一次真机任务中采集完整序列，确认是 AX 写入、前台核查还是宿主守卫。
2. **在 helper 内接入精确窗口输入**：
   - 前台自绘控件在窗口/进程/命中验证通过、且不是受保护控件时，允许使用 Peekaboo 的 `BackgroundInputDriver`/`TypeService` 等价路径（pid 路由键盘事件或已校验焦点的 Unicode 事件）作为 `textReceiver` 不满足时的受控回退；
   - 不降低停止按钮/浮层/不安全字段保护；无 receiver 时的回退必须仍以“当前前台窗口 + 事件将发往该 pid”为证据，返回 `verification: sent/unconfirmed` 的真实回执；
   - 附属 sheet 使用与主窗相同的进程代次和 AX 归属验证，避免 `006`/`no_text_receiver` 把合法输入挡死。
3. **宿主策略不要包裹掉回执**：`windows-mcp.ts` 的 `desktopReceipt` 映射要保留 helper 的 `sent/unconfirmed/not_dispatched`，不要把已明确未派发的请求升级为 `014`。
4. **后台输入作为可选实验**：如果真机确认前台切换/焦点漂移仍是主因，再增加精确窗口的后台输入模式（不抢焦点、不移动光标）；该模式需宿主明确授权并保留窗口边界校验，默认策略由产品确认后再切换。

### 4.4 会话语义与受限导航（Phase C）

保留“核验目标会话前不能发送”的硬约束，但给模型明确可恢复步骤：

- 允许的导航动作（仅在已授权微信主窗口、未进入发送阶段）：重新观察、列表滚动、移动指针、Cmd+F、向已验证搜索框输入联系人全名，以及**左侧会话列表区域的单击**（坐标必须位于列表列且不命中输入/发送控件；点击后强制重新观察并核验标题，不视为发送成功）。
- 禁止的动作（核验前）：聊天正文输入区的文字输入、回车、`invoke` 发送按钮、任意坐标点击到右侧聊天区域、附件确认发送。
- 若 `open_conversation` 因定位失败：返回明确状态（`not_found`/`ambiguous`/`needs_manual_selection`）和允许的下一步；不要反复触发同一 `conversation_required` 直到熔断。
- 只有标题/联系人经当前观察验证后，才解除 `conversationRequired` 并允许聊天输入与发送。
- 如果要实现“发送动作级守卫”，必须先定义可验证的发送语义（控件角色/标签/快捷键上下文/附件确认），不能只用“动作是否可逆”判断；在定义完成前不开放宽泛放行。

### 4.5 文件选择与附件（Phase D）

- 先在真机复测现有 `filePicker` 流程：`Cmd+Shift+G`、路径输入、Open/打开、返回聊天后附件核对；覆盖微信、系统打开面板和同进程 sheet。
- 固定附件场景的收件人限制与确认字段（当前 `createAttachmentGuard` 仅对文件传输助手/已下载文件回执严格核查），确认产品是否要求其他收件人；不要用未验证的“文件路径任意输入”绕过面板。
- 若现有 filePicker 识别/路径输入覆盖不足，再评估接入 vendored Peekaboo `DialogService`（文件面板验证、标题线索、导航与确认），不要并行保留两套互相冲突的面板判断。

### 4.6 失败、诊断与验收（Phase E）

- 统一动作结果结构（建议字段）：
  `{ outcome: 'observed'|'dispatched_unverified'|'not_dispatched'|'terminal', verification, retrySafety, completedPrefix?, receipt?: { snapshotId, windowId, processGeneration, actionId, dispatchedAt }, reason }`
- 模型可见错误只给脱敏的原因与下一步可执行路径；Langfuse/诊断记录 `conversationReason`、`focusSource`、`truncateReasons`、`inputRoute` 等枚举，不记录 OCR 原文/聊天正文。
- 提供真机脚本化回放（不接管真实用户窗口）：至少覆盖 TextEdit 输入、微信测试会话打开/输入/一次发送、文件选择、附属弹窗、停止与崩溃恢复；fixture 不计入真机通过。

---

## 5. 分期与验收标准

### Phase 0：可复现证据（必须先做）

- 在 macOS 15+ 真机记录一次完整失败的 `open_conversation` → `click/type` 调用序列：真实错误码、helper op、宿主状态（`conversationRequired`、`needsObservation`、`pendingConversation`）、OCR 行/置信度摘要、AX `truncated`、焦点来源；
- 验证系统权限（辅助功能/屏幕录制/事件合成）与 helper 构建 SHA；
- 产物：一份脱敏真机报告，不能只用录屏推断。

验收：能把失败定位到明确阶段（定位、输入、守卫、弹窗或权限），而不是“014/005 无法判断”。

### Phase 1：微信单会话文本链路（最小走通）

- 验收 AC-1：在测试账号中打开指定联系人会话，连续两次观察一致，成功核验标题；
- AC-2：向该会话输入一条唯一测试文本并发送一次，返回真实 `sent/observed` 回执，不重复；输入到错误会话/窗口为 0；
- AC-3：失败时可重新观察并恢复，不因同一 `conversation_required` 循环触发熔断；
- AC-4：停止/撤权/窗口失焦/进程变化后无后续键鼠派发，未确认动作不重放。

### Phase 2：输入层与恢复

- AC-5：自绘输入框、微信搜索框、同进程附属弹窗三类场景输入均有成功或明确未派发回执；
- AC-6：`type_text`、`keypress`、`click` 的 `sent`/`unconfirmed`/`not_dispatched` 与 helper/宿主回执一致；
- AC-7：`focus`/`006` 不再把合法前台输入误判为不可重试死路；任何回退路径仍受窗口、进程代际和受保护控件检查。

### Phase 3：文件选择与附件

- AC-8：从唯一文件面板选择正确文件，返回聊天并核对附件名/大小/回执，一次发送成功；
- AC-9：文件变化、面板归属不明、结果未知、重复发送均被拦截；不向错误收件人发送。

### Phase 4：回归与清理

- 删除仅因旧流程失败而存在的重复特判，保留一条清晰状态机；更新 `PRODUCT.md`、macOS 验收清单与 STATUS；
- Windows Node/协议回归全部通过；macOS Swift XCTest + 双架构 CI 重新编译通过；真机 24 项清单重新验收。

---

## 6. 需要用户决定 / 仍未验证

| 项 | 状态 | 说明或恢复条件 |
| --- | --- | --- |
| 是否允许“核验前点击左侧会话列表”作为受限导航 | OPEN（MODEL_PROPOSED 建议允许） | 需产品确认；若不开放，只能依靠搜索框定位 + AX/OCR，失败时请用户手动选择会话 |
| 是否允许输入层默认改用后台 pid 路由 | OPEN | 需确认真机效果与产品“前台受控”语义；不改变授权边界前先做真机对比 |
| 微信 AX 树是否可用 | UNVERIFIED | 在有辅助功能权限的真实宿主链运行 `snapshot`/`accessibility_tree`/`find`，比较 `source`/`truncated` |
| 旧方案“执行层未失手”结论 | UNVERIFIED | 需真实调用日志；以宿主/helper 回执和错误码为准 |
| 文件选择器/附件流程 | UNVERIFIED | 完成 Phase 1 后真机执行，并记录是否走到 `attachmentStage`/`filePicker` |
| 真实模型端到端与性能 | UNVERIFIED | 需要真机、测试账号、受控模型配置；不发送真实用户消息 |
| 0.13.5 发布 | 未发布 | master 仍为 0.13.4；本方案不授权发布，功能验收由维护者决定 |

---

## 7. 与旧方案的差异摘要（便于评审）

1. 旧方案把失败主要归因于宿主策略并建议放宽守卫；新方案认为**定位 + 输入层约束 + 守卫恢复路径**共同导致失败，安全边界保留，只开放受限导航并强制复核。
2. 旧方案把后台 pid 路由放在 P2；新方案要求先用真机日志确认输入失败来源，若自绘输入/焦点是主因则提前到 Phase 1/2。
3. 旧方案假设执行层可靠；新方案要求把 helper 前台/AX 接收器失败纳入根因排查，不先判定执行层无责。
4. 旧方案以 Peekaboo 的 `DeterministicDesktopLeafSelector`/`DialogService` 大改为主；新方案先固化单会话文本链路，再按真机证据决定是否接入这些模块，避免并行重写。
5. 旧方案的 `014` 三段状态拆分到统一动作回执与诊断，不单独新增错误码行为；`snapshotId`/窗口代际绑定、truncation reasons 作为观察回执统一补齐。
