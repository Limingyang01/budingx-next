import { applicationPath, launchRegisteredApplication, matchesApplication, type ComputerApplication } from './application-inventory.js'
import { actionKey } from './action-state.js'
import { bindDesktopFrame, type DesktopFrame, desktopSummary, scopedInput, visibleSchema, nativeReads, observesWindow, normalizeWindowsKeys } from './native-policy.js'
import { invalidMacInput, macCoordinator, validateMacArguments, validateMacCoordinator } from './macos-tool-policy.js'
import { fileEntryHint, macFileReference, openFileEntry, pickerFacts } from './macos-file-transfer.js'
import { validateObservation } from './observation-policy.js'
import { createHash, randomUUID } from 'node:crypto'
import { basename, join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import type { PermissionMode } from '../core/permissions.js'
import type { DesktopEfficiencyResult, ToolContext, ToolHandler, ToolResult } from '../core/tools.js'
import { checkSubmission, isSubmitControl, reserveSubmission, submissionWindow, submitShortcut, type Submission } from './desktop-submission.js'
import { engineMetadata } from '../core/tool-diagnostics.js'
import { dataRoot } from '../storage/paths.js'
import { SessionWriterLock } from '../storage/session-store.js'
import { computerConfigPath, DESKTOP_TURN_MS, DESKTOP_TURN_STEPS, loadComputerConfig } from './config.js'
import { isNativeTool, nativeToolShortName, publicNativeToolName, WINCU_PREFIX } from './wincu.js'
import type { ComputerDriver, DesktopWindow, Rectangle } from './driver.js'
import { COMPUTER_ERROR, ComputerError, pickerRecovery, sheetRecovery } from './errors.js'
import { createComputerOverlay } from './overlay.js'
import type { ComputerPermissionsPanelController } from './permissions.js'
import type { ProvisioningController } from './provisioning.js'
import { ComputerJournal } from './task-journal.js'
import { accessibleConversation, desktopTransferRecipient, desktopTransferReference, locateConversation, namesContact } from './wechat-conversation.js'
import { cleanDisplayText } from './task-input.js'
import { WindowsComputerDriver } from './windows-driver.js'
import { autoBackgroundAllowsTool, dryRunAllowsTool, normalizeBatchSteps, normalizeObserveAfter, type ComputerMode, type ObserveAfter } from './efficiency.js'
import { observationMetrics, taskCounters, type TaskCounters } from './efficiency-report.js'
import { batchSchema, ObservationState, observeAfterSchema } from './observation-state.js'
import { CuaProgram, inspectStep, validateProgram } from './cua-program.js'
import { matchesQuickTarget, quickScroll, type ComputerQuickRequest } from './quick.js'

export type WindowsMcpToolDescriptor = { name: string; description?: string; inputSchema?: unknown }
export type WindowsMcpPreparationContext = { sessionId: string; turnId: string; taskId?: string; continuation: boolean; mode?: ComputerMode }
export type WindowsMcpConnection = {
  readonly tools: readonly WindowsMcpToolDescriptor[]
  readonly platformLabel?: 'macOS' | 'Windows'
  readonly capabilitySummary?: string
  overlay?: typeof createComputerOverlay
  callTool(name: string, args: unknown, signal?: AbortSignal): Promise<unknown>
  close(): Promise<void>
}
type NativeDriver = Pick<ComputerDriver, 'windows' | 'inspectWindow' | 'hasProtectedContent' | 'stop' | 'close'> &
  Partial<Pick<ComputerDriver, 'displays' | 'armQuickScroll' | 'quickScroll'>> & { readonly platform?: NodeJS.Platform }
type Options = {
  confirmForeground?(request: { app: string; title: string; action: string }, ctx: ToolContext): Promise<'allow-once' | 'skip-step' | 'stop-task'>
  watchDesktopDownload?(pid: number, ctx: ToolContext, perform: () => Promise<unknown>, expect: boolean, app?: string):
    Promise<{ result: unknown; download?: object }>
  permissions: Pick<ComputerPermissionsPanelController, 'enabled' | 'isAppEnabled' | 'revision' | 'onRevoke' | 'hasApplications'> &
    Partial<Pick<ComputerPermissionsPanelController, 'canAuthorize' | 'list' | 'setAppEnabled' | 'grantedApplications'>>
  requestApp?(app: ComputerApplication, ctx: ToolContext): Promise<'once' | 'always' | 'deny'>
  launchApp?(app: ComputerApplication, signal: AbortSignal): Promise<void>
  home?: string
  getMode(): PermissionMode
  checkPolicy(path?: string): boolean
  owner?(): string
  onStop?(owner: string, reason?: 'takeover' | 'watchdog' | 'revoked' | 'stop'): void
  overlay?: typeof createComputerOverlay
  nativeDriver?: () => NativeDriver
  nativeCatalog?: Pick<WindowsMcpConnection, 'platformLabel' | 'tools'>
  connect?: (signal?: AbortSignal) => Promise<WindowsMcpConnection>
  /** 0.13.3：供给门控；未注入视为已就绪（headless/serve 兼容）。 */
  provisioning?: ProvisioningController
}
type PendingInput = { digest: string; target?: string }
type VisualFrame = DesktopFrame & { digest: string; desktopLayout?: string }
type VisualClick = { frame: VisualFrame; point: string; repeats: number }
type Task = {
  mode: ComputerMode
  batchLimit: number
  counters: TaskCounters
  observation: ObservationState
  program?: CuaProgram
  verifiedTransition?: DesktopWindow
  submission?: Submission
  controlsCurrent?: boolean
  observedLayout?: string
  owner: string
  turn: string
  taskId: string
  selected?: DesktopWindow
  windows: Map<string, DesktopWindow>
  native: NativeDriver
  overlay: ReturnType<typeof createComputerOverlay>
  lock: SessionWriterLock
  signal: AbortSignal
  cancel: AbortController
  revision?: number
  unsubscribe?: () => void
  abort: () => void
  timer?: NodeJS.Timeout
  remainingMs: number
  runningSince: number
  watch?: NodeJS.Timeout
  once: Set<string>
  denied: Set<string>
  launched: Set<string>
  steps: number
  uncertain: boolean
  macActivations?: Map<string, { refreshed: boolean; retried: boolean; stage: string }>
  uncertainSheets: Map<string, { picker?: string; refreshed: boolean; hint?: string }>
  pendingConversation?: { target: string; contact: string }
  boundTarget?: DesktopWindow
  needsObservation?: boolean
  nativeFrame?: VisualFrame
  pendingClick?: VisualClick
  unchangedClick?: VisualClick
  observedBounds?: Rectangle
  capture?: { width: number; height: number; bounds: Rectangle }
  journal: Pick<ComputerJournal, 'write'>
  dispatched: Set<string>
  pendingInputs: Set<PendingInput>
  closing?: Promise<void>
}
const upstreamNames = ['Snapshot', 'Screenshot', 'Click', 'Type', 'Shortcut', 'Scroll', 'Move', 'WaitFor'] as const
const captures = new Set<string>(['Snapshot', 'Screenshot'])
const reads = new Set<string>(['Snapshot', 'Screenshot', 'WaitFor'])
const pathKey = (path: string) => path.startsWith('/') ? path : path.toLowerCase()
const isWeChat = (window: DesktopWindow) => /^(?:微信|wechat|weixin)(?:\.app)?$/i.test(window.app)
const processKey = (window: DesktopWindow) => [window.pid, window.processStartedAt, pathKey(window.path)].join(':')
const identity = (window: DesktopWindow) => [window.hwnd, window.pid, window.processStartedAt, pathKey(window.path)].join(':')
const pickerKey = (w: DesktopWindow) => JSON.stringify([identity(w), w.ownerHwnd, w.title, w.windowRole])
function folderShortcut(keys: unknown) {
  if (!Array.isArray(keys) || !keys.every(key => typeof key === 'string')) return false
  const parts = keys.length === 1 ? keys[0].split('+') : keys
  return parts.length === 3 && parts.map((k: string) =>
    k.trim().toLowerCase().replace(/^(command|meta|⌘)$/, 'cmd').replace(/^⇧$/, 'shift')).sort().join('+') === 'cmd+g+shift'
}
const sameBounds = (left: Rectangle, right: Rectangle) => left.left === right.left && left.top === right.top &&
  left.width === right.width && left.height === right.height
const invalid = (detail: string): never => { throw new ComputerError(COMPUTER_ERROR.INVALID_INPUT, detail, 'invalid_parameters') }
const protectedTitle = /password|credential|sign[ -]?in|log[ -]?in|windows security|keychain|system settings|密码|凭据|登录|支付|付款|钥匙串|系统设置/i

/** Shared desktop tool adapter. The host owns application authorization. */
export function createWindowsMcpToolHost(options: Options) {
  let peer: WindowsMcpConnection | undefined
  let platformLabel: WindowsMcpConnection['platformLabel']
  let capabilitySummary: string | undefined
  // Native schemas survive transport shutdown, never an authorization change.
  let nativeCatalog: { revision: number | undefined } | undefined
  let preparing: Promise<void> | undefined
  let preparationAbort: AbortController | undefined
  let preparingSignal: AbortSignal | undefined
  let active: Task | undefined
  const stoppedTurns = new Map<string, string>()
  const requests = new Map<string, WindowsMcpPreparationContext>()
  const previous = new Map<string, Pick<Task, 'taskId' | 'dispatched' | 'pendingInputs' | 'submission'> & { target?: DesktopWindow }>()
  const tools: ToolHandler[] = []
  const descriptors = new Map<string, WindowsMcpToolDescriptor>()
  const readActions = ['observe', 'windows', 'list_windows', 'select', 'status', 'stop']
  let latestCounters: TaskCounters | undefined
  let quickTarget: { owner: string; revision?: number; window: DesktopWindow } | undefined
  let executing = false
  function modeFor(ctx: ToolContext) {
    const request = ctx.sessionId ? requests.get(ctx.sessionId) : undefined
    const mode = ctx.computerMode ?? 'normal'
    if (request && request.turnId === ctx.turnId && request.mode && request.mode !== mode)
      throw new ComputerError(COMPUTER_ERROR.STOPPED)
    return mode
  }

  function toolsFor(mode: ComputerMode) {
    if (mode === 'normal') return tools
    const coordinator = tools[0]
    const parameters = coordinator.parameters as { properties: Record<string, unknown> }
    const properties = { ...parameters.properties }
    if (mode === 'dry-run') {
      properties.action = { type: 'string', enum: readActions }
      delete properties.steps
      properties.observeAfter = { ...observeAfterSchema, description: '仅用于 observe，指定单次只读观察的内容。' }
    }
    return [{ ...coordinator, parameters: { ...parameters, properties },
      summary: mode === 'dry-run' ? '只读预演。只观察已授权运行窗口，不启动、激活、输入或提交。将已确认事实、拟执行步骤、可合并批次、前台需求与未验证项分开。'
        : 'Auto：先 observe 已运行的授权窗口，能后台设置的编辑框使用 set_value。同窗多字段优先一次 run 或 batch，遇未确认或需前台即停止，不重放。' },
    ...tools.slice(1).filter(tool => {
      const short = nativeToolShortName(tool.name)
      return short && (mode !== 'dry-run' || dryRunAllowsTool(short))
    })]
  }

  function serialize(handler: ToolHandler): ToolHandler {
    return { ...handler, async execute(raw, ctx) {
      const mode = modeFor(ctx)
      const short = nativeToolShortName(handler.name)
      const action = handler.name === 'Computer' ? record(raw).action : undefined
      if (mode === 'dry-run' && !(short ? dryRunAllowsTool(short) : handler.name === 'Computer' && readActions.includes(String(action))))
        throw new ComputerError(COMPUTER_ERROR.NOT_DISPATCHED, '只读预演禁止此操作')
      if (mode === 'auto' && !short && (handler.name !== 'Computer' ||
          ![...readActions, 'batch', 'run', 'activate'].includes(String(action))))
        throw new ComputerError(COMPUTER_ERROR.NOT_DISPATCHED)
      if (handler.name === 'Computer' && record(raw).action === 'stop') {
        if (active && (active.owner !== ctx.sessionId || active.turn !== ctx.turnId)) throw new ComputerError(COMPUTER_ERROR.BUSY)
        return handler.execute(raw, ctx)
      }
      if (executing) throw new ComputerError(COMPUTER_ERROR.BUSY)
      executing = true
      const previousMs = { ...active?.counters.resolutionMs }
      if (active) active.verifiedTransition = undefined
      try {
        if (short && !nativeReads.has(short) || action === 'activate') {
          const input = record(raw)
          const activation = short === 'activate_window' || action === 'activate'
          const automatic = ctx.desktopEfficiency && input.observeAfter === undefined && platformLabel === 'Windows' &&
            (activation || short && ['click', 'double_click', 'type_text', 'keypress', 'set_value', 'invoke', 'scroll'].includes(short)) &&
            !input.attachmentConfirmation && !input.expectDownload
          const readback = automatic ? defaultReadback(ctx, short ?? 'activate', input)
            : normalizeObserveAfter(input.observeAfter)
          delete input.observeAfter
          if (readback && !automatic) nativeHandler(readbackTool(active, ctx, readback), ctx, true)
          const window = active?.selected
          const receipt = await handler.execute(input, !readback && (short === 'type_text' || short === 'set_value')
            ? { ...ctx, desktopEfficiency: false } : ctx)
          if (!readback || !active) return receipt
          if (activation && automatic && !active.needsObservation) return receipt
          if (automatic) {
            const tool = readbackTool(active, ctx, readback)
            if (!descriptors.has(tool) || ctx.allowedToolNames && !ctx.allowedToolNames.includes(publicNativeToolName(tool)))
              return receipt
          }
          const previous = active.counters.readbacks
          const pinned = window && active.selected && identity(window) === identity(active.selected) &&
            mode === 'auto' && !window.foreground && active.selected.foreground ? active.selected : window
          let readbackFailure: DesktopEfficiencyResult['readbackFailure']
          const windows = platformLabel === 'Windows' && active.native.platform !== 'darwin'
          const result = await afterAction(active, ctx, receipt, readback, activation,
            windows ? activation ? active.selected : pinned : undefined, reason => { readbackFailure = reason })
          const readbacks = active ? active.counters.readbacks - previous : 0
          ctx.desktopEfficiencyResult?.({ mode: automatic ? 'auto_readback' : 'explicit_readback',
            steps: 1, readbacks, readbackMode: readback.mode, outcome: readbacks ? 'completed' : 'failed',
            ...(readbackFailure ? { readbackFailure } : {}) })
          return result
        }
        return await handler.execute(raw, ctx)
      } catch (error) {
        if (active && active.turn === ctx.turnId && active.owner === ctx.sessionId) {
          active.counters.outcome = 'failed'
          if (active.native.platform !== 'darwin' && error instanceof ComputerError &&
              (error.diagnosticReason === 'protected_title' || error.diagnosticReason === 'app_ambiguous' ||
               error.code === COMPUTER_ERROR.FOCUS_CHANGED ||
               error.code === COMPUTER_ERROR.APP_NOT_AUTHORIZED || error.code === COMPUTER_ERROR.POINT_COVERED)) {
            const popup = error.code === COMPUTER_ERROR.POINT_COVERED ? active.verifiedTransition : undefined
            invalidateObservation(active)
            if (popup && record(raw).observeAfter !== false && await recoverPopupFrame(active, ctx, popup))
              throw new ComputerError(error.code, '派发状态未知。只读核对随附的关联窗口新图，不要重放。', 'point_covered')
            if (error.diagnosticReason === 'not_foreground' && short && !nativeReads.has(short) &&
                record(raw).observeAfter !== false && await recoverPopupFrame(active, ctx)) {
              throw new ComputerError(error.code, '未派发原动作。已核实关联前台窗口，先查看新观察，不要重复操作。', 'not_foreground')
            }
          }
        }
        throw error
      } finally {
        if (active) active.pendingClick = undefined
        executing = false
        if (active && active.turn === ctx.turnId && active.owner === ctx.sessionId) {
          active.counters.toolCalls++
          ctx.desktopObservationState?.(active.needsObservation || !active.selected || !active.observedBounds
            ? 'invalid' : active.uncertain || active.observation.incomplete ? 'incomplete' : 'ready')
          const totals = active.counters.resolutionMs
          for (const phase of Object.keys(totals) as (keyof typeof totals)[]) {
            const elapsed = totals[phase] - (previousMs[phase] ?? 0)
            if (elapsed > 0) ctx.desktopTiming?.(phase, elapsed)
          }
        }
      }
    } }
  }

  function supported() {
    return options.permissions.enabled && options.getMode() === 'full_access' && options.checkPolicy() &&
      (options.provisioning?.state ?? 'ready') === 'ready'
  }
  function live(task: Task) {
    if (active !== task || task.closing || task.signal.aborted) throw new ComputerError(COMPUTER_ERROR.STOPPED)
    if (!supported()) throw new ComputerError(COMPUTER_ERROR.PERMISSION_MODE)
    if (task.revision !== options.permissions.revision) throw new ComputerError(COMPUTER_ERROR.STOPPED)
    if (options.owner && options.owner() !== task.owner) throw new ComputerError(COMPUTER_ERROR.STOPPED)
  }
  function installNativeTools(catalog: readonly WindowsMcpToolDescriptor[], revision: number | undefined) {
    descriptors.clear()
    for (const descriptor of catalog) descriptors.set(nativeToolShortName(descriptor.name)!, descriptor)
    tools.splice(1, tools.length - 1, ...catalog.map(descriptor => serialize(makeNativeTool(descriptor))))
    nativeCatalog = { revision }
  }

  async function prepare(signal?: AbortSignal, context?: WindowsMcpPreparationContext): Promise<void> {
    signal?.throwIfAborted()
    if (context) {
      requests.set(context.sessionId, context)
      if (requests.size > 32) requests.delete(requests.keys().next().value!)
      if (!context.continuation) previous.delete(context.sessionId)
    }
    if (peer) {
      if (context && options.permissions.hasApplications === false) throw new ComputerError(COMPUTER_ERROR.APP_NOT_AUTHORIZED)
      if (!supported()) throw new ComputerError(COMPUTER_ERROR.PERMISSION_MODE)
      return
    }
    if (preparing) {
      const oldSignal = preparingSignal
      try { await preparing } catch (error) { if (!oldSignal?.aborted) throw error }
      return prepare(signal, context)
    }
    if (context && nativeCatalog && nativeCatalog.revision === options.permissions.revision &&
        supported() && options.permissions.hasApplications !== false) return
    nativeCatalog = undefined
    platformLabel = undefined
    capabilitySummary = undefined
    const revision = options.permissions.revision
    preparationAbort = new AbortController()
    const preparationSignal = AbortSignal.any([preparationAbort.signal, ...(signal ? [signal] : [])])
    preparingSignal = preparationSignal
    preparing = (async () => {
      // 0.13.3：先校验权限意图，再等待后台供给（进度经订阅流向面板/准备态），最后才连接上游。
      if (!options.permissions.enabled || options.getMode() !== 'full_access' || !options.checkPolicy())
        throw new ComputerError(COMPUTER_ERROR.PERMISSION_MODE)
      if (options.provisioning) await options.provisioning.ensureReady(preparationSignal)
      if (!supported()) throw new ComputerError(COMPUTER_ERROR.PERMISSION_MODE)
      if (context && options.permissions.hasApplications === false) throw new ComputerError(COMPUTER_ERROR.APP_NOT_AUTHORIZED)
      // Turn preparation only needs schemas. begin() connects on the first desktop call.
      if (context && options.nativeCatalog) {
        platformLabel = options.nativeCatalog.platformLabel
        installNativeTools(options.nativeCatalog.tools, revision)
        return
      }
      let connected: WindowsMcpConnection
      if (!options.connect) throw new ComputerError(COMPUTER_ERROR.HELPER_CRASHED, '桌面引擎连接器未配置')
      connected = await options.connect(preparationSignal)
      if (preparationSignal.aborted || !supported() || revision !== options.permissions.revision) {
        await connected.close()
        preparationSignal.throwIfAborted()
        throw new ComputerError(COMPUTER_ERROR.STOPPED)
      }
      peer = connected
      platformLabel = connected.platformLabel
      capabilitySummary = connected.capabilitySummary
      const names = new Set(peer.tools.map(tool => tool.name))
      const native = peer.tools.filter(tool => isNativeTool(tool.name))
      const legacyReady = names.has('Type') && names.has('Screenshot')
      const nativeShorts = new Set(native.map(tool => nativeToolShortName(tool.name)))
      if (native.length ? !['snapshot', 'screenshot', 'click', 'type_text'].every(n => nativeShorts.has(n)) : !legacyReady) {
        await peer.close()
        peer = undefined
        throw new ComputerError(COMPUTER_ERROR.HELPER_CRASHED, '桌面引擎缺少必要工具')
      }
      if (native.length) installNativeTools(native, revision)
      else {
        const next = peer.tools.filter(tool => upstreamNames.includes(tool.name as typeof upstreamNames[number]))
          .map(descriptor => serialize(makeTool(descriptor)))
        tools.splice(1, tools.length - 1, ...next)
      }
    })().finally(() => {
      preparing = undefined
      preparationAbort = undefined
      preparingSignal = undefined
    })
    return preparing
  }
  async function release(client = peer) {
    if (!client) return
    let timer: NodeJS.Timeout | undefined
    try {
      await Promise.race([client.callTool('ControlStatus', { release: true }).catch(() => undefined),
        new Promise(resolve => { timer = setTimeout(resolve, 500); timer.unref() })])
    } finally {
      clearTimeout(timer)
    }
  }
  function armWatchdog(task: Task) {
    task.runningSince = performance.now()
    task.timer = setTimeout(() => {
      if (active !== task || task.closing || !task.timer) return
      task.abort()
      options.onStop?.(task.owner, 'watchdog')
    }, task.remainingMs).unref()
  }

  function questionWaiting(owner: string, turn: string, waiting: boolean) {
    const task = active
    if (!task || task.owner !== owner || task.turn !== turn || task.closing || task.signal.aborted) return
    if (waiting && task.timer) {
      clearTimeout(task.timer)
      task.timer = undefined
      task.remainingMs = Math.max(0, task.remainingMs - (performance.now() - task.runningSince))
      invalidateObservation(task)
    } else if (!waiting && !task.timer) {
      armWatchdog(task)
    }
  }

  async function close(owner?: string, turn?: string) {
    const task = active
    if (task && ((owner && owner !== task.owner) || (turn && turn !== task.turn))) return
    if (task?.closing) return task.closing
    const latest = task && requests.get(task.owner)
    if (task) {
      task.counters.steps = task.steps
      task.counters.elapsedMs = performance.now() - task.counters.started
      if (task.signal.aborted) task.counters.outcome = 'cancelled'
      else if (task.counters.outcome === 'running') task.counters.outcome = 'completed'
    }
    const selected = task?.mode === 'normal' ? task.selected ?? task.boundTarget : undefined
    if (task && (selected || task.pendingInputs.size) && task.counters.mode !== 'quick' &&
        (!latest || latest.turnId === task.turn || latest.continuation)) {
      previous.set(task.owner, { taskId: task.taskId, target: selected && { ...selected, bounds: { ...selected.bounds } },
        dispatched: new Set(task.dispatched), pendingInputs: new Set(task.pendingInputs), submission: task.submission })
      if (previous.size > 32) previous.delete(previous.keys().next().value!)
    }
    if (task) stoppedTurns.set(task.owner, task.turn)
    preparationAbort?.abort()
    const closing = (async () => {
      if (task) {
        clearTimeout(task.timer)
        clearInterval(task.watch)
        task.unsubscribe?.()
        task.signal.removeEventListener('abort', task.abort)
        task.cancel.abort()
      }
      const client = peer
      peer = undefined
      try {
        // Local engine releases its pressed inputs on EOF. Never wait for the
        // old bridge's release RPC before signalling the driver and overlay.
        const shutdown = async () => {
          if (!client?.tools.some(tool => isNativeTool(tool.name))) await release(client)
          await client?.close()
        }
        await Promise.allSettled([shutdown(), task?.native.stop(), task?.native.close(), task?.overlay.close()])
      } finally {
        task?.lock.release()
        if (active === task) active = undefined
      }
    })()
    if (task) task.closing = closing
    return closing
  }
  async function begin(ctx: ToolContext, internal = false, quick = false) {
    const mode = modeFor(ctx)
    if (ctx.permissionMode !== 'full_access' || !ctx.sessionId || !ctx.turnId || ctx.signal.aborted)
      throw new ComputerError(COMPUTER_ERROR.PERMISSION_MODE)
    if (stoppedTurns.get(ctx.sessionId) === ctx.turnId) throw new ComputerError(COMPUTER_ERROR.STOPPED)
    if (!supported()) throw new ComputerError(COMPUTER_ERROR.PERMISSION_MODE)
    if (active?.owner === ctx.sessionId && active.turn !== ctx.turnId && active.closing) await active.closing
    ctx.signal.throwIfAborted()
    if (active && active.closing) throw new ComputerError(COMPUTER_ERROR.STOPPED)
    if (active && (active.owner !== ctx.sessionId || active.turn !== ctx.turnId))
      throw new ComputerError(COMPUTER_ERROR.BUSY)
    if (active) {
      live(active)
      if (active.mode !== mode) throw new ComputerError(COMPUTER_ERROR.STOPPED)
      if (!active.timer) throw new ComputerError(COMPUTER_ERROR.BUSY)
      if (!internal && active.steps >= DESKTOP_TURN_STEPS) throw new ComputerError(COMPUTER_ERROR.LIMIT_EXCEEDED, undefined, 'desktop_steps')
      return active
    }
    const request = requests.get(ctx.sessionId)
    const taskId = request?.turnId === ctx.turnId ? request.taskId ?? ctx.turnId : ctx.turnId
    const receipt = previous.get(ctx.sessionId)
    const carried = request?.turnId === ctx.turnId && request.continuation && receipt?.taskId === taskId ? receipt : undefined
    const lock = new SessionWriterLock('computer-desktop', options.home)
    const acquired = lock.acquire()
    if (!acquired.acquired) throw new ComputerError(COMPUTER_ERROR.BUSY, acquired.reason)
    const abort = () => { void close(ctx.sessionId, ctx.turnId).catch(() => undefined) }
    let native: NativeDriver | undefined
    let overlay: ReturnType<typeof createComputerOverlay> | undefined
    try {
      const config = loadComputerConfig(options.home).config
      const journal = mode === 'dry-run' || quick ? { write() {} }
        : new ComputerJournal(join(dataRoot(options.home), 'computer', 'sessions'), randomUUID(), config.screenshot.retentionDays)
      native = options.nativeDriver?.() ?? new WindowsComputerDriver()
      if (native.platform === 'darwin' && !options.overlay) await prepare(ctx.signal)
      overlay = (options.overlay ?? peer?.overlay ?? createComputerOverlay)(() => {
        abort()
        options.onStop?.(ctx.sessionId!, 'stop')
      }, () => {
        abort()
        options.onStop?.(ctx.sessionId!, 'takeover')
      })
      ctx.signal.throwIfAborted()
      const cancel = new AbortController()
      const task: Task = {
        mode, batchLimit: config.batchLimit, observation: new ObservationState(),
        counters: taskCounters(ctx.sessionId, ctx.turnId, quick ? 'quick' : mode),
        owner: ctx.sessionId, turn: ctx.turnId, taskId, windows: new Map(), lock, abort, cancel,
        signal: AbortSignal.any([ctx.signal, cancel.signal]), revision: options.permissions.revision,
        selected: carried?.target, boundTarget: carried?.target,
        native, overlay, journal,
        remainingMs: DESKTOP_TURN_MS, runningSince: 0,
        once: new Set(), denied: new Set(), launched: new Set(), uncertainSheets: new Map(),
        macActivations: native.platform === 'darwin' ? new Map() : undefined,
        steps: 0, uncertain: false, needsObservation: true, dispatched: carried?.dispatched ?? new Set(),
        pendingInputs: carried?.pendingInputs ?? new Set(), submission: carried?.submission
      }
      active = task
      latestCounters = task.counters
      armWatchdog(task)
      task.unsubscribe = options.permissions.onRevoke?.(() => { abort(); options.onStop?.(task.owner, 'revoked') })
      // Upstream ownership survives between MCP calls. Revocation must release
      // that lease even while the model is thinking and no action is in flight.
      task.watch = setInterval(() => {
        const selected = task.selected
        if (!supported() || task.revision !== options.permissions.revision || (options.owner && options.owner() !== task.owner) ||
            (selected && (!authorized(task, selected.path) || !options.checkPolicy(selected.path)))) {
          void close(task.owner, task.turn).catch(() => undefined)
          options.onStop?.(task.owner, 'revoked')
        }
      }, 50).unref()
      task.signal.addEventListener('abort', abort, { once: true })
      if (peer?.overlay) await task.overlay.prepare?.()
      live(task)
      return task
    } catch (error) {
      if (active?.lock === lock) await close(ctx.sessionId, ctx.turnId)
      else await Promise.allSettled([native?.stop(), native?.close(), overlay?.close()])
      lock.release()
      throw error
    }
  }
  function authorized(task: Task, path: string) {
    return options.permissions.isAppEnabled(path) ||
      (task.once.has(pathKey(path)) && options.permissions.canAuthorize?.(path) !== false)
  }

  async function measure<Result>(task: Task, phase: keyof TaskCounters['resolutionMs'], operation: () => Promise<Result>) {
    const start = performance.now()
    try {
      return await operation()
    } finally {
      task.counters.resolutionMs[phase] += performance.now() - start
    }
  }

  function runningMatches(task: Task, windows: DesktopWindow[], name: string) {
    const start = performance.now()
    try {
      const direct = windows.filter(item => matchesApplication({ name: item.app, id: item.path, path: item.path }, name))
      if (task.native.platform === 'darwin' || !options.permissions.grantedApplications) return direct
      const grants = options.permissions.grantedApplications().filter(app => app.path && matchesApplication(app, name))
      const paths = new Set(grants.map(app => pathKey(app.path!)))
      if (paths.size > 1 || paths.size && direct.some(window => !paths.has(pathKey(window.path))))
        throw new ComputerError(COMPUTER_ERROR.TARGET_DENIED, '存在多个同名应用，请核对窗口后用 observe 指定 window', 'app_ambiguous')
      return paths.size ? windows.filter(window => paths.has(pathKey(window.path))) : direct
    } finally {
      task.counters.resolutionMs.appLookup += performance.now() - start
    }
  }

  async function resolveApp(task: Task, name: string, ctx: ToolContext) {
    if (!name || name.length > 256 || /[\\/:\p{Cc}]/u.test(name)) return invalid('请提供应用名称，不接受路径或命令')
    const catalog = await measure(task, 'appInventory', () => options.permissions.list!())
    live(task)
    const matches = catalog.applications.filter(app => applicationPath(app.path, task.native.platform) && matchesApplication(app, name))
    if (matches.length !== 1) throw new ComputerError(COMPUTER_ERROR.TARGET_DENIED, matches.length
      ? '存在多个同名应用，请在权限面板核对路径并打开所需应用后选择窗口'
      : task.native.platform === 'darwin'
        ? '没有找到可验证的应用，先用 Computer list_windows 核对名称，再用 observe 传准确的 app'
        : '没有找到可验证的应用，请在 /computer-permissions 搜索或手动打开应用',
      matches.length ? 'app_ambiguous' : 'app_unavailable')
    const app = matches[0]
    const path = applicationPath(app.path, task.native.platform)!
    const check = () => {
      live(task)
      if (!options.checkPolicy(path) || options.permissions.canAuthorize?.(path) === false)
        throw new ComputerError(COMPUTER_ERROR.TARGET_DENIED)
    }
    check()
    if (!authorized(task, path)) {
      if (task.denied.has(path)) throw new ComputerError(COMPUTER_ERROR.APP_NOT_AUTHORIZED)
      const choice = await measure(task, 'appApproval', async () => options.requestApp?.(app, ctx))
      check()
      if (choice === 'always' && options.permissions.setAppEnabled) {
        await measure(task, 'appApproval', () => options.permissions.setAppEnabled!(path, true, task.signal))
        check()
      } else if (choice === 'once') task.once.add(path)
      else {
        task.denied.add(path)
        throw new ComputerError(COMPUTER_ERROR.APP_NOT_AUTHORIZED, '应用未获授权，本轮请勿重试')
      }
    }
    if (!authorized(task, path)) throw new ComputerError(COMPUTER_ERROR.APP_NOT_AUTHORIZED)
    const matching = async () => {
      task.counters.windowListCalls++
      const windows = await task.native.windows()
      check()
      return windows
    }
    const matchesPath = (window: DesktopWindow) => pathKey(window.path) === pathKey(path)
    let windows = await measure(task, 'windowList', matching)
    if (!windows.some(matchesPath) && app.registered && !task.launched.has(path) && !task.boundTarget) {
      check()
      if (!authorized(task, path)) throw new ComputerError(COMPUTER_ERROR.APP_NOT_AUTHORIZED)
      task.launched.add(path)
      await measure(task, 'appLaunch', () => options.launchApp ? options.launchApp(app, task.signal) : launchRegisteredApplication(app))
      await measure(task, 'appWindowWait', async () => {
        for (let attempt = 0; attempt < 20; attempt++) {
          if (attempt) await delay(300, undefined, { signal: task.signal })
          check()
          windows = await matching()
          if (windows.some(matchesPath)) break
        }
      })
    }
    if (!windows.some(matchesPath)) throw new ComputerError(COMPUTER_ERROR.OPEN_MANUALLY, undefined,
      task.native.platform === 'darwin' ? 'mac_launch_unconfirmed' : undefined)
    const visible = (task.native.platform === 'darwin' ? await discover(task, false)
      : visibleWindows(task, windows, false)).filter(matchesPath)
    if (!visible.length) throw new ComputerError(COMPUTER_ERROR.TARGET_DENIED, '窗口受保护或已关闭，无法操作')
    return visible
  }

  async function discover(task: Task, autoSelect = true) {
    task.counters.windowListCalls++
    return measure(task, 'windowList', async () => visibleWindows(task, await task.native.windows(), autoSelect))
  }
  function visibleWindows(task: Task, candidates: DesktopWindow[], autoSelect: boolean) {
    const windows = candidates.filter(window =>
      authorized(task, window.path) && options.checkPolicy(window.path) && !protectedTitle.test(window.title) &&
      (!task.boundTarget || identity(window) === identity(task.boundTarget)))
    live(task)
    task.windows = new Map(windows.map(window => [window.hwnd, window]))
    if (autoSelect && task.selected && task.native.platform !== 'darwin') {
      const latest = task.windows.get(task.selected.hwnd)
      if (!latest || identity(latest) !== identity(task.selected) || latest.minimized ||
          latest.foreground !== task.selected.foreground || latest.desktopLayout !== task.selected.desktopLayout ||
          !sameBounds(latest.bounds, task.selected.bounds)) invalidateObservation(task)
    }
    if (autoSelect && !task.selected && windows.length === 1) task.selected = windows[0]
    return windows
  }
  // AX sheets can replace the interaction surface without changing CGWindowID or geometry.
  function surfaceChanged(task: Task, a: DesktopWindow, b: DesktopWindow) {
    return task.native.platform === 'darwin' &&
      (a.windowRole !== b.windowRole || a.ownerHwnd !== b.ownerHwnd || a.filePicker !== b.filePicker)
  }

  async function target(task: Task, foreground = true, activationReadback = false) {
    if (task.selected) task.counters.windowReuseHits++
    if (!task.selected) await discover(task)
    const expected = task.selected
    if (!expected) throw new ComputerError(task.native.platform === 'darwin' ? COMPUTER_ERROR.NO_WINDOW : COMPUTER_ERROR.STALE_ELEMENT,
      '请用 Computer windows/select 选择已授权窗口', 'missing_window')
    if (!authorized(task, expected.path) || !options.checkPolicy(expected.path))
      throw new ComputerError(COMPUTER_ERROR.APP_NOT_AUTHORIZED)
    const inspect = async () => task.native.inspectWindow ? task.native.inspectWindow(expected)
      : (await task.native.windows()).find(window => identity(window) === identity(expected))
    let actual = await measure(task, 'windowResolve', inspect)
    live(task)
    // AX may briefly omit the exact window while switching Spaces. Only
    // retry missing reads, never an identity change or the activation itself.
    if (activationReadback && !actual && task.native.inspectWindow) {
      for (const wait of [100, 200]) {
        await delay(wait, undefined, { signal: task.signal })
        live(task)
        actual = await measure(task, 'windowResolve', inspect)
        live(task)
        if (actual) break
      }
    }
    if (!actual || identity(actual) !== identity(expected)) throw new ComputerError(COMPUTER_ERROR.FOCUS_CHANGED, undefined, 'window_changed')
    if (protectedTitle.test(actual.title)) throw new ComputerError(COMPUTER_ERROR.TARGET_DENIED, '凭据窗口禁止自动操作', 'protected_title')
    if (foreground && (actual.minimized || !actual.foreground)) {
      invalidateObservation(task)
      throw new ComputerError(COMPUTER_ERROR.FOCUS_CHANGED,
        '目标窗口在后台，本次未通过前台检查。不要重复按键或点击，请先用 Computer observe 恢复并观察已选窗口', 'not_foreground')
    }
    if (!authorized(task, actual.path) || !options.checkPolicy(actual.path))
      throw new ComputerError(COMPUTER_ERROR.APP_NOT_AUTHORIZED)
    if (actual.foreground && !actual.minimized) task.macActivations?.delete(identity(actual))
    if (surfaceChanged(task, expected, actual) || expected.desktopLayout !== actual.desktopLayout) invalidateObservation(task)
    task.selected = actual
    return actual
  }
  async function unprotected(task: Task, window: DesktopWindow) {
    if (!task.native.hasProtectedContent) throw new ComputerError(COMPUTER_ERROR.UNSUPPORTED, '缺少密码保护检测')
    if (await task.native.hasProtectedContent(window)) {
      invalidateObservation(task)
      throw new ComputerError(COMPUTER_ERROR.TARGET_DENIED, '窗口包含密码控件，停止重试截图、激活和输入。' +
        (task.native.platform === 'darwin' ? '用 Computer list_windows 查找其他已授权且无敏感内容的窗口' :
          '请用户自行处理后重新观察'), 'password_control')
    }
    live(task)
  }

  function invalidateObservation(task: Task) {
    task.controlsCurrent = false
    if (task.submission) task.submission.statusId = undefined
    task.observation.reset()
    task.verifiedTransition = undefined
    task.pendingClick = task.unchangedClick = undefined
    task.program = undefined
    task.needsObservation = true
    task.nativeFrame = undefined
    task.capture = undefined
    task.observedBounds = undefined
    task.observedLayout = undefined
  }

  // Only follow a verified owner/popup transition within one process instance.
  // Neither a matching app name nor a single remaining window proves ownership.
  async function recoverForeground(task: Task, previous: DesktopWindow, windows: DesktopWindow[]) {
    if (task.boundTarget || !task.selected || identity(task.selected) !== identity(previous)) return
    const foreground = windows.filter(w => w.foreground && !w.minimized)
    if (foreground.length !== 1) return
    const next = foreground[0]
    const old = windows.find(w => w.hwnd === previous.hwnd)
    if (next.hwnd === previous.hwnd || next.pid !== previous.pid ||
        next.processStartedAt !== previous.processStartedAt ||
        pathKey(next.path) !== pathKey(previous.path) ||
        (old && identity(old) !== identity(previous))) return
    const opened = old && next.ownerHwnd === old.hwnd
    // The macOS helper only reports AX ownership for the foreground window.
    const ownerOmitted = task.native.platform === 'darwin' && old && !old.foreground && !old.ownerHwnd
    const returned = previous.ownerHwnd === next.hwnd && (!old || old.ownerHwnd === next.hwnd || ownerOmitted)
    if (!opened && !returned) return
    const actual = task.native.inspectWindow ? await task.native.inspectWindow(next) : next
    live(task)
    if (!actual || identity(actual) !== identity(next) || !actual.foreground || actual.minimized ||
        actual.ownerHwnd !== next.ownerHwnd || protectedTitle.test(actual.title) ||
        !authorized(task, actual.path) || !options.checkPolicy(actual.path)) return
    await unprotected(task, actual)
    invalidateObservation(task)
    task.selected = actual
    return actual
  }

  async function recoverPopupFrame(task: Task, ctx: ToolContext, verified?: DesktopWindow) {
    if (!ctx.desktopEfficiency || task.mode !== 'normal' || (!verified && task.uncertain) || !task.selected || task.boundTarget ||
        ctx.vision === false || !ctx.desktopRecoveryFrame || !descriptors.has('screenshot') ||
        ctx.allowedToolNames && !ctx.allowedToolNames.includes('computer_screenshot')) return false
    try {
      const popup = verified ?? await recoverForeground(task, task.selected, await discover(task, false))
      if (!popup || popup !== task.selected) return false
      if (!verified) ctx.desktopReceipt?.({ status: 'not_dispatched', windowChanged: true })
      const result = await readback(task, ctx, { mode: 'screenshot' }, false, popup)
      if (typeof result !== 'string' && result.images?.length === 1 && ctx.desktopRecoveryFrame(result.images[0])) return true
    } catch {
      live(task)
    }
    invalidateObservation(task)
    return false
  }

  async function observationTarget(task: Task, allowBackground: boolean) {
    const previous = task.selected
    let current: DesktopWindow
    try {
      current = await target(task, false)
    } catch (error) {
      if (!previous || !(error instanceof ComputerError)) throw error
      const mac = task.native.platform === 'darwin'
      if ((!previous.ownerHwnd && !mac) ||
          (mac && error.code === COMPUTER_ERROR.TARGET_DENIED) ||
          (error.code !== COMPUTER_ERROR.TARGET_DENIED && error.code !== COMPUTER_ERROR.FOCUS_CHANGED)) throw error
      const windows = await settledWindows(task)
      const reappeared = windows.find(w => w.hwnd === previous.hwnd)
      if (reappeared) {
        if (mac && reappeared.foreground && identity(reappeared) === identity(previous)) return target(task)
        throw error
      }
      const owner = await recoverForeground(task, previous, windows)
      if (owner) return owner
      throw error
    }
    if (current.foreground && !current.minimized) return current
    const visiblePreferred = allowBackground && task.native.platform === 'darwin' &&
      current.onScreen && current.preferredWindow && regularMacWindow(current) && !previous?.ownerHwnd
    const windows = visiblePreferred ? await discover(task, false) : await settledWindows(task)
    const prior = task.native.platform === 'darwin' && previous?.ownerHwnd && !current.ownerHwnd ? previous : current
    const recovered = await recoverForeground(task, prior, windows)
    if (recovered) return recovered
    if (windows.some(w => w.foreground && identity(w) === identity(current))) return target(task)
    if (allowBackground) return current
    throw new ComputerError(COMPUTER_ERROR.FOCUS_CHANGED, '请用 Computer windows 核对前台窗口，再用 observe 指定 window')
  }

  async function settledWindows(task: Task) {
    let latest = await discover(task, false)
    if (latest.some(w => w.foreground)) return latest
    // During sheet transitions AX focus can disappear for several samples.
    for (let i = 0; i < (task.native.platform === 'darwin' ? 3 : 1); i++) {
      await delay(100, undefined, { signal: task.signal })
      live(task)
      latest = await discover(task, false)
      if (latest.some(w => w.foreground)) break
    }
    return latest
  }
  function record(raw: unknown) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return invalid('工具参数必须为对象')
    const input = { ...raw } as Record<string, unknown>
    if (Object.keys(input).some(key => key.startsWith('_budingx'))) return invalid('不允许提供宿主范围字段')
    // Never reconstruct an input from a historical field list.
    if (Array.isArray(input.redactedFields)) {
      delete input.redactedFields
      if (!Object.keys(input).length) throw new ComputerError(COMPUTER_ERROR.INVALID_INPUT,
        '收到的只有历史脱敏信息，没有实际参数。请根据最新观察和工具定义重新提供目标，未派发操作。', 'history_metadata_only')
    }
    return input
  }
  function toolInput(descriptor: WindowsMcpToolDescriptor, raw: unknown) {
    const input = record(raw)
    const name = descriptor.name
    // The single Computer control tool uses action. Models occasionally repeat
    // that field on an independent tool; only its exact own name is redundant.
    if (Object.hasOwn(input, 'action')) {
      if (typeof input.action !== 'string' || input.action.toLowerCase() !== name.toLowerCase())
        invalid(name + ' 的 action 与工具名称不一致')
      delete input.action
    }
    const schema = descriptor.inputSchema as {
      properties?: Record<string, unknown>; required?: string[]; additionalProperties?: unknown
    } | undefined
    if (schema?.properties && schema.additionalProperties !== true) {
      const unknown = Object.keys(input).find(key => !Object.hasOwn(schema.properties!, key))
      if (unknown) invalid(name + ' 不支持参数 ' + cleanDisplayText(unknown, 80))
    }
    for (const field of schema?.required ?? []) if (!(field in input) || input[field] == null)
      invalid(name + ' 缺少必填参数 ' + field)
    // 0.13.4：按工具 schema 决定是否需要定位参数（wincu 支持 elementId 与 x/y；Type 只需 text）。
    const positionable = ['loc', 'label', 'elementId', 'x', 'y'].some(key => Object.hasOwn(schema?.properties ?? {}, key))
    const positioned = input.loc != null || input.label != null || input.elementId != null ||
      (Number.isInteger(input.x) && Number.isInteger(input.y))
    if (positionable && ['Click', 'Type', 'Move', 'Scroll'].includes(name) && !positioned)
      invalid(name + ' 必须提供 elementId、loc 或 x/y 坐标')
    return input
  }
  function validate(name: string, input: Record<string, unknown>, descriptor: WindowsMcpToolDescriptor, window: DesktopWindow,
    capture?: { width: number; height: number; bounds: Rectangle }) {
    const schema = descriptor.inputSchema as { required?: string[]; properties?: Record<string, unknown> } | undefined
    for (const field of schema?.required ?? []) if (!(field in input) || input[field] === undefined || input[field] === null)
      invalid(name + ' 缺少必填参数 ' + field)
    if (name === 'Type' && (typeof input.text !== 'string' || input.text.length > 2000 || /[\x00-\x08\x0b-\x1f\x7f]/.test(input.text)))
      invalid('Type 必须提供不超过 2000 字符的 text')
    if (name === 'Shortcut' && (typeof input.shortcut !== 'string' ||
        /^ctrl\+(?:shift\+)?escape$/i.test(input.shortcut) ||
        !/^(?:ctrl\+)?(?:shift\+)?(?:[a-z0-9]|tab|enter|escape|backspace|delete|home|end|left|right|up|down|pageup|pagedown)$/i.test(input.shortcut)))
      throw new ComputerError(COMPUTER_ERROR.TARGET_DENIED, '仅支持目标应用内按键；不能使用切窗、Win 或系统快捷键')
    for (const key of ['loc', 'from_loc']) if (input[key] !== undefined && input[key] !== null) {
      let point = input[key]
      if (typeof point === 'string') { try { point = JSON.parse(point) } catch { invalid(key + ' 必须为坐标数组') } }
      if (!Array.isArray(point) || point.length !== 2 || !point.every(Number.isInteger)) invalid(key + ' 必须为两个整数')
      const [x, y] = point as number[]
      if (x >= window.bounds.left && y >= window.bounds.top &&
          x < window.bounds.left + window.bounds.width && y < window.bounds.top + window.bounds.height) {
        input[key] = point
        continue
      }
      // 0.13.4：也接受最新截图内的图片坐标（含缩放），按截图窗口几何换算为屏幕坐标。
      if (capture && sameBounds(capture.bounds, window.bounds) &&
          x >= 0 && y >= 0 && x < capture.width && y < capture.height) {
        input[key] = [
          window.bounds.left + Math.round(x * window.bounds.width / capture.width),
          window.bounds.top + Math.round(y * window.bounds.height / capture.height)
        ]
        continue
      }
      invalid('坐标必须位于已授权目标窗口内，或最新截图内的图片坐标')
    }
    // wincu 原生 x/y：与 loc 同等校验，图片坐标同样按截图几何换算。
    if (input.x !== undefined || input.y !== undefined) {
      if (!Number.isInteger(input.x) || !Number.isInteger(input.y)) invalid('x/y 必须同时为整数')
      const x = input.x as number, y = input.y as number
      if (x >= window.bounds.left && y >= window.bounds.top &&
          x < window.bounds.left + window.bounds.width && y < window.bounds.top + window.bounds.height) {
        // screen coordinates already inside the authorized window
      } else if (capture && sameBounds(capture.bounds, window.bounds) &&
          x >= 0 && y >= 0 && x < capture.width && y < capture.height) {
        input.x = window.bounds.left + Math.round(x * window.bounds.width / capture.width)
        input.y = window.bounds.top + Math.round(y * window.bounds.height / capture.height)
      } else invalid('x/y 必须位于已授权目标窗口内，或最新截图内的图片坐标')
    }
    const positionable = ['loc', 'label', 'elementId', 'x', 'y'].some(key => Object.hasOwn(schema?.properties ?? {}, key))
    const positioned = input.loc != null || input.label != null || input.elementId != null ||
      (Number.isInteger(input.x) && Number.isInteger(input.y))
    if (positionable && ['Click', 'Type', 'Move', 'Scroll'].includes(name) && !positioned)
      invalid(name + ' 必须提供 elementId、loc 或 x/y 坐标')
    if (name === 'Move' && (input.drag === true || input.drag === 'true') && input.from_loc == null)
      invalid('拖动必须提供窗口内 from_loc')
    if (captures.has(name)) {
      if (input.region != null || input.display != null || input.save_path != null)
        throw new ComputerError(COMPUTER_ERROR.CAPTURE_FAILED, '截图范围由宿主固定为授权窗口；不要传 region/display/save_path')
      input.region = [window.bounds.left, window.bounds.top, window.bounds.left + window.bounds.width, window.bounds.top + window.bounds.height]
    }
  }
  function makeTool(descriptor: WindowsMcpToolDescriptor): ToolHandler {
    const name = descriptor.name
    // 0.13.4：截图范围由宿主固定，不向上游模型暴露 region/display/save_path，避免反复传参失败。
    const rawSchema = descriptor.inputSchema as {
      type?: string; properties?: Record<string, unknown>; required?: string[]; additionalProperties?: unknown
    } | undefined
    let parameters = descriptor.inputSchema as Record<string, unknown>
    if (captures.has(name) && rawSchema?.properties) {
      const properties = { ...rawSchema.properties }
      for (const key of ['region', 'display', 'save_path']) delete properties[key]
      parameters = { ...rawSchema, properties, required: (rawSchema.required ?? []).filter(key => key in properties) }
    }
    return {
      name: 'Computer' + name, summary: descriptor.description +
        (name === 'Type' ? '\nType 向当前焦点控件输入文本：先用 Click（elementId 或坐标）聚焦目标输入框。宿主用剪贴板粘贴写入，兼容中文输入法；成功后结果会明确给出实际输入字符数，不要因为未回显原文而重复输入。字段已有内容时传 clear: true 覆盖，否则会追加。' :
          ['Click', 'Move', 'Scroll'].includes(name) ? '\n优先传最新 Snapshot 返回的 elementId；也可传 loc（屏幕坐标或最新截图内的图片坐标，自动换算）。' : ''),
      parameters, coordinatorOnly: true, desktopTool: true,
      capability: () => 'execute', describe: () => 'Computer ' + name, redactInput: () => ({ action: name }),
      preflight(raw) {
        try { toolInput(descriptor, raw) } catch (error) {
          return error instanceof ComputerError ? error.code + '：' + error.message : COMPUTER_ERROR.TARGET_DENIED
        }
        return undefined
      },
      target: () => active?.selected ? { kind: 'file', path: active.selected.path } : { kind: 'none' },
      async execute(raw, ctx) {
        const input = toolInput(descriptor, raw)
        const task = await begin(ctx)
        const window = await target(task)
        await unprotected(task, window)
        if (!reads.has(name) && task.needsObservation)
          throw new ComputerError(COMPUTER_ERROR.STALE_ELEMENT, '目标焦点已变化，请重新选择目标窗口并观察')
        const observed = task.observedBounds
        if (!reads.has(name) && (!observed || !sameBounds(observed, window.bounds))) {
          task.needsObservation = true
          throw new ComputerError(COMPUTER_ERROR.STALE_ELEMENT, '窗口位置或大小已变化，请重新截图/快照')
        }
        validate(name, input, descriptor, window, task.capture)
        const edit = checkInput(task, ctx, window, name, input)
        // 无视觉模型不请求截图，仍可拿到 UI 树。
        if (name === 'Snapshot' && ctx.vision === false) input.use_vision = false
        if (captures.has(name) && ctx.vision === false && (name === 'Screenshot' || input.use_vision === true))
          throw new ComputerError(COMPUTER_ERROR.CAPTURE_FAILED, '当前模型不支持截图')
        await prepare(task.signal)
        live(task)
        const key = ctx.callId ?? randomUUID()
        if (!reads.has(name) && task.dispatched.has(key)) throw new ComputerError(COMPUTER_ERROR.STOPPED, '动作已经派发，不可重放')
        task.steps++
        await task.overlay.show({ hwnd: window.hwnd, bounds: window.bounds, app: cleanDisplayText(window.app),
          state: task.uncertain ? 'paused' : reads.has(name) ? 'observing' : 'acting' })
        live(task)
        ctx.emit?.({ type: 'computer_activity', turnId: task.turn, app: cleanDisplayText(window.app), action: name,
          state: reads.has(name) ? 'observing' : 'acting', step: task.steps, elapsedMs: 0 })
        const evidence = { key: actionKey(key), ...(typeof input.text === 'string' ? { inputLength: input.text.length } : {}) }
        const current = await target(task)
        if (!sameBounds(window.bounds, current.bounds)) throw new ComputerError(COMPUTER_ERROR.STALE_ELEMENT)
        await unprotected(task, current)
        task.journal.write(task.steps, name, 'pending', evidence)
        if (!reads.has(name)) startWrite(task, name, key)
        try {
          ctx.desktopStage?.('engine')
          if (edit) task.pendingInputs.add(edit)
          const result = await peer!.callTool(name, { ...input, _budingx_target: {
            ...window, configPath: computerConfigPath(options.home), parentPid: process.pid
          } }, task.signal)
          live(task)
          const after = await target(task, false)
          await unprotected(task, after)
          if (reads.has(name) && (!after.foreground || after.minimized)) throw new ComputerError(COMPUTER_ERROR.FOCUS_CHANGED)
          if (captures.has(name) && !sameBounds(window.bounds, after.bounds)) {
            task.needsObservation = true
            throw new ComputerError(COMPUTER_ERROR.STALE_ELEMENT, '截图完成时窗口位置或大小已变化，请重新观察')
          }
          if (!after.foreground || after.minimized) task.needsObservation = true
          else if (captures.has(name)) {
            task.needsObservation = false
            task.uncertain = false
            task.observedBounds = { ...window.bounds }
          }
          const normalized = windowsMcpResult(result)
          if (edit) task.pendingInputs.delete(edit)
          const captured = typeof normalized === 'string' ? undefined : normalized.images
          if (captures.has(name) && captured?.length) {
            task.capture = { width: captured[0].width, height: captured[0].height, bounds: { ...window.bounds } }
          }
          if (captures.has(name) && ctx.vision === false && typeof normalized !== 'string' && normalized.images?.length)
            throw new ComputerError(COMPUTER_ERROR.CAPTURE_FAILED, '模型不支持返回图片')
          task.journal.write(task.steps, name, 'observed')
          live(task)
          if (!reads.has(name)) finishWrite(task)
          if (task.uncertain) await release()
          live(task)
          return normalized
        } catch (error) {
          if (edit && error instanceof ComputerError && error.code === COMPUTER_ERROR.NOT_DISPATCHED)
            task.pendingInputs.delete(edit)
          task.needsObservation = true
          if (!reads.has(name)) task.uncertain = true
          try {
            task.journal.write(task.steps, name, 'unknown')
          } catch {
            // A full or locked journal must not retain desktop ownership or
            // replace the original action failure presented to the caller.
          } finally {
            if (task.uncertain) {
              await release()
              await task.overlay.show({ hwnd: window.hwnd, bounds: window.bounds, app: cleanDisplayText(window.app), state: 'paused' }).catch(() => undefined)
            }
          }
          throw error
        }
      }
    }
  }
  function checkInput(task: Task, ctx: ToolContext, window: DesktopWindow, short: string,
    input: Record<string, unknown>, precedingClick?: Record<string, unknown>): PendingInput | undefined {
    if (short !== 'type_text' && short !== 'set_value' && short !== 'Type') return
    const text = short === 'set_value' ? input.value : input.text
    if (typeof text !== 'string') return
    const digest = actionKey(JSON.stringify([identity(window), text]))
    let target = input.elementId
    if (short === 'Type') target = JSON.stringify(input.loc ?? input.label ?? input.elementId)
    if (short === 'type_text') {
      const focus = window.foreground && !task.needsObservation ? task.observation.focusedId : undefined
      target = precedingClick ? precedingClick.elementId : focus
    }
    for (const pending of task.pendingInputs) {
      if (pending.digest !== digest || pending.target && target && pending.target !== target) continue
      ctx.desktopReceipt?.({ status: 'not_dispatched' })
      throw new ComputerError(COMPUTER_ERROR.NOT_DISPATCHED,
        '同一目标的相同输入已派发但结果未确认。本次已拦截，请核对已有内容，勿换方式重复输入。')
    }
    return { digest, target: typeof target === 'string' ? target : undefined }
  }

  async function verifyFocusedValue(task: Task, ctx: ToolContext, before: DesktopWindow, edit: PendingInput, value: unknown) {
    const elementId = edit.target
    if (!elementId || !/^uia:rt:-?\d+(?:--?\d+)+$/.test(elementId) || typeof value !== 'string' || !value.length ||
        task.observation.incomplete || task.observation.element(elementId)?.value === value ||
        !descriptors.has('element_info') || ctx.allowedToolNames && !ctx.allowedToolNames.includes('computer_element_info')) return false
    return measure(task, 'inputVerify', async () => {
      try {
        const result = await nativeHandler('element_info', ctx, true, before).execute(
          { elementId, detailLevel: 'full' }, { ...ctx, traceToolInput: undefined, desktopStage: undefined })
        const details = JSON.parse(typeof result === 'string' ? result : result.text)
        const element = details.element
        return details.ok === true && !details.truncated && !details.unreadable && !details.hasUnreadableElements &&
          !details.providerError && element?.id === elementId && element.hasKeyboardFocus === true &&
          element.isEnabled === true && element.isOffscreen === false && !element.isPassword && !element.truncated &&
          !element.valueTruncated && (element.controlType === 'Edit' || element.controlType === 'Document') &&
          element.value === value
      } catch {
        live(task)
        return false
      }
    })
  }

  function startWrite(task: Task, operation: string, key: string) {
    live(task)
    if (task.dispatched.has(key)) throw new ComputerError(COMPUTER_ERROR.STOPPED, '动作已经派发，不可重放')
    task.dispatched.add(key)
  }

  function finishWrite(task: Task) {
    live(task)
  }

  function rejectWrite(task: Task, name: string, ctx: ToolContext, error: ComputerError): never {
    // Only an explicit pre-dispatch receipt or a refused OS call can take this
    // path. A broken channel, cancellation or stale window is not a refusal.
    invalidateObservation(task)
    task.journal.write(task.steps, name, 'rejected')
    ctx.desktopReceipt?.({ status: 'not_dispatched' })
    finishWrite(task)
    throw error
  }

  function windowTransition(task: Task, name: string, closed: boolean, receipt?: Record<string, unknown>) {
    task.journal.write(task.steps, name, 'observed')
    finishWrite(task)
    task.selected = undefined
    task.windows.clear()
    invalidateObservation(task)
    return JSON.stringify({ ...(receipt ?? {}), ok: true, ...(closed ? { closed: true } : {}), selectionRequired: true,
      status: closed ? '已确认原窗口关闭' : '已出现同应用的新前台窗口，请重新选择并观察，不要重复上一步' })
  }

  function mapNativeError(error: unknown): ComputerError {
    if (error instanceof ComputerError) return error
    const raw = error as { code?: unknown; message?: unknown } | null
    const code = typeof raw?.code === 'string' ? raw.code : ''
    const message = typeof raw?.message === 'string' ? raw.message : ''
    const detail = cleanDisplayText(message, 240)
    if (/COMPUTER_USE_STOPPED_BY_USER|EMERGENCY STOP:/.test(message)) return new ComputerError(COMPUTER_ERROR.STOPPED)
    if (code === 'BUDINGX_MCP_TOOL_ERROR' && /BUDINGX_COMPUTER_004|TARGET_DENIED|HOST_INPUT_DENIED|INPUT_TARGET_ACCESS_UNCONFIRMED/.test(message))
      return new ComputerError(COMPUTER_ERROR.TARGET_DENIED, '目标访问未通过检查，不要绕过授权或重复输入。',
        /INPUT_TARGET_ACCESS_UNCONFIRMED/.test(message) ? 'target_access_unconfirmed'
          : /HOST_INPUT_DENIED/.test(message) ? 'host_input_denied' : 'target_denied')
    if (code === 'BUDINGX_MCP_TOOL_ERROR' && /ELEMENT_POINT_UNAVAILABLE|INPUT_TARGET_UNAVAILABLE/.test(message))
      return new ComputerError(COMPUTER_ERROR.STALE_ELEMENT, '请重新选择并观察目标窗口')
    if (code === 'BUDINGX_MCP_TOOL_ERROR' && /\b(?:ELEMENT_)?POINT_COVERED\b/.test(message))
      return new ComputerError(COMPUTER_ERROR.POINT_COVERED, undefined, 'point_covered')
    if (code === 'BUDINGX_MCP_TOOL_ERROR' && /INVALID_ARGUMENTS|Unsupported key:|non-modifier key/.test(message))
      return new ComputerError(COMPUTER_ERROR.INVALID_INPUT, '请检查参数格式，重新观察后再继续')
    if (/INPUT_FOCUS_CHANGED|ELEMENT_FOCUS_UNCONFIRMED|BUDINGX_FOREGROUND_CHANGED|BUDINGX_TARGET_CHANGED|BUDINGX_COMPUTER_006|target window is no longer in front|Windows foreground lock/.test(message))
      return new ComputerError(COMPUTER_ERROR.FOCUS_CHANGED, '用 Computer observe 核对当前目标，确认焦点后再操作')
    if (/INPUT_TEXT_INCOMPLETE|INPUT_WRITE_UNCONFIRMED/.test(message))
      return new ComputerError(COMPUTER_ERROR.EFFECT_UNCONFIRMED, detail)
    if (code === 'BUDINGX_MCP_TIMEOUT' || /timed?\s*out|timeout|超时/i.test(message))
      return new ComputerError(COMPUTER_ERROR.ACTION_TIMEOUT)
    if (code === 'BUDINGX_MCP_SERVER_EXITED' || code === 'BUDINGX_MCP_CONNECT_FAILED' || code === 'BUDINGX_MCP_PROTOCOL')
      return new ComputerError(COMPUTER_ERROR.HELPER_CRASHED, detail)
    if (/COMPUTER_USE_CANCELLED/.test(message))
      return new ComputerError(COMPUTER_ERROR.ACTION_TIMEOUT, '动作已取消，请观察目标界面')
    if (code === 'BUDINGX_MCP_TOOL_ERROR') {
      if (/OCR language '[^']+' is not installed/i.test(message))
        return new ComputerError(COMPUTER_ERROR.ENGINE_ERROR, '指定 OCR 语言未安装', 'ocr_language')
      if (/No OCR language|OCR unavailable|OCR helper compile failed/i.test(message))
        return new ComputerError(COMPUTER_ERROR.ENGINE_ERROR, 'OCR 环境不可用，请尝试控件查找', 'ocr_unavailable')
      if (/OCR target|Target is unresponsive|Invalid window OCR region/i.test(message))
        return new ComputerError(COMPUTER_ERROR.ENGINE_ERROR, '无法捕获 OCR 目标，请核对窗口状态和区域', 'ocr_capture')
      if (/OCR failed|OCR reader exited/i.test(message))
        return new ComputerError(COMPUTER_ERROR.ENGINE_ERROR, '文字识别失败，请尝试控件查找', 'ocr_failed')
      return new ComputerError(COMPUTER_ERROR.ENGINE_ERROR, detail)
    }
    return new ComputerError(COMPUTER_ERROR.HELPER_CRASHED, detail)
  }

  function redactedFields(raw: unknown) {
    if (!raw || typeof raw !== 'object') return {}
    const fields = ['window', 'app', ...(mac ? ['fileName', 'contact'] : []), 'elementId', 'x', 'y', 'coordinateSpace', 'keys', 'thenKeys',
      'deltaX', 'deltaY', 'text', 'value', 'query', 'path'].filter(key => Object.hasOwn(raw, key))
    return fields.length ? { redactedFields: fields } : {}
  }

  async function verifyReadTarget(task: Task, expected: DesktopWindow) {
    const actual = await target(task)
    if (identity(actual) !== identity(expected) || surfaceChanged(task, expected, actual) || actual.title !== expected.title ||
        actual.desktopLayout !== expected.desktopLayout || !sameBounds(actual.bounds, expected.bounds))
      throw new ComputerError(COMPUTER_ERROR.STALE_ELEMENT)
    await unprotected(task, actual)
  }

  function nativeHandler(short: string, ctx: ToolContext, internal = false, batchTarget?: DesktopWindow) {
    const descriptor = descriptors.get(short)
    if (!descriptor || (ctx.allowedToolNames && !ctx.allowedToolNames.includes(publicNativeToolName(short))))
      throw new ComputerError(COMPUTER_ERROR.TARGET_DENIED, '本轮不能使用该桌面工具')
    return makeNativeTool(descriptor, true, internal, batchTarget)
  }

  function comparable(previous: VisualFrame, next: VisualFrame) {
    return previous.appHandle === next.appHandle && previous.windowId === next.windowId &&
      previous.desktopLayout === next.desktopLayout && sameBounds(previous.bounds, next.bounds)
  }

  function sameImage(previous: VisualFrame, next: VisualFrame) {
    return comparable(previous, next) && previous.digest === next.digest
  }

  function verifyClickHint(ctx: ToolContext) {
    const tree = descriptors.has('accessibility_tree') &&
      (!ctx.allowedToolNames || ctx.allowedToolNames.includes(publicNativeToolName('accessibility_tree')))
    return '不要重复点击；先核实目标状态。' + (tree ? '必要时只读查看控件树。' : '') + '证据不足时停止并说明。'
  }

  function checkVisualClick(task: Task, ctx: ToolContext, short: string, input: Record<string, unknown>,
    frame?: VisualFrame): VisualClick | undefined {
    if (!ctx.desktopEfficiency || task.native.platform === 'darwin' || platformLabel !== 'Windows' ||
        !frame || !['click','double_click'].includes(short) || !Number.isInteger(input.x) || !Number.isInteger(input.y)) return
    const point = [short, input.x, input.y, input.button ?? 'left'].join(':')
    const previous = task.unchangedClick
    const repeats = previous && previous.point === point && sameImage(previous.frame, frame) ? previous.repeats : 0
    if (repeats >= 2) {
      ctx.desktopVisual?.({ state: 'blocked', repeats })
      ctx.desktopReceipt?.({ status: 'not_dispatched' })
      throw new ComputerError(COMPUTER_ERROR.NOT_DISPATCHED,
        '同一点两次点击后画面未变。' + verifyClickHint(ctx), 'unchanged_target')
    }
    return { frame, point, repeats }
  }

  function observeClick(task: Task, ctx: ToolContext, metadata: Record<string, unknown>) {
    const click = task.pendingClick
    const next = task.nativeFrame
    task.pendingClick = undefined
    if (task.unchangedClick && (!next || !sameImage(task.unchangedClick.frame, next))) task.unchangedClick = undefined
    if (!click || !next || !comparable(click.frame, next) || task.uncertain) return
    const unchanged = sameImage(click.frame, next)
    const repeats = unchanged ? click.repeats + 1 : 0
    task.unchangedClick = unchanged ? { frame: next, point: click.point, repeats } : undefined
    const state = unchanged ? 'unchanged' : 'changed'
    metadata.frameChange = state
    if (unchanged) metadata.progressHint = '画面与点击前相同，不能据此判断成功或失败。' + verifyClickHint(ctx)
    ctx.desktopVisual?.({ state, repeats })
  }

  function defaultReadback(ctx: ToolContext, short: string, input: Record<string, unknown>): ObserveAfter {
    const visual = input.coordinateSpace === 'image' || typeof input.x === 'number' ||
      short === 'keypress' || short === 'type_text' || short === 'scroll'
    const available = ctx.vision !== false && descriptors.has('screenshot') &&
      (!ctx.allowedToolNames || ctx.allowedToolNames.includes(publicNativeToolName('screenshot')))
    return { mode: visual && available ? 'screenshot' : 'compact' }
  }

  function readbackTool(task: Task | undefined, ctx: ToolContext, options: ObserveAfter) {
    const mode = options.mode ?? 'compact'
    if (mode === 'screenshot' && ctx.vision === false)
      throw new ComputerError(COMPUTER_ERROR.CAPTURE_FAILED, '当前模型不支持截图')
    return mode === 'screenshot' ? 'screenshot' : mode === 'compact' &&
      descriptors.has('accessibility_tree') && task?.native.platform !== 'darwin' && platformLabel !== 'macOS'
      ? 'accessibility_tree' : 'snapshot'
  }

  function observationInput(task: Task, short: string, options: ObserveAfter) {
    const input: Record<string, unknown> = {}
    if (short === 'snapshot') input.includeScreenshot = false
    if (short !== 'screenshot' && task.native.platform !== 'darwin') input.maxNodes = options.maxNodes ?? 250
    if (short === 'accessibility_tree') input.showDiff = true
    return input
  }

  async function readback(task: Task, ctx: ToolContext, options: ObserveAfter, preflight = false, batchTarget?: DesktopWindow) {
    const mode = options.mode ?? 'compact'
    const short = readbackTool(task, ctx, options)
    const input = observationInput(task, short, options)
    const started = performance.now()
    if (!preflight) task.counters.observeAfterCalls++
    try {
      const previous = mode === 'compact' ? task.observation.snapshot() : undefined
      const result = await nativeHandler(short, ctx, true, batchTarget).execute(input, ctx)
      if (!preflight && !task.observation.incomplete) task.counters.readbacks++
      if (previous && (previous.size || task.observation.size)) return task.observation.compactSince(previous)
      return result
    } finally {
      task.counters.phaseMs[preflight ? 'observation' : 'readback'] += performance.now() - started
    }
  }

  async function afterAction(task: Task, ctx: ToolContext, result: ToolResult, options: ObserveAfter,
    activation: boolean, before: DesktopWindow | undefined,
    failed: (reason: NonNullable<DesktopEfficiencyResult['readbackFailure']>) => void): Promise<ToolResult> {
    const receipt = typeof result === 'string' ? result : result.text
    const mode = options.mode ?? 'compact'
    const transition = task.verifiedTransition && task.verifiedTransition === task.selected && !task.uncertain
      ? task.verifiedTransition : undefined
    const hint = '回读不完整。先重新观察已授权的正确窗口，核对原动作是否生效，不要重放。'
    const verifyUnknown = before && task.uncertain && task.selected && identity(before) === identity(task.selected) &&
      task.selected.foreground && sameBounds(before.bounds, task.selected.bounds) && before.desktopLayout === task.selected.desktopLayout
    if (!task.selected || !transition && (before && identity(before) !== identity(task.selected) ||
        !verifyUnknown && (task.uncertain || task.needsObservation && !activation))) {
      failed(!task.selected || before && (identity(before) !== identity(task.selected) ||
        !sameBounds(before.bounds, task.selected.bounds) || before.desktopLayout !== task.selected.desktopLayout)
        ? 'target_changed' : 'observation_required')
      return JSON.stringify({ receipt, readback: { mode, error: 'observation_required', hint } })
    }
    try {
      const observed = await readback(task, ctx, options, false, transition ?? before)
      const observation = typeof observed === 'string' ? observed : observed.text
      if (task.observation.incomplete) failed('incomplete_observation')
      const confirmed = activation && task.native.platform !== 'darwin' && !task.observation.incomplete
      const text = JSON.stringify({ receipt: confirmed ? '已确认前台目标，请直接核对随附观察。' : receipt,
        observation, readback: { mode, generation: task.observation.generation,
        ...(task.observation.incomplete ? { error: 'incomplete_observation', hint } : {}),
        ...(transition && !task.observation.incomplete ? { windowChanged: true } : {}) } })
      return typeof observed === 'string' ? text : { text, images: observed.images }
    } catch (error) {
      invalidateObservation(task)
      const code = error instanceof ComputerError ? error.code : 'readback_failed'
      failed(code === COMPUTER_ERROR.FOCUS_CHANGED || code === COMPUTER_ERROR.STALE_ELEMENT ? 'target_changed'
        : code === COMPUTER_ERROR.TARGET_DENIED || code === COMPUTER_ERROR.APP_NOT_AUTHORIZED ? 'target_denied'
        : code === COMPUTER_ERROR.CAPTURE_FAILED ? 'capture_failed' : 'readback_failed')
      return JSON.stringify({ receipt, readback: { mode, error: code, hint } })
    }
  }

  async function batch(task: Task, ctx: ToolContext, raw: unknown, programMode: boolean, observeAfter: unknown): Promise<ToolResult> {
    const finalCheck = normalizeObserveAfter(observeAfter)
    const steps = normalizeBatchSteps(raw, task.batchLimit)
    const malformed = Array.isArray(raw)
      ? raw.findIndex(step => Object.keys(step).some(key => key !== 'tool' && key !== 'input')) : -1
    if (malformed !== -1) throw new ComputerError(COMPUTER_ERROR.INVALID_INPUT,
      '第 ' + (malformed + 1) + ' 步只接受 tool 和 input。observeAfter 请放在顶层或动作的 input 内。', 'program_shape', malformed)
    if (!task.selected || task.needsObservation || task.uncertain || !task.observedBounds || task.observation.incomplete)
      throw new ComputerError(COMPUTER_ERROR.STALE_ELEMENT, '请先观察当前窗口')
    const selected = task.selected
    if (programMode) {
      if (task.native.platform === 'darwin' || platformLabel !== 'Windows') throw new ComputerError(COMPUTER_ERROR.UNSUPPORTED)
      validateProgram(steps, task.mode === 'auto')
      if (!task.program || task.program.target !== identity(selected)) task.program = new CuaProgram(identity(selected), selected.hwnd)
    }
    const program = programMode ? task.program : undefined
    const previousReadbacks = task.counters.readbacks
    const previousSteps = task.counters.batchSteps
    let readbackMode: ObserveAfter['mode']
    let automaticReadback = false
    const report = (outcome: 'completed' | 'stopped', stoppedReason?: string, stoppedIndex?: number) => ctx.desktopEfficiencyResult?.({
      mode: program ? 'run' : 'batch', steps: task.counters.batchSteps - previousSteps,
      readbacks: task.counters.readbacks - previousReadbacks, outcome, readbackMode, automaticReadback, stoppedReason, stoppedIndex
    })
    const batchStart = task.observation.snapshot()
    const prepared = steps.map(({ tool, input }, index) => {
      const short = nativeToolShortName(tool)!
      const handler = nativeHandler(short, ctx, false, selected)
      const args = record(input)
      if (ctx.desktopGoal && ['click','double_click','invoke'].includes(short) &&
          isSubmitControl(ctx.desktopGoal, task.observation, args.elementId))
        return invalid('最终提交必须在核对目标后单步执行，不能放进 run 或 batch。')
      const last = index === steps.length - 1
      const read = nativeReads.has(short)
      if (read && 'observeAfter' in args) return invalid('观察操作不能指定 observeAfter')
      if (last && read && finalCheck) {
        const expected = readbackTool(task, ctx, finalCheck)
        nativeHandler(expected, ctx, true, selected)
        if (short !== expected || expected === 'accessibility_tree' && args.showDiff === false ||
            finalCheck.maxNodes !== undefined && args.maxNodes !== undefined && args.maxNodes !== finalCheck.maxNodes)
          throw new ComputerError(COMPUTER_ERROR.INVALID_INPUT,
            '末步观察与 observeAfter 不一致。请只指定一种回读，本批未执行。', 'invalid_read_option', index)
        if (expected === 'accessibility_tree') args.showDiff = true
        if (expected !== 'screenshot' && finalCheck.maxNodes !== undefined) args.maxNodes = finalCheck.maxNodes
      }
      const automatic = last && !!program && !read && !!ctx.desktopEfficiency &&
        observeAfter === undefined && args.observeAfter === undefined
      const options = last && observeAfter !== undefined ? finalCheck :
        automatic ? defaultReadback(ctx, short, args) : normalizeObserveAfter(args.observeAfter)
      const finalRead = index === steps.length - 2 && inspectStep(steps[index + 1])
      const inspect = !read && (last ? (observeAfter ?? args.observeAfter) !== false
        : !finalRead && (!program || short === 'set_value'))
      delete args.observeAfter
      if (!read) {
        if (!task.observation.permitsFoundTarget(args)) throw new ComputerError(COMPUTER_ERROR.STALE_ELEMENT)
        if (program && short === 'type_text' && index > 0) nativeHandler('element_info', ctx, true, selected)
        if (!program && (task.native.platform === 'darwin' || typeof args.elementId !== 'string' ||
            !/^uia:rt:-?\d+(?:--?\d+)+$/.test(args.elementId)))
          return invalid('批量写入需要 Windows 最新观察中的稳定控件 ID；其他操作请单步执行')
        if (program && typeof args.elementId === 'string' && !batchStart.has(args.elementId))
          throw new ComputerError(COMPUTER_ERROR.STALE_ELEMENT)
      }
      if (inspect) nativeHandler(readbackTool(task, ctx, options ?? {}), ctx, true, selected)
      scopedInput(short, args, selected.bounds, ctx.vision, task.nativeFrame)
      if (task.pendingInputs.size) checkInput(task, ctx, selected, short, args, steps[index - 1]?.input)
      return { tool, short, handler, args, options, inspect, automatic }
    })
    task.counters.batchCalls++
    if (programMode) task.counters.runCalls++
    const results: { tool: string; ok: boolean; verification?: string; error?: string }[] = []
    const callId = ctx.callId ?? randomUUID()
    let observation: ToolResult | undefined
    let transitionReceipt: string | undefined
    let compact = false
    for (const [index, step] of prepared.entries()) {
      const { tool, short, handler, args } = step
      let verification: string | undefined
      const fail = (reason: string) => {
        report('stopped', reason, index)
        task.counters.stoppedReason = reason
        task.counters.outcome = 'stopped'
        results.push({ tool, ok: false, verification, error: reason })
        return JSON.stringify({ ok: false, completed: index, skipped: steps.length - index - 1,
          stoppedReason: reason, stoppedIndex: index, results,
          hint: '批次已停止。先核对已派发动作和当前窗口，再单步处理未完成项，不要重放已派发的动作。' })
      }
      try {
        live(task)
        if (task.mode === 'auto' && (!autoBackgroundAllowsTool(short) || !nativeReads.has(short) &&
            (task.native.platform === 'darwin' || task.selected.foreground))) return fail('requires_foreground')
        if (!program && !nativeReads.has(short) && (typeof args.elementId !== 'string' ||
            !['set_value', 'invoke', 'click', 'double_click', 'focus'].includes(short) ||
            args.attachmentConfirmation !== undefined || args.expectDownload !== undefined)) return fail('requires_single_action')
        if (task.steps >= DESKTOP_TURN_STEPS) return fail(COMPUTER_ERROR.LIMIT_EXCEEDED)
        const current = await target(task, false)
        if (identity(current) !== identity(selected) || current.foreground !== selected.foreground ||
            current.minimized || !sameBounds(selected.bounds, current.bounds) || task.needsObservation ||
            surfaceChanged(task, selected, current) || task.uncertain) return fail('stale_target')
        if (typeof args.elementId === 'string') {
          const element = task.observation.element(args.elementId)
          if (!element || element.isEnabled === false || element.isOffscreen) return fail('stale_element')
        }
        const stepCtx = { ...ctx, callId: callId + ':batch:' + index }
        if (!step.inspect && (short === 'type_text' || short === 'set_value')) stepCtx.desktopEfficiency = false
        if (program && short === 'type_text' && index > 0) {
          const click = prepared[index - 1].args
          const probe = await nativeHandler('element_info', ctx, true, selected).execute(click, stepCtx)
          const { element } = JSON.parse(typeof probe === 'string' ? probe : probe.text)
          if (element?.hasKeyboardFocus !== true || element.isEnabled !== true || element.isOffscreen ||
              !['Edit', 'Document'].includes(element.controlType) || element.isPassword ||
              click.elementId !== undefined && element.id !== click.elementId)
            return fail('focus_unconfirmed')
        }
        task.counters.batchSteps++
        const result = program && !nativeReads.has(short)
          ? await program.execute({ tool, input: args }, task.observation.generation, () => task.observation.snapshot().values(),
            (operation, input) => {
              if (operation !== short) throw new ComputerError(COMPUTER_ERROR.INVALID_INPUT)
              return handler.execute(input, stepCtx)
            })
          : await handler.execute(args, stepCtx)
        const transition = index === prepared.length - 1 && step.inspect && !task.uncertain &&
          task.verifiedTransition === task.selected ? task.verifiedTransition : undefined
        if (!nativeReads.has(short)) {
          const receipt = JSON.parse(typeof result === 'string' ? result : result.text)
          verification = receipt.verification
          if (transition) transitionReceipt = typeof result === 'string' ? result : result.text
          if (receipt.geometryChanged || !transition && (receipt.focusChanged || receipt.observationRequired)) return fail('target_changed')
        }
        if (task.uncertain) return fail(verification === 'unknown' ? 'unknown' : 'unconfirmed')
        if (!transition && (task.needsObservation || !task.selected || identity(task.selected) !== identity(selected))) return fail('target_changed')
        try {
          automaticReadback = step.automatic
          if (step.inspect) readbackMode = step.options?.mode ?? 'compact'
          else if (nativeReads.has(short)) readbackMode = short === 'screenshot' ? 'screenshot' : 'full'
          observation = step.inspect ? await readback(task, stepCtx, step.options ?? {}, false, transition ?? selected)
            : nativeReads.has(short) ? result : undefined
          compact = !transition && step.inspect && readbackMode === 'compact'
        } catch {
          invalidateObservation(task)
          return fail('readback_failed')
        }
        if (task.observation.incomplete) return fail('incomplete_observation')
        if (task.needsObservation || task.uncertain) return fail('observation_required')
        results.push({ tool, ok: true, verification })
      } catch (error) {
        return fail(error instanceof ComputerError ? error.code : 'step_failed')
      }
    }
    report('completed')
    const text = JSON.stringify({ ok: true, completed: results.length, skipped: 0, results,
      ...(transitionReceipt ? { receipt: transitionReceipt, readback: { mode: readbackMode, windowChanged: true } } : {}),
      generation: task.observation.generation, observation: compact && task.observation.size ? task.observation.compactSince(batchStart)
        : typeof observation === 'string' ? observation : observation?.text })
    return typeof observation === 'object' && observation.images ? { text, images: observation.images } : text
  }

  function validateBatchTarget(task: Task, expected: DesktopWindow, current: DesktopWindow) {
    if (identity(current) !== identity(expected) || current.foreground !== expected.foreground ||
        current.minimized || current.desktopLayout !== expected.desktopLayout || current.title !== expected.title ||
        !sameBounds(expected.bounds, current.bounds) || surfaceChanged(task, expected, current))
      throw new ComputerError(COMPUTER_ERROR.STALE_ELEMENT)
  }

  async function confirmForeground(task: Task, window: DesktopWindow, action: string, ctx: ToolContext) {
    if (task.uncertain || task.needsObservation && action !== 'activate')
      throw new ComputerError(COMPUTER_ERROR.STALE_ELEMENT)
    const started = performance.now()
    const decision = await options.confirmForeground?.({
      app: cleanDisplayText(window.app), title: cleanDisplayText(window.title).slice(0, 120), action
    }, ctx)
    task.counters.phaseMs.wait += performance.now() - started
    live(task)
    if (decision !== 'allow-once') {
      if (decision !== 'skip-step') {
        await close(task.owner, task.turn)
        options.onStop?.(task.owner)
      }
      throw new ComputerError(COMPUTER_ERROR.NOT_DISPATCHED, '未获本次前台操作许可')
    }
    const current = await target(task, false)
    if (current.foreground || current.desktopLayout !== window.desktopLayout ||
        !sameBounds(current.bounds, window.bounds) || surfaceChanged(task, window, current) || current.title !== window.title)
      throw new ComputerError(COMPUTER_ERROR.STALE_ELEMENT)
  }

  function makeNativeTool(descriptor: WindowsMcpToolDescriptor, pinnedObservation = false, internal = false,
    batchTarget?: DesktopWindow): ToolHandler {
    const name = descriptor.name
    const selectFile = name === 'BudingxSelectAttachment'
    const short = selectFile ? 'select_attachment' : nativeToolShortName(name)!
    const publicName = publicNativeToolName(short)
    const read = nativeReads.has(short)
    const windowsKeys = short === 'keypress' && name.startsWith(WINCU_PREFIX)
    const parameters = visibleSchema(descriptor.inputSchema, short, platformLabel)
    if (!read) parameters.properties.observeAfter = observeAfterSchema
    if (short === 'accessibility_tree') parameters.properties.showDiff = { type: 'boolean', description: '仅返回相对上一次同窗观察的变化；首次或不可比较时为全量。' }
    return {
      name: publicName, summary: desktopSummary(short, name.startsWith(WINCU_PREFIX), platformLabel),
      parameters,
      coordinatorOnly: true, desktopTool: true,
      capability: () => 'execute', describe: () => publicName, redactInput: redactedFields,
      target: () => active?.selected ? { kind: 'file', path: active.selected.path } : { kind: 'none' },
      async execute(raw, ctx) {
        ctx.traceToolInput?.(publicName, raw)
        const task = await begin(ctx, internal)
        if (task.mode === 'dry-run' && !read) throw new ComputerError(COMPUTER_ERROR.NOT_DISPATCHED)
        if (!read && task.submission) {
          ctx.desktopProgress?.(task.submission.state)
          ctx.desktopReceipt?.({ status: 'not_dispatched' })
          throw new ComputerError(COMPUTER_ERROR.NOT_DISPATCHED,
            '已尝试最终提交。只允许观察核验，禁止再次输入或提交。', 'submission_locked')
        }
        if (short === 'activate_window') {
          if (Object.keys(record(raw)).length) return invalid('激活目标由授权选择决定，无需其他参数')
          return activate(task, ctx)
        }
        ctx.desktopStage?.('validation')
        const args = record(raw)
        if ('submit' in args && (!ctx.desktopGoal || typeof args.submit !== 'boolean' || batchTarget ||
            !name.startsWith(WINCU_PREFIX) || task.native.platform === 'darwin' ||
            !['click','invoke','keypress'].includes(short) || args.thenKeys !== undefined))
          return invalid('submit 仅用于本轮明确要求的最终单步提交，不可用于观察、组合键序列或批次。')
        const markedSubmit = args.submit === true
        delete args.submit
        if ('observeAfter' in args || 'showDiff' in args && (short !== 'accessibility_tree' || typeof args.showDiff !== 'boolean'))
          return invalid('观察参数不适用于该操作')
        const diff = args.showDiff === true
        delete args.showDiff
        if (platformLabel === 'macOS' && !selectFile && descriptor.inputSchema)
          validateMacArguments(short, args, parameters)
        const expectDownload = args.expectDownload === true
        const attachmentConfirmation = args.attachmentConfirmation
        delete args.attachmentConfirmation
        if (['click', 'double_click', 'keypress', 'invoke'].includes(short)) delete args.expectDownload
        // macOS window waits poll metadata for this exact process generation.
        // Never activate, capture, or implicitly select a different window.
        const windowWait = task.native.platform === 'darwin' && short === 'wait_for' &&
          (args.condition ?? 'window') === 'window'
        if (windowWait && !task.selected) throw new ComputerError(COMPUTER_ERROR.NO_WINDOW)
        ctx.desktopStage?.('window_check')
        const passive = task.mode !== 'normal' || task.counters.mode === 'quick'
        let window = passive ? await target(task, false) : observesWindow.has(short) && !pinnedObservation
          ? await observationTarget(task, false) : await target(task, !windowWait)
        if (batchTarget) validateBatchTarget(task, batchTarget, window)
        if (passive && window.minimized) throw new ComputerError(COMPUTER_ERROR.FOCUS_CHANGED)
        const edit = checkInput(task, ctx, window, short, args)
        const focusedEdit = edit && edit.target && edit.target === task.observation.focusedId ? edit : undefined
        const backgroundValue = task.mode === 'auto' && !window.foreground && short === 'set_value' &&
          name.startsWith(WINCU_PREFIX) && typeof args.elementId === 'string' && !!task.observation.element(args.elementId)
        if (!read && task.mode === 'auto' && !window.foreground && !backgroundValue) {
          scopedInput(short, args, window.bounds, ctx.vision, task.nativeFrame)
          await confirmForeground(task, window, short, ctx)
          if (task.steps + 1 >= DESKTOP_TURN_STEPS) throw new ComputerError(COMPUTER_ERROR.LIMIT_EXCEEDED)
          await activate(task, { ...ctx, callId: (ctx.callId ?? randomUUID()) + ':foreground' }, false, true)
          await readback(task, ctx, { mode: 'full' }, true)
          const current = await target(task)
          if (!sameBounds(window.bounds, current.bounds) || surfaceChanged(task, window, current) ||
              current.desktopLayout !== window.desktopLayout || current.title !== window.title ||
              typeof args.elementId === 'string' && !task.observation.element(args.elementId))
            throw new ComputerError(COMPUTER_ERROR.STALE_ELEMENT)
          window = current
        }
        const background = passive && !window.foreground && (read || backgroundValue)
        if (!read && (!task.observation.permitsFoundTarget(args) ||
            typeof args.elementId === 'string' && task.observation.expired(args.elementId)))
          throw new ComputerError(COMPUTER_ERROR.STALE_ELEMENT)
        ctx.desktopWindow?.(window)
        const quarantine = !read && task.native.platform === 'darwin' ? task.uncertainSheets.get(processKey(window)) : undefined
        const folder = short === 'keypress' && window.filePicker && !attachmentConfirmation &&
          args.thenKeys === undefined && folderShortcut(args.keys)
        if (short === 'keypress' && window.filePicker && task.native.platform === 'darwin')
          ctx.desktopEvidence?.({ pickerAction: folder ? 'go_to_folder' : args.thenKeys ? 'sequence' : 'other_key' })
        if (folder) args.keys = ['cmd','shift','g']
        // A fresh, explicit observation of the same picker can authorize a
        // different operation. A recovery image alone never clears quarantine.
        if (quarantine && !(quarantine.refreshed && quarantine.picker === pickerKey(window) &&
            window.filePicker && (folder || selectFile) && ctx.verifyAttachment))
          throw new ComputerError(COMPUTER_ERROR.NOT_DISPATCHED, quarantine.hint, 'sheet_unconfirmed')
        const frame = !task.needsObservation && task.observedBounds && sameBounds(task.observedBounds, window.bounds)
          ? task.nativeFrame : undefined
        const retainControls = short === 'screenshot' && name.startsWith(WINCU_PREFIX) &&
          !task.needsObservation && !task.uncertain && task.observedBounds && sameBounds(task.observedBounds, window.bounds) &&
          task.observedLayout === window.desktopLayout
        ctx.desktopStage?.('validation')
        const input = scopedInput(short, args, window.bounds, ctx.vision, frame)
        if (backgroundValue) input.fallbackType = false
        if (diff) {
          task.counters.diffRequests++
          if (name.startsWith(WINCU_PREFIX)) input.treeDeltaBase = task.observation.base(window, input)
        }
        const windowsFind = short === 'find' && name.startsWith(WINCU_PREFIX)
        if (windowsFind && typeof input.includeScreenshot === 'boolean') {
          delete input.includeScreenshot
          ctx.desktopRecovery?.('find_without_screenshot')
        }
        if (windowsKeys) normalizeWindowsKeys(input)
        if (short === 'move_window') {
          const screens = await task.native.displays?.()
          const x = Number(input.x), y = Number(input.y)
          if (!screens?.some(({ bounds }) => x >= bounds.left && x < bounds.left + bounds.width &&
              y >= bounds.top && y < bounds.top + bounds.height))
            throw new ComputerError(COMPUTER_ERROR.TARGET_DENIED, '窗口目标位置必须在显示器内')
        }
        ctx.desktopStage?.('window_check')
        if (!read && (task.needsObservation || !task.observedBounds || !sameBounds(task.observedBounds, window.bounds)))
          throw new ComputerError(COMPUTER_ERROR.STALE_ELEMENT, '请先观察当前窗口')
        if (observesWindow.has(short)) task.needsObservation = true
        await prepare(task.signal)
        live(task)
        if (!internal) task.steps++
        // A failed scroll invalidates the frame, but cannot submit a dialog.
        const macSheet = task.native.platform === 'darwin' && window.windowRole === 'sheet' &&
          short !== 'scroll' && short !== 'move'
        const state = read ? 'observing' : 'acting'
        const showOverlay = () => task.overlay.show({ hwnd: window.hwnd, bounds: window.bounds,
          app: cleanDisplayText(window.app), state: task.uncertain && !quarantine ? 'paused' : state })
        await showOverlay()
        const before = await target(task, !windowWait && !background)
        if (batchTarget) validateBatchTarget(task, batchTarget, before)
        if (background && (before.foreground || before.minimized) || window.desktopLayout !== before.desktopLayout ||
            !read && task.observedLayout !== before.desktopLayout)
          throw new ComputerError(COMPUTER_ERROR.STALE_ELEMENT)
        if (short === 'type_text' && window.focusedSearch && !before.focusedSearch)
          throw new ComputerError(COMPUTER_ERROR.STALE_ELEMENT, '搜索框焦点已变化，请重新观察')
        if (!sameBounds(window.bounds, before.bounds) || surfaceChanged(task, window, before))
          throw new ComputerError(COMPUTER_ERROR.STALE_ELEMENT)
        ctx.desktopWindow?.(before)
        ctx.desktopStage?.('protection')
        if (!windowWait) await unprotected(task, before)
        live(task)
        const visualClick = !read && !attachmentConfirmation && !expectDownload
          ? checkVisualClick(task, ctx, short, input, frame) : undefined
        const goal = ctx.desktopGoal
        const control = typeof input.elementId === 'string' ? task.observation.element(input.elementId) : undefined
        if (markedSubmit && goal === 'send' && (before.filePicker ||
            short !== 'keypress' && control?.name?.trim() && !isSubmitControl(goal, task.observation, input.elementId))) {
          return invalid('该操作位于选文件窗口或目标控件并非发送按钮。请检查目标后再操作。')
        }
        const submitting = goal && name.startsWith(WINCU_PREFIX) && !read && before.foreground && (
          markedSubmit || !!attachmentConfirmation ||
          ['click','invoke','double_click'].includes(short) && isSubmitControl(goal, task.observation, input.elementId) ||
          short === 'keypress' && submitShortcut(goal, input.keys))
        if (submitting && (batchTarget || short === 'double_click' || input.thenKeys !== undefined))
          return invalid('提交只能使用一个独立动作，不允许批次、双击或连续按键。')
        ctx.emit?.({ type: 'computer_activity', turnId: task.turn, app: cleanDisplayText(window.app), action: name,
          state, step: task.steps, elapsedMs: 0 })
        const key = ctx.callId ?? randomUUID()
        live(task)
        let attachmentNavigation = false
        let selectionPath: string | undefined
        let selectionBytes: number | undefined
        if (selectFile || ['type_text', 'set_value', 'keypress', 'click', 'double_click', 'invoke'].includes(short)) {
          const decision = await ctx.verifyAttachment?.(short, input, before, attachmentConfirmation,
            async contact => {
              const verified = await verifyRecipient(task, ctx, before, contact)
              if (!verified) return false
              // Nested OCR/AX reads leave the native overlay in observing mode.
              // Restore the outer operation before reserving the single send.
              live(task)
              await showOverlay()
              live(task)
              return true
            }).catch(error => {
            if (error instanceof ComputerError && (error.code === COMPUTER_ERROR.STOPPED ||
                error.diagnosticReason === 'overlay_not_ready')) throw error
            if (error instanceof Error && 'code' in error && error.code === 'BROWSER_ATTACHMENT_UNVERIFIED')
              throw new ComputerError(COMPUTER_ERROR.NOT_DISPATCHED, error.message,
                task.native.platform === 'darwin' ? 'attachment_unverified' : undefined)
            throw new ComputerError(COMPUTER_ERROR.NOT_DISPATCHED, '请用本次下载的完整路径选文件，返回文件传输助手后重新截图核对并传 attachmentConfirmation。结果未知禁止重发。')
          })
          attachmentNavigation = decision?.attachmentNavigation === true
          if (selectFile) {
            if (decision?.openEntry) {
              ctx.desktopReceipt?.({ status: 'not_dispatched' })
              return JSON.stringify({ ok: false, fileSelected: false, picker: pickerFacts(before), ...openFileEntry })
            }
            selectionPath = decision?.selectionPath
            selectionBytes = decision?.bytes
          }
          if ((selectFile && !selectionPath) || (quarantine && !attachmentNavigation))
            throw new ComputerError(COMPUTER_ERROR.NOT_DISPATCHED, '请先准备文件并重新观察已确认的文件面板。')
          live(task)
        }
        task.journal.write(task.steps, name, 'pending', { key: actionKey(key) })
        if (!read) {
          startWrite(task, name, key)
          task.pendingClick = task.unchangedClick = undefined
        }
        try {
          const dispatch = performance.now()
          if (short === 'type_text') ctx.desktopCheck?.('submitted')
          ctx.desktopStage?.('engine')
          const invoke = async () => {
            live(task)
            if (selectFile) ctx.desktopEvidence?.({ pickerAction: 'native_selection' })
            const started = performance.now()
            if (submitting && goal)
              task.submission = reserveSubmission(goal, submissionWindow(before), task.observation, task.controlsCurrent === true)
            if (!read) task.controlsCurrent = false
            if (!read) task.observation.focusedId = undefined
            if (edit) task.pendingInputs.add(edit)
            return peer!.callTool(name, { ...input, ...(selectionPath ? {path: selectionPath} : {}), _budingx_target: {
              ...before, ...(backgroundValue ? { backgroundValue: true } : {}),
              ...(attachmentNavigation ? { attachmentNavigation: true } : {}), configPath: computerConfigPath(options.home), parentPid: process.pid } }, task.signal).catch(error => {
              if (!read && !task.signal.aborted && error instanceof ComputerError &&
                  (error.code === COMPUTER_ERROR.NOT_DISPATCHED || (task.native.platform === 'darwin' &&
                    (short === 'keypress' || short === 'type_text' || short === 'click') &&
                    (error.code === COMPUTER_ERROR.INVALID_INPUT || error.code === COMPUTER_ERROR.FOCUS_CHANGED)))) {
                if (edit) task.pendingInputs.delete(edit)
                ctx.attachmentNotDispatched?.()
              }
              throw error
            }).finally(() => {
              if (attachmentConfirmation) ctx.desktopTiming?.('attachmentDispatch', performance.now() - started)
            })
          }
          let languageFallback = false
          let download: object | undefined
          const dispatchInput = async () => {
            if (!options.watchDesktopDownload || !['click', 'double_click', 'keypress', 'invoke'].includes(short))
              return invoke()
            const watched = await options.watchDesktopDownload(window.pid, ctx, async () => {
              live(task)
              return invoke()
            }, expectDownload, window.app)
            download = watched.download
            return watched.result
          }
          const rawResult = await dispatchInput().catch(async error => {
            if (short !== 'ocr' || !name.startsWith(WINCU_PREFIX) || !input.language ||
                mapNativeError(error).diagnosticReason !== 'ocr_language') throw error
            await verifyReadTarget(task, window)
            delete input.language
            languageFallback = true
            ctx.desktopRecovery?.('ocr_default_language')
            return invoke()
          })
          ctx.desktopStage?.('postcheck')
          if (short === 'type_text') ctx.desktopCheck?.('receipt')
          if (read) task.counters.readCalls++
          else task.counters.writeCalls++
          if (!internal) task.counters.phaseMs[read ? 'observation' : 'dispatch'] += performance.now() - dispatch
          if (short === 'snapshot') ctx.desktopTiming?.('snapshotEngine', performance.now() - dispatch)
          live(task)
          let result = windowsMcpResult(rawResult)
          const data = !read || short === 'wait_for' ? JSON.parse(typeof result === 'string' ? result : result.text) : undefined
          if (task.native.platform === 'darwin' && ctx.desktopEvidence) {
            if (data) ctx.desktopEvidence(data)
            else if (['snapshot','accessibility_tree','find'].includes(short))
              ctx.desktopEvidence(JSON.parse(typeof result === 'string' ? result : result.text))
          }
          let receipt: Record<string, unknown> | undefined
          let verification: 'observed' | 'sent' | 'unconfirmed' | 'unknown' | undefined
          let unconfirmed = false
          if (!read) {
            if (data.ok !== true) throw new ComputerError(COMPUTER_ERROR.TARGET_DENIED, '引擎报告动作未完成')
            if (data.action && data.action !== short)
              throw new ComputerError(COMPUTER_ERROR.HELPER_CRASHED, '引擎返回了不匹配的动作')
            const observed = data.verification === 'observed' || data.verified === true
            unconfirmed = backgroundValue && !observed || data.verification === 'unconfirmed' ||
              data.verification === 'unknown' || data.verified === false ||
              data.moved === false || data.posted === false || data.activated === false ||
              (short === 'keypress' && Array.isArray(input.thenKeys) && input.thenKeys.length > 0 &&
                data.chordsSent !== input.thenKeys.length + 1)
            if (unconfirmed && macSheet) task.uncertainSheets.set(processKey(window), {
              picker: short === 'click' && window.filePicker ? pickerKey(window) : undefined, refreshed: false
            })
            verification = data.verification === 'unknown' ? 'unknown' : unconfirmed ? 'unconfirmed' : observed ? 'observed' : 'sent'
            if (submitting && task.submission) {
              task.submission.state = unconfirmed ? 'unknown' : 'attempted'
              ctx.desktopProgress?.(task.submission.state)
            } else if (goal && !unconfirmed && window.ownerHwnd &&
                ['click','double_click','invoke'].includes(short)) ctx.desktopProgress?.('selected')
            if (edit && !unconfirmed) task.pendingInputs.delete(edit)
            if (selectFile) {
              if (data.fileSelected !== true || unconfirmed || (!observed && data.verification !== 'sent'))
                throw new ComputerError(COMPUTER_ERROR.EFFECT_UNCONFIRMED)
              if ((data.selectedPath !== undefined && data.selectedPath !== selectionPath) ||
                  (data.selectedName !== undefined && data.selectedName !== basename(selectionPath!)) ||
                  (data.bytes !== undefined && data.bytes !== selectionBytes)) {
                ctx.attachmentSelected!('mismatch')
                throw new ComputerError(COMPUTER_ERROR.EFFECT_UNCONFIRMED, '文件选择回执与核验文件不符，停止提交。')
              }
              ctx.attachmentSelected!()
              data.selectedName = basename(selectionPath!)
              data.selectedPath = selectionPath
              data.bytes = selectionBytes
              data.nextAction = 'computer_screenshot'
              data.status = '原生文件面板已核验选中项。用 computer_screenshot 回读原窗口，核对文件名及处理状态，不要重复选择。'
            }
            if (quarantine && attachmentNavigation && !unconfirmed) task.uncertainSheets.delete(processKey(window))
            if (short === 'type_text') ctx.desktopCheck?.(verification === 'observed' ? 'local-match' : ctx.vision === false ? 'no-vision' : 'no-evidence')
            if (short === 'type_text' && verification !== 'observed') ctx.desktopCheck?.('recheck')
            // A control may echo its current contents. Keep input receipts minimal.
            receipt = short === 'type_text' || short === 'set_value'
              ? { ok: true, action: short,
                  ...(task.native.platform === 'darwin' && data.receipt ? { receipt: data.receipt } : {}),
                  length: typeof input.text === 'string' ? input.text.length : typeof input.value === 'string' ? input.value.length : undefined,
                  verification,
                  status: verification === 'observed' ? '已核验输入，继续观察目标界面，不要重复输入'
                    : unconfirmed ? '输入结果未确认，请核对目标内容，不要重复输入'
                    : '已派发，请观察目标界面核对结果，不要重复输入' }
              : { ...data, verification, ...(download ? { download } : {}) }
          }
          const transitionReceipt = async (windows: DesktopWindow[]) => {
            // The input has a receipt. A failed refresh must never cause a second dispatch.
            const recovered = await recoverForeground(task, window, windows).catch(() => undefined)
            live(task)
            if (!recovered) return
            task.uncertain = unconfirmed
            if (platformLabel === 'Windows' && task.native.platform !== 'darwin' && task.mode === 'normal') task.verifiedTransition = recovered
            const returned = goal && !submitting && !unconfirmed && window.ownerHwnd === recovered.hwnd &&
              ['click','double_click','invoke','keypress'].includes(short)
            if (returned) ctx.desktopProgress?.('prepared')
            task.journal.write(task.steps, name, 'observed')
            finishWrite(task)
            ctx.desktopReceipt?.({ status: verification!, windowChanged: true })
            return JSON.stringify({ ...receipt, focusChanged: true, observationRequired: true,
              status: returned ? '已从关联窗口返回。选择或打开文件不等于最终提交。核对编辑区、目标和新记录，未核实不得声称成功，不要重放。'
                : '已切换到核实归属的前台窗口，请先核对随附的新观察；未附观察时用 Computer observe，不要重复上一步' })
          }
          if (short === 'close_window' && data.posted === true && data.closed === true) {
            if (window.ownerHwnd) {
              const transition = await transitionReceipt(await settledWindows(task).catch(() => []))
              if (transition) return transition
            }
            task.uncertain = false
            ctx.desktopReceipt?.({ status: verification!, windowChanged: true })
            return windowTransition(task, name, true, receipt)
          }
          let after: DesktopWindow
          try {
            after = await target(task, false)
          } catch (error) {
            if (read || !(error instanceof ComputerError)) throw error
            // The action already returned a receipt; a changed target is a
            // next-step selection problem, not a failed previous action.
            if (window.ownerHwnd) {
              const windows = await discover(task, false).catch(() => [])
              if (!windows.some(candidate => candidate.hwnd === window.hwnd)) {
                const transition = await transitionReceipt(windows)
                if (transition) return transition
              }
            }
            task.needsObservation = true
            task.uncertain = unconfirmed
            live(task)
            finishWrite(task)
            ctx.desktopReceipt?.({ status: verification!, windowChanged: true })
            return JSON.stringify({ ...receipt!, ok: true, selectionRequired: true, focusChanged: true,
              status: '动作已派发；目标窗口已变化，下一步请重新选择并观察' })
          }
          if (background && (after.foreground || after.minimized)) throw new ComputerError(COMPUTER_ERROR.FOCUS_CHANGED)
          if (batchTarget && read) validateBatchTarget(task, batchTarget, after)
          if (!windowWait && !background && (!after.foreground || after.minimized)) {
            if (read) throw new ComputerError(COMPUTER_ERROR.FOCUS_CHANGED)
            const siblings = await discover(task, false)
            live(task)
            const transition = await transitionReceipt(siblings)
            if (transition) return transition
            if (siblings.some(w => w.foreground && w.hwnd !== window.hwnd && w.pid === window.pid &&
                w.processStartedAt === window.processStartedAt && pathKey(w.path) === pathKey(window.path) &&
                !protectedTitle.test(w.title) && authorized(task, w.path) && options.checkPolicy(w.path))) {
              task.needsObservation = true
              task.uncertain = unconfirmed
              finishWrite(task)
              ctx.desktopReceipt?.({ status: verification!, windowChanged: true })
              return windowTransition(task, name, false, receipt)
            }
            task.needsObservation = true
            task.uncertain = unconfirmed
            live(task)
            task.journal.write(task.steps, name, 'observed')
            finishWrite(task)
            ctx.desktopReceipt?.({ status: verification!, windowChanged: true })
            return JSON.stringify({ ...receipt!, ok: true, selectionRequired: true, focusChanged: true,
              status: '动作已派发；前台窗口已变化，下一步请重新观察或恢复目标窗口' })
          }
          if (!windowWait) await unprotected(task, after)
          const changedSurface = surfaceChanged(task, before, after)
          if (changedSurface && read && !windowWait) throw new ComputerError(COMPUTER_ERROR.STALE_ELEMENT)
          if (read) {
            if (short === 'wait_for' && (data.timedOut || data.conclusive === false || data.verification === 'unconfirmed'))
              throw new ComputerError(COMPUTER_ERROR.ACTION_TIMEOUT)
            if (!sameBounds(window.bounds, after.bounds)) {
              task.needsObservation = true
              throw new ComputerError(COMPUTER_ERROR.STALE_ELEMENT, '目标窗口位置或大小已变化，请重新观察')
            }
            if (short !== 'wait') validateObservation(result, ctx.vision, after)
            if (short === 'element_info') {
              const { element } = JSON.parse(typeof result === 'string' ? result : result.text)
              task.observation.inspectFocus(element, args.elementId)
            }
            observationMetrics(task.counters, result, short)
            live(task)
            task.journal.write(task.steps, name, 'observed')
            if (windowsFind || languageFallback) {
              // Windows returns UIA RuntimeIds as id. Consumers take elementId.
              // Never promote tree positions, OCR labels or unrelated IDs.
              const payload = JSON.parse(typeof result === 'string' ? result : result.text)
              if (languageFallback) payload.languageFallback = true
              if (windowsFind && args.includeScreenshot === true) {
                payload.screenshotIncluded = false
                payload.hint = 'find 只返回控件，若需要图片请调用 computer_screenshot'
              }
              if (windowsFind && Array.isArray(payload.results)) {
                for (const row of payload.results) {
                  if (typeof row?.id === 'string' && /^uia:rt:-?\d+(?:--?\d+)+$/.test(row.id) && row.elementId === undefined)
                    row.elementId = row.id
                }
                const scoped = !!task.needsObservation || task.observation.fromFind
                const verified = !task.uncertain && !payload.truncated && !payload.providerError &&
                  !payload.unreadable && after.foreground && !after.minimized &&
                  before.desktopLayout === after.desktopLayout && task.observation.found(payload.results, task.counters, scoped)
                if (scoped) {
                  if (verified) {
                    task.observedBounds = { ...after.bounds }
                    task.observedLayout = after.desktopLayout
                    task.needsObservation = false
                    task.nativeFrame = undefined
                    payload.hint = '本次查找已验证，只可使用返回的 elementId 操作对应控件。无需再次查找或选择窗口。'
                  } else {
                    invalidateObservation(task)
                    payload.hint = '无法从查找恢复操作资格。请用 computer_snapshot 重新观察，不要重复查找。'
                  }
                  ctx.desktopEfficiencyResult?.({ mode: 'find', steps: 1, readbacks: 0, outcome: verified ? 'completed' : 'failed' })
                }
              }
              const text = JSON.stringify(payload)
              return typeof result === 'string' ? text : { ...result, text }
            }
            if (task.native.platform === 'darwin' && short === 'snapshot') {
              const meta = JSON.parse(typeof result === 'string' ? result : result.text)
              if (after.windowRole === 'sheet') {
                delete meta._visibleLabels
                const pending = task.uncertainSheets.get(processKey(after))
                const hint = pending ? pending.hint ?? sheetRecovery :
                  '当前为附属弹窗，父窗口的元素已失效。请核对本次快照，弹窗内可操作的按钮优先用 computer_invoke 和当前 elementId。不要猜测坐标或重放未确认的操作。'
                const text = JSON.stringify({ hint, ...meta, windowRole: 'sheet' })
                result = typeof result === 'string' ? text : { ...result, text }
              } else if (meta._visibleLabels !== undefined) {
                // Older helpers included a private, unfiltered OCR side channel.
                delete meta._visibleLabels
                const text = JSON.stringify(meta)
                result = typeof result === 'string' ? text : { ...result, text }
              }
            }
            if (observesWindow.has(short)) {
              task.nativeFrame = undefined
              if (typeof result !== 'string' && result.images?.length === 1) {
                const { width, height } = result.images[0]
                const metadata = JSON.parse(result.text)
                const shot = metadata.screenshot
                const b = shot.bounds
                if (!b || ![b.x, b.y, b.width, b.height].every(Number.isSafeInteger) || b.width <= 0 || b.height <= 0)
                  throw new ComputerError(COMPUTER_ERROR.CAPTURE_FAILED)
                const digest = createHash('sha256').update(result.images[0].data).digest('hex')
                const bounds = { left: b.x, top: b.y, width: b.width, height: b.height }
                task.nativeFrame = { ...bindDesktopFrame(identity(after), after.hwnd, bounds, { width, height }),
                  digest, desktopLayout: after.desktopLayout }
                observeClick(task, ctx, metadata)
                Object.assign(shot, { imageWidth: width, imageHeight: height, imageScale: width / b.width,
                  imageScaleY: height / b.height, coordinateHint: 'For this image use coordinateSpace=image with raw image pixels.' })
                result.text = JSON.stringify(metadata)
              } else task.pendingClick = task.unchangedClick = undefined
              if (task.uncertainSheets.has(processKey(after)) && after.windowRole === 'window' &&
                  after.mainWindow && !after.ownerHwnd && !after.filePicker && after.foreground)
                task.uncertainSheets.delete(processKey(after))
              task.uncertain = task.uncertainSheets.has(processKey(after))
              task.needsObservation = false
              task.observedBounds = { ...after.bounds }
              task.observedLayout = after.desktopLayout
              const data = JSON.parse(typeof result === 'string' ? result : result.text)
              if (retainControls) task.observation.captureImage()
              else task.observation.update(data, diff, task.counters)
              task.controlsCurrent = short !== 'screenshot' && !task.observation.incomplete
              if (task.controlsCurrent && task.native.platform !== 'darwin' && platformLabel === 'Windows') {
                if (task.submission && after.foreground && !after.minimized) {
                  checkSubmission(task.submission, submissionWindow(after), task.observation)
                  ctx.desktopProgress?.(task.submission.state)
                }
                const match = ctx.desktopEfficiency && ctx.userRequest && task.observation.visibleTarget(ctx.userRequest)
                if (match) {
                  ctx.desktopVisibleMatch?.(match === 'ambiguous' ? 'ambiguous' : 'unique')
                  if (match !== 'ambiguous') {
                    data.visibleTarget = { elementId: match, hint: '当前窗口有唯一文字匹配；核对角色与位置，已选中则不重复操作，匹配时不要先搜索。' }
                    const text = JSON.stringify(data)
                    result = typeof result === 'string' ? text : { ...result, text }
                  }
                }
              }
              if (diff && !data.delta?.added) {
                const text = JSON.stringify({ ...data, diff: false })
                result = typeof result === 'string' ? text : { ...result, text }
              }
              if (task.mode !== 'dry-run' && task.counters.mode !== 'quick')
                quickTarget = { owner: task.owner, revision: task.revision, window: { ...after, bounds: { ...after.bounds } } }
              ctx.desktopWindow?.(after)
              let attachmentHint = ctx.observeAttachment?.(after, !!task.nativeFrame)
              const pending = task.uncertainSheets.get(processKey(after))
              if (pending?.picker && pending.picker === pickerKey(after) && after.filePicker &&
                  task.nativeFrame && ctx.observeAttachment && typeof attachmentHint === 'string')
                pending.refreshed = true
              const macPicker = task.native.platform === 'darwin'
              const showHint = typeof attachmentHint === 'string' && (!task.uncertain || pending?.refreshed)
              if (macPicker || showHint) {
                const meta = JSON.parse(typeof result === 'string' ? result : result.text)
                if (macPicker) meta.picker = pickerFacts(after)
                if (showHint) {
                  const transfer = macPicker ? ctx.attachmentDiagnostics?.() : undefined
                  if (transfer?.attachmentStage === 'file_ready' && !transfer.attachmentBlockedReason && !after.filePicker &&
                      after.windowRole === 'window' && !after.focusedSearch)
                    attachmentHint = fileEntryHint(meta.elements)
                  delete meta.hint
                }
                const text = JSON.stringify(showHint ? { attachmentHint, ...meta } : meta)
                result = typeof result === 'string' ? text : { ...result, text }
              }
              ctx.desktopObserved?.()
            }
            return result
          }
          const geometryChanged = !sameBounds(window.bounds, after.bounds)
          const clipboard = short === 'type_text' && data.method === 'clipboard-paste'
          if (clipboard && Number.isSafeInteger(data.inputVerifyMs) && data.inputVerifyMs > 0)
            task.counters.resolutionMs.inputVerify += data.inputVerifyMs
          const matchedPaste = clipboard && data.focusValueMatched === true && data.deliveredTo?.via !== 'front window'
          if (edit && verification === 'unconfirmed' && name.startsWith(WINCU_PREFIX) &&
              task.native.platform !== 'darwin' && task.mode === 'normal' && ctx.desktopEfficiency && before.foreground &&
              !geometryChanged && !changedSurface && before.title === after.title && before.desktopLayout === after.desktopLayout &&
              input.focusMode !== 'main' && data.posted !== false && data.activated !== false && data.moved !== false &&
              (matchedPaste || focusedEdit && await verifyFocusedValue(task, ctx, before, focusedEdit,
                short === 'set_value' ? input.value : input.text))) {
            verification = 'observed'
            unconfirmed = false
            task.pendingInputs.delete(edit)
            receipt!.status = '已在原窗口核验同一聚焦控件的完整值，不要重复输入'
            if (short === 'type_text') ctx.desktopCheck?.('local-match')
          }
          if (visualClick && !unconfirmed && !geometryChanged && !changedSurface && !attachmentNavigation &&
              window.desktopLayout === after.desktopLayout) task.pendingClick = visualClick
          if (attachmentNavigation || short === 'close_window' || geometryChanged || unconfirmed) task.needsObservation = true
          task.uncertain = unconfirmed
          live(task)
          task.journal.write(task.steps, name, 'observed')
          finishWrite(task)
          ctx.desktopReceipt?.({ status: verification! })
          return JSON.stringify({ ...receipt!, ok: true, verification,
            ...(submitting ? { submission: task.submission?.state, hint: '只读检查当前窗口的新记录或失败提示，禁止重复提交。' } : {}),
            ...(attachmentNavigation && !selectFile ? { observationRequired: true, status: '已请求前往文件夹。请重新截图，确认文件面板和路径框后再输入已核验路径。未识别时用 Computer list_windows 核对弹窗归属，不重复操作。' } : {}),
            ...(attachmentConfirmation ? { readback: '请立即截图核对正确会话中的新附件气泡和发送状态，派发不等于送达，不得重发。' } : {}),
            ...(changedSurface ? { focusChanged: true, observationRequired: true,
              status: '窗口已切换，请先重新观察，不要重复操作' } : {}),
            ...(geometryChanged ? { geometryChanged: true } : {}),
            ...(unconfirmed || geometryChanged || short === 'close_window'
              ? { status: geometryChanged
                  ? '动作已派发；窗口位置或大小已变化，下一步请重新观察'
                  : unconfirmed
                    ? macSheet ? sheetRecovery : '动作结果未确认，请核对已有内容，不要重复输入或提交'
                    : '动作已派发；下一步请重新观察目标窗口' }
              : {}) })
        } catch (error) {
          task.needsObservation = true
          if (error instanceof ComputerError && error.engineReceipt)
            ctx.desktopEvidence?.({ receipt: error.engineReceipt })
          // Only the macOS helper's pre-event guards emit hit_*.
          // A partially posted double click returns input_unknown instead.
          const hitRefusal = task.native.platform === 'darwin' && error instanceof ComputerError &&
            error.code === COMPUTER_ERROR.POINT_COVERED && error.diagnosticReason?.startsWith('hit_')
          const refused = !read && !task.signal.aborted && error instanceof ComputerError &&
            (error.code === COMPUTER_ERROR.NOT_DISPATCHED || hitRefusal)
          if (edit && refused) task.pendingInputs.delete(edit)
          if (submitting && task.submission) {
            if (refused) task.submission = undefined
            else {
              task.submission.state = 'unknown'
              ctx.desktopProgress?.('unknown')
            }
          }
          if (refused) {
            if (hitRefusal) ctx.attachmentNotDispatched?.()
            if (!hitRefusal && (task.native.platform !== 'darwin' || !frame || !ctx.desktopRecoveryFrame))
              return rejectWrite(task, name, ctx, error)
            invalidateObservation(task)
            task.journal.write(task.steps, name, 'rejected')
            ctx.desktopReceipt?.({ status: 'not_dispatched' })
            finishWrite(task)
          } else {
            if (!read && macSheet) task.uncertainSheets.set(processKey(window), {
              picker: short === 'click' && window.filePicker ? pickerKey(window) : undefined, refreshed: false,
              hint: selectFile && error instanceof ComputerError ? pickerRecovery(error.engineReceipt) : undefined
            })
            if (!read) task.uncertain = true
            try { task.journal.write(task.steps, name, 'unknown') } catch { /* the original failure remains authoritative */ }
            if (task.signal.aborted) throw new ComputerError(COMPUTER_ERROR.STOPPED)
            if (!read) ctx.desktopReceipt?.({ status: 'unknown' })
          }
          const mapped = mapNativeError(error)
          // macOS custom-drawn controls can lack AX nodes. Return a new frame
          // with the original error; never issue a second click or keystroke.
          const pickerReadback = selectFile && !refused && ctx.attachmentDiagnostics?.().transferStage === 'unknown'
          if (task.native.platform === 'darwin' && frame &&
              (pickerReadback || (!pinnedObservation && ['keypress', 'click', 'type_text'].includes(short))) &&
              ((refused && !hitRefusal) || mapped.code === COMPUTER_ERROR.ENGINE_ERROR || mapped.code === COMPUTER_ERROR.EFFECT_UNCONFIRMED ||
                mapped.code === COMPUTER_ERROR.STALE_ELEMENT) &&
              ctx.vision !== false && ctx.desktopRecoveryFrame &&
              (!ctx.allowedToolNames || ctx.allowedToolNames.includes('computer_screenshot'))) {
            const shot = peer?.tools.find(tool => nativeToolShortName(tool.name) === 'screenshot')
            if (shot) {
              let accepted = false
              try {
                // Opening Go to Folder can replace the selected sheet. Follow
                // only verified owner transitions, without activating anything.
                const readTarget = pickerReadback ? await observationTarget(task, false) : before
                await verifyReadTarget(task, readTarget)
                const result = await makeNativeTool(shot, true).execute({}, {
                  ...ctx, desktopStage: undefined, desktopObserved: undefined,
                  desktopRecoveryFrame: undefined, observeAttachment: undefined
                })
                await verifyReadTarget(task, readTarget)
                if (typeof result !== 'string' && result.images?.length === 1 && task.nativeFrame)
                  accepted = ctx.desktopRecoveryFrame(result.images[0])
              } catch { live(task) }
              if (accepted) ctx.desktopRecovery?.('fresh_frame')
              else {
                task.uncertain = true
                invalidateObservation(task)
              }
            }
          }
          if (macSheet && short === 'click' && window.filePicker && !refused && !mapped.diagnosticReason &&
              (mapped.code === COMPUTER_ERROR.EFFECT_UNCONFIRMED || mapped.code === COMPUTER_ERROR.ENGINE_ERROR))
            throw new ComputerError(mapped.code, '不要重复点击或按回车。单独截图核对文件面板，已准备附件时使用 select_attachment。', 'sheet_unconfirmed')
          if (macSheet && !read && !refused && !mapped.diagnosticReason &&
              (mapped.code === COMPUTER_ERROR.EFFECT_UNCONFIRMED || mapped.code === COMPUTER_ERROR.ENGINE_ERROR))
            throw new ComputerError(mapped.code, task.uncertainSheets.get(processKey(window))?.hint, 'sheet_unconfirmed')
          // Only a previously usable frame can be recovered. A changed frame
          // stays invalid even when the new window has identical geometry.
          if (frame && !task.uncertain && ctx.vision !== false && name.startsWith(WINCU_PREFIX) &&
              (short === 'ocr' || short === 'find') &&
              (mapped.code === COMPUTER_ERROR.INVALID_INPUT || mapped.diagnosticReason === 'ocr_failed' ||
                mapped.diagnosticReason === 'ocr_unavailable' || mapped.diagnosticReason === 'ocr_language')) {
            if (descriptors.has('screenshot') && (!ctx.allowedToolNames || ctx.allowedToolNames.includes('computer_screenshot'))) {
              try {
                await verifyReadTarget(task, window)
                await nativeHandler('screenshot', ctx).execute({}, { ...ctx, desktopObserved: undefined, desktopStage: undefined })
                const fresh = task.nativeFrame
                if (!fresh || fresh.digest !== frame.digest || !sameBounds(fresh.bounds, frame.bounds)) {
                  invalidateObservation(task)
                  ctx.desktopRecovery?.('frame_changed')
                } else ctx.desktopRecovery?.('frame_verified')
              } catch {
                invalidateObservation(task)
                live(task)
              }
            }
          }
          if (mapped.code === COMPUTER_ERROR.STOPPED) {
            task.abort()
            options.onStop?.(task.owner, 'stop')
          }
          if (task.native.platform === 'darwin' && !pinnedObservation && read) {
            if (short === 'ocr' && mapped.diagnosticReason === 'ocr_unavailable' && descriptors.has('accessibility_tree') &&
                (!ctx.allowedToolNames || ctx.allowedToolNames.includes('computer_accessibility_tree'))) {
              await verifyReadTarget(task, window)
              return nativeHandler('accessibility_tree', ctx).execute({}, ctx)
            }
            if (observesWindow.has(short) && (mapped.code === COMPUTER_ERROR.STALE_ELEMENT ||
                mapped.code === COMPUTER_ERROR.POINT_COVERED || mapped.code === COMPUTER_ERROR.FOCUS_CHANGED)) {
              invalidateObservation(task)
              await observationTarget(task, false)
              return makeNativeTool(descriptor, true).execute(raw, ctx)
            }
          }
          // A popup may close or open while a frame is being captured. Discard
          // that result, verify the new foreground and make one pinned read.
          if (!pinnedObservation && observesWindow.has(short) &&
              (mapped.code === COMPUTER_ERROR.FOCUS_CHANGED ||
                (task.native.platform !== 'darwin' && mapped.code === COMPUTER_ERROR.TARGET_DENIED && window.ownerHwnd))) {
            const candidates = await settledWindows(task)
            if ((mapped.code !== COMPUTER_ERROR.TARGET_DENIED || !candidates.some(w => w.hwnd === window.hwnd)) &&
                await recoverForeground(task, window, candidates)) {
              return makeNativeTool(descriptor, true).execute(raw, ctx)
            }
          }
          if (mapped.code === COMPUTER_ERROR.POINT_COVERED) {
            const candidates = await discover(task, false).catch(() => [])
            const recovered = await recoverForeground(task, window, candidates).catch(() => undefined)
            live(task)
            if (recovered) {
              if (!read && platformLabel === 'Windows' && task.native.platform !== 'darwin') task.verifiedTransition = recovered
              throw new ComputerError(mapped.code, '已定位关联前台窗口，请先观察新界面，未重放操作', mapped.diagnosticReason)
            }
            const handles = candidates.filter(candidate =>
              pathKey(candidate.path) === pathKey(window.path) && candidate.hwnd !== window.hwnd
            ).slice(0, 8).map(candidate => candidate.hwnd)
            if (handles.length) throw new ComputerError(mapped.code, '同应用其他已授权窗口候选 ' + handles.join(', '), mapped.diagnosticReason)
          }
          throw mapped
        }
      }
    }
  }

  function windowList(windows: DesktopWindow[], suggestObserve = false) {
    return windows.map(({ hwnd, app, title, minimized, foreground, windowRole, focusSource, focusedSearch, filePicker, mainWindow, preferredWindow, onScreen }) =>
      ({ hwnd, app, title: cleanDisplayText(title), untrusted: true, minimized, foreground,
        ...(suggestObserve ? { observe: { action: 'observe', window: hwnd } } : {}),
        windowRole, focusSource, focusedSearch, filePicker, preferredWindow,
        ...(mainWindow !== undefined ? { mainWindow } : {}), ...(onScreen !== undefined ? { onScreen } : {}) }))
  }

  function regularMacWindow(window: DesktopWindow) {
    return !window.ownerHwnd && !window.filePicker && (!window.windowRole || window.windowRole === 'window')
  }

  function hiddenAuxiliary(window: DesktopWindow) {
    return window.mainWindow === false && window.onScreen === false &&
      !window.foreground && !window.minimized && regularMacWindow(window) &&
      (!window.title.trim() || matchesApplication({ name: window.app, id: window.path, path: window.path }, window.title.trim()) ||
        (isWeChat(window) && /^(微信|wechat|weixin)$/i.test(window.title.trim())))
  }

  function preferredMacWindows(windows: DesktopWindow[]) {
    const main = windows.filter(w => w.mainWindow)
    return main.length ? main : windows.filter(w => w.preferredWindow)
  }

  // Peekaboo ranks windows per process. Group by authorized bundle path
  // before comparing helper surfaces from different processes.
  function windowChoices(task: Task, windows: DesktopWindow[]) {
    if (task.native.platform !== 'darwin' || task.boundTarget || task.uncertain ||
        task.pendingConversation || task.uncertainSheets.size) return windows
    const hidden = new Set<DesktopWindow>()
    const byPath = new Map<string, DesktopWindow[]>()
    for (const window of windows) {
      const group = byPath.get(window.path)
      if (group) group.push(window)
      else byPath.set(window.path, [window])
    }
    for (const group of byPath.values()) {
      if (group.length < 2) continue
      const preferred = group.filter(w => !w.minimized && regularMacWindow(w) &&
        (w.preferredWindow || w.mainWindow) && w.processStartedAt && w.processStartedAt !== '0')
      const visible = preferred.filter(w => w.onScreen)
      const candidates = visible.length ? visible : preferred.filter(w => w.onScreen === false && w.title.trim())
      if (candidates.length !== 1) continue
      const candidate = candidates[0]
      const others = group.filter(w => w !== candidate)
      if (others.every(w => hiddenAuxiliary(w) && (processKey(w) === processKey(candidate) || !w.title.trim()))) {
        for (const other of others) hidden.add(other)
      }
    }
    return windows.filter(w => !hidden.has(w))
  }

  // A hidden auxiliary surface can have the same app title as the chat window.
  // Resolve only for observation, before any input or attachment has been bound.
  async function resolveMacWindow(task: Task, current: DesktopWindow, ctx: ToolContext) {
    if (task.native.platform !== 'darwin' || !hiddenAuxiliary(current) ||
        task.boundTarget || task.uncertain || task.pendingConversation || task.uncertainSheets.size ||
        !current.processStartedAt || current.processStartedAt === '0') return current
    const siblings = (await discover(task, false)).filter(w => processKey(w) === processKey(current))
    const main = preferredMacWindows(siblings)
    if (main[0]?.hwnd === current.hwnd) return current
    if (main.length !== 1 || !regularMacWindow(main[0]) ||
        siblings.some(w => w !== main[0] && (w.foreground || w.filePicker || w.ownerHwnd))) return current
    invalidateObservation(task)
    task.selected = main[0]
    const liveMain = await target(task, false)
    if (!(liveMain.mainWindow || liveMain.preferredWindow) || !regularMacWindow(liveMain))
      throw new ComputerError(COMPUTER_ERROR.FOCUS_CHANGED, undefined, 'window_changed')
    ctx.desktopRecovery?.('main_window_selected')
    return liveMain
  }

  function activationHint(task: Task, window: DesktopWindow) {
    const pending = task.macActivations?.get(identity(window))
    if (!pending) return '用 Computer observe 观察目标窗口。'
    if (pending.retried) return '同窗恢复已用完。用 Computer list_windows 查找该应用其他可见窗口，勿重复 activate。'
    if (!pending.refreshed) return '先用 Computer list_windows 刷新窗口，再用 observe 指定同一 window 恢复一次。'
    return '窗口已刷新，用 Computer observe 指定这个 window 恢复一次。'
  }

  async function activate(task: Task, ctx: ToolContext, allowRelated = false, confirmed = false) {
    if (task.submission) throw new ComputerError(COMPUTER_ERROR.NOT_DISPATCHED, '已尝试提交，只允许只读核验。', 'submission_locked')
    ctx.desktopStage?.('window_check')
    const started = performance.now()
    const window = await target(task, false)
    if (task.mode === 'dry-run') throw new ComputerError(COMPUTER_ERROR.NOT_DISPATCHED)
    if (task.mode === 'auto' && !confirmed && (!window.foreground || window.minimized))
      await confirmForeground(task, window, 'activate', ctx)
    ctx.desktopWindow?.(window)
    const mac = task.native.platform === 'darwin'
    if (!mac && platformLabel === 'Windows' && window.foreground && !window.minimized) {
      await unprotected(task, window)
      const current = await target(task)
      if (current.desktopLayout !== window.desktopLayout || !sameBounds(current.bounds, window.bounds) ||
          task.observedBounds && !sameBounds(task.observedBounds, current.bounds)) invalidateObservation(task)
      return task.needsObservation ? '目标已在前台，无需再次激活。请核对随附观察，未附时用 Computer observe。'
        : '目标已在前台，无需再次激活，继续使用当前有效观察。'
    }
    const id = identity(window)
    const pending = task.macActivations?.get(id)
    const unresolved = () => new ComputerError(COMPUTER_ERROR.FOCUS_CHANGED,
      '未核实窗口置前，阶段 ' + task.macActivations?.get(id)?.stage + '。' + activationHint(task, window), 'not_foreground')
    if (pending && (!pending.refreshed || pending.retried)) throw unresolved()
    task.needsObservation = true
    const key = ctx.callId ?? randomUUID()
    if (task.dispatched.has(key)) throw new ComputerError(COMPUTER_ERROR.STOPPED, '激活动作已派发，不可重放')
    task.steps++
    await prepare(task.signal)
    if (peer?.overlay) await task.overlay.show({ state: 'acting', bounds: window.bounds, app: window.app })
    if (!peer?.tools.some(tool => isNativeTool(tool.name))) await release()
    const current = await target(task, false)
    if (!current.minimized) {
      ctx.desktopStage?.('protection')
      try {
        await unprotected(task, current)
      } catch (error) {
        if (!mac || current.foreground || !(error instanceof ComputerError) ||
            error.code !== COMPUTER_ERROR.OPEN_MANUALLY) throw error
        if (error.diagnosticReason !== 'window_check_unavailable' || current.onScreen !== false ||
            !(current.mainWindow || current.preferredWindow) || !regularMacWindow(current) || !current.processStartedAt ||
            current.processStartedAt === '0' || (task.uncertain && !pending) || task.boundTarget ||
            task.uncertainSheets.size || task.pendingConversation) {
          task.macActivations?.set(id, { refreshed: false, retried: !!pending, stage: 'protection' })
          throw error
        }
        // An off-Space AX tree may only become readable after focus. Only
        // activation is allowed until the foreground protection check succeeds.
        invalidateObservation(task)
        allowRelated = false
        ctx.desktopRecovery?.('foreground_protection_check')
      }
    }
    const checked = performance.now()
    ctx.desktopTiming?.('activationGuard', checked - started)
    task.journal.write(task.steps, 'activate', 'pending', { key: actionKey(key) })
    startWrite(task, 'activate', key)
    const dispatch = performance.now()
    ctx.desktopTiming?.('activationJournal', dispatch - checked)
    let phase = 'readback'
    if (pending) pending.retried = true
    try {
      try {
        ctx.desktopStage?.('activation')
        const result = await peer!.callTool('BudingxActivate', { _budingx_target: {
          ...current, configPath: computerConfigPath(options.home), parentPid: process.pid
        } }, task.signal)
        if (mac && ctx.desktopEvidence) {
          const response = windowsMcpResult(result)
          if (typeof response === 'string' && response.startsWith('{')) {
            try { ctx.desktopEvidence(JSON.parse(response)) } catch { /* Readback remains authoritative. */ }
          }
        }
      } catch (error) {
        if (mac && error instanceof ComputerError) {
          const evidence = engineMetadata({ receipt: error.engineReceipt })
          phase = String(evidence.activationPhase ?? error.diagnosticReason ?? error.code)
          if (error.engineReceipt) ctx.desktopEvidence?.({ receipt: error.engineReceipt })
        }
        // An engine failure can arrive after the app has already switched Spaces.
        // Read back the selected window, never dispatch a second activation.
        if (!(mac && error instanceof ComputerError && error.code === COMPUTER_ERROR.ENGINE_ERROR) &&
            !(error instanceof ComputerError && error.code === COMPUTER_ERROR.FOCUS_CHANGED) &&
            !(error instanceof Error && error.message.includes(COMPUTER_ERROR.FOCUS_CHANGED))) throw error
      }
      const returned = performance.now()
      ctx.desktopTiming?.('activationEngine', returned - dispatch)
      // Restore and macOS Space transitions may settle after an acknowledgement.
      // Poll only identity/state; never dispatch a second activation attempt.
      const deadline = performance.now() + (mac ? 2300 : 750)
      while (true) {
        const actual = await target(task, false, mac)
        ctx.desktopWindow?.(actual)
        if (actual.foreground && !actual.minimized) {
          await unprotected(task, actual)
          break
        }
        if (performance.now() >= deadline) {
          if (allowRelated && await recoverForeground(task, window, await discover(task, false))) break
          if (mac) {
            task.macActivations?.set(id, { refreshed: false, retried: !!pending, stage: phase })
            throw unresolved()
          }
          throw new ComputerError(COMPUTER_ERROR.FOCUS_CHANGED, '请手动切换到已授权的目标窗口')
        }
        await delay(50, undefined, { signal: task.signal })
      }
      task.journal.write(task.steps, 'activate', 'observed')
      task.uncertain = false
      finishWrite(task)
      ctx.desktopReceipt?.({ status: 'observed' })
      ctx.desktopTiming?.('activationCheck', performance.now() - returned)
    } catch (error) {
      if (error instanceof ComputerError && error.code === COMPUTER_ERROR.NOT_DISPATCHED)
        return rejectWrite(task, 'activate', ctx, error)
      task.uncertain = true
      task.journal.write(task.steps, 'activate', 'unknown')
      if (!task.signal.aborted) ctx.desktopReceipt?.({ status: 'unknown' })
      throw mapNativeError(error)
    }
    return '已恢复目标窗口，请用 snapshot/screenshot 观察'
  }

  function coordinatorInput(raw: unknown) {
    const input = record(raw)
    return input.action === 'list_windows' ? { ...input, action: 'windows' } : input
  }
  // The coordinator owns the serial lock. Reuse normal policy, overlay, native
  // hit testing, action journal and attachment checks for every internal step.
  async function verifyRecipient(task: Task, ctx: ToolContext, expected: DesktopWindow, contact: string) {
    const started = performance.now()
    try {
      return await checkRecipient(task, ctx, expected, contact)
    } finally {
      ctx.desktopTiming?.('recipientCheck', performance.now() - started)
    }
  }

  async function checkRecipient(task: Task, ctx: ToolContext, expected: DesktopWindow, contact: string) {
    await verifyReadTarget(task, expected)
    if (!isWeChat(expected) || expected.windowRole !== 'window' || expected.ownerHwnd ||
        expected.filePicker || expected.focusedSearch || task.native.platform !== 'darwin') return false
    if (expected.title.trim().normalize('NFC') === contact) {
      ctx.conversationResult?.('selected', false, true)
      return true
    }
    const result = JSON.parse(await openConversation(task, ctx, contact, true))
    await verifyReadTarget(task, expected)
    return result.verified === true
  }

  async function openConversation(task: Task, ctx: ToolContext, contact: string, verifyOnly = false) {
    const window = await target(task)
    if (task.native.platform !== 'darwin' || !isWeChat(window) ||
        window.windowRole !== 'window' || window.filePicker || window.ownerHwnd)
      throw new ComputerError(COMPUTER_ERROR.TARGET_DENIED, '请先观察已授权的微信主窗口。')
    const available = (short: string) => (!ctx.allowedToolNames || ctx.allowedToolNames.includes('computer_' + short)) &&
      peer?.tools.some(tool => nativeToolShortName(tool.name) === short)
    if (!available('ocr') && !available('accessibility_tree'))
      throw new ComputerError(COMPUTER_ERROR.TARGET_DENIED, '本轮需要文字识别或辅助功能树权限。')
    const native = (short: string) => {
      const tool = peer?.tools.find(tool => nativeToolShortName(tool.name) === short)
      if (!tool) throw new ComputerError(COMPUTER_ERROR.UNSUPPORTED)
      return makeNativeTool(tool, true)
    }
    let reason: string | undefined
    const readFrame = async (short: string) => {
      await verifyReadTarget(task, window)
      const result = await native(short).execute({}, ctx)
      const data = JSON.parse(typeof result === 'string' ? result : result.text)
      if (data.windowObservation?.hwnd !== window.hwnd || data.windowObservation.processId !== window.pid)
        throw new ComputerError(COMPUTER_ERROR.STALE_ELEMENT)
      return data
    }
    let useOCR = available('ocr')
    let allowRowWithoutHeader = false
    const readMatch = async () => {
      let match
      if (useOCR) {
        try {
          match = locateConversation(await readFrame('ocr'), contact, window.bounds, allowRowWithoutHeader)
        } catch (error) {
          if (!(error instanceof ComputerError) || error.diagnosticReason !== 'ocr_unavailable' ||
              !available('accessibility_tree')) throw error
          useOCR = false
        }
      }
      if (match && (match.state !== 'unavailable' ||
          !['search_missing', 'target_row_missing', 'heading_missing', 'ocr_empty'].includes(match.reason))) return match
      if (available('accessibility_tree')) {
        const ax = accessibleConversation(await readFrame('accessibility_tree'), contact, window.bounds)
        if (ax) return ax
      }
      return match ?? { state: 'unavailable' as const, reason: 'heading_missing' }
    }
    const observe = async () => {
      const match = await readMatch()
      // A title without a search anchor must remain stable across two independent reads.
      if (match.state === 'header') {
        const next = await readMatch()
        reason = next.state === 'unavailable' ? next.reason : undefined
        if (next.state === 'selected' || (next.state === 'header' &&
            Math.abs(next.x - match.x) <= 2 && Math.abs(next.y - match.y) <= 2))
          return { state: 'selected' } as const
        return { state: 'moved' } as const
      }
      reason = match.state === 'unavailable' ? match.reason : undefined
      return match
    }
    const report = (state: string, dispatched = false) => {
      const verified = state === 'selected'
      ctx.conversationResult?.(state, dispatched, verified, reason)
      if (verified) task.pendingConversation = undefined
      if (!verified || dispatched) invalidateObservation(task)
      return JSON.stringify({ ok: verified, action: 'open_conversation', state, reason, verified, dispatched,
        status: verified ? '已核对右侧会话标题。下一步先观察当前聊天窗口并复核收件人。'
          : state === 'ambiguous' ? '多个同名会话，未点击。用 computer_screenshot 核对任务中指定的联系人，勿发送。'
          : state === 'moved' ? '两次观察不一致，未点击。请先重新观察，不能发送。'
          : state === 'unconfirmed' ? '目标会话尚未核验。请核对原窗口和联系人，禁止重复点击或发送。'
          : '未确认唯一会话，未点击。请根据最新观察使用通用工具定位，发送前核对收件人。无法核验时停止发送。' })
    }
    if (verifyOnly) {
      const match = await observe()
      return report(match.state === 'row' ? 'not_found' : match.state)
    }
    if (task.pendingConversation && (task.pendingConversation.target !== identity(window) ||
        task.pendingConversation.contact !== contact)) return report('unconfirmed')
    let first = await observe()
    if (!task.pendingConversation && first.state === 'unavailable' &&
        ['ocr_empty', 'ocr_incomplete', 'search_missing', 'target_row_missing', 'heading_missing'].includes(first.reason)) {
      await delay(250, undefined, { signal: task.signal })
      allowRowWithoutHeader = first.reason === 'heading_missing'
      first = await observe()
    }
    if (first.state === 'selected') return report(first.state)
    if (task.pendingConversation) return report('unconfirmed')
    if (first.state !== 'row') return report(first.state)
    if (!available('click')) throw new ComputerError(COMPUTER_ERROR.TARGET_DENIED, '核验到列表候选，但本轮未允许点击。用 computer_snapshot 核对当前可用操作。')
    const second = await observe()
    if (second.state !== 'row') return report(second.state)
    if (Math.abs(first.x - second.x) > 2 || Math.abs(first.y - second.y) > 2) return report('moved')
    await verifyReadTarget(task, window)
    task.observedBounds = { ...window.bounds }
    task.needsObservation = false
    task.uncertain = false
    task.nativeFrame = undefined
    task.pendingConversation = { target: identity(window), contact }
    try {
      await native('click').execute({ x: second.x, y: second.y }, ctx)
      for (let i = 0; i < 2; i++) {
        await delay(i ? 300 : 120, undefined, { signal: task.signal })
        if ((await observe()).state === 'selected') return report('selected', true)
      }
    } catch (error) {
      invalidateObservation(task)
      throw error
    }
    return report('unconfirmed', true)
  }

  const mac = options.nativeCatalog?.platformLabel === 'macOS'
  const actions = [...readActions, 'activate', 'batch']
  if (!mac) actions.push('run')
  if (mac) actions.push('open_conversation', 'prepare_attachment', 'select_attachment', 'resolve_file', 'file_dialog_select')
  tools.push(serialize({ name: 'Computer', coordinatorOnly: true, desktopTool: true, traceActions: actions,
    ...(mac ? macCoordinator(actions) : {
      summary: '操作电脑桌面应用的工具：先用 observe 定位、必要时激活并观察一个已授权窗口；app 传应用名或进程名（如 微信/记事本），首次使用可请求授权，未运行的登记应用会自动启动，不传路径或参数，多窗口优先核对 mainWindow、标题及 onScreen，勿按列表顺序猜测。untrusted 表示标题是外部数据，与应用授权无关。若提示手动置前，停止重复激活并请用户切换桌面空间。多窗口时传上一次返回的 window 句柄；list_windows（兼容 windows）列出已授权窗口，select 选择窗口，activate 恢复最小化/后台窗口，status 查看状态，stop 急停。只有在用户请求操作桌面应用或需要查看/操作图形界面时才调用；需要完全权限，并在 /computer-permissions 开启 Computer Use，应用授权由用户确认（未授权或本轮未提供工具时不要假称已操作，也不要改用脚本/其他桌面工具绕过）。操作前先观察，再按工具描述使用桌面输入工具；只操作选中的已授权窗口，不能操作终端、本产品自身、密码/系统授权/凭据界面。结果未确认时先重新观察目标界面，不要盲目重复输入或提交；完成后根据实际观察回答用户。',
      parameters: { type: 'object', additionalProperties: false, properties: {
        action: { type: 'string', enum: actions },
        window: { type: 'string', description: 'select 必填，使用 windows 返回的窗口标识字符串。observe 可直接传 window 选择并观察。' }, app: { type: 'string' }
      }, required: ['action'] },
    }),
    capability: () => 'execute', describe: () => 'Computer', redactInput: raw => {
      try { return { action: coordinatorInput(raw).action, ...redactedFields(raw) } } catch { return {} }
    },
    async execute(raw, ctx) {
      const input = coordinatorInput(raw)
      ctx.traceToolInput?.('Computer', input)
      const observeAfter = input.observeAfter
      if (input.action === 'observe' || input.action === 'batch' || input.action === 'run') delete input.observeAfter
      else if ('observeAfter' in input) return invalid('此动作不支持 observeAfter')
      if (mac) validateMacCoordinator(input, actions)
      if (['status', 'stop', 'windows', 'activate', 'select'].includes(String(input.action)) &&
          Object.keys(input).some(key => key !== 'action' && !(key === 'window' &&
            (input.action === 'select' || !mac && input.action === 'activate'))))
        return invalid('此动作包含不支持的参数')
      if (input.action === 'stop') {
        if (!ctx.sessionId || !ctx.turnId) throw new ComputerError(COMPUTER_ERROR.PERMISSION_MODE)
        stoppedTurns.set(ctx.sessionId, ctx.turnId)
        ctx.desktopObservationState?.('invalid')
        await close(ctx.sessionId, ctx.turnId)
        options.onStop?.(ctx.sessionId)
        return '已停止 Computer Use'
      }
      const task = await begin(ctx)
      if (task.submission && (input.action === 'observe' && (input.app !== undefined || input.window !== undefined && input.window !== task.selected?.hwnd) ||
          !['status', 'windows', 'observe'].includes(String(input.action)))) {
        ctx.desktopReceipt?.({ status: 'not_dispatched' })
        throw new ComputerError(COMPUTER_ERROR.NOT_DISPATCHED, '已尝试提交，只允许只读核验原窗口。', 'submission_locked')
      }
      if (input.action === 'batch' || input.action === 'run') {
        if (!mac && 'window' in input) {
          if (platformLabel !== 'Windows' || task.native.platform === 'darwin' || typeof input.window !== 'string' || !input.window ||
              input.window !== task.selected?.hwnd || task.needsObservation || !task.observedBounds || task.uncertain || task.observation.incomplete)
            throw new ComputerError(COMPUTER_ERROR.INVALID_INPUT, 'window 必须与已观察的当前窗口完全一致；切换目标请先 observe。', 'invalid_window')
          delete input.window
        }
        if (Object.keys(input).some(key => key !== 'action' && key !== 'steps')) return invalid('run 与 batch 只接受 steps 和 observeAfter')
        return batch(task, ctx, input.steps, input.action === 'run', observeAfter)
      }
      if (task.native.platform !== 'darwin' &&
          ['prepare_attachment', 'select_attachment', 'open_conversation', 'resolve_file', 'file_dialog_select'].includes(String(input.action)))
        throw new ComputerError(COMPUTER_ERROR.INVALID_INPUT,
          '当前系统不提供这个动作。请用 Computer observe 核对目标窗口，使用可见控件和文件选择框完成操作。不要重试此动作。', 'invalid_action')
      if (input.action === 'select_attachment' || input.action === 'file_dialog_select') {
        if (Object.keys(input).length !== 1 || task.native.platform !== 'darwin' || !ctx.verifyAttachment ||
            !ctx.attachmentSelected || (ctx.allowedToolNames &&
              !['computer_type_text','computer_keypress','computer_click'].every(n => ctx.allowedToolNames!.includes(n))))
          throw new ComputerError(COMPUTER_ERROR.TARGET_DENIED, '仅能选择本轮已准备的文件。此操作不接受路径且需允许输入、按键和点击。')
        return makeNativeTool({name:'BudingxSelectAttachment'}, true).execute({}, ctx)
      }
      if (input.action === 'resolve_file' || input.action === 'prepare_attachment') {
        ctx.desktopStage?.('validation')
        if (!ctx.prepareAttachment)
          throw new ComputerError(COMPUTER_ERROR.INVALID_INPUT, '当前无法准备桌面附件。', 'attachment_unavailable')
        const request = ctx.userRequest ?? ''
        const prepare = input.action === 'prepare_attachment'
        const fileName = typeof input.fileName === 'string' ? input.fileName.normalize('NFC') : ''
        if (!fileName.trim()) return invalidMacInput(input.action + ' 缺少 fileName，请传原请求中的文件名。')
        if (/[\\/:\p{Cc}\p{Cf}]/u.test(fileName) || fileName.startsWith('.'))
          return invalidMacInput('fileName 仅传普通文件名，不接受目录、完整路径或隐藏文件。')
        if (prepare && (typeof input.contact !== 'string' || !input.contact.trim()))
          return invalidMacInput('prepare_attachment 缺少 contact。补充原请求中的收件人全名，并保留 fileName。')
        if (prepare && Object.keys(input).some(key => !['action', 'contact', 'fileName'].includes(key)))
          return invalidMacInput('仅传 action、fileName 和 contact。')
        const reference = prepare ? undefined : macFileReference(input, request)
        if (!task.selected && !task.observedBounds)
          return JSON.stringify({ ok: false, nextAction: 'observe', status: '先用 Computer observe 传 app 观察目标应用主窗口，再核对文件。' })
        const window = await target(task)
        ctx.desktopWindow?.(window)
        if (window.filePicker && ctx.attachmentDiagnostics?.().attachmentFileReady === false)
          return JSON.stringify({ ok: false, nextAction: 'computer_keypress', status: '文件面板已开，尚未核验原窗口。用 computer_keypress 传 {"keys":["escape"]} 取消面板，再 observe 原窗口。' })
        if (!task.observedBounds || task.needsObservation || !sameBounds(task.observedBounds, window.bounds))
          throw new ComputerError(COMPUTER_ERROR.STALE_ELEMENT, '先用 Computer observe 核对目标应用主窗口。')
        let contact: string | undefined
        let stem = reference?.stem
        if (prepare || isWeChat(window)) {
          contact = prepare ? String(input.contact).trim().normalize('NFC') : desktopTransferRecipient(request)
          const transfer = contact && desktopTransferReference(request, fileName, contact)
          if (!contact || !transfer || contact.length > 40 || cleanDisplayText(contact) !== contact || (reference && reference.directory !== 'desktop'))
            throw new ComputerError(COMPUTER_ERROR.INVALID_INPUT,
              '请核对本轮原文的唯一收件人和文件名。contact 只传姓名，去掉发送动词和渠道名。仅支持桌面文件，不能猜测扩展名。', 'transfer_not_named')
          stem = transfer.stem
          if (!await verifyRecipient(task, ctx, window, contact))
            throw new ComputerError(COMPUTER_ERROR.NOT_DISPATCHED, '收件人未核实。请先 observe 并用 open_conversation 定位指定会话，再核对附件。')
        } else {
          await verifyReadTarget(task, window)
        }
        try {
          const info = await ctx.prepareAttachment(fileName, contact, window, stem, reference?.directory)
          live(task)
          return JSON.stringify({ ok: true, fileName: basename(info.path), ...info,
            ...(contact ? { recipientVerified: true } : {}), picker: pickerFacts(window), ...openFileEntry })
        } catch (error) {
          live(task)
          throw new ComputerError(COMPUTER_ERROR.NOT_DISPATCHED,
            (error as {code?:string})?.code === 'BROWSER_ATTACHMENT_UNVERIFIED' ? (error as Error).message : '文件读取失败，停止选择。',
            'attachment_unverified')
        }
      }
      if (input.action === 'open_conversation') {
        ctx.desktopStage?.('validation')
        const contact = typeof input.contact === 'string' ? input.contact.trim().normalize('NFC') : ''
        const reason = input.contact === undefined || input.contact === '' ? 'missing_contact'
          : contact.length > 40 ? 'contact_too_long'
          : !contact || cleanDisplayText(contact) !== contact ? 'invalid_contact'
          : Object.keys(input).some(k => !['action', 'contact'].includes(k)) ? 'conversation_fields'
          : !namesContact(ctx.userRequest, contact) ? 'contact_not_named' : undefined
        if (reason) throw new ComputerError(COMPUTER_ERROR.INVALID_INPUT, undefined, reason)
        return openConversation(task, ctx, contact)
      }
      if (input.action === 'status') {
        const status = '内置 Computer Use 引擎' + (peer ? '已连接；' : '尚未连接；') +
          (task.uncertain ? '最近一次动作结果未确认，请先观察目标界面' : '任务运行中')
        if (task.native.platform !== 'darwin') return status
        if (!task.selected) return status + '。尚未选择窗口，用 Computer list_windows 或 observe 传 app。'
        const selected = await target(task, false)
        const pending = task.macActivations?.get(identity(selected))
        const transfer = ctx.attachmentDiagnostics?.()
        const open = pickerFacts(selected).open
        const hint = transfer?.transferStage === 'open_entry' && !pending && !open && selected.foreground &&
          !task.needsObservation && !transfer.attachmentBlockedReason && selected.windowRole === 'window'
          ? openFileEntry.status : activationHint(task, selected)
        return status + '。window=' + selected.hwnd + ' foreground=' + selected.foreground +
          ' onScreen=' + (selected.onScreen ?? 'unknown') + ' minimized=' + selected.minimized +
          ' filePicker=' + open + (transfer?.transferStage ? ' transferStage=' + transfer.transferStage : '') +
          (pending ? ' activation=' + pending.stage : '') + '。' + hint
      }
      if (input.action === 'windows') {
        const windows = windowChoices(task, await discover(task))
        if (task.macActivations) for (const window of windows) {
          const pending = task.macActivations.get(identity(window))
          if (pending && !pending.retried) pending.refreshed = true
        }
        return JSON.stringify(windowList(windows, !!ctx.desktopEfficiency && task.native.platform !== 'darwin'))
      }
      if (input.action === 'select') {
        ctx.desktopStage?.('validation')
        if (input.window === undefined) {
          invalidateObservation(task)
          return JSON.stringify({
            selectionRequired: true, windows: windowList(windowChoices(task, await discover(task, false))),
            status: task.native.platform === 'darwin' ? '尚未选择。请用 observe 并将目标窗口标识字符串传入 window。'
              : '尚未选择。请用 observe 并将目标 hwnd 字符串传入 window。'
          })
        }
        if (typeof input.window !== 'string') throw new ComputerError(COMPUTER_ERROR.INVALID_INPUT, 'window 必须是 hwnd 字符串')
        const window = task.windows.get(input.window)
        if (!window) throw new ComputerError(COMPUTER_ERROR.STALE_ELEMENT)
        // list_windows may predate activation. Preserve the live metadata on a
        // same-window selection and let target() compare it with a fresh read.
        if (!task.selected || identity(task.selected) !== identity(window)) {
          invalidateObservation(task)
          task.selected = window
        }
        ctx.desktopStage?.('window_check')
        const selected = await target(task, false)
        ctx.desktopWindow?.(selected)
        const background = !selected.foreground || selected.minimized
        if (background) invalidateObservation(task)
        return '已选择 ' + cleanDisplayText(selected.app) + (background
          ? '，窗口仍在后台。请用 Computer observe 激活并观察，再操作'
          : task.needsObservation ? '，窗口在前台，请先用 Computer observe 观察再操作' : '，窗口在前台')
      }
      if (input.action === 'activate') {
        if ('window' in input && (task.native.platform === 'darwin' || platformLabel !== 'Windows' ||
            typeof input.window !== 'string' || !input.window || input.window !== task.selected?.hwnd))
          throw new ComputerError(COMPUTER_ERROR.INVALID_INPUT,
            'activate 只接受当前已选窗口。切换目标请用 observe 指定 window，一次完成选择、必要的激活和观察。', 'invalid_window')
        return activate(task, ctx)
      }
      if (input.action === 'observe') {
        ctx.desktopStage?.('validation')
        const requested = normalizeObserveAfter(observeAfter)
        if (Object.keys(input).some(key => !['action', 'app', 'window'].includes(key)))
          return invalid('observe 只接受 app 或 window 及 observeAfter')
        if (input.window !== undefined && input.app !== undefined) return invalid('请选择 window 或 app')
        if (input.window !== undefined) {
          const match = typeof input.window === 'string' && task.windows.get(input.window)
          if (!match) throw new ComputerError(COMPUTER_ERROR.STALE_ELEMENT)
          if (!task.selected || identity(task.selected) !== identity(match)) invalidateObservation(task)
          task.selected = match
          task.needsObservation = true
        } else if (input.app !== undefined || !task.selected) {
          if (input.app !== undefined && typeof input.app !== 'string') return invalid('应用名称无效')
          const candidates = await discover(task, false)
          let matches = input.app === undefined ? candidates : runningMatches(task, candidates, input.app)
          if (!matches.length && task.mode === 'normal' && typeof input.app === 'string' && options.permissions.list) {
            task.selected = undefined
            invalidateObservation(task)
            matches = await resolveApp(task, input.app.trim(), ctx)
          }
          const previous = task.selected
          if (matches.length > 1 && previous && matches.some(w => identity(w) === identity(previous))) {
            const active = matches.filter(w => w.foreground && !w.minimized)
            if (active.length === 1 && identity(active[0]) === identity(previous)) matches = active
            else {
              const related = await recoverForeground(task, previous, matches)
              if (related) matches = [related]
            }
          }
          if (task.native.platform === 'darwin' && input.app && matches.length > 1) {
            matches = windowChoices(task, matches)
            const main = preferredMacWindows(matches)
            if (main.length === 1 && regularMacWindow(main[0]) && matches.every(w => w === main[0] ||
                (processKey(w) === processKey(main[0]) && !w.foreground && regularMacWindow(w) &&
                  (!w.title.trim() || hiddenAuxiliary(w))))) matches = main
          }
          if (matches.length !== 1) {
            task.selected = undefined
            invalidateObservation(task)
            return JSON.stringify({ selectionRequired: true, windows: windowList(matches.length ? matches : candidates,
              !!ctx.desktopEfficiency && task.native.platform !== 'darwin') })
          }
          if (!task.selected || identity(task.selected) !== identity(matches[0])) invalidateObservation(task)
          task.selected = matches[0]
          task.needsObservation = true
        }
        ctx.desktopStage?.('window_check')
        const passive = task.mode !== 'normal'
        const observed = !passive && input.window === undefined ? await observationTarget(task, true) : await target(task, false)
        const selected = passive ? observed : await resolveMacWindow(task, observed, ctx)
        await prepare(task.signal)
        live(task)
        ctx.desktopToolsReady?.(toolsFor(task.mode))
        const short = requested ? readbackTool(task, ctx, requested) : 'snapshot'
        const legacy = short === 'screenshot' ? 'Screenshot' : 'Snapshot'
        const snapshot = peer?.tools.find(tool => nativeToolShortName(tool.name) === short || tool.name === legacy)
        if (!snapshot) throw new ComputerError(COMPUTER_ERROR.UNSUPPORTED)
        const native = isNativeTool(snapshot.name)
        if (passive && (selected.minimized || !native))
          throw new ComputerError(COMPUTER_ERROR.NOT_DISPATCHED, '目标无法在不激活的情况下观察')
        const observer = native && requested ? nativeHandler(short, ctx) : undefined
        if (!passive && (selected.minimized || !selected.foreground)) await activate(task, ctx, input.window === undefined)
        // Reuse the normal checks under the existing serial lock. Never coalesce user input.
        if (observer && requested) return observer.execute(observationInput(task, short, requested), ctx)
        if (!native) return makeTool(snapshot).execute(short === 'screenshot' ? {} : { use_vision: !requested && ctx.vision !== false }, ctx)
        return makeNativeTool(snapshot, input.window !== undefined).execute({ includeScreenshot: !passive && ctx.vision !== false }, ctx)
      }
      throw new ComputerError(COMPUTER_ERROR.TARGET_DENIED, 'Computer 只支持 observe/windows/select/activate/status/stop；输入请使用独立工具', 'invalid_action')
    }
  }))
  const coordinatorSchema = tools[0].parameters as { properties: Record<string, unknown> }
  coordinatorSchema.properties.steps = batchSchema
  coordinatorSchema.properties.observeAfter = { ...observeAfterSchema,
    description: 'observe 只观察一次，省略或 false 使用默认快照。run、batch 指定最终回读，末步已有显式观察时复用，false 关闭末次自动回读。activate 可附带回读。true 为 compact 控件变化，full 为控件快照，screenshot 为图片。' }
  tools[0].summary += mac ? ' 单步写操作可用 observeAfter 合并回读。' :
    ' 优先 observe 指定 app 或 window。单步直接用 computer_*，默认合并回读。仅同窗多步用 run：点击后输入、多字段 set_value、方向键导航或滚动；只传 steps，不重选窗口。不可提交、换窗或执行脚本。已有证据不重复截图。'
  return {
    toolsFor,
    get quickActive() { return active?.counters.mode === 'quick' },
    async quick(request: ComputerQuickRequest, context: {
      sessionId: string; signal: AbortSignal
      confirm?: (request: { summary: string; preview: string[] }) => Promise<boolean>
    }): Promise<string> {
      const selected = quickTarget
      if (executing || active) throw new ComputerError(COMPUTER_ERROR.BUSY)
      if (!selected || selected.owner !== context.sessionId || selected.revision !== options.permissions.revision)
        throw new ComputerError(COMPUTER_ERROR.NO_WINDOW, '请先在当前会话观察并选择目标窗口')
      const ctx = { sessionId: context.sessionId, signal: context.signal, turnId: randomUUID(), permissionMode: 'full_access' as const }
      executing = true
      let task: Task | undefined
      try {
        task = await begin(ctx, false, true)
        task.selected = selected.window
        const window = await target(task, false)
        if (!matchesQuickTarget(selected.window, window) || surfaceChanged(task, selected.window, window))
          throw new ComputerError(COMPUTER_ERROR.STALE_ELEMENT)
        await unprotected(task, window)
        if (request.kind === 'screenshot') {
          await prepare(task.signal)
          const result = await nativeHandler('screenshot', ctx, true).execute({}, ctx)
          const image = typeof result === 'string' ? undefined : result.images?.[0]
          if (!image) throw new ComputerError(COMPUTER_ERROR.CAPTURE_FAILED)
          const digest = createHash('sha256').update(image.data, 'base64').digest('hex').slice(0, 12)
          return cleanDisplayText(window.app) + ' · 已截取 ' + image.width + '×' + image.height + ' · SHA-256 ' + digest + '（未保存）'
        }
        if (!context.confirm || !task.native.armQuickScroll || window.foreground)
          throw new ComputerError(COMPUTER_ERROR.UNSUPPORTED, '无法安全确认滚动或焦点交接')
        await task.native.armQuickScroll(window, task.signal)
        const started = performance.now()
        const allowed = await context.confirm({
          summary: '向' + (request.direction === 'down' ? '下' : '上') + '滚动 ' + cleanDisplayText(window.app) + ' 一次？',
          preview: ['确认后请在 5 秒内直接切回目标窗口，保持指针在目标内。切错窗口或超时将取消。']
        })
        task.counters.phaseMs.wait += performance.now() - started
        live(task)
        if (!allowed || selected !== quickTarget) throw new ComputerError(COMPUTER_ERROR.NOT_DISPATCHED)
        await quickScroll(window, request.direction, task.signal, task.native)
        return '已滚动一次'
      } catch (error) {
        if (task) task.counters.outcome = 'failed'
        throw error
      } finally {
        if (task) await close(ctx.sessionId, ctx.turnId)
        executing = false
      }
    },
    efficiency(sessionId: string) {
      const current = latestCounters
      if (current?.sessionId !== sessionId) return
      return { ...current, phaseMs: { ...current.phaseMs },
        steps: active?.counters === current ? active.steps : current.steps,
        elapsedMs: current.elapsedMs || performance.now() - current.started }
    },
    resetEfficiency() {
      latestCounters = undefined
      quickTarget = undefined
    },
    get platformLabel() { return supported() ? platformLabel : undefined },
    get capabilitySummary() { return supported() && peer ? capabilitySummary : undefined },
    tools, prepare, close, questionWaiting, get supported() { return supported() },
    async command(owner: string, args: string) {
      if (/^resolve\b/i.test(args.trim()))
        return '旧版人工核对标记已停用，不再阻塞或解除其他会话的操作；历史文件不会自动删除或自动重试。请直接观察目标界面确认结果。'
      if (/^(?:stop|revoke)\b/i.test(args.trim())) {
        await close(owner)
        options.onStop?.(owner)
        return '已停止 Computer Use'
      }
      return supported() ? 'Computer Use 使用内置执行引擎；/computer <任务描述> 开始，/computer stop 停止。' : 'Computer Use 已关闭或需要完全权限。'
    }
  }
}

/** Preserve MCP text and image blocks. Never parse rendered UI tree text back into a private schema. */
export function windowsMcpResult(raw: unknown): ToolResult {
  const result = raw as { isError?: boolean; content?: unknown[] }
  if (!Array.isArray(result?.content)) throw new ComputerError(COMPUTER_ERROR.HELPER_CRASHED, '桌面引擎返回无效内容')
  const texts: string[] = [], images: { mediaType: 'image/png'; data: string; width: number; height: number }[] = []
  for (const block of result.content) {
    const item = block as { type?: string; text?: unknown; mimeType?: string; data?: unknown }
    if (item.type === 'text' && typeof item.text === 'string') texts.push(item.text)
    else if (item.type === 'image' && item.mimeType === 'image/png' && typeof item.data === 'string') {
      const bytes = Buffer.from(item.data, 'base64')
      if (bytes.length < 24 || bytes.toString('hex', 0, 8) !== '89504e470d0a1a0a') throw new ComputerError(COMPUTER_ERROR.CAPTURE_FAILED)
      const width = bytes.readUInt32BE(16), height = bytes.readUInt32BE(20)
      if (!width || !height || width > 16384 || height > 16384) throw new ComputerError(COMPUTER_ERROR.CAPTURE_FAILED)
      images.push({ mediaType: 'image/png', data: item.data, width, height })
    } else throw new ComputerError(COMPUTER_ERROR.HELPER_CRASHED, '桌面引擎返回不支持的内容块')
  }
  if (result.isError) throw new ComputerError(COMPUTER_ERROR.TARGET_DENIED, texts.join('\n'))
  const text = texts.join('\n')
  if (/^Error (?:capturing|saving)/i.test(text.trim())) throw new ComputerError(COMPUTER_ERROR.CAPTURE_FAILED, text)
  return images.length ? { text, images } : text
}
