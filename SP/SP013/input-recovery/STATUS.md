# 0.13.5 浏览器与桌面输入可靠性

2026-12-16，`feature/SP013/0.13.5`，基线 `25f0725`。

截图能确认 POINT_COVERED 和按键熔断，不能还原微信窗口句柄、输入坐标或被脱敏的按键。沿用本仓隔离浏览器和已授权窗口契约。未引入依赖，未复制其他项目实现。

## 排查及修复

- 用模拟桌面引擎复现遮挡、未知异常误报目标禁止，以及无效后续组合键抵达引擎。按键发送前检查完整序列，Windows 方向键兼容 Arrow 别名。部分完成的序列按未确认处理。
- 遮挡后只刷新可选窗口，要求重新观察。独立处理焦点变化、目标失效、参数、急停和引擎错误。三次重复失败保护保留，桌面熔断摘要只附固定错误文案，不附窗口标题或底层原文。
- 真实 Chromium 复现延迟菜单与无目标按键问题。仅在首次定位时短暂等待，引用失效后不转向其他元素。已授权页面支持向聚焦的可编辑字段按键，派发前复核焦点。
- 隔离浮层用例原先检查窗体背景和旧单屏字段。改为采样实际绘制颜色和每个显示器的边框，保留厚度、渐变、鼠标穿透和急停验证。未改动浮层产品代码。

## 验证

Windows 下 npm run build、git diff --check 通过。设置 BUDINGX_BROWSER_E2E=1 和 BUDINGX_COMPUTER_OVERLAY_E2E=1 后执行

```sh
node --test --test-concurrency=3 --test-reporter=spec src/browser/test/*.test.mjs src/browser/test/e2e/*.test.mjs src/computer/test/*.test.mjs src/computer/test/e2e/observation-isolation.test.mjs src/core/test/sp013*.test.mjs src/core/test/tool-loop-breaker.test.mjs
```

共 241 项，240 通过、0 失败、1 跳过。包含真实 Chromium、隔离 Windows 浮层、真实打包引擎按键编码（只检查按键包，不向用户桌面发键）、脚本模型与桌面替身。已同步 PRODUCT.md 和发行说明。

UNVERIFIED 包括真实模型和 Langfuse、实际微信点击及发送、业务站点导出、macOS 实机、完整合入与发布门禁。
