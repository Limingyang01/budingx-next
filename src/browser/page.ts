import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import type { Cdp } from './cdp.js'
import { BrowserError } from './errors.js'
import { guardNativeInput, installPageProbe } from './snapshot.js'

type Input = Record<string, unknown>
type ProbeMethod = keyof ReturnType<typeof installPageProbe>
type Diagnostic = { kind: string; at: string; url?: string; status?: number; category?: string }
type DialogRule = { type: string; accept: boolean; promptText?: string }
const keys: Record<string, [number, string]> = {
  ArrowDown: [40, 'ArrowDown'],
  ArrowUp: [38, 'ArrowUp'],
  ArrowLeft: [37, 'ArrowLeft'],
  ArrowRight: [39, 'ArrowRight'],
  Enter: [13, 'Enter'],
  Escape: [27, 'Escape'],
  Tab: [9, 'Tab'],
  Backspace: [8, 'Backspace'],
  Home: [36, 'Home'],
  End: [35, 'End'],
  PageUp: [33, 'PageUp'],
  PageDown: [34, 'PageDown'],
  Delete: [46, 'Delete'],
  Space: [32, 'Space']
}
const worldName = 'budingx-browser-operations'
const keyAliases = new Map(Object.keys(keys).map(key => [key.toLowerCase(), key]))
for (const direction of ['Up', 'Down', 'Left', 'Right']) keyAliases.set(direction.toLowerCase(), 'Arrow' + direction)
keyAliases.set('esc', 'Escape')
keyAliases.set('return', 'Enter')
keyAliases.set('selectall', 'SelectAll')
function fail(code: string, message = code): never {
  throw new BrowserError(code, message)
}
function safeUrl(value: unknown) {
  try {
    const url = new URL(String(value))
    return ['http:', 'https:'].includes(url.protocol)
      ? (url.origin + url.pathname).slice(0, 320)
      : url.protocol
  } catch {
    return ''
  }
}

export class PageContext {
  url = ''
  private frame = ''
  get frameId() { return this.frame }
  async focused() { return this.probe('focused', {}) as Promise<boolean> }
  async requestDownload(url: string, signal: AbortSignal, filename?: string) {
    this.check(signal)
    await this.probe('download', { url, filename })
  }
  private loader = ''
  private generation = 0
  get documentVersion() {
    return this.generation
  }
  private requestedNav = 0
  private world?: { frame: string; generation: number; id: number }
  private contexts = new Set<number>()
  private detached = false
  private listeners: Array<() => void> = []
  private entries: Diagnostic[] = []
  private dropped = 0
  private lifecycle = new Set<string>()
  private networkActivity = Date.now()
  private requests = new Map<string, { url: string; frameId?: string; loaderId?: string }>()
  private previousLoader = ''
  private dialogRule?: DialogRule
  private dialogResults?: Array<{ type: string; accepted: boolean }>
  constructor(
    private cdp: Cdp,
    readonly sessionId: string,
    readonly pageId: string
  ) {}

  private send<T = any>(method: string, params: Input = {}) {
    return this.cdp.send<T>(method, params, this.sessionId)
  }
  private listen(event: string, fn: (params: any) => void) {
    this.listeners.push(
      this.cdp.on(event, (p, sid) => {
        if (sid === this.sessionId) fn(p)
      })
    )
  }
  private setFrame(frame: { id: string; url: string; loaderId: string }) {
    if (this.frame !== frame.id || this.loader !== frame.loaderId) {
      // A navigation can abandon a request without a terminal Network event.
      // The new document's request arrives before frameNavigated; keep it.
      this.previousLoader = this.loader
      if (this.previousLoader) {
        for (const [id, request] of this.requests)
          if (request.loaderId === this.previousLoader || (request.frameId && request.frameId !== frame.id &&
              request.loaderId !== frame.loaderId)) this.requests.delete(id)
        this.networkActivity = Date.now()
      }
      this.generation++
      this.world = undefined
      this.lifecycle.clear()
    }
    this.frame = frame.id
    this.loader = frame.loaderId
    this.url = frame.url
  }
  private record(info: Omit<Diagnostic, 'at'>) {
    if (this.entries.length >= 100) {
      this.entries.shift()
      this.dropped++
    }
    this.entries.push({ ...info, at: new Date().toISOString() })
  }
  async init() {
    this.listen('Runtime.executionContextCreated', ({ context }) => {
      if (context.name === worldName) this.contexts.add(context.id)
    })
    this.listen('Runtime.executionContextDestroyed', ({ executionContextId }) =>
      this.contexts.delete(executionContextId)
    )
    this.listen('Runtime.executionContextsCleared', () => this.contexts.clear())
    this.listen('Page.frameNavigated', ({ frame }) => {
      if (!frame.parentId) this.setFrame(frame)
    })
    this.listen('Page.navigatedWithinDocument', ({ frameId, url }) => {
      if (frameId === this.frame) this.url = url
    })
    this.listen('Page.frameRequestedNavigation', ({ frameId }) => {
      if (frameId === this.frame) this.requestedNav++
    })
    this.listen('Page.lifecycleEvent', ({ frameId, loaderId, name }) => {
      if (frameId === this.frame && loaderId === this.loader) this.lifecycle.add(name)
    })
    this.listen('Page.javascriptDialogOpening', ({ type }) => {
      const rule = this.dialogRule
      this.dialogRule = undefined
      const accept = !!rule && rule.type === type && rule.accept
      this.dialogResults?.push({ type, accepted: accept })
      void this.send('Page.handleJavaScriptDialog', {
        accept,
        ...(accept && type === 'prompt' ? { promptText: rule?.promptText ?? '' } : {})
      }).catch(() => {})
    })
    this.listen('Network.requestWillBeSent', ({ requestId, request, frameId, loaderId }) => {
      if (loaderId && loaderId === this.previousLoader && loaderId !== this.loader) return
      if (this.requests.size >= 2048) this.requests.delete(this.requests.keys().next().value!)
      this.networkActivity = Date.now()
      this.requests.set(requestId, { url: safeUrl(request.url), frameId, loaderId })
    })
    this.listen('Network.responseReceived', ({ response }) => {
      if (response.status >= 400)
        this.record({ kind: 'http_error', status: response.status, url: safeUrl(response.url) })
    })
    this.listen('Network.loadingFinished', ({ requestId }) => {
      if (this.requests.delete(requestId)) this.networkActivity = Date.now()
    })
    this.listen('Network.loadingFailed', ({ requestId }) => {
      if (this.requests.has(requestId)) this.networkActivity = Date.now()
      this.record({ kind: 'request_failed', url: this.requests.get(requestId)?.url })
      this.requests.delete(requestId)
    })
    this.listen('Runtime.exceptionThrown', ({ exceptionDetails }) => {
      const category = exceptionDetails.exception?.className
      const known = [
        'Error',
        'TypeError',
        'RangeError',
        'ReferenceError',
        'SyntaxError',
        'URIError',
        'EvalError'
      ]
      this.record({
        kind: 'js_error',
        category: known.includes(category) ? category : 'Error',
        url: safeUrl(exceptionDetails.url)
      })
    })
    this.listeners.push(
      this.cdp.on('disconnected', () => {
        this.detached = true
      })
    )
    await Promise.all([
      this.send('Runtime.enable'),
      this.send('Network.enable'),
      this.send('Page.enable').then(() => this.send('Page.setLifecycleEventsEnabled', { enabled: true }))
    ])
    this.setFrame((await this.send('Page.getFrameTree')).frameTree.frame)
    return this
  }
  dispose() {
    this.detached = true
    for (const unsub of this.listeners.splice(0)) unsub()
    this.requests.clear()
    this.entries.length = 0
    this.dialogRule = undefined
  }

  private async context() {
    if (this.world) return this.world.id
    const generation = this.generation
    const frame = this.frame
    const { executionContextId } = await this.send('Page.createIsolatedWorld', {
      frameId: frame,
      worldName
    })
    const expression =
      'globalThis.__budingxProbe ??= (' +
      installPageProbe.toString() +
      ')(' +
      JSON.stringify(this.pageId + '-' + randomUUID()) +
      ')'
    await this.send('Runtime.evaluate', { expression, contextId: executionContextId, returnByValue: false })
    if (generation !== this.generation || frame !== this.frame) fail('BROWSER_STALE_REF')
    this.world = { generation, frame, id: executionContextId }
    return executionContextId as number
  }

  private async probe(method: ProbeMethod, input: Input, action = '', byValue = true, context?: number) {
    const id = context ?? (await this.context())
    const reply = await this.send('Runtime.callFunctionOn', {
      executionContextId: id,
      functionDeclaration:
        'function(method,input,action){return globalThis.__budingxProbe[method](input,action)}',
      arguments: [{ value: method }, { value: input }, { value: action }],
      returnByValue: byValue,
      userGesture: true
    })
    if (reply.exceptionDetails) {
      const code = String(reply.exceptionDetails.exception?.description).match(/\bBROWSER_[A-Z_]+\b/)?.[0]
      if (code === 'BROWSER_DOWNLOAD_LINK_REQUIRED')
        fail(code, 'No same-origin HTTP(S) link. path is upload-only. Do not retry download with this target. Use click with expectDownload=true on the export control, then inspect download.state and artifact.path.')
      if (code === 'BROWSER_INVALID_SELECTOR')
        fail(code, method === 'wait'
          ? 'Invalid CSS. Use a native CSS selector in value, or wait with for="text" and a literal value.'
          : 'Invalid CSS. Use a snapshot ref or native CSS, not text=, :has-text() or XPath. For click, omit selector and pass exact visible text in text.')
      if (code === 'BROWSER_ELEMENT_AMBIGUOUS')
        fail(code, 'Multiple matches. Use a unique CSS selector or a fresh snapshot ref. For select, also check the option value.')
      if (code === 'BROWSER_ELEMENT_NOT_FOUND')
        fail(code, 'No matching target. Check the active tab and take a fresh snapshot. For click use a ref, native CSS selector or exact visible text.')
      fail(code ?? 'BROWSER_PAGE_ACTION_FAILED')
    }
    return byValue ? reply.result.value : reply.result
  }

  private check(signal: AbortSignal) {
    if (signal.aborted) fail('BROWSER_CANCELLED')
    if (this.detached) fail('BROWSER_DISCONNECTED')
  }
  private async until<T>(
    condition: () => Promise<T | undefined>,
    deadline: number,
    signal: AbortSignal,
    timeoutCode = 'BROWSER_TIMEOUT'
  ) {
    while (true) {
      this.check(signal)
      const result = await condition()
      if (result !== undefined) return result
      if (Date.now() >= deadline) fail(timeoutCode, 'Condition timed out on ' + safeUrl(this.url))
      await delay(Math.min(30, Math.max(1, deadline - Date.now())), undefined, { signal }).catch(() =>
        fail('BROWSER_CANCELLED')
      )
    }
  }

  async pinTarget(input: Input): Promise<string> {
    return this.probe('pin', input)
  }

  async resolveFileInput(input: Input, signal: AbortSignal): Promise<{ objectId: string }> {
    this.check(signal)
    const result = await this.probe('file', input, '', false)
    this.check(signal)
    return { objectId: result.objectId }
  }
  async downloadUrl(input: Input, signal: AbortSignal): Promise<string> {
    return (await this.downloadTarget(input, signal)).url
  }
  async downloadTarget(input: Input, signal: AbortSignal): Promise<{ url: string; filename?: string }> {
    this.check(signal)
    if (!input.ref && !input.selector)
      fail('BROWSER_DOWNLOAD_LINK_REQUIRED', 'Provide a same-origin file url or a snapshot ref marked downloadLink. path is upload-only.')
    return this.probe('link', input)
  }

  private async navigate(action: string, input: Input, signal: AbortSignal, deadline: number) {
    const wake = input.wait ?? 'load'
    const required = (
      { load: 'load', domcontentloaded: 'DOMContentLoaded', networkidle: 'networkIdle' } as Record<
        string,
        string
      >
    )[String(wake)]
    if (!required) fail('BROWSER_INVALID_ARGUMENT')
    const prior = this.generation
    const oldUrl = this.url
    let loaderId: string | undefined
    if (action === 'navigate') {
      const result = await this.send('Page.navigate', { url: input.url })
      if (result.errorText) fail('BROWSER_NAVIGATION_FAILED', 'Page navigation failed')
      loaderId = result.loaderId
      if (!loaderId) return
    } else if (action === 'reload') await this.send('Page.reload')
    else {
      const history = await this.send('Page.getNavigationHistory')
      const next = history.entries[history.currentIndex + (action === 'back' ? -1 : 1)]
      if (!next) fail('BROWSER_NO_HISTORY')
      await this.send('Page.navigateToHistoryEntry', { entryId: next.id })
    }
    try {
      await this.until(
        async () => {
          const expected = loaderId
            ? this.loader === loaderId
            : this.generation !== prior || this.url !== oldUrl
          return expected && this.lifecycle.has(required) ? true : undefined
        },
        deadline,
        signal,
        'BROWSER_NAVIGATION_TIMEOUT'
      )
    } catch (error) {
      if (signal.aborted) await this.send('Page.stopLoading').catch(() => {})
      throw error
    }
  }

  async run(
    action: string,
    input: Input,
    signal: AbortSignal,
    beforeDispatch: () => void = () => {},
    onDispatch?: () => void
  ): Promise<Record<string, unknown>> {
    this.check(signal)
    const navigating = ['navigate', 'back', 'forward', 'reload'].includes(action)
    const timeout = Number(input.timeout ?? (navigating ? 30_000 : 15_000))
    if (!Number.isFinite(timeout) || timeout <= 0 || timeout > 300_000) fail('BROWSER_INVALID_ARGUMENT')
    const deadline = Date.now() + timeout
    if (action === 'diagnostics') {
      const limit = Math.max(1, Math.min(100, Math.trunc(Number(input.limit) || 30)))
      return {
        pageId: this.pageId,
        entries: this.entries.slice(-limit),
        truncated: this.dropped > 0 || this.entries.length > limit,
        untrusted: true
      }
    }
    if (navigating) {
      beforeDispatch()
      await this.navigate(action, input, signal, deadline)
      return { pageId: this.pageId, url: this.url, state: 'navigated' }
    }
    if (action === 'snapshot') return { pageId: this.pageId, ...(await this.probe('snapshot', input)) }
    if (action === 'find') {
      const text = input.text ?? input.query
      if (typeof text !== 'string' || !text.trim()) fail('BROWSER_INVALID_ARGUMENT', 'find requires text')
      return { pageId: this.pageId, ...(await this.probe('snapshot', { text, include_text: false }, 'find')) }
    }
    if (action === 'wait') {
      if (
        !['url', 'network_idle', 'selector', 'text'].includes(String(input.for)) ||
        (input.for !== 'network_idle' && (typeof input.value !== 'string' || !input.value))
      )
        fail('BROWSER_INVALID_ARGUMENT')
      await this.until(
        async () => {
          if (input.for === 'url') return this.url === input.value ? true : undefined
          if (input.for === 'network_idle')
            return !this.requests.size && Date.now() - this.networkActivity >= 500 ? true : undefined
          const generation = this.generation
          try {
            return (await this.probe('wait', input)) || undefined
          } catch (error) {
            // A DOM wait can outlive the document that initiated it.
            if (
              generation !== this.generation ||
              (error instanceof BrowserError &&
                (error.code === 'BROWSER_STALE_REF' ||
                  (error.code === 'BROWSER_CDP_FAILED' &&
                    /context.*(destroyed|specified id)|Cannot find context/i.test(error.message))))
            ) {
              this.world = undefined
              return undefined
            }
            throw error
          }
        },
        deadline,
        signal
      )
      return { pageId: this.pageId, url: this.url, state: 'ready' }
    }
    if (!['click', 'type', 'select', 'scroll', 'hover', 'pressKey'].includes(action))
      fail('BROWSER_UNSUPPORTED')
    if (action === 'click') {
      if ('x' in input || 'y' in input || 'coordinateSpace' in input)
        fail('BROWSER_INVALID_ARGUMENT', 'Browser click needs a ref from find or snapshot, CSS selector or exact text. Use desktop coordinates only with computer_click.')
      const targets = [input.ref, input.selector, input.text].filter(value => value !== undefined)
      if (targets.length > 1 || (targets.length === 1 && (typeof targets[0] !== 'string' || !targets[0].trim())))
        fail('BROWSER_INVALID_ARGUMENT', 'Choose exactly one non-empty click target: ref, selector or text.')
    }
    const keyName = typeof input.key === 'string' ? keyAliases.get(input.key.trim().toLowerCase()) : undefined
    if (action === 'pressKey' && !keyName)
      fail('BROWSER_UNSUPPORTED', 'For replacement use fill (type with clear:true). Use one browser key: ' + Object.keys(keys).join(', '))
    const rule = input.onDialog as DialogRule | undefined
    if (
      rule &&
      (typeof rule.accept !== 'boolean' ||
        !['alert', 'prompt', 'confirm', 'beforeunload'].includes(rule.type) ||
        (rule.promptText !== undefined && typeof rule.promptText !== 'string'))
    )
      fail('BROWSER_INVALID_ARGUMENT')
    const expected = input.verify === 'download' ? { type: 'download' } : input.verify as Input | undefined
    if (expected !== undefined && (!expected || action !== 'click' ||
      !['expanded', 'visibleText', 'changed', 'download'].includes(String(expected.type)) ||
      (expected.type === 'expanded' && expected.value !== undefined && typeof expected.value !== 'boolean') ||
      (expected.type === 'changed' && (typeof expected.ref !== 'string' || !expected.ref)) ||
      (expected.type === 'visibleText' && (typeof expected.value !== 'string' || !expected.value.trim())) ||
      (expected.type === 'download' && !input.expectDownload && input.mode !== 'trigger')))
      fail('BROWSER_INVALID_ARGUMENT', 'click verify: expanded uses a boolean, visibleText needs value, changed needs a result ref, download needs expectDownload:true.')
    const metrics: Record<string, number> = {}
    let mark = performance.now()
    const elapsed = (key: string) => {
      const now = performance.now()
      metrics[key] = Math.round(now - mark)
      mark = now
    }
    const context = await this.context()
    const generation = this.generation
    const requested = this.requestedNav
    const startUrl = this.url
    let ref = input.ref
    const focusedTarget = (action === 'type' || action === 'pressKey') && ref === undefined && input.selector === undefined
    const windowScroll = action === 'scroll' && !ref && !input.selector
    if (!windowScroll) {
      let previous: string | undefined
      const appearBy = Math.min(deadline - 60, Date.now() + 750)
      await this.until(
        async () => {
          if (generation !== this.generation) fail('BROWSER_STALE_REF')
          // Only wait for the initial lookup. Never re-resolve a pinned element or replay input.
          const info = await this.probe('prepare', { ...input, ref }, action, true, context).catch(error => {
            if (error instanceof BrowserError && error.code === 'BROWSER_ELEMENT_NOT_FOUND' &&
                ref === undefined && (input.selector || (action === 'click' && input.text)) &&
                Date.now() < appearBy) return undefined
            throw error
          })
          if (!info) return undefined
          ref = info.ref
          if (action === 'click') {
            metrics.viewportWidth = info.viewportWidth
            metrics.viewportHeight = info.viewportHeight
            metrics.viewportScale = info.viewportScale
          }
          const current = JSON.stringify(info.point)
          const stable = info.point && current === previous
          previous = current
          return stable || undefined
        },
        deadline,
        signal
      )
    }
    this.check(signal)
    beforeDispatch()
    if (generation !== this.generation) fail('BROWSER_STALE_REF')
    elapsed('clickLocateMs')
    const verification = expected && expected.type !== 'download'
      ? { ...expected, ref: expected.type === 'expanded' ? ref : expected.ref, trigger: ref } : undefined
    const menuResult = async (existing = false) => {
      if (action !== 'click' || input.expectDownload || generation !== this.generation ||
          requested !== this.requestedNav || startUrl !== this.url) return {}
      const menu = await this.probe('menu', { ref, existing }, action, true, context).catch(() => undefined)
      return menu ? { menu, untrusted: true } : {}
    }
    if (verification && await this.probe('verify', verification, 'before', true, context))
      return { pageId: this.pageId, url: this.url, state: 'completed', dispatch: 'not_needed',
        verification: 'already_satisfied', metrics, ...(await menuResult(true)) }
    const selectAll = action === 'pressKey' && keyName === 'SelectAll'
    const native = (!selectAll && ['click', 'hover', 'pressKey'].includes(action)) || (action === 'type' && input.submit)
    const button = String(input.button ?? 'left')
    if (action === 'click' && !['left', 'middle', 'right'].includes(button)) fail('BROWSER_INVALID_ARGUMENT')
    // Chromium throttles native input on a background tab. Activate the page
    // selected for this action; discovery and read operations keep focus intact.
    if (native) await this.send('Page.bringToFront')
    elapsed('clickActivateMs')
    const interceptor = native
      ? (
          await this.send('Page.addScriptToEvaluateOnNewDocument', {
            source: '(' + guardNativeInput.toString() + ')()',
            worldName,
            runImmediately: true
          })
        ).identifier
      : undefined
    elapsed('clickGuardMs')
    this.dialogRule = rule
    const dialogs: Array<{ type: string; accepted: boolean }> = []
    this.dialogResults = dialogs
    let released = false
    try {
      this.check(signal)
      beforeDispatch()
      if (generation !== this.generation) fail('BROWSER_STALE_REF')
      const point = await this.probe(
        windowScroll ? 'scrollWindow' : 'perform',
        { ...input, ref, focusedTarget, selectAll },
        action,
        true,
        context
      )
      if (selectAll) return { pageId: this.pageId, url: this.url, state: 'completed', dialogs }
      if (action === 'click') {
        this.check(signal)
        beforeDispatch()
        if (generation !== this.generation) fail('BROWSER_STALE_REF')
        const measure = async <T>(key: string, operation: () => Promise<T>) => {
          const start = performance.now()
          try { return await operation() }
          finally { metrics[key] = (metrics[key] ?? 0) + Math.round(performance.now() - start) }
        }
        const mouse = { x: point.x, y: point.y, button, clickCount: 1 }
        await measure('mouseMoveMs', () => this.send('Input.dispatchMouseEvent', {
          type: 'mouseMoved', x: point.x, y: point.y
        }))
        const refreshed = await measure('clickRecheckMs', () =>
          this.probe('prepare', { ref, text: input.text }, action, true, context))
        if (!refreshed.point || generation !== this.generation) fail('BROWSER_STALE_REF')
        this.check(signal)
        beforeDispatch()
        mouse.x = refreshed.point.x
        mouse.y = refreshed.point.y
        onDispatch?.()
        await measure('mouseDownMs', () => this.send('Input.dispatchMouseEvent', { ...mouse, type: 'mousePressed' }))
        if (generation === this.generation) {
          // Focusing or hovering a control may change layout between down and up.
          const release = await measure('clickRecheckMs', () =>
            this.probe('prepare', { ref }, action, true, context).catch(() => undefined))
          await measure('mouseUpMs', () => this.send('Input.dispatchMouseEvent', {
            ...mouse,
            x: release?.point?.x ?? mouse.x,
            y: release?.point?.y ?? mouse.y,
            type: 'mouseReleased'
          }))
        }
      }
      if (action === 'hover') {
        this.check(signal)
        beforeDispatch()
        if (generation !== this.generation) fail('BROWSER_STALE_REF')
        await this.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: point.x, y: point.y })
      }
      if (action === 'pressKey' || (action === 'type' && input.submit)) {
        this.check(signal)
        beforeDispatch()
        if (generation !== this.generation)
          return { pageId: this.pageId, state: 'navigated', url: this.url, dialogs,
            ...(action === 'type' ? { enterSent: false } : {}) }
        const name = action === 'pressKey' ? keyName! : 'Enter'
        const [keyCode, code] = keys[name]
        const key = name === 'Space' ? ' ' : name
        const base = { key, code, windowsVirtualKeyCode: keyCode, nativeVirtualKeyCode: keyCode }
        onDispatch?.()
        await this.send('Input.dispatchKeyEvent', {
          ...base,
          type: 'keyDown',
          ...(key === 'Enter' ? { text: '\r' } : key === ' ' ? { text: ' ' } : {})
        })
        if (this.generation === generation)
          await this.send('Input.dispatchKeyEvent', { ...base, type: 'keyUp' })
      }
      elapsed('clickDispatchMs')
      // Wait for the target's protocol queue to expose navigation caused by the action.
      await this.send('Page.getFrameTree')
      const navigated =
        generation !== this.generation || requested !== this.requestedNav || startUrl !== this.url
      if (native && !navigated) {
        // A target may remove itself after mousedown. Input was already dispatched.
        const delivered = await this.probe('received', { ref }, action, true, context).catch((error) => {
          if (error instanceof BrowserError && error.code === 'BROWSER_STALE_REF') return false
          throw error
        })
        if (!delivered && !verification) return { pageId: this.pageId, url: this.url, state: 'outcome_unknown', dialogs,
          dispatch: 'sent', verification: 'unconfirmed', metrics }
      }
      if (verification) {
        // Never keep the input guard active during a business-state wait.
        await this.releaseGuard(interceptor, metrics)
        released = true
        mark = performance.now()
        const until = Math.min(deadline, Date.now() + Number(input.timeout ?? 2000))
        let verified = false
        do {
          this.check(signal)
          if (generation !== this.generation) break
          if (await this.probe('verify', verification, 'after', true, context).catch(() => false)) {
            verified = true
            break
          }
          await delay(60)
        } while (Date.now() < until)
        elapsed('clickVerifyMs')
        return { pageId: this.pageId, url: this.url, dialogs, metrics, dispatch: 'sent', ...(await menuResult()),
          state: verified ? 'completed' : 'outcome_unknown', verification: verified ? 'verified' : 'unconfirmed',
          ...(!verified ? { hint: 'Observe before continuing. Do not repeat this click automatically.' } : {}) }
      }
      elapsed('clickVerifyMs')
      return { ...(await menuResult()),
        ...(action === 'click' ? { metrics, dispatch: 'sent', verification: 'not_requested' } : {}),
        pageId: this.pageId, url: this.url, state: navigated ? 'navigated' : 'completed', dialogs,
        ...(action === 'type' ? { enterSent: Boolean(input.submit), inputMode: input.clear ? 'replace' : 'insert' } : {}) }
    } catch (error) {
      if (
        error instanceof BrowserError &&
        !['BROWSER_CDP_FAILED', 'BROWSER_DISCONNECTED', 'BROWSER_TIMEOUT', 'BROWSER_CANCELLED'].includes(
          error.code
        )
      )
        throw error
      return {
        pageId: this.pageId,
        url: this.url,
        state: 'outcome_unknown',
        ...(action === 'click' ? { metrics, verification: 'unconfirmed' } : {}),
        dialogs,
        hint: 'Inspect the page before considering another action.'
      }
    } finally {
      this.dialogRule = undefined
      this.dialogResults = undefined
      if (!released) await this.releaseGuard(interceptor, metrics)
    }
  }

  private async releaseGuard(interceptor: string | undefined, metrics: Record<string, number>) {
    if (!interceptor) return
    const start = performance.now()
    await this.send('Page.removeScriptToEvaluateOnNewDocument', { identifier: interceptor }).catch(() => {})
    await Promise.all([...this.contexts].map(contextId => this.send('Runtime.evaluate', {
      expression: 'globalThis.__budingxInputGuard?.clear()',
      contextId
    }).catch(() => {})))
    metrics.clickCleanupMs = Math.round(performance.now() - start)
  }
}

export async function createPage(cdp: Cdp, sessionId: string, pageId: string) {
  const page = new PageContext(cdp, sessionId, pageId)
  try {
    return await page.init()
  } catch (error) {
    page.dispose()
    throw error
  }
}
