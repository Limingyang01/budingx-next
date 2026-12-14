# Computer Use 全能力对齐进度

2026-12-14 · SP013 · wincu-alignment · **源码移植与本地 GI 验证完成，候选分支待用户测试。**

用户在 v2 规划后授权先移植源码、移除上游依赖并保留权限安全机制。以 b857280 为起点。已完成 I01–I04；T00/T01 仅完成移植所需的基线与契约检查，未将完整能力测试计为通过。

[审查](../runtime-provisioning-ux/computer-use-audit.md) · [设计](design/design.zh.md) · [计划](design/plan.zh.md) · [验证报告](test-report.md)

| 出口 | 状态 | 依赖 |
| --- | --- | --- |
| GI 独立交付 | 本地 PASS，远端 CI 未运行 | I01–I04 |
| G0 安全基线 | UNVERIFIED | GI、T02–T05 |
| G1 Windows 日常可用 | UNVERIFIED | G0、T06–T10 |
| G2 全能力对齐 | UNVERIFIED | G1、T11–T17 |

下一步补齐 T00/T01 的逐工具异常样本与模型对照，再按 T02–T05 推进 G0。PRODUCT.md 已同步默认后端、输入限制和启动边界。未合入 master，未发布。
