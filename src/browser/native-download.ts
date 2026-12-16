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
  state: 'completed' | 'failed' | 'cancelled' | 'timeout'
  artifact?: { artifactId: string; path: string; bytes: number; sha256: string; at: string }
  code?: string
  message?: string
}

type Options = {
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

// The session queue serializes capture windows. Chrome may only write GUIDs
// inside this fresh, private staging folder. Never trust a supplied path.
export async function captureDownload<T>(options: Options, perform: () => Promise<T>) {
  const { cdp, directory, signal, pageId, callId, limit } = options
  signal.throwIfAborted()
  const staging = await mkdtemp(join(directory, 'profile', 'export-'))
  const id = randomUUID()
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
  const offBegin = cdp.on('Browser.downloadWillBegin', event => {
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
    } catch {
      fail('BROWSER_DOWNLOAD_DENIED', 'Download disabled or outside the authorized page origin')
    }
  })
  const offProgress = cdp.on('Browser.downloadProgress', event => {
    if (!guid || guid !== event.guid || settled) return
    try { validate() } catch { return fail('BROWSER_CANCELLED', 'Page or permission changed') }
    if (event.totalBytes > limit || event.receivedBytes > limit)
      return fail('BROWSER_DOWNLOAD_TOO_LARGE', 'File exceeds download limit')
    if (event.state === 'canceled') return fail('BROWSER_DOWNLOAD_CANCELLED', 'Chromium cancelled this download')
    if (event.state === 'completed') finish({ bytes: event.receivedBytes })
  })
  const reset = () => cdp.send('Browser.setDownloadBehavior', { behavior: 'deny', eventsEnabled: false })
  signal.addEventListener('abort', abort, { once: true })
  try {
    validate()
    await cdp.send('Browser.setDownloadBehavior', options.enabled
      ? { behavior: 'allowAndName', downloadPath: staging, eventsEnabled: true }
      : { behavior: 'deny', eventsEnabled: true })
    validate()
    listening = true
    const result = await perform()
    if (!settled) {
      timer = setTimeout(() => fail('BROWSER_DOWNLOAD_TIMEOUT', 'No completed download within the allowed time'), options.timeout)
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
      const file = await importNativeDownload({
        source: join(staging, guid), suggestedName: name, directory: join(directory, 'downloads'),
        expected: end.bytes, limit, signal, verify: validate
      })
      const artifact = { artifactId: randomUUID(), ...file }
      try {
        validate()
        const at = options.record(artifact)
        download = { id, callId, pageId, source, state: 'completed', artifact: { ...artifact, at } }
      } catch (error) {
        await rm(file.path, { force: true })
        throw error
      }
    } catch (error) {
      const code = error instanceof BrowserError ? error.code : 'BROWSER_DOWNLOAD_FAILED'
      const state = code.includes('CANCEL') ? 'cancelled' : code.includes('TIMEOUT') ? 'timeout' : 'failed'
      download = { id, callId, pageId, source, state, code,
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
      offBegin()
      offProgress()
      await rm(staging, { recursive: true, force: true, maxRetries: 5 })
    }
  }
}
