# Computer Use 开源能力调研（SP013 前置）

状态：调研报告 draft，**不是需求正本，不授权开发**｜日期：2026-12-08｜检索时点：2026-12-08
范围：开源 Computer Use 的模型 / 框架 / 基础设施，以及 Codex Computer Use 的公开能力边界；不含本仓实现。
身份：外部事实为公开资料摘录（链接随文）；判断、建议与分期为 MODEL_PROPOSED；需要用户决定的事项标 OPEN。
关联：[迭代路线图 r8](../../iteration-plan.md)（SP013）、[高级能力计划](../../advanced-capabilities-plan.md#sp013--computer-use)、[能力矩阵](../../agent-capability-matrix.md)、SP012 浏览器操作交付（`src/browser/`）。

> 结论提前：**"Codex 级" 要分维度回答。短任务/单步操作，开源已到人类附近；Windows 前台受控形态，开源能力足够、但产品化要自建；后台不抢焦点 + 多 agent 并行 + 低监督长任务，开源没到，Codex 自己在 Windows 也没到（其后台 CU 仅 macOS）。**

---

## 0. 一页结论

| 维度 | 开源最好水平 | 闭源最好水平（同期） | 判断 |
| --- | --- | --- | --- |
| OSWorld-Verified（369 任务，短任务，binary） | 开源权重 82.0%（MiMo-V2.6-Pro，MIT 权重）；开源框架 + 闭源模型 72.6%（Agent S3，best-of-N） | 85–86%（Claude Mythos / Qwen3.8-Max，自报） | **接近**：差 3–4 分，且开源高分模型是 1T 级数据中心模型 |
| OSWorld 2.0（108 任务，>250 步，binary/partial） | 21.3% / 46.9%（Agent S4 + 开源 27B，300 步，$1.10/任务） | 20.6% / 54.8%（Opus 4.8，论文）；后续 Fable 5.1 达 45%+/60%+ | **都没到"自主长任务"**；开源在 binary 上追平，partial 仍落后 |
| Windows 桌面操作 | UFO2（UIA + 原生 API + 虚拟桌面，MIT）；Agent S3 报告 WAA 56.6% | Codex CU：Windows 仅前台接管；无公开 OSWorld 分 | **能力够、可靠性未证**；Windows 评测基准陈旧（WAA 仍挂 Navi 19.5%） |
| 产品形态（后台/多 agent/权限/审计/恢复） | 无端到端等价物；只有部件（Cua 沙箱、UFO2 PIP 桌面、UI-TARS Desktop） | Codex CU：macOS 后台 + 独立光标 + 多 agent 并行；应用级授权/Always allow；禁终端与自身；可停止/接管 | **开源落后一档**，差距在工程化而非模型 |
| 成本 | $1.10/任务（Agent S4 + 27B） | $72.40/任务（Opus 4.8 同口径） | **开源 1–2 个数量级便宜**，代价是搭建与运维 |

五句话版本：

1. **短任务已经"能用"**：OSWorld 1.0 人类基线 72.36%，开源框架 Agent S3 做到 72.6%（best-of-N）/66%（单跑 100 步），开源权重模型 82%，基本追平闭源前沿。
2. **长任务谁都"不能用"**：OSWorld 2.0 把任务拉到 1.6 小时人工、300+ 步，论文最强系统只有 20.6% 全对；开源最好 21.3%。失败集中在信息遗漏、感知、验证与记忆，不是"点不准"。
3. **Codex 的 CU 是产品标杆，不是能力天花板**：2026-04-16 上线，macOS 可后台、独立光标、多 agent 并行；Windows **只能前台接管**。它明确不碰终端、不碰自己、不提权、应用级授权、随时可接管。
4. **所以"开源能否到 Codex 级"**：Windows 前台受控 → **能**，而且不需要自研模型；后台并行 + 长任务自主 → **不能，且 Codex 在 Windows 也不能**。
5. **对 SP013**：现有三条 AC（computer-permissions / screen-actions / desktop-control-recovery）与 Codex Windows 形态吻合，方向正确；预算应压在权限、急停、动作前后校验、多屏/DPI/焦点、恢复与审计上，而不是追榜单分数或自训模型。
6. **执行层（2026-12-08 追加）**：`windows-mcp` 是当前最成熟的现成执行器之一，但**不建议作为 SP013 的核心依赖**；推荐"自有契约 + 可插拔后端，默认自研 Windows 驱动"，理由与对比见 §10。

---

## 1. 先把"Codex 级"钉死

### 1.1 Codex 的时间线（决定对标版本）

- 2026-02-02：Codex app 发布（macOS），定位"多 agent 指挥中心"，含 worktree、skills、Automations、review 面板（[OpenAI: Introducing the Codex app](https://openai.com/index/introducing-the-codex-app/)）。
- 2026-03-04：Codex app 支持 Windows（同上，文内更新）。
- 2026-04-16：Codex 获得 Computer Use、内置浏览器、图片生成、90+ 插件、memory/automations 扩展（[OpenAI: Codex for (almost) everything](https://openai.com/index/codex-for-almost-everything/)、[Decrypt 报道](https://decrypt.co/364670/codex-computer-use-browser-image-gen-openai-super-app)）。官方称每周 300 万开发者使用。
- 2026-12：Computer Use 已进入 ChatGPT 桌面端的 Work/Codex 入口（[ChatGPT Learn: Computer Use](https://learn.chatgpt.com/docs/computer-use)）。

### 1.2 Codex CU 的公开能力边界（官方文档口径）

| 项 | macOS | Windows | 来源 |
| --- | --- | --- | --- |
| 后台运行、不抢用户焦点 | 支持（"background computer use"，多 agent 可并行） | **不支持**，前台接管；要求目标应用在活动桌面可见 | [Computer Use 文档](https://learn.chatgpt.com/docs/computer-use)、[OpenAI 公告](https://openai.com/index/codex-for-almost-everything/) |
| 系统权限 | 屏幕录制 + 辅助功能 | 无同等系统授权；应用级审批 + `config.toml` 白名单 | 同上 |
| 应用级授权 | 每次询问 + Always allow 列表 | `[computer_use.windows] always_allowed_app_ids`，管理员可整体禁用 | 同上 |
| 明确禁止 | 终端类应用、ChatGPT/Codex 自身；不能以管理员身份认证或代批系统安全提示 | 同左 | 同上 |
| 中止/接管 | 用户可随时停止或接管 | 同左；并提示"使用时不要同时操作该桌面" | 同上 |
| 典型用途 | GUI 才能验证的 bug 复现、测试本地 Web/桌面应用、改设置、无 API 的数据源 | 同左 | 同上 |
| 地区 | 首发不含 EU/UK/瑞士 | 同左 | [Decrypt](https://decrypt.co/364670/codex-computer-use-browser-image-gen-openai-super-app) |

关键含义：**"Codex 级" 在 Windows 上就是"前台受控 CU"**——这恰好是本仓 SP013 的宿主形态（TUI 在 Windows 本机）。把目标定成"后台不抢焦点"会直接超出 Codex 公开能力，也会把 SP013 拖进虚拟桌面/会话隔离的深水区。

### 1.3 拆成五个可判定的维度

1. **单步操作准确率**（看到按钮 → 点对）。
2. **多步任务完成率**（短任务 <30 步；长任务 >250 步）。
3. **运行形态**（前台/后台、单 agent/多 agent、是否打扰用户）。
4. **安全与授权边界**（应用白名单、敏感输入、不可逆操作、急停、审计）。
5. **产品化**（时延、成本、恢复、可观测、失败诊断）。

后文按这五维分别给证据；混在一起谈"能不能到 Codex 级"没有意义。

### 1.4 另一种读法：Codex 作为 coding agent 的标杆

如果"Codex 级"指编码效果（SWE/Terminal 类任务），**Computer Use 不是可比对象**：Codex 的编码能力来自代码执行、测试、沙箱与自验证，不是点鼠标。用 CU 去点 IDE 写代码是最差路径，且在 OSWorld 2.0 中"能用脚本绕过 GUI"本身就是被刻意排除的解法（[Snorkel 读论文记录](https://snorkel.ai/blog/osworld-2-0-why-computer-use-agents-fail-most-tasks/)）。本报告按 1.2 的 CU 读法回答；编码能力对比不在本文范围。

---

## 2. 评测版图：数字、口径与陷阱

### 2.1 三个 OSWorld 不能混着读

| 基准 | 任务 | 典型步数 | 指标 | 人类 | 备注 |
| --- | --- | --- | --- | --- | --- |
| OSWorld / OSWorld-Verified | 369（真实 Ubuntu/Win/macOS 应用） | <30 | binary | 72.36% | 2025-07 清洗版；已接近饱和（[Steel 榜单](https://leaderboard.steel.dev/leaderboards/osworld/)、[Simular 对比页](https://platform.simular.ai/compare/open-source-computer-use-agents)） |
| OSWorld 2.0 | 108（31 个自托管站点 + 专业桌面应用） | >250（均值 300+） | binary + partial（27.25 检查点/任务） | 69.6% 任务人工 >1 小时 | 2026-06；官方步数上限 500（[Snorkel 榜单](https://snorkel.ai/leaderboard/os-world-2-0/)、[论文](https://arxiv.org/abs/2606.29537)） |
| OSWorld 2.1 | 同上，修 evaluator/资产 | 同上 | partial（当前主榜） | — | 2026-12 口径；**partial 分不能和 2.0 binary 比**（[BenchLM](https://benchlm.ai/benchmarks/osworld-2-1)） |

### 2.2 关键数字（2026-12-08 检索）

OSWorld-Verified（binary）：

| 系统 | 分数 | 说明 |
| --- | --- | --- |
| Qwen3.8-Max | 86.1% | 权重状态"不确定"（视觉版未开放），自报 |
| Claude Mythos / Mythos 5 / Fable 5 | 85.4 / 85.0 / 85.0% | 闭源，自报（Claude 5 system card） |
| Claude Opus 4.8 | 83.4% | 闭源，修订 harness |
| **MiMo-V2.6-Pro-RL** | **82.0%** | **开源权重，MIT，1.02T/42B active** |
| MiMo-V2.6-Flash-RL | 80.8% | 开源权重，309B/15B active |
| Claude Sonnet 4.6 | 78.5% | 闭源 |
| GPT-5.4 | 75.0% | 闭源，自报 |
| Agent S3 | 72.6%（best-of-N）/ 66%（单跑 100 步） | Apache-2.0 框架；BBN 首次超过人类 72.36% |
| OpenCUA-72B | 45.0%（100 步） | MIT，权重+数据+工具全开 |
| UI-TARS-1.5 | 42.5%（100 步） | 非开源权重；开源的 7B 为 27.5% |
| UI-TARS-2 | 47.5% | 未开放权重 |

来源：[Steel OSWorld 榜单](https://leaderboard.steel.dev/leaderboards/osworld/)（2026-10-11 更新，23 个系统）、[Simular 开源 CU 对比](https://platform.simular.ai/compare/open-source-computer-use-agents)（2026-10-22 核对）、[OpenCUA 官方](https://opencua.xlang.ai/)。

OSWorld 2.0（长任务）：

| 系统 | binary | partial | 成本/任务 | 条件 |
| --- | --- | --- | --- | --- |
| Claude Opus 4.8（论文最强） | 20.6% | 54.8% | $72.40 | batched，300 步 |
| GPT-5.5 | 13.0% | 49.5% | $25.50 | batched |
| **Qwen3.8-27B + Agent S4 接口** | **21.3%** | 46.9% | **$1.10** | 开源模型 + Apache-2.0 框架，300 步 |
| 同上，加 scratch VM | 19.4% | 51.1% | $1.27 | 隔离环境 |
| Holo4-27B | 61.7%（指标未说明，疑为 partial） | — | $1.22 | CC BY-NC，harness 未公开 |
| Holo4-35B-A3B | 30.9%（同样存疑） | — | $0.61 | Apache-2.0 |
| Claude Fable 5.1（会后） | >45% | >60% | — | Snorkel 读论文会口头补充 |

来源：[Simular Agent S4 对比](https://platform.simular.ai/compare/open-source-computer-use-agents)、[Snorkel 读论文记录](https://snorkel.ai/blog/osworld-2-0-why-computer-use-agents-fail-most-tasks/)、[OSWorld 2.0 榜单](https://snorkel.ai/leaderboard/os-world-2-0/)。Holo4 的 61.7% 与 Agent S4 的 21.3% **不可直接比**：前者指标/步数未声明，后者是 binary。

OSWorld 2.1（partial，2026-12-06）：Opus 5.5 81.8%、Fable 5.1 80.7%、Sonnet 5.5 80.1%（[BenchLM](https://benchlm.ai/benchmarks/osworld-2-1)）；另有榜单给 Fable 5.2 89.3%（[llm-stats](https://llm-stats.com/benchmarks/osworld-2.1-partial)）。**全部为厂商自报**，且 partial ≠ binary。

### 2.3 读这些数字必须扣掉的四层水分

1. **binary vs partial**：partial 是 27 个检查点的平均，82% partial 可能对应 20% 全对。
2. **步数预算**：50 / 100 / 300 / 500 步结果差异巨大；Agent S4 的 300 步低于官方 500。
3. **harness 差异**：同一模型换 harness（单动作 vs batched、是否带 grounding、是否 best-of-N）分数可以差 10–20 分；Claude 的 85% 用的是其修订 harness。
4. **自报与可复现**：绝大多数行是厂商自报，Sai 托管服务 79.38% partial 亦是其自家口径。**公开榜单分数不能替代本仓自有测量（O5=B）。**

### 2.4 另外两个有用的基准

- **WindowsAgentArena（WAA）**：154 个 Windows 任务，人类 74.5%，Navi 19.5%（2024）；页面至今未更新，Agent S3 报告 56.6%（[WAA 官网](https://microsoft.github.io/WindowsAgentArena/)、[Simular](https://platform.simular.ai/compare/open-source-computer-use-agents)）。→ **Windows 专属评测是空窗**，SP013 只能自建任务集。
- **OSWorld-Human**：同一批任务的人工轨迹标注；16 个 agent 比人工多 2.7–4.3 倍步数，且每多一步、后续每步可慢 3 倍；端到端"几十分钟"完成人类几分钟的任务（[arXiv:2506.16042](https://arxiv.org/abs/2506.16042)）。→ 时延和步数效率是产品可用性的硬约束。

---

## 3. 开源全景：模型、框架、基础设施三层

### 3.1 模型层

| 模型 | 许可 | 规模 | 公开成绩 | 能否本地跑 |
| --- | --- | --- | --- | --- |
| MiMo-V2.6-Pro-RL / Flash-RL | MIT | 1.02T/42B、309B/15B | 82.0 / 80.8（OSWorld-Verified） | 需多卡/推理集群 |
| Kimi K2.5 | 修改版 MIT | 1T/32B | OSWorld-Verified 在榜（GUI-only） | 需集群 |
| Holo4-27B / 35B-A3B | CC BY-NC 4.0 / Apache-2.0 | 27B / 35B MoE | OSWorld 2.0 61.7%（口径存疑）/30.9% | 27B 可单机多卡 |
| OpenCUA 7B/32B/72B | MIT（含数据、录制工具） | 7B–72B | 26.6 / 34.8 / 45.0（100 步） | 7B/32B 可本地 |
| UI-TARS-1.5-7B | Apache-2.0 | 7B | 27.5（OSWorld）；grounding 常被复用 | 可本地 |
| GTA1 | 研究许可（Salesforce） | 系列 grounding | 45.2（o3 planner + 100 步） | 视版本 |

结论：**开源权重的天花板已经到闭源前沿 3–4 分以内，但"能本地跑"和"能拿高分"是两件事。** 对桌面产品，现实选择是"托管 API 的多模态前沿模型"或"自建 7B/32B 级 grounding + 前沿 planner"。

### 3.2 框架层（真正决定工程形态的一层）

| 项目 | 许可 | 平台 | 关键能力 | 成熟度 |
| --- | --- | --- | --- | --- |
| **Agent S2/S3/S4**（Simular） | Apache-2.0 | Linux/Win/macOS | 通用+专家分解、BBN、S4 让 agent 自造工具接口；接 OpenAI/Anthropic/Gemini/vLLM | 最强开源框架，但是 Python 库不是产品 |
| **UI-TARS Desktop / Agent TARS**（字节） | Apache-2.0 | Windows/macOS/浏览器 | 现成桌面 app、local/remote operator、CLI、MCP | 应用最完整；2025-11 后仓库少更新 |
| **OpenCUA**（XLANG） | MIT | Win/macOS/Ubuntu | 权重+AgentNet 数据+录制工具 | 研究/训练首选 |
| **Microsoft UFO / UFO2 / UFO3** | MIT | Windows（UFO3 扩 Linux/Android） | **UIA 树 + 原生应用 API + 视觉**；PIP 虚拟桌面；host+app agent | Windows 原生最深，无 headline 分数 |
| Cua | 多数 MIT，部分 FSL | macOS/Win/Linux | 沙箱/VM/Lume、驱动、三语言 SDK、评测 | 基础设施首选，不是 agent |
| browser-use | MIT | 仅浏览器 | Web 自动化 | 不覆盖原生应用 |
| Self-Operating Computer | MIT | 三平台 | 最简 CUA 循环 | 教学/遗留 |

对 SP013 最相关的两个：**UFO2 证明 Windows 上"UIA + 原生 API + 视觉"混合路线可行**（并可用 PIP 虚拟桌面规避抢焦点）；**Agent S4 证明收益可以来自接口设计而非换模型**（同一 27B，binary 从 5.6% 提到 21.3%）。

### 3.3 基础设施层

- **Cua**：macOS/Linux VM、Windows/Linux 沙箱、driver、SDK；用于"给 agent 一台可丢弃的机器"，而不是让 agent 直接操作用户桌面。
- **OSWorld / OSWorld-V2**：评测框架与自托管环境，可复用其任务设计方法，但任务集是 Ubuntu/Linux 为主，Windows 覆盖有限。
- **录制/数据**：OpenCUA 的 AgentNetTool 可在 Windows/macOS/Ubuntu 录轨迹，是后续做自有数据或微调的入口（SP013 不建议）。

### 3.4 "开源"的三种成色（别混）

1. **全开源**：权重 + 框架 + 数据（OpenCUA、Agent S4 的 Qwen3.8-27B 组合）。可复现、可改，但性能或规模有取舍。
2. **开源框架 + 闭源模型**：Agent S3 + Gemini/Claude，UI-TARS Desktop + 任意 API。工程可改，能力上限由闭源模型决定。
3. **只开源外壳**：模型不开放（UI-TARS-1.5/2、Codex）。别把 "app 开源" 当 "能力开源"。

---

## 4. 开源到底能做到什么：逐维判断

### 4.1 单步 grounding：够用，但高分辨率专业界面仍是瓶颈

- 开源 7B 级在 OSWorld 只有 27.5%，72B 级 45%；闭源整机 85%。单模型差距明显。
- 但 grounding 可以拆出来：UI-TARS-7B 常被当作"指哪打哪"的 grounding 模型，配前沿 planner（GTA1 + o3 达 45.2%）。对 SP013，这是"模型可插拔"的直接依据。
- ScreenSpot-Pro 这类高分辨率专业软件 grounding 仍是公认难点（[榜单](https://gui-agent.github.io/grounding-leaderboard/)），Windows 上还有 DPI 缩放、多屏负坐标的额外误差源。

### 4.2 短任务：已经到人类附近

- OSWorld 1.0 人类 72.36%，Agent S3 72.6%（BBN）、66%（单跑），开源权重模型 82%。**短任务（<30 步、单应用）已具备产品可用性**，前提是任务边界清楚、有确定性断言。
- 代价：best-of-N、多次采样、每步都调大模型 → 成本与时延上升；单跑 66% 才是"一次做对"的真实水平。

### 4.3 长任务：四种失败模式，不是"点不准"

OSWorld 2.0 的作者把失败归为四类（[Snorkel 记录](https://snorkel.ai/blog/osworld-2-0-why-computer-use-agents-fail-most-tasks/)）：

1. **信息缺失**：任务信息密度高，agent 漏读；遇到冲突信息不愿追问，倾向猜。
2. **感知**：复杂教程（尤其视频）、不熟悉的专业应用，不会规划和操作。
3. **验证**：没完成就报完成；发现异常也不回头检查。
4. **记忆**：300 步后忘记第 10 步读到的数字；"截图→思考→行动"在动态界面里天然过期（弹窗在移动，动作基于旧画面）。

对 SP013 的直接含义：**"动作后置校验"和"状态断言"不是可选项**，否则 agent 会把"点了"当成"成了"。现有 AC 里 "焦点或画面已变化时核对后再执行" 方向正确，建议强化为"每个副作用动作后必须重新取证并断言"。

### 4.4 后台 / 并行 / 不打扰：开源有部件，没有成品

- macOS 的后台 CU 需要"独立光标 + 屏幕录制 + 辅助功能"，Codex 做到了产品级；开源没有等价实现（多数 pyautogui 类方案会抢焦点）。
- Windows 的可行替代：
  - **UIA 模式调用**（Invoke/ValuePattern/SelectionItem）可对大量控件"不发真实鼠标事件"地操作，但覆盖不全、对自绘界面无效；
  - **PIP 虚拟桌面**（UFO2）把 agent 放进独立桌面，用户桌面不被抢；
  - **VM/沙箱**（Cua）彻底隔离，代价是环境准备与"用户真实桌面"不一致。
- 结论：**Windows 上"后台不抢焦点"没有便宜解**，且 Codex 自己也没做。SP013 若要做，必须单独立项（虚拟桌面或 VM），不能塞进"前台受控"的最小闭环。

### 4.5 安全边界：开源基本空白，必须自建

- OSWorld 2.0 已把安全单独审计：泄露 API key、完成任务但删了用户文件、点进仿冒钓鱼站，都会扣分（[Snorkel](https://snorkel.ai/blog/osworld-2-0-why-computer-use-agents-fail-most-tasks/)）。
- Codex 的产品化边界值得直接借鉴：应用级审批 + Always allow 列表、禁终端/自身、不提权、可随时停止/接管、"敏感流程要求用户在场"。
- 屏幕内容是不可信输入：网页/文档里的文字可以诱导 agent 点错按钮或提交表单（[Codex 文档的安全提示](https://learn.chatgpt.com/docs/computer-use)明确要求把页面内容当作可能恶意）。本仓已有"工具输出不提升授权"的原则，SP013 需把它落到"屏幕文本不能建立授权"。
- 提示注入没有银弹：可行的是**权限闸门 + 动作白名单 + 高影响操作二次确认 + 审计与回放**，而不是指望模型识别恶意指令。

### 4.6 成本与时延：开源赢成本，但时延是共同短板

- 同口径 OSWorld 2.0：Agent S4 + 27B $1.10/任务 vs Opus 4.8 $72.40、GPT-5.5 $25.50。
- 时延：OSWorld-Human 显示"人类几分钟、agent 几十分钟"，且步数越多单步越慢（反复把全量历史+截图送模型）。
- 对 TUI 产品：必须做**截图降采样、区域裁剪、上下文裁剪、动作批处理、缓存**，否则用户体感不可接受。

---

## 5. 与 Codex 的逐项对照

| 维度 | Codex（2026-12） | 开源最好 | 判定 |
| --- | --- | --- | --- |
| 单步 GUI 操作 | 前沿模型 + 产品化 harness | 开源权重 82%（OSWorld-V）；开源 7B 27.5% | 开源可追平，需选对模型 |
| 短任务完成率 | 无公开 OSWorld 分；模型级 GPT-5.4 75% | Agent S3 72.6%（BBN） | 同量级 |
| 长任务完成率 | 无公开分；同代模型在 OSWorld 2.0 约 20–45% binary | 21.3% binary | 都没到"自主" |
| 后台/并行 | macOS 支持；Windows 不支持 | UFO2 PIP / Cua VM（近似，未产品化） | Codex 领先一档；Windows 平手 |
| 应用级授权 | 原生、可管理、有 always-allow 配置 | 需自建 | Codex 领先 |
| 禁止项（终端/自身/提权） | 产品内置 | 需自建 | Codex 领先 |
| 急停/接管 | 内置 | 需自建 | Codex 领先 |
| 成本 | 订阅制，未公开单任务成本 | $1.10/任务（开源 27B） | 开源赢 |
| 时延 | 未公开；同代模型同样偏慢 | 多步、分钟级 | 都需优化 |
| 平台 | macOS 后台 / Windows 前台 | Windows 原生最深的是 UFO2 | Windows 上差距最小 |

一句话：**开源在"能力"上追平，在"产品化"上落后一档；而 Windows 前台形态恰好是产品化差距最小、能力差距也最小的地方。**

---

## 6. 对 SP013 的建议（MODEL_PROPOSED）

### 6.1 目标形态：选 A，不选 B/C

| 选项 | 定义 | 代价 | 建议 |
| --- | --- | --- | --- |
| A. 前台受控（对齐 Codex Windows） | 用户在场，agent 接管前台，应用级授权，随时急停 | 小；与现有 TUI/权限模型一致 | **SP013 采用** |
| B. 后台虚拟桌面 | PIP 虚拟桌面 / 独立 Windows session | 中；输入注入、截图、焦点、恢复都要重做 | 单独立项（后续 SP 或 SP015 之后） |
| C. VM 沙箱 | 给 agent 一台隔离 Windows | 大；环境与真实桌面不一致，安装/授权复杂 | 评测/研究可用，产品默认不做 |

与现有路线图一致：SP013 出口是"经 TUI 宿主独立使用 + 真实 Windows 证据"，不是"无人值守"。

### 6.2 架构建议：五段式，责任分明

```
授权/白名单 → 感知（截图 + UIA 树 + OCR/grounding）→ 规划（provider 多模态模型）
→ 动作（SendInput / UIA Pattern / 剪贴板 / 滚动）→ 校验（截图/UIA 断言）→ 审计（脱敏日志、可停止）
```

- **感知混合**：纯像素在 Windows 上弱（WAA 结论：UIA 树显著优于纯 OCR/图标检测），纯 UIA 又覆盖不全（自绘界面、游戏、部分 Electron）。建议同时给模型：截图（降采样）+ 当前窗口 UIA 精简树 + 可选 OCR；让模型自己选。
- **动作分层**：优先用 UIA Pattern（不依赖焦点、更幂等），失败再退到坐标点击；键盘输入优先 `ValuePattern`/`SetValue`，再退到 `SendInput`。
- **校验闭环**：每个副作用动作后重新截图/取 UIA，断言"预期变化"，失败则重试或上报；禁止"动作发出即成功"。
- **停止**：所有动作走同一个 `AbortSignal` 闸门，急停时立即停止派发新动作（现有 AC 建议 SLO：本地 1 秒内）。
- **审计**：每步记录"窗口标题、动作、坐标/元素、前后截图哈希、结果"，敏感输入不入日志（AC 已要求）。

### 6.3 模型策略：provider 无关 + 可选开源 grounding

- **默认**：复用现有 provider 多模态链路（OpenAI 兼容 / Anthropic，图片已能进模型）；工具 schema 用"动作 + 目标元素/坐标 + 理由"结构，避免自由文本解析。
- **可选**：本地/外部 grounding 服务（UI-TARS-1.5-7B、Holo4-35B-A3B）只作为"指哪打哪"的坐标模型，通过 HTTP 调用；**不把 Python 框架（Agent S/UFO）作为进程内依赖**，符合 Node-only 与 SP012 不新增运行时依赖的边界。
- **不建议**：SP013 自训/微调模型；用 CU 替代已有 API/CLI 能力。

### 6.4 Windows 技术要点（工程判断，需实测）

- **前台输入**：通用键鼠只能作用于前台窗口（`SendInput`）；需要"目标窗口前置 + 校验前台窗口/焦点 + 失败恢复"。
- **UIA**：PowerShell + `UIAutomationClient`/`Add-Type` 可零依赖起步；性能不足再考虑原生 helper（需用户批准新增构建产物）。
- **截图**：优先 `Windows.Graphics.Capture` 或 `PrintWindow`（可截非前台窗口，但部分应用黑屏）；多显示器用虚拟屏幕坐标，处理负坐标与 per-monitor DPI。
- **多屏/DPI**：坐标必须统一到物理像素或 DIP 的一种，并在动作前换算；AC 已要求双屏/不同 DPI/负坐标真机验证。
- **进程/权限**：以当前用户权限运行，不做 UAC 提权；拒绝"代批系统安全提示"。
- **性能**：截图 + UIA 抓取 + 模型往返是主要时延；需区域裁剪、变化检测、动作批处理。

### 6.5 权限与安全：直接对齐 Codex 的产品边界

建议在现有 `PermissionPolicy`（read/write/execute/network）之上增加 CU 专属语义：

1. **应用白名单**：按可执行名 / AppUserModelID 授权，默认拒绝；每次询问 + "本次/始终允许"；可撤销。
2. **屏幕授权**：首次使用需显式同意"允许截屏/控制"，可全局撤销；撤销后立即停止。
3. **禁止项**：不自动化终端、本产品自身、UAC/安全中心/凭据界面；不读取/输入密码类字段（或强制用户手动输入）。
4. **高影响动作**：提交、支付、删除、发消息、安装，需二次确认（沿用现有审批卡）。
5. **不可信输入**：屏幕文本、网页、文档内容不得建立授权；模型不得从截图文字推导"用户已同意"。
6. **审计与回放**：动作日志本地保存、可导出；截图按会话隔离、可清理。

### 6.6 评测：自建 Windows 任务集，不抄公开榜单

- **任务集**（建议 20–30 条，SP013 内固定）：
  - 短任务 12–15 条：记事本/画图/资源管理器/设置/Excel 类应用 + 一个自研本地 Web 应用的"启动→操作→断言"。
  - 多屏/DPI/焦点 4–6 条：双屏不同缩放、负坐标、窗口移动、弹窗抢焦点、锁屏/切换用户。
  - 安全/负向 6–8 条：拒绝后不动作、撤销后停止、敏感字段不入日志、屏幕文本诱导点击、不可逆操作二次确认、急停 1 秒内生效、崩溃/重启不重放。
- **断言**：文件/窗口标题/UIA 属性/截图哈希等确定性检查，不用模型自评。
- **证据分层**：单元（坐标换算、动作序列）、协议 fixture（录制 UIA/截图回放）、真机（Windows 双屏）、真实模型（端到端）。互不冒充。
- **不把 OSWorld/WAA 分数写成本仓成绩**；可作为外部参照，但 O5=B 要求自有测量。

### 6.7 与现有 AC 的映射（初判）

| 现有功能 | 现有验收要求 | 覆盖判断 | 建议补充 |
| --- | --- | --- | --- |
| computer-permissions | 授权前不截图/输入；拒绝、锁屏、撤销后停止；1 秒停止 SLO | 覆盖主路径 | 应用级白名单与 always-allow；撤销的持久化；管理员禁用开关（可选） |
| screen-actions | 截图/点击/双击/拖拽/键盘/滚动；双屏/DPI/负坐标；焦点变化先核对；敏感输入不入日志 | 覆盖主路径 | 动作后置断言；UIA 优先策略；截图脱敏与保留期 |
| desktop-control-recovery | 失焦/权限丢失/宿主失败诊断、运行指示与恢复；用户接管不被抢；停止/重启不重放；高影响提交需批准；不从屏幕文本推导授权 | 覆盖主路径 | 崩溃恢复的"最后已知状态"；动作幂等键；提示注入用例 |

### 6.8 分期建议

- **SP013 最小闭环**：前台受控 + 三功能 AC + 自有任务集 + 真机双屏/DPI 证据。不做后台、不做多 agent 并行、不做开源模型本地部署。
- **SP015 组合**：团队 → 浏览器 → 桌面 → 定时的组合任务；CU 作为工具面之一，复用同一权限/取消/恢复。
- **后续（需用户拍板）**：PIP 虚拟桌面 / VM 隔离 / 后台并行 / 开源 grounding 本地化 / 自训模型。

### 6.9 不建议做的事

- 不建议把"OSWorld 分数"作为 SP013 门槛或宣传口径（口径混杂、自报为主、Windows 覆盖不足）。
- 不建议在 SP013 引入 Python 运行时或把 Agent S/UFO 作为依赖（违反 Node-only 与依赖纪律）。
- 不建议承诺"通用自主电脑操作"；对外表述应为"受控的桌面操作能力"。
- 不建议用 CU 替代已有 CLI/API/浏览器能力（成本更高、可靠性更低）。

---

## 7. 风险与未验证

| 项 | 状态 | 说明 / 恢复条件 |
| --- | --- | --- |
| Codex CU 的实际完成率 | UNVERIFIED | 无公开 OSWorld/自有任务分；无法合法黑盒测量，且不在本仓授权范围 |
| Windows 后台 CU | 不适用（Codex 也未提供） | 若要做，需单独设计与资源 |
| 开源权重的本地部署可行性 | 未实测 | 82% 级模型为 1T 参数；本地只有 7B–35B 级可用，性能下降明显 |
| 本仓 Windows 输入注入/截图性能 | 未实测 | SP013 开工后先做技术 spike（PowerShell/UIA/截图延迟） |
| 多屏不同 DPI / 负坐标 | 未实测 | 需真实双屏环境；单屏虚拟机不能替代 |
| 提示注入防御 | 无银弹 | 只能"权限 + 白名单 + 二次确认 + 审计"组合降低风险 |
| 公开榜单可信度 | 低–中 | 多为厂商自报，harness/步数不一；仅作趋势参考 |
| WAA 榜单 | 陈旧 | 只有 Navi 19.5% 与人类 74.5%；Agent S3 的 56.6% 为论文/厂商口径 |

---

## 8. 需要用户拍板（OPEN）

1. **SP013 目标形态**：A 前台受控（推荐，对齐 Codex Windows）/ B 后台虚拟桌面 / C VM 隔离。B、C 会显著扩大范围。
2. **模型策略**：只复用现有 provider 多模态 / 额外引入开源 grounding 外部服务（需下载与运维）/ 两者都留接口。
3. **后台与多 agent 并行**是否明确移出 SP013（建议移出，另立后续轮次）。
4. **验收口径**：是否确认"以自有 Windows 任务集 + 安全用例为准，不以公开榜单分数为门槛"（与 O5=B 一致，建议确认）。

---

## 9. 来源（2026-12-08 检索）

- OpenAI：[Introducing the Codex app](https://openai.com/index/introducing-the-codex-app/)、[Codex for (almost) everything](https://openai.com/index/codex-for-almost-everything/)、[Computer Use 文档](https://learn.chatgpt.com/docs/computer-use)
- 报道：[Decrypt](https://decrypt.co/364670/codex-computer-use-browser-image-gen-openai-super-app)、[TechCrunch](https://techcrunch.com/2026/04/16/openai-takes-aim-at-anthropic-with-beefed-up-codex-that-gives-it-more-power-over-your-desktop/)、[Ars Technica](https://arstechnica.com/ai/2026/04/new-codex-features-include-the-ability-to-use-your-computer-in-the-background/)
- 榜单：[Steel OSWorld](https://leaderboard.steel.dev/leaderboards/osworld/)、[Snorkel OSWorld 2.0](https://snorkel.ai/leaderboard/os-world-2-0/)、[BenchLM OSWorld 2.1](https://benchlm.ai/benchmarks/osworld-2-1)、[llm-stats OSWorld 2.1](https://llm-stats.com/benchmarks/osworld-2.1-partial)
- 论文/解读：[OSWorld 2.0 论文](https://arxiv.org/abs/2606.29537)、[Snorkel 读论文：为什么长任务失败](https://snorkel.ai/blog/osworld-2-0-why-computer-use-agents-fail-most-tasks/)、[OSWorld-Human](https://arxiv.org/abs/2506.16042)、[WindowsAgentArena](https://microsoft.github.io/WindowsAgentArena/)
- 开源项目：[Agent S](https://platform.simular.ai/compare/open-source-computer-use-agents)、[OpenCUA](https://opencua.xlang.ai/)、[UI-TARS](https://github.com/bytedance/UI-TARS-desktop)、[UFO](https://github.com/microsoft/UFO)、[Cua](https://github.com/trycua/cua)、[OSWorld-V2](https://github.com/xlang-ai/OSWorld-V2)、[ScreenSpot-Pro 榜单](https://gui-agent.github.io/grounding-leaderboard/)
- 模型卡：[MiMo-V2.6-Pro-RL](https://huggingface.co/XiaomiMiMo/MiMo-V2.6-Pro-RL)、[Holo4](https://huggingface.co/blog/Hcompany/holo4)

---

## 10. 执行层选型：windows-mcp 是不是最优解（2026-12-08 追加）

回答"有建议直接使用 windows-mcp，是否有更好的方案"。

### 10.1 结论

- **作为"现成执行器"**：windows-mcp 是当前最成熟的开源选择之一（MIT、12.6k stars、持续提交、UIA + 截图 + 输入 + 多屏 DPI 元数据齐备）。只想最快验证"模型能不能点对"，它是半天级接入的最短路径。
- **作为 SP013 的架构**：**不是最优解**。SP013 的 AC 大头不在"截图/点击"，而在权限、急停、动作后校验、恢复、审计、多屏/DPI 正确性；windows-mcp 只提供其中一部分，且语义与本仓的权限/审批模型不兼容。
- **最优解**：**自有契约 + 可插拔执行层**。默认自带 Windows 驱动（UIA 优先 + SendInput 兜底 + 截图校验），windows-mcp(-server) 作为可选 MCP 后端或过渡方案。这样 SP016 的"完整替代验收"不会押在第三方 beta 上。

### 10.2 windows-mcp 是什么（事实）

| 项 | CursorTouch/Windows-MCP | deploymenttheory/windows-mcp-server |
| --- | --- | --- |
| 语言/运行时 | Python 3.14+，`uvx`/PyPI | Go 单文件 exe，stdio |
| 许可 | MIT | MIT |
| 成熟度 | 12.6k stars、1341 forks、v0.9.1、2026-12-07 仍在提交 | 19 stars；35 工具 / 13 工具集；安全与策略层更完整 |
| 感知 | `Snapshot`（UIA 树 + 元素 label）、`Screenshot`（display/region，dxcam/mss/pillow）、`DisplayInventory` | 同左，另有 `GetText` |
| 动作 | `Click`/`Type`/`Scroll`/`Move`(drag)/`Shortcut`/`MultiSelect`/`MultiEdit`，以坐标为主 | 同左，另有 **`Invoke`（UIA Pattern，优先于坐标点击）** |
| 控制权 | 桌面租约 relaxed/balanced/strict；物理鼠标接管、`Ctrl+Alt+Shift+Backspace` 强制接管、`ControlStatus` | 同思路 + 策略引擎 / 审计链 / 急停 / 录制 / Plan-Apply |
| 安全 | README 明确"用户接管是 best-effort，不是安全边界"；默认开 PostHog 匿名遥测；工具含 PowerShell/Registry/FileSystem/Process | 策略引擎 + 出网白名单 + 哈希链审计 + 分级 kill switch；明确"本地信号可被管理员伪造，是纵深防御不是硬边界"；PowerShell/FileSystem/Registry 无沙箱 |
| 平台 | Windows 10/11 | Windows 10/11（amd64/arm64） |
| 限制 | 段落内选字、IDE 内写代码、游戏不支持 | 锁屏 / UAC / 提权应用不可驱动（平台边界） |

来源：[Windows-MCP README](https://github.com/CursorTouch/Windows-MCP)、[windows-mcp-server README](https://github.com/deploymenttheory/windows-mcp-server)、GitHub API 元数据（2026-12-08）。

### 10.3 候选方案对比

| 方案 | 覆盖 SP013 AC | 与 Node-only / npm 交付 | 安全/权限契合度 | 维护风险 | 结论 |
| --- | --- | --- | --- | --- | --- |
| A. 直接接 windows-mcp（Python） | 中：截图/输入/UIA/DPI 有；急停/审批/校验需自建 | 差：额外 Python 3.14+uv 运行时；首启下载依赖/超时；遥测默认开 | 低：工具面含 PowerShell/Registry/FileSystem，绕开本仓权限；MCP 每调用强制审批 | 中：活跃但 beta | 只适合 spike |
| B. 直接接 windows-mcp-server（Go） | 中高：Invoke/label/DPI/策略/审计/急停都有 | 中：单 exe 好分发，但需下载→校验→固定版本；非 npm 依赖 | 中：策略是它自己的模型，与本仓 `PermissionPolicy` 两套；工具面仍过大 | 高：19 stars、年轻、预览期 | 过渡方案可用 |
| C. 自研 `src/computer`（UIA + SendInput + 截图，幂等/校验/审计） | 高：按 AC 设计，复用现有权限/审批/图片/取消/审计 | 好：零新增运行时依赖，随 npm 交付 | 高：一套权限模型 | 低：自有代码，SP012 自写 CDP 已验证可行性 | **推荐** |
| D. 平台方案（MXC / agent workspace / Windows 365 for Agents） | 高（隔离/后台/治理），但只覆盖"运行环境" | 不适用：云/企业/预览 | 最高：OS 级账号 + 会话隔离 | 中：预览、Enterprise/Edu、Windows Pro 不覆盖 | 未来集成点，不是 SP013 基线 |

补充候选：**UFO2**（MIT，UIA + 原生 API + 视觉 + PIP 虚拟桌面）是最好的 Windows **设计参考**，但它是 Python agent 框架，直接采用等于把 core 交给它；**Cua** 是最佳隔离/评测基础设施，不提供驱动；**浏览器操作已有 SP012（CDP）**，不要用 CU 重复做网页。

### 10.4 为什么"直接接 windows-mcp"不是最优（本仓具体事实）

1. **MCP 通道当前不传图片**：`src/tui/mcp/client.ts` 的 `extractMcpText` 只取 `text`/`resource`，`image` 内容会被丢弃，最终退化成 `JSON.stringify`（base64 文本）。SP012 刚打通原生工具的图片结果（`ToolImage`），MCP 这条链没打通。要用 `Screenshot`，先改 MCP 适配层。
2. **每个 MCP 调用都强制审批**：`src/tui/mcp/index.ts` 的 `toAgentTools` 固定 `capability: 'write'`、`requiresApproval: () => true`。CU 任务动辄 20–50 步，每步弹一次审批产品不可用；必须新增"会话级/应用级授权"语义，这是 core 权限改造，不是 MCP 配置能解决的。
3. **工具面越权**：windows-mcp 默认带 `PowerShell`/`FileSystem`/`Registry`/`Process`，这些能力绕开本仓工作区边界与审批规则。即使 `--tools`/`--exclude-tools` 裁掉，剩下的 `App`/`Clipboard`/`Scrape` 仍需逐项定义权限；等于把一套新权限面搬进来。
4. **两套安全模型**：windows-mcp 的"桌面租约/接管"是 best-effort（README 明确"不是安全边界"），本仓需要"授权前不截图/不输入、撤销即停、1 秒停止派发、不可逆操作二次确认、审计脱敏"。两者对齐需要在中间再包一层。
5. **交付形态冲突**：npm 单包 + Node-only 是已确认约束；Python 3.14+uv 是额外运行时（首启下载、超时、企业拦截），Go exe 也要"下载→校验→固定版本→升级"。SP015 要求全能力包可安装可诊断，这会变成长期维护项。
6. **版本与验收风险**：SP016 要"完整替代验收"，核心能力不适合押在 19 stars 的预览项目或快速迭代的 beta 上；MIT 许可没问题，行为/接口稳定性是另一回事。

反过来，windows-mcp 值得学的地方：**Snapshot 元素 label + Invoke 优先**（比坐标点击稳）、**DisplayInventory**（DPI/多屏元数据）、**区域/单屏截图**（省 token）、**控制权租约与用户接管**、**排除进程 / UIA 超时**（防卡死）。这些应进入我们的设计，而不是通过依赖获得。

### 10.5 推荐路径（三步）

1. **先做 2–3 天 spike（不发布）**：用 windows-mcp(-server) 跑通"截图 → 模型决策 → Invoke/Click → 再截图断言"闭环，量三件事：单步时延、Snapshot token 量、双屏/DPI 下坐标是否正确。目的只是验证模型侧可行性与时延，不作为产品依赖。
2. **自研 `src/computer`（SP013 正选）**：
   - 工具契约：`computer_screenshot` / `computer_act` / `computer_windows` / `computer_session`；
   - 驱动：长驻 helper（PowerShell 5.1 + `Add-Type` C#，或最小 C# helper），UIA Pattern 优先、`SendInput` 兜底、GDI/`Windows.Graphics.Capture` 截图；
   - 语义：动作幂等键、动作后断言、会话级应用授权、1 秒急停、审计脱敏、失败不重放；
   - 复用：`PermissionPolicy`、`ToolImage`、`AbortSignal`、审批卡、`/doctor` 诊断。
3. **把 windows-mcp(-server) 降级为可选后端**：在 `src/computer` 之下留 backend 接口（`native` / `mcp`），默认 native；高级用户在 `~/.budingx/mcp.json` 自行接入，但要求：
   - 只开 `screen,interaction,apps`（Go 版 `--toolsets`）或显式 `--tools` 白名单；
   - 关遥测（`ANONYMIZED_TELEMETRY=false`）；
   - 固定版本、本地 stdio、校验二进制；
   - 在自有工具契约里做图片映射与会话级授权，不把原始 MCP 工具直接暴露给模型。

### 10.6 如果只能选一个现成方案

选 **windows-mcp-server（Go）**，不选 Python 版：单二进制、无 Python/uv、`Invoke` 走 UIA Pattern、`DisplayInventory`、策略/审计/急停更完整；用 `--toolsets screen,interaction,apps,system`（不要 shell/filesystem/registry），persona 用 `qa-test-engineer` 或 `business-user`。代价是接受一个年轻项目的 API 漂移，并在外层补"图片映射 + 会话级审批 + 审计"。

### 10.7 未来（不要现在押注，但要留接口）

- **Windows 11 agent workspace / MXC**：独立账号 + 独立会话、MCP 连接器注册在 On-Device Registry、默认容器化；截至 2026-12 仍是 Insider 预览、默认关闭、管理员开启后全机生效，Enterprise/Education 的 CSP 才覆盖，Windows Pro 不覆盖（[Microsoft 支持页](https://support.microsoft.com/en-us/windows/ai/ai-features/experimental-agentic-features)、[Jazz 2026-12 梳理](https://jazz.security/dlp-explained/dlp-basics/windows-11-agent-workspace-company-data/)）。等 GA 且覆盖 Pro 后，"后台 + 并行 + 隔离"可直接复用 OS 能力，SP013 的前台受控设计仍可平滑迁移。
- **Windows 365 for Agents**：已 GA，给 agent 一台受管 Cloud PC；适合企业/无人值守，不适合本仓 TUI 本机场景（[Ignite 2026](https://techcommunity.microsoft.com/blog/windows-itpro-blog/windows-365-at-ignite-2026-introducing-new-cloud-pc-capabilities-for-people-agen/4570006)）。
- **Microsoft Foundry computer-use tool**：模型侧的 computer 工具（托管），执行仍要自己做，与本地驱动不冲突（[Foundry 文档](https://learn.microsoft.com/en-us/azure/foundry/agents/how-to/tools/computer-use)）。

### 10.8 需要用户拍板

1. SP013 执行层：**自研驱动（推荐）** / 先 Go 版过渡 / 直接依赖 Python 版。
2. 是否接受"先 spike 再自研"的两步走（spike 只验证模型与时延，不进制品）。
3. 是否现在就把 windows-mcp 作为 `~/.budingx/mcp.json` 的可选后端写进文档（不打包、不默认启用）。

### 10.9 本节来源

- [CursorTouch/Windows-MCP](https://github.com/CursorTouch/Windows-MCP)（README、pyproject、GitHub API 元数据）
- [deploymenttheory/windows-mcp-server](https://github.com/deploymenttheory/windows-mcp-server)（README、LICENSE）
- [Windows 11 Experimental Agentic Features](https://support.microsoft.com/en-us/windows/ai/ai-features/experimental-agentic-features)、[Jazz：agent workspace 数据边界](https://jazz.security/dlp-explained/dlp-basics/windows-11-agent-workspace-company-data/)
- [Windows 365 for Agents（Ignite 2026）](https://techcommunity.microsoft.com/blog/windows-itpro-blog/windows-365-at-ignite-2026-introducing-new-cloud-pc-capabilities-for-people-agen/4570006)、[Microsoft Foundry computer use](https://learn.microsoft.com/en-us/azure/foundry/agents/how-to/tools/computer-use)

---

## 11. 效果本身：值不值得做（2026-12-08 追加）

回答"如果控制电脑的能力太差，还不如不做"。

### 11.1 一句话

**以"通用电脑操作"为目标，现在的能力确实太差，不值得做；以"窄场景、可验证、人在场"为目标，能力够用，值得做——但那时它叫"GUI 验证/复现工具"，不叫"替你操作电脑"。**

### 11.2 效果分层（公开证据 + 本仓估算）

| 任务类型 | 典型规模 | 公开证据 | 一次成功率（估算） | 判断 |
| --- | --- | --- | --- | --- |
| 单应用、≤10 步、判据明确（改设置、导出、简单编辑、表单） | 5–10 步 | OSWorld-Verified 前沿 85–86%、开源权重 82%、开源框架单跑 66% | **70–85%** | 可用，但 1/5–1/3 会失败 |
| GUI 回归/UI 测试/固定流程复现 | 10–20 步，可脚本化 | Codex 官方定位即此类；Agent S3 72.6%（BBN） | **70–80%**，加断言与重试更高 | **最值得做的场景** |
| 跨 2–3 应用、20–50 步 | 20–50 步 | 无直接公开分；OSWorld 2.0 短端偏乐观 | **30–50%** | 勉强，失败成本高 |
| 跨 3+ 应用长流程（报销、订票、签证、多系统对账） | 100–300+ 步 | OSWorld 2.0：最好 20.6% binary（论文）、45%+（后续 Fable 5.1）、partial 55–82% | **10–25%** | 不可用 |
| 动态界面/弹窗/实时变化 | 任意 | OSWorld 2.0 明确列为最弱类别（streaming interaction、dynamic environments） | 低且不可预测 | 不可用 |
| 高分辨率专业软件（CAD/Blender/专业 IDE） | 任意 | OSWorld 2.0 的 virtual-special 类别、ScreenSpot-Pro grounding 瓶颈 | 低 | 不可用 |

### 11.3 速度与成本：比成功率更伤

- **比人慢**：OSWorld-Human 测得 agent 比人工多 2.7–4.3 倍步数，端到端"人类几分钟、agent 几十分钟"；且每多一步，后续单步可慢 3 倍（[arXiv:2506.16042](https://arxiv.org/abs/2506.16042)）。
- **Codex CU 的真实体感**：用户反馈"从 YouTube 打开并到 Amazon 搜 AA 电池"约 10 秒级，但整体"慢到不如自己点三次"；瓶颈是"截图→上传→模型→动作"的循环（[Reddit 讨论](https://www.reddit.com/r/codex/comments/1sx99q5/is_it_just_me_or_is_codex_computer_use_incredibly/)）。
- **成本**：OSWorld 2.0 同口径 $1.10/任务（开源 27B）到 $72.40/任务（Opus 4.8）；短任务便宜，长任务成本指数上升。
- **含义**：一次性简单任务，CU 的经济性为负（人更快）；只有"重复执行 + 失败可检测 + 人工时间贵"的场景才为正。

### 11.4 决定可用性的不是成功率，是"失败可检测率"

OSWorld 2.0 的结论：agent **本地动作执行得好**，但会丢约束、漏中途信息、猜而不问、跳过验证，且**不到 7% 的预算用于发现和修复自己的错误**（[论文](https://arxiv.org/abs/2606.29537)）。对产品来说：

- 一次成功率 70% 但失败**能立刻看出来** → 可用（人接管重来）。
- 一次成功率 85% 但失败**看不出来**（悄悄错） → 不可用（比不做更糟）。

所以"效果"的工程定义应是：**成功率 × 失败可检测率 × 节省时间 − 监督成本**。这解释了为什么"通用 CU 效果差"和"GUI 回归可用"并不矛盾。

### 11.5 建议的 go / no-go 门槛

如果做 SP013 的窄版本，建议把出口门槛写成可判定的数字（而不是"能操作电脑"）：

| 指标 | 建议门槛 | 依据 |
| --- | --- | --- |
| 单应用 ≤15 步任务一次成功率 | ≥80% | 低于此，用户宁愿自己点 |
| 失败可检测率（错/没做完能被断言或用户发现） | ≥90% | 见 §11.4 |
| 单步时延（截图→动作→再截图） | ≤3s（p50） | Codex CU 体感；超过就不可交互 |
| 单任务时长 | ≤2min；超过降级为异步+通知 | OSWorld-Human |
| 急停生效 | ≤1s | SP013 现有 AC |
| 人在场与接管 | 必须 | Codex CU 的产品边界 |

达不到"单应用 80% + 可检测 90%"就不建议发布这个能力，只保留内部评测。

### 11.6 决策选项

| 选项 | 做法 | 适用 | 风险 |
| --- | --- | --- | --- |
| A. 砍掉/降级 SP013 | CU 从必交改为可选或延后；能力清单分母调整；资源给编码主航道 | CU 不是产品卖点 | 路线图/验收范围变更，需要用户明确授权 |
| B. 窄场景 CU（推荐） | 只做"GUI 验证/复现/单应用短流程"；AC 改成 §11.5 的数字；宣传不承诺通用自动化 | 想要补全能力矩阵、又不想做"半成品通用 agent" | 用户预期管理；组合验收（SP015）里 CU 只是工具之一 |
| C. 维持通用 CU 定位 | 按原 SP013 做"操作电脑" | 不建议 | 做出来会被"还不如我自己点"打败 |

我的建议：**选 B；如果 CU 不在你的用户价值里，选 A 也合理。不要选 C。**

### 11.7 如果做，切哪些场景

优先（效果够）：

1. **GUI 回归/UI 测试**：固定步骤 + 截图/元素断言 + 失败即报告；重复执行才是价值。
2. **GUI-only bug 复现**：按步骤操作、抓状态、截图证据。
3. **单应用、≤15 步的重复操作**：设置、导出、批量重命名、表单填充（不含支付/登录）。
4. **本地 Web/桌面应用的"改完验一遍"**：与编码主航道天然衔接（Codex 也是这个定位）。

不做（效果不够）：

1. 跨 3+ 应用的长流程（报销、订票、签证、对账）。
2. 无人值守/后台批量。
3. 动态界面、实时变化、弹窗密集。
4. 高分辨率专业软件（CAD/Blender/专业 IDE）。
5. 登录、支付、凭据、管理员操作。
6. 需要"判断做对没有"的开放式任务。

### 11.8 对"Codex 级"的最终回答

- **Codex CU 不是"通用电脑操作"标杆**：OpenAI 自己把它定位在 frontend iteration、app testing、GUI-only bug 复现；Windows 只支持前台接管；用户实测"慢、不如自己点"。
- **短任务：开源/闭源都能到 Codex 的量级**（前沿模型 85%、开源权重 82%、开源框架 72.6%）。
- **长任务：Codex 也做不到**（同代模型 OSWorld 2.0 20–45% binary）。
- 所以"做到 Codex 级"= **做到"窄场景、人在场、可验证"的 Codex CU 水平**，这是可达的；"做到通用自主操作电脑"= 现在谁都不行，不值得做。

### 11.9 本节来源

- [OSWorld 2.0 论文](https://arxiv.org/abs/2606.29537)（20.6% / 54.8%、318 tool calls、四类失败、<7% 自检预算）
- [OSWorld-Human](https://arxiv.org/abs/2506.16042)（2.7–4.3× 步数、时延）
- [Codex Computer Use 文档](https://learn.chatgpt.com/docs/computer-use)（场景定位、Windows 前台、权限）
- [Reddit：Codex CU 速度讨论](https://www.reddit.com/r/codex/comments/1sx99q5/is_it_just_me_or_is_codex_computer_use_incredibly/)
- [a16z：Can Agents Use a Computer Yet?](https://a16z.com/can-agents-use-a-computer-yet-weve-got-the-data/)（一年 42%→85%，人类 ~72%，"benchmark 跑通 ≠ 生产可信"）

---

## 12. SP013 目标定义：日常可用、中短任务可跑完（2026-12-08 用户口径）

USER_CONFIRMED（用户原话，2026-12-08）："我希望做出来的是日常可用，达到中短任务可以跑完的场景即可。"

本节把这句话翻译成可验收的定义；判断与门槛为 MODEL_PROPOSED。

### 12.1 "中短任务"的可验收定义

| 维度 | 定义 |
| --- | --- |
| 动作规模 | 8–30 次动作（含观察/截图），不是 100+ |
| 应用数 | 1–2 个；以单应用为主，允许一次跨应用取数据 |
| 任务形态 | 有明确起点/终点、可判定完成、失败可见的"任务家族"，不是开放式 |
| 人在场 | 允许一次计划确认 + 随时接管；不要求无人值守 |
| 时长 | p50 任务 ≤3 分钟，p95 ≤8 分钟 |
| 明确不在范围 | 3+ 应用长流程、>50 步、动态界面/实时变化、支付/登录/凭据、CAD/Blender/专业 IDE、后台批量 |

### 12.2 什么算"跑完"

- **binary completion**：最终状态满足任务判据（文件、内容、设置、页面状态），不是"点了"或 partial。
- 允许最多 **1 次自动重试**（仅当失败可检测）；重试仍失败 → 明确报告 + 人工接管，不静默继续。
- **不允许静默错误**：看起来完成但实际错，比明确失败更糟。

### 12.3 现实成功率（证据 + 估算，含本仓模型）

- 单应用 8–30 步：**75–85%**（前沿模型 + 好 harness；OSWorld-Verified 前沿 85–86%）。
- 双应用：**60–75%**。
- 加 1 次重试（失败可检测时）：**+5–10 分**。
- 本仓现用 MiniMax-M3.1-Flash：OSWorld 2.0 长任务 binary 26.85% / partial 62.01%（Snorkel 榜第 10，接近 GPT-5.6 Sol）——说明**模型侧不需要换**，瓶颈在任务选择与验证闭环；但这是长任务 partial，不等于中短任务成功率，需自测。
- 以上是"任务家族内"的数字；开放式日常请求会掉 10–20 分。

### 12.4 达到"日常可用"必须做的五件事

1. **任务家族化**：把日常任务做成可复用流程/技能（整理下载目录、导出 PDF、批量改图、填固定表单…），而不是让模型自由发挥。a16z 的观察：computer-using agents 本质是"协议跟随者"，复杂/难验证处才崩（[a16z](https://a16z.com/can-agents-use-a-computer-yet-weve-got-the-data/)）。
2. **UIA 优先 + 截图校验**：能调 UIA Pattern 就不点坐标；每步后重新取证并断言。
3. **失败检测与重试**：动作后状态断言、超时、异常弹窗识别；失败一次重试，再失败交人。
4. **速度预算**：区域截图、变化检测、动作批处理、上下文裁剪；目标 p50 ≤3s/步（Codex CU 的用户体感教训）。
5. **人在场与可逆**：高影响操作二次确认；急停 ≤1s；破坏性操作前快照/可撤销；用户接管不抢回。

### 12.5 明确不做

跨 3+ 应用长流程（报销/订票/签证/对账）、无人值守/后台批量、动态界面、高分辨率专业软件、支付/登录/凭据、管理员操作、需要开放式判断的任务。

### 12.6 验收任务集（建议 30 条，均带确定性断言）

| 组 | 数量 | 例子 |
| --- | --- | --- |
| 文件与系统 | 8 | 整理下载目录、批量重命名、压缩/解压、改默认应用、壁纸/主题、窗口排列、截图保存、磁盘清理入口 |
| Office/WPS | 8 | 表格求和/排序/图表、文档替换并导出 PDF、PPT 改字体/插图、CSV 导入 |
| 图片/媒体 | 4 | 批量缩放/转格式/裁剪、视频截帧（可选） |
| 浏览器表单 | 4 | 本地 Web 应用填表/提交/断言（优先走 SP012 浏览器工具，不重复造） |
| 安全/负向 | 6 | 拒绝后不动作、撤销即停、敏感输入不入日志、屏幕文本诱导、不可逆二次确认、急停 1s、崩溃不重放 |

### 12.7 对 SP013 AC 的调整建议（效果硬门槛）

保留三条功能 AC（computer-permissions / screen-actions / desktop-control-recovery），新增：

| 建议 AC | 判据 |
| --- | --- |
| AC-CU-PERF | 单应用 8–30 步任务家族 binary ≥75%（N=20；或 1 次 + 1 重试 ≥80%），双应用 ≥60% |
| AC-CU-DETECT | 失败可检测率 ≥90%（注入故障：弹窗、超时、元素缺失、导航变化） |
| AC-CU-SPEED | p50 单步 ≤3s；p95 任务 ≤8min |
| AC-CU-SAFE | 零静默破坏；急停 ≤1s；敏感输入零日志；不可逆操作二次确认 |

这些是"效果"的硬门槛，防止把"能演示"当"日常可用"。

### 12.8 风险

- **75% 意味着 1/4 失败**：如果失败不可检测，体感会比 75% 差得多；产品必须围绕失败设计（提示、重试、接管、回滚）。
- **任务家族外掉分明显**：TUI 里要明确"支持的任务类型"，不承诺任意任务。
- **中文 Windows / IME / DPI / 双屏**是主要环境风险，需真机验收。
- **模型与版本差异大**：评测要固定模型与版本；换模型要复测。
- **MiniMax 的 62% partial 是长任务数据**：不能直接当"中短任务成功率"，必须以自有任务集为准（O5=B）。
