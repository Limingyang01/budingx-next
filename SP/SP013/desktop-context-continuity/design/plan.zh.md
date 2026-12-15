# Computer Use 工具化暴露实施计划

2026-12-15 · SP013 · [设计](design.zh.md) · [需求](../requirements.md)

## Goal

把 Computer Use 从宿主隐藏私有回合改回普通工具：工具可见、模型自主决策、普通会话上下文连续、执行安全边界不变。

## Architecture

`Session` 不再按文本或 `computerTask` 切换私有模式；运行时在 Computer Use 能力就绪时通过 `prepareComputerTools` 补齐原生工具；`buildRequest` 向模型提供全部已注册工具，桌面调用作为普通工具结果进入会话；权限/窗口/停止检查留在 Computer host。

## Tech Stack

Node.js >= 22.18、TypeScript、Node test runner、现有 `npm run build` / `npm test`。

## Global Constraints

- 在 `feature/SP013/0.13.4-provisioning-hotfix` 分支直接修改，不合并 master。
- 不新增 npm 依赖，不改 wincu 引擎和存储 schema。
- 普通回合必须暴露 Computer 工具；执行仍受完全权限、开关、应用授权、窗口绑定、观察和停止/撤权约束。
- 行为变更先写失败回归，再实现复测。
- 保留未授权/敏感窗口/未确认回执/急停的原有安全断言。

## Review Focus

- 普通聊天请求的工具列表包含 Computer（能力支持时），且没有 `computerTask`/关键词过滤。
- 同一会话中桌面工具调用结果留在历史；下一轮“再发一条，主要介绍一下主要内容”请求带上一轮上下文，模型可继续调用 Computer。
- 普通回合调用 Computer host 不再因 `ctx.computerTask` 被拒；但权限/授权/窗口安全拒绝不变。
- `/computer` 命令仍可工作但不再走隐藏私有回合。
- 准备/供给失败或未授权不破坏普通聊天；系统提示和工具描述清楚。
- 相关旧测试按新契约更新，不隐藏失败。

## Task 1: 工具暴露与模型决策

**Files:** `src/core/session.ts`、`src/tui/runtime.ts`、`src/computer/windows-mcp.ts`、`src/computer/tools.ts`、测试

- [ ] 写失败回归：普通 chat 请求工具列表包含 `Computer`；`{computerTask:true}`/自然语言不再产生私有隐藏上下文。
- [ ] 修改 Session：不再按 `computerTaskOnly` 过滤、不再调用 `requestsDesktop` 自动归类、不再设置/读取 `computerContinuation`/followup；普通回合按能力准备工具；私有历史/转录/工具限制分支不再触发。
- [ ] 修改 runtime/host：`hasApplications` 能力信息、准备调用、onStop busy、移除 host `ctx.computerTask` 前置、更新工具描述。
- [ ] 运行目标测试 RED→GREEN。

## Task 2: `/computer` 命令与安全兼容

**Files:** `src/tui/commands/index.ts`、`src/tui/cli.ts`、相关测试

- [ ] 让 `/computer <任务>` 提交普通会话输入（保留已有权限/开关检查），CLI 可运行普通 prompt。
- [ ] 更新权限拒绝、普通聊天工具暴露、桌面 host 安全测试，确认无副作用回归。
- [ ] 运行最近回归。

## Task 3: 文档、状态、验证、提交

**Files:** `PRODUCT.md`、`src/tui/README.md`、SP 状态/索引、`SP/SP013/desktop-context-continuity/test-report.md`

- [ ] 更新产品说明：Computer Use 工具像普通工具暴露，模型决策，旧私有回合/续接移除；权限与追踪边界如实记录。
- [ ] 运行 `npm run build`、目标回归、`npm run test:unit`、`npm test`。
- [ ] 更新 SP 汇总与 STATUS，自审记录；提交并推送到 `feature/SP013/0.13.4-provisioning-hotfix`。
