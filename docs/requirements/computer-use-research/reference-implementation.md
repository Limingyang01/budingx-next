# 参考仓 Computer Use 实现盘点

状态：事实盘点（只读参考仓 `D:/extra_project/buding-worker-space`，HEAD `b5c9be8`）｜日期：2026-12-08｜用途：SP013 行为对照，**不授权复制代码**

## 0. 结论

参考仓**具备 Computer Use**，而且不是 demo：约 **1.1 万行**（vendor TS 6515 + 宿主层 2253 + 桌面 UI 903 + Python helpers 1544），Codex/Claude Code 的 `computer-use-mcp` 工具面 + 平台 helper + 审批/设置 UI 齐全；macOS/Windows 支持，默认启用。

但它是 **vendor 副本 + 泄露源码 fork**：仓内无 LICENSE，README 自述基于 2026-03-31 泄露的 claude-code 源码修复；上游 npm 包 `@anthropic-ai/computer-use-mcp` 在当前 registry **404**。按本仓 AGENTS「读机制、不抄代码」与「参考仓视为未开源」，**只能读行为与结构，不能复制**；上游许可状态为 OPEN。

> 事实修正：本仓此前排查文档写「参考副本无 computer-use 工具目录」，**不成立**。它没有独立的 `tools/computer-use/` 目录，但有 `src/vendor/computer-use-mcp/`、`src/utils/computerUse/`、`runtime/mac_helper.py`、`runtime/win_helper.py`、`src/server/api/computer-use.ts` 和桌面 UI。

## 1. 分层架构

| 层 | 位置 | 规模 | 作用 |
| --- | --- | --- | --- |
| 工具/协议层（vendor） | `src/vendor/computer-use-mcp/`（12 文件） | 6515 行 TS | 20 个 MCP 工具、tier、sub-gates、denied/sentinel、key blocklist、pixel compare、batch、teach mode |
| 宿主集成层 | `src/utils/computerUse/`（mcpServer、hostAdapter、executor、pythonBridge、gates、setup、lock、cleanup、permissions、toolRendering 等） | 2253 行 | 内置 MCP server `computer-use`、工具名映射、执行器、Python 桥、审批/锁/清理 |
| Python 执行层 | `runtime/mac_helper.py`（775 行）、`runtime/win_helper.py`（769 行） | 1544 行 | 截图、键鼠、窗口、剪贴板、显示器、应用枚举 |
| 服务端 API | `src/server/api/computer-use.ts`（637 行）、`computer-use-python.ts` | — | `/api/computer-use/{status,setup,apps,authorized-apps,open-settings,request-access}` |
| 审批服务 | `src/server/services/computerUseApprovalService.ts` | 73 行 | 经 WebSocket 推送到桌面端；5 分钟超时 |
| 桌面 UI | `desktop/src/pages/ComputerUseSettings.tsx`（592）、`ComputerUsePermissionModal.tsx`（311） | 903 行 | 总开关、环境检查、App 授权、tier 标注、权限弹窗、i18n 5 语种 |

## 2. 工具面（20 个，Codex 同源）

`request_access`、`screenshot`、`zoom`、`left_click`/`double_click`/`triple_click`/`right_click`/`middle_click`、`type`、`key`、`scroll`、`left_click_drag`、`mouse_move`、`open_application`、`switch_display`、`list_granted_applications`、`read_clipboard`/`write_clipboard`、`wait`、`cursor_position`、`hold_key`、`left_mouse_down`/`left_mouse_up`、`computer_batch`；teach mode 另有三工具。

- **三档权限**：`read`（只看）/`click`（左键+滚轮，禁输入）/`full`（全部）。由 `toolCalls.ts` 的 `runInputActionGates` 强制执行。
- **Sub-gates**：`pixelValidation`、`clipboardPasteMultiline`、`mouseAnimation`、`hideBeforeAction`、`autoTargetDisplay`、`clipboardGuard`。
- **拒绝/哨兵名单**：`deniedApps.ts`（553 行）按浏览器/终端/凭据/加密货币/Shell 分类；`sentinelApps.ts` 列 bundle ID；`keyBlocklist.ts` 拦系统级组合。
- **坐标模式**：`pixels` / `normalized_0_100`，构建时冻结，避免 Retina 缩放歧义。

## 3. Windows 实现（`runtime/win_helper.py`）

- 依赖：`mss`（截图）、`Pillow`、`pyautogui`（键鼠）、`pywin32`（窗口/前台/进程）、`psutil`、`pyperclip`、`screeninfo`（显示器）。
- 截图：`mss` 抓显示器/区域，JPEG 75%，可选 LANCZOS 缩放到目标尺寸；**无窗口级过滤**（`screenshotFiltering: 'none'`），Windows 只能全屏/区域。
- 输入：`pyautogui.click/scroll/type/hotkey`；`type_text` 用 `pyautogui.write`（**ASCII 键盘映射，中文需走剪贴板粘贴路径**）；拖拽 `dragTo`；按住 `keyDown/keyUp`。
- 窗口：`win32gui.EnumWindows` 列可见窗口；`GetForegroundWindow` 取前台；`WindowFromPoint` 取点下应用；`GetWindowRect` 取 bounds。
- 显示器：`screeninfo.get_monitors()`；DPI 用 `SetProcessDPIAware()` + 主屏 `LOGPIXELSX` 估算，**注释自述 per-monitor DPI 复杂、只做简化**；坐标按 `originX/Y + scaleFactor` 平移/缩放。
- 权限：Windows 无 TCC，`check_permissions` 恒返回 granted；无 UAC/安全桌面处理。
- 隐藏：`prepare_for_action` / `preview_hide_set` 返回空数组，Windows 上 `hideBeforeAction` 实际 no-op。

## 4. 调用链

```text
模型 → mcp__computer-use__<tool>
  → 内置 MCP server（client.ts 按名称拦截，进程内）
  → toolCalls.handleToolCall（tier / denied / frontmost / pixel / 锁）
  → executor（TS）→ callPythonHelper(command, payload)
  → 每次 execFile(venv python, helper.py, command, --payload JSON)
  → pyautogui/mss/win32 执行 → JSON stdout → 工具结果
```

- **每次动作新起一个 Python 进程**（`pythonBridge.ts:159-165`），venv 在 `~/.claude/.runtime/venv`，helper 从 `runtime/` 复制到 `~/.claude/.runtime/`；首次运行 pip 安装依赖。
- 并发：`~/.claude/computer-use.lock` 文件锁，同一时间只允许一个会话操作桌面。
- 回合结束：`cleanup.ts` 自动 unhide、释放锁、发系统通知。
- 默认启用：`isDefaultDisabledBuiltin` 返回 false；`CLAUDE_COMPUTER_USE_ENABLED=false` 可关；`feature('CHICAGO_MCP')` 控制加载。

## 5. 质量与已知限制

| 项 | 事实 |
| --- | --- |
| 感知 | **纯像素 + 坐标**，无 UIA/可访问性树；元素定位靠截图观察，窗口变化/DPI 下易漂移 |
| 速度 | 每个动作一个 Python 进程 + venv + 导入（pyautogui/PIL/mss），动作间延迟明显；`computer_batch` 可摊薄但仍是多次进程调用 |
| Windows 截图 | 只能全屏/区域，不能按窗口过滤；隐私粒度粗 |
| Windows 输入 | `pyautogui.write` 对中文不友好，长文本走剪贴板粘贴并恢复剪贴板 |
| DPI/多屏 | 简化实现（主屏 DPI + origin/scale），混合 DPI 多屏边缘情况风险 |
| 安全 | tier + denied/sentinel + 系统键拦截 + 剪贴板 guard；但像素陈旧性保护默认 `pixelValidation:false`，宿主 `cropRawPatch` 返回 null，实际未启用 |
| 测试 | vendor 6515 行**无专属单测**；仅 3 个服务端测试（API/Python 探测/依赖），UI 有组件测试；无真实键鼠/截图回归 |
| 平台 | macOS/Windows；无 Linux |
| 许可 | 仓内无 LICENSE；上游 npm 404；来源为泄露源码 fork → 不可复用 |

## 6. 对本仓 SP013 的意义

1. **行为对照可用**：20 工具、tier、sub-gate、denied/sentinel、request_access、teach mode、batch、锁、回合清理，都是 Codex 公开能力的行为事实，可作为 SP013 的对照清单（只读）。
2. **实现不可复制**：仓内无 LICENSE、来源不合规；上游包不存在/许可未证实。按 AGENTS，只能读机制，不能搬代码、类型、提示词或 bundle。
3. **技术路线不同且更合适**：
   - 参考是 **pyautogui 像素 + 每动作 Python 进程**；本仓 SP013 设计是 **UIA 优先 + SendInput 兜底 + 长驻 helper**，更适合 Windows 多屏/DPI、焦点校验和速度预算。
   - 参考的 Windows 无窗口级截图、无 UIA、中文输入靠剪贴板；本仓设计明确用 UIA SetValue/Unicode 注入与密码遮罩。
   - 参考的 tier 是"按应用类别自动定级"；本仓是"应用级授权 + 高影响二次确认"，与本仓三档权限/审批模型一致。
4. **可借鉴的具体机制**：`request_access` 的会话级授权、`computer_batch` 减少往返、`denied/sentinel` 分类、`keyBlocklist`、`clipboardGuard`、`frontmost` 闸门、回合结束释放锁/恢复隐藏、`pixelValidation` 的"动作前比对最近截图"思路（本仓可做成点击前区域哈希校验）。
5. **不要学**：每动作 Python 进程、纯坐标无 UIA、Windows 全屏截图、简化 DPI、tier 与宿主权限两套模型。

## 7. 事实修正与后续

- `docs/reference-tui-replication-audit.md` 原「无 computer-use 工具目录」改为「有 vendor 副本，但不可复用」。
- `docs/iteration-plan.md` 原「无 computer-use 目录 → 无本地实现可参考」同步修正。
- SP013 设计仍按自研 UIA 路线执行；本盘点只补行为对照，不改变范围与 AC。
