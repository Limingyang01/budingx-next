# 工作区图片直读 · workspace-image-read

状态：DRAFT｜版本：v0.1｜迭代：SP013（0.13.5 分支）｜来源身份：用户要求整理成需求（USER_CONFIRMED），技术方案 MODEL_PROPOSED

## 来源与目标

2026-12-25 会话：用 ffmpeg 剪辑技能做日常 vlog 自动剪辑时，脚本先产出带时间码的接触表 PNG（`look.py`），模型要看图判断画面；对 PNG 调 `Read` 只得到一行占位文字，看不到像素，被迫改用「本地 HTTP 服务 + Browser 截图」绕路（截图确实以工具图片进入模型，见下）。用户追问「为什么图片通道不可用」，随后要求把该优化整理成需求文档放在 0.13.5 分支（USER_CONFIRMED）。

源码与实测事实（本仓 `src/`，2026-12-25 基线 `3ff0ce2`）：

- `src/workspace/tools.ts:245`：Read 的图片分支固定返回占位字符串 `[image image/png, 1290x548, 197793 bytes] image content is not sent to the model yet`，不构造工具图片。
- `src/workspace/context.ts:114`：`@` 引用图片同样只产生 `notice: image placeholder only …`。
- `src/workspace/read.ts:238-248`：`IMAGE_TYPES`（.png/.jpg/.jpeg/.gif/.webp/.bmp）命中后返回 `kind: 'image'`，只有 mime/宽高/字节数（`imageInfo` 只读文件头），**不读整文件字节**。
- 通道本身已经存在并有测试（SP012 `tool-image-results`）：`src/core/tools.ts:13` `ToolResult = string | { text: string; images?: readonly ToolImage[] }`；`src/core/tool-images.ts` 校验图片（仅 PNG/JPEG，最长边 ≤ 1568，base64 ≤ 1,572,864，每次工具结果最多 2 张），并追加 `[N image(s) attached]`；`src/core/normalize.ts:43-44` 在 vision 为真时先发 `<tool_image call_id="…"/>` 文本再发 `image_url`；`src/core/session.ts:3276` 在 tool_result 块记 `imageCount`。
- 视觉判定现状：模型配置 `capabilities.vision` 缺省为 undefined＝未知（`src/tui/runtime.ts:645` 注释「错误驱动降级」；`src/core/session.ts:3000` 记 `visionMode: auto`），`normalizeForApi(…, vision = true)` 默认按可发图片处理；只有显式 `vision: false` 才前置拒绝。
- 旁证：同一会话用本地 HTTP 服务 + Browser 截图（1264×705）得到 `[1 image(s) attached]`，模型确实看到了接触表内容，说明该模型/网关接受图片输入；瓶颈只在 Read 这一层。

目标：**Read 读图片文件时走既有工具图片通道把图片附给模型**，让「读图」和「读文本」一样直接，不再需要外部绕路。

## 范围与非目标

范围：

- `Read` 读图片（`src/workspace/read.ts` 的 `IMAGE_TYPES`）时返回 `{ text, images: [ToolImage] }`，文本保留既有可观察信息（mime、宽高、字节数），并说明已附图片或未附原因。
- 超过通道预算（最长边 > 1568 或 base64 > 1,572,864）时复用现有纯 JS 能力（`src/imaging/png.ts` 的 `decodePng`/`resizeRgba`/`encodePng`/`deriveModelPng`）把 PNG 压到预算内再附；文本写明原尺寸与实际尺寸。不能缩放的输入（JPEG 超限、非 8-bit/隔行 PNG 等）给文字说明与建议，不抛未捕获异常。
- 遵守既有通道边界：单次工具结果最多 2 张（Read 只产 1 张）、单请求媒体 100 张上限、`vision === false` 时回落纯文字（沿用 `src/core/tool-images.ts` 的文案），不改变 SP012 的请求形状契约。
- 更新现有断言占位的测试（`src/workspace/test/tools.test.mjs:238` 等），并补新测试。
- 实施交付时按仓库约定同步 `PRODUCT.md` 与本次发行说明。

非目标：

- 不改图片通道既有边界（每结果 2 张、1568 最长边、1,572,864 base64、仅 PNG/JPEG）。
- 不做视频帧抽取/视频理解（由 ffmpeg 类外部技能或工具完成）；不做 OCR、图片描述或摘要。
- 本轮不改 `@` 上下文引用的图片行为（见开放问题）。
- 不引入新依赖（缩放沿用现有纯 JS 实现）。

## 验收条件

| AC ID | 前置条件 / 输入 | 操作 | 可观察结果 | 验证方式 |
| --- | --- | --- | --- | --- |
| AC-WI-01 | 工作区内 PNG 与 JPEG 各一张，均在通道预算内 | 调用 `Read` | 返回对象：text 含 mime/宽高/字节数并说明已附图片；images 恰 1 张，mediaType 正确，base64 解码后与原文件字节一致 | 单元测试（`src/workspace/test/`） |
| AC-WI-02 | 一张最长边 > 1568 的 PNG，或 base64 超 1,572,864 的 PNG | 调用 `Read` | 附上的图片满足最长边 ≤ 1568 且 base64 ≤ 1,572,864；文本写明原尺寸 → 实际尺寸；解码后是合法 PNG | 单元测试 |
| AC-WI-03 | gif/webp/bmp，或超限且无法缩放的 JPEG/PNG | 调用 `Read` | 不附图片，返回文字说明且不抛异常；保留占位元数据并给出可执行建议（转 PNG / 缩小） | 单元测试 |
| AC-WI-04 | 模型 `capabilities.vision === false` | `Read` 图片后发请求 | 文本含「图片未附加：当前模型不支持视觉输入」；images 为空；请求中没有 `image_url` | 单元测试 + Provider 请求断言 |
| AC-WI-05 | vision 未设置（默认）或 true | `Read` 图片后发请求 | OpenAI 兼容与 Anthropic 请求均按既有契约出现 `<tool_image call_id="…"/>` 文本 + `image_url` 内容块，且排在所属工具结果之后；媒体 100 张上限与淘汰行为不变 | 单元测试（`src/core/test/`、`src/provider/test/`） |
| AC-WI-06 | 文本文件读取、offset/limit、二进制拒绝、目录/不存在、读后未改先改的 fingerprint 校验 | 回归现有用例 | 行为与现状一致，旧断言（文本分支）通过 | 回归 |
| AC-WI-07 | 图片工具结果进入事件、日志、诊断、TUI 工具卡 | 检查各出口 | 任一出口都不出现 base64；工具卡只显示附图数量（沿用 SP012 AC-TI-05 的约束） | 单元测试 / 出口检查 |
| AC-WI-08 | 真实模型 + 一张含可辨文字的测试图 | 让模型 `Read` 该图并回答图中文字 | 答案命中图中文字；记录模型、请求关联与识别结果（不记录源图与敏感字段） | 真实模型记录；未实测前记 UNVERIFIED |

## 依赖、风险与开放问题

- 依赖：SP012 `tool-image-results` 已交付的通道（校验、请求形状、持久化、预算）；`src/imaging/png.ts` 的纯 JS 缩放。
- 风险：
  - 上下文成本——每张图片按 `image_url` 进历史，会占 token/媒体配额；Read 默认不附、需要时附（如一个 `--image`/默认附图片待设计确认）需在设计阶段定。
  - JPEG 超限无法用现有纯 JS 缩放（`prepareImage` 只对 PNG 自动缩放）；JPEG 超限时只能降级文字说明。
  - 大文件读取内存开销——按通道上限（≤ 1568 边长、≤ 1,572,864 base64）预检文件大小，避免整读。
  - 现有测试 `src/workspace/test/tools.test.mjs:238` 明确断言 placeholder，需同步改。
- 开放问题：
  - `@` 上下文引用的图片是否同样附图片（`workspace/context.ts:114`），本轮先不做、后续另议。
  - Read 返回的 text 是否沿用占位前缀 + `[1 image(s) attached]` 组合文案，留给设计确认。
  - Read 图片是否要计入「只读一次」指纹/重复读取策略，需按现有 readState 机制核对。

## 批准与变更

需求文档由用户 2026-12-25 要求整理（USER_CONFIRMED）；范围与 AC 为 MODEL_PROPOSED，尚未批准设计，未实施。
