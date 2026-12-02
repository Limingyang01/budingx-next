# SP012 验收与自审 · 0.12.0

日期 2026-12-02。功能分支 `feature/SP012/browser-operations`。本轮用户指定合入 master 与正式 npm 发布由维护者处理。

| 范围 | 检查与结果 |
| --- | --- |
| BS-01～08 | 临时用户目录下启动真实 Chrome，验证两个 owner、多页、容量、超时、断连、关闭、空闲与切档回收。真实 Session 和斜杠命令分别覆盖三档模式，非全自动提示、无二次审批及无浏览器副作用均有断言。 |
| BS-09 | Ink 渲染回归先观察到重复“权限模式：全自动”和下边线灰色 ANSI 90，再验证成功切档无额外提示，顶部及底部两条横线均为 RGB(175,135,255)。验证终端尺寸变化后状态栏仍可见。 |
| PA-01～11 | Chrome/Edge 实际定位、动作可执行性、替换与焦点变化、单次提交、弹窗、多页、键盘、悬停、按页诊断。真实重定向到未批准 origin 时目标服务请求数为零。临时 Web 功能从旧版修改、启动、操作到 DOM/服务端交叉断言，WebFetch 对照只取得静态外壳。 |
| BA-01～06 | 实际截图与模型图的来源哈希可关联；真实浏览器上传以服务端收件哈希核对；受控下载覆盖超限、取消、超时、污染文件名、类型和临时文件清理。回收分别核验过期、活动及其他 owner 的证据。 |
| TI-01～07 | Core 和两个 Provider 的请求形状、工具批次、输入脱敏、历史恢复与媒体预算。一次真实视觉模型调用成功识别截图像素中的随机标记；实际账单未查询。 |
| TM-01/02 | 跨工作区、临时用户级团队库，真实 Session + 脚本化 Provider 调用 Team 工具，复用后团队数不变、成员仍从登记的项目读文件。强匹配、弱/歧义匹配、其他会话占用和关闭队伍分别验证。外部模型样本的范围单独登记。 |
| TM-03/04 | 临时 Git 仓库和 TUI 键盘操作覆盖确认/取消、不可交互、长路径预览、工作树存在未提交改动、文件变化、同名路径替换、跨团队保护、共享审查工作树及失败后继续。普通成员分支保留。 |

完整命令、真实模型与 Langfuse trace ID 见[端到端证据](e2e-evidence.md)。引擎对照使用同一台机器和同一浏览器，另见[四组行为比较](engine-comparison.md)。

## 自审核对

- 宿主的 `full_access` 是浏览器入口条件；工具执行、直接命令和排队派发各自核对此约束。首次模型授权需真实用户来源，陈旧对象与结果未知不会建立持续授权。
- 团队发现从用户级注册表读取，工作树回收依据团队记录和 Git 真实登记。预览后重新核对内容与归属；模型不会自动删除团队。只用临时目录做删除验收。
- 本机系统临时目录位于另一个 Git 工作树内。最终仓库回归与制品预演使用仓库外、非 Git 的临时目录，保留所有原有非 Git fixture 断言。
- 当前浏览器下载限同源 HTTP(S) 且不带浏览器 Cookie。网络拦截、支持的交互面和图片大小边界见[产品说明](../../PRODUCT.md)。其他宿主平台的真实浏览器操作仍待对应平台验收。

## 版本与集成

产品与台账已准备 0.12.0。发布预演验证锁定依赖、测试、打包、临时安装与 CLI 回环 smoke，正式发布单独触发。当前验收覆盖 Windows，本次用户范围为功能分支提交和远端推送。


## 已知验证边界

真实模型自然语言团队复用已通过。在一个完整外部模型回合中，模型先查目录，再绑定原团队。Langfuse 的 Team.use 输出和宿主最终 activeTeamId 一致，前后持久化团队 ID 清单相同。此回执覆盖一个模型、一个明确的用途匹配场景；歧义候选等分支由 6 项定向回归覆盖。详见[端到端证据](e2e-evidence.md#真实模型自主复用已有团队--pass)。


## 联合端到端回归

在最终功能源码上构建后，启用 `BUDINGX_BROWSER_E2E=1`、本机 Langfuse 及 `BUDINGX_LANGFUSE_CAPTURE_CONTENT=0`，并运行 `node --test --test-concurrency=2 src/browser/test/e2e/*.test.mjs src/team/test/team-delete.test.mjs src/tui/test/team-discovery.test.mjs src/tui/test/sp011-team-command.test.mjs src/tui/test/sp011-team-screen.test.mjs`。共 51/51 通过，0 跳过，用时约 60 秒。该组合包含父测试与子测试，使用脚本化 Provider 检查工具结果；实际外部视觉模型及自然语言团队样本另见分项记录。


## 最终制品预演回执

产品源码提交 `590d67f394fc7ad34ecf08e1dd32d4222d286703`。以 `npm run publish -- --dry-run --expected-version 0.12.0 --tag latest` 执行完整测试、打包、隔离安装与模型回环 CLI smoke。最终本地报告为 `artifacts/release/0.12.0-1796205488766/report.json`，状态 `dry-run-complete`，制品含 221 个文件。安装后 CLI 报告版本 0.12.0，回环请求 1 次。压缩包 SHA-512 为 `sha512-opJFJGZjPLpMoWk6gB/A/ZOQILOAOWpVG2L9VxtlYASpR+cvqMeFpTmdxQmebHWkXSxBXW5cNwhPcJIWsQBB/g==`。

全量 npm test 各组依次通过 10、11、1649、82、67、10 项，总计 1829 项通过、0 失败、1 项跳过。跳过项为 Windows 上不适用的 POSIX 临时文件权限用例。版本一致性检查 7/7，规格检查与 Git 差异格式检查均通过。制品预演没有上传 npm。
