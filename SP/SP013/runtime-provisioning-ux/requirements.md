# 需求：Computer Use 运行时预装与进度可见（0.13.3）

- 迭代：SP013（同轮补丁，版本 0.13.3，用户 2026-12-11 确认「修复在0.13.3版本即可，单独拉出分支修复」）
- 来源：用户真实故障报告（2026-12-11 15:25–15:30，/computer 记事本任务「正在思考」约 4 分钟无输出）+ 根因取证 + 用户修复指示。
- 责任层：computer（provisioning/permissions/windows-mcp/mcp-runtime）、core（session 状态/事件契约）、TUI（面板/状态文案/runtime 装配）。

## 原始材料

1. 用户报告与截图：TUI「正在思考… 3 分钟 57 秒」，无任何工具动作；Esc 后 transcript 仅 `cancelled`，无 user/assistant 消息。
2. 根因取证（本会话只读调查）：
   - `src/core/session.ts:1461-1491`：先 `setState('requesting')` 再 `await prepareComputerTools`，用户消息落盘在其后 → 卡住回合无消息记录。
   - `src/tui/computer-mcp.ts:14`：`ensureWindowsMcpRuntime(home, { signal })` 未传 `onProgress`；`src/tui/runtime.ts:645-648` 无进度回调 → 安装进度全被吞。
   - `~/.budingx/computer/runtime` 子目录重建于 15:24，`python/cpython-3.14.2` 15:27–15:29、`cache/wheels-v5` 15:30 活动 → 「思考」期间实际在执行 uv/Python/windows-mcp 安装；15:30:26 用户 Esc 中止。
   - 安装总预算 10 分钟（`mcp-runtime.ts:159`），期间 TUI 文案与模型请求阶段共用「正在思考」（`app.tsx:160-167`）。
3. 用户修复指示（2026-12-11 15:41，USER_CONFIRMED）：「建议在开启 computer use 的权限的时候就进行下载，并且最好给出用户提示以及相关进度条即可，如果没办法拿到进度，那就处于 loading 状态，提示用户不要误操作，下载成功后才能开启 computer use 的能力」。
4. 用户版本/分支指示（2026-12-11，USER_CONFIRMED）：0.13.3、单独分支。

## 目标与边界

目标：把运行时供给从「首个 /computer 回合内静默执行」前移到「开启权限时后台执行」，全程进度可见，能力门控到供给成功；回合内等待不再伪装成模型思考。

保留行为：权限三档与 full_access 要求、应用级持久授权、窗口身份绑定、overlay/急停、journal、上游 Windows-MCP 0.9.1 引擎与私有运行时供给链（SHA-256 钉死、隔离 env、安装锁）全部不变。

排除项：不更换执行引擎（SP013 既定决策）；不改安装脚本内容；不做百分比伪造；不新增 OS 级依赖。

## 验收条件

| AC | 来源 | 内容 |
| --- | --- | --- |
| AC-PV-01 | USER_CONFIRMED | 开启 Computer Use（面板 Space / `setEnabled(true)`）立即后台触发运行时供给；`setEnabled` 不等待安装完成即返回。 |
| AC-PV-02 | USER_CONFIRMED | 供给期间面板给出用户提示与进度条（阶段 n/总数 + 阶段名）；尚无阶段进度时显示 loading 态；含「请勿误操作」警示文案（准备期间不要操作桌面/重复开关）。 |
| AC-PV-03 | USER_CONFIRMED | 能力门控：供给成功前 Computer Use 执行能力不可用（capability.enabled=false、windows-mcp supported=false、面板不显示 ON/清单）；成功后自动可用，无需再次开关。 |
| AC-PV-04 | USER_CONFIRMED | 供给失败：面板显示失败原因与重试入口；能力保持关闭；重试重新供给。 |
| AC-PV-05 | MODEL_PROPOSED | /computer 回合遇到供给进行中：回合进入独立 `preparing` 状态并显示进度 notice（不再静默「正在思考」）；供给完成后进入 requesting；供给失败则回合以明确错误结束（COMPUTER_EXECUTOR_UNAVAILABLE 带原因），不静默挂起。 |
| AC-PV-06 | MODEL_PROPOSED | 启动时 config.enabled=true 且平台支持 → 后台自动续做供给，重启后首回合不再静默安装。 |
| AC-PV-07 | MODEL_PROPOSED | 供给进行中关闭开关 → 取消安装（abort），状态回 idle；安装残留由 mcp-runtime 既有 finally 清理；再开启重新供给。 |
| AC-PV-08 | MODEL_PROPOSED | preparing 回合内 Esc 取消回合（既有 interrupt 路径），不取消后台供给本身。 |
| AC-PV-09 | MODEL_PROPOSED | 进度为结构化阶段事件（mcp-runtime onPhase：固定阶段表、running/done），stderr 细节仍走 onProgress；不伪造百分比。 |
| AC-PV-10 | MODEL_PROPOSED | 既有行为与测试保持绿：权限/授权/overlay/停止/journal/上游引擎契约不变。 |

## 开放问题

无阻塞性 OPEN。进度条粒度（阶段级而非字节级）为用户指示允许的降级路径（「没办法拿到进度就 loading」），按 MODEL_PROPOSED 记录于设计。
