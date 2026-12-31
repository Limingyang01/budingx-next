# 开发与发布

本仓使用 Node.js ≥22.18、TypeScript 和 Ink，主线为 `master`。0.13.6 的桌面、会话和记忆优化在 `0.13.6_base` 集成。工作区工具、受控命令、会话恢复、子代理、团队、浏览器与 Computer Use 均已接入 TUI。见[仓库布局](repository-layout.md)与[当前状态](current-status.md)。

## macOS 本地开发与 XCTest

在目标分支的仓库根目录执行 `npm ci`，再执行 `npm run dev`。需要 Node.js 22.18+、macOS 15+、Swift 6.2+ 和兼容的 macOS SDK。使用系统自带终端或编辑器启动均可。首次 Swift Release 构建可能较慢。

- 本机默认 `BUDINGX_MACOS_HELPER_TESTS=auto`。先检查 `xcrun --find xctest`。若找不到，再单独用 `swiftc -typecheck` 验证能否导入 XCTest。仅当探针明确报告缺少 XCTest 模块时，允许仅装 Command Line Tools 的开发机跳过 Swift 测试。仍编译真实 helper。其他编译故障、测试失败及未执行目标测试均会阻止构建。
- `artifacts/computer-engine-macos/manifest.json` 包含源码指纹、Swift 和 SDK 信息、文件大小、SHA-256 及 `tests.status`。降级产物标为 `skipped-no-xctest`。开发模式仅在源码、工具链、验证状态及二进制完整性均匹配时复用。
- 在完整 Xcode 环境用 `BUDINGX_MACOS_HELPER_TESTS=require npm run build` 严格验证。CI 和发布强制执行目标用例，不复用本地测试缓存，拒绝缺少通过证据的 helper。
- 发布构建在 macOS 上使用 `BUDINGX_REQUIRE_MAC_HELPER=1 node scripts/build-macos-helper.mjs`。脚本运行原生 XCTest，编译另一架构，合并后核对 `arm64` 和 `x86_64` 并记录最终二进制哈希。日常 `npm run dev` 只构建本机版本。
- 临时只开发聊天界面时可以运行 `BUDINGX_SKIP_MACOS_HELPER=1 npm run dev`。本次构建不带 macOS 执行组件，Computer Use 不可用。取消开关后重新构建即可。严格模式拒绝此开关。

## SP012 浏览器回归

在仓库根目录运行下列 PowerShell 命令。真实浏览器验收需要本机已安装 Chrome、Edge 或 Chromium；若安装位置不在标准路径，可设置 `BUDINGX_BROWSER_EXECUTABLE`。测试使用私有临时 profile 和本地 HTTP 页面。

```powershell
npm run build
$env:BUDINGX_BROWSER_E2E = '1'
node --test src/browser/test/e2e/*.test.mjs
```

普通定向回归执行 `node --test src/browser/test/*.test.mjs src/imaging/test/*.test.mjs src/core/test/sp012-tool-image-results.test.mjs`。对台账中已准备的候选版本，从仓库根运行 `npm run publish -- --dry-run --expected-version <候选版本> --tag latest` 执行发布预演。缓存命中率定向回归执行 `node --test src/core/test/sp012-prompt-cache.test.mjs src/core/test/sp012-prefix-stability.test.mjs src/provider/test/sp012-usage-normalize.test.mjs src/tui/test/sp012-footer-cache.test.mjs`。[验收证据](../SP/SP012/e2e-evidence.md) · [缓存对照](../SP/SP012/prompt-cache-hit-rate/STATUS.md#真实端点对照)

## 当前真实命令

Windows 和 macOS 在仓库根目录统一执行 `npm run dev`。先构建当前代码和平台组件，构建成功后自动检查 Langfuse、启动 TUI 并透传 `--` 后的参数。已配置的本机服务离线时会尝试启动。输入 `/exit` 正常退出后可以查看上报批次统计和桌面诊断文件路径。详见 [Langfuse 测试入口](../ops/langfuse/README.md)。

根目录 `npm start` 和 `npm run dev` 通过 `scripts/local-env.mjs` 加载可选的 `.env.e2e.local`。模型配置优先级：命令行参数 > 显式进程环境变量 > 已记住的模型档案 > 开发文件；有有效选择时不从开发文件注入 `BUDINGX_MODEL`、`BUDINGX_BASE_URL` 或 `BUDINGX_API_KEY`，其余开发配置照常加载。选择模型只记录已保存档案 ID，不写回环境密钥。安装后的 `budingx` 不自动读取本地测试文件。预算与请求数只由显式 live e2e 脚本执行。

```powershell
npm ci --ignore-scripts --no-audit --no-fund
npm run dev
npm run skills:check
npm run spec:check
npm test
npm run merge:gate
node scripts/release/pack-smoke.mjs
npm run publish -- --dry-run
```

`npm test` 执行技能维护、规格自洽性、产品构建与回归、模块边界检查、Langfuse、发布和合并脚本测试。单元回归以 `--test-concurrency=4` 限制测试文件并行度：Windows 上 Git/进程类用例在高并行负载下会出现偶发失败（git worktree 创建、后台任务取消、输出截断），限流后连续多轮全绿；本机 12 核时并行度 12，CI Windows 验证作业同样受益。`npm run merge:gate` 为合入 master 前的交叉验证门禁（全量门禁 + outgoing 路径扫描 + 当轮报告审计），流程与自审要求见 [集成门禁](integration-gate.md)。TUI 屏幕类端到端用进程内伪 TTY harness（`src/tui/test/helpers/mount-tty.mjs` + `screen-e2e.test.mjs`，真实 Ink 渲染帧断言，无需真终端/截图），方法论见 [buding-frontend-testing](../skills/buding-frontend-testing/SKILL.md)；真终端 IME/观感/鼠标仍属人工 smoke 清单。

## 源码与构建布局

```text
src/
  core/       # 事件契约、会话与回合状态机、工具回合、输入队列（零 UI、零 IO 副作用）
  provider/   # OpenAI 兼容与 Anthropic Messages 请求、流式解析和错误处理
  storage/    # ~/.budingx 配置与凭据仓库、档案 CRUD、三源合并、配置锁与转录尾行容错
  host/       # 通用宿主契约：协议/服务端、归属视图、进程内/stdio/WS 传输、轻量客户端
  workspace/ exec/ git/ plan/  # 文件权限、命令、工作树、计划
  team/ browser/ computer/     # 团队、浏览器、桌面操作
  imaging/ observability/      # 图片处理与追踪
  tui/        # Ink 对话界面、渲染 reducer、多行编辑器、审批卡、CLI 入口、宿主引擎适配与 serve
```

`npm run build` 先按各模块的 TypeScript 源文件编译（`src/tui/tsconfig.json`，`rootDir=src`、`outDir=src/tui/dist`），再运行 `scripts/build-assets.mjs` 装配平台组件，产物按模块写入 `src/tui/dist/`，产品 bin 为 `dist/tui/cli.js`。源码目录按模块拍平到 `src/<模块>/` 直下。`src/host` 只依赖 core 类型与 Node 内建，禁止 import `src/tui`；宿主引擎实现与 `serve` 入口留在 `src/tui`，由运行时工厂注入。

模块边界由 `scripts/checks/module-boundaries.mjs` 强制：core/provider/storage/host 禁止 import UI/终端库，core 额外禁止 IO 模块与跨模块反向依赖，host 额外禁止 import `tui/provider/workspace/exec/git/plan/observability`；产品运行时依赖逐项核对白名单和根清单中的版本。该检查已并入 `npm test`。

宿主入口的本地验证：`npm run build` 后运行 `npm run test:unit`（含 `sp008-*` 真实子进程用例），或定向 `node --test src/host/test/*.test.mjs src/host/transport/test/*.test.mjs src/tui/test/sp008-*.test.mjs`。手动试用 `budingx serve --transport stdio` / `--transport ws --token <令牌>`，stdout 只写协议帧，诊断在 stderr；协议与限制见 [PRODUCT.md](../PRODUCT.md) §5.9。

## 运行时依赖

产品声明 8 个直接运行依赖。`ink`、`react`、`string-width` 负责渲染，`marked`、`lowlight` 支持 Markdown 和代码高亮，`saxes`、`yauzl` 支持 XML 和压缩包读取，`zod` 支持结构校验。版本以[产品清单](../src/tui/package.json)为准，[模块边界检查](../scripts/checks/module-boundaries.mjs)核对根清单的 `devDependencies`。来源见[第三方声明](../THIRD-PARTY-NOTICES.md)。

## 打包与隔离安装验证

`node scripts/release/pack-smoke.mjs` 在仓库外临时目录真实打包、安装 tarball 并对本地 fixture 发起一次真实 HTTP 流式请求（不上传、不发布）。`npm run publish -- --dry-run` 是完整发布演练，需要台账中存在 prepared 版本条目；0.13.5 已在 npm 公开，仓库台账待同步，详见[回执状态](../release-notes/v0.13.5.md#发布状态)。

## 验证边界

维护检查不证明产品，fixture 不证明真实外部模型，编译不证明安装。真实 Provider 需要经授权的测试配置，不读取旧用户目录。运行时检查见 Node 测试、隔离安装 smoke 与 [SP002 验证报告](../SP/SP002/test-report.md)；测试环境使用临时目录和本地测试端口，只管理自己创建的资源。

CI 发布成功后下载 report.json，执行 `npm run release:sync -- --receipt <path>` 核对 npm integrity 并同步台账，审阅提交后再准备下一迭代版本。该命令不需要发布 token，不自动写 Git。

构建到 npm 的逐轮清单、隔离安装复验与失败恢复统一维护在 [发布操作手册](github-actions-npm.md)，Agent 执行使用 [buding-npm-release](../skills/buding-npm-release/SKILL.md)。

## 显式 opt-in 的真实模型 e2e

0.9.2 的长页子代理验收使用 `node --env-file=.env.e2e.local scripts/testing/sp009-live-subagent.mjs`。命令须在授权的隔离模型与费用范围内运行，执行 3 次任务、最多 6 个实际请求，回执落在忽略的 `artifacts/SP009-0.9.2/`。

先构建，再将 scripts/testing/e2e.env.example 复制到仓库根目录 .env.e2e.local；填写 Base URL、模型、Key、允许的美元预算、请求/输出上限和工具能力。只提交空模板，真实本地文件被 Git 忽略。npm test 不读取该文件，也不会自动调用真实服务。

用户授权测试费用后，运行 node scripts/testing/live-provider.mjs。脚本执行流式 UI、工具审批回合（支持 tools 时）、用户取消入口及无效 Key 错误；只使用临时存储及自有 echo 测试桩，不读取旧客户端数据。请求计数和脱敏回执保存在忽略的 artifacts/SP002-e2e/。

失败后可用 --resume --only-tools 只续测工具项并累计既有请求数；只有取得用户新授权，才用 --request-cap NUMBER 覆盖原请求上限。预算字段记录用户授权，不代替供应商计费限额；实际费用需用户核对账单。该脚本不证明系统终端 IME 或鼠标体验。
