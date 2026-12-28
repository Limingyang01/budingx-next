import { spawn } from 'node:child_process'
import type { Socket } from 'node:net'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Rectangle } from './driver.js'
import { COMPUTER_ERROR, ComputerError } from './errors.js'

const script = fileURLToPath(new URL('./helper/overlay-helper.ps1', import.meta.url))
const maxReplySize = 1024

export type ComputerOverlayState = 'observing' | 'acting' | 'paused'
type OverlayUpdate = { bounds: Rectangle; state: ComputerOverlayState; app: string; hwnd?: string }
export type ComputerOverlay = {
  prepare?(): Promise<void>
  show(update: OverlayUpdate): Promise<void>
  close(): Promise<void>
}

type Pending = {
  timer: NodeJS.Timeout
  resolve: () => void
  reject: (error: ComputerError) => void
}

class OverlayProcess {
  private readonly child = spawn(
    join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
    ['-NoProfile', '-NonInteractive', '-STA', '-ExecutionPolicy', 'Bypass', '-File', script],
    { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] }
  )
  private readonly pending = new Map<number, Pending>()
  private readonly exited = new Promise<void>(resolve => this.child.once('close', resolve))
  private nextId = 0
  private buffer = ''
  private ready = false
  private notified = false
  private takeoverEnabled = false
  private state?: ComputerOverlayState
  private closing?: Promise<void>
  private failure?: ComputerError

  constructor(private readonly onStop: () => void) {
    this.child.once('error', () => this.fail())
    this.child.once('exit', () => this.fail())
    this.child.stdin.on('error', () => this.fail())
    this.child.stdout.setEncoding('utf8')
    this.child.stdout.on('data', (chunk: string) => this.receive(chunk))
    this.child.stdout.once('end', () => this.fail())
    // The host can exit naturally. Closing its stdin pipe also ends the UI loop.
    this.child.unref()
    const input = this.child.stdin as Socket
    const output = this.child.stdout as Socket
    input.unref?.()
    output.unref?.()
  }

  prepare(): Promise<void> {
    return this.request({ prepare: true })
  }

  show(update: Omit<OverlayUpdate, 'app'> & { accent?: string }): Promise<void> {
    if (this.failure) return Promise.reject(this.failure)
    if (this.notified) return Promise.reject(new ComputerError(COMPUTER_ERROR.STOPPED))
    if (update.state === 'paused') this.takeoverEnabled = false
    else if (!this.state || this.state === 'paused') this.takeoverEnabled = true
    this.state = update.state
    return this.request(update)
  }

  private request(update: object): Promise<void> {
    if (this.failure) return Promise.reject(this.failure)
    if (this.notified) return Promise.reject(new ComputerError(COMPUTER_ERROR.STOPPED))
    const id = ++this.nextId
    return new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => this.fail(COMPUTER_ERROR.ACTION_TIMEOUT), 15_000)
      this.pending.set(id, { timer, resolve, reject })
      this.child.stdin.write(JSON.stringify({ id, ...update }) + '\n')
    })
  }

  close(): Promise<void> {
    if (this.closing) return this.closing
    this.rejectPending(new ComputerError(COMPUTER_ERROR.STOPPED))
    this.child.stdin.end()
    const deadline = setTimeout(() => this.child.kill(), 750)
    return this.closing = this.exited.finally(() => clearTimeout(deadline))
  }

  private receive(chunk: string) {
    if (this.failure) return
    this.buffer += chunk
    let end: number
    while ((end = this.buffer.indexOf('\n')) !== -1) {
      if (end > maxReplySize) return this.fail()
      const line = this.buffer.slice(0, end)
      this.buffer = this.buffer.slice(end + 1)
      this.handleReply(line)
      if (this.failure) return
    }
    if (this.buffer.length > maxReplySize) this.fail()
  }

  private handleReply(line: string) {
    let reply: { id?: number; event?: string }
    try {
      reply = JSON.parse(line)
    } catch {
      this.fail()
      return
    }
    if (reply?.event === 'stop') {
      this.notifyStop()
      return
    }
    if (reply?.event === 'takeover') {
      // Older helpers emitted takeover on ordinary physical input. It is not
      // a stop signal: only Esc, the stop button, revocation or the host can
      // stop the active task.
      this.takeoverEnabled = false
      return
    }
    const id = reply?.id
    if (typeof id !== 'number') return this.fail()
    const request = this.pending.get(id)
    if (!request) {
      this.fail()
      return
    }
    this.pending.delete(id)
    clearTimeout(request.timer)
    this.ready = true
    request.resolve()
  }

  private rejectPending(error: ComputerError) {
    this.failure ??= error
    for (const request of this.pending.values()) {
      clearTimeout(request.timer)
      request.reject(this.failure)
    }
    this.pending.clear()
  }

  private fail(code: typeof COMPUTER_ERROR.HELPER_CRASHED | typeof COMPUTER_ERROR.ACTION_TIMEOUT = COMPUTER_ERROR.HELPER_CRASHED) {
    if (this.failure) return
    this.rejectPending(new ComputerError(code))
    this.child.kill()
    if (this.ready) this.notifyStop()
  }

  private notifyStop() {
    if (this.notified) return
    this.notified = true
    this.takeoverEnabled = false
    this.onStop()
  }
}

export function createComputerOverlay(onStop: () => void, _onTakeover?: () => void, accent?: string): ComputerOverlay {
  if (process.platform === 'darwin') {
    const unavailable = async () => { throw new ComputerError(COMPUTER_ERROR.UNSUPPORTED, '请更新 macOS 桌面组件以启用停止按钮') }
    return { prepare: unavailable, show: unavailable, async close() {} }
  }
  let surface: OverlayProcess | undefined
  let closing: Promise<void> | undefined
  let generation = 0
  const themeAccent = /^#[0-9a-f]{6}$/i.test(accent ?? '') ? accent : undefined
  return {
    async prepare() {
      if (process.platform !== 'win32') throw new ComputerError(COMPUTER_ERROR.UNSUPPORTED)
      const generationAtEntry = generation
      if (closing) await closing
      if (generation !== generationAtEntry) throw new ComputerError(COMPUTER_ERROR.STOPPED)
      surface ??= new OverlayProcess(onStop)
      await surface.prepare()
    },
    async show({ bounds: { left, top, width, height }, state, hwnd }) {
      if (process.platform !== 'win32') throw new ComputerError(COMPUTER_ERROR.UNSUPPORTED)
      if (![left, top, width, height, left + width, top + height].every(value => Number.isInteger(value) &&
        value >= -0x80000000 && value <= 0x7fffffff) || width <= 0 || height <= 0 ||
        !['observing', 'acting', 'paused'].includes(state) || (hwnd !== undefined && !/^\d{1,18}$/.test(hwnd))) {
        throw new ComputerError(COMPUTER_ERROR.LIMIT_EXCEEDED)
      }
      const generationAtEntry = generation
      if (closing) await closing
      if (generation !== generationAtEntry) throw new ComputerError(COMPUTER_ERROR.STOPPED)
      surface ??= new OverlayProcess(onStop)
      return surface.show({ bounds: { left, top, width, height }, state, hwnd, accent: themeAccent })
    },
    close() {
      generation++
      const active = surface
      if (!active) return closing ?? Promise.resolve()
      surface = undefined
      return closing = active.close().finally(() => { closing = undefined })
    }
  }
}
