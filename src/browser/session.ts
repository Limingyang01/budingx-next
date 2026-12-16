import type { BrowserConfig } from './config.js'
import { checkBrowserUrl } from './config.js'
import { launchBrowser } from './launcher.js'
import { BrowserError } from './errors.js'
import { createPage, type PageContext } from './page.js'
import { createArtifactStore, pruneBrowserRoot } from './artifacts.js'
import { dirname } from 'node:path'
import { captureDownload, type DownloadReceipt } from './native-download.js'
import type { ToolContext } from '../core/tools.js'

type Driver = Awaited<ReturnType<typeof launchBrowser>>
type Input = Record<string, unknown>
function originOf(url: string) {
  return URL.canParse(url) ? new URL(url).origin : ''
}

export class BrowserSession {
  readonly controller = new AbortController()
  readonly pages = new Map<string, PageContext>()
  readonly grants = new Map<string, number>()
  private openers = new Map<string, string>()
  private attaching = new Map<string, { ready: Promise<PageContext>; resolve(page: PageContext): void; reject(error: unknown): void }>()
  active = ''
  state: 'starting' | 'ready' | 'closing' | 'closed' | 'crashed' = 'starting'
  reason = ''
  private driver?: Driver
  private start?: Promise<void>
  private closing?: Promise<void>
  private store?: ReturnType<typeof createArtifactStore>
  private downloads: DownloadReceipt[] = []
  ownsProcess(pid: number) { return this.state === 'ready' && this.driver?.pid === pid }
  private blocked = new Set<string>()
  private timer?: NodeJS.Timeout
  private tail: Promise<unknown> = Promise.resolve()
  private queued = 0
  constructor(
    readonly name: string,
    readonly directory: string,
    readonly config: BrowserConfig,
    private validateUpload: (path: string) => string,
    private released: () => void
  ) {}

  private checkUrl = (value: string) => {
    const url = checkBrowserUrl(value, this.config)
    if (this.driver && Number(url.port) === this.driver.debugPort)
      throw new BrowserError('BROWSER_URL_BLOCKED', 'Debug port is private')
    return url
  }

  open() {
    return (this.start ??= this.attach())
  }
  private async attach() {
    const driver = await launchBrowser(this.directory, this.config, this.controller.signal)
    this.driver = driver
    const { cdp } = driver
    this.controller.signal.throwIfAborted()
    this.store = createArtifactStore(this.directory, this.config, driver.pid)
    await pruneBrowserRoot(dirname(dirname(this.directory)), this.config.artifacts.retentionDays)
    const known = new Map<string, string>()
    let initialResolve!: () => void
    let initialReject!: (error: Error) => void
    const first = new Promise<void>((resolve, reject) => {
      initialResolve = resolve
      initialReject = reject
    })
    void first.catch(() => {})
    cdp.on('disconnected', () => {
      initialReject(new BrowserError('BROWSER_DISCONNECTED', 'Browser disconnected'))
      for (const pending of this.attaching.values()) pending.reject(new BrowserError('BROWSER_DISCONNECTED', 'Browser disconnected'))
      if (!this.controller.signal.aborted) void this.close('crashed').catch(() => {})
    })
    cdp.on('Fetch.requestPaused', (event, sid) => {
      let allowed = false
      try {
        this.checkUrl(event.request.url)
        allowed = true
      } catch {
        /* Deny before network dispatch. */
      }
      if (!allowed && sid && event.resourceType === 'Document') this.blocked.add(sid)
      const params = allowed
        ? { requestId: event.requestId }
        : { requestId: event.requestId, errorReason: 'BlockedByClient' }
      void cdp.send(allowed ? 'Fetch.continueRequest' : 'Fetch.failRequest', params, sid).catch(() => {})
    })
    cdp.on('Page.frameNavigated', (event, sid) => {
      if (!sid || event.frame?.parentId) return
      const origin = originOf(String(event.frame.url))
      const previous = known.get(sid)
      if (previous && previous !== origin) this.grants.delete(previous)
      known.set(sid, origin)
    })
    cdp.on('Target.detachedFromTarget', ({ sessionId }) => {
      known.delete(sessionId)
      for (const [id, page] of this.pages)
        if (page.sessionId === sessionId) {
          this.grants.delete(originOf(page.url))
          page.dispose()
          this.pages.delete(id)
          this.openers.delete(id)
          if (this.active === id) this.active = this.pages.keys().next().value ?? ''
        }
    })
    cdp.on('Target.attachedToTarget', ({ targetInfo, sessionId }) => {
      const pending = targetInfo.type === 'page' ? this.waitForPage(targetInfo.targetId) : undefined
      const job = (async () => {
        if (targetInfo.type !== 'page') {
          await cdp.send('Runtime.runIfWaitingForDebugger', {}, sessionId)
          return
        }
        await cdp.send('Fetch.enable', { patterns: [{ urlPattern: '*' }] }, sessionId)
        await cdp.send('Network.setBypassServiceWorker', { bypass: true }, sessionId)
        await cdp.send('Runtime.runIfWaitingForDebugger', {}, sessionId)
        const page = await createPage(cdp, sessionId, targetInfo.targetId)
        this.pages.set(page.pageId, page)
        if (targetInfo.openerId) this.openers.set(page.pageId, targetInfo.openerId)
        if (!this.active) this.active = page.pageId
        pending?.resolve(page)
        initialResolve()
      })()
      void job.catch((error) => {
        pending?.reject(error)
        initialReject(error)
        void cdp.send('Target.closeTarget', { targetId: targetInfo.targetId }).catch(() => {})
      }).finally(() => this.attaching.delete(targetInfo.targetId))
    })
    await cdp.send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: true, flatten: true })
    const timed = AbortSignal.timeout(this.config.navigationTimeoutMs)
    await Promise.race([
      first,
      new Promise<never>((_, reject) =>
        timed.addEventListener(
          'abort',
          () => reject(new BrowserError('BROWSER_START_TIMEOUT', 'No page attached')),
          { once: true }
        )
      )
    ])
    this.controller.signal.throwIfAborted()
    this.state = 'ready'
    this.idle()
  }

  private waitForPage(id: string) {
    const existing = this.attaching.get(id)
    if (existing) return existing
    let resolve!: (page: PageContext) => void
    let reject!: (error: unknown) => void
    const ready = new Promise<PageContext>((yes, no) => { resolve = yes; reject = no })
    void ready.catch(() => {})
    const pending = { ready, resolve, reject }
    this.attaching.set(id, pending)
    return pending
  }

  async newTab(input: Input, signal: AbortSignal, beforeDispatch: () => void, callId: string) {
    if (typeof input.url === 'string') this.checkUrl(input.url)
    const cdp = this.driver!.cdp
    const bounded = AbortSignal.any([signal, this.controller.signal, AbortSignal.timeout(this.config.navigationTimeoutMs)])
    bounded.throwIfAborted()
    beforeDispatch()
    const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank' })
    try {
      const page = this.pages.get(targetId) ?? await new Promise<PageContext>((resolve, reject) => {
        const abort = () => reject(new BrowserError('BROWSER_TIMEOUT', 'New browser tab was cancelled or did not attach'))
        if (bounded.aborted) { abort(); return }
        bounded.addEventListener('abort', abort, { once: true })
        this.waitForPage(targetId).ready.then(resolve, reject)
          .finally(() => bounded.removeEventListener('abort', abort)).catch(() => {})
      })
      bounded.throwIfAborted()
      beforeDispatch()
      this.active = page.pageId
      if (typeof input.url === 'string') await this.run('navigate', { ...input, pageId: page.pageId }, bounded, beforeDispatch, callId)
      await this.store?.record('newTab', page.pageId, safeUrl(page.url), callId)
      return JSON.stringify({ ok: true, action: 'newTab', ...this.status() })
    } catch (error) {
      await cdp.send('Target.closeTarget', { targetId }).catch(() => {})
      throw error
    } finally {
      this.attaching.delete(targetId)
    }
  }

  page(input: Input) {
    const page = this.pages.get(String(input.pageId ?? this.active))
    if (!page) throw new BrowserError('BROWSER_UNKNOWN_PAGE', 'Choose a pageId from status')
    return page
  }
  private idle() {
    clearTimeout(this.timer)
    if (this.state !== 'ready' || this.queued) return
    this.timer = setTimeout(() => {
      void this.close('idle').catch(() => {})
    }, this.config.idleTimeoutMs)
    this.timer.unref()
  }
  enqueue<T>(work: () => Promise<T>): Promise<T> {
    if (this.state !== 'ready') throw new BrowserError('BROWSER_SESSION_CLOSED', 'Open a new browser session')
    this.queued++
    clearTimeout(this.timer)
    const run = this.tail
      .then(() => {
        this.controller.signal.throwIfAborted()
        return work()
      })
      .catch((error) => {
        if (this.reason === 'crashed' || this.driver?.cdp.disconnected)
          throw new BrowserError('BROWSER_DISCONNECTED', 'Browser disconnected')
        throw error
      })
    this.tail = run
      .catch(() => {})
      .finally(() => {
        this.queued--
        this.idle()
      })
    return run
  }
  status() {
    return {
      sessionId: this.name,
      state: this.state,
      reason: this.reason,
      pageId: this.active,
      version: this.driver?.version,
      headless: this.config.headless,
      ...(this.downloads.length ? { lastDownload: this.downloads[0] } : {}),
      pages: [...this.pages.values()].map((p) => ({
        pageId: p.pageId,
        openerId: this.openers.get(p.pageId),
        url: safeUrl(p.url),
        authorized: this.hasGrant(originOf(p.url))
      }))
    }
  }
  hasGrant(origin: string) {
    return origin !== 'null' && (this.grants.get(origin) ?? 0) > Date.now()
  }
  grant(origin: string) {
    this.checkUrl(origin)
    this.grants.set(origin, Date.now() + this.config.interactGrantTtlMs)
  }
  async capture<T>(page: PageContext, callId: string, signal: AbortSignal, verify: () => void,
    expect: boolean, perform: () => Promise<T>, notify?: ToolContext['downloadReceipt']) {
    const driver = this.driver
    const store = this.store
    if (!driver || !store) throw new BrowserError('BROWSER_SESSION_CLOSED', 'Browser is closed')
    const url = page.url
    const origin = this.checkUrl(url).origin
    const version = page.documentVersion
    const response = await captureDownload({
      cdp: driver.cdp, directory: this.directory, pageId: page.pageId, frameId: page.frameId,
      origin, callId, enabled: this.config.downloads.enabled, limit: this.config.downloads.maxBytes,
      timeout: this.config.actionTimeoutMs, expect, signal: AbortSignal.any([signal, this.controller.signal]),
      checkUrl: this.checkUrl,
      onResetFailure: () => { void this.close('crashed').catch(() => {}) },
      verify: () => {
        verify()
        if (this.pages.get(page.pageId) !== page || page.documentVersion !== version || originOf(page.url) !== origin)
          throw new BrowserError('BROWSER_STALE_REF', 'Download target changed')
      },
      record: artifact => store.record('download', page.pageId, url, callId, artifact).at
    }, perform)
    if (response.download) {
      this.rememberDownload(response.download)
      notify?.(response.download)
    }
    return response
  }
  private rememberDownload(receipt: DownloadReceipt) {
    this.downloads.unshift(receipt)
    this.downloads.length = Math.min(20, this.downloads.length)
  }
  async run(action: string, input: Input, signal: AbortSignal, beforeDispatch: () => void, callId: string,
    notify?: ToolContext['downloadReceipt']) {
    const page = this.page(input)
    const abort = AbortSignal.any([signal, this.controller.signal])
    abort.throwIfAborted()
    beforeDispatch()
    if (action === 'downloads') return JSON.stringify({ ok: true, action, sessionId: this.name,
      downloads: this.downloads.filter(item => item.pageId === page.pageId) })
    let filename: string | undefined
    if (action === 'download' && typeof input.url !== 'string') {
      const target = await page.downloadTarget(input, abort)
      filename = target.filename
      input = { ...input, url: target.url }
    }
    if (action === 'download' && typeof input.url === 'string' &&
        (input.useSession === true || input.url.startsWith('blob:'))) {
      if (!this.config.downloads.enabled) throw new BrowserError('BROWSER_DOWNLOAD_DENIED', 'Downloads are disabled')
      const url = input.url
      const target = url.startsWith('blob:') && URL.canParse(url) ? new URL(url) : this.checkUrl(url)
      if (target.origin !== this.checkUrl(page.url).origin)
        throw new BrowserError('BROWSER_DOWNLOAD_DENIED', 'Download requires the current page origin')
      const { download } = await this.capture(page, callId, abort, beforeDispatch, true,
        () => page.requestDownload(url, abort, filename), notify)
      if (!download?.artifact) throw new BrowserError(download?.code ?? 'BROWSER_DOWNLOAD_FAILED',
        download?.message ?? 'No file was saved')
      return JSON.stringify({ ok: true, action, sessionId: this.name, download, artifact: download.artifact })
    }
    if (action === 'navigate') this.checkUrl(String(input.url))
    if (
      (action === 'upload' || action === 'download' || action === 'screenshot') &&
      this.store &&
      this.driver
    ) {
      const result = await this.store.run(action, input, {
        cdp: this.driver.cdp,
        sessionId: page.sessionId,
        page,
        pageId: page.pageId,
        signal: abort,
        beforeDispatch,
        validateUpload: this.validateUpload,
        checkUrl: this.checkUrl,
        callId
      }).catch(error => {
        if (action === 'download') notify?.({ state: 'failed', source: 'direct',
          code: error instanceof BrowserError ? error.code : 'BROWSER_DOWNLOAD_FAILED' })
        throw error
      })
      if (action === 'download') {
        const receipt: DownloadReceipt = { id: callId, callId, source: 'direct', pageId: page.pageId,
          state: 'completed', artifact: result.artifact as DownloadReceipt['artifact'] }
        this.rememberDownload(receipt)
        notify?.(receipt)
      }
      return {
        text: JSON.stringify({
          ok: true,
          action,
          sessionId: this.name,
          artifact: result.artifact,
          note: result.note
        }),
        images: result.images
      }
    }
    this.blocked.delete(page.sessionId)
    const perform = () => page
      .run(
        action,
        {
          timeout: ['navigate', 'back', 'forward', 'reload'].includes(action)
            ? this.config.navigationTimeoutMs
            : this.config.actionTimeoutMs,
          ...input
        },
        abort,
        beforeDispatch
      )
      .catch((error) => {
        if (this.blocked.delete(page.sessionId))
          throw new BrowserError('BROWSER_URL_BLOCKED', 'Navigation blocked by browser URL policy')
        throw error
      })
    const watch = action === 'click' || (action === 'pressKey' && String(input.key).trim().toLowerCase() !== 'selectall') || (action === 'type' && input.submit === true)
    const { result, download } = watch
      ? await this.capture(page, callId, abort, beforeDispatch, input.expectDownload === true, perform, notify)
      : { result: await perform(), download: undefined }
    if (this.blocked.delete(page.sessionId))
      throw new BrowserError('BROWSER_URL_BLOCKED', 'Navigation blocked by browser URL policy')
    if (typeof result.url === 'string') result.url = safeUrl(result.url)
    await this.store?.record(action, page.pageId, safeUrl(page.url), callId)
    return JSON.stringify({ ok: !download || download.state === 'completed', action, sessionId: this.name, ...result,
      ...(download ? { download, artifact: download.artifact } : {}), pages: this.status().pages })
  }
  close(reason = 'closed'): Promise<void> {
    if (this.closing) return this.closing
    this.reason = reason
    this.state = 'closing'
    this.controller.abort(
      new BrowserError(reason === 'crashed' ? 'BROWSER_DISCONNECTED' : 'BROWSER_CANCELLED', reason)
    )
    clearTimeout(this.timer)
    this.grants.clear()
    return (this.closing = (async () => {
      try {
        await this.start?.catch(() => {})
        for (const page of this.pages.values()) page.dispose()
        await this.driver?.close()
        await this.tail
        await this.store?.markClosed()
        if (this.store)
          await pruneBrowserRoot(dirname(dirname(this.directory)), this.config.artifacts.retentionDays)
      } finally {
        this.state = reason === 'crashed' ? 'crashed' : 'closed'
        this.released()
      }
    })())
  }
}
function safeUrl(value: string) {
  if (!URL.canParse(value)) return ''
  const url = new URL(value)
  return ['http:', 'https:'].includes(url.protocol) ? url.origin + url.pathname : url.protocol
}
