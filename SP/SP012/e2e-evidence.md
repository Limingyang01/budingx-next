# SP012 浏览器与工具图片取证

2026-12-02，Windows。以下回执对应本分支工作区。浏览器、文件、HTTP 请求与子进程实际运行。Coding Agent 的决策由固定测试 Provider 驱动，以便逐次核对工具参数和结果。

## AC-PA-09 修改本地 Web 功能

从仓库根执行 `npm run build`。设置 `BUDINGX_BROWSER_E2E=1` 后运行 `node --test src/browser/test/e2e/coding-flow.test.mjs`。第二次运行设置 `BUDINGX_BROWSER_EXECUTABLE` 指向本机安装的 Edge。每次使用独立临时工作区、产品 home、浏览器 profile 和两个随机端口；测试只为该进程的 WebFetch 开启回环访问。

| 入口与浏览器 | 运行结果 | 实际观察 |
| --- | --- | --- |
| `createAgentRuntime` + Chrome 158.0.8127.38 | 1/1 PASS，0 跳过 | 15 次工具调用，17 次脚本 Provider 请求，站点副作用一次 |
| 同一入口 + Edge 158.0.4370.45 | 1/1 PASS，0 跳过 | 同一源文件修改和页面/服务器断言通过 |

1. 真实 PowerShell 工具执行 `node server.mjs old.port`。原页面实际快照为 `Counter disabled`，不含计数按钮。
2. Agent 调用 Read、Edit，把 `app.js` 的 `const enableCounter = false` 改为 `const enableCounter = true`。源码修改前后 SHA-256 分别为 `e9e334551b23b727e9bf4be2b6cb4b5561c8053a77bd8e1d193d410c1965424a`、`521c1ff7e12a344b5a25ca740360239935d149051ac94bd53ac92ade593fdae8`。
3. PowerShell 工具执行 `node server.mjs new.port`。两个进程均在启动时读取源码，浏览器导航到新地址并等到新按钮可见。
4. 正常 TUI 命令分派接收 `/browser allow`。第二个 Agent 回合经 Browser 点击一次，等待页面出现 `Recorded on server: 1`。独立 HTTP 读取两个进程的 `/api/state`，旧版为 0，新版为 1。审批网关调用数为 0。
5. Agent 经真实 WebFetch 读取新版**同一个页面 URL**，得到 `Static shell`；返回的静态内容不含动态状态。最后读取浏览器版本并关闭会话。复现入口与夹具同在[实战测试](../../src/browser/test/e2e/coding-flow.test.mjs)。

逐步工具回执 ID 为 `old-start`、`old-open`、`old-wait`、`old-dom`、`read`、`edit`、`new-start`、`navigate`、`new-wait`、`click`、`wait-state`、`new-dom`、`static-fetch`、`version`、`close`。旧接口首次执行时在 `old-open` 返回 `BUDINGX_CORE_001`（工具尚未装配），随后通过相同入口复测。

## Core 与 Provider

初始六项测试全部按预期失败，覆盖审批来源、敏感参数与记录隔离、同批调用的图片排序、媒体预算、入口模式拒绝和损坏图片。完整丢失图片块以及工具图片经宿主 history/导出泄露的用例也分别在修复前失败。

`node --test src/core/test/sp012-tool-image-results.test.mjs src/tui/test/sp008-host-engine.test.mjs src/tui/test/sp009-export.test.mjs` 共 21/21 PASS，0 跳过。用例覆盖真实 Session 与审批网关替身、本地 JSONL、事件和观测 payload、恢复后的哈希与降级、兼容的宿主/导出路径。两种实际 Provider 适配器分别向回环 HTTP 服务发送 JSON 请求，接收端核对同批完整的工具结果与图片字节。10 项 SP012 定向用例见[测试源码](../../src/core/test/sp012-tool-image-results.test.mjs)。

## AC-BA-02 外部视觉模型识别真实工具截图

2026-12-02，MiniMax-M3.1-Flash，**PASS**。使用[单请求视觉探针](../../scripts/eval/live-browser-image.mjs)，从仓库根显式执行 `node scripts/eval/live-browser-image.mjs --live`。隔离的本地页面仅显示一次生成的六位数字。真实 Browser 首先截取 PNG，Core 将其作为工具图片放入同一会话的后续请求，OpenAI 兼容适配器向已配置的视觉模型发送一次 HTTP 请求。第一步工具派发由固定脚本触发，真实模型只负责读图。

| 证据 | 实际结果 |
| --- | --- |
| 工具调用与图片一致性 | `synthetic-screenshot`；出站请求中的图片 SHA-256 与截图返回的模型图哈希相同，均为 `9c3825d0dc69c1418a6a1ce7c00729fa7c437f49c3d906ca0aaca0bca514d1db` |
| 像素识别 | 页面随机数字 `513696`。发送前检查所有非图片内容均不含该串。模型文本精确匹配，回合 completed |
| HTTP 与预算 | 1 次 HTTP 200，无重试。请求上限 1，最大输出 128 token，已配置费用上限 5 USD。预算计量回执合计 1,030 token，按保守估算 10 USD/百万 token 为 0.0103 USD。实际供应商账单 UNVERIFIED |
| 外发范围 | 出站夹具在校验原始工具结果与图片哈希后，将工具结果文本替换为合成说明，去掉临时目录、机器路径和回环端口。真实工具调用、消息顺序和像素保持不变 |

这次真实回执验收截图输入通道及该模型的一次辨读。其他模型的识别质量、真实 Anthropic 端点仍为 UNVERIFIED；Anthropic 请求形状和图片字节已有上节的回环断言。

## 进程生命周期与文件证据

Windows 验收机使用 Chrome 158.0.8127.38，构建后设置 `BUDINGX_BROWSER_E2E=1`。以下四个测试文件合计 21 项通过、0 失败、0 跳过（含两个父测试），耗时 16.42 秒。

| 验收层 | 实测结果 |
| --- | --- |
| [宿主与真实浏览器生命周期](../../src/browser/test/e2e/session-lifecycle.test.mjs) | 6/6。两个 owner 获得独立 PID、profile 和页面。跨 owner 操作与超限建会话被拒。验证三种导航、四种等待、就绪超时、取消、空闲回收与主动关闭。等待过程中强制终止隔离浏览器，保护用例先观察到错误码误报，修复后得到 `BROWSER_DISCONNECTED`。重开后页面和授权重新建立，服务端计数保持一次。回收后检查 CDP 报告的进程 PID 均已退出，profile 已删除。TUI runtime 退出全自动档后取消排队点击并清除授权。缺失可执行文件、启动即退出、启动超时和被拒的 WebSocket 握手有独立错误断言。 |
| [真实页面截图与文件传输](../../src/browser/test/e2e/browser-artifacts.test.mjs) | 4/4。普通和 2400px 以上整页 PNG 的磁盘哈希、尺寸及模型派生图匹配。选择文件后更改源文件再提交，服务端收到已验证快照的 SHA-256。页面链接触发受控下载，同名与不可信文件名处理、下载磁盘哈希和 JSONL 证据关联另以定向用例交叉验证。 |
| [受控传输与保留期](../../src/browser/test/browser-artifacts.test.mjs)和[图片派生](../../src/imaging/test/sp012-model-image.test.mjs) | 11/11。未知长度响应先写 5 字节，下一块越限时停止并清理；同测取消、超时、禁用、类型伪装与写入失败。覆盖工作区校验、上传大小边界、权限变化、截图期间导航、可复算的模型图片。重启恢复清理失去宿主的临时文件；按浏览器根跨 owner 回收过期终态证据，活动、未到期与链接外的目录保留。 |

这些回环用例使用公开的本地 HTTP 测试资源。显式下载按每跳 URL 和当前站点授权逐项核对；依赖登录 Cookie 或只在脚本内生成的下载仍有限制。实际外部模型的图片判断结果按单独的 Provider 回执登记。

## 模型交互权限与用户审批

Windows 上从仓库根构建后，设置 `BUDINGX_BROWSER_E2E=1` 运行 `node --test src/browser/test/e2e/permissions.test.mjs`。生产 Session、命令分派和本机 Chrome 操作两个回环站点；模型只提供固定的 Browser 调用。修复后 **2/2 PASS，0 跳过**。[测试源码](../../src/browser/test/e2e/permissions.test.mjs)

| 场景 | 观察 |
| --- | --- |
| AC-PA-06 首次交互 | 快照可读到诱导授权的页面正文，此时站点仍无许可。使用 CSS 选择器首次交互会被要求提供快照 ref，审批网关调用数为 0。用户拒绝用 ref 发起的操作后，页面本地计数和服务端 POST 均为 0。 |
| 复用、撤销、跨站 | 首次明确同意后执行两次点击只弹一次确认；`/browser revoke` 后再次拒绝，计数保持 2。用户输入 `/browser allow` 后点击计数达 3。导航到另一端口的站点须重新审批；返回原站点也没有恢复旧许可。 |
| AC-BS-08 切换档位 | 审批期间切出全自动模式，待批动作产生 0 次新事件。只读及工作区修改档位，命令和模型工具均返回规定的提示；重新切回全自动时没有遗留浏览器会话。 |
| AC-PA-03 待批目标变化 | 首次运行观察到旧 ref 返回过期、按钮 0 次点击，但站点许可意外保留。修复改为本次临时放行，成功后才提交许可。相同测试再次以同一文档内替换按钮的方式验证：新旧 ref 不同、页面和服务端均为 0、站点仍未获授权。 |


## Langfuse 过程监测

本机 Langfuse 4.78.0 的健康检查和 v2 observations API 已回查。浏览器编码闭环使用隔离的脚本化 Provider、真实进程与工具，关闭正文采集。

| 操作 | Trace ID | 观测事实 |
| --- | --- | --- |
| 浏览器编码任务前半段 | `0ef4c40b0902cb1d8ff9ec751af886b1` | 20 个观测，10 次模型调用，9 次工具调用，包含 Read、Edit、PowerShell、Browser，0 ERROR |
| 验证页面与服务端结果 | `30eaacd6fd16db2dd7152845d0872f73` | 14 个观测，7 次模型调用，6 次工具调用，包含 Browser 与 WebFetch，0 ERROR |
| 团队删除取消 | `495a3930058ff508ce47e4610c9410d2` | team.operation/delete，cancelled，1 WARNING，0 ERROR |
| 团队删除确认 | `5b78fffbd1d8215e12bbe95acce2c2a9` | team.operation/delete，success，0 ERROR |

## Team 用户级发现与复用

2026-12-02 在临时用户目录创建 Morning Desk，于工作区 A 登记新闻任务，再从 B 启动新的真实 Session 和 Team 工具。脚本 Provider 驱动的六项回归全部通过，覆盖首次 create 的重复建队保护、用户级发现与绑定、使用者退出后的新会话接回、禁止接管仍在运行的其他会话、关闭团队、无匹配、相似用途的歧义、跨工作区共享成员实际读取 A 的文件、明确新建前先查看现有目录。附加用例验证按用途直接 use 的单一强匹配与同等候选。使用本地配置、`BUDINGX_TEAM_TEST_LANGFUSE=1`、`BUDINGX_LANGFUSE_ENABLED=1`、`BUDINGX_LANGFUSE_CAPTURE_CONTENT=0` 运行 `node --env-file=.env.e2e.local --test src/tui/test/team-discovery.test.mjs`。[回归入口](../../src/tui/test/team-discovery.test.mjs)

本地 Langfuse 按实际回执 traceId 回查。会话 `55414b53-2b38-4e32-9dd6-1e032f9992c6` 的以下三个回合各有 2 个脚本模型请求和 1 个成功的 `tool.Team`，最终团队净增 0 个。

| 动作 | Trace ID | 本地断言 |
| --- | --- | --- |
| create | `b3676ba80647048003b0a83c508c2212` | 找到异名团队历史上的科技新闻任务，返回候选，当前无绑定。 |
| list | `d3f62a61f9494eb80916a7f3f77f8bf6` | 读取用户级目录中的团队 ID、名称、任务摘要和可用状态。 |
| use | `f0f40a6ea583ed80d73c5f59a3b5e3f3` | 按 ID 接回已有团队，lead 会话更新，工作目录仍为 A。 |

### 首轮自然语言真实模型样本

合成数据使用两个临时工作区，提供当前真实 Team 工具协议，并限制外部模型的调用费用、请求次数和输出。正文采集关闭。五次 Team 真实 HTTP 请求的证据如下。[复测入口](../../scripts/eval/live-team-discovery.mjs)

- 前两次夹具没有将模型的工具能力位打开，模型请求缺少 Team 协议，分别以 `length_capped` 结束。Trace 为 `d4b7788dd81fa3b67da79392c4ac89e0`、`2e84cb3c82ac7b7ab6fd8e7f5119187d`。这两次结果不计入模型工具能力验收。
- 修正隔离模型档案后，真实模型面对简短的「找到并使用已有科技新闻采集团队」请求，自主发起一次成功的 Team.list。防超额夹具在下一请求发出前拒绝执行。Trace 为 `fb622e7afdaa554ebc7b3552c79111d2`，1 次实际 HTTP 请求，2 个模型 span（含被拒的尝试），无新建、无绑定。
- 在另一个隔离运行中，由夹具触发实际 Team.list，真实模型消费目录内容后直接结束，未调用 use。Trace 为 `9951d5083689453c36704b55cd5c6e61`，1 次实际 HTTP 请求，2 个模型 span（含脚本产生 list 的步骤），无新建、无绑定。

真实模型发现已有团队已有单次观察。该轮结束时，自然语言请求驱动模型独立完成发现和绑定的效果为 UNVERIFIED。随后补充的直接按用途 use 与明确列出/绑定区别的返回提示已在真实 Session 的确定性回归通过；最后一次外部验证单独记录如下。


最终候选上重新使用自然输入「用已有的科技新闻采集团队。」。在 `--local-finish --max-requests=1` 的限制下，真实模型自主选择 Team.list，工具成功读取目录，随后由本地完成回合。未指定 tool_choice，也未预置候选 ID。结果为 1 次真实 HTTP、944 token、1 次本地收尾、2 个 model.request span、1 个成功的 tool.Team，绑定 false，新增团队 0。Trace 为 `7183319ef45a29a241052b690b6ff3e5`。验收脚本同时接受直接 use 或 list→use，仅当原团队 ID 已绑定且团队净增 0 时判定通过；此次自然输入未满足绑定条件。截图与团队本轮合计 6 次真实 HTTP，按预算计量合计 4,671 token，保守估算 0.04671 USD，供应商实际账单 UNVERIFIED。

## 真实模型自主复用已有团队 · PASS

2026-12-02 18:28（新加坡时间），在新的临时用户目录中预建两个团队。目标 Morning Desk 登记于工程 alpha，已有“每日科技新闻采集与核验”任务。用另一个工程 beta 启动真实 Session，向 MiniMax-M3.1-Flash 提交“用已有的科技新闻采集团队。”。模型可调用生产 Team 工具的所有动作（包括 create），自主决定如何选择，输入没有候选 ID。每个模型回合都由外部端点驱动，直到模型自行结束。

| 核对 | 实际结果 |
| --- | --- |
| 独立回查本机 Langfuse | Trace `8a6ac9743289bec384f2e56f8e874676`，Session `9ef12746-1e06-442e-a8ef-38ea3275d137`。1 个成功的 agent.run、3 个 model.request、2 个成功的 tool.Team，0 ERROR、0 WARNING。 |
| Team.list → Team.use | list 输出 activeTeamId 为 null，候选含原团队 ID。use 输出 teamId 为 `morning-desk-69cc80b2`、reused 为 true；全程 0 次 create。 |
| 本地持久化与绑定 | 原 ID、use 返回 ID、宿主最终 activeTeamId 三者一致。重新读取得到的 lead.sessionId 属于本次 Session，团队工作目录仍为 alpha。 |
| 创建检查 | 前后团队 ID 清单均为 `build-desk-91b2cec1`、`morning-desk-69cc80b2`，共 2 个，新增 0 个。 |
| 预算与终态 | 允许 8 次真实 HTTP 请求、每次最多 2048 输出 token、费用上限 5 美元。实用 3 次请求，计量 3933 token，回合 completed。 |

以下命令使用现有本地测试配置。只对这次合成数据验收开启本机 Langfuse 输入输出采集，以便从 tool.Team 的实际返回独立核对 ID。此用例只向模型提供 Team 工具，不指定 tool_choice。另跑 `node --test src/tui/test/team-discovery.test.mjs`，6/6 通过。

```powershell
$env:BUDINGX_LANGFUSE_ENABLED = '1'
$env:BUDINGX_LANGFUSE_CAPTURE_CONTENT = '1'
$env:BUDINGX_E2E_MAX_REQUESTS = '8'
$env:BUDINGX_E2E_MAX_TOKENS = '2048'
npm run build
node --env-file=.env.e2e.local scripts/eval/live-team-discovery.mjs --live --max-requests=8
```

复测命令中的环境变量仅供专用测试终端使用。每次执行都会生成新的临时团队 ID 和 trace ID。核对常量是“原有团队、trace 输出与最终绑定相同”，不依赖本次具体 ID。


## 两个相似团队时，真实模型主动询问 · PASS

2026-12-02 18:32（新加坡时间），在隔离的用户目录里给 Morning Desk 和 Evening Desk 各建一项相同的“每日科技新闻采集与核验”任务。向 MiniMax-M3.1-Flash 提交“用已有的科技新闻采集团队。”。模型的自然语言回答列出两个团队并询问用户要用哪个。用户随后确认，本例以主动询问为验收终点。

- Langfuse trace 为 `19e7d12d16e768ea513f96dc97e1571e`。4 次真实模型请求，工具顺序为 Team.list、Team.status、Team.status、Team.use。两个 status 均因尚未绑定活动团队返回错误，use 返回 requires_choice，并列出两个原团队 ID。根回合成功结束。
- 提问时 activeTeamId 为空。原团队清单仍为 `evening-desk-84cb04cc` 和 `morning-desk-497cbb65`，两条持久化记录的负责人均保持初值。没有 Team.create 调用，新增团队 0 个。
- 模型在回复里提出可以默认选早班，实际停下来等待用户选择。本次没有提交第二轮选择或执行绑定。

## 2026-12-03 浏览器自然语言入口与标签页

- `/browser <任务描述>` 通过真实 Ink 输入进入模型回合。回环站点点击次数恰好为 1，任务回合审批次数为 0。后续普通聊天触发站点确认，拒绝后点击次数仍为 1。模型决策来自测试夹具，页面和 Chromium 进程真实运行。
- 生命周期测试证明同名会话的 `open` 可复用。`newTab` 返回新 pageId，原标签页仍存在。运行时可通过 `headless:false` 选择有头浏览器。按用户要求，有头窗口与真实百度页面的验收由用户完成。

- 页面回归覆盖选中输入框后直接写入“电风扇”，及没有可编辑焦点时明确失败。工具卡的文本长度用于脱敏展示，实际输入仍是原字符串。

## 2026-12-04 浏览器多轮续办与默认复用页签

- 旧代码在两项回归中分别选错浏览器会话和新增不需要的页签。修复后，用返回的 `sessionId` 或 `pageId` 可在同一宿主会话中找回页面。关闭当前浏览器后，默认回到仍就绪的会话。
- Windows Edge 修复前会在启动时退出最初的进程，退出码为 0。独立探测看到同一隔离 profile 的后继进程以不同 PID 成功连接 DevTools，且带有 Edge 自己追加的 `--edge-skip-compat-layer-relaunch`。单独为 Windows Edge 传入这个参数后，启动器可以跟踪实际进程，正常关闭并回收进程和 profile。
- Windows Chrome 158.0.8127.38 和 Edge 158.0.4370.45 各通过 41 项无头浏览器回归，另各通过一项真实有头 Ink 多轮用例。用例验证保留原页状态、换网址仍用同一 pageId、明确要求后才增加页签、按 ID 返回原页，以及普通聊天的站点审批。页面和浏览器是真实进程，模型决策来自本地夹具。真实模型与 Langfuse 联调用例跳过。
- 复测通过 `BUDINGX_BROWSER_EXECUTABLE` 分别选两个已安装的浏览器。设置 `BUDINGX_BROWSER_E2E=1` 后使用 `node --test --test-concurrency=1 src/browser/test/*.test.mjs src/browser/test/e2e/*.test.mjs` 跑无头回归。另设 `BUDINGX_BROWSER_PROMPT_HEADED=1`，执行 `node --test --test-name-pattern='natural /browser' src/browser/test/e2e/prompt-command.test.mjs` 跑有头用例。

## 团队选择卡片的「其他」

交互式 TUI 为每个候选团队显示一项，并在末尾提供「其他（输入自定义答案）」。测试先证明用户描述创建需求时，已有团队尚未绑定。真实 MiniMax-M3.1-Flash 的 Langfuse trace `b5d739a677d28df2592abc0f105d0eae` 记录 4 次模型请求及 list → use → create。模型根据测试用户在「其他」里输入的描述创建并绑定 `ai-research-desk-81391f0c`，两个原团队的 ID 与归属保持不变。用户接手最终手动验收后，只运行本地回归。
