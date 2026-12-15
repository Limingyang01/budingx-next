# Computer Use 工具化暴露 STATUS

2026-12-15 · SP013 · 功能分支 `feature/SP013/0.13.4-provisioning-hotfix`（基线 `7b7df4a`）

- 授权：用户要求参考主流 Agent 工具改造，随后明确“Computer Use 是工具，和普通工具一样暴露出来，让大模型自己去决策调用哪个工具，将工具的描述写清楚即可”，并要求“直接修复到0.13.4这个功能分支即可”。
- 设计：`design/design.zh.md` 自审通过（工具暴露、模型决策、普通会话历史连续；执行权限与安全边界不变）。
- 计划：`design/plan.zh.md`
- 真实模型/真实应用验收由用户在分支测试后合入 master；本轮不合并 master。

## 阶段

- [x] 需求与现状调查
- [x] 设计与自审（采用用户最终指示的工具化方案，替换早先摘要注入草案）
- [x] 计划与自审
- [x] 实施
- [x] 测试收口（逻辑/协议 fixture 与全量单测；真实模型/应用由用户验收）
- [x] 文档、索引、本地提交与推送（`a1a905a` → `origin/feature/SP013/0.13.4-provisioning-hotfix`）

## 当前状态

已完成实现与回归：普通会话工具表暴露 `Computer`/桌面原生工具；模型自行决策；桌面工具调用及结果回到普通会话历史，后续消息（如“再发一条，主要介绍一下你自己的”）自然沿用上一轮上下文；移除 `requestsDesktop` 自动路由与私有 `computerTask` 回合实际触发；host 不再要求 `ctx.computerTask`，权限/授权/窗口/急停安全边界保留；工具描述补全。`npm test` 全绿（2055 项，2053 通过、0 失败、2 跳过），已提交并推送 `a1a905a` 到 `feature/SP013/0.13.4-provisioning-hotfix`，未合并 master；真实模型/应用由用户验收。
