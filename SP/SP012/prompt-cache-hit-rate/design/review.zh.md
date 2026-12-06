# SP012 · prompt-cache-hit-rate 设计自审记录

2026-12-06 · 审查对象：[design.zh.md](design.zh.md) v0.1 → v0.2、[plan.zh.md](plan.zh.md) v0.1 → v0.2｜审查人：Agent（2026-11-17 委托自审）｜结论：**v0.1 存在 5 处必须修订的设计缺口与 4 处遗漏消费者，已在 v0.2 修订；修订后自审通过，仍待用户批准实施。**

本轮只读复核了设计引用的每一处代码位置，并额外核对了设计未覆盖的消费者。以下逐条给出发现、依据与处置。

## 1. 必须修订（阻塞级）

### R1 · 动态尾注必须落史并在回合内钉住（v0.1 §5.3 自相矛盾）

v0.1 写「动态上下文附到最后一条 user 消息」「历史中的旧动态块保持原样（append-only）」，但没有说明**是否持久化**。两种实现只有一种成立：

- 若只在 `buildRequest` 投影时附加（不落史）：第 N+1 轮请求里，第 N 轮那条 user 消息上的动态块会消失、块移到新消息上 → **历史前缀字节变化，缓存照样整段失效**，与本轮目标直接冲突。
- 若落史：必须在注入时把动态块写进历史（`recordMessage`），且**整个回合钉在同一条消息上**。v0.1 的「最新一条 user 消息」在回合内会被排队注入（`session.ts:2730` 边界 A）改变，逐迭代重算「最后一条」同样会让块在回合内移动 → 前缀断裂。

处置（v0.2 §5.3）：动态块在**回合开始**与**边界 A 注入**时各生成一次，作为 `context` 块（source 前缀 `runtime:`）追加到当时触发消息的 blocks 并落史；回合内所有迭代复用同一份，不再重算位置。既有先例：技能正文已经以 `skill:` context 块落史且不回显为用户输入（`normalize.ts:51-57`、SP009 技能显示），`runtime:` 块沿用同一显示纪律。附带影响：`context-budget` 的估算只算 `this.messages`（`session.ts:1520`），动态块落史后会被计入估算，压缩触发略提前，属可接受且已写入风险。

### R2 · 用量累计必须单点结算，否则双计（v0.1 §5.2 未定义）

v0.1 新增流中 `usage` 事件，又保留 `message_completed.usage`。现有累计在 `message_completed`（`session.ts:1892-1896`）；若新事件也累计，`totalUsage` 与 `/cost` 会双计。Anthropic 的 `message_start` 很早就带 usage，流中途失败重试还会再来一次。

处置（v0.2 §5.2）：**累计只发生在 `message_completed`**（含 `agent-runtime.ts:529-530`）；流中 `usage` 事件只更新 `lastUsage` 与页脚显示，不进 `totalUsage`、不进子代理 `record.tokens`、不触发预算判定。取消/失败回合不产生结算，与现状一致。

### R3 · `resolveSystemContext` 签名变更漏了两个消费者（v0.1 §6 变更集不全）

v0.1 把宿主回调改为返回 `{key,text}`，但真实消费者有三处：`session.ts:147`（类型）、`runtime.ts:592`、**`agent-runtime.ts:401`（子代理把 agent 指令与项目上下文拼成字符串）**。只改前两处会让子代理编译失败或 S2 失效。

处置（v0.2 §5.3/§6）：类型改为 `() => string | { key: string; text: string } | undefined`（兼容旧字符串返回值，Core 对字符串自行取哈希作 key）；`agent-runtime.ts` 的子代理组合改为返回 keyed 对象，agent 定义指令归入该子会话的 S2（每个 agent 会话内稳定）。变更集补 `agent-runtime.ts`。

### R4 · D5「会话级锁存」会改变团队语义，改为回合级冻结（v0.1 §4/§5.3）

v0.1 把 `availableForRequest` 改成会话级 `delegationAllowed`。但 `team-host.ts:480` 的语义是「**这一条用户请求**是否要求并行子代理」，会话级锁存会让首轮之后所有回合都带上（或都去掉）Agent 工具，改变团队行为。

处置（v0.2 D5/§5.3/PC-05）：保留逐请求判定语义，但**在回合开始求值一次并冻结进快照**；回合内工具集合恒定，跨回合仅在真实集合变化时改变，且变化被指纹归因为 `tools`。执行层守卫（`session.ts:2203`）不变。AC PC-05 措辞同步为「回合内字节一致；跨回合变化必须可归因」。

### R5 · PC-13 基线方法论错误（v0.1 plan T1/T11）

v0.1 的基线场景 A 是「完全静态 system」，而本仓现状在普通聊天里 system 也可能恰好稳定 → 基线 A2 命中率可能本来就高，「优化后 ≥60%」证明不了任何事；门槛公式「不低于基线 +30pp」在基线已 70% 时变成不可能达标的 100%。

处置（v0.2 plan T1/T11）：基线以**含易变内容的场景 B** 为代表（复刻现状把延迟清单/hook 文本放进 system）；修复后复测必须带**同样的易变内容**（此时位于尾注）。场景 A 只作上限参照。门槛改为 `max(60%, min(95%, 基线B + 30pp))`，并在回执中同时记录 A/B 两场景前后值。

## 2. 遗漏消费者与事实补正（重要）

| # | 发现 | 依据 | 处置 |
| --- | --- | --- | --- |
| R6 | 子代理 token 预算用 `inputTokens + outputTokens`；三桶化后若不改，缓存读取不计入预算 → 预算判定变松 | `agent-runtime.ts:530-532` | `record.tokens` 改为账单输入（三桶和）+ 输出；变更集补 `agent-runtime.ts`；plan T9 补用例 |
| R7 | Langfuse 用量与 `/status`「输入 token」标签仍按旧语义 | `session.ts:1269-1272`、`side-question.ts:49-52`、`status-report.ts:63` | trace 报账单输入并附三桶明细；`/status` 标签改「账单输入」；变更集补 `side-question.ts` |
| R8 | v0.1 称「OpenAI 适配器按顺序拼接两条 system」——现适配器原样透传 messages，并无拼接；拼接是不必要的行为变更 | `openai.ts:201-205` | 保持两条 system 原样透传（字节稳定即可）；Anthropic 适配器改为 blocks 数组、不再 join（`anthropic.ts:111-116,164`）；T1 探针验证端点接受多条 system |
| R9 | 断裂检测的喂入范围未定义；`/btw`、建议、压缩摘要都直接调 `provider.stream`，若混入会误报 | `session.ts:1408`、`suggestion.ts:161`、`session.ts:1541` | tracker 只由主循环请求路径喂入；压缩通过事件重置基线；其余请求不参与（v0.2 §5.5） |

## 3. 复核通过、无需修改的论断

- 根因定位（system 单串含易变内容、tools 逐请求过滤）：`session.ts:1740-1766` 属实。
- 缓存字段被丢弃：`openai.ts:341-346,372-377`、`anthropic.ts:351-354,392-394` 属实。
- 状态栏契约字段已声明未填充：`statusline.ts:13-18,84-89`、`app.tsx:336-339` 属实。
- Core 可用 `node:crypto` 做 SHA-256 指纹：边界脚本 `CORE_IO_BANNED` 不含 crypto，且 `session.ts:3`、`tool-images.ts:1` 已在用（`module-boundaries.mjs:18-26`）。
- 新增 `usage` SessionEvent 不会破坏渲染 reducer：存在 `default: return next`（`reducer.ts:462-463`）。
- 压缩摘要插在历史头部、压缩后前缀整体重置：`context-budget.ts:506-509` 属实，故「压缩后重置基线」必要。
- 三桶口径与诚实取整对照运行平台：`llm/src/types.ts:174-196`、`token-format.ts:38-100` 属实。
- 断点总数 3 ≤ Anthropic 每请求 4 断点上限，留有余量。

## 4. 残留风险（v0.2 已登记，不阻塞批准）

1. 通用网关可能接受多条 system 也可能拒绝 → T1 探针 C/A 场景验证；拒绝时 OpenAI 路径回退为单条拼接（仍字节稳定）。
2. 网关静默剥离 `cache_control`（200 但无缓存）→ 无 400 可降级，靠 `stale` 告警 + `/status` 断点状态说明，PC-13 如实记录。
3. 动态块落史使压缩估算略增 → 已登记；不改变触发阈值公式。
4. 团队工具集合跨回合翻转仍会断一次前缀 → 已归因，属语义必需，不做会话级锁存。

## 5. 结论

v0.1 的方向（前缀分层 + 尾注 + 工具稳定化 + 三桶 + 断点 + 压缩复用）与两个参考实现的机制一致，根因判断正确；但 R1–R5 若不修订，实施后会出现「命中率不升反降」「用量双计」「子代理编译失败」「团队语义变化」「验收证明不了优化」五类问题。v0.2 已逐条修订并补齐变更集与用例映射。**自审通过；按用户 2026-12-05 要求，仍等待用户批准后才创建分支与实施。**