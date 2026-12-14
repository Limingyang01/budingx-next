# SP013 内置 Windows 引擎移植验证

2026-12-14 · 0.13.4 候选 · 起点 b857280 · [计划](design/plan.zh.md) · [引擎来源](../../../src/computer/engine/PROVENANCE.md)

后续的窗口隔离、恢复与停止机制见 [T02–T05 安全报告](security-report.md)。以下记录只代表 GI 移植时的基线。

**GI 本地通过。** 默认后端直接启动安装目录下的 dist/computer/engine/mcp/server.mjs。Windows 已能从本仓构建、修复并安装执行引擎。未触发 GitHub Actions 或 npm 发布，未合入 master。GI 不代表 G0、G1、G2 达标。

## 本次改动与自审

- I01 以 v0.6.11 的 b734dfe51bead37d732823995e0b64b11aa7925e 为来源。通过 Git 树逐文件比对 30 个原始 blob。取用桌面 MCP 静态依赖、UIA、PowerShell 和 C# 源码、构建脚本与原始声明，未导入上游 DLL。原始哈希见 sources.json，后续改动由本仓管理。
- I02 在 Windows 用 Node 编排 Windows PowerShell 5.1 和 .NET Framework，从源码产生 native、ocr、clipboard、takeover 四个 DLL。编译后逐个加载校验。发布链新增 Windows 构建任务，Linux 校验源输入指纹和二进制摘要再打包。非 Windows 开发构建可不含 DLL，发布检查要求完整资源。原生制品仅生成在忽略目录。
- I03 移除根开发依赖、TUI 运行依赖和锁文件条目。保留原有权限面板、应用授权、窗口身份复核、回合、操作锁、覆盖层、审计和停止入口。wait 保留宿主权限检查，发给服务时去除窗口字段。launch_app 继续拒绝，避免借现有窗口授权启动其他程序。图片归一化移到 imaging 模块，消除原 computer 对 imaging 的越界导入，未放宽模块门禁。
- I04 本地修复了两个引擎数据目录解析器。初始回归复现 Node 和 PowerShell 首次使用可能选择第三方旧数据目录；现要求宿主传入绝对路径并限定在既有 Budingx 数据目录下。移植后复测及制品复测均通过。未读取或迁移用户历史。
- 产品说明书、TUI README、发行说明、来源声明、SP013 入口同步。默认路径不下载 wincu。显式选择旧 Windows-MCP 后端时仍有该后端自身的外部依赖。DSH 插件、浏览器通道与 Python 视觉解析未接入本地桌面引擎。

## 证据

| 检查 | 结果 |
| --- | --- |
| RED | 原依赖清单和 wait 非法窗口字段 2 项失败；旧数据目录回退和 Linux 缺少原生制品传递 3 项失败。修复后相应测试通过 |
| npm test | 6 组共 2031 项，2029 通过、0 失败、2 跳过（隔离桌面 Esc、特定平台权限）。模块边界通过 |
| 移除本机旧 npm 包后重建并定向回归 | 175 项，174 通过、0 失败、1 跳过（隔离桌面 Esc）。覆盖 Computer、图片降级、TUI 清单、连接器、发布和工作流 |
| 原生完整性 | 4 个组件编译与 -Check 通过。对临时副本 OCR DLL 追加测试字节，-Check 退出 1 并报告 OCR 摘要错误 |
| 独立构建 | Windows、Node 22.22.0、npm 10.9.4，在含中文与空格的临时目录复制本仓源码，不含 node_modules、dist 或旧 DLL。npm ci --offline --ignore-scripts 使用其余依赖缓存，确认无官方包，npm run build 成功。发现并修正旧 helper 递归复制在该路径下的崩溃 |
| 制品 | npm pack 生成 283 个文件，其中引擎 38 个。白名单、许可与凭据扫描通过。最终本机样本 SHA-1 为 d5ff27953a15347c706590437f654b2b1d664c30，仅对应本次编译 |
| 仓库外安装 | 独立空目录先写 private 清单，显式指定 --prefix，再用 npm install --offline --ignore-scripts 安装 tgz。CLI 返回 0.13.4。无官方包。安装版数据隔离与 26 项服务目录检查 3/3 通过，宿主仍筛选 23 项 |
| 安装版 Windows E2E | 将现有 wincu-backend.test.mjs 的导入重定向至已安装制品，授权专用合成窗，依次完成选择、激活、窗口截图、OCR 读取、元素 ID 点击与中英文准确写入，1/1 通过。未操作真实业务应用 |

本次使用 npm 离线模式验证包依赖独立性，未在操作系统层断网或抓包。未实跑 Linux 发布任务、付费模型、完整多屏、未知结果恢复、所有工具逐项终态和急停专项。旧路径已有安全差异仍见[审查报告](../runtime-provisioning-ux/computer-use-audit.md)。上游允许的 desktop scope、遮挡降级、敏感控件复核及重放保护需要 T02–T05 单独验收。

## 维护入口

1. Windows 上执行 `npm run build`。引擎服务见 src/computer/engine/mcp/server.mjs，UIA 与 OCR 源码见 scripts/windows-uia.ps1（相对引擎目录），剪贴板和接管见相邻 C#。构建编排见仓库根 scripts/build-computer-engine.mjs。
2. 运行 `node --test src/tui/test/engine-package.test.mjs src/tui/test/computer-wincu.test.mjs scripts/release/computer-assets.test.mjs scripts/release/workflow.test.mjs`。新增运行文件同步 scripts/computer-engine-files.mjs，原始来源清单不作为当前文件摘要。
3. 隔离交互桌面设置 BUDINGX_COMPUTER_E2E=1，执行 `node --test src/computer/test/e2e/wincu-backend.test.mjs`。该用例会操控合成窗口，不能在用户正在输入时运行。
4. 打包与安装用独立目录及显式前缀。验证运行路径、无官方包、四个 DLL、测试结果与失败回执。发布仍走人工触发的既有机制。
