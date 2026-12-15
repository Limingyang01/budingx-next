# macOS Computer Use STATUS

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
- [ ] 文档、本地提交、门禁 GREEN、合入并推送 master
- [ ] 0.13.5 版本准备（实际 npm 发布由维护者触发）

## 当前验证边界

- 本会话环境为 Windows，无 macOS 真机与本地 Swift 编译器；已通过 GitHub `macos-latest` 从进仓源码完成一次 Swift helper 编译（run 49510047920，commit `0363382`，success），协议冒烟随最新提交复跑。TCC、AX/捕获/输入/OCR、多屏/Retina 与停止恢复仍为 UNVERIFIED，恢复条件见 [test-report](test-report.md#5-unverified-与恢复条件)。
- 文档与 0.13.5 版本准备完成状态在合入 master 后更新；当前 npm latest 仍为 0.13.4，0.13.5 台账 prepared。
