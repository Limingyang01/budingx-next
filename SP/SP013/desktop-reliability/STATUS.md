# SP013 0.13.2 桌面任务可靠性

- 分支：`feature/SP013/0.13.2-computer-reliability`，基线 master `d5c9666`。
- 授权：2026-12-11 用户要求从 master 创建 0.13.2 修复；追加明确复用 CursorTouch/Windows-MCP，以及应用授权持久化直到手动更改。SDD 自审/集成委托沿用根 AGENTS.md。
- [x] 需求与故障定位
- [x] 设计 v0.4 / 计划 v0.4 自审；应用单开关取代双范围授权，执行层采用 Windows-MCP
- [x] 实施收口（真实CLI与依赖已验证；旧异常保留边界如下）
- [x] 用户收缩范围后的单轮真实模型简验、原生回执与UIA挂起急停
- [x] 说明书、发布准备、自审和集成门禁；实现已合入并推送master，npm由维护者发布
- 实际用户应用：禁止操作，不读取其聊天或授权配置。
- 旧 SP013 正式评测未完成项继续保留，不因补丁完成而宣称整体完成。

## 定位证据

1. Session.finalize 为保护桌面隐私删除整轮消息，下一次普通输入既无原目标也无桌面任务标志。应保存隔离的会话内任务续接信息，不能把截图补回公开历史。
2. 当前 Computer type 只接受 UIA 编辑器引用；截图坐标点入 UIA 贫乏的自绘聊天框后仍不能打字。工具 UI 只显示 action 是有意脱敏，不应仅凭显示推断真实参数缺失。
3. preflight 返回早于共享连续失败计数，缺参错误可以绕过熔断。
4. prefix notice 是内部缓存指纹变化信息，被通用 notice 队列重复渲染为黄色。
5. 旧设计面板权限只放在以 HWND/PID/启动时间为键的内存 Map，未写入 computer.json；新需求取代原会话级授权设计。

## 阶段验证（历史批次，最终结果见下节）

- AC-R04：新增2条回归 RED 0/2 → GREEN 2/2；含真实 Ink 帧。缓存相关31/31、相邻 UI49/49通过。Core诊断与缓存统计保留。尚待整批门禁。
- AC-R01/R03：新增上下文/参数预检熔断9条初次运行4 PASS/5 FAIL（丢目标4项、未熔断1项）；修复后通过。追加动态工具 schema/关闭时不准备2条，成功发送后确认语不重开5条 RED→GREEN；当前文件16/16。桌面私有历史及既有错误恢复/熔断/持久化定向共40/40（确认语5条为后增，单列）。真实模型续接仍待验收。
- AC-R05：应用持久授权、未知字段、精确备份、独立进程重启/撤销、并发两CLI修改、旧配置不提权及真实 Ink 单开关面板16/16通过。应用权限按绝对 exe 路径，临时窗口身份每次重新核验；关闭总开关不清除选择。
- AC-R02：真实 Windows-MCP 执行替换、动态独立动作 schema、text/image直传及scope/撤权/取消/visual fixture9/9通过；运行时隔离准备 fixture9/9通过。尚不能当作真实服务或桌面成功。
- CLI补充定位：runPipe只执行browserTask prompt，computerTask被丢弃。真实 npm start RED：退出码0，但Provider请求0、提交尝试0、回执0，耗时2597ms。已补路由/权限controller接线，GREEN尚待完整依赖。

## 依赖与发布身份

- 0.13.1 发布回执已核验：[Actions 48688269213](https://github.com/Limingyang01/budingx-next/actions/runs/48688269213)的Windows/Ubuntu/OIDC均success，provenance source=`d5c9666`，官方包隔离安装/CLI0.13.1/HTTP请求1次、npm audit signatures invalid/missing为空。无CI artifact下载，台账明确独立核验来源。
- 源码0.13.2已按patch准备；spec/version/模块边界检查通过；尚未做完整门禁、集成或发布，不应发布。
- 完整Windows-MCP已真实安装ready：使用官方校验后的uv缓存、79个已下载依赖及补齐的4个官方wheel，Resolved83/80ms、Prepared4/843ms、Installed83/1.12s；迁移后的Python3.14.2和Windows-MCP0.9.1再次实测通过。此为真实缓存离线实装，不把此前超时尝试改记成功。记录在`artifacts/SP013-0.13.2-runtime/offline-install.log`；ready home为`%TEMP%/budingx-mcp-native-ready-5iRtya`。
- 自动审批审查拒绝清理上一份测试临时目录中的旧stage/lock，只返回blocked by policy，未绕过；已保留`%TEMP%/budingx-uv-research-X9a8Sl`。没有实际用户应用操作。

## 中断后继续验收（2026-12-11）

- 用户再次明确：真实`npm start`及E2E模型跑临时窗口最小化恢复、打字和提交，实测UIA挂起1秒内急停；全部通过后提交推送并合入master，维护者发布。未授权真实应用测试。
- 已补独立审查闭环：模型配置/端点变化不转发旧私有答复；active会话切换后迟到结果不重建旧任务；taskId分链，未授权首次请求在开应用后可续接；未知写及目标身份跨短续接保留，不能换到另一应用重放；取消冷启动后新回合独立重连；密码控件pre/post及实际SendKeys前保护。独立模拟接线及定向回归57/57通过，属于逻辑/协议层。
- Root新鲜检查`sp013-computer-continuation`、既有私有历史和制品资源契约31/31通过（包括26条续接回归+4条原私有回归+1条资源用例）。MCP作者最后源回归31/31，运行时12/12；真实原生/模型尚不据此判PASS。
- 初轮`npm test`在产品单测阶段停止：1792条中1789通过、1项并发配置rename共享冲突未通过、2跳过。已用真实Windows FileStream无DELETE-sharing复现并修复原子重命名，新增3/3、相关35/35及原并发用例另连续6次通过；最终全量门禁待重新执行，未隐藏初轮结果。
- 初次原生尝试中测试GUI错误使用隐藏启动，已改为仅自有测试窗显式可见；该次不能证明系统拒绝前台。恢复已改用Windows-MCP现有bring_window_to_top（含输入线程连接），在真实最小化临时窗恢复成功；后续Snapshot在control visual健康检查前失败，executed_steps=0，无输入。
- 已定位真实visual兼容问题：当前pywin32未导出win32gui.GetProp，正在以固定Win32 GetPropW绑定修复并复测真实健康证明，不关闭控制协调、不伪造healthy。真实模型请求仍未开始，UIA挂起急停耗时尚未取得。
- 用户提供的`Windows-MCP-0.9.1.zip`保留在根目录并仅本地忽略。wheel、缓存、日志及测试产物在忽略目录，不提交；最终提交仅包含运行资源、实现、回归和文档。

## 2026-12-11 最终发布前简验

用户最新要求：只用真实`npm start → /computer → E2E模型 → Windows-MCP`，不用外部computer-use补位或人工切前台；简单验证一轮，之后由维护者发布自测。按此范围停止扩测。

| 层级 / 用例 | 结果 | 实测 / 依据 |
| --- | --- | --- |
| 真实CLI与模型闭环 `7uf24F` | PASS | 初始最小化；自主恢复、观察定位、精确中文输入、提交1次/attempt1，exit0 |
| 请求和工具质量 | PASS | 9次上游HTTP200，0工具错误，0 journal unknown；5次请求含实际图片 |
| 总耗时 | 已测 | 43.932秒，包含启动、模型调用、操作与最终确认，不据此宣称达到Codex流畅度 |
| 恢复 / 初次Snapshot / Type / 提交Click | 已测 | journal各操作170 / 1661 / 3476 / 767毫秒；不含前置模型推理与准备 |
| 恢复完成至Type开始 / Type完成至Click开始 | 已测 | 9.117 / 2.674秒，保留实际间隔供后续性能优化 |
| UIA worker挂起故障注入 | PASS | 最小化恢复、实际Snapshot后仅本次fixture Tree读取挂起；独立急停至MCP退出75ms，迟到输入0，MCP与fixture均退出 |
| 原生rich / 自绘poor执行层 | PASS | 独立临时实例、真实Windows-MCP，精确文本、submit1/attempt1；均为0模型调用，不冒充CLI模型验收 |
| 定向回归与跨审 | PASS | 当前MCP34、会话续接26+既有隐私4、运行时12、UI提示2、配置及共享冲突相关35；分批执行不重复相加为全仓数量 |
| 正式合并门禁 / CI模式发布dry-run | PASS | 同一实现d36b767：门禁GREEN、干净快照CI预演dry-run-complete；制品0.13.2隔离安装及HTTP请求1次通过 |

最终模型证据：`artifacts/SP013-0.13.2-runtime/cli-simple-7uf24F/`（results、model-requests、receipt、journal、mcp-call-events、cleanup-and-observer）。原生急停报告`mcp-stop-75ms-report.json`。临时原样观察器只读记录MCP结果，6次实际调用全部returned，没有代输入/点击、改参数/结果或人工设置焦点。fixture PID40956已确认不存在；CLI正常退出执行清理。本轮没有独立记录MCP PID，不编造额外进程核验。

本轮费用预算未扩大：取消固定请求次数上限，保留5美元保守预算及超时/错误熔断；累计48次请求、按真实usage审计结算后估算3.88953美元。旧三轮台账原样保留，之前未释放的预留只在新根`priorAccounting`中核对。

### unknown原因与未覆盖边界

已确证并修复：模型给独立工具多带同名`action`，上游参数校验拒绝后被误记未知写；现在仅剥离同名冗余action，错名和其它未知参数派发前拒绝，不填缺失text/loc，不放宽真正未知结果保护。新增三项RED→GREEN，真实`Type → 默认Snapshot → Click`回执亦通过。

历史轮`KbRUlK`因旧评测每轮6请求上限中断；`ef1anT`在提交前受参数错误影响；`b0ynVM`虽输入正确，提交回执为0，首个完整MCP错误未保留，不能追溯认定其唯一原因。后续相同像素路径的原生诊断与本轮真实CLI通过，**不把旧轮改判成功，也不声称已解释所有unknown**。最后真实CLI在正屏幕坐标运行；负坐标已有原生回执，但真实模型该场景的稳定性仍未收口。

早先外部Sky初始焦点尝试被用户Esc停止，未输入或提交；它及人工前台诊断不计入本轮最终CLI通过证据。用户此后明确禁用外部工具和人工补位，最终7uf24F遵守该要求。

### 恢复条件

旧SP013正式25项、任意真实应用（含微信/Codex）和完整多屏/DPI效果继续保留UNVERIFIED；需用户明确授权的测试目标、隔离环境和相应预算后另测。本轮只保证所记录的临时窗单轮简验，维护者发布后自行复验日常应用。历史负坐标模型点击若再现，必须先保留首个原始异常/安全参数/控制状态，再定因，不根据猜测修改安全检查。

## 发布准备与集成回执

- 实现提交：`d36b7670d1cdceaf8a464b9f304dec4307ce0024`。自审记录见[review](review.md)。门禁固定目标为master `d5c9666`，outgoing1提交/62文件，无禁止路径。
- 串行交叉验证GREEN：`artifacts/merge-gate/feature-SP013-0.13.2-computer-reliability-2026-12-11T06-43-12-148Z.{json,md}`。cp-v1清单、完整npm test、spec/skills/version、pack-smoke及upgrade全部退出0。
- 完整npm test中产品单测1815通过、0未通过、2跳过；跳过为显式未开启的独立桌面Overlay原生用例及Windows上不适用的POSIX临时权限用例。UIA挂起75ms和真实CLI简验另有实际证据，不拿skip作通过。
- 初次并行根门禁为RED（产品1813通过、2未通过、2跳过），原工具只保存尾部，具体用例名未留存；原报告`06-31-10-543Z`保留。相同SHA的独立干净CI快照全过；随后仅加不改命令/结果的日志观察器串行复核GREEN，完整输出`artifacts/0132-gate-npm-test-full.log`。未降低断言/阈值，未对未复现波动编造根因。
- 干净本地clone实际锁定安装`npm ci --ignore-scripts --no-audit --no-fund`成功；`CI=true`发布预演通过。报告在`%TEMP%/budingx-0132-release-check-7nbXiJ/source/artifacts/release/0.13.2-1796970726169/report.json`，摘要及全日志在`artifacts/0132-release-validation/`。state=dry-run-complete、sourceCommit=d36b767、242文件、安装版本0.13.2/HTTP smoke1次，未上传。外部模型由前述9次真实请求单独证明。
- 制品integrity：`sha512-5EdV66SJaliMHXqiKoQSg0L25+637Z2wbNUR9XpnKY1CcV/FYN5t7mbR4xJEmsyGZePZhIfD8yl2a2Uq0vhXCw==`。Python桥接与上游MIT许可证都在白名单中，ZIP/wheel/cache/日志未入提交或制品。
- 门禁通过后，既有master工作树已快进至实现d36b767并推送；当次`git ls-remote`核验master与功能分支均为完整实现SHA。此后仅回填交付文档，不修改实现或已验证制品；最终回执提交SHA以Git和交付消息为准。
- 当前官方npm latest仍0.13.1；0.13.2 ledger=prepared。维护者工作流：master / version=0.13.2 / tag=latest；dry_run=false为正式发布，true仅验证。实际GitHub Windows/Linux发布作业及npm回执待用户触发后核验。
