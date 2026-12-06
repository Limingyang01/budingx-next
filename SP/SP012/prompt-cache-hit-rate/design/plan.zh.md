# SP012 · 通用大模型提示词缓存优化实施计划

版本 v0.2（随设计自审修订，待用户审核）｜2026-12-06｜基线 master `b737e1a`｜目标版本 0.12.2｜分支 `feature/SP012/0.12.2-prompt-cache`

设计正本：[design.zh.md](design.zh.md)｜需求：[requirements.md](../requirements.md)｜状态：[STATUS.md](../STATUS.md)｜自审：[review.zh.md](review.zh.md)

v0.2 同步自审 R1–R9：T1/T11 基线改用含易变内容场景 B 与门槛公式；T2 补单点结算不变量用例；T5 动态尾注落史+钉住与 keyed 签名（含子代理）；T6 回合级冻结；T9 补子代理预算/trace/`/status` 消费者。

## Goal

在不新增运行时依赖、不改权限与命令语义的前提下，让同一会话的前缀在轮次之间保持字节稳定（通用模型真实命中缓存），把用量三桶贯通到页脚、`/cost`、`/status`、`/stats` 与状态栏，并让缓存失效可见、可归因。

## Architecture

见设计 §3、§5。分工：provider 负责协议归一与断点；core 负责分段、稳定化、指纹与压缩复用；tui 负责展示。依赖方向与白名单不变。

## Spec（全局约束）

- Node.js ≥ 22.18、TypeScript、无 Bun；ESM、2 空格、无分号；UTF-8。
- 不新增运行时依赖；不改 `scripts/checks/module-boundaries.mjs` 白名单。
- 新增字段一律可选，旧转录/旧配置/旧事件消费者不破坏。
- 每个行为变更先写失败用例（RED），再实现到 GREEN；零测试或全 skip 不算 PASS。
- 证据分层：L0 纯函数、L1 请求体、L2 伪 TTY、L3 真实端点、L4 制品；互不冒充。
- 工作目录统一为仓库根 `D:\extra_project\budingx-next`。

## Review Focus

断点位置与数量、动态上下文移位的指令遵循影响、工具段锁存是否影响团队/技能场景、上下文占比口径迁移、400 降级是否可能掩盖真实错误、真实端点命中率门槛。

## 任务

### T1 · 基线与复测探针

- AC：PC-13（基线部分）。
- 依赖：无。
- 文件：新增 `scripts/testing/live-prompt-cache.mjs`；回执落 `artifacts/prompt-cache/<timestamp>/`（gitignored）。
- Consumes：`.env.e2e.local` 的 `BUDINGX_BASE_URL`/`BUDINGX_MODEL`/`BUDINGX_API_KEY`/`BUDINGX_E2E_*` 预算与请求上限。
- Produces：JSON 回执 `{ scenario, promptTokens, cacheReadTokens, hitRate, ms }[]`；控制台摘要。
- 步骤：
  1. 场景 A（上限参照）：全静态 system（身份 + 规则 + 项目指令 + 技能目录）、3 个工具 schema、历史，3 轮：A1 建缓存、A2 追加、A3 再追加。
  2. **场景 B（代表基线，自审 R5）**：在 system 前缀内插入易变内容（延迟工具清单 / hook 文本，复刻现状 `session.ts:1750-1756`），同样 3 轮；记录整段失效程度。PC-13 门槛以 B 为基线。
  3. 场景 C：Anthropic 兼容端点（`/anthropic/v1/messages`）在**不发** `cache_control` 时是否仍自动缓存（记录事实，校验 D7 默认值）；同时验证端点接受**两条 system 消息**（自审 R8），拒绝则记录并触发 OpenAI 单条拼接回退。
  4. 请求数上限 6、`max_tokens` ≤16；不打印密钥；不读用户配置目录。既有 `artifacts/prompt-cache-probe/probe.mjs` 为一次性草稿，本任务将其整理为 `scripts/testing/live-prompt-cache.mjs`（含 `--after` 模式）。
- 验证：`node --env-file=.env.e2e.local scripts/testing/live-prompt-cache.mjs`（需真实 Key；未获授权时本任务 UNVERIFIED 并写恢复条件）。
- 预期 RED：场景 B 的 A2/A3 命中率为 0 或接近 0（易变内容在前缀内）；场景 A 可能已较高（仅作上限）。实测后把 A/B 现状值写入 STATUS 与 test-report。

### T2 · Core 用量契约与命中率数学

- AC：PC-01（契约部分）、PC-02。
- 依赖：T1（可并行）。
- 文件：`src/core/events.ts`、`src/core/provider.ts`、新增 `src/core/prompt-cache.ts`、新增 `src/core/test/sp012-prompt-cache.test.mjs`。
- Consumes：现有 `ProviderEvent`/`SessionEvent` 与 `Usage`。
- Produces：`Usage` 三桶；`{ type:'usage' }` 事件；`billedInputTokens`、`cacheHitRate`、`formatCacheHitPercent`、`createCacheTracker` 契约（先只做数学与快照，断裂逻辑在 T7 落地）。
- 步骤：先写用例（0 分母 → undefined；`read=800,billed=1200` → 66.67；`read=1199,billed=1200` → 不显示 100；全命中 → 100；缺字段 → undefined），再实现。**补单点结算不变量用例（自审 R2）**：流中 `usage` 事件不增加 `totalUsage`/`record.tokens`；仅 `message_completed` 结算一次；重试半途 usage 不累计。
- 验证：`npm run build`；`node --test src/core/test/sp012-prompt-cache.test.mjs`。
- 预期 RED：`formatCacheHitPercent` 不存在或把 `1199/1200` 显示为 `100.00`。

### T3 · Provider 用量归一

- AC：PC-01。
- 依赖：T2。
- 文件：`src/provider/openai.ts`、`src/provider/anthropic.ts`、`src/provider/test/sp012-usage-normalize.test.mjs`。
- Consumes：`Usage` 三桶。
- Produces：两个适配器的 `usage` 事件与 `message_completed.usage`。
- 步骤：按设计 §5.1 实现；Anthropic `message_start` 发 `usage`（含缓存读/写），`message_delta` 更新输出；OpenAI 在 usage 帧发 `usage`（缓存读取从 `prompt_tokens_details.cached_tokens` 取，回退 `input_tokens_details.cached_tokens`），并保证 `prompt_tokens` 缺失时 `inputTokens` 为 `undefined` 而不是 0。
- 验证：`npm run build`；`node --test src/provider/test/sp012-usage-normalize.test.mjs src/provider/test/*.test.mjs`。
- 预期 RED：OpenAI 缓存字段丢失、Anthropic 把总输入当 `inputTokens`。

### T4 · Anthropic 缓存断点与降级

- AC：PC-07。
- 依赖：T2、T3。
- 文件：`src/provider/anthropic.ts`、`src/provider/test/sp012-anthropic-cache.test.mjs`。
- Consumes：分成两段的 system（T5 提供；本任务先用两条 `role:'system'` 输入）。
- Produces：`system` 块数组（S2 带 `cache_control`）、最后工具带标记、最后一条消息单块标记；400 时去掉全部标记重试一次并置 `cacheDegraded`。
- 步骤：先断言「Body 里 `cache_control` 出现 3 处且位置正确」「消息级只有 1 处」，再实现；补 400 降级用例（第一次 400、第二次 200）。
- 验证：`node --test src/provider/test/sp012-anthropic-cache.test.mjs`。
- 预期 RED：当前 body 无任何 `cache_control`。

### T5 · 请求分段、动态尾注与回合快照

- AC：PC-04、PC-06。
- 依赖：T2。
- 文件：`src/core/session.ts`、`src/core/agent-runtime.ts`、`src/tui/runtime.ts`、`src/core/test/sp012-prefix-stability.test.mjs`。
- Consumes：`resolveSystemContext` 联合类型 `string | {key,text}`（兼容旧字符串）。
- Produces：`buildRequest` 产出两条 system（S1/S2）；动态上下文以 `runtime:` context 块**落史并在回合内钉住**；`ActiveTurn` 快照 `effort`/`thinking`/`toolSetKey`；子代理 `resolveSystemContext` 返回 keyed 对象。
- 步骤：
  1. 用例：构造两轮相同输入，断言两次请求的 `messages[0]`、`messages[1]` 字节一致，且动态块只出现在落史的那条 user 消息上、**第二轮请求里旧动态块仍在原消息原位置**（投影不落史会失败，自审 R1）。
  2. 用例：回合内排队注入（边界 A）后，动态块钉在注入消息上，回合内后续迭代不移动。
  3. 用例：回合内修改 `resolveReasoningEffort` 的返回值，断言本回合内第二次 `buildRequest` 的 `reasoningEffort` 不变，下一回合才变。
  4. 用例：hook 上下文/延迟工具清单不再出现在 system 文本中；子代理 S2 含 agent 指令且会话内稳定。
- 验证：`npm run build`；`node --test src/core/test/sp012-prefix-stability.test.mjs`。
- 预期 RED：当前 system 只有一条且含易变文本；回合内 effort 立即变化。

### T6 · 工具段稳定化

- AC：PC-05。
- 依赖：T5。
- 文件：`src/core/session.ts`、`src/core/tool-search.ts`、`src/tui/runtime.ts`、`src/tui/team-host.ts`、`src/core/test/sp012-tool-stability.test.mjs`。
- Consumes：`ToolHandler.summary/describe`、`ToolSearchController`。
- Produces：`resolveTurnTools(turn)`（注册顺序 + 发现集按名插入 + **回合级冻结的 `availableForRequest` 快照** + 描述快照）；ToolSearch 启用判定在 runtime 构造时锁存。
- 步骤：
  1. 用例：同一会话两次请求 `JSON.stringify(request.tools)` 相等（MCP 未变化、无技能限制）。
  2. 用例：ToolSearch 发现新工具后，已知工具相对顺序不变，新工具按名称插入，且重复请求幂等。
  3. 用例：团队 `availableForRequest` 在回合开始求值一次；回合内排队注入改变 `humanRequest` 时工具集合**不变**；跨回合真实翻转时集合变化且被指纹归因 `tools`（自审 R4，保留逐请求语义）。
  4. 用例：`describe({})` 含动态内容的工具使用 `summary`（审计后列名单，至少覆盖 Browser/Team/Agent）。
- 验证：`npm run build`；`node --test src/core/test/sp012-tool-stability.test.mjs src/core/test/*.test.mjs`；`npm run test:checks`。
- 预期 RED：现状下发现集把工具追加到末尾，`humanRequest` 变动导致大小写抖动。

### T7 · 断裂检测、归因与压缩复用前缀

- AC：PC-08、PC-09、PC-10。
- 依赖：T2、T3、T5。
- 文件：`src/core/prompt-cache.ts`、`src/core/session.ts`、`src/core/test/sp012-cache-tracker.test.mjs`、`src/core/test/sp012-compaction-cache.test.mjs`。
- Consumes：T2 的 tracker 契约、现有 `notice` 事件、`generateCompactionSummary`。
- Produces：指纹（system/tools/model/effort/revision）、`stale`/`changed` 告警、压缩摘要请求复用 system+tools、压缩事件 `cacheBaselineReset`。
- 步骤：
  1. 用例：指纹不变、上次读 5000、本次读 1000 → 一条 `stale` 告警；上次读 500 → 不告警。
  2. 用例：改 model / 改 tools / 改 effort → 各自归因；改断点位置（消息移动）→ 不告警。
  3. 用例：摘要请求的 `system` 与 `tools` 与主请求一致（捕获 `provider.stream` 入参断言）。
  4. 用例：压缩后首次请求不告警（基线重置）。
- 验证：`npm run build`；`node --test src/core/test/sp012-cache-tracker.test.mjs src/core/test/sp012-compaction-cache.test.mjs`。
- 预期 RED：现状无 tracker；摘要请求 system 与主请求不同。

### T8 · 页脚实时命中率

- AC：PC-03。
- 依赖：T2、T3。
- 文件：新增 `src/tui/render/footer.ts`、`src/tui/app.tsx`、`src/tui/test/sp012-footer-cache.test.mjs`。
- Consumes：`SessionEvent.usage`。
- Produces：`cacheLabel(usage) → '缓存命中 42.31%' | undefined`；页脚右组顺序 `effort · 缓存命中 · 上下文`；优先级截断。
- 步骤：
  1. 纯函数用例：有缓存字段、无缓存字段、分母 0、两位小数。
  2. 伪 TTY 用例（`src/tui/test/helpers/mount-tty.mjs`）：注入 usage 事件后页脚出现 `缓存命中`，下一次请求后数值变化；无缓存字段时不出现 `0.00%`。
  3. 窄宽（60/80 列）用例外：不出现换行或挤压输入区。
- 验证：`npm run build`；`node --test src/tui/test/sp012-footer-cache.test.mjs`。
- 预期 RED：页脚当前只有 effort 与上下文。

### T9 · 统计、计费、状态栏与上下文口径

- AC：PC-11（含 5.8）、PC-12（旧转录部分）。
- 依赖：T2、T3、T5。
- 文件：`src/core/session.ts`、`src/core/agent-runtime.ts`、`src/core/side-question.ts`、`src/tui/runtime.ts`、`src/tui/commands.ts`、`src/tui/diagnostics/status-report.ts`、`src/tui/diagnostics/stats.ts`、`src/tui/app.tsx`、`src/storage/config-store.ts`、`src/storage/profiles.ts`、`src/tui/test/sp012-usage-surfaces.test.mjs`。
- Consumes：四桶累计、档案可选字段。
- Produces：`/cost` 三档与命中率、`/status`（「账单输入」标签）与 `/stats` 展示、状态栏缓存字段、`usedTokens` 改为账单输入；**子代理 `record.tokens` 改账单输入 + 输出**（预算判定不松，自审 R6）；Langfuse `usage_details`（`session.ts:1269`、`side-question.ts:49`）报账单输入 + 三桶明细（自审 R7）。
- 步骤：先断言「同一次请求前后上下文占比不变」「子代理预算在含缓存读取时仍按账单输入触发」「旧转录无字段不抛错且按 0 计」，再实现；补 `/cost` 在无缓存单价时的回退标注。
- 验证：`npm run build`；`node --test src/tui/test/sp012-usage-surfaces.test.mjs src/tui/test/*.test.mjs`。
- 预期 RED：上下文占比使用未缓存输入导致数值跳变；`/cost` 无缓存字段。

### T10 · 兼容、回归与文档

- AC：PC-12、PC-14。
- 依赖：T2–T9。
- 文件：`src/*/test/*` 既有用例（按需修订期望值）、`PRODUCT.md`、`src/tui/README.md`、`docs/current-status.md`、`docs/index.md`、`SP/SP012/requirements-summary.md`、`SP/SP012/prompt-cache-hit-rate/STATUS.md`。
- 步骤：跑全量；核对无头 `stream-json` 输出兼容；同步产品说明书（页脚命中率、`/cost` 口径、缓存配置项与限制）。
- 验证：`npm test`；`npm run test:checks`；`node scripts/release/pack-smoke.mjs`。
- 预期 RED：全量用例中依赖 `Usage` 旧语义的断言失败，按新口径修订并说明。

### T11 · 真实端点复测

- AC：PC-13。
- 依赖：T1–T10。
- 文件：复用 T1 探针（新增 `--after` 模式：用本仓真实 `buildRequest` 组装的三轮会话）。
- 步骤：同一会话多轮真实请求，记录每轮三桶与命中率；**复测必须带与基线 B 相同的易变内容（此时位于尾注）**；**及格线 ≥92%（USER_CONFIRMED 2026-12-06）**，作用于第 2 轮及之后；过程经本机 Langfuse（`.env.e2e.local` 已启用）监测排查；同时记录场景 A 前后值作上限参照。未达 92% 记 FAIL 并定位（前缀断裂/网关剥离/TTL），修复后复跑。
- 验证：`node --env-file=.env.e2e.local scripts/testing/live-prompt-cache.mjs --after`；回执写入 `artifacts/prompt-cache/`，脱敏摘要进 `test-report.md`。
- 预期结果：第 2、3 轮命中率显著高于基线；达不到时记录原因（网关剥离、TTL、探针结构）并保持 UNVERIFIED。

### T12 · 交付、门禁与 0.12.2 版本准备

- AC：PC-14。
- 依赖：T11。
- 步骤：
  1. scoped diff 复核（无旧仓代码/提示词/凭据/产物）。
  2. `npm run merge:gate` GREEN（含 `npm test`、`spec:check`、`skills:check`、`pack-smoke`、outgoing 路径扫描、test-report 审计）。
  3. 按 `buding-merge` 合入 master 并推送，记录远端 SHA。
  4. `npm run version:prepare -- patch --iteration SP012` → 0.12.2；同步版本相关文档；`npm ci --ignore-scripts --no-audit --no-fund` + `npm run publish -- --dry-run --expected-version 0.12.2 --tag latest`。
  5. 交接：版本/分支/dry-run 参数与未验证项；不触发 npm 发布、不打标签。
- 验证：门禁报告路径、dry-run 退出码与 tarball 白名单、master 远端 SHA。

## 完成事实（实施后回填）

| 任务 | 实际变更 | 检查/命令 | 数量与结果 | 证据 |
| --- | --- | --- | --- | --- |
| T1–T12 | 待实施 | — | UNVERIFIED | — |

## 测试收口映射

| AC | 单元（L0/L1） | 功能（L2/L3） | 预期 RED | GREEN 判据 |
| --- | --- | --- | --- | --- |
| PC-01 | `sp012-usage-normalize` | 真实端点 usage 回执 | 缓存字段丢失 | 三桶不变量成立 |
| PC-02 | `sp012-prompt-cache` | 页脚数值断言 | 部分命中显示 100 | 诚实取整通过 |
| PC-03 | `sp012-footer-cache`（纯函数） | 伪 TTY 页脚 | 无命中率 | 实时出现并更新 |
| PC-04 | `sp012-prefix-stability` | 请求体断言 | system 含易变文本 | 前两段字节一致 |
| PC-05 | `sp012-tool-stability` | 团队/发现场景 | 工具数组抖动 | 回合内序列化哈希稳定、跨回合变化可归因 |
| PC-06 | `sp012-prefix-stability` | 回合内 `/effort` | 参数立即变化 | 回合内冻结 |
| PC-07 | `sp012-anthropic-cache` | 400 降级用例 | 无断点 | 3 处断点 + 降级 |
| PC-08 | `sp012-cache-tracker` | 会话事件断言 | 无告警 | 归因正确、不误报 |
| PC-09 | `sp012-compaction-cache` | 摘要请求体 | 前缀不同 | system/tools 一致 |
| PC-10 | `sp012-cache-tracker` | 压缩后首次请求 | 误报告警 | 不告警 |
| PC-11 | `sp012-usage-surfaces` | `/cost` `/status` `/stats` 输出 | 口径跳变 | 数值与口径一致 |
| PC-12 | 兼容用例 | 旧转录 fixture | 抛错/倒退 | 正常读取 |
| PC-13 | 探针 fixture | 3 轮真实请求 | 基线低命中 | ≥门槛并留回执 |
| PC-14 | 全量 `npm test` | `merge:gate` | 门禁 RED | GREEN |