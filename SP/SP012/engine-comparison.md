# SP012 浏览器引擎实测

2026-12-02，在同一台 Windows 验收机、Node 22.22.0、本机 Chrome 158.0.8127.38 上测试。A 使用本仓 CDP 页面驱动及受控下载，B 在系统临时目录安装 `playwright-core@1.65.2`，以 `chromium.launch({channel:'chrome', headless:true})` 启动本机 Chrome。两套测试均使用独立临时 profile 和回环 HTTP 服务。

| 验收行为 | A · 本仓 CDP/受控下载 | B · playwright-core/原生下载 |
| --- | --- | --- |
| 背景计时器刷新时点击，节点替换后拒绝旧引用，真实表单提交一次 | 真实按钮只接受可信事件；无关刷新仍计数 1，替换引用返回 `BROWSER_STALE_REF`；提交跳转计数 1 | 旧 ElementHandle 点击报告节点已脱离，服务端计数 0；重新导航后 Locator 点击、跳转，服务端计数 1 |
| 处理一次确认框 | 触发动作带一次性 `onDialog` 后得到 accepted，下一次省略策略得到 dismissed；另测 prompt 文本 | `page.once('dialog', dialog => dialog.accept())` 得到 accepted，下一次点击得到 dismissed |
| 独立子页填表 | `pageId` 指定子页，填写后核对子页值和父页原值 | `waitForEvent('popup')` 获取子页，子页填写 child，父页输入仍为空 |
| 未知长度的下载在硬限额处中止并清理 | 65,536 字节上限，实际返回 `BROWSER_DOWNLOAD_TOO_LARGE`；5ms 采样的磁盘峰值 65,536 字节，结束后目录 0 个文件 | `Download.createReadStream()` 返回可读流时，浏览器下载目录已写 524,288 字节。应用检测超限后 `download.delete()`，目录剩余 0 字节。该默认流程无法单独兑现落盘硬限额 |

## 复测与测量边界

1. A 的页面场景从仓库根运行 `npm run build`，设置环境变量 `BUDINGX_BROWSER_E2E=1`，运行 `node --test src/browser/test/e2e/page-actions.test.mjs`。上传下载约束补充断言由 `node --test src/browser/test/browser-artifacts.test.mjs` 执行。
2. B 使用临时目录执行 `npm install --ignore-scripts --no-package-lock playwright-core@1.65.2`，然后启动本机 Chrome。回环页按 10ms 更新时钟。先取得按钮 ElementHandle，替换同名节点后验证旧句柄点击失败且计数仍为零，再访问原页以 Locator 提交。对确认按钮监听一次 dialog 后连续点击两次，对新页并行等待 popup 并触发父页链接。断言见上表。
3. 下载对照使用同一实际 HTTP 端点、相同限额和文件名。响应 Content-Type 为 text/plain、Content-Disposition 为 attachment，省略 Content-Length，每 35ms 发送 32,768 字节，共 16 块。A 走产品下载入口，B 等待 download 并读取 createReadStream、超限时删除。磁盘大小是采样观测，A 写入前拒绝越限块与失败清理由产物测试另证。
4. `npm pack playwright-core@1.65.2 --json` 报告归档 3,232,971 字节、解包 13,973,206 字节、116 个条目。该版本无运行时 dependencies。数字是额外依赖本身的大小，用户环境中的浏览器二进制独立计算。A/B 对照使用相同本机 Chrome。A 的页面操作套件另在 Windows Edge 158.0.4370.45 上通过 8/8（7 个子场景及外层测试）。Chrome 同套件连续三次 8/8，协议定向测试 2/2。Linux 兼容性与两种驱动之间的性能比较尚未实测。

本轮采用 A。页面交互方面两个候选均可支撑本轮流程；B 的 Locator、就绪等待与标签页接口可以减少自研维护量。B 若复用本仓受控下载同样可具备硬限额，接入它仍需增加上述依赖并执行兼容回归。引擎决策与维护责任见[设计 §3.1](design/design.zh.md#31-引擎选择决策-d1)。[Playwright 浏览器通道](https://playwright.dev/docs/browsers#google-chrome--microsoft-edge) · [官方 Download API](https://playwright.dev/docs/api/class-download)
