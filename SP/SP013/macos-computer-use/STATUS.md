# macOS Computer Use STATUS

2026-12-15 · SP013 · 目标版本 0.13.5 · 功能分支 `feature/SP013/macos-computer-use`（基线 master `14bdd62`）

- 授权：用户要求把 Peekaboo 调研方案设计进 0.13.5 作为 Computer Use 能力补充；不依赖上游、可照搬源码；macOS 不新增命令/权限页、复用 Windows；用户对平台无感知。
- 需求：[requirements.md](requirements.md)；设计：[design/design.zh.md](design/design.zh.md)（Agent 自审通过）；计划：[design/plan.zh.md](design/plan.zh.md)。
- 目标版本：0.13.5（同 SP013 补丁）。

## 阶段

- [x] 需求与现状调查（调研文档 + 仓库只读盘点）
- [x] 设计与自审
- [x] 计划
- [ ] 实施（源码进仓、helper、Node 适配、平台抽象、文案）
- [ ] 测试收口与证据
- [ ] 文档、本地提交、门禁 GREEN、合入并推送 master
- [ ] 0.13.5 版本准备（实际 npm 发布由维护者触发）

## 当前验证边界

- 本会话环境为 Windows，无 macOS 真机与 Swift 编译器；Swift helper 编译、TCC、AX/捕获/输入/OCR 与停止恢复均为 UNVERIFIED，恢复条件见 test-report。
