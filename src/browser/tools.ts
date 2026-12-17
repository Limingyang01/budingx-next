import { createHash, randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { dataRoot } from '../storage/paths.js'
import type { PermissionMode } from '../core/permissions.js'
import type { ToolContext, ToolHandler, ToolResult } from '../core/tools.js'
import { BrowserError, FULL_AUTO_REQUIRED } from './errors.js'
import { downloadList, openPublished } from './download-view.js'
import { BrowserSession } from './session.js'
import { loadBrowserConfig } from './config.js'

type Input = Record<string, unknown>
const actions = [
  'list',
  'open',
  'newTab',
  'close',
  'status',
  'navigate',
  'snapshot',
  'find',
  'click',
  'type',
  'fill',
  'select',
  'scroll',
  'pressKey',
  'hover',
  'wait',
  'back',
  'forward',
  'reload',
  'diagnostics',
  'screenshot',
  'upload',
  'downloads',
  'downloadStatus',
  'waitDownload',
  'retryDelivery',
  'download'
]
const interact = new Set(['click', 'type', 'select', 'scroll', 'pressKey', 'hover', 'upload', 'download'])
/** Preserve the old action syntax while routing ordinary text (including English verbs) to the model. */
export function isBrowserActionCommand(args: string): boolean {
  if (!args.trim() || /^(?:openFile|reveal)(?:\s|$)/.test(args.trim())) return true
  const [, action, rest] = /^(\S+)(?:\s+([\s\S]*))?$/.exec(args.trim())!
  if (!actions.includes(action) && action !== 'allow' && action !== 'revoke') return false
  return !rest || rest.startsWith('{') ||
    (['open', 'newTab', 'navigate'].includes(action) && /^https?:\/\/\S+$/i.test(rest))
}

function requestsNewTab(request = ''): boolean {
  return request.split(/[，。！？；,;\n]/).some(clause =>
    /新(?:的)?\s*(?:标签(?:页)?|页签)|(?:新开|再开|再建|再打开|开另一).*(?:标签|页签)|\b(?:new|another|additional|separate)\s+(?:browser\s+)?tab(?:s)?\b/iu.test(clause) &&
    !/不要|不用|无需|不必|禁止|别|\b(?:no|not|never|without|don['’]t)\b/iu.test(clause)
  )
}

let globalCount = 0
function object(value: unknown): Input {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Input) : {}
}
function canonicalAction(input: Input) {
  const action = String(input.action ?? 'list')
  if (action === 'fill') return 'type'
  if (['keypress', 'press_key', 'presskey', 'keyPress'].includes(action)) return 'pressKey'
  return action
}

function browserInput(raw: Input): Input {
  const action = canonicalAction(raw)
  if (action === 'type') {
    if (['clear', 'submit'].some(k => raw[k] !== undefined && typeof raw[k] !== 'boolean') ||
        (raw.action === 'fill' && raw.clear === false))
      throw new BrowserError('BROWSER_INVALID_ARGUMENT', 'Use boolean clear and submit. fill replaces text; use type to insert.')
    if (raw.action === 'fill') return { ...raw, action, clear: true }
  }
  if (action !== 'pressKey') return raw
  const { keys, ...rest } = raw
  if (keys !== undefined && raw.key !== undefined)
    throw new BrowserError('BROWSER_INVALID_ARGUMENT', 'Choose key or keys, never both. Example: {"action":"pressKey","key":"Enter"}.')
  const key = Array.isArray(keys) && keys.length === 1 ? keys[0] : keys === undefined ? raw.key : keys
  const shortcut = Array.isArray(keys) && keys.length === 2 && keys.every(k => typeof k === 'string')
    ? keys.join('+') : key
  if (typeof shortcut === 'string' && /^(?:ctrl|control|cmd|command|meta)\+a$/i.test(shortcut.trim()))
    return { ...rest, action, key: 'SelectAll' }
  if (Array.isArray(keys) && keys.length !== 1)
    throw new BrowserError('BROWSER_UNSUPPORTED', 'Use one key: {"action":"pressKey","key":"Enter"}. For replacement use type with clear:true or fill. Do not retry the shortcut.')
  if (typeof key !== 'string' || !key.trim())
    throw new BrowserError('BROWSER_INVALID_ARGUMENT', 'Use {"action":"pressKey","key":"Enter"} for a single key.')
  return { ...rest, action, key }
}

function errorText(error: unknown) {
  return JSON.stringify({
    ok: false,
    code:
      error instanceof BrowserError ? error.code : ((error as { code?: string })?.code ?? 'BROWSER_FAILED'),
    message: error instanceof Error ? error.message.slice(0, 220) : 'Browser action failed'
  })
}
function publicInput(input: unknown): Input {
  const data = object(input)
  const copy: Input = {}
  for (const field of ['action', 'session', 'sessionId', 'pageId', 'ref', 'direction', 'button', 'wait', 'timeout'])
    if (field in data) copy[field] = data[field]
  if (typeof data.text === 'string') copy.text = '[length ' + data.text.length + ']'
  if (typeof data.selector === 'string') copy.selector = '[redacted]'
  if (data.action === 'download' && typeof data.url === 'string') copy.url = '[redacted]'
  for (const key of ['expectDownload', 'useSession', 'clear', 'submit']) if (typeof data[key] === 'boolean') copy[key] = data[key]
  if (data.onDialog)
    copy.onDialog = { type: object(data.onDialog).type, accept: object(data.onDialog).accept }
  return copy
}

export function createBrowserHost(options: {
  home?: string
  getMode: () => PermissionMode
  validateUpload: (path: string) => string
  checkPolicy: () => boolean
}) {
  const owners = new Map<string, Map<string, BrowserSession>>()
  const selected = new Map<string, BrowserSession>()
  function readySession(owner: string, headless?: boolean) {
    const matches = (session: BrowserSession | undefined) =>
      session?.state === 'ready' && (headless === undefined || session.config.headless === headless)
    const current = selected.get(owner)
    if (matches(current)) return current
    return [...(owners.get(owner)?.values() ?? [])].reverse().find(matches)
  }
  function lookup(owner: string, input: Input) {
    const table = owners.get(owner)
    const name = input.session ?? input.sessionId
    const pageId = input.pageId
    if (name === undefined && typeof pageId === 'string') {
      const session = [...(table?.values() ?? [])].find(s => s.state === 'ready' && s.pages.has(pageId))
      if (session) return session
      throw new BrowserError('BROWSER_UNKNOWN_PAGE', 'Choose a current pageId from Browser list')
    }
    const session = name === undefined
      ? readySession(owner) ?? selected.get(owner) ?? table?.get('default')
      : table?.get(String(name))
    if (!session) {
      if (name !== undefined && [...owners.values()].some((other) => other.has(String(name))))
        throw new BrowserError('BROWSER_NOT_OWNER', 'Browser session belongs to another owner')
      throw new BrowserError('BROWSER_UNKNOWN_SESSION', 'Open this browser session first')
    }
    return session
  }
  function mustUseFull(mode?: PermissionMode) {
    if (options.getMode() !== 'full_access' || mode !== 'full_access')
      throw new BrowserError('BROWSER_MODE_REQUIRED', FULL_AUTO_REQUIRED)
    if (!options.checkPolicy()) throw new BrowserError('BROWSER_INTERACT_DENIED', 'Browser denied by policy')
  }
  function target(session: BrowserSession, input: Input) {
    const page = session.page(input)
    const origin = URL.canParse(page.url) ? new URL(page.url).origin : ''
    return { session, page, origin, version: page.documentVersion }
  }
  type Target = ReturnType<typeof target>
  const exports = new WeakMap<Target['page'], { turn: string; version: number; ids: Map<string, string> }>()
  const rejectedDownloads = new WeakMap<Target['page'], {
    turn: string
    version: number
    targets: Map<string, string>
  }>()
  async function execute(
    data: unknown,
    ctx: ToolContext,
    direct: boolean,
    pinned?: Target
  ): Promise<ToolResult> {
    try {
      mustUseFull(ctx.permissionMode)
      const owner = ctx.sessionId
      if (!owner) throw new BrowserError('BROWSER_NOT_OWNER', 'Missing owner identity')
      ctx.traceToolInput?.('Browser', data)
      const input = browserInput(object(data))
      const requestedAction = String(input.action ?? 'list')
      const reuseTab = requestedAction === 'newTab' && !direct && !requestsNewTab(ctx.userRequest)
      const action = reuseTab ? 'open' : requestedAction
      if (!actions.includes(action) && !(direct && ['allow', 'revoke'].includes(action)))
        throw new BrowserError('BROWSER_UNSUPPORTED', 'Unknown browser action. Use pressKey with key (one string), fill with ref and text to replace, submit:true for Enter, or click the Search button by ref. Check the action enum before retrying.')
      const callId = ctx.callId ?? randomUUID()
      if (action === 'list')
        return JSON.stringify({
          ok: true,
          sessions: [...(owners.get(owner)?.values() ?? [])].map((s) => s.status())
        })
      if (action === 'open') {
        const config = loadBrowserConfig(options.home)
        if (input.headless !== undefined && typeof input.headless !== 'boolean')
          throw new BrowserError('BROWSER_INVALID_ARGUMENT', 'headless must be true or false')
        const table = owners.get(owner) ?? new Map<string, BrowserSession>()
        const explicit = input.session ?? input.sessionId
        const existingByPage = input.pageId === undefined ? undefined : lookup(owner, input)
        const preferred = readySession(owner, input.headless)
        const defaultSession = table.get('default')
        const needsOtherMode = defaultSession?.state === 'ready' &&
          typeof input.headless === 'boolean' && defaultSession.config.headless !== input.headless
        const defaultName = needsOtherMode ? (input.headless ? 'default-headless' : 'default-headed') : 'default'
        const name = String(explicit ?? existingByPage?.name ?? preferred?.name ?? defaultName)
        if (typeof input.headless === 'boolean') config.headless = input.headless
        if (!/^[\w-]{1,64}$/.test(name))
          throw new BrowserError('BROWSER_CONFIG_INVALID', 'Invalid session name')
        const existing = table.get(name)
        if (existing?.state === 'ready') {
          if (typeof input.headless === 'boolean' && existing.config.headless !== config.headless)
            throw new BrowserError('BROWSER_SESSION_MODE_MISMATCH', 'That session uses a different visibility mode; use a different session name')
          await existing.enqueue(async () => {
            mustUseFull(ctx.permissionMode)
            ctx.signal.throwIfAborted()
            const page = existing.page(input)
            if (typeof input.url === 'string' && (!URL.canParse(input.url) || new URL(input.url).href !== page.url))
              await existing.run('navigate', input, ctx.signal, () => mustUseFull(ctx.permissionMode), callId)
            existing.active = page.pageId
            selected.set(owner, existing)
          })
          return JSON.stringify({ ok: true, reused: true, ...existing.status() })
        }
        const active = [...table.values()].filter((s) => !['closed', 'crashed'].includes(s.state))
        if (
          active.some((s) => s.name === name) ||
          active.length >= config.maxSessions ||
          globalCount >= config.maxGlobalSessions
        )
          throw new BrowserError('BROWSER_SESSION_LIMIT', 'Session already active or capacity reached')
        const ownerDir = /^[a-z0-9-]{1,100}$/i.test(owner)
          ? owner
          : createHash('sha256').update(owner).digest('hex')
        const directory = join(dataRoot(options.home), 'browser', ownerDir, randomUUID())
        const session = new BrowserSession(name, directory, config, options.validateUpload, () => {
          globalCount--
        }, options.home)
        owners.set(owner, table)
        table.set(name, session)
        globalCount++
        const cancel = () => {
          void session.close('cancelled').catch(() => {})
        }
        ctx.signal.addEventListener('abort', cancel, { once: true })
        try {
          ctx.signal.throwIfAborted()
          await session.open()
          if (input.url)
            await session.enqueue(() =>
              session.run('navigate', input, ctx.signal, () => mustUseFull(ctx.permissionMode), callId)
            )
          if (session.state === 'ready') selected.set(owner, session)
          return JSON.stringify({ ok: true, ...session.status() })
        } catch (error) {
          await session.close('crashed')
          throw error
        } finally {
          ctx.signal.removeEventListener('abort', cancel)
        }
      }
      const session = lookup(owner, input)
      if (['downloads', 'downloadStatus', 'waitDownload', 'retryDelivery'].includes(action)) {
        const verify = () => {
          mustUseFull(ctx.permissionMode)
          ctx.signal.throwIfAborted()
          session.controller.signal.throwIfAborted()
        }
        verify()
        const result = await session.downloads.query(action, input, ctx.signal, verify)
        verify()
        if ('download' in result && !result.download.restored) ctx.downloadReceipt?.(result.download)
        return JSON.stringify({ action, sessionId: session.name, ...result })
      }
      if (action === 'revoke') {
        const { origin } = target(session, input)
        session.revoke(origin)
        return JSON.stringify({ ok: true, ...session.status() })
      }
      if (action === 'status') return JSON.stringify({ ok: true, ...session.status() })
      if (action === 'close') {
        await session.close()
        return JSON.stringify({ ok: true, ...session.status() })
      }
      return await session.enqueue(async () => {
        mustUseFull(ctx.permissionMode)
        if (action === 'newTab') {
          const result = await session.newTab(input, ctx.signal, () => mustUseFull(ctx.permissionMode), callId)
          selected.set(owner, session)
          return result
        }
        const current = target(session, input)
        if (action === 'allow') {
          session.grant(current.origin)
          return JSON.stringify({ ok: true, ...session.status() })
        }
        const verify = () => {
          mustUseFull(ctx.permissionMode)
          const now = target(session, input)
          if (
            now.page !== current.page ||
            now.origin !== current.origin ||
            (pinned &&
              (pinned.page !== now.page || pinned.origin !== now.origin || pinned.version !== now.version))
          )
            throw new BrowserError('BROWSER_STALE_REF', 'Page changed before the action')
          if (!direct && !ctx.browserTask && interact.has(action) && !session.hasGrant(now.origin)) {
            if (!pinned || !ctx.userApproved)
              throw new BrowserError('BROWSER_APPROVAL_REQUIRED', 'User approval required for this origin')
          }
        }
        verify()
        const run = () => session.run(action, input, ctx.signal, verify, callId, ctx.downloadReceipt)
        // Deduplicate confirmed dispatches even when a fast export has already completed.
        const explicit = (action === 'download' && input.mode === 'trigger') ||
          (['click', 'pressKey', 'type'].includes(action) && input.expectDownload === true)
        const exportKey = createHash('sha256').update(JSON.stringify([
          action === 'download' ? 'click' : action, input.ref, input.selector, input.text, input.key
        ])).digest('hex')
        let prior = exports.get(current.page)
        if (explicit && ctx.turnId && !direct) {
          if (!prior || prior.turn !== ctx.turnId || prior.version !== current.version) {
            prior = { turn: ctx.turnId, version: current.version, ids: new Map() }
            exports.set(current.page, prior)
          }
          const downloadId = prior.ids.get(exportKey)
          if (downloadId) {
            const previous = await session.downloads.query('downloadStatus', { downloadId }, ctx.signal, verify)
            return JSON.stringify({ action, sessionId: session.name, dispatch: 'not_repeated', ...previous })
          }
        }
        let result: ToolResult
        if (action === 'download' && ctx.turnId && !direct) {
          // Only the effective target matters. Changing path cannot turn a menu into a link.
          const target = typeof input.url === 'string' ? ['url', input.url]
            : typeof input.ref === 'string' ? ['ref', input.ref] : ['selector', input.selector]
          const key = createHash('sha256').update(JSON.stringify([target, input.mode === 'trigger', input.useSession === true])).digest('hex')
          let rejected = rejectedDownloads.get(current.page)
          if (!rejected || rejected.turn !== ctx.turnId || rejected.version !== current.version) {
            rejected = { turn: ctx.turnId, version: current.version, targets: new Map() }
            rejectedDownloads.set(current.page, rejected)
          }
          const reason = rejected.targets.get(key)
          if (reason) throw new BrowserError('BROWSER_DOWNLOAD_RETRY_BLOCKED', 'Duplicate not dispatched. ' + reason)
          try {
            result = await run()
          } catch (error) {
            if (error instanceof BrowserError && ['BROWSER_DOWNLOAD_LINK_REQUIRED', 'BROWSER_DOWNLOAD_DENIED',
              'BROWSER_DOWNLOAD_TOO_LARGE', 'BROWSER_DOWNLOAD_AUTH_REQUIRED'].includes(error.code))
              rejected.targets.set(key, error.message)
            throw error
          }
        } else {
          result = await run()
          if (interact.has(action)) rejectedDownloads.delete(current.page)
        }
        if (explicit && ctx.turnId && !direct && prior) {
          const receipt = JSON.parse(typeof result === 'string' ? result : result.text).download
          if (receipt?.id && receipt.callId === callId) prior.ids.set(exportKey, receipt.id)
        }
        if (session.pages.has(current.page.pageId)) {
          session.active = current.page.pageId
          selected.set(owner, session)
        }
        if (
          !direct &&
          !ctx.browserTask &&
          ctx.userApproved &&
          pinned &&
          interact.has(action) &&
          current.page.documentVersion === pinned.version &&
          current.page.url &&
          new URL(current.page.url).origin === pinned.origin
        ) {
          const outcome = JSON.parse(typeof result === 'string' ? result : result.text)
          if (outcome.ok && outcome.state !== 'outcome_unknown') session.grant(pinned.origin)
        }
        return result
      })
    } catch (error) {
      const text = errorText(error)
      if (direct) return text
      throw new BrowserError((error as { code?: string })?.code ?? 'BROWSER_FAILED', text)
    }
  }
  const tool: ToolHandler = {
    name: 'Browser',
    traceActions: actions,
    summary:
      'Operate an isolated browser in full auto mode. Use list to find sessions, open with headless=false for a visible window, navigate to reuse the tab. Use newTab only on explicit request. Target a tab with sessionId and pageId. Refresh snapshot after navigation, tab switches or a stale ref. For click choose ONE target: snapshot ref, unique CSS selector or exact visible text. To search, use {"action":"fill","ref":"<current ref>","text":"<query>","submit":true} for Enter, OR omit submit and click the Search button once. Check the exact result before export. For UI-only clicks pass expectDownload:false. Use verify:{type:"expanded"} or verify:{type:"visibleText",value:"Download"} to check the result in the same call. Reuse menu.items refs directly; when the receipt is verified do not repeat find/snapshot/screenshot. Use find only for missing refs. On the exact export item use download with mode=trigger. For pending use waitDownload with downloadId; completed + persistent is final: report the exact saved path, no downloadStatus or shell check. type inserts at the caret unless clear:true. For a single key use {"action":"pressKey","key":"Enter"}; never type key names as text. Both can target the focused editable field. For wait supply for and value except network_idle. Redacted history values are not arguments.',
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: actions },
        sessionId: { type: 'string', description: 'Browser session ID from a tool result. Omit to reuse the selected session.' },
        session: { type: 'string', description: 'Alias for sessionId.' },
        url: { type: 'string', description: 'For download use a same-origin file URL or downloadLink ref. Use click with expectDownload for export buttons. Never extract cookies or tokens.' },
        mode: { type: 'string', enum: ['trigger'], description: 'download only. Explicitly click a verified export control once by ref, selector or exact text. For pending use waitDownload with download.id. Do not click again.' },
        downloadId: { type: 'string', description: 'For downloadStatus, waitDownload or retryDelivery (verified file only). From download.id.' },
        verify: { type: 'object', properties: {
          type: { type: 'string', enum: ['expanded', 'visibleText', 'changed', 'download'] },
          value: {}, ref: { type: 'string' }
        }, required: ['type'], description: 'click: expanded checks target aria-expanded boolean (default true); visibleText requires exact visible text value; changed needs results region ref; download requires expectDownload true. Check verification before further actions.' },
        useSession: { type: 'boolean', description: 'download only: request the file in the isolated browser with its current login, including a same-origin blob URL. Default false uses a cookie-free direct download.' },
        expectDownload: { type: 'boolean', description: 'Set false for UI-only clicks to avoid waiting. Set true on the click or key that starts a file export. Wait for download.state=completed and use artifact.path. Check downloads for recent receipts before retrying. Never assume a click alone saved a file.' },
        pageId: { type: 'string' },
        ref: { type: 'string', description: 'Preferred target from the latest snapshot. Use before first site approval.' },
        selector: { type: 'string', description: 'Unique native CSS selector only, e.g. #save. No XPath, text= or :has-text(). [redacted] in history means a selector was supplied. Never reuse that placeholder.' },
        text: { type: 'string', description: 'Text to type. For find use a name fragment to get matching refs. For click omit ref and selector to match unique exact visible text. Browser click does not accept image coordinates.' },
        value: { type: 'string', description: 'Option value for select. Required for wait except network_idle: exact URL, CSS selector or literal text.' },
        button: { type: 'string', enum: ['left', 'middle', 'right'] },
        timeout: { type: 'number', description: 'Page action timeout in milliseconds, 1 to 300000.' },
        include_text: { type: 'boolean', description: 'Include body text in snapshot (default true).' },
        limit: { type: 'number', description: 'Maximum diagnostics entries, 1 to 100.' },
        label: { type: 'string' },
        path: { type: 'string', description: 'Upload only. Downloads return their own artifact.path on success.' },
        key: { type: 'string', description: 'pressKey: one of ArrowUp, ArrowDown, ArrowLeft, ArrowRight, Enter, Escape, Tab, Backspace, Home, End, PageUp, PageDown, Delete, Space, SelectAll (Ctrl+A or Command+A in an editable field). Use ref or selector, or omit both for a focused editable field.' },
        direction: { type: 'string', enum: ['up', 'down', 'left', 'right'] },
        amount: { type: 'number', description: 'Window scroll distance in positive viewport units, capped at 10.' },
        for: { type: 'string', enum: ['url', 'network_idle', 'selector', 'text'], description: 'Condition for the wait action.' },
        wait: { type: 'string', enum: ['load', 'domcontentloaded', 'networkidle'], description: 'Navigation completion condition.' },
        clear: { type: 'boolean', description: 'type: true selects all before inserting text. Default false. fill always replaces. Pass empty text to clear.' },
        submit: { type: 'boolean', description: 'fill/type: true sends Enter once after editing. Default false. For button-only search click the button instead. Confirm results before another action.' },
        full_page: { type: 'boolean' },
        headless: { type: 'boolean', description: 'For open only. False opens a visible browser window. Keep the returned session name for later actions.' },
        onDialog: {
          type: 'object',
          properties: {
            type: { type: 'string' },
            accept: { type: 'boolean' },
            promptText: { type: 'string' }
          }
        }
      },
      required: ['action']
    },
    capability: () => 'network',
    describe: (input) => 'Browser ' + String(object(input).action ?? 'list'),
    redactInput: publicInput,
    preflight: (_, owner) =>
      options.getMode() === 'full_access' && owner.permissionMode === 'full_access'
        ? undefined
        : FULL_AUTO_REQUIRED,
    mandatoryApproval(input, owner) {
      if (owner.browserTask || !interact.has(canonicalAction(object(input)))) return false
      try {
        const args = object(input)
        const t = target(lookup(owner.sessionId, args), args)
        return !t.session.hasGrant(t.origin)
      } catch {
        return false
      }
    },
    prepareApproval(input, owner) {
      const action = canonicalAction(object(input))
      const args = object(input)
      const t = interact.has(action) && owner ? target(lookup(owner.sessionId, args), args) : undefined
      const dynamicTarget = args.selector || action === 'pressKey' || ((action === 'click' || args.mode === 'trigger') && typeof args.text === 'string')
      if (!owner?.browserTask && t && !t.session.hasGrant(t.origin) && dynamicTarget && typeof args.ref !== 'string')
        throw new BrowserError(
          'BROWSER_STALE_REF',
          'Take a snapshot and use the element ref before requesting approval'
        )
      return {
        preview: [action, t?.origin ?? '', JSON.stringify(publicInput(input))],
        execute: (ctx) => execute(input, ctx, false, t)
      }
    },
    execute: (input, ctx) => execute(input, ctx, false)
  }
  async function command(owner: string, args: string): Promise<string> {
    if (options.getMode() !== 'full_access') return FULL_AUTO_REQUIRED
    const match = /^(\S+)(?:\s+([\s\S]*))?$/.exec(args.trim())
    const action = match?.[1] ?? 'list'
    if (action === 'openFile' || action === 'reveal') {
      const session = readySession(owner)
      if (!session) return '没有可用的浏览器会话。'
      try {
        return await openPublished(session.downloads.recent, match?.[2]?.trim() ?? '', action === 'reveal',
          () => session.state === 'ready' && options.getMode() === 'full_access' && options.checkPolicy())
      } catch { return '系统未能打开文件，请用 /browser downloads 查看保存路径。' }
    }
    let input: Input = {}
    if (match?.[2]) {
      if (['open', 'newTab', 'navigate'].includes(action) && /^https?:\/\//i.test(match[2])) input.url = match[2]
      else
        try {
          input = JSON.parse(match[2])
          if (!input || Array.isArray(input) || typeof input !== 'object') throw Error()
        } catch {
          return '用法：/browser <action> [JSON 参数]，或 /browser open <URL>'
        }
    }
    const result = await execute(
      { ...input, action },
      { sessionId: owner, permissionMode: 'full_access', signal: new AbortController().signal },
      true
    )
    const text = typeof result === 'string' ? result : result.text
    if (action === 'downloads' && !match?.[2]) {
      const { downloads } = JSON.parse(text)
      if (Array.isArray(downloads)) return downloadList(downloads)
    }
    return text
  }
  async function dispose(owner?: string) {
    const tables = owner ? [owners.get(owner)] : [...owners.values()]
    const pending = tables.flatMap((table) => [...(table?.values() ?? [])].map((session) => session.close()))
    if (owner) {
      owners.delete(owner)
      selected.delete(owner)
    } else {
      owners.clear()
      selected.clear()
    }
    await Promise.allSettled(pending)
  }
  async function watchDesktopDownload(pid: number, ctx: ToolContext, perform: () => Promise<unknown>, expect = false) {
    const fallback = async () => {
      if (expect) throw new BrowserError('BROWSER_DOWNLOAD_DENIED', 'Cannot verify an authorized, uniquely focused browser page. No input dispatched.')
      return { result: await perform() }
    }
    const owned = ctx.sessionId && owners.get(ctx.sessionId)
    const session = owned && [...owned.values()].find(item => item.ownsProcess(pid))
    if (!session || !ctx.callId || !options.checkPolicy()) return fallback()
    const callId = ctx.callId
    return session.enqueue(async () => {
      const focused = (await Promise.all([...session.pages.values()].map(async page =>
        await page.focused().catch(() => false) ? page : undefined))).filter(page => !!page)
      const page = focused[0]
      if (focused.length !== 1 || !page || !URL.canParse(page.url)) return fallback()
      const origin = new URL(page.url).origin
      const authorized = () => ctx.browserTask || session.hasGrant(origin)
      if (origin === 'null' || !authorized()) return fallback()
      return session.capture(page, callId, ctx.signal, () => {
        mustUseFull(ctx.permissionMode)
        if (!authorized()) throw new BrowserError('BROWSER_APPROVAL_REQUIRED', 'Download permission expired')
      }, expect, (_, start) => { start(); return perform() }, ctx.downloadReceipt)
    })
  }
  function isManagedProcess(pid: number) {
    for (const table of owners.values())
      for (const session of table.values()) if (session.ownsProcess(pid)) return true
    return false
  }
  return { tool, command, dispose, watchDesktopDownload, isManagedProcess }
}
