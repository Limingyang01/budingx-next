# 终端 Agent 架构与模块边界

SP002 的[模型与会话设计](../SP/SP002/design/design.zh.md)奠定了 Core、Provider、Storage 和 TUI 的边界。下文覆盖截至 `0.13.6_base` 的模块职责。完整目录见[仓库布局](repository-layout.md)。

## SP013 桌面操作、会话与记忆

`src/tui/runtime.ts` 装配 `src/computer`，在权限、平台和应用授权允许时提供桌面工具。Windows 使用内置执行引擎，macOS 使用原生 helper。0.13.6 分支增加 Windows 批处理、观察复用和受限后台操作。[桌面设计](../SP/SP013/computer-execution-modes/design/design.zh.md)

会话转录按顺序保存父节点、清空、回退和压缩边界。派生会话独立持锁，沿活动路径恢复，继承的请求用量只计入原会话。切换时可选择加入离开分支的独有记录摘要。压缩按工具配对边界分段，校验摘要结构和来源，记录累计文件、摘要模型及用量。

`src/storage/project-memory.ts` 管理六种范围、受限索引和按需主题。`src/tui/memory-tools.ts` 提供九个基础工具。`memory-proposal.ts` 为持久化主会话注册 `memory_propose`，原文归属和审批由 Core 核对。`agent-memory.ts` 为授权子代理及同工作区的团队成员创建只读适配器，执行与返回均校验父子身份、范围和策略。`memory-projection.ts` 与 `memory-recall.ts` 按条数、字节和 token 裁剪。稳定快照位于历史之前，逐轮召回位于已完成历史和当前回合之间。记忆块作为临时 user 数据，工具结果按消息块隔离。检查点保留命中来源和估算，预算复用模型上报的输入锚点并修正动态块的增减。[实现与验证](requirements/memory-engineering-optimization/STATUS.md)

`src/core/desktop-result.ts` 使用宿主动作回执与当前观察生成桌面答复。最终发送动作和成功派发必须出自同一次调用。发送失败提示优先于派发成功，正文和终端状态统一为完成或失败。结果追问只读，补充描述最多一次。

## SP012 浏览器执行与图片（0.12.0）

TUI runtime 装配 `src/browser`。BrowserHost 校验当前权限模式和调用来源，BrowserSession 为每个 owner 维护独立进程、浏览器 profile、页面、操作队列和站点授权。CDP 客户端只连接本机会话创建的调试端点。浏览器模块通过宿主回调校验上传文件的工作区范围，受控下载逐块限额，截图和操作证据写入会话私有目录。

`src/imaging` 从原始 PNG 派生模型图片。Core 使用工具结果块与调用 ID 关联图片，适配器负责模型请求映射，TUI 保留脱敏的文本摘要。会话持久化和恢复校核媒体完整性。具体边界与失败语义见[SP012 设计](../SP/SP012/design/design.zh.md)。

## 稳定的逻辑边界

```text
交互 TUI / 无头 CLI / serve 宿主
                  ↓
     自有应用用例、会话调用与业务事件
                  ↓
            自有 Agent Core
         ↙         ↓          ↘
     模型适配器  工具执行/审批  会话与配置仓库
```

各端不依赖某个常驻进程，可以拥有自己的实例并复用相同核心；共享持久化与活动执行分开，避免多个写者竞争一个会话。**路线图 r8 当前只交付 TUI。SP008 以轻量客户端验证共享与传输入口；其他宿主如需排期，复用 Core 和公开数据边界。**

## SP002 已实现的模块拓扑

```text
src/
  core/        # 事件契约、会话与回合状态机、工具回合、输入队列、消息规范化
  provider/    # OpenAI 兼容适配：SSE 分帧、tool_calls 碎片、错误分类、重试、取消、probe
  storage/     # ~/.budingx 配置与凭据仓库、模型档案、三源合并
  tui/         # Ink 对话界面、渲染 reducer、多行编辑器、审批卡、CLI 入口
```

依赖方向：`tui → core ← provider`、`tui → core ← storage`；core 不 import 其余三者，core/provider/storage 不依赖 UI 或终端库，core 额外不依赖 IO 模块。该边界由 `scripts/checks/module-boundaries.mjs` 在 `npm test` 内强制。

Core 拥有的行为：会话与回合状态机（`idle/requesting/streaming/tool_running/awaiting_approval/cancelling`）、每回合至多一个终态、每回合一次的 `TurnSnapshot` 冻结、执行中输入的 FIFO 队列与双注入边界、取消与 auto-restore、审批最小闭环。Core 通过类型化 `SessionEvent` 对外暴露，事件形状与 UI 无关且可 JSON 序列化。

Provider 将服务端流转换为 Core 的 `ProviderEvent`，归类错误并提供机读错误码。Storage 负责配置、凭据、记忆与转录。单档案密钥按档案 ID 与主机绑定，共享组密钥按组引用和完整端点绑定。`/models` 负责档案管理，`/status` 提供配置来源诊断。

## 后续迭代已接入的能力与范围

| 部分 | 当前责任 |
| --- | --- |
| 工具实现与权限 | `workspace` 管理文件和审批边界，`exec` 负责命令与后台任务，`git` 实现工作树管理，`plan` 管理计划。 |
| 持久化与恢复 | `storage` 保存会话转录、恢复元数据与写入锁。Core 管理回合消息、压缩和上下文预算。 |
| 宿主契约 | `host` 定义进程内、stdio 和 WebSocket 传输，`tui` 装配宿主并提供 `budingx serve`。 |
| 协议扩展 | `provider` 适配 OpenAI 兼容流和 Anthropic Messages，`imaging` 处理模型图片。 |
| 团队、浏览器与诊断 | `team` 管理成员及任务，`browser` 管理隔离 Chromium 会话，`observability` 提供追踪与导出。 |
| 未来 Gateway | 认证、workspace 授权、请求幂等和断线事件恢复；不依赖桌面 UI 开启（范围外的宿主示例，通用传输契约由 SP008 验证） |

系统提示词、业务类型和事件合同独立编写，未复制任何旧 SDK 类型，未把旧应用层接口改名作为新协议。

## SP009 0.9.2 持续契约

- 会话身份与工作区归属相互独立。交互、无头和本地宿主遵守已有单写者锁。切换时重新核对目标归属，并重建工具路径、计划草稿与会话资产视图。
- 转录追加可选的权限档位、文件改动、工作树绑定和通知显示字段。旧记录继续读取。派生保留有效对话、分支点和需要核对的步骤，创建新 ID 和写入归属。
- Core 在回合内收敛技能可用工具范围，并通过宿主端口取得当前目录的局部指令。既有权限策略仍负责批准、拒绝与持久化用户规则。
- MCP 传输与重连由共享连接管理器持有。TUI、无头和服务端 owner 复用该服务，observer 保持只读。管理器通过其活目录刷新工具表。

## 用户数据边界（USER_CONFIRMED）

统一根为 `~/.budingx`，通过 Node `os.homedir()` 解析当前用户 home，不硬编码用户、电脑名称、盘符或 cwd。配置在 `~/.budingx/config.json`，凭据单独存放在 `~/.budingx/credentials.json`，二者分离以便导出普通配置时不含 key。禁止回退、写入或自动导入 `~/.claude` 数据。bootstrap 只使用显式参数/BUDINGX_* 环境变量；SP002 起模型档案可持久化在该根下。

协议/存储 schema 版本独立演进并提供迁移，不能用 npm 版本代替数据版本。


SP012 的团队目录由 storage 从用户主目录解析。发现与绑定区分团队 ID、会话 owner 和登记的 Git 工作位置。删除由团队宿主生成带身份与内容快照的预览，TUI 确认后才允许 Git 回收对应工作树。普通成员分支保留。
