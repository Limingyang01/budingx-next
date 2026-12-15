# Computer Use 工具化暴露测试记录

2026-12-15 · SP013 · 分支 `feature/SP013/0.13.4-provisioning-hotfix` · [需求](requirements.md) · [设计](design/design.zh.md) · [状态](STATUS.md)

## AC → 证据

| AC | 结论 | 用例 / 证据 |
| --- | --- | --- |
| AC-CT-01 普通请求工具可见 | PASS（fixture/Core） | `src/core/test/sp013-computer-continuation.test.mjs` 普通聊天工具列表含 `Computer` 与 `Read`；`sp013-computer-task.test.mjs` 在能力关闭/开启/不支持时均暴露已注册 Computer 工具；`sp0133-preparing-state.test.mjs` 就绪且已授权应用时准备并加入 `windows_computer_use_snapshot` |
| AC-CT-02 模型自主决策 | PASS（fixture/Core） | `sp013-computer-continuation.test.mjs` 文本分类不再进入独立 Computer 模式、`{computerTask:true}` 不再改变历史/工具；`src/core/session.ts` 不再从 `submit`/`startTurn` 调用 `requestsDesktop` 自动路由 |
| AC-CT-03 普通历史上下文连续 | PASS（fixture/Core） | `sp013-computer-continuation.test.mjs` 桌面工具调用/结果与下一轮“再发一条，主要介绍一下你自己的”请求同处普通历史；`sp013-computer-task.test.mjs` 工具调用与最终答复进入 `publicHistory`/转录 |
| AC-CT-04 权限与安全 | PASS（定向回归） | `native-recovery.test.mjs` 30 项；`desktop-policy.test.mjs`；`application-permissions.test.mjs`；`windows-mcp.test.mjs`；`permissions-panel.test.mjs`；普通 `computerTask:false` 允许执行但权限/授权/目标/停止校验仍拒绝非法情形 |
| AC-CT-05 工具描述 | PASS（fixture/Core） | `native-recovery.test.mjs` 检查 `Computer`/snapshot/screenshot/click/type_text 描述含完全权限、`/computer-permissions`、观察、结果未确认与 Esc/停止；`windows-mcp.ts` 更新描述 |
| AC-CT-06 兼容 | PASS（本地单测） | `/computer` 命令仍可返回 prompt 并受权限/开关检查；`commands`/Core 相关回归随 `npm test` 通过；`/computer resolve/stop/revoke` 行为保留 |
| AC-CT-07 追踪边界 | PASS（fixture/Core） | `sp0134-image-fallback.test.mjs` 桌面工具 span 仍仅元数据、工具输出正文不进入 trace；普通会话追踪遵循既有设置；`npm test` 中 Langfuse 82 项通过 |

## 实际命令与结果

- cwd：`D:\extra_project\budingx-next`
- `npm run build`：通过；TypeScript 编译及 `native`/`ocr`/`clipboard`/`takeover` 原生组件构建/完整性校验通过。
- `node --test src/computer/test/native-recovery.test.mjs`：30 项，30 通过、0 失败。
- 定向 Core/TUI/Computer 回归（`sp013-computer-continuation`、`sp013-computer-task`、`sp0133-preparing-state`、`desktop-readback`、`sp0134-image-fallback`、`runtime`、`native-recovery`、`desktop-policy`、`application-permissions`、`windows-mcp`、`permissions-panel`）：112 项，112 通过、0 失败（随后新增描述回归后 native-recovery 为 30 项通过）。
- `npm run test:unit`：1873 项，1871 通过、0 失败、2 跳过。跳过项为隔离桌面覆盖层/Esc 与平台相关原子写权限用例。
- `npm test`：技能 10、规范 11、产品单测 1873（1871 通过、2 跳过）、Langfuse 82、发布 69、合并工具 10；合计 2055 项，2053 通过、0 失败、2 跳过。
- `node --test src/computer/test/e2e/cli-computer.test.mjs`：2 项，1 通过、1 按平台条件跳过；`/computer` 命令 prompt 兼容断言保持通过。

## 未验证 / 后续

- 真实模型选择和连续调用 Computer Use；真实 Windows 应用操作与物理窗口前台行为由维护者在 0.13.4 分支验收。
- `/computer` CLI 兼容 e2e 已运行（平台条件项跳过）。

## 2026-12-15 分支复审修复验证

- RED → GREEN：隐藏的 Team 工具在桌面准备后重新出现、跨回合沿用已失效原生工具、发现期间撤权、普通聊天重复连接。见 sp0133-preparing-state 与 native-recovery。
- 仓库根目录 npm test 通过（首次检查发现旧意图文件的历史链接失效，修复引用后重跑）。技能 10、规格 11、产品 1876、Langfuse 82、发布 69、合并工具 10，共 2058 项，2056 通过、0 失败、2 跳过（隔离 Windows 桌面急停、平台原子写权限）。构建与模块边界通过。
- CLI /computer scoped prompt 定向测试 1/1 通过。额外 Node 模拟 Provider 两轮验证通过，动态工具首次成功执行并返回回执，撤权后重复请求旧名称未执行，宿主注册表保持不变。
- UNVERIFIED：真实模型与实际应用由维护者验收；未量化首请求延迟或 Token 用量。

## 发布结果

已合入 master，并随 0.13.4 发布。见[0.13.4 发布核验](../test-report.md)。
