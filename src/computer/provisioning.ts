// 0.13.3：Computer Use 运行时供给状态机。开启权限即后台预装，进度事件供面板与回合准备态消费；
// 能力门控到 ready。安装本身仍由 mcp-runtime 的受管供给链完成（SHA-256 钉死、隔离 env、安装锁）。
import { homedir } from 'node:os'
import { ensureWindowsMcpRuntime, type ProvisionPhase, type WindowsMcpRuntime } from './mcp-runtime.js'

export type { ProvisionPhase } from './mcp-runtime.js'

export type ProvisionState = 'idle' | 'provisioning' | 'ready' | 'failed'
export type ProvisionEvent = { state: ProvisionState; phase?: ProvisionPhase; text?: string; error?: string }

/** 面板进度区与回合准备态共用的进度文案；阶段级进度，不伪造百分比。 */
export function formatProvisionEvent(event: ProvisionEvent): string {
  if (event.phase) return `[${event.phase.index}/${event.phase.total}] ${event.phase.label}${event.phase.status === 'done' ? ' 完成' : '…'}`
  if (event.text) return event.text
  if (event.state === 'provisioning') return '正在准备桌面执行环境…'
  if (event.state === 'failed') return `桌面执行环境准备失败：${event.error ?? '未知原因'}`
  if (event.state === 'ready') return '桌面执行环境已就绪'
  return '桌面执行环境准备已取消'
}
export type ProvisioningController = {
  readonly state: ProvisionState
  readonly phase?: ProvisionPhase
  readonly error?: string
  subscribe(listener: (event: ProvisionEvent) => void): () => void
  /** 幂等启动；provisioning 中重复调用无效果；failed 后调用即重试。 */
  start(): void
  /** 取消在飞安装；状态回 idle，旧结算不得覆盖新状态。 */
  cancel(): void
  /** ready 返回缓存；provisioning 等待同一在飞安装；failed 抛错；idle 先 start。signal 只拒绝等待者。 */
  ensureReady(signal?: AbortSignal): Promise<WindowsMcpRuntime>
}
export type ProvisioningOptions = {
  home?: string
  ensureRuntime?: (home: string, options: {
    signal?: AbortSignal
    onProgress?: (text: string) => void
    onPhase?: (phase: ProvisionPhase) => void
  }) => Promise<WindowsMcpRuntime>
}

export function createProvisioningController(options: ProvisioningOptions = {}): ProvisioningController {
  // 与其他存储模块一致：生产装配不显式传 home 时解析当前用户 home，而不是把缺失当成配置错误。
  const home = options.home ?? homedir()
  const ensure = options.ensureRuntime ?? ((target: string, opts) => ensureWindowsMcpRuntime(target, opts))
  const listeners = new Set<(event: ProvisionEvent) => void>()
  let state: ProvisionState = 'idle'
  let phase: ProvisionPhase | undefined
  let error: string | undefined
  let cached: WindowsMcpRuntime | undefined
  let flight: Promise<WindowsMcpRuntime> | undefined
  let abort: AbortController | undefined
  let generation = 0

  function emit(event: ProvisionEvent) {
    for (const listener of [...listeners]) listener(event)
  }
  function start() {
    if (state === 'provisioning' || state === 'ready') return
    const current = ++generation
    abort = new AbortController()
    state = 'provisioning'
    phase = undefined
    error = undefined
    emit({ state })
    const signal = abort.signal
    let pending: Promise<WindowsMcpRuntime>
    try {
      pending = ensure(home, {
        signal,
        onProgress: text => { if (generation === current && state === 'provisioning') emit({ state, text }) },
        onPhase: next => {
          if (generation !== current || state !== 'provisioning') return
          phase = next
          emit({ state, phase: next })
        }
      })
    } catch (cause) {
      pending = Promise.reject(cause)
    }
    flight = pending.then(runtime => {
      if (generation !== current) return runtime
      cached = runtime
      state = 'ready'
      emit({ state })
      return runtime
    }, cause => {
      if (generation !== current) throw cause
      state = signal.aborted ? 'idle' : 'failed'
      error = state === 'failed' ? (cause instanceof Error ? cause.message : String(cause)) : undefined
      emit({ state, error })
      throw cause
    })
    // 在飞安装的拒绝由 ensureReady 的等待者消费；无等待者时不留未处理拒绝。
    flight.catch(() => undefined)
  }
  function cancel() {
    if (state !== 'provisioning') return
    generation += 1
    abort?.abort(new Error('provisioning cancelled'))
    abort = undefined
    flight = undefined
    state = 'idle'
    phase = undefined
    error = undefined
    emit({ state })
  }
  async function ensureReady(signal?: AbortSignal): Promise<WindowsMcpRuntime> {
    signal?.throwIfAborted()
    if (state === 'ready' && cached) return cached
    if (state === 'failed') throw new Error(error ?? 'Windows-MCP 运行时准备失败')
    if (state === 'idle') start()
    const pending = flight
    if (!pending) throw new Error(error ?? 'Windows-MCP 运行时准备失败')
    return await new Promise<WindowsMcpRuntime>((resolve, reject) => {
      const onAbort = () => reject(signal?.reason ?? new Error('provisioning wait aborted'))
      signal?.addEventListener('abort', onAbort, { once: true })
      pending.then(value => {
        signal?.removeEventListener('abort', onAbort)
        resolve(value)
      }, cause => {
        signal?.removeEventListener('abort', onAbort)
        reject(cause)
      })
    })
  }
  return {
    get state() { return state },
    get phase() { return phase },
    get error() { return error },
    subscribe(listener) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    start,
    cancel,
    ensureReady
  }
}
