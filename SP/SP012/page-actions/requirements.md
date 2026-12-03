# page-actions · 定位与页面交互

版本 v0.2 · SP012 · 2026-12-02。用户已要求按审核意见修订并开始实施。本文规定验收行为，执行状态见[功能状态](STATUS.md)。

## 来源与范围

Coding Agent 应能在真实浏览器中操作 JS 页面，定位问题并核对修改效果。页面文本、弹窗内容和诊断条目均作为不可信数据处理。浏览器进程和产物分别由 browser-session 和 browser-artifacts 管理。[高级能力计划](../../../docs/advanced-capabilities-plan.md#sp012--浏览器操作)

定位支持主文档、直接同源 iframe 和 open shadow root。跨域 iframe、closed shadow root 和画布内部位置超出本轮支持范围。浏览器采用独立 profile，权限按 owner、浏览器会话和目标页面的 origin 隔离。

## 验收条件

| AC ID | 情形与操作 | 可观察结果 | 验证证据 |
| --- | --- | --- | --- |
| AC-PA-01 | 对包含链接、按钮、输入、选择、可编辑区、禁用及隐藏元素的页面取 snapshot | 返回 pageId、URL、标题及可见交互元素的 ref、角色、名称和状态。隐藏元素不列入，禁用元素标记状态。截断有标志；密码字段不含值 | 真实页面快照，数量及字符上限单测 |
| AC-PA-02 | 对表单执行 click、type（clear/submit）、select（value/label）和定向滚动 | 前端展示和服务端计数符合预期。滚动到目标元素，或在上限内按方向/页数滚动 | DOM、位置与服务端状态 |
| AC-PA-03 | 取得 ref 后依次测试无关倒计时刷新、原控件被同名控件替换、ref 用于错误页面、CSS 零匹配或多匹配 | 无关刷新不影响原控件。节点已替换或页面身份不同返回 BROWSER_STALE_REF，零匹配与多匹配分别返回 NOT_FOUND 与 AMBIGUOUS 类错误。各拒绝路径事件数为零 | 真实页面、事件计数；校验可见、稳定、可接收事件及动作所需 enabled/editable 状态 |
| AC-PA-04 | 在派发前换页、提交恰好引起正常跳转、派发后丢失回执 | 派发前失效时新页计数为零；正常跳转报告 navigated，服务端提交恰好一次；已开始派发但结果不可判定时报告 outcome_unknown，工具不重放 | 真实导航竞态与服务端计数，协议层断连用例 |
| AC-PA-05 | 父页打开子页，在子页填写、接受 confirm 或给 prompt 提供文本 | 所有页面动作（含截图、文件、等待和诊断）支持 pageId。状态列出新页与 opener，默认页仍是父页。触发动作可携带限本页、限本动作的一次性 onDialog 策略；默认 dismiss。动作结束、取消或超时后策略清除，下一弹窗按默认策略处理 | 父/子页内容分别断言，弹窗返回值与连续两次弹窗处理记录 |
| AC-PA-06 | 在三档权限下由 Agent 与 /browser 发起操作，覆盖全自动下首次交互、用户直接操作、显式授权、同站复用、换站与页面诱导文本 | 仅 full_access（全自动模式）开放。其余两档的所有动作在启动进程或审批前返回「该命令只有全自动模式才能使用」。全自动下用户直接发起的 /browser 动作无需二次审批；/browser allow 可显式建立授权。Agent 首次交互缺少同站授权时必须取得真实宿主批准；自动允许出网不能建立 grant。授权同站复用，跨 origin、TTL 30 分钟、关闭或崩溃后失效。拒绝时事件数为零，审批返回后重新核对目标身份与 origin | 经真实 Session 的三档策略与宿主审批记录，真实页面事件计数 |
| AC-PA-07 | 打开回环、私网、非 http(s)、含凭据 URL，以及重定向到禁止目标 | 回环默认允许；未显式放宽的私网、非 http(s) 与含凭据 URL 默认阻断，逐跳重判，原因可诊断 | URL 策略单测与真实浏览器重定向 |
| AC-PA-08 | 合成标记值分别进入 type.text（普通和密码字段）、onDialog.promptText；覆盖直接 /browser、Agent 审批通过与拒绝 | 密码字段拒绝输入 BROWSER_PASSWORD_FIELD。转录、持久追踪、审批预览和工具结果不含输入或 prompt 原文，预览仅显示字段和长度 | 真实 Session 扫描转录及诊断记录；页面验证普通输入生效、密码保持空值 |
| AC-PA-09 | 在临时工作区启动本地 Web 功能验证基线，由 Coding Agent 使用正常工具修改源码、启动修改后的服务并操作真实浏览器 | 修改前无目标行为；修改后的 DOM 包含预期状态，独立服务端计数匹配一次操作。同一实际 URL 的 WebFetch 对照只取得静态页，取不到动作后的动态状态 | 记录源码 diff、启动命令、浏览器版本、tool call id、DOM、服务端状态和实际 WebFetch 对照；固定页面 smoke 单列 |
| AC-PA-10 | 对目标页面的自动补全框使用 pressKey 方向键/Enter 选择，Escape 关闭；hover 打开菜单 | 键盘作用于指定目标，选择结果及关闭状态正确，菜单在悬停后显示；不支持的键有明确错误，跨页和拒绝路径零事件 | 真实浏览器 DOM、事件与当前焦点断言 |
| AC-PA-11 | 两页分别产生 JS 异常、网络失败和 HTTP 4xx/5xx；读取一页 diagnostics | 返回该页最近的事件类别、时间和必要的 URL/状态码或脱敏错误摘要，区分无响应的传输失败与有 HTTP 响应的错误。列表和文本限量并提示截断；不收正文、Cookie、请求头、查询值及片段，不串页 | 双页真实浏览器检查和带合成敏感值的脱敏、超限用例 |

取消发生在派发前可报告取消；派发后无法确认副作用时按 AC-PA-04 标记。动作在会话中串行化。所有输出遵守工具总长度上限。等待条件、审批或取消均有超时或终止路径。

## 浏览器操作对标

Playwright 的点击会等待目标唯一、可见、稳定、能接收事件和已启用。SP012 把这些条件放到派发前，并用 AC-PA-03/04 单独验收身份与派发结果。[Playwright 动作就绪](https://playwright.dev/docs/actionability)

Playwright 可在触发前登记对话框处理器，并可取得独立的子页面。Playwright MCP 的键盘、悬停与标签页操作用于对照 AC-PA-05/10。Chrome DevTools MCP 提供按页查看控制台与网络请求的能力，AC-PA-11 选取编码修复需要的错误证据。[Playwright 弹窗](https://playwright.dev/docs/dialogs) · [Playwright 页面](https://playwright.dev/docs/pages) · [Playwright MCP](https://github.com/microsoft/playwright-mcp#tools) · [Chrome DevTools MCP](https://github.com/ChromeDevTools/chrome-devtools-mcp/blob/main/docs/tool-reference.md)

实现与验收任务见[设计](../design/design.zh.md)和[实施计划](../design/plan.zh.md)。
