# 工具参数兼容与顶部提示

本地基线 `feature/SP013/0.13.5` 的 `b9726b2`。截图显示 find、set_value 和 click 在执行前缺少必要参数。未访问真实会话，无法确认该次模型的原始响应和接口类型。

## 修复与限制

- 对照本仓工具协议与已安装的 Windows 引擎目录，确认 find 要求 query，set_value 要求 elementId 和 value。为合法的 UIA RuntimeId 增加 elementId 别名，保留原 id。点击等操作的参数表明确要求控件或完整坐标。无真实参数时不自动复用旧输入。
- 修复 Anthropic 兼容响应首帧包含完整 input、OpenAI 兼容 arguments 为对象、空对象占位后跟参数分片的处理。非空冲突仍拒绝。工具错误回传保留失败标识。不涉及真实模型训练、策略或自动补点。
- 顶部提示复用全屏现有边线和滚动提示行，按位置及宽度显示。PRODUCT.md、发行说明和 TUI README 已同步。

## 验证

先用失败用例复现，再验证修复。Windows 构建和 git diff --check 通过。第一轮 Core、Provider、TUI 和桌面相关回归 461 项通过。补充 Windows 查找字段和定位约束后，最终定向回归 244 项通过，范围存在重叠。

```sh
node --test --test-concurrency=4 --test-timeout=45000 --test-reporter=spec src/provider/test/*.test.mjs src/core/test/tool*.test.mjs src/core/test/normalize.test.mjs src/core/test/session.test.mjs src/core/test/desktop-readback.test.mjs src/core/test/sp013*.test.mjs src/computer/test/native*.test.mjs src/tui/test/screen-e2e.test.mjs src/tui/test/app.test.mjs src/tui/test/computer-wincu.test.mjs
```

UNVERIFIED 包括真实模型调用、微信及实际业务页面、实体终端和跨平台效果、集成门禁和发布。
