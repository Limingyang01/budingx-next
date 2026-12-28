import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import type { Cdp } from './cdp.js'
import { BrowserError } from './errors.js'
import { importNativeDownload } from './transfers.js'

export type DownloadReceipt = {
  id: string
  pageId: string
  callId: string
  source: 'blob' | 'http' | 'direct' | 'unknown'
  restored?: boolean
  persistent?: boolean
  availability?: string
  phase?: 'armed' | 'triggered' | 'waiting' | 'downloading' | 'validating' | 'publishing'
  metrics?: Record<string, boolean | number>
  recoverable?: boolean
  state: 'pending' | 'completed' | 'failed' | 'cancelled' | 'timeout'
  artifact?: { artifactId: string; path: string; bytes: number; sha256: string; at: string }
  code?: string
  message?: string
}

type Options = {
  events?: DownloadEvents
  task?: DownloadReceipt
  publish?(receipt: DownloadReceipt, file: Awaited<ReturnType<typeof importNativeDownload>>): Promise<DownloadReceipt>
  cdp: Cdp
  directory: string
  pageId: string
  frameId: string
  origin: string
  callId: string
  enabled: boolean
  limit: number
  timeout: number
  expect: boolean
  signal: AbortSignal
  verify(): void
  checkUrl(url: string): URL
  record(artifact: object): string
  onResetFailure?(): void
}

type Listener = Parameters<Cdp['on']>[1]

// A single process-lifetime subscription rejects unsolicited and replayed begins.
export class DownloadEvents {
  begin?: Listener
  progress?: Listener
  private seen = new Set<string>()
  private unsubscribe: (() => void)[]
  constructor(cdp: Cdp) {
    this.unsubscribe = [
      cdp.on('Browser.downloadWillBegin', event => {
        if (this.seen.has(event.guid)) return
        this.seen.add(event.guid)
        if (this.begin) this.begin(event)
        else void cdp.send('Browser.cancelDownload', { guid: event.guid }).catch(() => {})
      }),
      cdp.on('Browser.downloadProgress', event => this.progress?.(event))
    ]
  }
  close() {
    for (const remove of this.unsubscribe) remove()
    this.seen.clear()
  }
}

// The session queue serializes capture windows. Chrome may only write GUIDs
// inside this fresh, private staging folder. Never trust a supplied path.
export async function captureDownload<T>(options: Options, perform: (start: () => void) => Promise<T>) {
  const { cdp, directory, signal, pageId, callId, limit } = options
  signal.throwIfAborted()
  const staging = await mkdtemp(join(directory, 'profile', 'export-'))
  const id = options.task?.id ?? randomUUID()
  const events = options.events ?? new DownloadEvents(cdp)
  const start = performance.now()
  const elapsed = () => Math.round(performance.now() - start)
  const metrics: Record<string, number | boolean> = { downloadBegin: false, frameMatched: false, originMatched: false }
  const task: DownloadReceipt = options.task ?? { id, pageId, callId, source: 'unknown', state: 'pending' }
  task.metrics = metrics
  let source: DownloadReceipt['source'] = 'unknown'
  let guid = ''
  let name = ''
  let listening = false
  let settled = false
  let timer: NodeJS.Timeout | undefined
  type End = { bytes: number } | { error: BrowserError }
  let resolveEnd!: (end: End) => void
  const completed = new Promise<End>(resolve => { resolveEnd = resolve })
  const cancel = (key: string) => void cdp.send('Browser.cancelDownload', { guid: key }).catch(() => {})
  function finish(result: End) {
    if (settled) return
    settled = true
    clearTimeout(timer)
    if ('error' in result && guid) cancel(guid)
    resolveEnd(result)
  }
  const fail = (code: string, message: string) => finish({ error: new BrowserError(code, message) })
  const abort = () => fail('BROWSER_CANCELLED', 'Download cancelled')
  function validate() {
    signal.throwIfAborted()
    options.verify()
  }
  events.begin = event => {
    metrics.downloadBegin = true
    metrics.frameMatched = event.frameId === options.frameId
    if (!listening || settled || guid || event.frameId !== options.frameId) {
      cancel(event.guid)
      return
    }
    if (!/^[a-f0-9-]{36}$/i.test(event.guid)) {
      cancel(event.guid)
      return fail('BROWSER_DOWNLOAD_DENIED', 'Invalid download identifier')
    }
    guid = event.guid
    name = event.suggestedFilename
    try {
      validate()
      const url = new URL(event.url)
      source = url.protocol === 'blob:' ? 'blob' : 'http'
      if (!options.enabled || url.origin !== options.origin || !name ||
          (source === 'blob' ? options.checkUrl(url.origin) : options.checkUrl(url.href)).origin !== options.origin)
        throw Error()
      task.source = source
      task.phase = 'downloading'
      metrics.originMatched = true
      metrics.beginMs = elapsed()
    } catch {
      fail('BROWSER_DOWNLOAD_DENIED', 'Download disabled or outside the authorized page origin')
    }
  }
  events.progress = event => {
    if (!guid || guid !== event.guid || settled) return
    try { validate() } catch { return fail('BROWSER_CANCELLED', 'Page or permission changed') }
    if (event.receivedBytes > 0) metrics.firstByteMs ??= elapsed()
    if (event.totalBytes > limit || event.receivedBytes > limit)
      return fail('BROWSER_DOWNLOAD_TOO_LARGE', 'File exceeds download limit')
    if (event.state === 'canceled') return fail('BROWSER_DOWNLOAD_CANCELLED', 'Chromium cancelled this download')
    if (event.state === 'completed') finish({ bytes: event.receivedBytes })
  }
  const reset = () => cdp.send('Browser.setDownloadBehavior', { behavior: 'deny', eventsEnabled: false })
  signal.addEventListener('abort', abort, { once: true })
  try {
    validate()
    await cdp.send('Browser.setDownloadBehavior', options.enabled
      ? { behavior: 'allowAndName', downloadPath: staging, eventsEnabled: true }
      : { behavior: 'deny', eventsEnabled: true })
    validate()
    const startListening = () => {
      validate()
      listening = true
      task.phase = 'triggered'
      metrics.dispatchMs = elapsed()
    }
    if (!options.events) startListening()
    const result = await perform(startListening)
    if (!listening) return { result }
    if (!guid) task.phase = 'waiting'
    if (!settled) {
      timer = setTimeout(() => fail('BROWSER_DOWNLOAD_TIMEOUT', 'No completed download within the allowed time'), Math.max(1, options.timeout - elapsed()))
      if (!guid && !options.expect) {
        let grace: NodeJS.Timeout | undefined
        await Promise.race([completed, new Promise(resolve => { grace = setTimeout(resolve, 650) })])
        clearTimeout(grace)
        if (!guid && !settled) return { result }
      }
    }
    const end = await completed
    let download: DownloadReceipt
    try {
      if ('error' in end) throw end.error
      validate()
      task.phase = 'validating'
      metrics.downloadMs = elapsed()
      const file = await importNativeDownload({
        source: join(staging, guid), suggestedName: name, directory: join(directory, 'downloads', id),
        expected: end.bytes, limit, signal, verify: validate
      })
      metrics.validationMs = elapsed() - Number(metrics.downloadMs)
      if (options.publish) {
        validate()
        task.phase = 'publishing'
        const delivered = await options.publish(task, file)
        metrics.publishMs = elapsed() - Number(metrics.downloadMs) - Number(metrics.validationMs)
        return { result, download: delivered }
      }
      const artifact = { artifactId: randomUUID(), ...file }
      try {
        validate()
        const at = options.record(artifact)
        download = { ...task, source, persistent: false, state: 'completed', artifact: { ...artifact, at } }
      } catch (error) {
        await rm(file.path, { force: true })
        throw error
      }
    } catch (error) {
      const code = error instanceof BrowserError ? error.code : 'BROWSER_DOWNLOAD_FAILED'
      const state = code.includes('CANCEL') ? 'cancelled' : code.includes('TIMEOUT') ? 'timeout' : 'failed'
      download = { ...task, source, state, code,
        message: error instanceof BrowserError ? error.message : 'No verified file was saved' }
    }
    return { result, download }
  } finally {
    listening = false
    signal.removeEventListener('abort', abort)
    clearTimeout(timer)
    if (!settled && guid) cancel(guid)
    try { await reset() } catch (error) {
      options.onResetFailure?.()
      throw error
    } finally {
      events.begin = undefined
      events.progress = undefined
      if (!options.events) events.close()
      await rm(staging, { recursive: true, force: true, maxRetries: 5 })
    }
  }
}
