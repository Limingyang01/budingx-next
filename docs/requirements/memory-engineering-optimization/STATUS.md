# 记忆系统工程优化状态

| 项 | 值 |
|---|---|
| 迭代 | SP013 · 0.13.6 |
| 分支 | `feature/SP013/0.13.6-memory-optimization` |
| worktree | `D:\extra_project\budingx-next\.worktrees\0.13.6-memory-optimization` |
| 基线 | `7f26fba3bf68fa943797f8be70d347c000e553ae` |
| 生命周期 | DELIVERED_TO_FEATURE_BRANCH |
| 范围 | 记忆基础闭环，MEM-01 至 MEM-12 |
| 合并 | 用户明确要求不合入，仅提交并推送功能分支 |
| 本轮提交 | `866b49a01b76e5a4ba8e22f3cd80a0690dd1e1b0` |

## 授权来源

- 用户要求从当前 0.13.6 功能分支创建独立 worktree 开发，保护当前未提交内容。
- 用户要求先提交并推送记忆需求文档，再按 SDD 开发。
- 用户明确要求开发后提交到功能分支并推送远端，不合入。

## 基线验证

- `npm ci --ignore-scripts --no-audit --no-fund` 已完成。
- `npm test` 首次运行记录 2375 tests、2368 pass、5 skipped、2 fail。
- 两个失败出现在团队集成临时 Git 提交步骤，单独运行 `node --test src/team/test/team-integration.test.mjs` 后 11/11 通过。
- 现有 project-memory PM-01 至 PM-08 在全量测试中通过。

## 阶段记录

- 需求审核 ✅
- Graphify 源码定位 ✅
- 设计文档 ✅
- 实施计划 ✅
- 实现 ✅
- 定向测试 ✅
- 全量验证 ⚠️（1 个 Windows PowerShell AuthorizationManager 环境失败）
- 提交 ✅
- 推送 ✅

## 实现内容

- `projectKeyOf()` 按文件系统语义处理大小写和 realpath。
- `MemoryFileLock` 使用私有 O_EXCL 锁，保护项目/会话记忆的读改写操作。
- `ProjectMemory` 增加关键词检索、更新、可恢复删除、恢复归档和更新时间元数据。
- runtime 将项目/会话记忆作为带 `trust="untrusted"` 边界的 system context 注入，连续请求保持稳定快照。
- 新增 `memory_read`、`memory_search`、`memory_write`、`memory_update`、`memory_forget`、`memory_restore` 和 `memory_status`。
- 移除 `/memory` 的帮助、补全、注册、处理器和产品当前命令说明，旧文件继续作为迁移来源。

## 验证结果

- `npm run build` PASS。
- `npm run test:checks` PASS。
- 记忆、命令、runtime 及会话恢复定向回归 66/66 PASS。
- 完整 TUI 命令回归 329/329 PASS。
- `npm run test:unit` 2377 tests，2371 PASS，5 SKIP，1 FAIL。
- 唯一失败为 `src/tui/test/engine-package.test.mjs` 的 Windows PowerShell `AuthorizationManager` 阻断，发生在 native helper 私有数据根验证，和本轮记忆改动无关。

远端分支 `origin/feature/SP013/0.13.6-memory-optimization` 已核对到 `eca3678f153c2e54f2c6c587934eac50297e162d`。本轮没有合入任何目标分支。
