import { createHash, randomUUID } from 'node:crypto'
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
type NativeDriver = Pick<ComputerDriver, 'windows' | 'inspectWindow' | 'hasProtectedContent' | 'stop' | 'close'>
type Options = {
  permissions: Pick<ComputerPermissionsPanelController, 'enabled' | 'isAppEnabled'>
  home?: string
  getMode(): PermissionMode
  checkPolicy(path?: string): boolean
  owner?(): string
  onStop?(owner: string, reason?: 'takeover'): void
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
  abort: () => void
  timer: NodeJS.Timeout
  watch?: NodeJS.Timeout
  steps: number
  uncertain: boolean
  pendingEffect?: boolean
  boundTarget?: DesktopWindow
  needsObservation?: boolean
  observedBounds?: Rectangle
  capture?: { width: number; height: number; bounds: Rectangle }
  journal: ComputerJournal
  dispatched: Set<string>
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
  const previous = new Map<string, { taskId: string; target: DesktopWindow; uncertain: boolean }>()
  const tools: ToolHandler[] = []

  function supported() {
    return options.permissions.enabled && options.getMode() === 'full_access' && options.checkPolicy() &&
      (options.provisioning?.state ?? 'ready') === 'ready'
  }
  function live(task: Task) {
    if (active !== task || task.closing || task.signal.aborted) throw new ComputerError(COMPUTER_ERROR.STOPPED)
    if (!supported()) throw new ComputerError(COMPUTER_ERROR.PERMISSION_MODE)
    if (options.owner && options.owner() !== task.owner) throw new ComputerError(COMPUTER_ERROR.STOPPED)
    if (task.steps >= 60) throw new ComputerError(COMPUTER_ERROR.LIMIT_EXCEEDED)
  }
  async function prepare(signal?: AbortSignal, context?: WindowsMcpPreparationContext): Promise<void> {
    signal?.throwIfAborted()
    if (context) {
      requests.set(context.sessionId, context)
      if (requests.size > 32) requests.delete(requests.keys().next().value!)
      if (!context.continuation) previous.delete(context.sessionId)
    }
    if (peer) return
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
      if (native.length === 0 && !legacyReady) {
        await peer.close()
        peer = undefined
        throw new ComputerError(COMPUTER_ERROR.HELPER_CRASHED, 'Windows-MCP 缺少必要工具')
      }
      const next = native.length
        ? native.map(descriptor => makeNativeTool(descriptor))
        : peer.tools.filter(tool => upstreamNames.includes(tool.name as typeof upstreamNames[number]))
          .map(descriptor => makeTool(descriptor))
      // Keep the array reference stable for the host preparing an explicit Computer turn.
      tools.splice(1, tools.length - 1, ...next)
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
        uncertain: task.uncertain || Boolean(task.pendingEffect) })
      if (previous.size > 32) previous.delete(previous.keys().next().value!)
    }
    if (task) stoppedTurns.set(task.owner, task.turn)
    preparationAbort?.abort()
    const closing = (async () => {
      if (task) {
        clearTimeout(task.timer)
        clearInterval(task.watch)
        task.signal.removeEventListener('abort', task.abort)
      }
      const client = peer
      peer = undefined
      try {
        await release(client)
      } finally {
        await Promise.allSettled([client?.close(), task?.native.stop(), task?.native.close(), task?.overlay.close()])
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
    if (active && (active.owner !== ctx.sessionId || active.turn !== ctx.turnId))
      throw new ComputerError(COMPUTER_ERROR.BUSY)
    if (active) {
      live(active)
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
        options.onStop?.(ctx.sessionId!)
      }, () => {
        abort()
        options.onStop?.(ctx.sessionId!, 'takeover')
      })
      ctx.signal.throwIfAborted()
      const task: Task = {
        owner: ctx.sessionId, turn: ctx.turnId, taskId, windows: new Map(), lock, abort, signal: ctx.signal,
        selected: carried?.target, boundTarget: carried?.target,
        native, overlay, journal,
        timer: setTimeout(() => {
          abort()
          options.onStop?.(ctx.sessionId!)
        }, 8 * 60_000).unref(),
        steps: 0, uncertain: carried?.uncertain ?? false, needsObservation: true, dispatched: new Set()
      }
      active = task
      // Upstream ownership survives between MCP calls. Revocation must release
      // that lease even while the model is thinking and no action is in flight.
      task.watch = setInterval(() => {
        const selected = task.selected
        if (!supported() || (options.owner && options.owner() !== task.owner) ||
            (selected && (!options.permissions.isAppEnabled(selected.path) || !options.checkPolicy(selected.path)))) {
          void close(task.owner, task.turn).catch(() => undefined)
          options.onStop?.(task.owner)
        }
      }, 50).unref()
      ctx.signal.addEventListener('abort', abort, { once: true })
      return task
    } catch (error) {
      if (active?.lock === lock) await close(ctx.sessionId, ctx.turnId)
      else await Promise.allSettled([native?.stop(), native?.close(), overlay?.close()])
      lock.release()
      throw error
    }
  }
  async function discover(task: Task) {
    const windows = (await task.native.windows()).filter(window =>
      options.permissions.isAppEnabled(window.path) && options.checkPolicy(window.path) && !protectedTitle.test(window.title) &&
      (!task.boundTarget || identity(window) === identity(task.boundTarget)))
    live(task)
    task.windows = new Map(windows.map(window => [window.hwnd, window]))
    if (!task.selected && windows.length === 1) task.selected = windows[0]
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
        if (!reads.has(name) && task.uncertain)
          throw new ComputerError(COMPUTER_ERROR.STALE_ELEMENT, '上一个输入结果未知：请先用 Snapshot 或 Screenshot 重新观察确认，再继续操作')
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
        const evidence = typeof input.text === 'string' ? { key,
          inputLength: input.text.length, inputSha256: createHash('sha256').update(input.text).digest('hex') } : { key }
        task.journal.write(task.steps, name, 'pending', evidence)
        if (!reads.has(name)) task.dispatched.add(key)
        if (!reads.has(name)) task.pendingEffect = true
        try {
          const result = await peer!.callTool(name, { ...input, _budingx_target: {
            ...window, configPath: computerConfigPath(options.home), parentPid: process.pid
          } }, task.signal)
          live(task)
          const after = await target(task, false)
          if (reads.has(name)) await unprotected(task, after)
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
            // 0.13.4：记录最新截图几何，供 Click/Type/Move/Scroll 的图片坐标换算；
            // 一次新观察也重新建立已知状态，解除「上一个输入结果未知」的安全锁。
            task.capture = { width: captured[0].width, height: captured[0].height, bounds: { ...window.bounds } }
            task.uncertain = false
            task.pendingEffect = false
          }
          if (captures.has(name) && ctx.vision === false && typeof normalized !== 'string' && normalized.images?.length)
            throw new ComputerError(COMPUTER_ERROR.CAPTURE_FAILED, '模型不支持返回图片')
          task.journal.write(task.steps, name, 'observed')
          if (!reads.has(name)) task.pendingEffect = false
          if (task.uncertain) await release()
          return normalized
        } catch (error) {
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
  // 0.13.4：对齐原仓——Computer 回合暴露 wincu 原生工具（名称/schema/描述原样），
  // 产品只注入授权窗口、校验坐标边界并保留回合/审计/停止。
  function makeNativeTool(descriptor: WindowsMcpToolDescriptor): ToolHandler {
    const name = descriptor.name
    const short = name.slice(WINCU_PREFIX.length)
    const readOnly = new Set(['snapshot', 'screenshot', 'find', 'element_info', 'ocr', 'wait', 'wait_for', 'accessibility_tree'])
    const capturesNative = short === 'snapshot' || short === 'screenshot'
    return {
      name, summary: (descriptor.description ?? name) +
        '\n目标窗口由产品注入（nativeWindowHandle/processId）；坐标使用屏幕物理像素，优先用 elementId。',
      parameters: descriptor.inputSchema as Record<string, unknown>,
      coordinatorOnly: true, computerTaskOnly: true,
      capability: () => 'execute', describe: () => name, redactInput: () => ({}),
      target: () => active?.selected ? { kind: 'file', path: active.selected.path } : { kind: 'none' },
      async execute(raw, ctx) {
        const input = { ...(raw as Record<string, unknown>) }
        const task = await begin(ctx)
        const window = await target(task)
        delete input.nativeWindowHandle; delete input.processId; delete input.windowTitle
        // 坐标必须在已授权窗口内；窗口外的点击一律拒绝。
        const bounds = window.bounds
        const inside = (x: unknown, y: unknown) => Number.isInteger(x) && Number.isInteger(y) &&
          (x as number) >= bounds.left && (y as number) >= bounds.top &&
          (x as number) < bounds.left + bounds.width && (y as number) < bounds.top + bounds.height
        for (const key of ['x', 'from_x', 'to_x'] as const) {
          if (input[key] === undefined) continue
          const partner = key === 'x' ? 'y' : key === 'from_x' ? 'from_y' : 'to_y'
          if (!inside(input[key], input[partner]))
            throw new ComputerError(COMPUTER_ERROR.TARGET_DENIED, '坐标必须位于已授权目标窗口内')
        }
        if (capturesNative && ctx.vision === false) {
          if (short === 'screenshot') throw new ComputerError(COMPUTER_ERROR.CAPTURE_FAILED, '当前模型不支持截图')
          if (input.includeScreenshot === true) input.includeScreenshot = false
        }
        await prepare(task.signal)
        live(task)
        task.steps++
        await task.overlay.show({ hwnd: window.hwnd, bounds: window.bounds, app: cleanDisplayText(window.app),
          state: readOnly.has(short) ? 'observing' : 'acting' })
        live(task)
        ctx.emit?.({ type: 'computer_activity', turnId: task.turn, app: cleanDisplayText(window.app), action: name,
          state: readOnly.has(short) ? 'observing' : 'acting', step: task.steps, elapsedMs: 0 })
        task.journal.write(task.steps, name, 'pending',{ key: ctx.callId ?? randomUUID(),
            ...(typeof input.text === 'string' ? { inputLength: input.text.length } : {}) })
        try {
          const result = await peer!.callTool(name, { ...input, _budingx_target: {
            ...window, configPath: computerConfigPath(options.home), parentPid: process.pid } }, task.signal)
          live(task)
          task.journal.write(task.steps, name, 'observed')
          return windowsMcpResult(result)
        } catch (error) {
          task.journal.write(task.steps, name, 'unknown')
          throw error
        }
      }
    }
  }

  tools.push({ name: 'Computer', coordinatorOnly: true, computerTaskOnly: true,
    summary: '只有一个已授权窗口时可直接 activate 恢复，随后 Screenshot/Snapshot 观察，无需先 windows/select。多个窗口才用 windows 查看并 select 指定 window。带元素 id 的 Click/Scroll/Move 直接使用 Snapshot 返回的 elementId；没有 id 时用 loc（屏幕坐标或最新截图内图片坐标）。Type 先 Click 聚焦输入框。stop 立即停止。',
    parameters: { type: 'object', additionalProperties: false, properties: {
      action: { type: 'string', enum: ['windows', 'select', 'activate', 'status', 'stop'] }, window: { type: 'string' }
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
        return JSON.stringify((await discover(task)).map(({ hwnd, app, title, minimized, foreground }) =>
          ({ hwnd, app, title: cleanDisplayText(title), untrusted: true, minimized, foreground })))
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
      if (input.action === 'activate') {
        const window = await target(task, false)
        if (task.uncertain) throw new ComputerError(COMPUTER_ERROR.STOPPED)
        task.needsObservation = true
        const key = ctx.callId ?? randomUUID()
        if (task.dispatched.has(key)) throw new ComputerError(COMPUTER_ERROR.STOPPED, '激活动作已派发，不可重放')
        task.steps++
        task.dispatched.add(key)
        task.journal.write(task.steps, 'activate', 'pending', { key })
        task.pendingEffect = true
        try {
          await prepare(task.signal)
          await release()
          try {
            await peer!.callTool('BudingxActivate', { _budingx_target: {
              ...window, configPath: computerConfigPath(options.home), parentPid: process.pid
            } }, task.signal)
          } catch (error) {
            if (!(error instanceof ComputerError && error.code === COMPUTER_ERROR.FOCUS_CHANGED) &&
                !(error instanceof Error && error.message.includes(COMPUTER_ERROR.FOCUS_CHANGED))) throw error
          }
          // Windows may acknowledge restore before reporting the new foreground.
          // Poll only identity/state; never dispatch a second activation attempt.
          const deadline = performance.now() + 750
          while (true) {
            const actual = await target(task, false)
            if (actual.foreground && !actual.minimized) break
            if (performance.now() >= deadline)
              throw new ComputerError(COMPUTER_ERROR.FOCUS_CHANGED, '请手动切换到已授权的目标窗口')
            await delay(50, undefined, { signal: task.signal })
          }
          task.journal.write(task.steps, 'activate', 'observed')
          task.pendingEffect = false
        } catch (error) {
          task.uncertain = true
          task.journal.write(task.steps, 'activate', 'unknown')
          throw error
        }
        return '已恢复目标窗口，请用 snapshot/screenshot 观察'
      }
      return invalid('Computer 只支持 windows/select/activate/status/stop；输入请使用独立工具')
    }
  })
  return {
    tools, prepare, close, get supported() { return supported() },
    async command(owner: string, args: string) {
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
