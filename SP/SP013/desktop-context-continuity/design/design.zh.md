# Computer Use 工具化暴露设计

2026-12-15 · SP013 · draft（Agent 自审对象）· [需求](../requirements.md) · [计划](plan.zh.md)

## 方案摘要

采用主流 Agent 的“**Computer Use 是普通工具，模型自己决定调用**”：

1. **工具可见性**：删除 `Session.buildRequestPrefix` 中的 `computerTaskOnly` 过滤；`Computer` 控制工具和桌面原生工具一旦在运行时工具表注册，就与 workspace/exec/browser 等普通工具一起提供给模型。桌面引擎就绪时（`capability.enabled && hasApplications !== false && full_access && !planMode && tools capability`）在 `startTurn` 调用现有 `prepareComputerTools` 补齐 `windows_computer_use_*` 工具描述和处理器，不再等 `computerTask`。
2. **模型决策**：`submit`/`startTurn` 不再调用 `requestsDesktop` 自动归类，不再设置或读取 `computerContinuation`、`isComputerFollowup`、`clarify`/followup 上下文注入；`turn.computerTask` 不再由自然语言或 `/computer` 标记决定。`/computer <任务>` 保留为便利命令，但提交普通会话输入，工具由模型选择。
3. **上下文天然连续**：桌面工具调用和返回作为普通工具消息进入 `this.messages`、转录与后续请求；最终回复也保留在当前会话，下一轮模型直接看到上一轮目标、联系人和结果，无需额外摘要通道。替换旧的私有未决上下文和摘要设计为本轮最终方案。
4. **仅保留执行安全边界**：桌面工具 host 的 `begin` / stop 不再要求 `ctx.computerTask`；仍要求 `full_access`、Computer Use 总开关开启、应用授权、目标窗口身份、观察、可停止/撤权、未确认回执不自动重放。覆盖层停止/撤权回调改为在会话 busy 时中断当前回合，因为桌面调用可能发生在普通回合。
5. **工具描述**：更新 `Computer` 控制工具和原生工具的摘要，明确何时使用、授权前置、操作范围、先 observe 后操作、未确认先重新观察、停止与不冒充已执行；系统能力说明同步为“本轮提供工具则模型自行选择调用”。
6. **私有性/追踪**：普通桌面工具调用的消息按普通工具消息处理；尽量保留桌面工具 trace 元数据模式与错误码脱敏，不把原始截图/窗口内容写入追踪正文（按现有 tracer 行为验证）。不引入新的存储 schema。

## 责任与状态

| 项 | 责任方 / 状态 |
| --- | --- |
| 谁拥有行为 | Core `Session`（工具列表、请求、回合、历史）；`src/computer/`（工具描述、执行权限与安全拒绝） |
| 复用什么 | 现有 `prepareComputerTools`、`windowsMcpHost.tools`、`ToolHandler`、权限策略、`normalizeForApi`、会话历史/转录 |
| 跨越什么 | 不新增协议；仍通过现有工具接口和 `resolveComputerCapability` 宿主端口 |
| 状态放哪里 | 不再设置 `computerContinuation` 特殊状态；工具调用历史放回普通会话状态 |
| 谁受影响 | 普通聊天请求（Computer 工具可见）、历史/转录（桌面工具消息普通化）、`/computer` 命令、TUI runtime onStop、host 工具权限校验、相关测试 |
| 如何失败 | 权限不足/关闭/未授权/窗口变化由工具执行层报错；准备失败不应使普通聊天失败（记录 notice 并继续）；模型可重试或改用其他工具 |
| 如何证明 | `src/core/test/` 新回归（工具可见、模型决策、上下文连续、权限拒绝、描述）、已有 Computer 测试、`npm run build`、`npm test` |

## 对照参考/主流

- `budingWorkerSpace` 参考的 TUI/Agent 工具循环：工具常驻本轮工具表，由模型按任务选择；权限/审批执行时检查。本仓只复用机制，独立实现。
- 主流产品：Claude Computer Use 通过工具集声明并同一会话 loop；ChatGPT Desktop Computer Use 支持 `@Computer/@AppName` 触发并同一聊天延续；Microsoft Copilot Studio 将 Computer Use 作为可添加工具；Gemini/Cursor/Devin 同样以工具/agent loop 运行。本轮对齐共同点：**工具暴露 + 模型决策 + 执行权限隔离**；不照搬各产品 UI 或专有提示词。

## 变更集

- `src/core/session.ts`：移除私有回合/关键词路由/续接与过滤，普通回合工具暴露、准备调用、系统说明更新。
- `src/computer/windows-mcp.ts` / `src/computer/tools.ts`：移除 `ctx.computerTask` 执行前置；更新 Computer 工具描述。
- `src/tui/runtime.ts`：`resolveComputerCapability` 增加 `hasApplications`；overlay onStop 使用会话 busy 状态。
- `src/core/desktop-intent.ts`：运行路径不再引用；文件暂保留以维持历史审计链接。
- `src/tui/commands/index.ts`、`src/tui/cli.ts`：`/computer` 作为普通输入入口（保持兼容标记或普通 prompt）。
- 测试：更新/重写私有回合、续接、preparing-state、runtime、desktop-policy、native-recovery 中受影响的断言；新增工具暴露与上下文连续回归。
- 文档：`PRODUCT.md`、`src/tui/README.md`、SP 状态/索引与交付报告。

## 自审

- 安全：工具可见不等于有权限；执行仍经过 host 权限/授权/窗口校验和急停。模型不能凭历史文本获得授权。
- 隐私：桌面工具结果按普通工具进入会话，需在 PRODUCT 中如实说明；不改动真实用户数据。
- 兼容：`/computer` 保留但不再触发隐藏上下文；`computerTask` 旧选项作为兼容输入被忽略或映射为普通会话，不产生私有分支。
- 批准来源：用户 2026-12-15 明确要求“Computer Use 是工具，和普通工具一样暴露出来，让大模型自己去决策调用哪个工具，将工具的描述写清楚即可”和“直接修复到0.13.4这个功能分支即可”。
