import { actionKey, DesktopActionState } from './action-state.js'
import { type DesktopFrame, pointerTools, nativeIntent, scopedInput, visibleSchema, nativeReads, observesWindow } from './native-policy.js'
import { validateObservation } from './observation-policy.js'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import type { PermissionMode } from '../core/permissions.js'
import type { ToolContext, ToolHandler, ToolResult } from '../core/tools.js'
import { dataRoot } from '../storage/paths.js'
import { SessionWriterLock } from '../storage/session-store.js'
import { computerConfigPath, loadComputerConfig } from './config.js'
import { isNativeTool, WINCU_PREFIX } from './wincu.js'
import type { ComputerDriver, DesktopWindow, Rectangle } from './driver.js'
import { COMPUTER_ERROR, ComputerError } from './errors.js'
import { createComputerOverlay } from './overlay.js'
import type { ComputerPermissionsPanelController } from './permissions.js'
import type { ProvisioningController } from './provisioning.js'
import { ComputerJournal } from './task-journal.js'
import { cleanDisplayText } from './task-input.js'
import { WindowsComputerDriver } from './windows-driver.js'

export type WindowsMcpToolDescriptor = { name: string; description?: string; inputSchema?: unknown }
export type WindowsMcpPreparationContext = { sessionId: string; turnId: string; taskId?: string; continuation: boolean }
export type WindowsMcpConnection = {
  readonly tools: readonly WindowsMcpToolDescriptor[]
  callTool(name: string, args: unknown, signal?: AbortSignal): Promise<unknown>
  close(): Promise<void>
}
type NativeDriver = Pick<ComputerDriver, 'windows' | 'inspectWindow' | 'hasProtectedContent' | 'stop' | 'close'> & Partial<Pick<ComputerDriver, 'displays'>>
type Options = {
  permissions: Pick<ComputerPermissionsPanelController, 'enabled' | 'isAppEnabled' | 'revision' | 'onRevoke' | 'hasApplications'>
  home?: string
  getMode(): PermissionMode
  checkPolicy(path?: string): boolean
  owner?(): string
  onStop?(owner: string, reason?: 'takeover' | 'watchdog' | 'revoked' | 'stop'): void
  overlay?: typeof createComputerOverlay
  nativeDriver?: () => NativeDriver
  connect?: (signal?: AbortSignal) => Promise<WindowsMcpConnection>
  /** 0.13.3：供给门控；未注入视为已就绪（headless/serve 兼容）。 */
  provisioning?: ProvisioningController
}
type Task = {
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
  timer: NodeJS.Timeout
  watch?: NodeJS.Timeout
  steps: number
  uncertain: boolean
  boundTarget?: DesktopWindow
  needsObservation?: boolean
  nativeFrame?: DesktopFrame
  observedBounds?: Rectangle
  capture?: { width: number; height: number; bounds: Rectangle }
  journal: ComputerJournal
  dispatched: Set<string>
  previousIntent?: string
  closing?: Promise<void>
}
const upstreamNames = ['Snapshot', 'Screenshot', 'Click', 'Type', 'Shortcut', 'Scroll', 'Move', 'WaitFor'] as const
const captures = new Set<string>(['Snapshot', 'Screenshot'])
const reads = new Set<string>(['Snapshot', 'Screenshot', 'WaitFor'])
const identity = (window: DesktopWindow) => [window.hwnd, window.pid, window.processStartedAt, window.path.toLowerCase()].join(':')
const sameBounds = (left: Rectangle, right: Rectangle) => left.left === right.left && left.top === right.top &&
  left.width === right.width && left.height === right.height
const invalid = (detail: string): never => { throw new ComputerError(COMPUTER_ERROR.TARGET_DENIED, detail) }
const protectedTitle = /password|credential|sign[ -]?in|log[ -]?in|windows security|密码|凭据|登录|支付|付款/i

/** Windows-MCP 0.9.1 performs all UIA, capture and input. This adapter owns product authorization. */
export function createWindowsMcpToolHost(options: Options) {
  let peer: WindowsMcpConnection | undefined
  let preparing: Promise<void> | undefined
  let preparationAbort: AbortController | undefined
  let preparingSignal: AbortSignal | undefined
  let active: Task | undefined
  const stoppedTurns = new Map<string, string>()
  const requests = new Map<string, WindowsMcpPreparationContext>()
  const previous = new Map<string, { taskId: string; target: DesktopWindow; dispatched: Set<string> }>()
  const tools: ToolHandler[] = []
  const effects = new DesktopActionState(options.home)
  let executing = false
  function serialize(handler: ToolHandler): ToolHandler {
    return { ...handler, async execute(raw, ctx) {
      if (handler.name === 'Computer' && record(raw).action === 'stop') {
        if (active && (active.owner !== ctx.sessionId || active.turn !== ctx.turnId)) throw new ComputerError(COMPUTER_ERROR.BUSY)
        return handler.execute(raw, ctx)
      }
      if (executing) throw new ComputerError(COMPUTER_ERROR.BUSY)
      executing = true
      try { return await handler.execute(raw, ctx) }
      finally { executing = false }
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
      let connected: WindowsMcpConnection
      if (!options.connect) throw new ComputerError(COMPUTER_ERROR.HELPER_CRASHED, 'Windows-MCP 连接器未配置')
      connected = await options.connect(preparationSignal)
      if (preparationSignal.aborted || !supported()) {
        await connected.close()
        preparationSignal.throwIfAborted()
        throw new ComputerError(COMPUTER_ERROR.STOPPED)
      }
      peer = connected
      const names = new Set(peer.tools.map(tool => tool.name))
      const native = peer.tools.filter(tool => isNativeTool(tool.name))
      const legacyReady = names.has('Type') && names.has('Screenshot')
      if (native.length ? !['snapshot', 'screenshot', 'click', 'type_text'].every(n => names.has(WINCU_PREFIX + n)) : !legacyReady) {
        await peer.close()
        peer = undefined
        throw new ComputerError(COMPUTER_ERROR.HELPER_CRASHED, 'Windows-MCP 缺少必要工具')
      }
      const next = native.length
        ? native.map(descriptor => makeNativeTool(descriptor))
        : peer.tools.filter(tool => upstreamNames.includes(tool.name as typeof upstreamNames[number]))
          .map(descriptor => makeTool(descriptor))
      // Keep the array reference stable for the host preparing an explicit Computer turn.
      tools.splice(1, tools.length - 1, ...next.map(serialize))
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
  async function close(owner?: string, turn?: string) {
    const task = active
    if (task && ((owner && owner !== task.owner) || (turn && turn !== task.turn))) return
    if (task?.closing) return task.closing
    const latest = task && requests.get(task.owner)
    if (task?.selected && (!latest || latest.turnId === task.turn || latest.continuation)) {
      previous.set(task.owner, { taskId: task.taskId, target: { ...task.selected, bounds: { ...task.selected.bounds } },
        dispatched: new Set(task.dispatched) })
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
  async function begin(ctx: ToolContext) {
    if (!ctx.computerTask || ctx.permissionMode !== 'full_access' || !ctx.sessionId || !ctx.turnId || ctx.signal.aborted)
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
      if (active.steps >= 60) throw new ComputerError(COMPUTER_ERROR.LIMIT_EXCEEDED)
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
      const journal = new ComputerJournal(join(dataRoot(options.home), 'computer', 'sessions'), randomUUID(),
        loadComputerConfig(options.home).config.screenshot.retentionDays)
      native = options.nativeDriver?.() ?? new WindowsComputerDriver()
      overlay = (options.overlay ?? createComputerOverlay)(() => {
        abort()
        options.onStop?.(ctx.sessionId!, 'stop')
      }, () => {
        abort()
        options.onStop?.(ctx.sessionId!, 'takeover')
      })
      ctx.signal.throwIfAborted()
      const cancel = new AbortController()
      const task: Task = {
        owner: ctx.sessionId, turn: ctx.turnId, taskId, windows: new Map(), lock, abort, cancel,
        signal: AbortSignal.any([ctx.signal, cancel.signal]), revision: options.permissions.revision,
        selected: carried?.target, boundTarget: carried?.target,
        native, overlay, journal,
        timer: setTimeout(() => {
          abort()
          options.onStop?.(ctx.sessionId!, 'watchdog')
        }, 8 * 60_000).unref(),
        steps: 0, uncertain: effects.unresolved, needsObservation: true, dispatched: carried?.dispatched ?? new Set()
      }
      active = task
      task.unsubscribe = options.permissions.onRevoke?.(() => { abort(); options.onStop?.(task.owner, 'revoked') })
      // Upstream ownership survives between MCP calls. Revocation must release
      // that lease even while the model is thinking and no action is in flight.
      task.watch = setInterval(() => {
        const selected = task.selected
        if (!supported() || task.revision !== options.permissions.revision || (options.owner && options.owner() !== task.owner) ||
            (selected && (!options.permissions.isAppEnabled(selected.path) || !options.checkPolicy(selected.path)))) {
          void close(task.owner, task.turn).catch(() => undefined)
          options.onStop?.(task.owner, 'revoked')
        }
      }, 50).unref()
      task.signal.addEventListener('abort', abort, { once: true })
      return task
    } catch (error) {
      if (active?.lock === lock) await close(ctx.sessionId, ctx.turnId)
      else await Promise.allSettled([native?.stop(), native?.close(), overlay?.close()])
      lock.release()
      throw error
    }
  }
  async function discover(task: Task, autoSelect = true) {
    const windows = (await task.native.windows()).filter(window =>
      options.permissions.isAppEnabled(window.path) && options.checkPolicy(window.path) && !protectedTitle.test(window.title) &&
      (!task.boundTarget || identity(window) === identity(task.boundTarget)))
    live(task)
    task.windows = new Map(windows.map(window => [window.hwnd, window]))
    if (autoSelect && !task.selected && windows.length === 1) task.selected = windows[0]
    return windows
  }
  async function target(task: Task, foreground = true) {
    if (!task.selected) await discover(task)
    const expected = task.selected
    if (!expected) throw new ComputerError(COMPUTER_ERROR.STALE_ELEMENT, '请用 Computer windows/select 选择已授权窗口')
    if (!options.permissions.isAppEnabled(expected.path) || !options.checkPolicy(expected.path))
      throw new ComputerError(COMPUTER_ERROR.APP_NOT_AUTHORIZED)
    const actual = task.native.inspectWindow ? await task.native.inspectWindow(expected)
      : (await task.native.windows()).find(window => identity(window) === identity(expected))
    live(task)
    if (!actual || identity(actual) !== identity(expected)) throw new ComputerError(COMPUTER_ERROR.FOCUS_CHANGED)
    if (protectedTitle.test(actual.title)) throw new ComputerError(COMPUTER_ERROR.TARGET_DENIED, '凭据窗口禁止自动操作')
    if (foreground && (actual.minimized || !actual.foreground))
      throw new ComputerError(COMPUTER_ERROR.FOCUS_CHANGED, '请先用 Computer activate 恢复已授权目标窗口')
    if (!options.permissions.isAppEnabled(actual.path) || !options.checkPolicy(actual.path))
      throw new ComputerError(COMPUTER_ERROR.APP_NOT_AUTHORIZED)
    task.selected = actual
    return actual
  }
  async function unprotected(task: Task, window: DesktopWindow) {
    if (!task.native.hasProtectedContent) throw new ComputerError(COMPUTER_ERROR.UNSUPPORTED, '缺少密码保护检测')
    if (await task.native.hasProtectedContent(window))
      throw new ComputerError(COMPUTER_ERROR.TARGET_DENIED, '窗口包含密码控件，请用户自行处理')
    live(task)
  }
  function record(raw: unknown) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return invalid('工具参数必须为对象')
    const input = raw as Record<string, unknown>
    if (Object.keys(input).some(key => key.startsWith('_budingx'))) return invalid('不允许提供宿主范围字段')
    return { ...input }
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
      invalid('仅支持目标应用内按键；不能使用切窗、Win 或系统快捷键')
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
      parameters, coordinatorOnly: true, computerTaskOnly: true,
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
        if (!reads.has(name)) effects.requireClear()
        if (!reads.has(name) && task.needsObservation)
          throw new ComputerError(COMPUTER_ERROR.STALE_ELEMENT, '目标焦点已变化，请重新 windows/select 并用 Screenshot 或 Snapshot 观察')
        const window = await target(task)
        await unprotected(task, window)
        const observed = task.observedBounds
        if (!reads.has(name) && (!observed || !sameBounds(observed, window.bounds))) {
          task.needsObservation = true
          throw new ComputerError(COMPUTER_ERROR.STALE_ELEMENT, '窗口位置或大小已变化，请重新截图/快照')
        }
        validate(name, input, descriptor, window, task.capture)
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
            task.observedBounds = { ...window.bounds }
          }
          const normalized = windowsMcpResult(result)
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
          if (!reads.has(name)) task.uncertain = true
          else task.needsObservation = true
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
  // Keep the marker across an interrupted or unconfirmed call, even on process restart.
  function startWrite(task: Task, operation: string, key: string) {
    live(task)
    if (task.dispatched.has(key)) throw new ComputerError(COMPUTER_ERROR.STOPPED, '动作已经派发，不可重放')
    effects.begin(operation, key)
    task.dispatched.add(key)
  }

  function finishWrite(task: Task) {
    live(task)
    effects.finish()
  }

  function rejectWrite(task: Task, name: string): never {
    // Only an explicit pre-dispatch receipt or a refused OS call can take this
    // path. A broken channel, cancellation or stale window is not a refusal.
    task.needsObservation = true
    task.journal.write(task.steps, name, 'rejected')
    finishWrite(task)
    throw new ComputerError(COMPUTER_ERROR.NOT_DISPATCHED)
  }

  function windowTransition(task: Task, name: string, closed: boolean) {
    task.journal.write(task.steps, name, 'observed')
    finishWrite(task)
    task.selected = undefined
    task.windows.clear()
    task.needsObservation = true
    task.observedBounds = undefined
    return JSON.stringify({ ok: true, closed, selectionRequired: true,
      status: closed ? '已确认原窗口关闭' : '已出现同应用的新前台窗口，请重新选择并观察，不要重复上一步' })
  }

  function makeNativeTool(descriptor: WindowsMcpToolDescriptor): ToolHandler {
    const name = descriptor.name
    const short = name.slice(WINCU_PREFIX.length)
    const read = nativeReads.has(short)
    return {
      name, summary: short === 'type_text' ? '向刚才点击聚焦的控件输入。只需传非空 text，应用和联系人搜索框、消息输入框均相同。不要再次输入已核验的文字。' : (descriptor.description ?? name) + (pointerTools.has(short)
        ? '\n看图定位请传 coordinateSpace="image" 并使用截图内坐标，不要自行缩放或加窗口偏移。OCR 坐标使用 screen。' : '\n只操作当前授权窗口。'),
      parameters: visibleSchema(descriptor.inputSchema, short),
      coordinatorOnly: true, computerTaskOnly: true,
      capability: () => 'execute', describe: () => name, redactInput: () => ({}),
      target: () => active?.selected ? { kind: 'file', path: active.selected.path } : { kind: 'none' },
      async execute(raw, ctx) {
        const task = await begin(ctx)
        if (short === 'activate_window') {
          if (Object.keys(record(raw)).length) return invalid('激活目标由授权选择决定，无需其他参数')
          return activate(task, ctx)
        }
        if (!read) effects.requireClear()
        const window = await target(task)
        const frame = !task.needsObservation && task.observedBounds && sameBounds(task.observedBounds, window.bounds)
          ? task.nativeFrame : undefined
        const input = scopedInput(short, record(raw), window.bounds, ctx.vision, frame)
        if (short === 'move_window') {
          const screens = await task.native.displays?.()
          const x = Number(input.x), y = Number(input.y)
          if (!screens?.some(({ bounds }) => x >= bounds.left && x < bounds.left + bounds.width &&
              y >= bounds.top && y < bounds.top + bounds.height))
            throw new ComputerError(COMPUTER_ERROR.TARGET_DENIED, '窗口目标位置必须在显示器内')
        }
        if (!read && (task.needsObservation || !task.observedBounds || !sameBounds(task.observedBounds, window.bounds)))
          throw new ComputerError(COMPUTER_ERROR.STALE_ELEMENT, '请先观察当前窗口')
        // Deduplicate the requested effect, not transport options or model call IDs.
        // Keep only an in-memory digest until the next trusted observation.
        const intent = nativeIntent(short, input)
        if (intent && intent === task.previousIntent)
          throw new ComputerError(COMPUTER_ERROR.STALE_ELEMENT, '刚派发过相同操作，请先重新观察实际结果')
        if (observesWindow.has(short)) task.needsObservation = true
        await prepare(task.signal)
        live(task)
        task.steps++
        const state = read ? 'observing' : 'acting'
        await task.overlay.show({ hwnd: window.hwnd, bounds: window.bounds, app: cleanDisplayText(window.app),
          state: task.uncertain ? 'paused' : state })
        const before = await target(task)
        if (!sameBounds(window.bounds, before.bounds)) throw new ComputerError(COMPUTER_ERROR.STALE_ELEMENT)
        await unprotected(task, before)
        live(task)
        ctx.emit?.({ type: 'computer_activity', turnId: task.turn, app: cleanDisplayText(window.app), action: name,
          state, step: task.steps, elapsedMs: 0 })
        const key = ctx.callId ?? randomUUID()
        live(task)
        task.journal.write(task.steps, name, 'pending', { key: actionKey(key) })
        if (!read) startWrite(task, name, key)
        try {
          const dispatch = performance.now()
          if (short === 'type_text') ctx.desktopCheck?.('submitted')
          const rawResult = await peer!.callTool(name, { ...input, _budingx_target: {
            ...window, configPath: computerConfigPath(options.home), parentPid: process.pid } }, task.signal)
          if (short === 'type_text') ctx.desktopCheck?.('receipt')
          if (short === 'snapshot') ctx.desktopTiming?.('snapshotEngine', performance.now() - dispatch)
          live(task)
          const result = windowsMcpResult(rawResult)
          const data = !read || short === 'wait_for' ? JSON.parse(typeof result === 'string' ? result : result.text) : undefined
          if (!read) {
            if (data.ok !== true || data.uncertain || (data.action && data.action !== short))
              throw new ComputerError(COMPUTER_ERROR.CONFIRM_REQUIRED)
            if (short === 'move_window' && data.moved === false || short === 'close_window' && data.posted === false)
              throw new ComputerError(COMPUTER_ERROR.NOT_DISPATCHED)
            if (short === 'keypress' && Array.isArray(input.thenKeys) && input.thenKeys.length &&
                data.chordsSent !== input.thenKeys.length + 1) throw new ComputerError(COMPUTER_ERROR.CONFIRM_REQUIRED)
            if (short === 'type_text') ctx.desktopCheck?.(data.verified ? 'local-match' : ctx.vision === false ? 'no-vision' : 'no-evidence')
            if (short === 'type_text' && data.method === 'clipboard-paste' && data.verified === false &&
                data.verification === 'unconfirmed' && ctx.vision !== false && ctx.readDesktopEdit &&
                typeof input.text === 'string' && input.text.length === data.length && input.text.length <= 96 &&
                input.text.trim() && !/[\r\n]/.test(input.text)) {
              const pair = (rawResult as { _meta?: { budingxPaste?: { before: string; after: string } } })._meta?.budingxPaste
              if (pair?.before && pair.after && pair.before !== pair.after) {
                const current = await target(task)
                await unprotected(task, current)
                if (!sameBounds(window.bounds, current.bounds)) throw new ComputerError(COMPUTER_ERROR.STALE_ELEMENT)
                ctx.desktopCheck?.('reading')
                const reading = await ctx.readDesktopEdit(pair, task.signal)
                live(task)
                if (reading && reading.before !== reading.after && reading.after === input.text) {
                  data.verified = true
                  data.verification = 'observed'
                  ctx.desktopCheck?.('vision-match')
                } else ctx.desktopCheck?.('mismatch')
              }
            }
            if (data.verified === false || data.verification === 'unconfirmed')
              throw new ComputerError(COMPUTER_ERROR.CONFIRM_REQUIRED)
            if (short === 'close_window' && data.posted === true && data.closed === true)
              return windowTransition(task, name, true)
          }
          if (short === 'type_text' && !data.verified) ctx.desktopCheck?.('recheck')
          const after = await target(task, false)
          if (!after.foreground || after.minimized) {
            // A modal opening after a successful dispatch is a transition, not
            // permission to follow it. Never hand the new window to the model.
            if (!read && ['click','double_click','invoke','keypress','close_window'].includes(short) &&
                data.verification === 'sent') {
              const siblings = await task.native.windows()
              live(task)
              if (siblings.some(w => w.foreground && w.hwnd !== window.hwnd && w.pid === window.pid &&
                  w.processStartedAt === window.processStartedAt && w.path.toLowerCase() === window.path.toLowerCase() &&
                  !protectedTitle.test(w.title) && options.permissions.isAppEnabled(w.path) && options.checkPolicy(w.path)))
                return windowTransition(task, name, false)
            }
            throw new ComputerError(COMPUTER_ERROR.FOCUS_CHANGED)
          }
          await unprotected(task, after)
          if (short === 'close_window') task.needsObservation = true
          if (!sameBounds(window.bounds, after.bounds) || short === 'move_window') {
            task.needsObservation = true
            if (short !== 'move_window') throw new ComputerError(COMPUTER_ERROR.STALE_ELEMENT)
          }
          if (read && short !== 'wait') validateObservation(result, ctx.vision, after)
          if (short === 'wait_for' && (data.timedOut || data.conclusive === false || data.verification === 'unconfirmed'))
            throw new ComputerError(COMPUTER_ERROR.ACTION_TIMEOUT)
          const observedEdit = data?.verification === 'observed' || data?.verified === true
          live(task)
          task.journal.write(task.steps, name, 'observed')
          if (observesWindow.has(short)) {
            task.nativeFrame = undefined
            if (typeof result !== 'string' && result.images?.length === 1) {
              const { width, height } = result.images[0]
              const metadata = JSON.parse(result.text)
              const shot = metadata.screenshot
              const b = shot.bounds
              if (!b || ![b.x, b.y, b.width, b.height].every(Number.isSafeInteger) || b.width <= 0 || b.height <= 0)
                throw new ComputerError(COMPUTER_ERROR.CAPTURE_FAILED)
              task.nativeFrame = { width, height, bounds: { left: b.x, top: b.y, width: b.width, height: b.height } }
              Object.assign(shot, { imageWidth: width, imageHeight: height, imageScale: width / b.width,
                imageScaleY: height / b.height, coordinateHint: 'For this image use coordinateSpace=image with raw image pixels.' })
              result.text = JSON.stringify(metadata)
            }
            task.previousIntent = undefined
            task.needsObservation = false
            task.observedBounds = { ...after.bounds }
          }
          if (!read) {
            finishWrite(task)
            task.previousIntent = intent
            // A control may echo its current contents. Keep input receipts minimal.
            if (short === 'type_text' || short === 'set_value') return JSON.stringify({ ok: true, action: short,
              length: typeof input.text === 'string' ? input.text.length : typeof input.value === 'string' ? input.value.length : undefined,
              verification: observedEdit ? 'observed' : 'sent',
              status: observedEdit ? '已核验输入，继续观察目标界面，不要重复输入' : '已派发，请核对结果，不要重复输入' })
          }
          return result
        } catch (error) {
          task.needsObservation = true
          if (!read && !task.signal.aborted && error instanceof ComputerError && error.code === COMPUTER_ERROR.NOT_DISPATCHED) {
            return rejectWrite(task, name)
          }
          if (!read) task.uncertain = true
          try { task.journal.write(task.steps, name, 'unknown') } catch { /* marker remains authoritative */ }
          if (task.signal.aborted) throw new ComputerError(COMPUTER_ERROR.STOPPED)
          if (!read) effects.requireClear()
          throw new ComputerError(error instanceof ComputerError ? error.code : COMPUTER_ERROR.CAPTURE_FAILED)
        }
      }
    }
  }

  function windowList(windows: DesktopWindow[]) {
    return windows.map(({ hwnd, app, title, minimized, foreground }) =>
      ({ hwnd, app, title: cleanDisplayText(title), untrusted: true, minimized, foreground }))
  }

  async function activate(task: Task, ctx: ToolContext) {
    const started = performance.now()
    const window = await target(task, false)
    if (task.uncertain) throw new ComputerError(COMPUTER_ERROR.STOPPED)
    task.needsObservation = true
    const key = ctx.callId ?? randomUUID()
    if (task.dispatched.has(key)) throw new ComputerError(COMPUTER_ERROR.STOPPED, '激活动作已派发，不可重放')
    task.steps++
    await prepare(task.signal)
    if (!peer?.tools.some(tool => isNativeTool(tool.name))) await release()
    const current = await target(task, false)
    if (!current.minimized) await unprotected(task, current)
    const checked = performance.now()
    ctx.desktopTiming?.('activationGuard', checked - started)
    task.journal.write(task.steps, 'activate', 'pending', { key: actionKey(key) })
    startWrite(task, 'activate', key)
    const dispatch = performance.now()
    ctx.desktopTiming?.('activationJournal', dispatch - checked)
    try {
      try {
        await peer!.callTool('BudingxActivate', { _budingx_target: {
          ...window, configPath: computerConfigPath(options.home), parentPid: process.pid
        } }, task.signal)
      } catch (error) {
        if (!(error instanceof ComputerError && error.code === COMPUTER_ERROR.FOCUS_CHANGED) &&
            !(error instanceof Error && error.message.includes(COMPUTER_ERROR.FOCUS_CHANGED))) throw error
      }
      const returned = performance.now()
      ctx.desktopTiming?.('activationEngine', returned - dispatch)
      // Windows may acknowledge restore before reporting the new foreground.
      // Poll only identity/state; never dispatch a second activation attempt.
      const deadline = performance.now() + 750
      while (true) {
        const actual = await target(task, false)
        if (actual.foreground && !actual.minimized) {
          await unprotected(task, actual)
          break
        }
        if (performance.now() >= deadline)
          throw new ComputerError(COMPUTER_ERROR.FOCUS_CHANGED, '请手动切换到已授权的目标窗口')
        await delay(50, undefined, { signal: task.signal })
      }
      task.journal.write(task.steps, 'activate', 'observed')
      finishWrite(task)
      ctx.desktopTiming?.('activationCheck', performance.now() - returned)
    } catch (error) {
      if (error instanceof ComputerError && error.code === COMPUTER_ERROR.NOT_DISPATCHED)
        return rejectWrite(task, 'activate')
      task.uncertain = true
      task.journal.write(task.steps, 'activate', 'unknown')
      throw error
    }
    return '已恢复目标窗口，请用 snapshot/screenshot 观察'
  }

  tools.push(serialize({ name: 'Computer', coordinatorOnly: true, computerTaskOnly: true,
    summary: '首选 observe 一次完成定位、按需激活和观察。app 为进程名（微信可填微信），多窗口时传返回的 window 句柄。windows 列表，select 选择，activate 恢复。先观察再输入，结果未知时暂停请用户核对，stop 急停。',
    parameters: { type: 'object', additionalProperties: false, properties: {
      action: { type: 'string', enum: ['observe', 'windows', 'select', 'activate', 'status', 'stop'] }, window: { type: 'string' }, app: { type: 'string' }
    }, required: ['action'] },
    capability: () => 'execute', describe: () => 'Computer', redactInput: raw => {
      try { return { action: record(raw).action } } catch { return {} }
    },
    async execute(raw, ctx) {
      const input = record(raw)
      if (input.action === 'stop') {
        if (!ctx.computerTask || !ctx.sessionId || !ctx.turnId) throw new ComputerError(COMPUTER_ERROR.PERMISSION_MODE)
        stoppedTurns.set(ctx.sessionId, ctx.turnId)
        await close(ctx.sessionId, ctx.turnId)
        options.onStop?.(ctx.sessionId)
        return '已停止 Computer Use'
      }
      const task = await begin(ctx)
      if (input.action === 'status') return 'Windows-MCP ' + (peer ? '已连接；' : '尚未连接；') +
        (task.uncertain ? '输入结果未知，已暂停' : '任务运行中')
      if (input.action === 'windows') {
        return JSON.stringify(windowList(await discover(task)))
      }
      if (input.action === 'select') {
        if (typeof input.window !== 'string') invalid('select 必须提供 window')
        const window = task.windows.get(input.window as string)
        if (!window) throw new ComputerError(COMPUTER_ERROR.STALE_ELEMENT)
        if (!task.selected || identity(task.selected) !== identity(window)) task.needsObservation = true
        task.selected = window
        await target(task, false)
        return '已选择 ' + cleanDisplayText(window.app)
      }
      if (input.action === 'activate') return activate(task, ctx)
      if (input.action === 'observe') {
        if (input.window !== undefined && input.app !== undefined) return invalid('请选择 window 或 app')
        if (input.window !== undefined) {
          const match = typeof input.window === 'string' && task.windows.get(input.window)
          if (!match) throw new ComputerError(COMPUTER_ERROR.STALE_ELEMENT)
          task.selected = match
          task.needsObservation = true
        } else if (input.app !== undefined || !task.selected) {
          const candidates = await discover(task, false)
          const app = typeof input.app === 'string' ? input.app.trim().toLowerCase().replace(/\.exe$/, '') : ''
          const names = app === '微信' ? ['weixin', 'wechat'] : [app]
          const matches = input.app === undefined ? candidates :
            candidates.filter(item => names.includes(item.app.toLowerCase().replace(/\.exe$/, '')))
          if (matches.length !== 1) {
            task.selected = undefined
            task.needsObservation = true
            return JSON.stringify({ selectionRequired: true, windows: windowList(candidates) })
          }
          task.selected = matches[0]
          task.needsObservation = true
        }
        const selected = await target(task, false)
        const snapshot = peer?.tools.find(tool => tool.name === WINCU_PREFIX + 'snapshot' || tool.name === 'Snapshot')
        if (!snapshot) throw new ComputerError(COMPUTER_ERROR.UNSUPPORTED)
        if (selected.minimized || !selected.foreground) await activate(task, ctx)
        // Reuse the normal checks under the existing serial lock. Never coalesce user input.
        return snapshot.name === 'Snapshot'
          ? makeTool(snapshot).execute({ use_vision: ctx.vision !== false }, ctx)
          : makeNativeTool(snapshot).execute({ includeScreenshot: ctx.vision !== false }, ctx)
      }
      return invalid('Computer 只支持 observe/windows/select/activate/status/stop；输入请使用独立工具')
    }
  }))
  return {
    tools, prepare, close, get supported() { return supported() },
    async command(owner: string, args: string) {
      if (/^resolve\b/i.test(args.trim())) {
        if (!/^resolve (applied|not-applied)$/.test(args.trim()))
          return '请先核对结果，再输入 /computer resolve applied（已生效）或 /computer resolve not-applied（未生效）'
        if (active || executing || (options.owner && options.owner() !== owner))
          throw new ComputerError(COMPUTER_ERROR.BUSY)
        const lock = new SessionWriterLock('computer-desktop', options.home)
        if (!lock.acquire().acquired) throw new ComputerError(COMPUTER_ERROR.BUSY)
        try {
          if (!effects.unresolved) return '没有待核对的操作'
          new ComputerJournal(join(dataRoot(options.home), 'computer', 'sessions'), randomUUID(), 0)
            .write(0, args.trim(), 'done')
          effects.finish()
          previous.clear()
          return '人工核对已记录，未自动重试。请发起新任务，避免重复已生效的操作。'
        } finally { lock.release() }
      }
      if (/^(status)?$/i.test(args.trim()) && effects.unresolved)
        return '操作结果未知，请人工核对后使用 /computer resolve applied 或 /computer resolve not-applied'
      if (/^(?:stop|revoke)\b/i.test(args.trim())) {
        await close(owner)
        options.onStop?.(owner)
        return '已停止 Computer Use'
      }
      return supported() ? 'Computer Use 使用 Windows-MCP；/computer <任务描述> 开始，/computer stop 停止。' : 'Computer Use 已关闭或需要完全权限。'
    }
  }
}

/** Preserve MCP text and image blocks. Never parse rendered UI tree text back into a private schema. */
export function windowsMcpResult(raw: unknown): ToolResult {
  const result = raw as { isError?: boolean; content?: unknown[] }
  if (!Array.isArray(result?.content)) throw new ComputerError(COMPUTER_ERROR.HELPER_CRASHED, 'Windows-MCP 返回无效内容')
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
    } else throw new ComputerError(COMPUTER_ERROR.HELPER_CRASHED, 'Windows-MCP 返回不支持的内容块')
  }
  if (result.isError) throw new ComputerError(COMPUTER_ERROR.TARGET_DENIED, texts.join('\n'))
  const text = texts.join('\n')
  if (/^Error (?:capturing|saving)/i.test(text.trim())) throw new ComputerError(COMPUTER_ERROR.CAPTURE_FAILED, text)
  return images.length ? { text, images } : text
}
