# Computer Use 全能力对齐进度

2026-12-14 · SP013 · wincu-alignment · **T02–T05 安全机制已实施，待维护者真机验收。**

用户在 v2 规划后授权先移植源码、移除上游依赖并保留权限安全机制。以 b857280 为起点。已完成 I01–I04；T00/T01 仅完成移植所需的基线与契约检查，未将完整能力测试计为通过。

[审查](../runtime-provisioning-ux/computer-use-audit.md) · [设计](design/design.zh.md) · [计划](design/plan.zh.md) · [移植验证](test-report.md) · [安全验证及真机清单](security-report.md) · [行为审计](wincu-behavior-audit.md) · [行为对齐修复](behavior-alignment-fix.md)

| 出口 | 状态 | 依赖 |
| --- | --- | --- |
| GI 独立交付 | 本地 PASS，远端 CI 未运行 | I01–I04 |
| G0 安全基线 | 已实现，本地回归与夹具见安全报告，真机 UNVERIFIED | GI、T02–T05 |
| G1 Windows 日常可用 | UNVERIFIED | G0、T06–T10 |
| G2 全能力对齐 | UNVERIFIED | G1、T11–T17 |

首次微信测试已取消，已根据[耗时分析](wechat-latency.md)合并准备步骤、修复原生激活并增加模型等待诊断。第二轮测试确认已出现搜索结果，粘贴回执触发未决保护，详见[输入核验修复](paste-verification.md)。同类问题已扩展至[动作回执与防重放检查](action-receipts.md)。17:01 输入未确认后的[自然语言入口、上下文与独立核验](chat-and-readback.md)已实施，已完成[真实模型与本地聊天窗口测试](live-chat-report.md)，稳定性和真实微信仍待验证。未通过真机门槛前不宣称 G0 已达标。PRODUCT.md 已同步窗口边界、人工核对命令与诊断隐私。

2026-12-14 行为审计后的源码补齐：已按用户要求对齐 dsh-computer-use-win 单次回执语义，取消跨会话持久化未决锁和强制人工解锁、移除额外 OCR/第二次模型读回、修正停止与接管、补充 Core 元数据与测试，详见[行为对齐修复](behavior-alignment-fix.md)。已合入 master 并随 0.13.4 发布。真实模型与应用操作由维护者验收。见[0.13.4 发布核验](../test-report.md)。
