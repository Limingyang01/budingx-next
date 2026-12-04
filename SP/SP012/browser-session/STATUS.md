# browser-session 状态

2026-12-02 · SP012 · 目标版本 0.12.0

- 范围与验收编号：BS-01～09，见[需求](requirements.md)。
- 需求、[设计](../design/design.zh.md)、[实施计划](../design/plan.zh.md)、实现和定向验收已完成。实际用例及证据层次见[验收报告](../test-report.md)和[端到端证据](../e2e-evidence.md)。
- 功能分支 `feature/SP012/browser-operations` 基于 master `01ea04e`，设计修订提交 `35335df`。用户要求本轮仅向远端推送功能分支，随后由维护者集成和正式发布。

- 2026-12-03 加入 AC-BS-10。自然语言入口与标签页通过真实回环 Chromium 测试，有头百度场景由用户手动验收。

- 2026-12-03 已合入 master（`b17d207`），完整门禁和 0.12.0 发布预演已通过。见[发布准备回执](../test-report.md#2026-12-03-master-集成与发布准备)。

- 2026-12-03 0.12.0 已正式发布到 npm `latest`，见[正式发布回执](../test-report.md#正式发布回执)。

- 2026-12-04 0.12.1 已发布到 npm `latest`，修复 Windows Edge 首次启动及多轮页签复用。 [浏览器验收](../e2e-evidence.md#2026-12-04-浏览器多轮续办与默认复用页签) · [发布回执](../test-report.md#0121-正式发布回执)
