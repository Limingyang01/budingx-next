# prompt-cache-hit-rate 状态

2026-12-05 · SP012 同轮补丁 · 目标版本 0.12.2

## 当前范围

- 需求：[requirements.md](requirements.md)（PC-01～PC-14）｜设计：[design.zh.md](design/design.zh.md) **v0.2**｜计划：[plan.zh.md](design/plan.zh.md) **v0.2**｜自审：[review.zh.md](design/review.zh.md)
- 基线：master `b737e1a`（0.12.1 已发布到 npm `latest`）。
- 功能分支：**尚未创建**（用户要求先审核设计与计划；批准后从 master 创建 `feature/SP012/0.12.2-prompt-cache`）。
- 目标：通用大模型（OpenAI 兼容 / Anthropic 兼容）前缀缓存命中率优化 + TUI 底部实时 `缓存命中 xx.xx%` + 用量三桶贯通。

## 阶段清单

| 阶段 | 状态 | 说明 |
| --- | --- | --- |
| 1 需求与状态 | 完成 | 用户两条原话落为需求；10 条开放问题在设计内给出 MODEL_PROPOSED 默认 |
| 2 事实与来源 | 完成 | 本仓请求组装/用量链路逐点核对（设计 §2）；参考仓与运行平台机制对照（设计 §8） |
| 3 设计与计划 | **v0.2 自审通过，待用户审核** | 2026-12-06 完成 Agent 自审（review.zh.md R1–R9）：修订动态尾注落史+钉住、用量单点结算、keyed 签名补子代理、工具回合级冻结、PC-13 基线方法论；补齐 agent-runtime/side-question/status-report 消费者。本轮用户明确「先出设计文档和计划文档，我审核后再开始做」 |
| 4 实施 | 完成 | T2–T10 已实施并合入 master `9cc6ca6`（feature `c6d3814`） |
| 5 测试收口 | 完成 | 全量单测 1693/0/1skip；定向 24 例 PASS；**PC-13 live PASS（额度恢复后 10 轮真实会话最低 97.71% ≥92%）**；本地缓存模拟 96.4%+ |
| 6 交付与合入 | 完成 | `npm run merge:gate` GREEN；合入 master 并推送，origin/master=`53d4cbc`（代码合入 `9cc6ca6` + 版本准备 `53d4cbc`） |
| 7 版本准备（0.12.2） | 完成 | `version:prepare -- patch --iteration SP012`；version:check OK；`npm ci` + `CI=true publish --dry-run --expected-version 0.12.2 --tag latest` PASS（report: artifacts/release/0.12.2-1796539921573/report.json）；待维护者触发发布 |

## 批准与授权

- 用户 2026-12-05 原话：「现在这个 cli 跑的时候缓存命中率比较低，你结合我们参考仓库优化一下，做到 0.12.2 版本。」「cli 的底部还需要加上缓存命中 xx.xx%，实时更新一下。」「我想优化的是通用大模型的缓存。」「先看看参考仓库 D:\extra_project\buding-worker-space 是怎么做的」「参考 D:\extra_project\deepseek-harness 和 D:\extra_project\buding-worker-space 出具设计文档和计划文档」「我审核后再开始做」。
- 已执行范围：只读盘点本仓与两个参考实现、撰写需求/设计/计划/STATUS。**未修改产品代码、未建分支、未提交**。
- 待授权范围：设计批准后的分支创建、实施、测试、本地提交、门禁、合入 master、推送、0.12.2 版本准备。打标签与 npm 发布按 AGENTS.md 仍需用户单独触发。
- 设计文件版本（v0.2）：`requirements.md` sha256 `e5f0d1edd2783b0dca602be5d1c2d817249888475e734c5ad90190bd0e38345c`；`design/design.zh.md` sha256 `74bdcc5d716de227d777dc4b233ffc9aa48dad9b827a7ba09fbdd7edbfc7ef97`；`design/plan.zh.md` sha256 `d4c64c523d2e90ef44f68742e63147791b261dee60d8f5679cfa7f73d9a16d23`；`design/review.zh.md` sha256 `ed6e7f07bb5d6df72c425b752949896012615582ac9d9e27ba07f0576a09dcbe`。v0.1 哈希见 git 历史/上一版 STATUS（已被 v0.2 取代）。

## 关键设计结论（供审核）

1. 现状低命中的主因不是模型，而是**易变内容被放进缓存前缀**：system 单条字符串里含项目指令、技能目录、hook 上下文、延迟工具清单、浏览器说明；工具数组又按请求过滤。
2. 三条针对性改动：system 拆 S1（静态）/S2（会话稳定）+ 动态上下文移到**最后一条 user 消息**；工具段改为注册顺序 + 发现集只增并按名插入 + 会话级锁存；回合内冻结 model/effort/thinking。
3. 用量三桶（未缓存 / 缓存读取 / 缓存写入）与「缓存读取 ÷ 账单输入」口径，与运行平台一致；页脚显示请求级命中率，累计值放 `/cost`、`/stats`。
4. Anthropic 协议放 3 处断点（S2 末尾、最后工具、最后消息），400 时一次性降级；OpenAI 协议依赖自动前缀缓存，默认不加字段。
5. 压缩摘要请求复用主会话 system/tools（参考实测不共享则 98% miss），压缩后重置断裂检测基线。
6. 上下文占比口径必须从「未缓存输入」改为「账单输入」，否则数值会突然下降（设计 §5.8）。
7. **自审修订要点（v0.2）**：动态尾注必须落史并回合内钉住（否则下一轮前缀仍断裂）；用量只在 `message_completed` 单点结算（防双计）；`resolveSystemContext` 联合类型并补 `agent-runtime.ts:401`；工具集合回合级冻结保留团队语义；子代理预算/trace/`/status` 同步账单输入；PC-13 基线用含易变内容场景 B、门槛 `max(60%, min(95%, B+30pp))`。详见 [review.zh.md](design/review.zh.md)。

## 证据与检查

- 已执行：仅文档与只读检索。`git status --short` 显示新增 `SP/SP012/prompt-cache-hit-rate/`，产品代码零改动。
- 未执行：T1 真实端点基线探针（需用户已有测试配置与授权额度）、任何产品测试、门禁。以上均记 UNVERIFIED，恢复条件为设计批准并进入实施。

## 下一步

1. 用户审核设计/计划并给出修订意见（或直接批准）。
2. 批准后：从 master 创建 `feature/SP012/0.12.2-prompt-cache`，按 T1 先测基线，再按 T2–T10 实施与收口。
3. T11 真实端点复测达标后，T12 门禁与 0.12.2 版本准备，交接给用户触发发布。