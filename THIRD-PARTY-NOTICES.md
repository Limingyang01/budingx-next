# 第三方开发资产声明

## 0.13.6 记忆与会话

本轮适配 Pi Coding Agent 1.12.0（MIT，Copyright (c) 2026 Earendil Inc.）的会话路径投影、分支摘要与压缩算法，以及 pi-memory 0.4.2（MIT，Copyright (c) 2026 Jay Zeng）的日期、清单、分区裁剪与快照机制。两部分保留原 MIT 许可。来源和许可随产品包写入 `dist/memory/THIRD-PARTY-NOTICES.md`。[完整许可与适配记录](src/core/memory-notices.md) · [源码核查台账](docs/requirements/memory-engineering-optimization/README.md#源码复用台账2026-12-31)

## 0.13.6 DeepSeek Harness Computer Use

另直接复用官方 `dsh-v0.4.0-rc.2` 的窗口截图坐标映射源码（MIT，Copyright (c) 2026 DeepSeek）。按本仓已校验的平面参数、错误码和类型适配，随包提供 `dist/computer/dsh/coordinates.js` 与原 MIT 许可。来源提交、原文件摘要及改动见[来源台账](src/computer/dsh/PROVENANCE.md)。不引入 Harness 包、命令、服务或新的运行时依赖。

直接复用官方 `@deepseek-ai/dsh-cua@0.4.0-rc.1` 的独立对象 API 与协议校验模块（MIT，Copyright (c) 2026 DeepSeek）。原文件、[完整许可](src/computer/dsh/LICENSE)及[版本、校验值与处理决定](src/computer/dsh/PROVENANCE.md)一起分发到 `dist/computer/dsh/`，不改按 MITNC-1.0 授权。所需运行时依赖 `zod@4.6.6`（MIT，Copyright Colin McDonnell）经 npm 加载，许可随依赖分发。未复制上游权限、桌面客户端、Agent、任意代码执行器或 SDK 配置。

## 0.13.5 浏览器 XLSX 校验

通过 npm 依赖加载 [yauzl 3.4.0](https://github.com/thejoshwolfe/yauzl)（MIT，按条目读取 ZIP）和 [saxes 6.0.0](https://github.com/lddubeau/saxes)（ISC，流式解析 XML）。分别引入 pend 1.2.0 与 xmlchars 2.2.0（MIT）。构建使用 @types/yauzl 2.10.3（MIT）。版本及完整性见根锁文件，原许可证随依赖分发。未复制库源码或迁移旧项目实现。

## 0.13.5 macOS 执行层源码

- [openclaw/Peekaboo](https://github.com/openclaw/Peekaboo)，commit `67080734f7e5b18527092e284fcdb2f8b013c0dd`（v4.9.12），MIT，Copyright (c) 2025 Peter Steinberger：复制其 `PeekabooFoundation`、`PeekabooProtocols`、`PeekabooAutomationKit` 的生产源码并由本仓私有 helper 使用；不引入上游 App、CLI、AgentRuntime、Provider、Browser、daemon/Bridge、更新器或预编译二进制。上游许可保留在 [src/computer/macos/engine/LICENSE](src/computer/macos/engine/LICENSE)，裁剪与修改见 [PROVENANCE.md](src/computer/macos/engine/PROVENANCE.md)、逐文件来源见 [sources.json](src/computer/macos/engine/sources.json)。
- [openclaw/AXorcist](https://github.com/openclaw/AXorcist)，commit `192906f44700948e29c3568d32c685c19516d190`，MIT，Copyright (c) 2025 Peter Steinberger：源码快照位于 `src/computer/macos/engine/Dependencies/AXorcist/`，保留许可证。
- [apple/swift-algorithms](https://github.com/apple/swift-algorithms) 1.2.1、[apple/swift-log](https://github.com/apple/swift-log) 1.17.2，Apache-2.0：源码快照位于 `src/computer/macos/engine/Dependencies/`，保留各自许可证；`RandomSample.swift` 因依赖 swift-numerics 且未被使用而省略。
- 上述源码由本仓在 macOS CI 用 SwiftPM 编译为私有 helper；用户机器不需要 Swift 工具链，不连接上游服务。副本不读写 `~/.peekaboo` 或上游应用支持目录。

## 0.13.4 内置 Windows 引擎

[本仓维护的源码](src/computer/engine/PROVENANCE.md)源于 [dsh-computer-use-win v0.6.11](https://github.com/Yu-tao-Li/dsh-computer-use-win/tree/b734dfe51bead37d732823995e0b64b11aa7925e)，MIT，Copyright (c) 2026 Yu-tao-Li、Copyright (c) 2026 cgissing。保留[原许可](src/computer/engine/LICENSE)、[衍生说明](src/computer/engine/THIRD_PARTY.md)及[原始文件清单](src/computer/engine/sources.json)。Mozilla Public Suffix List 保留源码与 [MPL-2.0](src/computer/engine/MPL-2.0.txt)。上述声明随制品的 dist/computer/engine/ 分发。原生组件由本仓构建，未引入上游 DLL 或可选模型权重。

## 0.13.2 Windows 执行层复用（显式回退）

- [CursorTouch/Windows-MCP](https://github.com/CursorTouch/Windows-MCP/tree/v0.9.1)：固定 PyPI `windows-mcp==0.9.1`，Git tag `v0.9.1` 对应 `56c1a83e436abb7dd5c017d8b013c20dc8a6f3d3`，MIT，Copyright (c) 2025 JEOMON GEORGE。通过 MCP 调用其截图、UIA、键鼠及输入核验；Budingx 独立实现 scope middleware，不复制旧参考产品代码。上游许可原文随 `src/computer/helper/WINDOWS-MCP-LICENSE.md` 打包。
- [Astral uv](https://github.com/astral-sh/uv/tree/0.9.18)：固定 0.9.18，MIT/Apache-2.0 双许可。仅在选择旧 Windows-MCP 回退且需要供给时，从官方 GitHub Release 或固定官方 PyPI wheel 下载校验，在用户私有运行时目录使用；不随 npm 包嵌入二进制。Python 3.14 受管运行时及各依赖保留各自安装包内许可。主程序不因接入而取得额外用户数据或用户应用授权。
- Windows-MCP 的 Python、传递依赖及运行时资源为显式首次准备的依赖，非原本 Node 零额外运行时方案；实际制品、版本及测试证据见 [0.13.2 状态](SP/SP013/desktop-reliability/STATUS.md)。

目前没有迁入旧 Agent 产品代码。下列声明用于本次开发资产迁移，不代表整个项目已经完成许可审计，也不授予旧项目主体代码的新许可。

| 组件 | 来源与版本 | 许可 | 使用范围 |
| --- | --- | --- | --- |
| Superpowers 开发技能 | [obra/superpowers](https://github.com/obra/superpowers)，7.0.0，revision `bb92a77741419a4ab5f06e711a283343f1ada0c3` | MIT；[原许可证](skills/superpowers/LICENSE) | `skills/superpowers/`，原文、辅助脚本与示例完整保留 |
| react-ink 开发技能 | [dhruvjainin/absolute](https://github.com/dhruvjainin/absolute)（原 AbsolutelySkilled/AbsolutelySkilled），revision `1c8c79ae7d24df8779cb7847e676a3ab73bd400b` | MIT；[原许可证](skills/react-ink/LICENSE) | `skills/react-ink/`，SKILL.md、references 与 sources.yaml 原文保留 |
| tui-design 开发技能 | [gfargo/tui-design-skill](https://github.com/gfargo/tui-design-skill)，revision `74e095c177a387c61d368478074a1a94937d3aa1`；经 [podo/design-agent-skills](https://github.com/podo/design-agent-skills) 的 `tui-design-skill` 指针发现 | MIT；[原许可证](skills/tui-design/LICENSE) | `skills/tui-design/`，SKILL.md、references 与 agents/openai.yaml 原文保留 |
| yaml | [yaml](https://github.com/eemeli/yaml)，2.8.3 | ISC，随依赖附带许可证 | 仅开发期解析技能 YAML frontmatter，不是产品依赖 |
| lowlight | [wooorm/lowlight](https://github.com/wooorm/lowlight)，3.3.0 | MIT。上游 highlight.js 为 BSD-3-Clause，许可证随依赖分发 | TUI 交互 Diff 解析常用代码语法色，不生成 HTML |
| marked | [markedjs/marked](https://github.com/markedjs/marked)，18.2.1 | MIT，随依赖附带许可证 | SP003 TUI 仅用于解析回答的 Markdown token，终端展示层独立实现 |
| ink | [ink](https://github.com/vadimdemedes/ink)，8.0.0 | MIT，随依赖附带许可证 | SP002 起仅用于终端渲染层（对话界面、`<Static>` 历史落盘、输入区与审批卡） |
| react | [react](https://github.com/facebook/react)，19.3.1 | MIT，随依赖附带许可证 | SP002 起仅作为 ink 的运行时 UI 引擎；不进入 Core/Provider/Storage |
| string-width | [string-width](https://github.com/sindresorhus/string-width)，9.0.0 | MIT，随依赖附带许可证 | SP002 起用于输入编辑器与渲染折行的显示宽度计算（显式依赖，不依赖 ink 的传递树） |

SP002 的 ink 直接依赖树（chalk、wrap-ansi、ansi-styles、yoga-layout、react-reconciler、code-excerpt、terminal-size 等）经 [O8 调研](SP/SP002/attachments/o8-research-ink.md) 逐项核对为 MIT/ISC/CC0；ink 8.0.0、react 19.3.1、string-width 9.0.0 已按版本钉扎，升级需走独立变更与回归。第三方代码只按其公开 API 调用，未复制其源码，也未把其内部类型传播到本仓 Core 边界之外。

Superpowers 文件校验信息保留在 [UPSTREAM.json](skills/superpowers/UPSTREAM.json)，本次迁移另见 [manifest](docs/migration/migration-manifest.json)。这些 MIT 资产不等同于 Anthropic 的 Claude Code 产品源码。

react-ink 与 tui-design 是 2026-11-17 应用户要求安装的开发助手技能快照，逐文件校验 git blob SHA-1 后落盘，SHA-256 清单见 [react-ink/UPSTREAM.json](skills/react-ink/UPSTREAM.json) 与 [tui-design/UPSTREAM.json](skills/tui-design/UPSTREAM.json)。react-ink 的原入口 `absolutelyskilled/react-ink` 与 `AbsolutelySkilled/AbsolutelySkilled` 均已失效（仓库改名且技能在 2026-06-05 清理提交中删除），快照固定到删除前最后内容提交；tui-design 在 podo 目录中名为 `tui-design-skill`，是指向 gfargo 上游的 catalogue stub，本项目按上游真实名称 `tui-design` 安装。两者仅迁入技能正文与许可，未迁入上游 README、evals、示例或插件市场配置；正文中的自动安装、伴随技能推广与回复样式建议不构成额外授权，也不代表新产品实现了 Skill runtime。

四个 `buding-*` 协作流程和技能发现维护工具来源于用户授权迁移的项目开发资产，并已适配新仓的空项目状态；来源记录不作为旧仓整体许可声明。项目整体许可证、未来产品源码和后续迁入模块的权利边界仍需分别确认，不能把插件 MIT 或这些第三方开发技能的 MIT 套用到全部产品。

用户已确认自有新增产品代码采用 [MIT](LICENSE)，src/tui 独立编写；这不授予旧 Agent 代码的新权利。开发编译使用 TypeScript 5.9.3（Apache-2.0）、@types/node 22.20.5（MIT）与 @types/react 19.3.0（MIT），许可随开发依赖保留，不随 TUI 运行包分发。SP002 起产品运行包新增 ink/react/string-width 三个 MIT 运行时依赖，仅限渲染层，已登记于上表。
