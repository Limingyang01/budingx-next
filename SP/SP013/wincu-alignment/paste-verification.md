# 第二轮微信搜索与粘贴核验

> 历史记录：本机 OCR 与第二次模型读回核验已在[行为对齐修复](behavior-alignment-fix.md)中移除，当前对齐 wincu 单次回执语义。

2026-12-14 · 02d4796 · Langfuse d9a66590… · 16:31:59 至 16:33:38（新加坡）

首次 Computer 调用约 10.5 秒。点击后，type_text 在 16:32:30 以未知状态结束。用户确认搜索框和结果列表已出现预期文字。其后 3 次点击和 2 次按键均在 3–5 毫秒以 BUDINGX_COMPUTER_005 结束，本地审计没有这些输入的派发记录。另有 OCR 和焦点错误。根回合状态 success 只表示模型完成答复，聊天页面未成功打开。

## 对照与修复

已按 sources.json 的 Git blob 核对原仓 v0.6.11 的 PowerShell、MCP 服务。原版 [clipboard-paste](https://github.com/Yu-tao-Li/dsh-computer-use-win/blob/v0.6.11/scripts/windows-uia.ps1#L5285-L5288) 固定标记 verified=false。[单次执行](https://github.com/Yu-tao-Li/dsh-computer-use-win/blob/v0.6.11/mcp/server.mjs#L3035-L3049)返回 unconfirmed 提醒观察，[批处理](https://github.com/Yu-tao-Li/dsh-computer-use-win/blob/v0.6.11/mcp/server.mjs#L2742-L2752)遇未确认会停止。本仓 T04 还会锁住后续独立写入。追踪不含用户内容及底层完整回执，因此不能从追踪单独证明具体粘贴方式。上述误锁路径已通过代码对照和合成用例确认。

- 对所有应用共用的剪贴板输入做改动。比对同一焦点控件的非密码值，验证替换或追加。没有可读值时，使用同窗口、同进程最近的左击位置，核对对应行的短单行文字变化。仅局部内存处理，最多补读一次，不能再次粘贴。无需为微信单列输入特例。
- 没有确认依据、原值未变、出现重复文字、其他行同名、窗口变化或回执丢失均不得自动认定成功。已确认输入可继续操作，不能推断已经进入会话或消息已发送。未决写入使用 BUDINGX_COMPUTER_014 结束无效尝试。真实用户确认后已仅对该次旧输入执行 resolve applied，未重试操作。
- 自动化验证包含 PowerShell 实际核验函数与合成控件、模拟 OCR、宿主及 Core 回合。初始四个新回归测试均先失败。定向 160 项中 159 通过、0 失败、1 项隔离桌面 Esc 跳过；补充剪裁区域、追加和重复反例后 PowerShell 核验文件 2/2 通过。构建与模块边界通过。未复跑整仓全量；真实微信及其他自绘应用待验收。
