import type { BrowserConfig } from './config.js'
import { checkBrowserUrl } from './config.js'
import { launchBrowser } from './launcher.js'
import { BrowserError } from './errors.js'
import { createPage, type PageContext } from './page.js'
import { createArtifactStore, pruneBrowserRoot } from './artifacts.js'
import { randomUUID } from 'node:crypto'
import { Downloads, budget, outcome, waitFor } from './downloads.js'
import { dirname } from 'node:path'
import { captureDownload, DownloadEvents, type DownloadReceipt } from './native-download.js'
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
  readonly downloads: Downloads
  private events?: DownloadEvents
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
    private released: () => void,
    home?: string
  ) { this.downloads = new Downloads(home, directory) }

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
    this.events = new DownloadEvents(cdp)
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
      const active = this.downloads.active
      if (active?.expect && this.pages.get(active.task.pageId)?.sessionId === sid) active.stop.abort()
      if (previous && previous !== origin) this.grants.delete(previous)
      known.set(sid, origin)
    })
    cdp.on('Target.detachedFromTarget', ({ sessionId }) => {
      known.delete(sessionId)
      for (const [id, page] of this.pages)
        if (page.sessionId === sessionId) {
          this.grants.delete(originOf(page.url))
          if (this.downloads.active?.task.pageId === id) this.downloads.active.stop.abort()
          this.downloads.uncertain.delete(id)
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
    if (this.state !== 'ready' || this.queued || this.downloads.active) return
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
      ...(this.downloads.recent.length ? { lastDownload: this.downloads.recent[0] } : {}),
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
  private revocations = new Map<string, number>()
  revoke(origin: string) {
    this.grants.delete(origin)
    this.revocations.set(origin, (this.revocations.get(origin) ?? 0) + 1)
    if (this.downloads.active?.origin === origin) this.downloads.active.stop.abort()
  }
  private deliveryGuard(page: PageContext, verify: () => void) {
    const url = page.url
    const origin = this.checkUrl(url).origin
    const generation = this.revocations.get(origin)
    const version = page.documentVersion
    const granted = this.hasGrant(origin)
    return () => {
      this.controller.signal.throwIfAborted()
      if (this.revocations.get(origin) !== generation || (granted && !this.hasGrant(origin)) ||
          this.pages.get(page.pageId) !== page || page.documentVersion !== version || page.url !== url)
        throw new BrowserError('BROWSER_APPROVAL_REQUIRED', 'The original download authorization is no longer valid')
      verify()
    }
  }
  grant(origin: string) {
    this.checkUrl(origin)
    this.grants.set(origin, Date.now() + this.config.interactGrantTtlMs)
  }
  async capture<T>(page: PageContext, callId: string, signal: AbortSignal, verify: () => void,
    expect: boolean, perform: (signal: AbortSignal, start: () => void) => Promise<T>, notify?: ToolContext['downloadReceipt'], timeout?: unknown) {
    const driver = this.driver
    const store = this.store
    if (!driver || !store) throw new BrowserError('BROWSER_SESSION_CLOSED', 'Browser is closed')
    const url = page.url
    const origin = this.checkUrl(url).origin
    const version = page.documentVersion
    if (this.downloads.active)
      throw new BrowserError('BROWSER_DOWNLOAD_BUSY', 'Wait for the current export before interacting')
    if (this.downloads.uncertain.has(page.pageId))
      throw new BrowserError('BROWSER_DOWNLOAD_UNCERTAIN', 'A late download may still arrive. Verify the result or isolate a new page.')
    if (expect && !this.config.downloads.enabled)
      throw new BrowserError('BROWSER_DOWNLOAD_DENIED', 'Downloads are disabled')
    const ms = expect ? budget(timeout) : this.config.actionTimeoutMs
    const task: DownloadReceipt = { id: randomUUID(), pageId: page.pageId, callId, source: 'unknown',
      state: 'pending', phase: 'armed' }
    const stop = new AbortController()
    const bound = AbortSignal.any([signal, this.controller.signal, stop.signal])
    const retryGuard = this.deliveryGuard(page, verify)
    const deadline = Date.now() + ms
    const validate = () => {
      if (bound.aborted) throw new BrowserError('BROWSER_CANCELLED', 'Download cancelled')
      if (Date.now() >= deadline) throw new BrowserError('BROWSER_DOWNLOAD_TIMEOUT', 'Download budget exhausted')
      verify()
      if (this.pages.get(page.pageId) !== page || page.documentVersion !== version || originOf(page.url) !== origin)
        throw new BrowserError('BROWSER_STALE_REF', 'Download target changed')
    }
    let dispatched!: (result: T) => void
    const sent = new Promise<T>(resolve => { dispatched = resolve })
    const done = captureDownload({
      events: this.events, task, cdp: driver.cdp, directory: this.directory, pageId: page.pageId, frameId: page.frameId,
      origin, callId, enabled: this.config.downloads.enabled, limit: this.config.downloads.maxBytes,
      timeout: ms, expect, signal: bound, checkUrl: this.checkUrl, verify: validate,
      onResetFailure: () => { void this.close('crashed').catch(() => {}) },
      record: artifact => store.record('download', page.pageId, url, callId, artifact).at,
      publish: !expect ? undefined : (receipt, file) => this.downloads.publish(receipt, file, validate,
        artifact => store.record('download', page.pageId, url, callId, artifact).at, retryGuard)
    }, async start => {
      const result = await perform(bound, start)
      if (expect && task.phase !== 'armed') this.downloads.remember(task)
      dispatched(result)
      return result
    }).then(response => {
      if (response.download) {
        const receipt = this.downloads.remember(response.download)
        if (expect && ['timeout', 'cancelled'].includes(receipt.state) && !receipt.metrics?.originMatched)
          this.downloads.uncertain.add(page.pageId)
        notify?.(receipt)
      }
      return response
    }).finally(() => {
      this.downloads.active = undefined
      this.idle()
    })
    this.downloads.active = { task, done, stop, origin, expect }
    if (!expect) return done
    const foreground = sent.then(async result => {
      const response = await waitFor(done, 3000, signal)
      if (response) return response
      notify?.(task)
      return { result, download: task }
    })
    return Promise.race([done, foreground])
  }
  async run(action: string, input: Input, signal: AbortSignal, beforeDispatch: () => void, callId: string,
    notify?: ToolContext['downloadReceipt']) {
    const page = this.page(input)
    const abort = AbortSignal.any([signal, this.controller.signal])
    abort.throwIfAborted()
    beforeDispatch()
    const trigger = action === 'download' && input.mode === 'trigger'
    if (action === 'download' && input.mode !== undefined && !trigger)
      throw new BrowserError('BROWSER_INVALID_ARGUMENT', 'Only trigger mode is supported')
    if (trigger && (input.url !== undefined || input.useSession !== undefined))
      throw new BrowserError('BROWSER_INVALID_ARGUMENT', 'Use a single click target for trigger mode')
    if (trigger) input = { ...input, verify: { type: 'download' }, expectDownload: true }
    const active = this.downloads.active
    if (active && (action === 'download' || input.expectDownload === true) && active.task.pageId === page.pageId)
      return JSON.stringify({ action, sessionId: this.name, ...outcome(active.task) })
    if (active && action === 'click')
      throw new BrowserError('BROWSER_DOWNLOAD_BUSY', 'Wait for the current export before clicking. Use waitDownload with its downloadId.')
    let filename: string | undefined
    if (!trigger && action === 'download' && typeof input.url !== 'string') {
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
        (signal, start) => { start(); return page.requestDownload(url, signal, filename) }, notify, input.timeout)
      return JSON.stringify({ action, sessionId: this.name, ...outcome(download!) })
    }
    if (action === 'navigate') this.checkUrl(String(input.url))
    if (
      (action === 'upload' || (!trigger && action === 'download') || action === 'screenshot') &&
      this.store &&
      this.driver
    ) {
      const retryGuard = action === 'download' ? this.deliveryGuard(page, beforeDispatch) : beforeDispatch
      const started = performance.now()
      const result = await this.store.run(action, input, {
        cdp: this.driver.cdp,
        sessionId: page.sessionId,
        page,
        pageId: page.pageId,
        signal: abort,
        beforeDispatch,
        validateUpload: this.validateUpload,
        deferDelivery: action === 'download',
        checkUrl: this.checkUrl,
        callId
      }).catch(error => {
        if (action === 'download') notify?.({ state: 'failed', source: 'direct',
          code: error instanceof BrowserError ? error.code : 'BROWSER_DOWNLOAD_FAILED' })
        throw error
      })
      if (action === 'download') {
        const task: DownloadReceipt = { id: randomUUID(), callId, source: 'direct', pageId: page.pageId,
          state: 'pending', phase: 'publishing', metrics: { downloadMs: Math.round(performance.now() - started) } }
        const publishAt = performance.now()
        const receipt = this.downloads.remember(await this.downloads.publish(task,
          result.artifact as NonNullable<DownloadReceipt['artifact']>, () => { abort.throwIfAborted(); retryGuard() },
          artifact => this.store!.record('download', page.pageId, page.url, callId, artifact).at, retryGuard))
        receipt.metrics!.publishMs = Math.round(performance.now() - publishAt)
        notify?.(receipt)
        return { text: JSON.stringify({ action, sessionId: this.name, ...outcome(receipt) }) }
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
    const perform = (actionSignal = abort, start?: () => void) => page
      .run(
        trigger ? 'click' : action,
        {
          timeout: ['navigate', 'back', 'forward', 'reload'].includes(action)
            ? this.config.navigationTimeoutMs
            : this.config.actionTimeoutMs,
          ...input
        },
        actionSignal,
        beforeDispatch,
        start
      )
      .catch((error) => {
        if (this.blocked.delete(page.sessionId))
          throw new BrowserError('BROWSER_URL_BLOCKED', 'Navigation blocked by browser URL policy')
        throw error
      })
    const verifiedInteraction = action === 'click' && typeof input.verify === 'object' &&
      input.verify !== null && 'type' in input.verify && input.verify.type !== 'download'
    // Explicit UI-only clicks stay in deny mode. Ambiguous clicks retain the
    // grace window for native downloads, including links without download=.
    const monitorClick = action === 'click' && (input.expectDownload === true ||
      (input.expectDownload !== false && !verifiedInteraction))
    const watch = trigger || monitorClick ||
      (action === 'pressKey' && String(input.key).trim().toLowerCase() !== 'selectall') ||
      (action === 'type' && input.submit === true)
    const { result, download } = watch
      ? await this.capture(page, callId, abort, beforeDispatch, input.expectDownload === true, perform, notify, input.timeout)
      : { result: await perform(), download: undefined }
    if (this.blocked.delete(page.sessionId))
      throw new BrowserError('BROWSER_URL_BLOCKED', 'Navigation blocked by browser URL policy')
    if (action === 'click' && result.metrics && typeof result.metrics === 'object')
      Object.assign(result.metrics, { downloadWatch: watch })
    if (typeof result.url === 'string') result.url = safeUrl(result.url)
    if (!download) await this.store?.record(action, page.pageId, safeUrl(page.url), callId)
    return JSON.stringify({ ok: !download || download.state === 'completed', action, sessionId: this.name, ...result,
      ...(download ? { ...outcome(download), dispatch: 'sent', state: download.state } : {}), pages: this.status().pages })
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
        await this.downloads.active?.done.catch(() => {})
        this.events?.close()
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
