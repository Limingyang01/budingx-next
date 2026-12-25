// macOS Computer Use 执行层：私有 Swift helper 的行分隔 JSON 客户端、工具描述与 native driver。
// 源码/来源与许可见 src/computer/macos/engine/PROVENANCE.md；运行时不需要 Swift 工具链或上游包。
import { randomUUID } from 'node:crypto'
import type { ComputerOverlay } from './overlay.js'
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { accessSync, constants, existsSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'
import { dataRoot } from '../storage/paths.js'
import { applicationPath } from './application-inventory.js'
import type {
  ComputerDriver, DesktopAction, DesktopSnapshot, DesktopWindow, Display, Screenshot, StopReceipt
} from './driver.js'
import { COMPUTER_ERROR, ComputerError } from './errors.js'
import type { WindowsMcpConnection, WindowsMcpToolDescriptor } from './windows-mcp.js'
import { COMPUTER_NATIVE_PREFIX, WINCU_NATIVE_TOOLS } from './wincu.js'

type HelperContentBlock = { type: string; text?: string; mimeType?: string; data?: string }
type HelperResult = { content?: HelperContentBlock[] }
type HelperReply = { id?: unknown; ok?: unknown; result?: unknown; error?: { code?: unknown; message?: unknown; receipt?: unknown } | null }
type Pending = {
  resolve: (value: HelperResult) => void
  reject: (error: ComputerError) => void
  timer: NodeJS.Timeout
  cleanup: () => void
}

const maxFrame = 64 * 1024 * 1024
const envAllowlist = /^(PATH|HOME|USER|LOGNAME|TMPDIR|TMP|TEMP|LANG|LC_.*|__CF_USER_TEXT_ENCODING|SHELL)$/i

function cleanText(value: unknown, max = 300): string {
  return typeof value === 'string' ? value.replace(/[\p{Cc}\p{Cf}]/gu, ' ').slice(0, max) : ''
}

function helperError(error: { code?: unknown; message?: unknown } | null | undefined): ComputerError {
  const code = typeof error?.code === 'string' ? error.code : ''
  switch (code) {
    case 'not_dispatched': return new ComputerError(COMPUTER_ERROR.NOT_DISPATCHED, undefined, 'native_refused')
    case 'input_unknown': return new ComputerError(COMPUTER_ERROR.EFFECT_UNCONFIRMED)
    case 'permission': return new ComputerError(COMPUTER_ERROR.PERMISSION_MODE)
    case 'timeout': return new ComputerError(COMPUTER_ERROR.ACTION_TIMEOUT)
    case 'invalid': return new ComputerError(COMPUTER_ERROR.INVALID_INPUT)
    case 'not_found': return new ComputerError(COMPUTER_ERROR.STALE_ELEMENT)
    case 'unsupported': return new ComputerError(COMPUTER_ERROR.UNSUPPORTED)
    case 'protected': return new ComputerError(COMPUTER_ERROR.TARGET_DENIED)
    case 'no_text_receiver': return new ComputerError(COMPUTER_ERROR.NOT_DISPATCHED,
      '文字未输入。先重新观察并定位可编辑控件。如果要搜索，可单独按 Cmd+F 后观察搜索框。不要重复相同的点击和输入。', 'no_text_receiver')
    case 'focus': return new ComputerError(COMPUTER_ERROR.FOCUS_CHANGED)
    case 'hit_window':
    case 'hit_owner':
    case 'hit_bounds':
    case 'hit_outside':
    case 'hit_missing':
    case 'hit_sheet':
    case 'hit_stop':
      return new ComputerError(COMPUTER_ERROR.POINT_COVERED, undefined, code)
    case 'covered': return new ComputerError(COMPUTER_ERROR.POINT_COVERED)
    case 'stopped': return new ComputerError(COMPUTER_ERROR.STOPPED)
    case 'ocr': return new ComputerError(COMPUTER_ERROR.ENGINE_ERROR, '文字识别不可用，请查看辅助功能树或截图', 'ocr_unavailable')
    case 'activation': return new ComputerError(COMPUTER_ERROR.FOCUS_CHANGED, 'macOS 未确认目标窗口置前，请先检查当前桌面空间。')
    case 'window_check': return new ComputerError(COMPUTER_ERROR.OPEN_MANUALLY,
      '无法完成窗口控件检查，请重新核对主窗口。', 'window_check_unavailable')
    case 'manual': return new ComputerError(COMPUTER_ERROR.OPEN_MANUALLY)
    case 'overlay': return new ComputerError(COMPUTER_ERROR.NOT_DISPATCHED,
      '控制浮层未就绪或操作已暂停，请重新观察当前窗口。', 'overlay_not_ready')
    default: return new ComputerError(COMPUTER_ERROR.ENGINE_ERROR)
  }
}

function parseText(result: HelperResult | undefined): Record<string, unknown> | undefined {
  const block = result?.content?.find(item => item?.type === 'text' && typeof item.text === 'string')
  if (!block?.text) return undefined
  try {
    const parsed = JSON.parse(block.text) as unknown
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? parsed as Record<string, unknown> : undefined
  } catch {
    return undefined
  }
}

function textContent(value: Record<string, unknown>): HelperResult {
  return { content: [{ type: 'text', text: JSON.stringify(value) }] }
}

export class MacHelperClient {
  private child: ChildProcessWithoutNullStreams
  private pending = new Map<number, Pending>()
  private nextId = 0
  private buffer = ''
  private failure?: ComputerError
  private closed = false
  readonly exited: Promise<void>
  readonly command: string

  constructor(command: string, args: string[], env: Record<string, string>, private readonly timeoutMs = 60_000) {
    this.command = command
    this.child = spawn(command, args, { stdio: ['pipe', 'pipe', 'pipe'], env, windowsHide: true })
    this.exited = new Promise(resolve => this.child.once('close', resolve))
    this.child.stderr.resume()
    this.child.stdout.setEncoding('utf8')
    this.child.stdout.on('data', (chunk: string) => this.receive(chunk))
    this.child.stdin.on('error', () => this.terminate(new ComputerError(COMPUTER_ERROR.HELPER_CRASHED)))
    this.child.once('error', () => this.terminate(new ComputerError(COMPUTER_ERROR.HELPER_CRASHED)))
    this.child.once('exit', () => this.terminate(new ComputerError(COMPUTER_ERROR.HELPER_CRASHED)))
    this.child.unref()
    ;(this.child.stdin as { unref?: () => void }).unref?.()
    ;(this.child.stdout as { unref?: () => void }).unref?.()
  }

  private generation = 0
  private surface?: { taskId: string; generation: number; seq: number; stop(): void; takeover(): void }
  private negotiated = false
  permissionSummary = ''

  async handshake(signal?: AbortSignal) {
    const info = parseText(await this.request('ping', {}, signal))
    const grant = (key: string) => info?.[key] === true ? '已授权' : info?.[key] === false ? '未授权' : '未知'
    this.permissionSummary = '辅助功能' + grant('accessibility') + '，屏幕录制' + grant('screenRecording') +
      '，输入投递' + grant('postEvent')
    this.negotiated = info?.version === 2 && info.overlay === true
    return this.negotiated
  }

  overlay(onStop: () => void, accent?: string, takeover = onStop): ComputerOverlay {
    const task = { taskId: randomUUID(), generation: ++this.generation, seq: 0, stop: onStop, takeover }
    let closed = false
    let ready: Promise<void> | undefined
    const send = async (op: string, extra = {}) => {
      const { taskId, generation } = task
      const result = parseText(await this.request(op, { taskId, generation, seq: ++task.seq, ...extra }, undefined, 3000))
      if (result?.ok !== true) throw new ComputerError(COMPUTER_ERROR.HELPER_CRASHED)
    }
    const prepare = async () => {
      if (closed || this.failed) throw new ComputerError(COMPUTER_ERROR.STOPPED)
      if (!this.negotiated) throw new ComputerError(COMPUTER_ERROR.UNSUPPORTED, '请更新 macOS 桌面组件以启用停止按钮')
      if (this.surface && this.surface !== task) throw new ComputerError(COMPUTER_ERROR.BUSY)
      this.surface = task
      await (ready ??= send('overlayPrepare'))
    }
    return {
      prepare,
      show: async ({ bounds, state }) => {
        await prepare()
        if (closed || this.surface !== task) throw new ComputerError(COMPUTER_ERROR.STOPPED)
        await send('overlayShow', { bounds, state, accent: /^#[0-9a-f]{6}$/i.test(accent ?? '') ? accent : undefined })
      },
      close: async () => {
        closed = true
        if (this.surface !== task) return
        this.surface = undefined
        if (!this.failed) await send('overlayClose')
      },
    }
  }

  get pendingCount() { return this.pending.size }
  get failed() { return this.failure !== undefined || this.closed }

  request(op: string, params: Record<string, unknown>, signal?: AbortSignal, timeoutMs = this.timeoutMs): Promise<HelperResult> {
    if (this.failure) return Promise.reject(this.failure)
    if (signal?.aborted) return Promise.reject(new ComputerError(COMPUTER_ERROR.STOPPED))
    const id = ++this.nextId
    return new Promise<HelperResult>((resolve, reject) => {
      const onAbort = () => {
        const pending = this.pending.get(id)
        if (!pending) return
        this.pending.delete(id)
        clearTimeout(pending.timer)
        pending.cleanup()
        pending.reject(new ComputerError(COMPUTER_ERROR.STOPPED))
        this.terminate(new ComputerError(COMPUTER_ERROR.STOPPED))
      }
      const timer = setTimeout(() => {
        const pending = this.pending.get(id)
        if (!pending) return
        this.pending.delete(id)
        pending.cleanup()
        pending.reject(new ComputerError(COMPUTER_ERROR.ACTION_TIMEOUT))
        this.terminate(new ComputerError(COMPUTER_ERROR.ACTION_TIMEOUT))
      }, timeoutMs)
      const cleanup = () => signal?.removeEventListener('abort', onAbort)
      signal?.addEventListener('abort', onAbort, { once: true })
      this.pending.set(id, { resolve, reject, timer, cleanup })
      try {
        this.child.stdin.write(JSON.stringify({ id, op, params }) + '\n')
      } catch {
        this.pending.delete(id)
        clearTimeout(timer)
        cleanup()
        reject(new ComputerError(COMPUTER_ERROR.HELPER_CRASHED))
        this.terminate(new ComputerError(COMPUTER_ERROR.HELPER_CRASHED))
      }
    })
  }

  close(): Promise<void> {
    if (!this.closed) {
      this.closed = true
      this.cancel(new ComputerError(COMPUTER_ERROR.STOPPED))
      try { this.child.stdin.end() } catch { /* already closed */ }
      // Keep the deadline referenced while close() awaits exit; an unref'd timer can
      // let Node exit with an unsettled await if the helper does not observe EOF promptly.
      const deadline = setTimeout(() => this.child.kill(), 750)
      this.exited.finally(() => clearTimeout(deadline))
    }
    return this.exited
  }

  terminate(error: ComputerError) {
    const active = this.surface
    this.surface = undefined
    this.cancel(error)
    try { this.child.kill() } catch { /* already exited */ }
    if (!this.closed && error.code !== COMPUTER_ERROR.STOPPED) active?.stop()
  }

  private cancel(error: ComputerError) {
    this.failure ??= error
    for (const request of this.pending.values()) {
      clearTimeout(request.timer)
      request.cleanup()
      request.reject(this.failure)
    }
    this.pending.clear()
  }

  private receive(chunk: string) {
    if (this.failure) return
    this.buffer += chunk
    let end: number
    while ((end = this.buffer.indexOf('\n')) !== -1) {
      const line = this.buffer.slice(0, end).replace(/\r$/, '')
      this.buffer = this.buffer.slice(end + 1)
      if (line.length > maxFrame) { this.terminate(new ComputerError(COMPUTER_ERROR.HELPER_CRASHED)); return }
      let reply: HelperReply
      try { reply = JSON.parse(line) as HelperReply } catch { this.terminate(new ComputerError(COMPUTER_ERROR.HELPER_CRASHED)); return }
      if (reply && typeof reply === 'object' && 'event' in reply) {
        const frame = reply as Record<string, unknown>
        if (!this.negotiated || line.length > 256 || Object.keys(frame).length !== 5 ||
            frame.event !== 'stop' || (frame.source !== 'button' && frame.source !== 'takeover') ||
            typeof frame.taskId !== 'string' || !/^[a-f0-9-]{36}$/i.test(frame.taskId) ||
            !Number.isSafeInteger(frame.generation) || Number(frame.generation) < 0 ||
            !Number.isSafeInteger(frame.seq) || Number(frame.seq) < 1) {
          this.terminate(new ComputerError(COMPUTER_ERROR.HELPER_CRASHED))
          return
        }
        const task = this.surface
        if (!task || frame.taskId !== task.taskId || frame.generation !== task.generation || frame.seq !== task.seq) continue
        this.terminate(new ComputerError(COMPUTER_ERROR.STOPPED))
        if (frame.source === 'takeover') task.takeover()
        else task.stop()
        return
      }
      if (!Number.isSafeInteger(reply?.id) || typeof reply?.ok !== 'boolean') {
        this.terminate(new ComputerError(COMPUTER_ERROR.HELPER_CRASHED))
        return
      }
      const id = reply.id as number
      if (id <= 0) continue
      const request = this.pending.get(id)
      if (!request) {
        // An abandoned request may finish after stop/timeout; ignore its late reply.
        continue
      }
      this.pending.delete(id)
      clearTimeout(request.timer)
      request.cleanup()
      if (reply.ok) {
        const result = (reply.result && typeof reply.result === 'object')
          ? reply.result as HelperResult : {}
        request.resolve(result)
      } else {
        const error = helperError(reply.error)
        if (reply.error?.receipt) error.engineReceipt = reply.error.receipt
        request.reject(error)
      }
    }
    if (this.buffer.length > maxFrame) this.terminate(new ComputerError(COMPUTER_ERROR.HELPER_CRASHED))
  }
}

const windowTargetFields = {
  x: { type: 'integer', description: '窗口内或当前屏幕逻辑点 X；配合 coordinateSpace=image 时传最新截图像素。' },
  y: { type: 'integer', description: '窗口内或当前屏幕逻辑点 Y；配合 coordinateSpace=image 时传最新截图像素。' },
}

const dispatchField = { type: 'string', enum: ['auto', 'foreground'], default: 'auto' }

/** Model-facing tool surface. Names and parameters are shared with the Windows backend. */
export function macComputerToolDescriptors(): WindowsMcpToolDescriptor[] {
  const names = [...WINCU_NATIVE_TOOLS]
  const descriptors: WindowsMcpToolDescriptor[] = []
  for (const short of names) {
    let description = '操作已授权的电脑窗口；需要先在 /computer-permissions 开启 Computer Use 并授权应用。'
    let inputSchema: Record<string, unknown> = { type: 'object', additionalProperties: false, properties: {} }
    switch (short) {
      case 'snapshot':
        description = '观察授权窗口：返回可访问元素（elementId/role/label/bounds）并可附带窗口截图。'
        inputSchema = { type: 'object', additionalProperties: false, properties: {
          includeScreenshot: { type: 'boolean', default: true },
          maxDepth: { type: 'integer', minimum: 0, maximum: 12, default: 12 },
          maxNodes: { type: 'integer', minimum: 1, maximum: 2000, default: 1000 },
        } }
        break
      case 'screenshot':
        description = '截取授权窗口图像，不读取 UI 树。'
        inputSchema = { type: 'object', additionalProperties: false, properties: {
        } }
        break
      case 'accessibility_tree':
        description = '只读取授权窗口的可访问性树与元素 ID，不截图。'
        inputSchema = { type: 'object', additionalProperties: false, properties: {
          maxDepth: { type: 'integer', minimum: 0, maximum: 12, default: 12 },
          maxNodes: { type: 'integer', minimum: 1, maximum: 3000, default: 1000 },
        } }
        break
      case 'find':
        description = '按文字或角色查找授权窗口中的元素；未找到时可回退到屏幕文字识别。'
        inputSchema = { type: 'object', additionalProperties: false, required: ['query'], properties: {
          query: { type: 'string' },
          controlType: { type: 'string' },
          ocrFallback: { type: 'boolean', default: true },
          maxDepth: { type: 'integer', minimum: 0, maximum: 12, default: 12 },
          maxNodes: { type: 'integer', minimum: 1, maximum: 5000, default: 1000 },
          maxResults: { type: 'integer', minimum: 1, maximum: 200, default: 25 },
        } }
        break
      case 'element_info':
        description = '返回元素信息（elementId 或坐标命中元素）。'
        inputSchema = { type: 'object', additionalProperties: false, properties: {
          elementId: { type: 'string' }, ...windowTargetFields,
        } }
        break
      case 'click':
        description = '点击授权窗口内的元素或坐标。'
        inputSchema = { type: 'object', additionalProperties: false, properties: {
          elementId: { type: 'string' }, ...windowTargetFields,
          button: { type: 'string', enum: ['left', 'right', 'middle'], default: 'left' },
          dispatch: dispatchField,
        } }
        break
      case 'double_click':
        description = '双击授权窗口内的元素或坐标。'
        inputSchema = { type: 'object', additionalProperties: false, properties: {
          elementId: { type: 'string' }, ...windowTargetFields,
          button: { type: 'string', enum: ['left'], default: 'left' },
          dispatch: dispatchField,
        } }
        break
      case 'move':
        description = '移动指针到授权窗口内的坐标。'
        inputSchema = { type: 'object', additionalProperties: false, required: ['x', 'y'], properties: {
          ...windowTargetFields,
        } }
        break
      case 'drag':
        description = '在授权窗口内用左键从起点直线拖到终点。'
        inputSchema = { type: 'object', additionalProperties: false, required: ['path'], properties: {
          path: { type: 'array', minItems: 2, maxItems: 2, items: { type: 'object', required: ['x', 'y'], additionalProperties: false,
            properties: { x: { type: 'integer' }, y: { type: 'integer' } } } },
          button: { type: 'string', enum: ['left'], default: 'left' },
        } }
        break
      case 'scroll':
        description = '滚动授权窗口内的元素或坐标。'
        inputSchema = { type: 'object', additionalProperties: false, properties: {
          elementId: { type: 'string' }, ...windowTargetFields,
          deltaY: { type: 'integer', default: 480 },
          deltaX: { type: 'integer', default: 0 },
        } }
        break
      case 'type_text':
        description = '向授权窗口当前焦点控件输入文字。'
        inputSchema = { type: 'object', additionalProperties: false, required: ['text'], properties: {
          text: { type: 'string' },
        } }
        break
      case 'keypress':
        description = '向授权窗口发送按键或组合键。'
        inputSchema = { type: 'object', additionalProperties: false, required: ['keys'], properties: {
          keys: { type: 'array', minItems: 1, maxItems: 8, items: { type: 'string' } },
          thenKeys: { type: 'array', minItems: 1, maxItems: 19,
            items: { type: 'array', minItems: 1, maxItems: 8, items: { type: 'string' } } },
          intervalMs: { type: 'integer', minimum: 0, maximum: 500, default: 60 },
          dispatch: { type: 'string', enum: ['foreground'], default: 'foreground' },
        } }
        break
      case 'focus':
        description = '把键盘焦点设置到授权窗口中的元素。'
        inputSchema = { type: 'object', additionalProperties: false, required: ['elementId'], properties: {
          elementId: { type: 'string' },
        } }
        break
      case 'invoke':
        description = '触发授权窗口中元素的可访问性动作。'
        inputSchema = { type: 'object', additionalProperties: false, required: ['elementId'], properties: {
          elementId: { type: 'string' },
          action: { type: 'string', enum: ['default', 'expand', 'collapse', 'scroll_into_view'], default: 'default' },
        } }
        break
      case 'set_value':
        description = '设置授权窗口中可写元素的值。'
        inputSchema = { type: 'object', additionalProperties: false, required: ['elementId', 'value'], properties: {
          elementId: { type: 'string' },
          value: { type: 'string' },
        } }
        break
      case 'activate_window':
        description = '激活授权目标窗口。'
        inputSchema = { type: 'object', additionalProperties: false, properties: {} }
        break
      case 'wait':
        description = '等待一段短暂时间后再观察界面。'
        inputSchema = { type: 'object', additionalProperties: false, properties: {
          milliseconds: { type: 'integer', minimum: 1, maximum: 30000, default: 500 },
        } }
        break
      case 'ocr':
        description = '识别授权窗口内可见文字，不改变焦点。'
        inputSchema = { type: 'object', additionalProperties: false, properties: {
          includeScreenshot: { type: 'boolean', default: false },
          query: { type: 'string' },
        } }
        break
      case 'wait_for':
        description = '仅在当前授权窗口内等待窗口标题、元素或文字出现/消失。'
        inputSchema = { type: 'object', additionalProperties: false, properties: {
          condition: { type: 'string', enum: ['window', 'element', 'text'], default: 'window' },
          query: { type: 'string' },
          controlType: { type: 'string' },
          appear: { type: 'boolean', default: true },
          timeoutMs: { type: 'integer', minimum: 100, maximum: 60000, default: 5000 },
          intervalMs: { type: 'integer', minimum: 50, maximum: 5000, default: 250 },
          maxDepth: { type: 'integer', minimum: 0, maximum: 12, default: 12 },
          maxNodes: { type: 'integer', minimum: 1, maximum: 5000, default: 1000 },
        } }
        break
      case 'close_window':
        description = '关闭授权目标窗口。'
        inputSchema = { type: 'object', additionalProperties: false, properties: {} }
        break
      case 'move_window':
        description = '移动授权目标窗口到屏幕坐标，不激活窗口。'
        inputSchema = { type: 'object', additionalProperties: false, required: ['x', 'y'], properties: {
          x: { type: 'integer' },
          y: { type: 'integer' },
        } }
        break
      default:
        break
    }
    descriptors.push({ name: COMPUTER_NATIVE_PREFIX + short, description, inputSchema })
  }
  return descriptors
}

const macDescriptors = macComputerToolDescriptors()

type EngineOptions = {
  home?: string
  platform?: NodeJS.Platform
  /** Test hook: override the helper executable. */
  helperCommand?: string
  helperArgs?: string[]
  dataDir?: string
  requestTimeoutMs?: number
}

function helperEnvironment(options: EngineOptions): Record<string, string> {
  const env: Record<string, string> = {}
  for (const [name, value] of Object.entries(process.env)) {
    if (value !== undefined && envAllowlist.test(name)) env[name] = value
  }
  if (options.helperCommand) {
    for (const [name, value] of Object.entries(process.env)) {
      if (value !== undefined && name.startsWith('FIXTURE_')) env[name] = value
    }
  }
  const dataDir = options.dataDir ?? join(dataRoot(options.home), 'computer', 'macos')
  mkdirSync(dataDir, { recursive: true, mode: 0o700 })
  env.BUDINGX_COMPUTER_DATA_DIR = dataDir
  return env
}

function resolveHelperCommand(options: EngineOptions): { command: string; args: string[] } {
  if (options.helperCommand) return { command: options.helperCommand, args: options.helperArgs ?? [] }
  if ((options.platform ?? process.platform) !== 'darwin') {
    throw new ComputerError(COMPUTER_ERROR.UNSUPPORTED)
  }
  const helper = fileURLToPath(new URL('./macos/budingx-computer-helper', import.meta.url))
  if (!existsSync(helper)) throw new ComputerError(COMPUTER_ERROR.HELPER_CRASHED, '缺少执行组件，请重新安装 Budingx')
  return { command: helper, args: [] }
}

function windowParams(args: Record<string, unknown>, target: DesktopWindow): Record<string, unknown> {
  const params: Record<string, unknown> = { ...args }
  params.windowId = Number(target.hwnd)
  if (target.ownerHwnd) params.ownerWindowId = Number(target.ownerHwnd)
  if (target.windowRole) params.windowRole = target.windowRole
  if (target.filePicker !== undefined) params.filePicker = target.filePicker
  params.pid = target.pid
  params.processStartedAt = target.processStartedAt
  params.app = target.app
  params.appPath = target.path
  params.title = target.title
  params.bounds = { x: target.bounds.left, y: target.bounds.top, width: target.bounds.width, height: target.bounds.height }
  return params
}

function mapWindow(raw: unknown): DesktopWindow | undefined {
  const item = raw as Record<string, unknown>
  const bounds = item?.bounds as Record<string, unknown> | undefined
  if (!item) return
  const x = Number(item.windowId), pid = Number(item.pid)
  const left = Number(bounds?.x), top = Number(bounds?.y)
  const width = Number(bounds?.width), height = Number(bounds?.height)
  if (![x, pid, left, top, width, height].every(Number.isFinite) || !Number.isSafeInteger(x) || !Number.isSafeInteger(pid) || x <= 0 || pid <= 0 || width <= 0 || height <= 0) return
  if (typeof item.app !== 'string' || typeof item.path !== 'string') return
  const normalizedPath = applicationPath(item.path, 'darwin')
  if (!normalizedPath) return
  return {
    hwnd: String(Math.trunc(x)),
    ...(Number.isSafeInteger(item.ownerWindowId) && Number(item.ownerWindowId) > 0 && item.ownerWindowId !== x
      ? { ownerHwnd: String(item.ownerWindowId) } : {}),
    ...(item.windowRole === 'window' || item.windowRole === 'sheet' || item.windowRole === 'dialog'
      ? { windowRole: item.windowRole } : {}),
    ...(item.focusSource === 'axWindow' || item.focusSource === 'axElement' ? { focusSource: item.focusSource } : {}),
    ...(typeof item.focusedSearch === 'boolean' ? { focusedSearch: item.focusedSearch } : {}),
    ...(typeof item.mainWindow === 'boolean' ? { mainWindow: item.mainWindow } : {}),
    ...(typeof item.preferredWindow === 'boolean' ? { preferredWindow: item.preferredWindow } : {}),
    ...(typeof item.onScreen === 'boolean' ? { onScreen: item.onScreen } : {}),
    ...(typeof item.filePicker === 'boolean' ? { filePicker: item.filePicker } : {}),
    pid,
    processStartedAt: String(item.processStartedAt ?? '0'),
    app: item.app,
    path: normalizedPath,
    title: typeof item.title === 'string' ? item.title : '',
    bounds: { left: Math.round(left), top: Math.round(top), width: Math.round(width), height: Math.round(height) },
    foreground: item.foreground === true,
    minimized: item.minimized === true,
  }
}

function mapDisplay(raw: unknown): Display | undefined {
  const item = raw as Record<string, unknown>
  const bounds = item?.bounds as Record<string, unknown> | undefined
  const workArea = item?.workArea as Record<string, unknown> | undefined
  const rect = (value: Record<string, unknown> | undefined): { left: number; top: number; width: number; height: number } | undefined => {
    const left = Number(value?.x), top = Number(value?.y), width = Number(value?.width), height = Number(value?.height)
    if (![left, top, width, height].every(Number.isFinite) || width <= 0 || height <= 0) return
    return { left: Math.round(left), top: Math.round(top), width: Math.round(width), height: Math.round(height) }
  }
  const b = rect(bounds), w = rect(workArea)
  if (!b || !w) return
  return {
    id: String(item.id ?? ''),
    bounds: b,
    workArea: w,
    primary: item.primary === true,
    dpi: Number.isFinite(Number(item.dpi)) ? Number(item.dpi) : 72,
    scale: Number.isFinite(Number(item.scale)) ? Number(item.scale) : 1,
  }
}

async function checkMacPermissions(client: MacHelperClient, screen: boolean, input: boolean, signal?: AbortSignal) {
  const state = parseText(await client.request('permissions', {}, signal))
  if (state?.accessibility === false) throw new ComputerError(COMPUTER_ERROR.MAC_ACCESSIBILITY)
  if (screen && state?.screenRecording === false) throw new ComputerError(COMPUTER_ERROR.MAC_SCREEN_RECORDING)
  if (input && state?.postEvent === false) throw new ComputerError(COMPUTER_ERROR.MAC_POST_EVENT)
  if (state?.accessibility !== true || (screen && state.screenRecording !== true) || (input && state.postEvent !== true))
    throw new ComputerError(COMPUTER_ERROR.HELPER_CRASHED, '权限检查回执不完整')
}

class MacComputerDriver implements ComputerDriver {
  readonly platform = 'darwin'
  private client?: MacHelperClient
  private generation = 0

  constructor(private readonly options: EngineOptions) {}

  private ensure(): MacHelperClient {
    if (this.client && !this.client.failed) return this.client
    const { command, args } = resolveHelperCommand(this.options)
    this.client = new MacHelperClient(command, args, helperEnvironment(this.options), this.options.requestTimeoutMs)
    return this.client
  }

  private async request(op: string, params: Record<string, unknown>, signal?: AbortSignal): Promise<Record<string, unknown>> {
    const result = await this.ensure().request(op, params, signal)
    return parseText(result) ?? {}
  }

  overlay = (stop: () => void, _takeover?: () => void, accent?: string): ComputerOverlay => {
    const client = this.ensure()
    const overlay = client.overlay(stop, accent, _takeover)
    return { ...overlay, prepare: async () => { await client.handshake(); await overlay.prepare?.() } }
  }

  async prepare(): Promise<void> {
    await this.ensure().handshake()
  }

  async displays(): Promise<Display[]> {
    const data = await this.request('displays', {})
    return Array.isArray(data.displays) ? data.displays.map(mapDisplay).filter((item): item is Display => !!item) : []
  }

  async windows(pid?: number): Promise<DesktopWindow[]> {
    const data = await this.request('windows', pid === undefined ? {} : { pid })
    return Array.isArray(data.windows)
      ? data.windows.map(mapWindow).filter((item): item is DesktopWindow => !!item) : []
  }

  async inspectWindow(target: DesktopWindow): Promise<DesktopWindow | undefined> {
    return (await this.windows(target.pid)).find(window => window.hwnd === target.hwnd && window.pid === target.pid &&
      window.processStartedAt === target.processStartedAt && window.path === target.path)
  }

  async hasProtectedContent(target: DesktopWindow): Promise<boolean> {
    await checkMacPermissions(this.ensure(), false, false)
    const data = await this.request('hasProtectedContent', windowParams({}, target))
    if (data.ok !== true || typeof data.protected !== 'boolean')
      throw new ComputerError(COMPUTER_ERROR.HELPER_CRASHED)
    return data.protected
  }

  async screenshot(_target: DesktopWindow, _maxEdge = 1280): Promise<Screenshot> {
    throw new ComputerError(COMPUTER_ERROR.UNSUPPORTED)
  }

  async snapshot(_target: DesktopWindow, _maxNodes = 200): Promise<DesktopSnapshot> {
    throw new ComputerError(COMPUTER_ERROR.UNSUPPORTED)
  }

  async perform(_target: DesktopWindow, _action: DesktopAction): Promise<void> {
    throw new ComputerError(COMPUTER_ERROR.UNSUPPORTED)
  }

  async launch(_app: string): Promise<void> {
    throw new ComputerError(COMPUTER_ERROR.UNSUPPORTED)
  }

  async stop(): Promise<StopReceipt> {
    const client = this.client
    this.client = undefined
    const cancelled = client?.pendingCount ?? 0
    client?.terminate(new ComputerError(COMPUTER_ERROR.STOPPED))
    await client?.close().catch(() => undefined)
    return { generation: ++this.generation, cancelled, released: 0, stoppedAt: new Date().toISOString() }
  }

  async close(): Promise<void> {
    const client = this.client
    this.client = undefined
    if (client) {
      await client.close().catch(() => undefined)
      client.terminate(new ComputerError(COMPUTER_ERROR.STOPPED))
    }
  }
}

export function createMacComputerEngine(options: EngineOptions = {}) {
  const ensureAvailable = () => {
    const { command, args } = resolveHelperCommand(options)
    if (!options.helperCommand) {
      try { accessSync(command, constants.X_OK) }
      catch { throw new Error('Computer Use 执行组件不可执行，请重新安装 Budingx') }
    }
    return { command, args }
  }

  async function connect(signal?: AbortSignal): Promise<WindowsMcpConnection> {
    signal?.throwIfAborted()
    const { command, args } = ensureAvailable()
    const client = new MacHelperClient(command, args, helperEnvironment(options), options.requestTimeoutMs)
    let ready = false
    try {
      ready = await client.handshake(signal)
    } catch (error) {
      await client.close().catch(() => undefined)
      throw error
    }

    const callTool = async (name: string, rawArguments: unknown, callSignal?: AbortSignal): Promise<HelperResult> => {
      const raw = rawArguments && typeof rawArguments === 'object' && !Array.isArray(rawArguments)
        ? { ...(rawArguments as Record<string, unknown>) } : {}
      const target = raw._budingx_target as (DesktopWindow & { attachmentNavigation?: boolean }) | undefined
      delete raw._budingx_target
      if (name === 'ControlStatus') return { content: [] }
      if (name === 'BudingxSelectAttachment') {
        if (!target?.attachmentNavigation || !target.foreground || !target.filePicker ||
            !['sheet','dialog','window'].includes(target.windowRole ?? '') ||
            typeof raw.path !== 'string' || !raw.path || Object.keys(raw).length !== 1)
          throw new ComputerError(COMPUTER_ERROR.NOT_DISPATCHED)
        await checkMacPermissions(client, true, true, callSignal)
        return client.request('select_attachment', windowParams({ path: raw.path }, target), callSignal,
          options.requestTimeoutMs ?? 60_000)
      }
      if (name === 'BudingxActivate') {
        if (!target) throw new ComputerError(COMPUTER_ERROR.NO_WINDOW)
        await checkMacPermissions(client, false, false, callSignal)
        return await client.request('activate_window', windowParams({}, target), callSignal)
      }
      const prefix = name.startsWith(COMPUTER_NATIVE_PREFIX) ? COMPUTER_NATIVE_PREFIX : 'windows_computer_use_'
      const short = name.startsWith(prefix) ? name.slice(prefix.length) : name
      if (!WINCU_NATIVE_TOOLS.has(short)) {
        throw new ComputerError(COMPUTER_ERROR.TARGET_DENIED, '不支持的桌面工具')
      }
      if (!target) throw new ComputerError(COMPUTER_ERROR.NO_WINDOW)
      const timeoutMs = options.requestTimeoutMs ?? 60_000
      const paramsFor = (extra: Record<string, unknown> = {}) => windowParams({ ...raw, ...extra }, target)
      const schema = macDescriptors.find(tool => tool.name === COMPUTER_NATIVE_PREFIX + short)!.inputSchema as {
        properties: Record<string, { enum?: unknown[] }>
        required?: string[]
      }
      if (short === 'snapshot') delete raw.captureWindow // scopedInput forces this internally
      const invalid = Object.keys(raw).some(key => {
        if (!Object.hasOwn(schema.properties, key)) return true
        const choices = schema.properties[key]?.enum
        return choices && !choices.includes(raw[key])
      })
      if (invalid || schema.required?.some(key => raw[key] == null) ||
          (short === 'drag' && (!Array.isArray(raw.path) || raw.path.length !== 2))) {
        throw new ComputerError(COMPUTER_ERROR.NOT_DISPATCHED, '不支持的工具参数，请按工具说明重新选择', 'invalid_parameters')
      }
      const capture = short === 'screenshot' || short === 'ocr' || (short === 'snapshot' && raw.includeScreenshot !== false) ||
        (short === 'wait_for' && raw.condition === 'text')
      const inputEvent = ['click', 'double_click', 'move', 'drag', 'scroll', 'type_text', 'keypress'].includes(short)
      if (short !== 'wait' && !(short === 'wait_for' && (raw.condition ?? 'window') === 'window'))
        await checkMacPermissions(client, capture, inputEvent, callSignal)
      const selectedWindow = async () => {
        const data = parseText(await client.request('windows', { pid: target.pid }, callSignal))
        if (!Array.isArray(data?.windows)) throw new ComputerError(COMPUTER_ERROR.HELPER_CRASHED)
        return data.windows.map(mapWindow).find(item => item && item.hwnd === target.hwnd &&
          item.pid === target.pid && item.processStartedAt === target.processStartedAt &&
          item.path === target.path)
      }
      const keyboardTargetReady = async () => {
        const current = await selectedWindow()
        return current?.foreground && !current.minimized && current.title === target.title &&
          current.windowRole === target.windowRole && current.ownerHwnd === target.ownerHwnd &&
          current.filePicker === target.filePicker && current.focusedSearch === target.focusedSearch &&
          current.bounds.left === target.bounds.left && current.bounds.top === target.bounds.top &&
          current.bounds.width === target.bounds.width && current.bounds.height === target.bounds.height
      }
      if (short === 'type_text' && !await keyboardTargetReady()) {
        throw new ComputerError(COMPUTER_ERROR.NOT_DISPATCHED)
      }
      if (short === 'keypress') {
        const rest = raw.thenKeys ?? []
        if (!Array.isArray(rest) || rest.length > 19 ||
            [raw.keys, ...rest].some(keys => !Array.isArray(keys) || !keys.length || keys.length > 8 ||
              keys.some(key => typeof key !== 'string' || !key.trim()))) {
          throw new ComputerError(COMPUTER_ERROR.NOT_DISPATCHED)
        }
        const interval = Math.max(0, Math.min(500, Number(raw.intervalMs ?? 60)))
        let chordsSent = 0
        for (const keys of [raw.keys, ...rest]) {
          if (chordsSent) await delay(interval, undefined, { signal: callSignal })
          if (!await keyboardTargetReady()) {
            if (chordsSent) return textContent({ ok: true, chordsSent, verification: 'unconfirmed' })
            throw new ComputerError(COMPUTER_ERROR.NOT_DISPATCHED)
          }
          const requireSearchFocus = target.focusedSearch && keys.some((k: string) => /^(enter|return)$/i.test(k.trim()))
          const params = windowParams({ keys, ...(requireSearchFocus ? { requireSearchFocus } : {}),
            ...(target.attachmentNavigation && !rest.length ? { attachmentNavigation: true } : {}) }, target)
          const result = parseText(await client.request('keypress', params, callSignal, timeoutMs).catch(error => {
            // A refusal for a later chord cannot undo earlier dispatches.
            if (chordsSent && error instanceof ComputerError && (error.code === COMPUTER_ERROR.FOCUS_CHANGED ||
                error.code === COMPUTER_ERROR.INVALID_INPUT || error.code === COMPUTER_ERROR.NOT_DISPATCHED)) return textContent({})
            throw error
          }))
          if (result?.ok !== true || result.chordsSent !== 1)
            return textContent({ ok: true, chordsSent, verification: 'unconfirmed' })
          if (result.verification === 'unconfirmed')
            return textContent({ ok: true, chordsSent, verification: 'unconfirmed', receipt: result.receipt })
          chordsSent++
          if (!rest.length && result.receipt)
            return textContent({ ok: true, chordsSent, verification: result.verification, receipt: result.receipt })
        }
        return textContent({ ok: true, chordsSent })
      }
      if (short === 'wait') {
        const milliseconds = Math.max(1, Math.min(30_000, Number(raw.milliseconds) || 500))
        await delay(milliseconds, undefined, { signal: callSignal })
        return textContent({ ok: true, action: 'wait', milliseconds })
      }
      if (short === 'wait_for') {
        const condition = String(raw.condition ?? 'window')
        const query = typeof raw.query === 'string' ? raw.query : ''
        const appear = raw.appear !== false
        const timeout = Math.max(100, Math.min(60_000, Number(raw.timeoutMs) || 5000))
        const interval = Math.max(50, Math.min(5000, Number(raw.intervalMs) || 250))
        const deadline = performance.now() + timeout
        let observed = false
        while (true) {
          callSignal?.throwIfAborted()
          let matched: boolean | undefined
          if (condition === 'window') {
            const current = await selectedWindow()
            matched = !!current && (!query || current.title.includes(query) || current.app.includes(query))
          } else if (condition === 'element') {
            if (!query) throw new ComputerError(COMPUTER_ERROR.TARGET_DENIED, 'element 条件需要 query')
            const data = parseText(await client.request('find', paramsFor({
              query, ocrFallback: false, ...(raw.controlType ? { controlType: raw.controlType } : {})
            }), callSignal))
            if (Array.isArray(data?.matches) && (data.matches.length || data.truncated === false))
              matched = data.matches.length > 0
          } else if (condition === 'text') {
            if (!query) throw new ComputerError(COMPUTER_ERROR.TARGET_DENIED, 'text 条件需要 query')
            const data = parseText(await client.request('ocr', paramsFor({ query }), callSignal))
            if (Array.isArray(data?.lines) && (data.lines.length || data.complete === true)) matched = data.lines.length > 0
          } else {
            throw new ComputerError(COMPUTER_ERROR.TARGET_DENIED, '不支持的等待条件')
          }
          if (matched === appear) {
            observed = true
            break
          }
          if (performance.now() >= deadline) break
          await delay(interval, undefined, { signal: callSignal })
        }
        return textContent(observed
          ? { ok: true, condition, query, appear, verification: 'observed', timedOut: false }
          : { ok: true, condition, query, appear, timedOut: true, conclusive: false })
      }
      // A targeted background event does not establish keyboard focus.
      if (short === 'click' && target.foreground && !raw.elementId && (raw.button ?? 'left') === 'left' &&
          Number.isInteger(raw.x) && Number.isInteger(raw.y)) raw.dispatch = 'foreground'
      const searchInput = short === 'type_text' && target.focusedSearch
      return await client.request(short, paramsFor(searchInput ? { requireSearchFocus: true } : {}), callSignal, timeoutMs)
    }
    return {
      platformLabel: 'macOS',
      capabilitySummary: 'macOS · AX · 屏幕逻辑点，截图坐标用 image；后台输入受限，Chromium 控件可能不可见。' +
        '组件已连接，' + client.permissionSummary + '。' +
        (ready ? '支持浮层停止按钮或终端内 Esc' : '请更新桌面组件以启用停止按钮'),
      overlay: (stop, _takeover, accent) => client.overlay(stop, accent, _takeover),
      tools: macDescriptors,
      callTool,
      async close() { await client.close() },
    }
  }

  async function inventory(): Promise<import('./application-inventory.js').ComputerApplication[]> {
    const { listMacApplications } = await import('./macos-inventory.js')
    let running: { name: string; bundleId?: string; path: string; pid?: number }[] = []
    let client: MacHelperClient | undefined
    try {
      const { command, args } = ensureAvailable()
      client = new MacHelperClient(command, args, helperEnvironment(options), options.requestTimeoutMs)
      const data = parseText(await client.request('applications', {}))
      if (Array.isArray(data?.applications)) {
        running = (data.applications as Record<string, unknown>[]).map(item => ({
          name: typeof item.name === 'string' ? item.name : '',
          bundleId: typeof item.bundleId === 'string' ? item.bundleId : undefined,
          path: typeof item.path === 'string' ? item.path : '',
          pid: typeof item.pid === 'number' ? item.pid : undefined,
        }))
      }
    } catch {
      // inventory still lists installed bundles when the helper is unavailable
    } finally {
      if (client) await client.close().catch(() => undefined)
    }
    return listMacApplications(options.home, running)
  }

  async function launch(app: { path?: string; registered?: boolean }, signal?: AbortSignal): Promise<void> {
    if (!app.registered || !app.path || applicationPath(app.path, 'darwin') !== app.path)
      throw new ComputerError(COMPUTER_ERROR.TARGET_DENIED)
    const { command, args } = ensureAvailable()
    const client = new MacHelperClient(command, args, helperEnvironment(options), options.requestTimeoutMs)
    try {
      await checkMacPermissions(client, false, false, signal)
      const result = await client.request('launch', { path: app.path, activate: true }, signal)
      const data = parseText(result)
      if (data?.ok !== true || data.launched !== true) throw new ComputerError(COMPUTER_ERROR.OPEN_MANUALLY)
    } finally {
      await client.close().catch(() => undefined)
    }
  }

  return {
    catalog: { platformLabel: 'macOS' as const, tools: macDescriptors },
    connect,
    driver: () => new MacComputerDriver(options),
    inventory,
    launch,
    ensureAvailable,
  }
}
