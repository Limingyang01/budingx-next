# 仓库与源码布局

USER_CONFIRMED：按最新决定采用一个 Git 仓库，产品模块统一放 src/，不使用 packages/，不创建子仓/submodule。此前参考 d2utral 的多仓方案已被本决定替代。

```text
budingx-next/
  docs/                         # 目标、架构、规划、开发/发布说明
  SP/                           # 迭代索引、功能/优化需求、模板
  skills/                       # canonical 开发技能
  scripts/                      # 技能、构建、测试、版本和发布编排
  src/
    tui/                        # 产品 package、CLI、Ink 界面与宿主装配
      cli.ts                    # 入口，编译到 dist/tui/cli.js
      app.tsx                   # 交互 TUI
      commands/                 # 命令注册与执行
      test/                     # Node 回归/进程测试
      dist/                     # 编译产物，忽略 Git，发布时纳入 tarball
      package.json
      tsconfig.json
```

当前分支的源码按责任划分，构建入口见 [TypeScript 配置](../src/tui/tsconfig.json)。

```text
src/
  core/           # 会话、请求装配、预算、工具调度与事件
  provider/       # 模型协议、联网工具与用量
  storage/        # 会话、配置、凭据、权限偏好与记忆文件
  workspace/      # 文件工具、路径、权限策略和检查点
  exec/           # 终端命令与后台任务
  git/            # 受控提交与工作树
  plan/           # 计划与审批
  host/           # 通用宿主及进程内、stdio、WebSocket 传输
  team/           # 多代理团队和共享任务
  browser/        # Chromium 会话与页面操作
  computer/       # Windows 与 macOS 桌面执行组件
  imaging/        # 图片处理
  observability/  # 追踪和导出
  tui/            # 终端界面、CLI、运行时装配、测试与产品清单
```

定时任务属于 SP014 规划。Desktop、VS Code、远程网关和移动端是范围外宿主示例。

命名以 [SP001 设计 §3.2](../SP/SP001/design/design.zh.md) 为准：本文件早期建议的 `providers/` 归一为 `provider/`（与既有的单数 `src/tui/` 一致），`protocol/` 归一为 `host/`（宿主与传输协议契约层），远程网关另立 `gateway/`。归一目的是避免同一职责出现两个目录名。

Core 和公开协议不能依赖某个 UI；各端共享业务逻辑但各自启动/打包；共享代码从明确接口引用，不把 TUI 进程作为其他端运行前置，不复制 Core。**r8 当前只交付 TUI。其他宿主的目录名用于架构说明，SP008 保留通用契约。**需要独立 npm 包的模块可以有自己的 package.json，但“有 package.json”不等于必须放 packages/。根 package 保持 private，TUI 发布只选 src/tui 白名单。

根目录用 `npm run build` 编译和装配平台资源，用 `npm test` 运行回归，版本台账记录各制品是否交付；一次 TUI 发布不表示其他端已发布。用户数据根 ~/.budingx 与 repo/src 布局互不混用，目录通过当前用户 home 解析，不硬编码电脑名或用户名。
