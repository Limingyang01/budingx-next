import { createHash, randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { dataRoot } from '../storage/paths.js'
import type { PermissionMode } from '../core/permissions.js'
import type { ToolContext, ToolHandler, ToolResult } from '../core/tools.js'
import { BrowserError, FULL_AUTO_REQUIRED } from './errors.js'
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
  'click',
  'type',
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
  'download'
]
const interact = new Set(['click', 'type', 'select', 'scroll', 'pressKey', 'hover', 'upload', 'download'])
/** Preserve the old action syntax while routing ordinary text (including English verbs) to the model. */
export function isBrowserActionCommand(args: string): boolean {
  if (!args.trim()) return true
  const [, action, rest] = /^(\S+)(?:\s+([\s\S]*))?$/.exec(args.trim())!
  if (!actions.includes(action) && action !== 'allow' && action !== 'revoke') return false
  return !rest || rest.startsWith('{') ||
    (['open', 'newTab', 'navigate'].includes(action) && /^https?:\/\/\S+$/i.test(rest))
}

let globalCount = 0
function object(value: unknown): Input {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Input) : {}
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
  for (const field of ['action', 'session', 'pageId', 'ref', 'direction', 'button', 'wait', 'timeout'])
    if (field in data) copy[field] = data[field]
  if (typeof data.text === 'string') copy.text = '[length ' + data.text.length + ']'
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
  function lookup(owner: string, input: Input) {
    const name = String(input.session ?? 'default')
    const session = owners.get(owner)?.get(name)
    if (!session) {
      if ([...owners.values()].some((table) => table.has(name)))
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
  function target(owner: string, input: Input) {
    const session = lookup(owner, input)
    const page = session.page(input)
    const origin = URL.canParse(page.url) ? new URL(page.url).origin : ''
    return { session, page, origin, version: page.documentVersion }
  }
  type Target = ReturnType<typeof target>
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
      const input = object(data)
      const action = String(input.action ?? 'list')
      if (!actions.includes(action) && !(direct && ['allow', 'revoke'].includes(action)))
        throw new BrowserError('BROWSER_UNSUPPORTED', 'Unknown browser action')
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
        const selectedDefault = table.get('default')
        const needsOtherMode = selectedDefault?.state === 'ready' &&
          typeof input.headless === 'boolean' && selectedDefault.config.headless !== input.headless
        const defaultName = needsOtherMode ? (input.headless ? 'default-headless' : 'default-headed') : 'default'
        const name = String(input.session ?? defaultName)
        if (typeof input.headless === 'boolean') config.headless = input.headless
        if (!/^[\w-]{1,64}$/.test(name))
          throw new BrowserError('BROWSER_CONFIG_INVALID', 'Invalid session name')
        const existing = table.get(name)
        if (existing?.state === 'ready') {
          if (typeof input.headless === 'boolean' && existing.config.headless !== config.headless)
            throw new BrowserError('BROWSER_SESSION_MODE_MISMATCH', 'That session uses a different visibility mode; use a different session name')
          if (typeof input.url === 'string')
            await existing.enqueue(() => existing.run('navigate', input, ctx.signal, () => mustUseFull(ctx.permissionMode), callId))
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
        })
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
          return JSON.stringify({ ok: true, ...session.status() })
        } catch (error) {
          await session.close('crashed')
          throw error
        } finally {
          ctx.signal.removeEventListener('abort', cancel)
        }
      }
      const session = lookup(owner, input)
      if (action === 'status') return JSON.stringify({ ok: true, ...session.status() })
      if (action === 'close') {
        await session.close()
        return JSON.stringify({ ok: true, ...session.status() })
      }
      return await session.enqueue(async () => {
        mustUseFull(ctx.permissionMode)
        if (action === 'newTab') return session.newTab(input, ctx.signal, () => mustUseFull(ctx.permissionMode), callId)
        const current = target(owner, input)
        if (action === 'allow') {
          session.grant(current.origin)
          return JSON.stringify({ ok: true, ...session.status() })
        }
        if (action === 'revoke') {
          session.grants.delete(current.origin)
          return JSON.stringify({ ok: true, ...session.status() })
        }
        const verify = () => {
          mustUseFull(ctx.permissionMode)
          const now = target(owner, input)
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
        const result = await session.run(action, input, ctx.signal, verify, callId)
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
    summary:
      'Operate an isolated local browser in full auto mode. Use list to find existing sessions. Use open with headless=false when the user asks for a visible browser. Use newTab for an additional tab in the selected session. Keep the returned sessionId and pageId. Take a snapshot and pass the target ref to type/click. Type can also use the focused editable field when no target is specified. A redacted text length in history is metadata. If an action fails, refresh the snapshot before retrying.',
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: actions },
        session: { type: 'string' },
        url: { type: 'string' },
        pageId: { type: 'string' },
        ref: { type: 'string' },
        selector: { type: 'string' },
        text: { type: 'string' },
        value: { type: 'string' },
        label: { type: 'string' },
        path: { type: 'string' },
        key: { type: 'string' },
        direction: { type: 'string' },
        amount: { type: 'number' },
        for: { type: 'string' },
        wait: { type: 'string' },
        clear: { type: 'boolean' },
        submit: { type: 'boolean' },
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
      if (owner.browserTask || !interact.has(String(object(input).action))) return false
      try {
        const t = target(owner.sessionId, object(input))
        return !t.session.hasGrant(t.origin)
      } catch {
        return false
      }
    },
    prepareApproval(input, owner) {
      const action = String(object(input).action)
      const args = object(input)
      const t = interact.has(action) && owner ? target(owner.sessionId, args) : undefined
      if (!owner?.browserTask && t && !t.session.hasGrant(t.origin) && args.selector && typeof args.ref !== 'string')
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
    return typeof result === 'string' ? result : result.text
  }
  async function dispose(owner?: string) {
    const tables = owner ? [owners.get(owner)] : [...owners.values()]
    const pending = tables.flatMap((table) => [...(table?.values() ?? [])].map((session) => session.close()))
    if (owner) owners.delete(owner)
    else owners.clear()
    await Promise.allSettled(pending)
  }
  return { tool, command, dispose }
}
