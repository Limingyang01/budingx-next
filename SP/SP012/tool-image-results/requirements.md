# tool-image-results · 工具返回图片进入模型（SP010 R-05 交接）

状态：DRAFT（设计待审阅）｜版本：v0.1｜迭代：SP012｜来源身份：SP010 交接 USER_CONFIRMED；AC 与技术方案 MODEL_PROPOSED

## 来源与目标

- 来源：[SP010 接入前置核查 R-05](../../SP010/core-reliability/readiness.md) 把「工具返回的图片只有元数据进入模型」登记为 SP012/SP013 的新能力缺口；SP012 的浏览器截图需要该通道才能让模型看到真实页面。
- 现状（已核对）：`ToolHandler.execute` 只返回 `string`；`MessageBlock` 只有用户消息的 `image` 块；`normalizeForApi` 只把用户图片映射为 `image_url`；工具结果在 OpenAI 与 Anthropic 适配器中都是纯文本。
- 目标：给工具结果增加结构化图片，经 Core 校验后进入模型请求与转录，并在能力缺失/超限/损坏时明确降级，不静默丢图。

## 范围与非目标

- 范围：`ToolResult`/`ToolImage` 契约；Core 的校验、上限、事件与转录；OpenAI 兼容与 Anthropic 适配器映射；vision 能力与图片预算；恢复与压缩后的重建；TUI 卡片提示。
- 非目标：让模型生成图片；OCR；视频；用户粘贴图片路径（SP007 已交付）；把图片写入工作区；Provider 协议扩展（只使用现有 image content part）。

## 验收条件

| AC ID | 前置条件 / 输入 | 操作 | 可观察结果 | 验证方式 |
| --- | --- | --- | --- | --- |
| AC-TI-01 | 自定义工具返回 `{ text, images }`；含非法 mediaType、超限、超张数、空数据 | 执行工具 | 合法图片按上限进入工具结果消息（每次 ≤2 张、单张 ≤1.5MB base64、单边 ≤1568）；非法/超限被拒绝或截断并附明确说明；工具文本结果不丢 | 单元（Session/ToolResult 校验） |
| AC-TI-02 | OpenAI 兼容与 Anthropic 两种请求形状 | 构造含工具图片的请求 | 两种适配器都把工具图片映射为图像内容（Anthropic 合并相邻 user 消息）；纯文本请求字节不变；工具调用/结果顺序合法 | 请求形状单元测试（fixture） |
| AC-TI-03 | 模型 `vision=false`、单请求媒体上限已满、回合上下文紧张 | 执行带图工具 | vision=false 时不发送图片并明确说明；图片计入单请求媒体上限（现有 100 张）与上下文统计；超出上限时按现有策略丢最旧并提示，不超发、不静默 | 单元 + 无头事件流 |
| AC-TI-04 | 含工具图片的会话落盘后重启恢复；图片文件/数据损坏 | 恢复会话并继续对话 | 转录保存工具图片块，恢复后重建同一图片进入上下文；损坏/缺失明确降级为文本占位，不伪造图片 | 转录 roundtrip + 恢复回归 |
| AC-TI-05 | 现有用户图片、SP010 媒体完整性用例、TUI 渲染、headless 事件流 | 全量回归 | 现有行为与断言不回归；TUI 工具卡对图片结果给出简短提示且不打印 base64 | `npm test` + 定向回归；diff 检查 |

补充场景：工具返回对象但 `images` 为空时等价于纯文本；MCP 工具仍返回字符串、不需要改造即可工作；子代理的工具图片同样受父会话图片预算约束。

## 依赖、风险与开放问题

- 依赖：`src/core/tools.ts`、`events.ts`、`session.ts`、`normalize.ts`；`src/provider/anthropic.ts`；转录持久化（SP005）。
- 风险：工具图片扩大转录体积；不同网关对 user 图片与 tool 消息顺序的兼容性；图片 token 统计口径；Anthropic 相邻 user 消息合并需真实端点验证（无凭据时记 UNVERIFIED）。
- OPEN-1（MODEL_PROPOSED 默认）：工具图片以「tool 结果文本 + 紧随其后的 user 图片消息」表达，不改变 `role: tool` 的文本契约。
- OPEN-2：工具图片在压缩时是否跨回合保留？默认不额外保留，随所属回合按现有压缩策略淘汰；每回合图片数量预算沿用现有逻辑。

## 批准与变更

未批准实施。R-05 归属来源见 SP010 readiness；AC 与技术选择随[设计文档](../design/design.zh.md)自审并交用户审阅。
