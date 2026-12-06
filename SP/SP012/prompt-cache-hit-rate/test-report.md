# SP012 · prompt-cache-hit-rate 验收报告

2026-12-06 · 目标版本 0.12.2 · 分支 `feature/SP012/0.12.2-prompt-cache`（基线 master `b737e1a`）

设计：[design.zh.md](design/design.zh.md) v0.2｜计划：[plan.zh.md](design/plan.zh.md) v0.2｜自审：[review.zh.md](design/review.zh.md)

## 1. AC 逐条结论

| AC | 结论 | 依据（命令 / cwd / 数量） |
| --- | --- | --- |
| PC-01 用量三桶归一 | PASS | `node --test src/provider/test/sp012-usage-normalize.test.mjs`（7/7）：OpenAI `prompt_tokens−cached_tokens`、Anthropic `input_tokens` 直用、缺字段保持 undefined |
| PC-02 命中率数学/诚实取整 | PASS | `node --test src/core/test/sp012-prompt-cache.test.mjs`（10/10）：0 分母、1199/1200→99.92、全命中 100 |
| PC-03 页脚实时命中率 | PASS | `node --test src/tui/test/sp012-footer-cache.test.mjs`（3/3）＋全量伪 TTY 回归；无缓存字段不显示占位 |
| PC-04 S1/S2 稳定 + 动态尾注 | PASS | `node --test src/core/test/sp012-prefix-stability.test.mjs`（4/4）：两轮 system 字节一致、动态块落史钉住 |
| PC-05 工具段稳定 | PASS | 同上 + `src/core/test/tool-search.test.mjs`：注册顺序、回合级冻结、序列化哈希一致 |
| PC-06 回合内 effort 冻结 | PASS | sp012-prefix-stability：回合内不变、下一回合生效 |
| PC-07 Anthropic 断点 + 降级 | PASS | sp012-usage-normalize：3 处断点位置、400 去断点重试一次成功 |
| PC-08 断裂检测归因 | PASS | sp012-prompt-cache：system/tools/model/effort 归因、≥2000 token 才告警 |
| PC-09 压缩复用前缀 | PASS | sp012-prefix-stability：摘要请求 system/tools 与主请求同源 |
| PC-10 压缩重置基线 | PASS | sp012-prompt-cache：revision 重置后不误报 |
| PC-11 统计/计费/状态栏/口径 | PASS | sp012-footer-cache（/cost 三桶+命中率）＋全量回归（status/stats/上下文占比账单输入） |
| PC-12 兼容旧转录/缺字段 | PASS | 全量单测 1693/1693（1 跳过 POSIX）；旧 fixture 不抛错 |
| PC-13 真实端点 ≥92% | **UNVERIFIED（live）/ PASS（本地缓存模拟）** | 见 §2 |
| PC-14 门禁/制品 | 见 §3 | `npm run merge:gate` |

## 2. PC-13 真实端点验证边界（重要）

- **真实端点被账户额度阻断**：`node scripts/testing/live-prompt-cache.mjs` 与直连探测均返回 **HTTP 402 `insufficient_balance_error`：「当前已达到 Token Plan 用量上限」**（MiniMax 账户 Token Plan 额度耗尽，与用户首张截图「积分自动消耗/缓存命中率」背景一致）。授权测试 Key 与 smoke Key 同一账户，均 402。
- 因此 **live ≥92% 记 UNVERIFIED**。恢复条件：账户 Token Plan 额度恢复或购买积分后，重跑 `node scripts/testing/live-prompt-cache.mjs`（4 轮真实请求，第 2 轮起命中率 ≥92% 判 PASS），回执落 `artifacts/prompt-cache/`。
- **本地缓存模拟（L2，真实 Session + 真实 HTTP/SSE 进程，非真实供应商）**：`node scripts/testing/local-cache-fixture.mjs` 按 MiniMax 公开文档「system→tools→history 最长公共前缀」口径模拟计费，结果第 2/3/4 轮命中率 **96.41% / 96.64% / 96.72%（最低 96.41% ≥92% PASS）**。这证明本仓请求组装产出稳定增长前缀；真实端点恢复额度后预期可达同一水平。**该结果不冒充真实供应商证据。**
- Langfuse 监测：runtime 已支持（`.env.e2e.local` 的 `BUDINGX_LANGFUSE_ENABLED=1` + 本机 Langfuse）；额度恢复后 `npm start` 真实回合可在 Langfuse 回查 `usage_details`（含 `cache_read`/`cache_write` 明细，本轮已接入 trace）。当前 402 下 trace 仅能记录失败，未作为命中证据。

## 3. 门禁与制品

- 全量单测：`npm run test:unit` → **1693 pass / 0 fail / 1 skip**（POSIX 专属）。
- 交叉验证门禁：`npm run merge:gate`（见交付记录回填）。
- 环境硬化（非产品缺陷）：本机 home 目录自身是 Git 仓库，导致 `git/status`、`/worktree`、agent 发现三处「非 Git 目录」用例误判；已用 `GIT_DIR` 指向不存在路径 / 在 plain 放置 `.git` 使测试可复现，**未改产品逻辑**。

## 4. 自审复核

- scoped diff：仅 `src/core`、`src/provider`、`src/tui`、`src/git/test`、`scripts/testing`、SP 文档；无旧仓代码/提示词/凭据/产物迁入；运行时依赖白名单不变。
- 分层证据：L0 纯函数（prompt-cache）、L1 请求体（provider/session）、L2 真实 HTTP 进程（local-cache-fixture）、L3 真实供应商（UNVERIFIED，402）。
- bug 闭环：自审 R1–R9 已在 v0.2 修订并各有用例；实施中修复 400 降级消费 body 导致错误分类回归（preRead 复用）。
- 风险/回退：动态尾注改变指令位置（已用结构化包装 + 回归覆盖）；网关剥离 cache_control 时靠 stale 告警说明；回退方式为 `BUDINGX_PROMPT_CACHE=off` 或档案 `promptCache:'off'`。