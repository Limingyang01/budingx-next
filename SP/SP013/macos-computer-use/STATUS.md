# macOS Computer Use STATUS

2026-12-24 · [macOS Computer Use 走通方案修订](solution-plan-2026-12-24.md)（仅方案，待评估；不授权开发或合入）。

2026-12-16 · [真机报告跟进与工具修复](../tool-feedback/STATUS.md)。报告针对 `8b70ab4`，3 项通过、1 项失败、20 项未验证。当前修订修改了 Swift helper，需重新构建并按[验收清单](manual-test-0.13.5.md)复测。

2026-12-15 · SP013 · 目标版本 0.13.5 · 功能分支 `feature/SP013/macos-computer-use`（基线 master `14bdd62`）

- 授权：用户要求把 Peekaboo 调研方案设计进 0.13.5 作为 Computer Use 能力补充；不依赖上游、可照搬源码；macOS 不新增命令/权限页、复用 Windows；用户对平台无感知。
- 需求：[requirements.md](requirements.md)；设计：[design/design.zh.md](design/design.zh.md)（Agent 自审通过）；计划：[design/plan.zh.md](design/plan.zh.md)。
- 目标版本：0.13.5（同 SP013 补丁）。

## 阶段

- [x] 需求与现状调查（调研文档 + 仓库只读盘点）
- [x] 设计与自审
- [x] 计划
- [x] 实施（源码进仓、helper、Node 适配、平台抽象、文案）
- [x] 测试收口与证据（本地 Node/协议/Windows 回归已完成；macOS 真机 UNVERIFIED，见 test-report）
- [x] 文档、本地提交、门禁 GREEN、合入并推送 master（合并提交 `1e8d9e1`，远端 master 已核对）
- [x] 0.13.5 版本准备（`src/tui/package.json`、台账 prepared、发行说明与版本文档同步；实际 npm 发布由维护者触发）

## 当前验证边界

- 本会话环境为 Windows，无 macOS 真机与本地 Swift 编译器；已通过 GitHub `macos-latest` 从进仓源码完成 Swift helper 编译（run 49510047920，commit `0363382`，success），并以 `scripts/build-macos-helper.mjs` 重新构建、生成 artifact 清单并完成 `ping` 协议冒烟（run 49512166206，commit `4d6060a`，success）。临时编译检查 workflow 已在合入前移除，正式 `publish-tui.yml` 的 `native-macos` 构建与冒烟步骤保留。TCC、AX/捕获/输入/OCR、多屏/Retina 与停止恢复仍为 UNVERIFIED，恢复条件见 [test-report](test-report.md#5-unverified-与恢复条件)。
- 文档与 0.13.5 版本准备完成状态在合入 master 后更新；当前 npm latest 仍为 0.13.4，0.13.5 台账 prepared。
- 最新一次本地全量 `npm test`（2026-12-15，日志 `artifacts/macos-final-test.log`）退出码 0：技能 10/10、规格 11/11、产品单元 1896 项（1894 通过 / 0 失败 / 2 既有跳过）、checks 82/82、langfuse 70/70、release 10/10、merge 10/10。

## 集成与交付

- 源分支 `feature/SP013/macos-computer-use`（`6c19789`）→ `master`，合并提交 `1e8d9e15abcc98a35960ac6d38fcb8363a300e2a`；已推送并核对 `origin/master` 一致。
- 功能分支门禁 GREEN：`artifacts/merge-gate/feature-SP013-macos-computer-use-2026-12-15T10-05-15-611Z.md`；合入后 master 复跑门禁 GREEN：`artifacts/merge-gate/master-2026-12-15T10-13-40-635Z.md`（`npm test`、`spec:check`、`skills:check`、`version:check`、`pack-smoke`、`test:upgrade` 全部退出码 0，禁带路径违规 0）。
- 0.13.5 已准备（`release-ledger.json` prepared、`release-notes/v0.13.5.md`、版本文档同步）；实际 npm 发布与正式回执由维护者在 GitHub Actions 手动触发，macOS 真机验收仍按 test-report §5 保留 UNVERIFIED。
