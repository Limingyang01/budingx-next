# macOS Computer Use 实施计划

2026-12-15 · SP013 · [设计](design.zh.md) · [需求](../requirements.md) · 分支 `feature/SP013/macos-computer-use` · 目标版本 0.13.5

| ID | 任务 | AC | 文件（拟新增标注） | 依赖 | 验证 |
| --- | --- | --- | --- | --- | --- |
| M1 | 源码快照、许可、逐文件来源清单 | AC-MC-02 | `src/computer/macos/engine/**`、`THIRD-PARTY-NOTICES.md` | — | 哈希/许可文件存在性检查、`npm test` 边界 |
| M2 | 裁剪 SwiftPM manifest、私有 helper 可执行目标 | AC-MC-02/06/07 | `src/computer/macos/engine/Package.swift`、`Core/*/Package.swift`、`Helper/Sources/main.swift` | M1 | Windows 可做静态检查；macOS CI 编译（本地 UNVERIFIED） |
| M3 | 构建/打包脚本与 CI job | AC-MC-07 | `scripts/build-computer-engine.mjs`、`scripts/computer-engine-files.mjs`、`scripts/build-macos-helper.mjs`（拟新增）、`.github/workflows/publish-tui.yml`、`scripts/release/workflow.test.mjs` | M2 | 本地非 macOS 构建/清单测试；CI 配置单测 |
| M4 | Node helper 客户端/协议、mac driver/connector、fixture helper 测试 | AC-MC-03/06/07 | `src/computer/macos/*.ts`（拟新增）、`src/computer/test/macos-*.test.mjs` | M2 | Node 单测用 fixture helper 模拟协议 |
| M5 | 平台抽象与授权/配置/应用清单/overlay/启动 | AC-MC-01/04/05 | `src/computer/applications` 相关、`application-inventory.ts`、`config.ts`、`tools.ts`、`overlay.ts`、`permissions.ts`、`host.ts`、`windows-mcp.ts`、`runtime.ts`、`computer-mcp.ts` | M4 | Node 回归/新增 mac 路径测试 |
| M6 | 工具名/文案去平台化，同步帮助/面板/能力说明 | AC-MC-03/08 | `src/computer/wincu.ts`、`windows-mcp.ts`、`task-input.ts`、`errors.ts`、`src/tui/commands.ts`、`commands/index.ts`、`render/completion.ts`、`computer-permissions-panel.tsx`、`src/core/session.ts`、相关测试 | M5 | 全量单测、文本断言 |
| M7 | 测试收口与证据 | AC-MC-06/08/09 | `SP/SP013/macos-computer-use/test-report.md`、相关测试 | M1–M6 | `npm test`、`npm run build`、交叉验证门禁 |
| M8 | 文档、交付、合入与版本准备 | 全部 | `PRODUCT.md`、`src/tui/README.md`、`docs/index.md`、`docs/current-status.md`、`SP/SP013/requirements-summary.md`、`release-notes/v0.13.5.md`、`release-ledger.json`、`src/tui/package.json` 等 | M7 | `version:prepare patch --iteration SP013`、`version:check`、发布 dry-run（按环境可行范围） |

## 验证命令

- Node 单元/回归：`npm run build && node --test --test-concurrency=4 src/*/test/*.test.mjs src/host/transport/test/*.test.mjs`
- 全量：`npm test`
- 构建：`npm run build`
- 交叉验证：`npm run merge:gate`
- 版本：`npm run version:check`

## 风险与未验证

- 本会话无 macOS 真机/Swift 编译器，M2 编译、TCC、AX/捕获/输入行为只能标 UNVERIFIED；在 STATUS/test-report 给出恢复条件（在 macOS 15+ 真机用 Xcode/Swift 6.2+ 构建 helper 并执行真实冒烟）。
- macOS 应用清单/启动、坐标与 AX 语义如与 Peekaboo 服务实现有偏差，需真机校正；Node fixture 覆盖协议与授权映射，不冒充真机结果。
