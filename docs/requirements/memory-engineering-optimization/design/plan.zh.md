# 记忆系统工程优化基础闭环实施计划

> 对应设计：`design.zh.md` v1.0
> 分支：`feature/SP013/0.13.6-memory-optimization`
> 目标：实现 MEM-01 至 MEM-12，提交并推送功能分支，不合入目标分支

## T1 存储身份与并发写保护

- AC：MEM-01、MEM-02、MEM-03、MEM-04、MEM-08
- 文件：`src/storage/project-memory.ts`、`src/storage/memory-lock.ts`、`src/storage/test/project-memory.test.mjs`、新增跨进程 fixture
- Consumes：现有 `ProjectMemory`、`private-file.ts`、`atomic.ts`
- Produces：平台语义项目 key、记忆文件锁、更新/恢复/搜索 API、兼容旧 Markdown 的新字段
- 验证：定向 storage tests、并发子进程测试、损坏和凭据负向用例

## T2 Core 工具契约与 TUI memory adapter

- AC：MEM-07、MEM-08、MEM-09、MEM-10
- 文件：`src/tui/memory-tools.ts`、`src/core/tools.ts` 如需最小类型扩展、`src/tui/runtime.ts`、`src/tui/test/memory-tools.test.mjs`
- Consumes：`ToolHandler`、`PermissionPolicy`、`ProjectMemory`
- Produces：七个 memory tools、bounded result、强制审批、coordinatorOnly 隔离
- 验证：工具 schema、真实 dispatch、审批和子代理工具表测试

## T3 请求上下文接入

- AC：MEM-05、MEM-06、MEM-12
- 文件：`src/tui/runtime.ts`、`src/core/session.ts` 仅在需要新增端口时修改、`src/tui/test/memory-context.test.mjs`、`src/core/test/memory-request.e2e.test.mjs`
- Consumes：`resolveSystemContext`、系统 context cache、Provider fixture
- Produces：项目/会话记忆快照、hash 稳定前缀、记忆读取失败降级和诊断
- 验证：真实 Provider body 断言、连续请求字节稳定和读取失败回合继续

## T4 移除旧命令与文档同步

- AC：MEM-11
- 文件：`src/tui/commands.ts`、`src/tui/commands/builtin-permission.ts`、`src/tui/commands/types.ts`、`src/tui/app.tsx`、`src/tui/render/completion.ts`、`PRODUCT.md`、相关命令测试
- Consumes：现有 command registry、help、completion 和产品说明
- Produces：无 `/memory` 用户入口，旧文件仍由 storage 读取
- 验证：命令注册、帮助、补全、产品文档和 storage 迁移回归

## T5 回归与交付

- 先执行 T1 至 T4 定向测试，再执行 `npm run build`、`npm run test:unit` 和适用的 `npm run merge:gate` 检查
- 记录 baseline 的两个临时 Git 集成失败以及重跑结果，不能把首次全量失败改写为 PASS
- 检查 `git diff --check`、模块边界、依赖变化、制品内容和本轮 scoped diff
- 创建中文提交并推送 `feature/SP013/0.13.6-memory-optimization`
- 交付记录写明测试数量、失败和重跑结果、远端 SHA、未实现的总需求后续条目和未验证项
