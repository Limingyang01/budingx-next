import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { COMPUTER_ERROR, ComputerError, computerErrorCode } from './errors.js'
import { createQuickScrollGate, isQuickTarget, matchesQuickTarget, quickScrollTimeoutMs } from './quick.js'
import type {
  ComputerDriver, DesktopAction, DesktopSnapshot, DesktopWindow, Display, FixtureWindow, Screenshot, StopReceipt
} from './driver.js'

const helper = fileURLToPath(new URL('./helper/windows-helper.ps1', import.meta.url))
const stopDeadlineMs = 1000
const maxFrame = 2 * 1024 * 1024
const stopped = () => new ComputerError(COMPUTER_ERROR.STOPPED)
const crashed = () => new ComputerError(COMPUTER_ERROR.HELPER_CRASHED)
const focusChanged = () => new ComputerError(COMPUTER_ERROR.FOCUS_CHANGED)

type Pending = {
  resolve: (value: unknown) => void
  reject: (error: ComputerError) => void
  timer: NodeJS.Timeout
}

class HelperChannel {
  private child: ChildProcessWithoutNullStreams
  private pending = new Map<number, Pending>()
  private nextId = 0
  private buffer = ''
  private failure?: ComputerError
  readonly exited: Promise<void>

  constructor(role: 'worker' | 'control') {
    const command = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
    this.child = spawn(command, [
      '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', helper, '-Role', role
    ], { windowsHide: true })
    this.exited = new Promise(resolve => this.child.once('close', resolve))
    this.child.stdout.setEncoding('utf8')
    this.child.stdout.on('data', (chunk: string) => this.receive(chunk))
    this.child.stderr.resume()
    this.child.stdin.on('error', () => this.terminate(crashed()))
    this.child.once('error', () => this.terminate(crashed()))
    this.child.once('exit', () => this.cancel(crashed()))
  }

  get pid() { return this.child.pid }
  get failed() { return this.failure !== undefined }
  get pendingCount() { return this.pending.size }

  request<T>(op: string, params: object, timeout: number): Promise<T> {
    if (this.failure) return Promise.reject(this.failure)
    const id = ++this.nextId
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => this.terminate(new ComputerError(COMPUTER_ERROR.ACTION_TIMEOUT)), timeout)
      this.pending.set(id, { resolve: value => resolve(value as T), reject, timer })
      this.child.stdin.write(JSON.stringify({ id, op, params }) + '\n')
    })
  }

  terminate(error: ComputerError) {
    this.cancel(error)
    this.child.kill()
  }

  private cancel(error: ComputerError) {
    this.failure ??= error
    for (const request of this.pending.values()) {
      clearTimeout(request.timer)
      request.reject(this.failure)
    }
    this.pending.clear()
  }

  private receive(chunk: string) {
    if (this.failure) return
    this.buffer += chunk
    let end: number
    while ((end = this.buffer.indexOf('\n')) !== -1) {
      const line = this.buffer.slice(0, end)
      this.buffer = this.buffer.slice(end + 1)
      try {
        if (line.length > maxFrame) throw crashed()
        const reply = JSON.parse(line)
        if (!Number.isSafeInteger(reply?.id) || typeof reply.ok !== 'boolean') throw crashed()
        const request = this.pending.get(reply.id)
        if (!request) throw crashed()
        clearTimeout(request.timer)
        this.pending.delete(reply.id)
        if (reply.ok) request.resolve(reply.result)
        else request.reject(new ComputerError(computerErrorCode(reply.error) ?? COMPUTER_ERROR.HELPER_CRASHED))
      } catch {
        this.terminate(crashed())
        return
      }
    }
    if (this.buffer.length > maxFrame) this.terminate(crashed())
  }
}

type Options = { platform?: NodeJS.Platform; startTimeoutMs?: number; actionTimeoutMs?: number }

type ScrollWatch = {
  channel: HelperChannel
  target: DesktopWindow
  signal: AbortSignal
  cancel: () => void
  armed: boolean
}

export class WindowsComputerDriver implements ComputerDriver {
  private control?: HelperChannel
  private worker?: HelperChannel
  private workerReady?: Promise<HelperChannel>
  private launches = 0
  private heartbeat?: NodeJS.Timeout
  private heartbeatPending = false
  private stopResult?: Promise<StopReceipt>
  private stopping = false
  private generation = 0
  private snapshotGeneration = 0
  private helperHash?: string
  private scrollWatch?: ScrollWatch

  constructor(private readonly options: Options = {}) {}

  async prepare(): Promise<void> {
    await this.call('ping', {})
  }

  get diagnostics() {
    return { controlPid: this.control?.pid, workerPid: this.worker?.pid, helperHash: this.helperHash }
  }

  displays(): Promise<Display[]> {
    return this.call('displays', {})
  }

  windows(): Promise<DesktopWindow[]> {
    return this.call('windows', {})
  }

  inspectWindow(target: DesktopWindow): Promise<DesktopWindow> {
    return this.call('inspectWindow', target)
  }

  hasProtectedContent(target: DesktopWindow): Promise<boolean> {
    return this.call('hasProtectedContent', target)
  }

  async screenshot(target: FixtureWindow, maxEdge = 1280): Promise<Screenshot> {
    if (!Number.isInteger(maxEdge) || maxEdge < 1 || maxEdge > 1568)
      throw new ComputerError(COMPUTER_ERROR.LIMIT_EXCEEDED)
    const liveTarget = 'processStartedAt' in target ? target as DesktopWindow : undefined
    const op = liveTarget ? 'screenshot' : 'fixtureScreenshot'
    const frame = await this.call<Omit<Screenshot, 'frameId'>>(op, { ...target, maxEdge })
    return { ...frame, frameId: randomUUID(), desktopLayout: liveTarget?.desktopLayout }
  }

  snapshot(target: DesktopWindow, maxNodes = 200): Promise<DesktopSnapshot> {
    if (!Number.isInteger(maxNodes) || maxNodes < 1 || maxNodes > 2000)
      return Promise.reject(new ComputerError(COMPUTER_ERROR.LIMIT_EXCEEDED))
    return this.call('snapshot', { target, maxNodes, generation: ++this.snapshotGeneration })
  }

  async armQuickScroll(target: DesktopWindow, signal: AbortSignal): Promise<void> {
    if (this.stopping || signal.aborted) throw stopped()
    if ((this.options.platform ?? process.platform) !== 'win32') throw new ComputerError(COMPUTER_ERROR.UNSUPPORTED)
    if (this.scrollWatch) throw new ComputerError(COMPUTER_ERROR.BUSY)
    if (!isQuickTarget(target)) throw focusChanged()
    const pinned = structuredClone(target)
    const channel = new HelperChannel('worker')
    const cancel = () => {
      if (this.scrollWatch?.channel !== channel) return
      signal.removeEventListener('abort', cancel)
      this.scrollWatch = undefined
      channel.terminate(stopped())
    }
    const watch: ScrollWatch = { channel, signal, cancel, target: pinned, armed: false }
    this.scrollWatch = watch
    signal.addEventListener('abort', cancel, { once: true })
    try {
      const reply = await channel.request<{ armed: boolean }>('prepareAction',
        { target: watch.target, action: { kind: 'armQuickScroll' } }, this.options.startTimeoutMs ?? 15_000)
      if (signal.aborted || this.stopping) throw stopped()
      if (reply?.armed !== true) throw focusChanged()
      watch.armed = true
    } catch (error) {
      cancel()
      throw error
    }
  }

  async quickScroll(target: DesktopWindow, direction: 'up' | 'down', signal: AbortSignal): Promise<void> {
    if (this.stopping || signal.aborted) throw stopped()
    const watch = this.scrollWatch
    if (!watch?.armed) throw focusChanged()
    watch.armed = false
    try {
      if (watch.signal !== signal || !matchesQuickTarget(watch.target, target)) throw focusChanged()
      if (direction !== 'up' && direction !== 'down') throw new ComputerError(COMPUTER_ERROR.INVALID_INPUT)
      const deadline = Date.now() + quickScrollTimeoutMs
      const limit = performance.now() + quickScrollTimeoutMs
      const request = <Result>(action: object) => {
        if (this.stopping || signal.aborted) throw stopped()
        const remaining = Math.floor(Math.min(limit - performance.now(), deadline - Date.now()))
        if (remaining < 1) throw new ComputerError(COMPUTER_ERROR.ACTION_TIMEOUT)
        return watch.channel.request<Result>('prepareAction', { target: watch.target, action }, remaining)
      }
      const current = await request<DesktopWindow>({ kind: 'waitQuickScroll', deadline })
      if (!current?.bounds || createQuickScrollGate(watch.target).evaluate([current], performance.now()) !== 'ready')
        throw focusChanged()
      const reply = await request<{ dispatched: boolean }>({ kind: 'commitQuickScroll', direction })
      if (reply?.dispatched !== true) throw new ComputerError(COMPUTER_ERROR.EFFECT_UNCONFIRMED)
    } finally {
      watch.cancel()
    }
  }

  async perform(target: DesktopWindow, action: DesktopAction): Promise<void> {
    if (action.kind.endsWith('QuickScroll')) throw new ComputerError(COMPUTER_ERROR.INVALID_INPUT)
    const prepared = await this.call<{ dispatched?: boolean }>('prepareAction', { target, action })
    if (prepared?.dispatched) return
    if (!prepared) throw crashed()
    if (this.stopping) throw stopped()
    await this.control!.request('performInput', { target, prepared, generation: this.generation },
      this.options.actionTimeoutMs ?? 10_000)
  }

  launch(app: string): Promise<void> {
    return this.call('launch', { app })
  }

  // The only UIA operation at T2 is a capability probe on a marked fixture.
  probeUia(target: FixtureWindow): Promise<boolean> {
    return this.call('probeUia', target)
  }

  stop(): Promise<StopReceipt> {
    this.stopping = true
    return this.stopResult ??= this.stopChannels()
  }

  async close(): Promise<void> {
    await this.stop().catch(() => undefined)
    await Promise.all([this.worker?.exited, this.control?.exited])
  }

  private async call<T>(op: string, params: object): Promise<T> {
    if (this.stopping) throw stopped()
    if ((this.options.platform ?? process.platform) !== 'win32') throw new ComputerError(COMPUTER_ERROR.UNSUPPORTED)
    const worker = await this.ensureStarted()
    if (this.stopping) throw stopped()
    return worker.request<T>(op, params, this.options.actionTimeoutMs ?? 10_000)
  }

  private ensureStarted(): Promise<HelperChannel> {
    if (this.workerReady && !this.worker?.failed) return this.workerReady
    if (this.launches >= 3 || this.control?.failed) return Promise.reject(crashed())
    this.launches++
    return this.workerReady = this.startWorker()
  }

  private async startWorker() {
    const timeout = this.options.startTimeoutMs ?? 15_000
    this.helperHash ??= createHash('sha256').update(readFileSync(helper)).update('\0')
      .update(readFileSync(new URL('./helper/WindowsDesktop.cs', import.meta.url))).digest('hex')
    const control = this.control ??= new HelperChannel('control')
    const worker = this.worker = new HelperChannel('worker')
    const [controlVersion, workerVersion] = await Promise.all([
      control.request<number>('ping', {}, timeout),
      worker.request<number>('ping', {}, timeout)
    ]).catch(error => {
      worker.terminate(crashed())
      throw error
    })
    if (this.stopping) throw stopped()
    if (controlVersion !== 1 || workerVersion !== 1) {
      await this.stop()
      throw crashed()
    }
    this.heartbeat ??= setInterval(() => {
      if (this.heartbeatPending || this.stopping) return
      this.heartbeatPending = true
      void this.control!.request('ping', {}, stopDeadlineMs)
        .catch(() => this.stop().catch(() => undefined))
        .finally(() => { this.heartbeatPending = false })
    }, 5000)
    this.heartbeat.unref()
    return worker
  }

  private async stopChannels(): Promise<StopReceipt> {
    clearInterval(this.heartbeat)
    const generation = ++this.generation
    const worker = this.worker
    const watch = this.scrollWatch
    const cancelled = (worker?.pendingCount ?? 0) + (watch?.channel.pendingCount ?? 0)
    const control = this.control
    const deadline = performance.now() + stopDeadlineMs
    watch?.cancel()
    worker?.terminate(stopped())
    let timer: NodeJS.Timeout | undefined
    try {
      await Promise.race([
        Promise.all([worker?.exited, watch?.channel.exited]),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new ComputerError(COMPUTER_ERROR.ACTION_TIMEOUT)), stopDeadlineMs)
        })
      ])
      const timeLeft = Math.floor(deadline - performance.now())
      if (timeLeft < 1) throw new ComputerError(COMPUTER_ERROR.ACTION_TIMEOUT)
      if (!control) return { generation, cancelled, released: 0, stoppedAt: new Date().toISOString() }
      const receipt = await control.request<StopReceipt>('stop', { generation, cancelled }, timeLeft)
      if (performance.now() > deadline) throw new ComputerError(COMPUTER_ERROR.ACTION_TIMEOUT)
      if (receipt?.generation !== generation || receipt.cancelled !== cancelled ||
        !Number.isSafeInteger(receipt.released) || receipt.released < 0 || !Number.isFinite(Date.parse(receipt.stoppedAt))) throw crashed()
      return receipt
    } finally {
      clearTimeout(timer)
      control?.terminate(stopped())
    }
  }
}
