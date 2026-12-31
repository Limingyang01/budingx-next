import { createTeamDeletion } from '../team/delete.js'
import { createAttachmentGuard, observeDownload } from '../browser/desktop-download.js'
import { systemDownloads } from '../browser/delivery.js'
import { loadBrowserConfig } from '../browser/config.js'
import { createBrowserHost } from '../browser/tools.js'
import { isComputerError } from '../computer/errors.js'
import { createComputerToolHost } from '../computer/tools.js'
import { createWindowsMcpToolHost } from '../computer/windows-mcp.js'
import { formatEfficiencyReport } from '../computer/efficiency-report.js'
import type { CommandContext } from './commands/types.js'
import { createMacComputerEngine } from '../computer/macos-engine.js'
import { createProvisioningController, formatProvisionEvent, type ProvisioningController } from '../computer/provisioning.js'
import { computerEnginePath, createMacConnector, createWindowsMcpConnector, createWincuConnector } from './computer-mcp.js'
import { createComputerOverlay } from '../computer/overlay.js'
import { ACCENT } from './render/header.js'
import type { ComputerPermissionsPanelController } from '../computer/permissions.js'
import { BrowserError } from '../browser/errors.js'
import { randomUUID } from 'node:crypto'
import { closeSync, fstatSync, openSync, readSync, realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, join, relative } from 'node:path'
import { createAskUserQuestionTool } from '../core/questions.js'
import { createWebSearchTool } from '../provider/web-search.js'
import { createWebFetchTool } from '../provider/web-fetch.js'
import { Session, type SessionOptions, type SubmitOptions } from '../core/session.js'
import type { ApprovalGateway, ToolHandler } from '../core/tools.js'
import type { DenialRecord, TurnSnapshot } from '../core/events.js'
import type { PermissionMode } from '../core/permissions.js'
import type { SessionWorktreeBinding } from '../core/transcript.js'
import { createCommandRunner } from '../exec/runner.js'
import { createSandboxPolicy } from '../exec/sandbox-policy.js'
import { createExecTools } from '../exec/tools.js'
import { resolveTaskOutputPath } from '../exec/persist.js'
import { createPlanModeHost } from '../plan/host.js'
import { getWorktreeBranch, verifyWorktreeSessionSync } from '../git/worktree.js'
import { createPlanModeTools, routePlanDraftTools } from '../plan/tools.js'
import { createOpenAiProvider } from '../provider/openai.js'
import { createAnthropicProvider } from '../provider/anthropic.js'
import { createAgentRegistry, type AgentRegistry } from '../core/agent-runtime.js'
import { createAgentTools } from '../core/agent-tools.js'
import { createToolSearch, type ToolSearchController } from '../core/tool-search.js'
import type { AgentDefinition } from '../core/agent-definitions.js'
import type { ModelProvider } from '../core/provider.js'
import { loadAgentDefinitions } from './agents.js'
import { createSubagentTranscript } from '../storage/session-transcript.js'
import { createImageCache, type ImageCache } from '../storage/image-cache.js'
import { loadProjectInstructionsSync } from './project-instructions.js'
import { activateSkill, discoverSkills, findSkill, type SkillEntry } from './skills.js'
import { generatePromptSuggestion } from './suggestion.js'
import { ConfigStore } from '../storage/config-store.js'
import { sessionCheckpoints } from '../storage/file-checkpoints.js'
import { createCheckpointStore } from '../workspace/checkpoint.js'
import { dataRoot, permissionsPath } from '../storage/paths.js'
import { PermissionsStore, readPermissionMode, savePermissionMode } from '../storage/permissions.js'
import {
  createSessionStore,
  inspectWriterLock,
  startSession,
  type NewSessionWriter,
  type SessionChangeResult,
  type SessionSearchEntry,
  type SessionWriterLock,
  type SessionStore
} from '../storage/session-store.js'
import {
  createProjectMemory,
  createSessionMemory,
  memoryContextText,
  type MemoryScope
} from '../storage/project-memory.js'
import { estimateTokens, normalizeBudget, triggerTokens } from '../core/context-budget.js'
import { resolveContextWindow } from '../core/context-window.js'
import type { McpServerStatus } from './mcp/types.js'
import type { ConnectedMcp } from './mcp/index.js'
import type { SessionHooks } from '../core/hooks.js'
import { DEFAULT_REASONING_EFFORT, type ReasoningEffort } from '../core/provider.js'
import type { ResolvedConfig } from '../storage/profiles.js'
import { activeProfile } from './model-management.js'
import {
  createPermissionPolicy,
  isCredentialLike,
  type BudingPermissionPolicy,
  type PermissionRule
} from '../workspace/policy.js'
import { createWorkspaceTools, resolveFileReferences, type CheckpointStore } from '../workspace/index.js'
import { createWorkspace, realPathOf, type Workspace } from '../workspace/paths.js'
import type { TasksPanelPort } from './tasks-panel.js'
import { createTuiTeamHost, type TuiTeamSurface } from './team-host.js'
import {
  createTeamTools,
  executeTeamMemberRemoval,
  executeTeamMerge,
  executeTeamReviewRemoval,
  memberEnvironmentText,
  prepareTeamMemberRemoval,
  prepareTeamMerge,
  prepareTeamReviewRemoval,
  TeamError,
  type MemberRecord,
  type TeamMergePreview,
  type TeamRecord,
  type TeamRemovalPreview,
  type TeamReviewRemovalPreview,
  type TeamTask
} from '../team/index.js'
import type { Tracer } from '../core/observability.js'
import {
  loadTracingEnvironment,
  isValidBaseUrl,
  redactValue,
  TracingRuntime,
  type ReceiptReporter
} from '../observability/index.js'

export function workspacePromptOptions(
  text: string,
  workspace: Workspace,
  policy: BudingPermissionPolicy
): SubmitOptions {
  return {
    resolveContext: () => {
      const { blocks, errors } = resolveFileReferences(workspace, text, (path) => {
        const decision = policy.decide({ tool: 'Read', capability: 'read', path })
        return decision.action === 'allow' ? undefined : decision.reason
      })
      return {
        context: blocks.map(({ source, content, notice }) => ({
          source,
          content: [content, notice].filter(Boolean).join('\n')
        })),
        notices: [
          ...blocks.map(({ source, notice }) => notice ? `@${source}: ${notice}` : `@${source} attached`),
          ...errors.map(({ raw, message }) => `@${raw}: ${message}`)
        ]
      }
    }
  }
}

export type AgentRuntime = {
  browser(args: string): Promise<string>
  computer(args: string): Promise<string>
  computerQuick: NonNullable<CommandContext['computerQuick']>
  computerEfficiencyReport(): string
  computerSupported: boolean
  computerPermissions: ComputerPermissionsPanelController
  session: Session
  newSession(): SessionChangeResult & { saved?: boolean; message?: string }
  workspace: Workspace
  policy: BudingPermissionPolicy
  setPermissionMode(mode: PermissionMode): boolean
  permissionStore: PermissionsStore
  checkpoint: CheckpointStore
  /** Live record of refusals for /denials (SP003 AC PC-10). */
  denials: DenialRecord[]
  /** Startup warnings, e.g. a corrupt permissions file. */
  warnings: string[]
  /** SP004 agent-observability：正常退出时的限时追踪 flush；未启用时为 undefined。 */
  shutdownTracing?: () => Promise<void>
  /** SP006 §11：无头 system init 事件声明的工具名（注册顺序）。 */
  toolNames: string[]
  /** SP006 CMD-08：后台任务快照（来自 exec runner 的后台任务表）。 */
  tasks?: { list: () => import('./tasks.js').TaskRecord[] }
  taskPanel?: TasksPanelPort
  skillCatalog?: {
    list: () => SkillEntry[]
    reload: () => SkillEntry[]
    activate: typeof activateSkill
  }
  worktree?: {
    origin: () => Promise<{ cwd: string; branch: string }>
    enter: (binding: SessionWorktreeBinding) => Promise<void>
    exit: () => Promise<void>
    idle: () => boolean
  }
  /** SP006 §8.2：MCP 服务器连接状态（/mcp 与诊断用）。 */
  mcp?: Pick<ConnectedMcp, 'statuses'> & Partial<Pick<ConnectedMcp, 'start' | 'stop' | 'reconnect' | 'subscribe'>>
  /** SP011：团队宿主与命令端口（团队状态、合并/回收授权由命令层确认）。 */
  teams: TuiTeamSurface
  /** SP007 T9：子代理 registry（卡片、ctrl+b 后台化、/tasks Agents 分组、TaskOutput/TaskStop）。 */
  agents?: AgentRegistry
  /** SP007 RD-12：ToolSearch 控制器（门控状态与诊断用）。 */
  toolSearch?: ToolSearchController
  /** SP007 MM-06：图片缓存（[Image #N] 重显 file:// 链接）。 */
  imageCache?: ImageCache
  /** SP005：会话列表与恢复能力；未开启持久化时为 undefined。 */
  sessions?: {
    list: () => { sessionId: string; title: string; updatedAt: string; turns: number; messageCount?: number }[]
    inspectLock?: (id: string) => { state: string; identity?: string; pid?: number }
    resume: (sessionId: string, expected?: string) => {
      ok: boolean
      message?: string
      messages?: unknown[]
      needsReview?: { name: string; callId: string; detail?: string }[]
      warnings?: string[]
      /** SP006：恢复后当前生效的会话 id（恢复会切换身份）。 */
      sessionId?: string
    }
    fork?: (sessionId?: string, exchange?: { question: string; answer: string }) => SessionChangeResult & { warnings?: string[] }
    rename?: (title: string) => SessionChangeResult
    searchIndex?: () => SessionSearchEntry[]
  }
  /** 0.5.2：上下文用量（provider 真实 usage 优先，缺失时本地估算）。 */
  contextUsage?: {
    usage: () => {
      usedTokens?: number
      maxTokens?: number
      reservedOutputTokens?: number
      triggerTokens?: number
      percentUsed?: number
      source: 'provider' | 'none'
    }
  }
  /** SP005：上下文预算构成。 */
  context?: {
    budget: () => {
      estimatedTokens: number
      maxTokens: number
      reservedOutputTokens: number
      triggerTokens: number
      messages: number
      breakdown: { kind: string; tokens: number }[]
    }
  }
  /** 0.5.2：推理强度（/effort 与状态栏共用）。 */
  effort?: {
    current: () => ReasoningEffort
    set: (next: ReasoningEffort) => void
    choices: readonly ReasoningEffort[]
  }
  /**
   * SP006 波次 G：输入框「下一句」建议，依据当前对话由模型生成。
   * 关闭 BUDINGX_PROMPT_SUGGESTIONS=0 时不提供该端口（不产生额外请求）。
   */
  suggestions?: {
    generate: (signal: AbortSignal) => Promise<string | undefined>
  }
  /** SP005：项目与会话记忆。 */
  memory?: {
    read: (scope: MemoryScope) => { entries: { title: string; text: string }[]; message?: string }
    write: (scope: MemoryScope, title: string, text: string) => { ok: boolean; message?: string }
  }
}

/**
 * SP004 agent-observability §4.9：追踪装配。TUI 与无界面验收脚本共用。
 * 任何失败都降级为「不注入 tracer」，绝不阻断启动；诊断不含密钥。
 */
export function setupTracing(options: {
  sessionId: string
  env?: NodeJS.ProcessEnv
  modelApiKey?: string
  report?: (message: string) => void
  onReceipt?: ReceiptReporter
}): { tracer?: Tracer; shutdown?: () => Promise<void>; diagnostics: string[] } {
  const env = options.env ?? process.env
  const diagnostics: string[] = []
  // 0.5.4：观测状态属于内部诊断，不再作为启动告警暴露给用户
  //（此前每次启动都会打印「Warning: Langfuse tracing: disabled」）。
  const report = (message: string): void => {
    diagnostics.push(message)
  }
  const merged = loadTracingEnvironment(env, env.BUDINGX_LANGFUSE_ENV_FILE, report)
  if (merged.BUDINGX_LANGFUSE_ENABLED !== '1') {
    report('Langfuse tracing: disabled')
    return { diagnostics }
  }
  if (!merged.LANGFUSE_PUBLIC_KEY || !merged.LANGFUSE_SECRET_KEY) {
    report('Langfuse tracing: disabled (missing project keys)')
    return { diagnostics }
  }
  const baseUrl = merged.LANGFUSE_BASE_URL || 'http://localhost:3000'
  if (!isValidBaseUrl(baseUrl)) {
    report('Langfuse tracing: disabled (invalid base url)')
    return { diagnostics }
  }
  const captureContent = merged.BUDINGX_LANGFUSE_CAPTURE_CONTENT === '1'
  const knownSecrets = [merged.LANGFUSE_SECRET_KEY, options.modelApiKey ?? ''].filter(
    (secret) => secret.length >= 8
  )
  const runtime = new TracingRuntime({
    config: {
      enabled: true,
      baseUrl,
      publicKey: merged.LANGFUSE_PUBLIC_KEY,
      secretKey: merged.LANGFUSE_SECRET_KEY,
      captureContent,
      knownSecrets
    },
    sessionId: options.sessionId,
    ...(options.onReceipt ? { report: options.onReceipt } : {})
  })
  report('Langfuse tracing: enabled')
  report(`Langfuse content capture: ${captureContent ? 'on' : 'off'}`)
  try {
    report(`Langfuse base url: ${new URL(baseUrl).host}`)
  } catch {
    /* URL 已校验 */
  }
  return {
    tracer: runtime,
    shutdown: () => runtime.shutdown(),
    diagnostics
  }
}

export type AgentRuntimeOptions = {
  interactiveComputerPermissions?: boolean
  interactiveTeamChoices?: boolean
  onTraceReceipt?: ReceiptReporter
  cwd: string
  getConfig: () => ResolvedConfig
  /** An explicit provider for isolated evaluation hosts. */
  provider?: ModelProvider
  approval: ApprovalGateway
  configStore: ConfigStore
  mode?: PermissionMode
  persistPermissionMode?: boolean
  /** Test seam for the user data location; production uses ~/.budingx. */
  home?: string
  /** SP005: reuse an existing session id instead of generating a new one. */
  sessionId?: string
  /** SP005: explicit context budget override; otherwise resolved per model. */
  contextBudget?: { maxTokens: number; reservedOutputTokens?: number }
  /** SP009 0.9.1 LF-02：显式回合上限（无头 --max-turns）；缺省无上限。 */
  maxIterations?: number
  /** SP005: enable the session transcript (persistence) and project memory. */
  persistence?: boolean
  /** serve owns its writer lock through the host ownership role. */
  sessionWriterOwnedExternally?: boolean
  /** 0.5.2: initial reasoning effort; /effort changes it at runtime. */
  reasoningEffort?: ReasoningEffort
  /** SP006 §8.2：已连接的 MCP 服务器提供的工具与状态。 */
  mcp?: Pick<ConnectedMcp, 'tools'> & NonNullable<AgentRuntime['mcp']>
  /** SP006 §9：hooks 运行器；未提供时不触发任何 hook。 */
  hooks?: SessionHooks
  /** 0.13.3：测试缝注入供给控制器；生产默认按 home 创建真实受管供给。 */
  computerProvisioning?: ProvisioningController
  /** 0.13.4 A 路线：桌面执行后端。默认 wincu；upstream 为 SP013 回退。 */
  computerBackend?: 'wincu' | 'upstream'
}

function hostSystemName(): string {
  switch (process.platform) {
    case 'win32': return 'Windows'
    case 'darwin': return 'macOS'
    case 'linux': return 'Linux'
    default: return process.platform
  }
}

function initialReasoningEffort(): ReasoningEffort {
  const value = process.env.BUDINGX_REASONING_EFFORT?.trim().toLowerCase()
  return value === 'low' || value === 'medium' || value === 'high' ? value : DEFAULT_REASONING_EFFORT
}

/**
 * Build the Session with the SP003 workspace tools and permission policy
 * wired in (SP003 design §3.1). The permission file is read once here;
 * /rules writes it back through permissionStore and re-syncs the policy.
 */
export function createAgentRuntime(options: AgentRuntimeOptions): AgentRuntime {
  // SP007 PC-01：按档案协议分支选择适配器（OpenAI 兼容 / Anthropic Messages 直连）。
  const provider = (): ModelProvider => {
    if (options.provider) return options.provider
    const config = options.getConfig()
    const limits = {
      connectTimeoutMs: config.timeoutMs,
      idleStreamTimeoutMs: config.timeoutMs
    }
    if (config.protocol === 'anthropic') {
      return createAnthropicProvider({ baseUrl: config.baseUrl, apiKey: config.apiKey, limits })
    }
    return createOpenAiProvider({ baseUrl: config.baseUrl, apiKey: config.apiKey, limits })
  }
  // 全自动档位允许工作区外目标（用户 2026-11-23 缺陷）：边界判定跟随当前模式。
  let currentPermissionMode: PermissionMode | undefined
  const makeWorkspace = (cwd: string) => createWorkspace(cwd, {
    allowOutside: () => currentPermissionMode === 'full_access'
  })
  const originWorkspace = makeWorkspace(options.cwd)
  let activeWorkspace = originWorkspace
  let activeWorktree: SessionWorktreeBinding | undefined
  let originBranch: string | undefined
  const workspace: Workspace = {
    get root() { return activeWorkspace.root },
    resolve: (path) => activeWorkspace.resolve(path),
    isInside: (path) => activeWorkspace.isInside(path),
    realOf: (path) => activeWorkspace.realOf(path)
  }
  const permissionStore = new PermissionsStore(
    options.home ? permissionsPath(options.home) : undefined
  )
  const load = permissionStore.load()
  const warnings = load.corrupt && load.corruptReason ? [load.corruptReason] : []
  const policy = createPermissionPolicy({
    workspace,
    rules: load.file.rules as PermissionRule[],
    autoAcceptWorkspaceEdits: options.persistPermissionMode,
    managedWorkspaceRoot: () => activeWorktree ? activeWorkspace.root : undefined,
    mode: options.mode ?? (options.persistPermissionMode && !load.corrupt
      ? readPermissionMode(options.home)
      : 'read_only'),
    ...(options.home ? { dataRootOverride: dataRoot(options.home) } : {})
  })
  currentPermissionMode = policy.getMode()
  policy.onModeChanged?.((next) => {
    currentPermissionMode = next
  })
  // Search results honour Read deny rules (SP003 T18i): a file the policy
  // refuses to read must not leak through Glob/Grep listings either.
  const workspaceToolsFor = (target: Workspace, targetId: string, changes?: import('../core/events.js').ChangeRecordSummary[],
    readState = new Map<string, string>()) => {
    const allow = (path: string) => policy.getMode() !== 'read_only' &&
      target.isInside(target.resolve(path).real) &&
      policy.decide({ tool: 'Read', capability: 'read', path }).action === 'allow' &&
      policy.decide({ tool: 'Write', capability: 'write', path }).action === 'allow'
    const checkpoint = options.persistence ? sessionCheckpoints({
      sessionId: targetId, home: options.home, root: target.root, changes, allow,
      owned: (): boolean => session.id === targetId && activeWorkspace === target &&
        (!!options.sessionWriterOwnedExternally || !!writer?.isOwned)
    }) : createCheckpointStore({ allow })
    const handlers = createWorkspaceTools(target, {
      checkpoint, readState,
      readDenied: (relativePath) => policy.decide({ tool: 'Read', capability: 'read', path: relativePath }).action === 'deny'
    })
    return { ...handlers, readState }
  }
  // SP004 §4.4/§6.1：会话标识隔离后台输出目录与会话计划文件。
  const sessionId = options.sessionId ?? randomUUID()
  let workspaceTools = workspaceToolsFor(activeWorkspace, sessionId)
  const tracing = setupTracing({
    sessionId,
    modelApiKey: options.getConfig().apiKey,
    onReceipt: options.onTraceReceipt,
    report: (message) => warnings.push(message)
  })
  let planMode = createPlanModeHost({
    sessionId,
    workspace,
    ...(options.home ? { home: options.home } : {})
  })
  // SP004 §4.7：隔离后端由宿主注入；本仓尚无已验证后端，因此 fail closed——
  // 普通命令在 spawn 之前即被拒绝（设计允许的宿主托管能力不受影响）。
  // 0.5.4：对齐参考实现——权限审批是安全控制，沙箱为可选加固。未配置隔离后端时
  // 采用宿主信任执行：只读命令免审、其余按权限档位审批，命令可用而非一律拒绝。
  const sandboxPolicy = createSandboxPolicy({ hostTrusted: true })
  const runnerFor = (id: string, cwd: string) => createCommandRunner({
    defaultCwd: cwd,
    sandboxPolicy,
    sessionId: id,
    ...(options.home ? { home: options.home } : {})
  })
  let runner = runnerFor(sessionId, workspace.root)
  const runners = new Map([[sessionId, runner]])
  const execTools = createExecTools({
    runner,
    defaultCwd: workspace.root,
    sandboxPolicy
  })
  const browserHost = createBrowserHost({
    home: options.home,
    getMode: () => policy.getMode(),
    checkPolicy: () => policy.decide({ tool: 'Browser', capability: 'network' }).action === 'allow',
    validateUpload(input) {
      const file = workspace.resolve(input)
      if (!file.existed || file.isDirectory || !workspace.isInside(file.real) ||
        [file.real,file.absolute].some(path => path.split(/[\\/]/).some(isCredentialLike)) ||
        policy.decide({tool:'Read', capability:'read', path:file.real}).action !== 'allow') {
        throw new BrowserError('BROWSER_UPLOAD_DENIED', 'Upload blocked by workspace policy')
      }
      return file.real
    }
  })
  const computerBackend = options.computerBackend ??
    (process.env.BUDINGX_COMPUTER_BACKEND === 'upstream' ? 'upstream' : 'wincu')
  const macComputer = process.platform === 'darwin' ? createMacComputerEngine({ home: options.home }) : undefined
  // 内置引擎随包安装，显式回退的 Windows-MCP 仍使用私有 uv 供给。
  const computerProvisioning = options.computerProvisioning ?? createProvisioningController({
    home: options.home,
    ...(macComputer
      ? { ensureRuntime: async () => {
          const { command, args } = macComputer.ensureAvailable()
          return { command, args, env: {} }
        } }
      : computerBackend === 'wincu'
        ? { ensureRuntime: async () => ({ command: process.execPath, args: [computerEnginePath()], env: {} }) }
        : {})
  })
  const overlay = macComputer ? undefined :
    (stop: () => void, takeover?: () => void) => createComputerOverlay(stop, takeover, ACCENT)
  const computerPermissionsHost = createComputerToolHost({
    connection: () => windowsMcpHost,
    overlay,
    home: options.home,
    owner: () => session.id,
    getMode: () => policy.getMode(),
    checkPolicy: path => policy.decide({ tool: 'Computer', capability: 'execute', path }).action === 'allow',
    ...(macComputer
      ? { driver: () => macComputer.driver(), inventory: () => macComputer.inventory() }
      : {}),
    onStop: (owner, reason) => { if (owner === session.id && session.isBusy) session.interrupt('user', reason) },
    provisioning: computerProvisioning
  })
  const windowsMcpHost = createWindowsMcpToolHost({
    async confirmForeground({ app, title, action }, ctx) {
      if (!options.interactiveComputerPermissions || ctx.signal.aborted) return 'stop-task'
      const question = '允许将「' + app + (title ? ' · ' + title : '') + '」切到前台并执行一次 ' + action + ' 吗？'
      const result = await session.askQuestionOutcome([{
        header: '确认前台操作', question, multiSelect: false,
        options: [
          { label: '停止任务', description: '结束桌面任务，不切换窗口' },
          { label: '跳过此步', description: '不切换窗口，不执行此操作' },
          { label: '允许一次', description: '仅本次置前并核对目标后执行' }
        ]
      }], { callId: ctx.callId, turnId: ctx.turnId, allowFreeText: false })
      if (result.status !== 'answered' || ctx.signal.aborted) return 'stop-task'
      return result.answers[question] === '允许一次' ? 'allow-once' :
        result.answers[question] === '跳过此步' ? 'skip-step' : 'stop-task'
    },
    async watchDesktopDownload(pid, ctx, perform, expect, app) {
      if (!expect || browserHost.isManagedProcess(pid) || !/^(?:chrome(?:\.exe)?|google chrome(?:\.app)?|com\.google\.chrome)$/i.test(app ?? ''))
        return browserHost.watchDesktopDownload(pid, ctx, perform, expect)
      const limits = loadBrowserConfig(options.home).downloads
      const allowed = () => limits.enabled && ctx.permissionMode === 'full_access' && policy.getMode() === 'full_access' &&
        computerPermissionsHost.permissions.enabled &&
        policy.decide({ tool: 'Browser', capability: 'network' }).action === 'allow'
      if (!allowed()) throw new BrowserError('BROWSER_DOWNLOAD_DENIED', 'Downloads disabled')
      const directory = await systemDownloads(options.home)
      const watched = await observeDownload({
        directory, allowed, limit: limits.maxBytes, signal: ctx.signal, timeout: 15000,
        confirm: async (name, bytes) => {
          if (!options.interactiveComputerPermissions || isCredentialLike(name) ||
              policy.decide({ tool: 'Read', capability: 'read', path: join(directory, name) }).action !== 'allow') return false
          const question = '普通 Chrome 无法提供来源回执。确认本次导出的文件是 ' + name +
            '（' + bytes + ' 字节）并允许校验吗？'
          const answer = await session.askQuestionOutcome([{ header: '确认下载文件', question, multiSelect: false,
            options: [{ label: '取消', description: '不使用此文件' }, { label: '确认', description: '只校验本次候选文件' }]
          }], { callId: ctx.callId, turnId: ctx.turnId, allowFreeText: false })
          return answer.status === 'answered' && answer.answers[question] === '确认'
        }
      }, perform)
      ctx.downloadReceipt?.(watched.download)
      return watched
    },
    permissions: computerPermissionsHost.permissions, home: options.home,
    requestApp: async (app, ctx) => {
      if (!options.interactiveComputerPermissions || !app.path || ctx.signal.aborted) return 'deny'
      const question = '允许 BudingX 启动「' + app.name + '」并观察、点击、输入和发送吗？\n' + app.path
      const result = await session.askQuestionOutcome([{
        header: '应用授权', question, multiSelect: false,
        options: [
          { label: '拒绝', description: '本轮不允许操作此应用' },
          ...(computerBackend === 'wincu' ? [{ label: '仅本次', description: '仅允许当前回合，结束后失效' }] : []),
          { label: '始终允许', description: '保存应用授权，可在 /computer-permissions 撤销' }
        ]
      }], { callId: ctx.callId, turnId: ctx.turnId, allowFreeText: false })
      if (result.status !== 'answered' || ctx.signal.aborted) return 'deny'
      if (result.answers[question] === '始终允许') return 'always'
      return result.answers[question] === '仅本次' && computerBackend === 'wincu' ? 'once' : 'deny'
    },
    ...(macComputer
      ? {
          connect: createMacConnector(macComputer),
          nativeCatalog: macComputer.catalog,
          nativeDriver: () => macComputer.driver(),
          launchApp: macComputer.launch,
        }
      : {
          connect: computerBackend === 'wincu'
            ? createWincuConnector(options.home)
            : createWindowsMcpConnector(options.home, signal => computerProvisioning.ensureReady(signal)),
        }),
    owner: () => session.id, getMode: () => policy.getMode(),
    checkPolicy: path => !session.planMode.active && policy.decide({ tool: 'Computer', capability: 'execute', path }).action === 'allow',
    overlay,
    onStop: (owner, reason) => { if (owner === session.id && session.isBusy) session.interrupt('user', reason ?? 'stop') },
    provisioning: computerProvisioning
  })
  const computerHost = {
    get supported() { return computerPermissionsHost.supported },
    permissions: computerPermissionsHost.permissions, warnings: computerPermissionsHost.warnings,
    tool: windowsMcpHost.tools[0],
    async close(owner?: string, turn?: string) {
      await Promise.all([computerPermissionsHost.close(owner, turn), windowsMcpHost.close(owner, turn)])
    },
    async command(owner: string, args: string) {
      if (/^revoke\b/i.test(args.trim())) {
        const result = await computerPermissionsHost.command(owner, args)
        await windowsMcpHost.close(owner)
        return result
      }
      if (/^allow\b/i.test(args.trim())) return '请在 /computer-permissions 开启应用授权开关。'
      return windowsMcpHost.command(owner, args)
    }
  }
  warnings.push(...computerHost.warnings)
  // 0.13.3：启动时开关意图已开启则后台续做供给，重启后首回合不再静默安装。
  if (computerPermissionsHost.permissions.platformSupported && computerPermissionsHost.permissions.enabled)
    computerProvisioning.start()
  const tools: ToolHandler[] = [
    ...workspaceTools.tools,
    ...execTools,
    browserHost.tool,
    ...(computerHost.permissions.platformSupported ? [computerHost.tool] : []),
    createWebSearchTool(process.env.BUDINGX_TAVILY_API_KEY),
    createWebFetchTool(
      process.env.BUDINGX_WEB_FETCH_ALLOW_PRIVATE === '1' ? { allowPrivateHosts: true } : {}
    ),
    ...(options.mcp?.tools ?? [])
  ]
  let workspaceToolCount = workspaceTools.tools.length + execTools.length
  const denials: DenialRecord[] = []
  // SP005 §5：会话转录与索引。持久化是可选的，未开启时行为与 SP004 一致。
  const effortChoices: readonly ReasoningEffort[] = ['low', 'medium', 'high']
  let reasoningEffort = options.reasoningEffort ?? initialReasoningEffort()
  const persistence = options.persistence ?? false
  let sessionStore: SessionStore | undefined
  let writer: SessionWriterLock | undefined
  let transcript: ReturnType<typeof startSession>['transcript'] | undefined
  if (persistence) {
    sessionStore = createSessionStore({
      workspaceRoot: options.cwd,
      ...(options.home ? { home: options.home } : {})
    })
    try {
      if (!options.sessionWriterOwnedExternally) {
        const claim = sessionStore.acquire(sessionId)
        if (!claim.acquired) throw new Error(`Session ${sessionId} is locked: ${claim.reason}`)
        writer = claim.lock
      }
      transcript = startSession({
        sessionId,
        workspaceRoot: options.cwd,
        ...(options.home ? { home: options.home } : {})
      }).transcript
    } catch (error) {
      writer?.release()
      throw error
    }
  }
  // SP006 §7：每个请求前重读项目指令，文件改动下一回合生效；读取失败只告警不中断。
  const instructionHome = options.home ?? homedir()
  const seenInstructionWarnings = new Set<string>()
  function keepInstructionWarnings(messages: string[]): void {
    for (const message of messages) {
      if (seenInstructionWarnings.has(message)) continue
      seenInstructionWarnings.add(message)
      warnings.push(message)
    }
  }
  let availableSkills: SkillEntry[] | undefined
  function allowProjectFile(path: string): boolean {
    const target = workspace.isInside(path) ? relative(workspace.root, path).replaceAll('\\', '/') : path
    return policy.decide({ tool: 'Read', capability: 'read', path: target }).action === 'allow'
  }
  const skillCatalog = {
    list: () => availableSkills ??= discoverSkills({ homeDir: instructionHome, workspaceDir: workspace.root }),
    reload: () => availableSkills = discoverSkills({ homeDir: instructionHome, workspaceDir: workspace.root }),
    activate: (skill: SkillEntry, invocation: 'manual' | 'model') => activateSkill(skill, invocation, (path) =>
      skill.scope === 'user' || allowProjectFile(path)
    )
  }
  tools.push({
    name: 'Skill',
    summary: 'Activate a listed local skill for this turn. Pass its registered name, not a file path or the full command with arguments.',
    parameters: {
      type: 'object', properties: { name: { type: 'string' } },
      required: ['name'], additionalProperties: false
    },
    describe: () => 'Activate a local skill',
    async execute(input, context) {
      const name = (input as { name?: unknown })?.name
      const skill = typeof name === 'string' ? findSkill(skillCatalog.list(), name) : undefined
      if (!skill) throw new Error('Unknown skill')
      const activation = skillCatalog.activate(skill, 'model')
      if (!activation.ok) throw new Error(activation.error)
      if (!context.activateSkill) throw new Error('Skill activation is unavailable')
      context.activateSkill({ name: skill.name, ...activation })
      return `Skill "${skill.name}" activated.`
    }
  })
  // SP007：快照解析器供主会话与子代理 registry 复用（协议/能力一致）。
  const resolveSnapshot = () => modelSnapshot(options.configStore, options.getConfig())
  const disposers: (() => void)[] = [() => { for (const item of runners.values()) item.dispose?.() }]
  disposers.push(() => { void browserHost.dispose() })
  disposers.push(() => { void computerHost.close().catch(() => undefined) })
  policy.onModeChanged?.(mode => {
    if (mode !== 'full_access') {
      void browserHost.dispose()
      void computerHost.close().catch(() => undefined)
    }
  })
  const unsubscribeMcp = options.mcp?.subscribe?.(() => {
    for (let index = tools.length - 1; index >= 0; index--) {
      if (tools[index].name.startsWith('mcp__')) tools.splice(index, 1)
    }
    tools.push(...(options.mcp?.tools ?? []))
  })
  if (unsubscribeMcp) disposers.push(unsubscribeMcp)
  if (sessionStore) disposers.push(() => writer?.release())
  // SP009 0.9.1 LC-03/04：上下文窗口按模型动态解析，交互默认接入预算（自动压缩常开）。
  // 用 getter 让会话/状态栏每次读取都拿到当前模型的最新窗口，切换模型即生效。
  // 优先级：宿主显式预算 > 环境变量 > 档案 contextWindow（含服务端发现值）> 默认。
  const contextBudgetLive = {
    get maxTokens(): number {
      if (options.contextBudget?.maxTokens !== undefined) return options.contextBudget.maxTokens
      const config = options.getConfig()
      const profile = activeProfile(options.configStore.load(), config)
      return resolveContextWindow({
        envWindow: Number(process.env.BUDINGX_CONTEXT_WINDOW),
        profileWindow: typeof profile?.contextWindow === 'number' ? profile.contextWindow : undefined
      })
    },
    ...(options.contextBudget?.reservedOutputTokens !== undefined
      ? { reservedOutputTokens: options.contextBudget.reservedOutputTokens }
      : {})
  }
  // SP007 RD-12：ToolSearch 延迟加载门控（MCP 工具恒延迟，核心工具恒加载）。
  const contextWindow = contextBudgetLive.maxTokens
  const toolSearch = createToolSearch({
    tools,
    contextWindow,
    env: process.env,
    mcpPending: options.mcp?.statuses?.some((s) => !s.connected && !s.error) ?? false
  })
  if (toolSearch.tool) tools.push(toolSearch.tool)
  function readInstructions(targetDir?: string) {
    const rules = loadProjectInstructionsSync({
      workspaceDir: workspace.root, homeDir: instructionHome, targetDir,
      allowImport: (path, fromUserConfig) => {
        if (!fromUserConfig) return allowProjectFile(path)
        const root = dataRoot(instructionHome)
        const parts = relative(realPathOf(root) ?? root, path).split(/[\\/]/)
        // User rule documents may import nearby Markdown or text, separate from product state.
        return /\.(?:md|txt)$/i.test(path) && (parts.length === 1 || parts[0] === 'rules')
      }
    })
    keepInstructionWarnings(rules.warnings)
    return rules
  }
  function resolveProjectContext(includeSkills = true): string | undefined {
    const instructions = readInstructions()
    if (!includeSkills) return instructions.content || undefined
    const modelSkills = skillCatalog.list()
      .filter((skill) => skill.valid && skill.meta?.disableModelInvocation !== true)
      .slice(0, 100)
      .map((skill) => `- ${skill.name}: ${skill.description.replace(/\s+/g, ' ').slice(0, 240)}`)
    const catalog = modelSkills.length ? 'Available skills (use the Skill tool by name):\n' + modelSkills.join('\n') : ''
    return [instructions.content, catalog].filter(Boolean).join('\n\n') || undefined
  }
  const resolveLocalInstructions: NonNullable<SessionOptions['resolveLocalInstructions']> = (target) => {
    try {
      const resolved = workspace.resolve(target.path)
      const directory = target.kind === 'directory' || resolved.isDirectory ? resolved.real : dirname(resolved.real)
      if (directory === workspace.root || !workspace.isInside(directory)) return undefined
      const rules = readInstructions(directory)
      return rules.scopedContent ? { key: relative(workspace.root, directory), content: rules.scopedContent } : undefined
    } catch {
      return undefined
    }
  }
  const session = new Session({
    hostSystem: hostSystemName(),
    prepareRewind(turnIds) {
      if (!canSwitchSession() || writer && !writer.isOwned) throw new Error('busy')
      return workspaceTools.checkpoint.prepareRewind(activeWorkspace, turnIds)
    },
    id: sessionId,
    createAttachmentGuard: macComputer ? strict => createAttachmentGuard(strict, options.home, {
      root: workspace.root,
      sensitive: isCredentialLike,
      allowed: path => workspace.isInside(path) && !path.split(/[\\/]/).some(isCredentialLike) &&
        policy.decide({ tool: 'Read', capability: 'read', path }).action === 'allow'
    }) : createAttachmentGuard,
    resolveReasoningEffort: () => reasoningEffort,
    resolveEffortContext: () => {
      const { profileId, model, protocol, baseUrl } = options.getConfig()
      return JSON.stringify([profileId, model, protocol, baseUrl])
    },
    resolveSystemContext: resolveProjectContext,
    resolveComputerCapability: () => ({
      platform: windowsMcpHost.platformLabel ?? (macComputer ? 'macOS' : process.platform === 'win32' ? 'Windows' : undefined),
      supported: computerHost.permissions.platformSupported,
      enabled: computerHost.permissions.enabled && computerProvisioning.state === 'ready',
      intentEnabled: computerHost.permissions.enabled,
      provisioningState: computerProvisioning.state,
      hasApplications: computerHost.permissions.hasApplications
    }),
    prepareComputerTools: async (signal, context, report) => {
      const unsubscribe = report ? computerProvisioning.subscribe(event => report(formatProvisionEvent(event))) : undefined
      try {
        await windowsMcpHost.prepare(signal, context)
        return windowsMcpHost.toolsFor(context.mode)
      } finally {
        unsubscribe?.()
      }
    },
    resolveLocalInstructions,
    provider: provider(),
    resolveProvider: provider,
    approval: options.approval,
    tools,
    sideQuestionFetch: createWebFetchTool(),
    planMode,
    ...(options.hooks ? { hooks: options.hooks } : {}),
    disposers,
    permissionPolicy: policy,
    ...(toolSearch.enabled ? { toolSearch } : {}),
    ...(tracing.tracer ? { tracer: tracing.tracer } : {}),
    ...(transcript ? { transcript } : {}),
    // SP009 0.9.1 LC-04：始终接入活预算，交互默认启用自动压缩。
    contextBudget: contextBudgetLive,
    ...(options.maxIterations !== undefined ? { maxIterations: options.maxIterations } : {}),
    resolveSnapshot
  })
  // 追问与计划模式工具需要 Session 实例本身，因此在构造后追加（数组引用共享）。
  routePlanDraftTools(tools, session, planMode.draftPath, planMode.draftWorkspace)
  tools.push(createAskUserQuestionTool(session), ...createPlanModeTools(session, planMode.draftPath))
  // SP007 T9：子代理 registry＋Agent/TaskOutput/TaskStop 工具（构造后追加，数组引用共享）。
  const agentLoad = loadAgentDefinitions({ cwd: workspace.root, home: instructionHome })
  for (const line of agentLoad.warnings) warnings.push(line)
  const agentDefinitions: AgentDefinition[] = agentLoad.agents
  const registry = createAgentRegistry({
    parentSession: session,
    ...(tracing.tracer ? { tracer: tracing.tracer } : {}),
    tools,
    provider: provider(),
    resolveProvider: provider,
    resolveSnapshot,
    approval: options.approval,
    policy,
    redactDiagnostic: (value) => JSON.parse(redactValue(value, [options.getConfig().apiKey])),
    resolveProjectContext,
    resolveLocalInstructions,
    // 子政策＝min(父,定义)：宿主以父规则快照＋目标档位重建（core 禁 import workspace，D14）。
    onChildDispose: id => { void browserHost.dispose(id) },
    createChildPolicy: (mode) =>
      createPermissionPolicy({
        workspace,
        rules: policy.listRules(),
        mode,
        managedWorkspaceRoot: () => activeWorktree ? activeWorkspace.root : undefined,
        ...(options.home ? { dataRootOverride: dataRoot(options.home) } : {})
      }),
    ...(persistence
      ? {
          createTranscript: (agentId: string) =>
            createSubagentTranscript({
              parentSessionId: session.id,
              agentId,
              ...(options.home ? { home: options.home } : {})
            })
        }
      : {}),
    contextBudget: contextBudgetLive
  })
  tools.push(...createAgentTools(registry, agentDefinitions, (owner, taskId) => {
    if (owner !== session.id || runners.get(owner) !== runner || session.planMode.active || policy.getMode() !== 'full_access')
      return
    const task = runner.status(taskId)
    if (task?.sourceTool && policy.decide({ tool: task.sourceTool, capability: 'execute' }).action === 'allow')
      return task
  }))
  disposers.push(() => registry.dispose())

  // SP011：团队宿主。lead 工具进入主会话工具表；通用 Agent 子代理因
  // coordinatorOnly 不会继承这些工具，成员由宿主显式装配工具表。
  const tracer = tracing.tracer
  const traceTeamOperation: TuiTeamSurface['traceOperation'] = tracer
    ? (action, source = 'tui') => {
        const root = tracer.begin('team.operation', {
          'turn.id': randomUUID(),
          'session.id': session.id,
          'langfuse.trace.name': 'team.operation',
          'langfuse.observation.metadata.action': action,
          'langfuse.observation.metadata.source': source
        })
        return (outcome, error) => tracer.end(root, outcome, error instanceof TeamError ? { code: error.code } : undefined)
      }
    : undefined
  const teamHost = createTuiTeamHost({
    interactiveTeamChoices: options.interactiveTeamChoices,
    session,
    registry,
    approval: options.approval,
    workspaceRoot: workspace.root,
    definitions: agentDefinitions,
    leadMode: () => policy.getMode(),
    ...(traceTeamOperation ? {
      onEvent: (type) => {
        if (type === 'budget_exhausted') traceTeamOperation(type, 'system')('blocked')
        if (type === 'message_corrupt_line') traceTeamOperation(type, 'system')('error')
        if (type === 'lease_expired' || type === 'team_reaped' || type === 'lock_taken_over') {
          traceTeamOperation(type, 'system')('success')
        }
      }
    } : {}),
    ...(options.home ? { home: options.home } : {}),
    notify: (text, display, shouldDeliver) => session.enqueueNotification(text, display, shouldDeliver),
    createMemberEnvironment: async (member: MemberRecord, team: TeamRecord) => {
      const root = member.review?.path ?? member.worktree?.path ?? team.host.workspaceRoot
      const memberMode = member.mode
      const memberWorkspace = createWorkspace(root, {
        allowOutside: () => memberMode === 'full_access'
      })
      const memberPolicy = createPermissionPolicy({
        workspace: memberWorkspace,
        rules: policy.listRules(),
        mode: memberMode,
        managedWorkspaceRoot: () => member.worktree?.path ?? member.review?.path,
        ...(options.home ? { dataRootOverride: dataRoot(options.home) } : {})
      })
      const memberRunner = runnerFor(`team-${team.id}-${member.id}`, root)
      const memberTools: ToolHandler[] = [
        ...createWorkspaceTools(memberWorkspace, {
          readDenied: (relativePath) =>
            memberPolicy.decide({ tool: 'Read', capability: 'read', path: relativePath }).action === 'deny'
        }).tools,
        ...createExecTools({ runner: memberRunner, defaultCwd: root, sandboxPolicy }),
        createWebSearchTool(process.env.BUDINGX_TAVILY_API_KEY),
        createWebFetchTool(
          process.env.BUDINGX_WEB_FETCH_ALLOW_PRIVATE === '1' ? { allowPrivateHosts: true } : {}
        ),
        ...createTeamTools({
          store: teamHost.store,
          identity: { teamId: team.id, memberId: member.id, role: member.role },
          onTaskSubmitted: (task) => {
            if (teamHost.activeTeamId() === team.id) teamHost.supervisor.notifyTaskSubmitted(team.id, task)
          },
          ...(member.worktree
            ? {
                resolveWorkspace: () => ({
                  memberId: member.id,
                  path: member.worktree!.path,
                  branch: member.worktree!.branch
                })
              }
            : {})
        }).filter((tool) => tool.name !== 'Team')
      ]
      return { tools: memberTools, policy: memberPolicy, environment: memberEnvironmentText(team, member) }
    }
  })
  tools.push(...teamHost.leadTools)
  disposers.push(() => teamHost.dispose())

  let cacheId = session.id
  let activeImageCache = createImageCache({ sessionId: cacheId, home: options.home })
  function currentImageCache(): ImageCache {
    if (cacheId !== session.id) {
      cacheId = session.id
      activeImageCache = createImageCache({ sessionId: cacheId, home: options.home })
    }
    return activeImageCache
  }
  const imageCache: ImageCache = {
    get directory() { return currentImageCache().directory },
    get size() { return currentImageCache().size },
    put: (...args) => currentImageCache().put(...args),
    get: (id) => currentImageCache().get(id),
    nextId: () => currentImageCache().nextId?.() ?? 1
  }
  session.on((event) => {
    if (event.type === 'conversation_cleared' || event.type === 'conversation_restored') windowsMcpHost.resetEfficiency()
    if (event.type === 'denial_recorded') denials.push(event.denial)
    if (event.type === 'question_requested' || event.type === 'question_answered' || event.type === 'question_cancelled')
      windowsMcpHost.questionWaiting(session.id, event.turnId, event.type === 'question_requested')
    if (event.type === 'turn_finalized') void computerHost.close(session.id, event.turnId).catch(() => undefined)
  })
  function setPermissionMode(mode: PermissionMode): boolean {
    policy.setMode(mode)
    try {
      transcript?.append({ type: 'permission_mode', ts: new Date().toISOString(), mode })
      if (options.persistPermissionMode) savePermissionMode(mode, options.home)
      return true
    } catch {
      return false
    }
  }

  function canSwitchSession(): boolean {
    if (windowsMcpHost.quickActive) return false
    return !session.isBusy && !session.pendingQuestion && session.queuedInputs.length === 0 && !session.planMode.active &&
      !registry.list().some((agent) => agent.state === 'running' || agent.state === 'backgrounded') &&
      !runner.list().some((task) => task.outcome === 'running')
  }

  function prepareWorkspace(targetId: string, binding: SessionWorktreeBinding | undefined,
    changes?: import('../core/events.js').ChangeRecordSummary[]) {
    const targetWorkspace = binding ? makeWorkspace(verifyWorktreeSessionSync(binding, originWorkspace.root)) : originWorkspace
    const targetRunner = runners.get(targetId) ?? runnerFor(targetId, targetWorkspace.root)
    const sameWorkspace = targetId === session.id && activeWorkspace === targetWorkspace
    const targetTools = workspaceToolsFor(targetWorkspace, targetId, changes, sameWorkspace ? workspaceTools.readState : undefined)
    const exec = createExecTools({ runner: targetRunner, defaultCwd: targetWorkspace.root, sandboxPolicy })
    const plan = createPlanModeHost({ sessionId: targetId, workspace: targetWorkspace, home: options.home })
    const replacements = [...targetTools.tools, ...exec]
    routePlanDraftTools(replacements, session, plan.draftPath, plan.draftWorkspace)
    const planTools = createPlanModeTools(session, plan.draftPath)
    return (reset?: () => void) => {
      session.replacePlanModeHost(plan)
      if (reset) {
        try {
          reset()
        } catch (error) {
          session.replacePlanModeHost(planMode)
          throw error
        }
      } else policy.clearRemembered()
      planMode = plan
      activeWorkspace = targetWorkspace
      activeWorktree = binding
      runner = targetRunner
      runners.set(targetId, targetRunner)
      workspaceTools = targetTools
      availableSkills = undefined
      tools.splice(0, workspaceToolCount, ...replacements)
      workspaceToolCount = replacements.length
      for (const planTool of planTools) {
        const index = tools.findIndex((entry) => entry.name === planTool.name)
        if (index >= 0) tools[index] = planTool
      }
    }
  }

  function newSession(): ReturnType<AgentRuntime['newSession']> {
    if (options.sessionWriterOwnedExternally || (sessionStore && !writer)) {
      return { ok: false, message: 'This host owns a fixed session ID' }
    }
    if (!canSwitchSession()) {
      return { ok: false, message: 'Wait for the active plan, turn, queued input or task before starting a new session' }
    }
    if (writer && !writer.isOwned) return { ok: false, message: 'Current session writer lock changed' }
    const activate = (targetId: string, created?: NewSessionWriter) => {
      const apply = prepareWorkspace(targetId, activeWorktree)
      const previous = writer
      const previousTranscript = transcript
      if (created && (!previous?.isOwned || !created.lock.isOwned)) throw new Error('Session writer lock changed')
      writer = created?.lock
      transcript = created?.transcript
      try {
        apply(() => session.resetForNewSession(targetId, transcript))
      } catch (error) {
        writer = previous
        transcript = previousTranscript
        throw error
      }
      denials.length = 0
      teamHost.unbindSession()
      previous?.release()
    }
    try {
      if (sessionStore) {
        return sessionStore.create(
          { permissionMode: policy.getMode(), worktree: activeWorktree },
          created => activate(created.sessionId, created)
        )
      }
      const targetId = randomUUID()
      activate(targetId)
      return { ok: true, sessionId: targetId, saved: false, message: 'Memory only, not saved' }
    } catch (error) {
      return { ok: false, message: error instanceof Error ? error.message : 'Cannot start a new session' }
    }
  }

  async function getWorktreeOrigin() {
    originBranch ??= await getWorktreeBranch(originWorkspace.root)
    if (!originBranch) throw new Error('Worktree operations require a named origin branch')
    return { cwd: originWorkspace.root, branch: originBranch }
  }
  async function bindWorktree(binding?: SessionWorktreeBinding): Promise<void> {
    if (!writer || !transcript) throw new Error('An owned saved session is required')
    if (!canSwitchSession()) throw new Error('Wait for the active plan, turn, or task before changing worktrees')
    const origin = await getWorktreeOrigin()
    if (!canSwitchSession()) throw new Error('A plan, turn, or task started during the worktree change')
    if (binding && binding.baseBranch !== origin.branch) throw new Error('The worktree uses a different origin branch')
    const apply = prepareWorkspace(session.id, binding, sessionStore?.restore(session.id).changes)
    transcript.append({ type: 'worktree_binding', ts: new Date().toISOString(), binding, originBranch: origin.branch })
    apply()
  }

  function resumeSession(target: string, expected?: string): ReturnType<NonNullable<AgentRuntime['sessions']>['resume']> {
    if (!sessionStore) return { ok: false, message: 'Session storage is unavailable' }
    if (!canSwitchSession()) return { ok: false, message: 'Wait for the active plan, turn, or task before switching sessions' }
    const switching = target !== session.id
    if (switching && !writer) return { ok: false, message: 'This host owns a fixed session ID' }
    // A read-only first pass rejects unknown or foreign sessions without creating their directories.
    let restored = sessionStore.restore(target)
    if (restored.status !== 'restored') return { ok: false, message: restored.message ?? restored.status }
    let acquired: SessionWriterLock | undefined
    if (switching) {
      const claim = sessionStore.acquire(target, expected ? { force: true, expected } : {})
      if (!claim.acquired) return { ok: false, message: claim.reason }
      try {
        restored = sessionStore.restore(target)
        if (restored.status !== 'restored' || !restored.transcript) {
          claim.lock.release()
          return { ok: false, message: restored.message ?? restored.status }
        }
      } catch (error) {
        claim.lock.release()
        throw error
      }
      acquired = claim.lock
    }
    try {
      prepareWorkspace(target, restored.worktree, restored.changes)()
    } catch (error) {
      acquired?.release()
      return { ok: false, message: error instanceof Error ? error.message : 'Cannot restore the saved worktree' }
    }
    originBranch = restored.worktreeOriginBranch
    if (acquired && restored.transcript) {
      const previous = writer
      writer = acquired
      transcript = restored.transcript
      teamHost.unbindSession()
      session.adoptIdentity({ id: target, transcript })
      previous?.release()
    }
    session.restorePermissionMode(restored.summary?.permissionMode)
    denials.length = 0
    const messages = restored.messages as unknown as Parameters<typeof session.restoreHistory>[0]
    const open = new Set(workspaceTools.checkpoint.open().map(entry => entry.id))
    session.restoreHistory(messages, (restored.changes ?? []).filter(entry => open.has(entry.id)))
    return { ok: true, messages: [...messages], sessionId: session.id, needsReview: restored.needsReview, warnings: restored.warnings }
  }

  const sessionsSurface = sessionStore
    ? {
        list: () =>
          sessionStore!.list().map((entry) => ({
            sessionId: entry.sessionId,
            title: entry.title,
            updatedAt: entry.updatedAt,
            turns: entry.turns,
            messageCount: entry.messageCount
          })),
        inspectLock: (id: string) => inspectWriterLock(id, options.home),
        resume: resumeSession,
        searchIndex: () => sessionStore!.searchIndex(),
        fork: (target = session.id, exchange?: { question: string; answer: string }) => {
          if (!writer || !canSwitchSession()) return { ok: false as const, message: 'Wait for the active session work before branching' }
          const branch = sessionStore!.fork(target, {
            permissionMode: policy.getMode(),
            ...(target === session.id ? {
              messages: exchange ? [
                ...session.history,
                { id: randomUUID(), role: 'user' as const, blocks: [{ type: 'text' as const, text: exchange.question }] },
                { id: randomUUID(), role: 'assistant' as const, blocks: [{ type: 'text' as const, text: exchange.answer }] }
              ] : session.history
            } : {})
          })
          if (!branch.ok) return branch
          const resumed = resumeSession(branch.sessionId)
          if (!resumed.ok) {
            return { ok: false as const, message: `Created branch ${branch.sessionId}, but could not switch: ${resumed.message}` }
          }
          return { ...branch, warnings: resumed.warnings }
        },
        rename: (title: string) => writer
          ? sessionStore!.rename(session.id, title, writer)
          : { ok: false as const, message: 'This host does not own the session writer' },
        // SP009：只读读取某个会话，不切换身份、不写盘（/export 选择会话用）。
        read: (target: string) => {
          const restored = sessionStore!.restore(target)
          if (restored.status !== 'restored')
            return { ok: false, message: restored.message ?? restored.status }
          return {
            ok: true,
            messages: restored.messages,
            title: restored.summary?.title,
            changes: restored.changes
          }
        }
      }
    : undefined
  // SP005 §4：/context 的预算构成（网格视图归 SP006）。
  // SP009 0.9.1 LC-04：预算常开，/context 始终可用，窗口取活预算。
  const contextSurface = {
    budget: () => {
      const history = session.history
      // 与会话循环使用同一个归一化预算与阈值工厂，
      // 避免 /context 展示的预留额与实际行为不一致（SP005 review M3）。
      const shape = normalizeBudget(
        contextBudgetLive.maxTokens,
        contextBudgetLive.reservedOutputTokens
      )
      const breakdown = history.map((message, index) => ({
        kind: `${index + 1}.${message.role}`,
        tokens: estimateTokens([message])
      }))
      return {
        estimatedTokens: estimateTokens(history),
        maxTokens: shape.maxTokens,
        reservedOutputTokens: shape.reservedOutputTokens,
        triggerTokens: triggerTokens({ messages: [...history], ...shape }),
        messages: history.length,
        breakdown
      }
    }
  }
  const memorySurface = persistence
    ? {
        read: (scope: MemoryScope) => {
          const memory = scope === 'project'
            ? createProjectMemory({
                projectRoot: workspace.root,
                ...(options.home ? { home: options.home } : {})
              })
            : createSessionMemory({
                sessionId: session.id,
                ...(options.home ? { home: options.home } : {})
              })
          const read = memory.read()
          return {
            entries: read.entries.map((entry) => ({ title: entry.title, text: entry.body })),
            ...(read.corrupt ? { message: read.corruptReason ?? 'memory file is corrupt' } : {})
          }
        },
        write: (scope: MemoryScope, title: string, text: string) => {
          const memory = scope === 'project'
            ? createProjectMemory({
                projectRoot: workspace.root,
                ...(options.home ? { home: options.home } : {})
              })
            : createSessionMemory({
                sessionId: session.id,
                ...(options.home ? { home: options.home } : {})
              })
          const written = memory.write(title, text)
          return written.ok
            ? { ok: true }
            : { ok: false, message: written.message }
        }
      }
    : undefined

  // 0.5.2：上下文用量。provider 汇报过就采信真实 input token，
  // 否则退回本地估算，并明确标注来源。
  const contextUsageSurface = {
    usage: () => {
      // 0.5.4：状态栏上下文占比只用 Provider 真实上报的 inputTokens，
      // 不再用本地估算代替百分比（用户明确要求「不需要估算」）。
      // SP009 0.9.1：窗口取活预算（按模型动态解析），阈值与会话循环同源。
      const providerUsage = session.usage
      // SP012 0.12.2：上下文占用用账单输入（未缓存+缓存读+缓存写），口径与命中率分母一致。
      const usedTokens = providerUsage === undefined
        ? undefined
        : (providerUsage.inputTokens ?? 0) + (providerUsage.cacheReadTokens ?? 0) + (providerUsage.cacheWriteTokens ?? 0)
      const window = contextBudgetLive.maxTokens
      const reserved = normalizeBudget(window, contextBudgetLive.reservedOutputTokens).reservedOutputTokens
      return {
        ...(usedTokens === undefined ? {} : { usedTokens }),
        maxTokens: window,
        reservedOutputTokens: reserved,
        triggerTokens: triggerTokens({ messages: [], maxTokens: window, reservedOutputTokens: reserved }),
        ...(usedTokens === undefined || window <= 0
          ? {}
          : { percentUsed: Math.min(100, Math.round((usedTokens / window) * 1000) / 10) }),
        source: usedTokens === undefined ? 'none' as const : 'provider' as const
      }
    }
  }

  // SP006 波次 G：输入框下一句建议。只在用户空闲时按需生成，失败静默。
  const suggestionsSurface = process.env.BUDINGX_PROMPT_SUGGESTIONS === '0'
    ? undefined
    : {
        generate: async (signal: AbortSignal): Promise<string | undefined> => {
          if (session.isBusy) return undefined
          const config = options.getConfig()
          return generatePromptSuggestion({
            provider: provider(),
            model: config.model,
            history: session.history,
            signal
          })
        }
      }

  const teamAgentLabels = (): Map<string, { name: string; member: string }> => {
    const labels = new Map<string, { name: string; member: string }>()
    try {
      for (const team of teamHost.store.listTeams()) {
        for (const member of team.members) {
          if (member.agentId) labels.set(member.agentId, { name: team.name, member: member.name })
        }
      }
    } catch {
      return labels
    }
    return labels
  }

  const taskPanel: TasksPanelPort = {
    list: () => {
      const labels = teamAgentLabels()
      return [
        ...runner.list().flatMap((result) => result.taskId ? [{
          kind: 'shell' as const, id: result.taskId,
          title: result.command ?? result.taskId,
          status: result.outcome,
          exitCode: result.exitCode,
          exitReason: result.reason
        }] : []),
        ...registry.list().filter((agent) => agent.parentSessionId === session.id).map((agent) => {
          const label = labels.get(agent.agentId)
          return {
            kind: 'agent' as const, id: agent.agentId, title: agent.description,
            status: agent.state, exitReason: agent.error, tokens: agent.tokens,
            toolUses: agent.toolUses, recentTools: agent.lastTools.slice(-3),
            ...(label ? { team: label } : {})
          }
        })
      ]
    },
    stop(row) {
      if (row.kind === 'shell') {
        const task = runner.status(row.id)
        if (!task) return { result: 'unavailable' }
        return { result: runner.cancel(row.id) ? 'requested' : 'already-finished' }
      }
      const agent = registry.get(row.id)
      if (agent?.parentSessionId !== session.id) return { result: 'unavailable' }
      return { result: registry.stop(row.id).ok ? 'requested' : 'already-finished' }
    },
    readLog(row) {
      const cap = 32 * 1024
      function preview(text: string) {
        const bytes = Buffer.from(text)
        return { text: bytes.subarray(Math.max(0, bytes.length - cap)).toString(), truncated: bytes.length > cap }
      }
      let logPath: string | undefined
      let fallback: string | undefined
      if (row.kind === 'shell') {
        const task = runner.status(row.id)
        if (!task) return { reason: 'unavailable' }
        const expected = resolveTaskOutputPath(session.id, row.id, options.home)
        if (task.persistedOutputPath === expected) logPath = expected
        fallback = task.output
      } else {
        const agent = registry.get(row.id)
        if (agent?.parentSessionId !== session.id) return { reason: 'unavailable' }
        fallback = agent.result ?? agent.error
      }
      if (logPath) {
        try {
          const canonical = realpathSync(logPath)
          const privateRoot = realpathSync(dataRoot(options.home))
          if (relative(join(privateRoot, 'sessions', session.id, 'tasks', basename(logPath)), canonical) !== '') {
            return { reason: 'unavailable' }
          }
          const descriptor = openSync(canonical, 'r')
          try {
            const info = fstatSync(descriptor)
            if (!info.isFile()) return { reason: 'unavailable' }
            const buffer = Buffer.alloc(Math.min(cap, info.size))
            const length = readSync(descriptor, buffer, 0, buffer.length, info.size - buffer.length)
            return { text: buffer.toString('utf8', 0, length), truncated: info.size > cap }
          } finally {
            closeSync(descriptor)
          }
        } catch {
          return fallback ? preview(fallback) : { reason: 'unavailable' }
        }
      }
      return fallback ? preview(fallback) : { reason: 'no-log' }
    }
  }


  function assertManageableTeam(teamId: string, allowClosed = false): void {
    const team = teamHost.store.readTeam(teamId)
    if (allowClosed && team.status === 'closed') return
    teamHost.assertOwnedTeam(team)
  }

  const teamSurface: TuiTeamSurface = {
    ...(traceTeamOperation ? { traceOperation: traceTeamOperation } : {}),
    list: (): TeamRecord[] => teamHost.store.listTeams(),
    read: teamId => teamHost.store.readTeam(teamId),
    tasks: teamId => teamHost.store.listTasks(teamId),
    activeTeamId: () => teamHost.activeTeamId(),
    createTeam: (request) => teamHost.createTeam(request),
    updateTeamSettings: (teamId, settings) => teamHost.updateTeamSettings(teamId, settings),
    bindTeam: (teamId) => teamHost.bindTeam(teamId),
    spawnMember: (request) => teamHost.spawnMember(request),
    resume: (teamId: string) => teamHost.resumeTeam(teamId),
    stopMember: async (teamId, ref) => {
      assertManageableTeam(teamId)
      return teamHost.supervisor.stopMember(teamId, ref)
    },
    cancelTask: async (teamId: string, taskId: string, reason: string) => {
      assertManageableTeam(teamId)
      const { task, ownerId } = await teamHost.store.cancelTaskWithOwner(teamId, taskId, 'm-lead', reason)
      if (ownerId) {
        try { await teamHost.supervisor.stopMember(teamId, ownerId) } catch { /* 已结束 */ }
      }
      return task
    },
    close: (teamId: string) => teamHost.closeTeam(teamId, true),
    ...createTeamDeletion(teamHost.store, options.home, () => workspace.root),
    prepareMerge: async (teamId, taskId): Promise<TeamMergePreview> => {
      assertManageableTeam(teamId)
      return prepareTeamMerge(teamHost.store, teamId, taskId)
    },
    merge: async (teamId, taskId, expected): Promise<TeamMergePreview> => {
      assertManageableTeam(teamId)
      return executeTeamMerge(teamHost.store, teamId, taskId, expected)
    },
    prepareMemberRemoval: async (teamId, ref): Promise<TeamRemovalPreview> => {
      assertManageableTeam(teamId, true)
      return prepareTeamMemberRemoval(teamHost.store, teamId, ref)
    },
    removeMember: async (teamId, ref, removal) => {
      assertManageableTeam(teamId, true)
      return executeTeamMemberRemoval(teamHost.store, teamId, ref, removal)
    },
    prepareReviewRemoval: async (teamId, ref): Promise<TeamReviewRemovalPreview> => {
      assertManageableTeam(teamId, true)
      return prepareTeamReviewRemoval(teamHost.store, teamId, ref)
    },
    removeReview: async (teamId, ref, removal) => {
      assertManageableTeam(teamId, true)
      return executeTeamReviewRemoval(teamHost.store, teamId, ref, removal)
    }
  }

  return {
    browser: args => session.planMode.active && policy.getMode() === 'full_access'
      ? Promise.resolve('请先退出计划模式再操作浏览器')
      : browserHost.command(session.id, args),
    computer: async args => {
      try { return await computerHost.command(session.id, args) }
      catch (error) {
        const label = windowsMcpHost.platformLabel
        const reason = isComputerError(error) ? error.code + ' · ' + error.publicReason : 'Computer Use 操作失败'
        return label ? label + ' · ' + reason : reason
      }
    },
    async computerQuick(request, confirm) {
      if (!canSwitchSession()) return '当前会话忙碌，无法执行快捷操作'
      try {
        return await windowsMcpHost.quick(request, { sessionId: session.id, signal: new AbortController().signal, confirm })
      } catch (error) {
        return isComputerError(error) ? error.code + ' · ' + error.publicReason : 'Computer Use 快捷操作未完成'
      }
    },
    computerEfficiencyReport: () => formatEfficiencyReport(windowsMcpHost.efficiency(session.id), session.computerUsageSummary()),
    get computerSupported() { return computerHost.supported },
    computerPermissions: computerHost.permissions,
    session, newSession, workspace, policy, setPermissionMode, permissionStore, denials, warnings, taskPanel, skillCatalog,
    teams: teamSurface,
    get checkpoint() { return workspaceTools.checkpoint },
    worktree: { origin: getWorktreeOrigin, enter: bindWorktree, exit: () => bindWorktree(), idle: canSwitchSession },
    get toolNames() { return tools.map((tool) => tool.name) },
    tasks: {
      list: () =>
        runner.list().map((result) => ({
          id: result.taskId ?? 'task',
          title: result.command ?? result.taskId ?? 'task',
          status:
            result.outcome === 'completed'
              ? 'completed'
              : result.outcome === 'running'
                ? 'running'
                : result.outcome === 'cancelled'
                  ? 'cancelled'
                  : 'failed',
          ...(result.exitCode === undefined ? {} : { exitCode: result.exitCode }),
          ...(result.persistedOutputPath ? { outputPath: result.persistedOutputPath } : {}),
          startedAt: result.startedAt ?? Date.now(),
          ...(result.outcome === 'running' ? {} : { endedAt: (result.startedAt ?? Date.now()) + result.durationMs })
        }))
    },
    contextUsage: contextUsageSurface,
    effort: {
      current: () => reasoningEffort,
      set: (next: ReasoningEffort) => {
        reasoningEffort = next
      },
      choices: effortChoices
    },
    ...(tracing.shutdown ? { shutdownTracing: tracing.shutdown } : {}),
    ...(sessionsSurface ? { sessions: sessionsSurface } : {}),
    ...(contextSurface ? { context: contextSurface } : {}),
    ...(memorySurface ? { memory: memorySurface } : {}),
    ...(suggestionsSurface ? { suggestions: suggestionsSurface } : {}),
    ...(options.mcp ? { mcp: options.mcp } : {}),
    agents: registry,
    toolSearch,
    imageCache
  }
}

function modelSnapshot(configStore: ConfigStore, config: ResolvedConfig): TurnSnapshot {
  const profile = activeProfile(configStore.load(), config)
  return {
    modelId: profile?.id ?? 'session',
    model: config.model,
    baseUrlHost: new URL(config.baseUrl).host,
    capabilities: {
      tools: profile?.capabilities.tools ?? false,
      ...(profile?.capabilities.vision !== undefined ? { vision: profile.capabilities.vision } : {})
    }
  }
}

export function createConfiguredSession(
  getConfig: () => ResolvedConfig,
  approval: ApprovalGateway,
  configStore: ConfigStore
): Session {
  const provider = () => {
    const config = getConfig()
    return createOpenAiProvider({
      baseUrl: config.baseUrl,
      apiKey: config.apiKey,
      limits: {
        connectTimeoutMs: config.timeoutMs,
        idleStreamTimeoutMs: config.timeoutMs
      }
    })
  }
  return new Session({
    hostSystem: hostSystemName(),
    provider: provider(),
    resolveProvider: provider,
    approval,
    resolveSnapshot: () => modelSnapshot(configStore, getConfig())
  })
}
