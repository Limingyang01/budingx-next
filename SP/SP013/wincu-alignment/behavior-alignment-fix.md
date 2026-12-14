# Computer Use 行为对齐修复（wincu 源码移植）

2026-12-14 · SP013 · 0.13.4 功能分支 · 基线 11f1867 · [行为审计](wincu-behavior-audit.md)

按用户要求核对 [dsh-computer-use-win v0.6.11](https://github.com/Yu-tao-Li/dsh-computer-use-win/tree/b734dfe51bead37d732823995e0b64b11aa7925e) 与源码移植后的内置引擎，修正审计中的 P0/P1 实现问题。运行时仍使用本仓移植的源码引擎，不依赖上游仓库或 npm 包。真实模型与操作应用验收由维护者在合入 master 前执行。

## 修复对照

| 审计项 | 修复结果 | 主要位置 |
| --- | --- | --- |
| 01 全局持久化未决锁 | 删除 `DesktopActionState` 标记写入；保留在途任务互斥、进程写锁和同一调用 ID 去重。新会话、新任务、重启以及不同后端不再继承旧记录。 | `src/computer/action-state.ts`、`src/computer/windows-mcp.ts` |
| 02 单次未核验与 014 | 已派发动作返回 `verification: observed/sent/unconfirmed`，不再把 `verified=false`/`unconfirmed`、`moved=false`、`posted=false`、部分按键提升为异常；Core 不再因 014 提前结束回合，模型可继续观察。断线、超时、部分执行返回错误或 unconfirmed，不自动重放。 | `src/computer/windows-mcp.ts`、`src/core/session.ts` |
| 03 错误分类 | 只有实际停止/取消（signal 中止或用户停止）返回 `STOPPED`；引擎的焦点、目标、参数、超时和辅助进程错误分别映射，保留 `NOT_DISPATCHED` 的明确未派发含义。激活不再因旧未决状态返回 010。 | `src/computer/windows-mcp.ts`、`src/computer/errors.ts` |
| 04 人工核对命令 | `/computer resolve` 只返回旧标记已停用的说明，不再加锁、写日志、清空记录或改写旧文件；旧 `unconfirmed.json` 不读取、不删除。 | `src/computer/windows-mcp.ts`、`src/tui/commands.ts` |
| 05 动作摘要去重 | 移除 `nativeIntent` 的相邻动作摘要拦截；保留同一 `callId` 的派发去重。新的调用 ID 可执行独立重复操作，由模型根据观察决定。 | `src/computer/native-policy.ts`、`src/computer/windows-mcp.ts` |
| 06 自建二次核验链 | 移除引擎中的局部 OCR、前后帧 `pasteFrames`、独立模型转录请求和 `readDesktopEdit` 回调；剪贴板粘贴恢复上游 `verified=false` 语义，由模型继续观察。保留原仓可读控件的直接核对，以及原生写入超时禁止降级补写的保护。 | `src/computer/engine/scripts/windows-uia.ps1`、`src/computer/engine/mcp/server.mjs`、`src/core/session.ts`、`src/core/tools.ts` |
| 07 焦点/窗口/几何变化 | 已派发动作后的窗口变化返回动作回执并标注 `selectionRequired`、`focusChanged` 或 `geometryChanged`，不把上一步变成失败；同应用新前台弹窗在 `sent/observed/unconfirmed` 下都要求重新选择；下一步操作仍需新观察。 | `src/computer/windows-mcp.ts` |
| 08 接管和停止边界 | 覆盖层只监听物理 Esc 和停止按钮；不再安装鼠标钩子，也不把普通按键或鼠标移动当作接管/停止。撤权、停止、取消和资源释放保留。 | `src/computer/helper/Overlay.cs`、`src/computer/overlay.ts` |
| 09 状态与追踪分离 | Core 记录桌面工具调用数、错误数、各执行回执计数和停止来源，Langfuse 根观测分别写 `desktopModelOutcome`、`desktopExecutionOutcome`、回执计数和 `desktopStopSource`，仍仅写脱敏元数据；工具错误不再被统一重包装为采集失败。 | `src/core/session.ts`、`src/core/tools.ts`、`src/computer/windows-mcp.ts` |
| 10 测试缺口 | 新增并改写跨会话 A→B→C、同会话新任务/续接、旧残留标记不阻塞且不被删除、未核验回执非错误、无二次读回、弹窗/焦点变化、伪造拒绝、部分按键、重复调用 ID 与独立重复、覆盖层误接管、追踪字段分离等回归。 | `src/computer/test/native-recovery.test.mjs`、`src/computer/test/paste-verification.test.mjs`、`src/computer/test/overlay.test.mjs`、`src/core/test/desktop-readback.test.mjs`、`src/core/test/sp0134-image-fallback.test.mjs` |
| 11–12 路由准确性与真机证据 | 未纳入本次代码修复；自然语言路由评估和原仓/产品同环境真实配对仍待维护者真实模型测试。 | 保持 UNVERIFIED |

## 保留的产品边界

应用授权与完全权限、窗口/进程身份绑定、敏感控件与密码保护、私有数据目录、单窗口独立截图、输入前观察与目标边界、撤权、急停、取消与资源释放保持不变。内置引擎只操作宿主注入的已授权窗口；批次、启动程序和后台派发仍未开放。

## 验证

- `npm run build`：TypeScript 与四个原生组件构建、完整性校验通过。
- 定向回归包含原生宿主、Core 桌面读回/图片降级、引擎源码/脚本解析、覆盖层、旧 Windows-MCP 桥测试：全部通过（仅隔离桌面用例按条件跳过）。
- `npm run test:unit`：1927 项，1925 通过、0 失败、2 跳过。
- `npm test`：全部通过。技能 10、规范 11、产品单测 1927（1925 通过、2 跳过）、Langfuse 82、发布 69、合并工具 10；合计 2109 项，2107 通过、0 失败、2 跳过。跳过项为隔离桌面的原生覆盖层/Esc 用例和平台相关的原子写权限用例。
- 真实模型、真实微信/应用操作、物理多屏和按键释放仍为 UNVERIFIED，待维护者在合入 master 前执行。
