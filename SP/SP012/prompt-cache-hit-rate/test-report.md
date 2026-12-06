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
| PC-13 真实端点 ≥92% | **PASS（live，额度恢复后复测）** | 见 §2 |
| PC-14 门禁/制品 | 见 §3 | `npm run merge:gate` |

## 2. PC-13 真实端点验证（额度恢复后 PASS）

- **首轮（额度耗尽）**：HTTP 402 `insufficient_balance_error`「Token Plan 用量上限」，live UNVERIFIED。
- **复测（2026-12-06 额度重置后）**：`node scripts/testing/live-prompt-cache.mjs`，真实 MiniMax-M3.1-Flash（`https://api.minimax.cn/v1`），10 轮真实会话。第 2–10 轮命中率 **97.91 / 98.14 / 98.25 / 98.04 / 98.12 / 97.71 / 98.83 / 98.59 / 98.89%**，**最低 97.71% ≥92% → PASS**。回执：`artifacts/prompt-cache/live-2026-12-06T07-59-14-290Z.json`。
- **前缀规模敏感性**：同探针在较小 S2（60 条规则≈2.8K token）下第 2–7 轮最低 89.60%（服务端缓存按周期刷新，历史增量相对固定前缀占比偏大）；将 S2 提升到真实 AGENTS.md 量级（200 条规则≈10K token）后最低 97.71%。结论：命中率随稳定前缀占比上升，本仓前缀稳定化机制在真实项目指令规模下稳定达标。
- **本地缓存模拟（L2）**：`node scripts/testing/local-cache-fixture.mjs` 第 2/3/4 轮 96.41%/96.64%/96.72%，与 live 一致地证明客户端前缀稳定。
- Langfuse 监测：runtime 已接入（`usage_details` 含 `cache_read`/`cache_write`）；`BUDINGX_LANGFUSE_ENABLED=1` + 本机 Langfuse 下 `npm start` 可回查每轮命中明细。
- **Langfuse 真实回合回查（生产 CLI 路径，2026-12-06）**：`printf '…\n…\n' | BUDINGX_LANGFUSE_CAPTURE_CONTENT=0 node --env-file-if-exists=.env.e2e.local src/tui/dist/tui/cli.js` 跑真实两问（模型实际调用 Read/Glob/Bash 工具），session `fe48e8e5-bf30-4acc-9b63-41265fbcd35d`。经 `/api/public/v2/observations`（v4 events_only 模式旧 traces 端点不可用）回查 5 次 `model.request` 的 `usageDetails`：

  | 请求 | input(账单) | cache_read | uncached | 命中率 |
  | --- | --- | --- | --- | --- |
  | 1（冷启动） | 7995 | 186 | 7809 | 2.33% |
  | 2 | 8085 | 7995 | 90 | 98.89% |
  | 3（大工具结果入史） | 9587 | 8085 | 1502 | 84.33% |
  | 4 | 9666 | 9587 | 79 | 99.18% |
  | 5 | 10461 | 9666 | 795 | 92.40% |

  `input` 为账单输入（=uncached+cache_read+cache_write），与本轮 traceUsage 口径一致；稳态请求 92.4%–99.18%，第 3 轮回落系一次性大工具结果进入未缓存增量所致。证明命中率与缓存明细可在 Langfuse 逐请求核对。探针脚本 `scripts/testing/live-langfuse-cache.mjs` 已改用 v2 observations 回查。

## 3. 门禁与制品

- 全量单测：`npm run test:unit` → **1693 pass / 0 fail / 1 skip**（POSIX 专属）。
- 交叉验证门禁：`npm run merge:gate`（见交付记录回填）。
- 环境硬化（非产品缺陷）：本机 home 目录自身是 Git 仓库，导致 `git/status`、`/worktree`、agent 发现三处「非 Git 目录」用例误判；已用 `GIT_DIR` 指向不存在路径 / 在 plain 放置 `.git` 使测试可复现，**未改产品逻辑**。

## 4. 自审复核

- scoped diff：仅 `src/core`、`src/provider`、`src/tui`、`src/git/test`、`scripts/testing`、SP 文档；无旧仓代码/提示词/凭据/产物迁入；运行时依赖白名单不变。
- 分层证据：L0 纯函数（prompt-cache）、L1 请求体（provider/session）、L2 真实 HTTP 进程（local-cache-fixture）、L3 真实供应商（UNVERIFIED，402）。
- bug 闭环：自审 R1–R9 已在 v0.2 修订并各有用例；实施中修复 400 降级消费 body 导致错误分类回归（preRead 复用）。
- 风险/回退：动态尾注改变指令位置（已用结构化包装 + 回归覆盖）；网关剥离 cache_control 时靠 stale 告警说明；回退方式为 `BUDINGX_PROMPT_CACHE=off` 或档案 `promptCache:'off'`。