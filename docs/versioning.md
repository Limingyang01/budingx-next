# 产品版本与 SP 管理

用户已确认：每个迭代交付更新产品版本。采用 SemVer，产品版本与 SP 编号分别管理，不修改已发布版本、不以目录创建触发发包。

复用入口：[buding-version-prepare](../skills/buding-version-prepare/SKILL.md)，用于版本升级、文档同步、预演及维护者手动发布交接，不自动触发 npm 发布。

- 首个启动版本为 0.1.0（bootstrap），只含 OpenAI 兼容流式聊天 TUI，不表示任何 SP 已验收。
- 每个新 SP 完成并交付时至少增加 minor，本仓 SP002 首次产品交付为已发布的 0.2.0；同一 SP 的修复增加 patch。实际版本以发布台账为准，SP 编号与 SemVer 独立。
- 兼容破坏增加 major（在 0.x 开发阶段也可按 minor 体现，必须显式记录迁移）；1.0.0 仅可在 SP016 完整替代验收达标时准备，仍须有实际验收证据。
- prepare 只准备版本、台账和发行说明，不提交、不打 tag、不上传。发布命令不自行 bump，版本重复拒绝，预发布用明确 tag。
- 同一 SP 可多次发布，SP 状态、产品版本、发布状态分开记录；发布失败不把已占用版本重新使用。
- src/tui/package.json 的 version 是产品版本源；release-ledger.json 记录迭代及发布状态（prepared、published、superseded）；release-notes/v<version>.md 记录用户变化、限制和验收。根维护包版本不是产品版本。

未来暂缓各端（Desktop/VSIX 等，r6）恢复加入时，从已准备 release manifest 同步公共兼容版本；各端制品/发布通道和是否交付分别记录，不因 TUI 发包宣称 Desktop/VSIX 已发布。协议/存储 schema 版本独立演进并提供迁移，不能用 npm 版本代替数据版本。

后续 Agent：完成当轮验收后准备新版本，更新 SP 汇总/STATUS 与发行说明；执行用户授权的发布，再保存 registry 版本/integrity/tag 回执。只有已核实结果才记 published，上传状态不确定先查询，不盲重试。

规范依据：[npm SemVer 说明](https://docs.npmjs.com/about-semantic-versioning/)。

准备工具入口为 `npm run version:prepare -- kind --iteration SPnnn`，按已确定的类型与迭代替换参数。新 SP 首次交付使用 minor，同轮修复使用 patch。SP011 终端命令补丁 [0.11.2](../release-notes/v0.11.2.md) 已登记正式回执。准备下一版本前处理任何仍为 prepared 的候选，并确认上一版本的发布回执。命令保留台账未知字段，根维护包版本沿用现有值。

SP012 首次 minor 版本 **0.12.0** 已登记为 `published`。 [0.12.0 发行说明](../release-notes/v0.12.0.md)

## Actions 发布回执

SP009 按用户 2026-11-24 决定以同轮 patch 发布 [0.9.2](../release-notes/v0.9.2.md)，台账已登记为 `published`。

推荐的远端发布入口及首次授信见 [Actions 指南](github-actions-npm.md)。CI 只有 GitHub 内容只读权限，更新的台账作为 artifact 交付。下载正确运行的 report.json，用 `npm run release:sync -- --receipt <path>` 核对公共 npm 版本/integrity 后导入；审阅提交后才能 version:prepare。CI 不为 publish 自动 bump、提交或创建 tag。导入信任维护者选择的 artifact，不是独立 GitHub attestation 验证。

bootstrap 阶段的维护修复使用 `npm run version:prepare -- patch --iteration bootstrap`，例如 0.1.0 → 0.1.1；这不代表新 SP 已开始。正式迭代仍使用已确认的 SP 编号，新 SP 不允许只增加 patch。

SP012 同轮补丁 **0.12.1** 已登记为 `published`。[正式发布回执](../release-notes/v0.12.1.md#正式发布回执)

SP012 同轮补丁 **0.12.2** 已登记为 `published`。[正式发布回执](../release-notes/v0.12.2.md#正式发布回执)

**0.12.3** 已登记为 `published`，此前 npm `latest` 指向 0.12.3。[正式发布回执](../release-notes/v0.12.3.md#正式发布回执)

**0.13.4（SP013）此前已发布。** Windows 默认使用内置桌面引擎，支持普通会话工具调用、应用授权和按需启动。已核验签名、来源证明及隔离安装。 [发行说明](../release-notes/v0.13.4.md) · [发布运行 #61](https://github.com/Limingyang01/budingx-next/actions/runs/49498815968)

**npm `latest` 为 0.13.5（SP013）**。2026-12-28 发布，公开来源记录对应 `b4074ea`。发布作业结论为失败，官方源已确认版本和完整性摘要，仓库台账仍为 `prepared`。下一步是核对并同步回执。[0.13.5 核对记录](../release-notes/v0.13.5.md#发布状态)
