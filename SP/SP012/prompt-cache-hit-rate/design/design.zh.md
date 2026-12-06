# SP012 · 通用大模型提示词缓存优化设计

版本 v0.2（自审修订，待用户审核）｜2026-12-06｜基线 master `b737e1a`（TUI 0.12.1）｜目标产品版本 0.12.2（同轮 patch）｜拟定分支 `feature/SP012/0.12.2-prompt-cache`

需求正本：[requirements.md](../requirements.md)｜实施计划：[plan.zh.md](plan.zh.md)｜状态：[STATUS.md](../STATUS.md)｜自审记录：[review.zh.md](review.zh.md)

v0.2 修订（自审 R1–R9）：动态尾注改为**落史 + 回合内钉住**；用量累计**单点结算**防双计；`resolveSystemContext` 兼容联合类型并补子代理消费者；工具集合改**回合级冻结**（保留团队逐请求语义）；补 `agent-runtime`/trace/`/status` 消费者；OpenAI 路径不拼接 system；tracker 只喂主循环；PC-13 基线改用含易变内容场景。

范围来源：用户 2026-12-05 直接需求（USER_CONFIRMED：「缓存命中率比较低，结合参考仓库优化，做到 0.12.2」「cli 底部加缓存命中 xx.xx%，实时更新」「优化的是通用大模型」）。技术方案、阈值、AC 与任务拆分 MODEL_PROPOSED，本文为 Agent 自审对象，本轮用户要求**先审核设计与计划再实施**。

## 1. 范围与依据

### 1.1 要解决的问题

通用大模型端点（OpenAI 兼容 / Anthropic 兼容）都有前缀缓存：服务端按「system → tools → 历史对话」的顺序匹配已缓存前缀，前缀只要有一字节变化，其后全部内容按未命中计费。本仓当前把易变内容放在前缀内部，工具数组按请求过滤，因此多轮会话里经常整段失效；同时适配器丢弃了缓存用量字段，界面上也无法看到命中情况。

参考实现（`buding-worker-space`）与运行平台（`deepseek-harness`）分别解决了这两个问题的一半：前者用前缀分层、单一消息级断点、断裂检测和压缩复用前缀把命中率做上去；后者用「未缓存输入 / 缓存读取 / 缓存写入」三桶与「缓存读取 ÷ 账单输入」的口径把命中率算清楚并在界面上显示。本轮读机制、独立实现，两者效果都要。

### 1.2 明确不做

- 第一方 Anthropic 专有特性：1h TTL、`scope: 'global'`、服务端 `defer_loading` / tool_reference、cache_edits 微压缩。本仓端点是通用网关，发了会被剥离或 400。
- 控制服务端缓存容量、TTL、淘汰：只能观测与归因。
- 跨会话 / 跨进程共享缓存、遥测上报、把缓存目录写入仓库。
- 改动三档权限、审批语义、命令语义、压缩触发阈值、工具行为。
- Desktop / VS Code / 远程 / IM 端展示。

### 1.3 保留行为

三档权限与审批、`~/.budingx` 数据根、Core 的 IO 边界、模块依赖方向与运行时依赖白名单（`ink`/`react`/`string-width`）、既有命令与无头事件流、旧转录可读。

## 2. 当前状态（已核对的事实）

### 2.1 请求组装

- `src/core/session.ts:1691` `buildRequest`：`messages = normalizeForApi(...)`，随后在 `:1751` 把一条 system 消息 **unshift** 到最前；该消息内容 = 身份说明 + `snapshot.model` + `extraContext`，而 `extraContext`（`:1740-1750`）由 `resolveSystemContext()`（项目指令 + 技能目录）、hook 上下文、`toolSearch.notice()`、`browserInstructions` 拼接。**易变内容位于前缀内部**，任何一项变化都会让 system 之后全部失效。
- `src/tui/runtime.ts:569-577` `resolveProjectContext` 每次请求重新读盘（`loadProjectInstructionsSync`）并重建技能目录；内容相同则字节相同，但文件变化、`/reload-skills`、MCP 状态都会改变文本。
- `src/core/tool-search.ts:199-205` `notice()` 把延迟工具名清单拼进 system；`:192-198` `filter()` 在发现后把工具加入 tools 数组（池顺序 + ToolSearch 结尾），**tools 段随发现过程增长**。
- `src/core/session.ts:1760-1766` 工具数组按 `turn.allowedSkillTools`、`turn.humanRequest`（`:1762` `availableForRequest`）过滤；`src/tui/team-host.ts:480` 用当前用户文本决定是否下发 Agent 工具；`src/core/session.ts:2730-2731` 通知回合会把 `humanRequest` 置空，**同一回合内工具集合可能变化**。
- `src/core/normalize.ts` 是纯投影，不改写历史（append-only 成立）；但 `preserveToolReasoning` 依模型而变（`:108-118`），`vision=false` 时把图片换成文本占位（`:31-32`），属已知失效点。
- `src/core/session.ts:1695-1699` 每次 `buildRequest` 都调用 `resolveReasoningEffort()`，回合内 `/effort` 改动会改变请求参数。

### 2.2 用量链路

- `src/core/events.ts:82-85` `Usage` 只有 `inputTokens` / `outputTokens`；`message_completed`（`:196-201`）与 `turn_finalized`（`:140-153`）携带它。
- `src/provider/openai.ts:372-377` 只读 `prompt_tokens` / `completion_tokens`；`prompt_tokens_details.cached_tokens` 被丢弃（`:341-346` 的类型声明里也没有该字段）。
- `src/provider/anthropic.ts:351-354` 只读 `message_start.usage.input_tokens`；`cache_read_input_tokens` / `cache_creation_input_tokens` 被丢弃；`:392-394` 只读 `output_tokens`。
- `src/core/session.ts:1890-1896` 累加 `totalUsage`；`src/tui/runtime.ts:976-988` 用 `session.usage.inputTokens` 当上下文占用；`src/tui/commands.ts:749-760` `/cost` 只按输入/输出两档计价。
- `src/tui/render/statusline.ts:13-18` 已声明 `cache_creation_input_tokens` / `cache_read_input_tokens` 契约字段，`src/tui/app.tsx:336-339` 从未填充（既有契约缺口）。

### 2.3 页面与压缩

- 页脚元信息行：`src/tui/app.tsx:2418-2445`，右组为 `effortLabel`（`:564-566`）与 `contextLabel`（`:553-562`）；上下文用量 `contextInfo` 只在 `frame.status.state` / 转录长度变化时刷新（`:293-303`）。
- 压缩：`src/core/session.ts:1510-1574` 先探测可裁剪区间，再由 `generateCompactionSummary`（`:1581`）用**独立请求**（自有 system/提示词）生成摘要；`src/core/context-budget.ts:429-456` 把摘要插到历史**头部**，压缩后前缀整体重置。
- 摘要请求不带会话的 system 分段与 tools，等于每次压缩都冷启动一次大请求。

### 2.4 参考事实（只读，用于对照机制）

| 机制 | 参考位置（buding-worker-space） | 本仓是否可照搬 |
| --- | --- | --- |
| 系统提示分静态段 / 动态段，用边界标记切分，动态段不进缓存前缀 | `src/constants/prompts.ts:560-577`（边界常量 `:114-115`）、`src/utils/api.ts:321-410` | 可以，改为本仓两段式 + 尾注 |
| 工具 schema 承载缓存标记，额外工具追加在标记之后，避免翻转 churn | `src/services/api/claude.ts:1437-1448`、`src/utils/api.ts:211-230` | 部分：断点放最后工具 |
| 每请求只有**一个**消息级 cache_control，落在最后一条消息，使前缀逐回合延长 | `src/services/api/claude.ts:3156-3186` | 可以 |
| 动态请求头「一旦发出即整会话保持」（sticky latch），`/clear`、`/compact` 才清 | `src/services/api/claude.ts:1457-1474` | 可以（本仓为 effort/工具集合/参数冻结） |
| 缓存断裂检测：system/tools/per-tool 哈希、cache_control 哈希、model/effort/betas、上次 cache_read；丢弃 ≥2000 token 才告警 | `src/services/api/promptCacheBreakDetection.ts:28-120,160-419` | 可以（简化到本仓字段） |
| usage 归一：`input_tokens` 不含缓存读，OpenAI 计入总量需减去 | `src/services/api/emptyUsage.ts`、`src/server/proxy/transform/usage.ts:21-41` | 可以 |
| 压缩请求复用主会话缓存前缀（forked-agent 路径），否则实测 98% miss | `src/services/compact/compact.ts:463-470,797-890` | 可以（摘要请求复用 system/tools） |
| OpenAI 兼容路径用会话身份派生稳定 `prompt_cache_key`，绝不生成 UUID | `src/server/proxy/promptCacheKey.ts` | 可选，默认关闭 |
| 工具延迟加载用服务端 `defer_loading`，tools 数组保持稳定 | `src/services/api/claude.ts:1283-1307` | **不可照搬**（网关不支持），改用客户端稳定化 |

运行平台（`deepseek-harness`）对照：

| 机制 | 参考位置 | 本仓采纳 |
| --- | --- | --- |
| 用量三桶不相交：`inputTokens`（未缓存）+ `cacheReadTokens?` + `cacheWriteTokens?` + `totalTokens?`；账单输入 = 三者之和 | `packages/llm/llm/src/types.ts:174-196` | 采纳为 Core `Usage` 契约 |
| 适配器把合计型 `prompt_tokens` 减去缓存读/写；DeepSeek 映射 `cache_read_input_tokens → cacheReadTokens` | `packages/llm/llm-deepseek/src/translate.ts:36,159` | 采纳 |
| 命中率 = 缓存读取 ÷ 账单输入；部分命中绝不四舍五入成 100%，用最低必要精度；`缓存命中 {percent}%` 文案 | `packages/client/ui-chat/src/client/chat/token-format.ts:38-100`、`StatsPills.tsx:102-120`、`TurnUsagePanel.tsx:34-92`、`locale.ts:84` | 采纳口径与文案 |
| 请求侧压力 = 未缓存 + 读 + 写 | `packages/llm/token-meter/src/usage-projection.ts:77-79` | 采纳（上下文占比口径） |

## 3. 方案总览

```text
              ┌──────────────────────────── 每轮请求 ────────────────────────────┐
缓存前缀（稳定）│ S1 静态身份与规则   S2 会话稳定上下文（项目指令 + 技能目录）      │
              │ T1 工具（固定顺序；发现集只增、按名排序；描述快照）              │
              │ H  历史消息（append-only 投影）                                 │
              └──────────────────────────────────────────────────────────────┘
缓存断点      │ S2 末尾 · 最后一个工具 · 最后一条消息（Anthropic 协议，≤3）      │
尾部（易变）  │ D  动态上下文块 = hook / 延迟工具清单 / 浏览器说明 / 局部指令    │
              └──────────────────────────────────────────────────────────────┘
观测          ProviderEvent(usage) → Core Usage 三桶 → SessionEvent(usage) ─┬→ 页脚「缓存命中 xx.xx%」
                                                                          ├→ /cost /status /stats
                                                                          └→ 断裂检测（指纹 + 上次命中）
```

责任划分：

- **provider**：把两种协议的 usage 归一成三桶（协议知识留在 provider，与既有「只做协议适配」一致）；按协议决定是否发缓存断点及其位置；请求被 400 拒绝时降级重试。
- **core**：命中率数学、前缀指纹与断裂检测、前缀分段的组装规则（把动态上下文移出 system）、回合内参数冻结、压缩摘要请求复用前缀、用量事件。
- **tui**：页脚实时渲染、`/cost` `/status` `/stats` 展示、状态栏字段填充、上下文占比改用账单输入。

## 4. 决策与备选

| ID | 决策 | 备选 | 理由 |
| --- | --- | --- | --- |
| D1 | `Usage` 用三桶不相交契约（未缓存输入 / 缓存读取 / 缓存写入），字段缺省为 `undefined` | 保留 `inputTokens` 含缓存的旧语义，另加 `cachedTokens` | 两种协议的「输入」含义相反（Anthropic 不含缓存、OpenAI 含缓存），只有拆桶才能同时表达；与运行平台一致，命中率分母无歧义 |
| D2 | 命中率 = 缓存读取 ÷（未缓存 + 读 + 写），**请求级**展示在页脚 | 会话累计；或只用「读 ÷ 总输入」 | 页脚是「当前这一轮」的状态，与截图口径一致；累计值放 `/cost`、`/stats` |
| D3 | system 拆成 S1/S2 两段稳定前缀，易变内容改为**最后一条 user 消息的上下文块** | 仍放 system 末尾（不改变前缀长度但仍在缓存前缀内，等于无效）；或作为第二条 system 消息追加在历史前（破坏前缀） | 供应商按 system→tools→history 顺序匹配，只有把易变内容放到历史尾部才真正不破坏前缀 |
| D4 | 工具段稳定化：固定注册顺序 + 发现集只增 + 名称排序 + 描述快照 + 会话级锁存 | 继续按请求过滤（现状） | 参考实现靠服务端 defer_loading 保持 tools 稳定；网关不支持时只能客户端保证「不必要不变」 |
| D5 | `availableForRequest` 保留逐请求语义，但**回合开始求值一次并冻结进快照**；跨回合真实变化才改变工具集合并归因 | 会话级锁存（v0.1）；继续逐迭代过滤 | 会话级锁存会改变团队「本条请求是否并行派发」语义（`team-host.ts:480`）；回合级冻结既消除回合内抖动又保留语义（自审 R4） |
| D6 | 回合开始冻结 model / effort / thinking；`/effort` 在下一回合生效 | 立即生效 | 立即生效会让回合内每次迭代的前缀不同；用户感知差异极小 |
| D7 | Anthropic 协议默认发 3 个断点（S2 末、最后工具、最后消息），400 时一次降级重试；OpenAI 协议不发额外字段 | 全协议发送；或全部不发 | Anthropic 系端点必须显式断点才有缓存；OpenAI 兼容端点自动前缀缓存，额外字段可能被拒 |
| D8 | 压缩摘要请求复用主会话 S1/S2 与 tools，被裁剪历史作历史、摘要指令作最后 user 消息 | 维持独立摘要请求 | 参考实测不共享前缀时 98% miss；复用后摘要请求几乎只付指令 token |
| D9 | 断点位置变化（每回合最后一条消息移动）不作为「断裂」告警；只有 system/tools/model/effort/压缩引起的变化才归因 | 把断点也算进指纹 | 断点是「延长缓存」的机制，逐回合移动是设计预期 |
| D10 | OpenAI `prompt_cache_key` 默认不发送，档案显式开关 | 始终发送会话 ID | 部分网关对未知字段 400；默认关闭更稳，开关留给支持的路由 |

## 5. 详细设计

### 5.1 用量契约与归一（PC-01）

`src/core/events.ts`：

```ts
export type Usage = {
  /** 未缓存输入（不含缓存读取与缓存写入）。 */
  inputTokens?: number
  outputTokens?: number
  /** 命中缓存而被读取的输入 token。 */
  cacheReadTokens?: number
  /** 写入缓存的输入 token（Anthropic 语义；OpenAI 兼容端点通常缺省）。 */
  cacheWriteTokens?: number
  /** 供应商给出的总 token（若提供）；不用于命中率分母。 */
  totalTokens?: number
}
```

归一规则（`src/provider/anthropic.ts`）：

- `input_tokens` → `inputTokens`（协议本身已排除缓存读取，**不再相减**）。
- `cache_read_input_tokens` → `cacheReadTokens`，`cache_creation_input_tokens` → `cacheWriteTokens`（两者出现在 `message_start.usage`，部分端点也在 `message_delta` 重复）。
- `output_tokens` → `outputTokens`（`message_delta` 覆盖）。
- 字段缺失保持 `undefined`，不做 0 填充。

归一规则（`src/provider/openai.ts`）：

- `prompt_tokens` 为**总输入**（含缓存），`prompt_tokens_details.cached_tokens`（回退 `input_tokens_details.cached_tokens`）为缓存读取。
- `inputTokens = max(0, prompt_tokens − cached_tokens)`；`cacheReadTokens = cached_tokens`（仅当字段存在）；`cacheWriteTokens` 保持缺省；`totalTokens = usage.total_tokens`。
- 只有 `completion_tokens` 时仍产出 `outputTokens`，其余缺省。

不变量（Core 断言与测试）：若三桶均存在，`inputTokens + cacheReadTokens + cacheWriteTokens` 必须等于供应商账单输入；Anthropic 侧等于 `input_tokens + cache_read + cache_creation`，OpenAI 侧等于 `prompt_tokens`。

### 5.2 命中率、展示与实时更新（PC-02、PC-03）

新增 `src/core/prompt-cache.ts`（纯函数，零 IO）：

- `billedInputTokens(usage): number | undefined`：三桶和，全部缺省时 `undefined`。
- `cacheHitRate(usage): number | undefined`：`cacheReadTokens ÷ billedInputTokens`；分母 0 或缺省时 `undefined`。
- `formatCacheHitPercent(read, billed, decimals = 2): string | null`：**诚实取整**——整数/两位小数四舍五入到 100 但并非全命中时，改用能区分的最低精度（例如 `99.87`），全命中返回 `100`；实现为整数比较，不用浮点累加。本仓默认两位小数（用户要求 `xx.xx%`），与运行平台的「不把部分命中显示成 100%」纪律一致。

事件与状态：

- `ProviderEvent` 增加 `{ type: 'usage'; usage: Usage }`：provider 解析到 usage 帧就发（Anthropic 的 `message_start` 很早，OpenAI 在末尾的 usage 帧），`message_completed` 仍携带最终 usage。
- `SessionEvent` 增加 `{ type: 'usage'; turnId: string; usage: Usage; cache?: { hitRate?: number; billedInputTokens?: number } }`；`src/core/session.ts` 在转发 provider 事件时发出，供 TUI 即时刷新。渲染 reducer 有 `default` 分支（`reducer.ts:462`），新事件不破坏既有帧。
- **单点结算不变量（自审 R2）**：`totalUsage`、子代理 `record.tokens`、预算判定、`turn_finalized.usage` 只在 `message_completed` 结算一次；流中 `usage` 事件只更新 `lastUsage` 与页脚，不累计。取消/失败/重试中的半途 usage 不进任何累计，避免双计与把取消当失效。
- TUI：`src/tui/app.tsx` 增加 `cacheInfo` 状态（最近一次请求的 `hitRate`），`src/tui/render/footer.ts`（拟新增纯函数）生成 `缓存命中 42.31%`；无缓存字段时返回 `undefined`（不显示占位）。位置：页脚右组，`effortLabel · 缓存命中 42.31% · contextLabel`。宽度不足时按优先级省略：先去掉 effort 的 `/effort` 后缀，再去掉命中率，上下文占比最后保留；窄于 60 列时只保留上下文占比。

### 5.3 前缀分层与稳定化（PC-04、PC-05、PC-06）

`buildRequest` 改造（Core，`src/core/session.ts`）：

1. system 段拆为两块：
   - **S1 静态**：身份与规则（含模型 ID 回答规则）。会话内字节不变。
   - **S2 会话稳定**：项目指令 + 技能目录 + 局部指令根说明。宿主回调类型改为 `() => string | { key: string; text: string } | undefined`（兼容旧字符串返回，Core 对字符串取哈希作 key）；Core 只在 `key` 变化时替换 S2，并记录缓存事件（原因 `project_context`）。消费者三处同步：`session.ts:147`、`runtime.ts:592`、`agent-runtime.ts:401`（子代理把 agent 定义指令归入该子会话 S2，返回 keyed 对象）（自审 R3）。
2. 动态上下文（hook 上下文、`toolSearch.notice()`、`browserInstructions`、技能限制说明）不再进 system，改为 `context` 块（source 前缀 `runtime:`）。**落史 + 回合内钉住（自审 R1）**：在回合开始与边界 A 排队注入时各生成一次，追加到当时触发消息的 blocks 并经 `recordMessage` 持久化；回合内所有迭代复用同一份，不重算「最后一条 user」。若只投影不落史，下一轮旧消息上的块会消失/移动，历史前缀字节变化、缓存照样失效。显示纪律沿用技能 `skill:` 块先例（`normalize.ts:51-57`）：不回显为用户输入。附带：动态块落史后进入 `context-budget` 估算（`session.ts:1520` 只算 messages），压缩触发略提前，已登记风险。
3. 回合快照：`ActiveTurn` 增加 `effort`、`thinkingEnabled`、`toolSetKey`，`buildRequest` 只读快照（PC-06）。
4. 工具段：`request.tools` 由 `resolveTurnTools(turn)` 产出——顺序 = 工具注册顺序；延迟发现集 = 会话累计集合，按名称排序后插入到「注册顺序中的原位置」，不追加到末尾；`availableForRequest` **回合开始求值一次冻结**（D5），执行层守卫（`session.ts:2203`）不变。ToolSearch 是否启用、MCP 工具是否延迟，在**会话开始**判定一次（`src/tui/runtime.ts` 构造时），不随每请求的 `contextWindow`/`mcpPending` 重算。
5. 工具描述快照：首次构建时对每个工具取 `summary`（优先）或 `describe({})`，缓存为字符串并复用；`describe` 含状态信息的工具（审计后列清单）强制使用静态 `summary`。
6. MCP 工具变化：连接/断开时重建工具表，但保持已存在工具的相对顺序；新工具按注册顺序插入。变化记录为缓存事件（原因 `tools`）。

分段为多块 system 后，Core 产出两条 `role:'system'` 消息。**Anthropic 适配器**停止 join（现 `anthropic.ts:111-116,164`），改为 `system` blocks 数组以承载 S2 断点；**OpenAI 适配器原样透传两条 system**（现 `openai.ts:201-205` 即透传，不做拼接，字节稳定即可）；T1 探针验证端点接受多条 system，拒绝时 OpenAI 路径回退单条拼接（仍字节稳定）（自审 R8）。

### 5.4 缓存断点（PC-07）

- Anthropic 适配器（`src/provider/anthropic.ts`）：`system` 从字符串改为 `[{type:'text',text:S1},{type:'text',text:S2,cache_control:{type:'ephemeral'}}]`（S2 为空时断点落在 S1）；最后一个工具对象加 `cache_control`；消息数组中**仅**最后一条消息的最后一个内容块加 `cache_control`（纯文本消息转成单块数组）。断点总数 ≤3。
- 开关：档案字段 `promptCache?: 'auto' | 'off'`（默认 `auto`，即 Anthropic 协议开启、OpenAI 协议不适用）；环境变量 `BUDINGX_PROMPT_CACHE=off` 强制关闭（排障与网关兼容）。
- 降级：若带 `cache_control` 的请求返回 400，且响应体提示 `cache_control` / `Extra inputs are not permitted` 一类信息，去掉全部断点重发一次（与既有 `thinking` 400 降级同一纪律，`src/provider/anthropic.ts:236-250`），并在结果中标记 `cacheDegraded`，不发第二次降级。
- OpenAI 兼容：不发断点；档案显式开启 `promptCacheKey: true` 时发送 `prompt_cache_key = 会话 ID`（稳定值，绝不每次生成）。

### 5.5 断裂检测与归因（PC-08、PC-10）

`src/core/prompt-cache.ts` 增加 `createCacheTracker()`（纯内存、按会话实例、无 IO）：

- 入参快照：`systemKey`（S1+S2 的 SHA-256）、`toolsKey`（名称/描述/schema 规范化后的 SHA-256）、`model`、`effort`、`revision`（压缩/清理计数）。
- 出参：`{ previousCacheRead, fingerprintChanged: 'none' | 'system' | 'tools' | 'model' | 'effort' | 'compacted', dropRatio, warn?: CacheWarning }`。
- 告警条件：指纹为 `none`，且 `cacheRead` 相对上次下降 ≥50% 或绝对下降 ≥2000 token，且上次 `cacheRead ≥ 2000`（避免冷启动噪音）→ `stale` 告警「前缀未变但未命中：可能是 TTL 过期或服务端回收」。
- 指纹变化 → 一条 `notice`（level `info`）归因「缓存前缀变更：<原因>」；压缩后重置基线（`revision++`，`previousCacheRead = undefined`）。
- 输出仅为 `SessionEvent.notice`（既有通道，`src/core/events.ts`），不写文件、不发网络。
- **喂入范围（自审 R9）**：tracker 只由主循环请求路径（`runTurn`/`buildRequest`）喂入；`/btw` 旁路（`session.ts:1408`）、输入建议（`suggestion.ts:161`）、压缩摘要（`session.ts:1541`）各自独立前缀，不参与指纹比较；压缩通过 `cacheBaselineReset` 事件重置基线。

### 5.6 压缩与缓存协作（PC-09、PC-10）

- `generateCompactionSummary`（`src/core/session.ts:1581`）改为复用主会话前缀：`system` 用当前 S1/S2，`tools` 用当前 tools（同一快照），`messages` = 被裁剪历史 + 最后一条 user 消息（摘要指令）。摘要指令文本与现有实现一致，不新增协议字段。
- 压缩完成事件增加 `cacheBaselineReset: true`；`CacheTracker` 收到后清基线。
- 摘要请求失败/中断的既有回退（确定性裁剪）不变。
- 不做局部压缩（partial compact）与摘要前置/后置策略切换：本轮只做「复用前缀 + 基线重置」。

### 5.7 统计、计费与状态栏（PC-11）

- `src/core/session.ts`：`totalUsage` 扩为四桶（`uncachedInputTokens`、`outputTokens`、`cacheReadTokens`、`cacheWriteTokens`）+ `requests`；`usageTotals` 保持旧字段以兼容既有消费者（`inputTokens` 改为账单输入 = 三桶和，另加三桶字段）。累计只在 `message_completed`（§5.2 不变量）。
- **其余 `inputTokens` 消费者同步（自审 R6/R7）**：`agent-runtime.ts:530` 子代理 `record.tokens` 改账单输入 + 输出（否则缓存读取不计入预算，预算判定变松）；`session.ts:1269-1272` 与 `side-question.ts:49-52` 的 Langfuse `usage_details` 报账单输入并附三桶明细；`status-report.ts:63`「输入 token」标签改「账单输入」；`stats.ts:22,37` 增缓存桶。
- `/cost`（`src/tui/commands.ts:749`）：显示「未缓存输入 / 缓存读取 / 缓存写入 / 输出 / 命中率」；档案有 `cacheReadPricePerMillion` 时按三档计价，否则回退输入价并在输出中标注「按输入价估算」。价格字段进入 `src/storage/config-store.ts` 的模型档案（可选、向后兼容）。
- `/status`（`src/tui/diagnostics/status-report.ts`）：Usage 页增加命中率与三桶。
- `/stats`（`src/tui/diagnostics/stats.ts`）：`ModelUsage` 增 `cacheRead`、`cacheWrite`，按日聚合保持旧数据兼容（旧转录缺字段按 0 计）。
- 状态栏：`src/tui/app.tsx:336-339` 填充 `currentUsage.cacheCreationInputTokens` / `cacheReadInputTokens`（`src/tui/render/statusline.ts:84-89` 已声明）。

### 5.8 上下文占比口径迁移（PC-11 附带）

`src/tui/runtime.ts:977` 现用 `session.usage.inputTokens` 表示上下文占用。三桶化后必须改为**账单输入**（未缓存 + 读 + 写），否则切换后占比会突然下降。`src/tui/panels.tsx:168` 的估算回退不变。回归用例覆盖「同一次请求前后占比不变」。

### 5.9 错误、取消、恢复与降级

| 场景 | 行为 |
| --- | --- |
| 端点不返回 usage | 三桶缺省；页脚不显示命中率；诊断不发告警（无可比数据） |
| 断点被 400 拒绝 | 去掉断点重试一次；成功则记录降级；再次失败按既有错误分类终止 |
| 流中断/取消 | 不产生伪 usage；`cacheRead` 不更新，避免把取消当失效 |
| 旧转录恢复 | `usage` 缺新字段照常读取；`CacheTracker` 首次请求不告警 |
| 切换模型 | 指纹变化归因 `model`；页脚立即反映新请求 |
| `/clear`、`/compact` | 重置指纹与基线；压缩事件带 `cacheBaselineReset` |
| 网关剥离 `cache_control` 但返回 200 | 命中率可能为 0：`stale` 告警会说明「前缀未变仍未命中」，并在 `/status` 标注协议与断点状态 |

### 5.10 兼容性

- 事件与类型：新增字段全部可选；旧消费者（`/status`、`/stats`、statusline、headless JSON）不破坏。无头 `stream-json` 若已输出 usage（`src/tui/headless.ts`），只增加字段不删除。
- 请求体：OpenAI 协议不新增字段（除非显式开启 `promptCacheKey`）；Anthropic 协议新增标准 `cache_control`，可关闭。
- 数据：不新增用户数据文件；不改 `~/.budingx` 布局；转录新增可选字段。
- 依赖：不新增运行时依赖；模块边界脚本无需改白名单。

## 6. 变更集

| 文件 | 动作 | 说明 |
| --- | --- | --- |
| `src/core/events.ts` | 改 | `Usage` 三桶；新增 `usage` ProviderEvent / SessionEvent |
| `src/core/prompt-cache.ts` | 新增 | 命中率、诚实取整、账单输入、指纹与断裂检测、缓存事件类型 |
| `src/core/session.ts` | 改 | `buildRequest` 分段与动态尾注（落史+钉住）；回合快照；工具集合回合级冻结；摘要请求复用前缀；用量单点累计；trace 账单输入；压缩事件字段 |
| `src/core/agent-runtime.ts` | 改 | 子代理 `resolveSystemContext` 返回 keyed 对象（S2）；`record.tokens` 改账单输入（自审 R3/R6） |
| `src/core/side-question.ts` | 改 | Langfuse `usage_details` 报账单输入 + 三桶明细（自审 R7） |
| `src/core/provider.ts` | 改 | `ProviderEvent` 增加 `usage` |
| `src/core/context-budget.ts` | 不改（仅断言） | 摘要插入位置保持现状；动态块落史后估算略增（风险已登记） |
| `src/provider/openai.ts` | 改 | 解析 `prompt_tokens_details.cached_tokens`；可选 `prompt_cache_key`；**两条 system 原样透传，不拼接**（自审 R8） |
| `src/provider/anthropic.ts` | 改 | system 改 blocks 数组（停止 join）+ `cache_control` 断点；解析缓存字段；400 降级 |
| `src/tui/runtime.ts` | 改 | 会话开始锁存 ToolSearch/工具表；上下文占比改账单输入；状态栏字段 |
| `src/tui/render/footer.ts` | 新增 | 页脚片段组合（含命中率、优先级截断） |
| `src/tui/app.tsx` | 改 | `usage` 事件 → `cacheInfo` 状态 → 页脚；状态栏字段填充 |
| `src/tui/commands.ts` | 改 | `/cost` 三档与命中率 |
| `src/tui/diagnostics/status-report.ts`、`stats.ts` | 改 | `/status`、`/stats` 展示 |
| `src/storage/config-store.ts`、`profiles.ts` | 改（可选字段） | `promptCache`、`promptCacheKey`、缓存单价 |
| `src/tui/test/*`、`src/core/test/*`、`src/provider/test/*` | 新增/改 | 单元与 faken TTY 用例（见计划） |
| `scripts/testing/live-prompt-cache.mjs` | 新增 | 真实端点基线/复测探针（opt-in、预算上限、脱敏回执） |
| `PRODUCT.md`、`src/tui/README.md` | 改 | 用户可见变化：页脚命中率、`/cost` 口径、缓存相关配置 |

来源与许可：本设计只读参考仓机制；不复制其代码、提示词或类型。运行平台用量口径为公开实现事实，本仓独立编写数学与事件。无新增第三方依赖。

## 7. AC 映射

| AC | 设计节 | 主要证据层 |
| --- | --- | --- |
| PC-01 | 5.1 | 适配器单测（两种协议的 usage fixture） |
| PC-02 | 5.2 | 纯函数单测（边界：0 分母、99.995%、全命中） |
| PC-03 | 5.2 | 伪 TTY 渲染断言 + 真实终端人工 smoke |
| PC-04 | 5.3 | 请求体断言（连续两轮 system 前两段字节一致、动态块位于尾部） |
| PC-05 | 5.3 | 请求体断言（tools 序列化哈希稳定）+ 发现/团队场景用例 |
| PC-06 | 5.3 | 请求体断言（回合内 `/effort` 不改变本回合参数） |
| PC-07 | 5.4 | 请求体断言（断点数量与位置）+ 400 降级用例 |
| PC-08 | 5.5 | 纯函数单测 + 会话事件断言 |
| PC-09 | 5.6 | 摘要请求体断言（system/tools 与主请求一致） |
| PC-10 | 5.5、5.6 | 事件与 tracker 单测 |
| PC-11 | 5.7、5.8 | 命令输出断言 + 状态栏 JSON 断言 + 上下文占比回归 |
| PC-12 | 5.10 | 旧转录 fixture、缺字段端点用例、全量回归 |
| PC-13 | 6（探针）、计划 T11 | 真实端点多轮回执（L3） |
| PC-14 | 计划 T12 | `npm test`、边界、`pack-smoke`、`merge:gate` |

## 8. 参考对照点与偏离

对照点（行为锚点，非代码）：

1. 系统提示分段与「动态内容不进缓存前缀」：参考 `prompts.ts` 边界 + `splitSysPromptPrefix`；本仓 S1/S2 + 尾部动态块。
2. 单一消息级断点：参考 `claude.ts:3156-3186`；本仓同样只放一个，且不因断点移动判定断裂。
3. 工具 schema 承载标记且顺序稳定：参考 `api.ts:211-230`；本仓断点放最后工具，顺序改为注册顺序 + 发现集稳定插入。
4. 断裂检测：参考 `promptCacheBreakDetection.ts`；本仓保留「指纹 + 上次命中」核心，去掉遥测、diff 落盘、beta/TTL 字段。
5. 压缩复用前缀：参考 `compact.ts:463-470`；本仓摘要请求复用 system/tools。
6. 用量三桶与命中率口径：运行平台 `llm/src/types.ts:174-196`、`token-format.ts:38-100`；本仓采纳。

有意的偏离及理由：

| 偏离 | 理由 |
| --- | --- |
| 不做服务端 `defer_loading`、`tool_reference` | 通用网关不支持；改用客户端「只增 + 排序 + 锁存」 |
| 不做 1h TTL / `scope: 'global'` | 第一方专有，通用端点会 400 或剥离 |
| 不做 cache_edits 微压缩 | 需要供应商私有协议；本轮压缩只做前缀复用 |
| 不做遥测与 diff 落盘 | 本仓无遥测设施，用户数据最小化 |
| 断点默认 3 处（参考为 1 消息级 + 系统/工具各 1） | 与参考等价；上限受 Anthropic 每请求 4 个断点约束，留一个余量 |
| OpenAI 协议默认不发 `prompt_cache_key` | 网关兼容优先；支持的路由由档案显式开启 |

## 9. 风险与开放项

| 风险 | 影响 | 缓解 |
| --- | --- | --- |
| 动态上下文移到尾部后，部分模型对尾部上下文权重更敏感 | 指令遵循可能变化 | 动态块沿用 `<file_context>` 同构的结构化包装；真实模型回归覆盖 hook/浏览器/技能限制三种场景 |
| 通用网关拒绝多条 system 消息 | OpenAI 路径请求失败 | T1 探针验证；拒绝时回退单条拼接（仍字节稳定）（自审 R8） |
| 动态块落史进入压缩估算 | 压缩触发略提前 | 不改变阈值公式；已登记；估算本就忽略 system/tools，增量有限 |
| 团队工具集合跨回合翻转 | 断一次前缀 | 语义必需，不做会话级锁存；指纹归因 `tools`（自审 R4） |
| Anthropic 兼容网关对 `cache_control` 返回 400 | 请求失败 | 一次性降级去掉断点；`promptCache: off` 可全局关闭 |
| 工具描述快照导致 MCP 工具描述更新不及时 | 描述短暂陈旧 | 会话内可接受；`/reload` 或重连时重建快照并记录缓存事件 |
| 三桶化改变上下文占比口径 | 用户看到百分比变化 | 改为账单输入（总输入），并在 `PRODUCT.md` 说明口径；回归断言同请求前后一致 |
| 命中率受服务端 TTL/淘汰影响，客户端无法保证 | PC-13 门槛可能未达 | 探针记录真实数据；未达门槛时如实记录 UNVERIFIED 与原因，不用 fixture 冒充 |
| 缓存断点移动被误判成断裂 | 噪音告警 | D9：断点不入指纹；告警阈值 ≥2000 token |

开放项（随本文审阅）：页脚命中率的优先级截断顺序、是否在窄终端保留两位小数、`promptCache` 默认值是否在 0.12.2 就提供配置项（当前方案：提供，默认 `auto`）。

## 10. 验证与证据分层

| 层 | 内容 | 判定 |
| --- | --- | --- |
| L0 纯函数 | 命中率/取整/指纹/归因/工具序列化稳定 | 单测红→绿 |
| L1 请求体 | 两种协议的 body 断言（分段、断点、工具顺序、压缩复用、降级重试） | 适配器与会话单测 |
| L2 伪 TTY | 页脚实时更新、无数据不显示、窄宽截断、`/cost` `/status` `/stats` 输出 | `mount-tty` harness |
| L3 真实端点 | 3 轮真实请求的 usage 回执与命中率 | opt-in 探针，脱敏记录 |
| L4 制品 | `npm test`、边界、`pack-smoke`、`merge:gate`、dry-run | 退出码与报告 |

## 11. 版本与发布

- 0.12.0 已发布、0.12.1 已发布；本轮为 SP012 同轮修复 → **0.12.2 patch**（`docs/versioning.md:8`）。
- 交付阶段执行 `npm run version:prepare -- patch --iteration SP012`，同步 `PRODUCT.md`、`README`、`src/tui/README`、`docs/current-status`、`docs/index`、`docs/versioning`、`docs/development`、`docs/npm-release-plan`、`docs/github-actions-npm`、本轮汇总与 STATUS，并做真实 dry-run。
- 打标签与 npm 发布仍由用户手动触发；本设计不包含这两项授权。