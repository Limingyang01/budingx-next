import { BrowserError } from './errors.js'

type Listener = (params: any, sessionId?: string) => void
export interface Cdp {
  send<T = any>(method: string, params?: Record<string, unknown>, sessionId?: string): Promise<T>
  on(method: string, listener: Listener): () => void
}

export class CdpConnection implements Cdp {
  private sequence = 0
  private listeners = new Map<string, Set<Listener>>()
  private pending = new Map<
    number,
    { resolve(value: any): void; reject(error: Error): void; timer: NodeJS.Timeout }
  >()
  private constructor(
    private socket: WebSocket,
    private timeout: number
  ) {
    socket.addEventListener('message', (event) => {
      if (typeof event.data !== 'string' || event.data.length > 32 * 1024 * 1024) {
        this.close()
        return
      }
      let msg
      try {
        msg = JSON.parse(event.data)
      } catch {
        this.close()
        return
      }
      if (msg.id !== undefined) {
        const pending = this.pending.get(msg.id)
        if (!pending) return
        this.pending.delete(msg.id)
        clearTimeout(pending.timer)
        if (msg.error)
          pending.reject(new BrowserError('BROWSER_CDP_FAILED', String(msg.error.message).slice(0, 240)))
        else pending.resolve(msg.result)
      } else {
        for (const fn of this.listeners.get(msg.method) ?? []) fn(msg.params, msg.sessionId)
      }
    })
    socket.addEventListener('close', () => {
      for (const entry of this.pending.values()) {
        clearTimeout(entry.timer)
        entry.reject(new BrowserError('BROWSER_DISCONNECTED', 'Browser disconnected'))
      }
      this.pending.clear()
      for (const fn of this.listeners.get('disconnected') ?? []) fn({})
      this.listeners.clear()
    })
  }

  static async connect(url: string, timeout: number) {
    const socket = new WebSocket(url)
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        socket.close()
        reject(new BrowserError('BROWSER_START_TIMEOUT', 'CDP connection timed out'))
      }, timeout)
      socket.addEventListener(
        'open',
        () => {
          clearTimeout(timer)
          resolve()
        },
        { once: true }
      )
      socket.addEventListener(
        'error',
        () => {
          clearTimeout(timer)
          reject(new BrowserError('BROWSER_CDP_FAILED', 'CDP handshake failed'))
        },
        { once: true }
      )
    })
    return new CdpConnection(socket, timeout)
  }

  send<T = any>(method: string, params: Record<string, unknown> = {}, sessionId?: string): Promise<T> {
    if (this.socket.readyState !== WebSocket.OPEN)
      return Promise.reject(new BrowserError('BROWSER_DISCONNECTED', 'Browser disconnected'))
    const id = ++this.sequence
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new BrowserError('BROWSER_TIMEOUT', 'Browser protocol timed out: ' + method))
      }, this.timeout)
      this.pending.set(id, { resolve, reject, timer })
      this.socket.send(JSON.stringify({ id, method, params, sessionId }))
    })
  }
  on(method: string, listener: Listener) {
    const set = this.listeners.get(method) ?? new Set<Listener>()
    this.listeners.set(method, set)
    set.add(listener)
    return () => {
      set.delete(listener)
    }
  }
  get disconnected() {
    return this.socket.readyState !== WebSocket.OPEN
  }
  close() {
    this.socket.close()
  }
}
