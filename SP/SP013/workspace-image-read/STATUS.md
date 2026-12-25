# 工作区图片直读 状态

生命周期：PLANNED｜更新：2026-12-25｜负责人：待指派

## 当前范围与依据

- 需求/AC：[requirements.md](requirements.md)（v0.1，AC-WI-01～08）
- 设计/计划：未建立
- 基线：分支 `feature/SP013/0.13.5`，`3ff0ce2`
- 当前批准范围：仅需求文档整理（USER_CONFIRMED，2026-12-25）；设计、实施未批准

## 进度（断线续接入口）

每阶段完成或停等时更新本节，并同步迭代汇总需求索引；续接的 Agent 先读本节再对照 `git log` 恢复。

- 阶段清单：[x] 需求 → [ ] 设计 → [ ] 计划 → [ ] 实施 → [ ] 测试 → [ ] 交付；当前停点：需求初稿，待用户评估
- 已完成：requirements.md 初稿（事实核对 src/workspace/tools.ts:245、context.ts:114、read.ts:238、core/tool-images.ts、core/normalize.ts:43、core/session.ts:3276）
- 待做（最小下一步）：用户评估需求；如需推进则按 buding-sdd 建设计（含 Read 默认是否附图片、JPEG 超限降级、文案）
- 最新本地提交：未提交（工作区新增文件）
- 阻塞/恢复条件：无；等用户确认范围

## 验证与验收

状态：UNVERIFIED。尚无实施与测试；AC-WI-08 需真实模型实测，未实测前不得记 PASS。

## 集成与发布

合并、推送、产品发布：未执行。

## 交接与历史

依据：2026-12-25 会话（ffmpeg vlog 剪辑时 Read 图片只返回占位，改用 Browser 截图绕过）。实现前先读 SP012 `tool-image-results` 的既有通道契约，避免重复实现。
