# 图片直读实施计划 v1

在仓库根目录执行。参考 FileReadTool 的图片处理顺序，复用本仓工具通道。

1. WI-01～03、06 在 src/workspace/test/tools.test.mjs 先验证真实文件，再实现 src/workspace/read.ts、tools.ts 的有界读取与图片结果。复用 src/imaging/png.ts 与 src/core/tool-images.ts 的预算。
2. WI-04、05、07 用 src/core/test/sp012-tool-image-results.test.mjs 的会话和协议断言覆盖真实 Read、工具调用关联和公开事件。运行 npm run build、npm run test:checks 及 node --test src/workspace/test/*.test.mjs src/core/test/sp012-tool-image-results.test.mjs src/imaging/test/*.test.mjs src/provider/test/*.test.mjs。
3. WI-08 需真实视觉模型和可辨字样的样图。记录可验证范围，同步 PRODUCT.md、发行说明、STATUS 与迭代汇总。
