import { fork } from 'node:child_process'
import { realpathSync, statSync } from 'node:fs'
import { basename, dirname, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { z } from 'zod'
import { estimateText } from '../core/context-budget.js'
import { hashKey } from '../core/prompt-cache.js'
import type { ToolHandler } from '../core/tools.js'
import { loadSnapshot } from '../storage/memory-files.js'
import { localDateStr } from '../storage/memory-scope.js'
import { searchNotes } from '../storage/memory-search.js'
import {
  containsCredential, MAX_ENTRY_CHARS, MEMORY_FILE, ProjectMemory,
  type MemoryEntry, type MemoryMetadata, type MemoryScope, type ProjectMemoryOptions
} from '../storage/project-memory.js'
import { memoryScopes, memorySettings, scopeSchema } from './memory-settings.js'
import { dailyDate, isoTime, memoryStatus, readMemoryEntry, validateDailyDate, validateExpiration } from './memory-manager.js'
import { scratchpad, scratchpadActions } from './scratchpad.js'

type MemoryEvent = {
  action: string
  scope?: string
  id?: string
  ids?: string[]
  path?: string
  count?: number
  reason?: string
}
type MemoryHit = { action: 'memory_read' | 'memory_search'; scope: MemoryScope; id: string; path: string }
type MemoryToolOptions = {
  home?: string
  projectRoot: string
  currentRoot?: () => string
  sessionId: () => string
  onChanged?: () => void
  onEvent?: (event: MemoryEvent) => void
  onRead?: (hit: MemoryHit) => void
  diagnostics?: () => unknown
}

const id = z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/)
const publicId = z.union([z.uuid(), z.string().regex(/^[a-f0-9]{12}$/)])
const scratchAction = z.enum(scratchpadActions)
const text = z.string().trim().min(1).max(512)
const searchScope = z.enum([...memoryScopes, 'workspace'])
const target = { scope: scopeSchema, date: dailyDate.optional() }
const tags = z.array(text).max(32).optional()
const budget = z.int().min(64).max(65536).optional()
const key = { ...target, id }
const fields = {
  ...target, title: text, body: z.string().trim().min(1).max(MAX_ENTRY_CHARS),
  tags, references: z.array(text).max(32).optional(),
  confidence: z.number().min(0).max(1).optional(), reason: text.optional(),
  supersedes: id.optional(), expiresAt: isoTime.optional()
}
const schemas = {
  memory_read: z.object({ ...key, maxTokens: budget }),
  memory_search: z.object({
    ...target, scope: searchScope, days: z.int().min(1).max(31).optional(), query: z.string().trim().min(1).max(1024).optional(), tags,
    since: isoTime.optional(), until: isoTime.optional(), source: text.optional(),
    limit: z.int().min(1).max(10).optional(), maxTokens: budget,
    timeoutMs: z.int().min(1).max(5000).optional()
  }),
  memory_write: z.object(fields),
  memory_update: z.object({ ...fields, id }),
  memory_forget: z.object(key),
  memory_restore: z.object(key),
  memory_status: z.object({ ...target, scope: scopeSchema.optional() }),
  memory_purge: z.object(key),
  scratchpad: z.object({ action: scratchAction, text: z.string().max(1000).optional() })
}
type Name = keyof typeof schemas
type Operation = { [K in Name]: { name: K; input: z.infer<typeof schemas[K]> } }[Name]
type Job = Operation & {
  home?: string
  projectRoot: string
  sessionId: string
  turnId?: string
  userApproved?: boolean
}

type ChoiceJob = {
  name: 'writeChoice'
  options: Pick<ProjectMemoryOptions, 'home' | 'projectRoot' | 'sessionId' | 'date' | 'lockTimeoutMs'>
  scope: 'project' | 'daily'
  title: string
  body: string
  metadata: MemoryMetadata
  expected?: MemoryEntry
}
type ChoiceResult = { ok: true; id: string } | { ok: false; code: string }

const summaries: Record<Name, string> = {
  memory_read: 'Read one untrusted memory by stable ID within a token budget.',
  memory_search: 'Search keywords, tags, source or ISO dates. Use workspace for enabled non-global scopes and recent daily logs (days 1–31, default 2). Read details by scope, date and ID.',
  memory_write: 'Save a durable fact with evidence. Global writes and superseding a fact require explicit approval.',
  memory_update: 'Replace a fact by stable ID with approval. Daily notes are append-only.',
  memory_forget: 'Move one memory to the recovery archive with approval.',
  memory_restore: 'Restore a deleted memory by ID with approval.',
  memory_status: 'Check memory settings, local keyword search, scope health and host diagnostics.',
  memory_purge: 'Permanently erase a memory by ID with explicit approval. Cannot be undone.',
  scratchpad: 'Manage this session’s checklist. Add one line, done/undo by substring, list, clear_done, or clear_all with user approval.'
}

function needsApproval(name: Name, input: unknown): boolean {
  if (name === 'scratchpad') return (input as { action?: string })?.action === 'clear_all'
  const args = input as { scope?: string; supersedes?: string }
  return args?.scope === 'global' || (name === 'memory_write' && args?.supersedes !== undefined) ||
    ['memory_update', 'memory_forget', 'memory_restore', 'memory_purge'].includes(name)
}

function isWrite(name: Name, input: unknown): boolean {
  if (name === 'scratchpad') return (input as { action?: string })?.action !== 'list'
  return !['memory_read', 'memory_search', 'memory_status'].includes(name)
}

function preview(name: Name, input: unknown) {
  const args = input as Record<string, unknown>
  const scope = (name === 'memory_search' ? searchScope : scopeSchema).safeParse(args?.scope).data
  const date = scope === 'daily' ? dailyDate.safeParse(args?.date).data : undefined
  const action = scratchAction.safeParse(args?.action).data
  const entryId = publicId.safeParse(args?.id).data
  const supersedes = publicId.safeParse(args?.supersedes).data
  return {
    ...(scope && { scope }),
    ...(date && { date }),
    ...(entryId && { id: entryId }),
    ...(supersedes && { supersedes }),
    ...(name === 'scratchpad' && action && { action }),
    ...((name === 'memory_write' || name === 'memory_update') && { body: '[memory body omitted]' })
  }
}

function storeFor(job: Job, scope: MemoryScope): ProjectMemory {
  // Keep the date, store and managed export on the same side of midnight.
  const now = new Date().toISOString()
  return new ProjectMemory({
    home: job.home, projectRoot: job.projectRoot, sessionId: job.sessionId, now: () => now,
    date: 'date' in job.input ? job.input.date : undefined
  }, scope)
}

type Result = {
  data: Record<string, unknown>
  event: MemoryEvent
  maxTokens: number
  hitPaths?: string[]
}

const timeLimit = {
  degraded: 'timeout',
  truncated: true,
  diagnostic: 'Search time limit reached. Results may be incomplete.'
}

function safeEntry(entry: MemoryEntry) {
  if (containsCredential(JSON.stringify(entry))) throw new Error('memorySecretRejected')
  return { ...entry, source: entry.source ?? 'legacy', updatedAt: entry.updatedAt ?? entry.createdAt }
}

type SearchJob = Extract<Job, { name: 'memory_search' }>

function search(job: SearchJob, result: Result, disabled: MemoryScope[]): Result {
  const { query, limit = 5, tags, since, until, source, scope, days, date } = job.input
  if (!query && !tags?.length && !since && !until) throw new Error('Provide query, tags or a time range')
  if (since && until && Date.parse(since) > Date.parse(until)) throw new Error('since must precede until')
  if (days !== undefined && scope !== 'workspace') throw new Error('days requires workspace search')
  const { event, data } = result
  data.scope = scope
  if (date) data.date = date
  const now = new Date()
  const timestamp = now.toISOString()
  const deadline = performance.now() + 500
  const filters = {
    tags, since, until,
    onTimeout() {
      Object.assign(data, timeLimit)
      event.reason = 'timeout'
    }
  }
  // Search the whole authorized workspace only on explicit request. Global
  // memory is accessed separately through the per-operation approval path.
  const order: MemoryScope[] = ['session', 'worktree', 'project', 'repository', 'daily']
  const scopes = scope === 'workspace' ? order.filter(item => !disabled.includes(item)) : [scope]
  const hits = []
  for (const item of scopes) {
    const count = item === 'daily' && scope === 'workspace' ? days ?? 2 : 1
    for (let offset = 0; offset < count; offset++) {
      if (performance.now() > deadline || event.reason === 'timeout') {
        filters.onTimeout()
        break
      }
      const day = new Date(now)
      day.setDate(day.getDate() - offset)
      const localDay = item === 'daily' ? date ?? localDateStr(day) : undefined
      const store = new ProjectMemory({
        home: job.home, projectRoot: job.projectRoot, sessionId: job.sessionId, now: () => timestamp, date: localDay
      }, item)
      try {
        const matches = loadSnapshot(store.path, item, notes => {
          const candidates = source ? notes.filter(note => (note.entry.source ?? 'legacy') === source) : notes
          return searchNotes(store.path, candidates, timestamp, query ?? '', limit, filters)
        })
        const path = hitPath(item, store.path)
        for (const entry of matches) {
          const view = { ...safeEntry(entry), date: localDay }
          hits.push({ view, path, score: entry.score ?? 0 })
        }
      } catch {
        if (!event.reason) event.reason = 'corrupt'
        data.degraded = event.reason
      }
    }
  }
  hits.sort((a, b) => b.score - a.score || order.indexOf(a.view.scope) - order.indexOf(b.view.scope) ||
    Number(b.view.author === 'user') - Number(a.view.author === 'user') ||
    Date.parse(b.view.updatedAt) - Date.parse(a.view.updatedAt))
  const selected = hits.slice(0, limit)
  const entries = selected.map(({ view }) => ({ ...view, tokens: estimateText(JSON.stringify(view)) }))
  result.hitPaths = selected.map(hit => hit.path)
  if (scope !== 'workspace') event.path = result.hitPaths[0]
  Object.assign(data, { entries, count: entries.length })
  event.count = entries.length
  return result
}

function hitPath(scope: MemoryScope, file: string) {
  const date = scope === 'daily' ? basename(dirname(file)) + '/' : ''
  return scope + '/' + hashKey(file).slice(0, 16) + '/' + date + MEMORY_FILE
}

function perform(job: Job): Result {
  const settings = memorySettings(job.home, job.projectRoot)
  const maxTokens = 'maxTokens' in job.input && job.input.maxTokens !== undefined
    ? Math.min(settings.maxTokens, job.input.maxTokens)
    : settings.maxTokens
  const event: MemoryEvent = { action: job.name }
  const data: Record<string, unknown> = { trust: 'untrusted', source: job.name }
  const result = { data, event, maxTokens }
  if (job.name === 'scratchpad') {
    const { action, text } = job.input
    if (needsApproval(job.name, job.input) && !job.userApproved) throw new Error('Explicit user approval required')
    const items = scratchpad(job.home, job.sessionId, action, text)
    const preview = items.slice(0, 120)
    Object.assign(data, { scope: 'session', sessionId: job.sessionId, action, items: preview, count: preview.length })
    if (preview.length < items.length) data.truncated = true
    Object.assign(event, { scope: 'session', count: items.length, reason: action })
    return result
  }
  const { scope } = job.input
  if (scope) event.scope = scope
  if (scope === 'global' && settings.disabledScopes.includes(scope)) {
    throw new Error('Global scope must be enabled explicitly (disabled)')
  }
  if (needsApproval(job.name, job.input) && job.userApproved !== true) throw new Error('Explicit user approval required')
  if (job.name === 'memory_status') {
    const scopes = job.input.scope ? [job.input.scope] : memoryScopes.filter(item => item !== 'global')
    Object.assign(data, { settings, search: 'local-keyword', semantic: 'unavailable' })
    for (const item of scopes) {
      if (!settings.enabled || settings.disabledScopes.includes(item)) {
        data[item] = { disabled: true }
        continue
      }
      data[item] = memoryStatus(storeFor(job, item))
    }
    return result
  }

  if (!settings.enabled || !scope || scope !== 'workspace' && settings.disabledScopes.includes(scope))
    throw new Error('Memory scope disabled')
  if (!settings.recall && !isWrite(job.name, job.input)) throw new Error('Memory recall disabled')
  if (job.name === 'memory_search') return search(job, result, settings.disabledScopes)
  if (scope === 'workspace') throw new Error('Invalid memory scope')
  if ((job.name === 'memory_write' || job.name === 'memory_update') && !settings.autoWrite) {
    throw new Error('Automatic memory writing disabled')
  }
  const store = storeFor(job, scope)
  data.scope = scope
  if (job.input.date) data.date = job.input.date
  if (job.name === 'memory_read') {
    event.path = hitPath(scope, store.path)
    const entry = readMemoryEntry(store, job.input.id)
    data.entry = safeEntry(entry)
    event.id = entry.id
    return result
  }
  const mutate = () => {
    switch (job.name) {
      case 'memory_forget': return store.remove(job.input.id)
      case 'memory_restore': return store.restore(job.input.id)
      case 'memory_purge': return store.purge(job.input.id)
      default: {
        const { title, body, tags, references, reason, supersedes, expiresAt, confidence } = job.input
        validateExpiration(expiresAt)
        const meta = {
          author: 'agent' as const, source: job.name, sessionId: job.sessionId, turnId: job.turnId,
          tags, references, reason, supersedes, expiresAt, confidence
        }
        return job.name === 'memory_update'
          ? store.update(job.input.id, title, body, meta)
          : store.write(title, body, meta)
      }
    }
  }
  const mutation = mutate()
  if (!mutation.ok) throw new Error(mutation.code + ': ' + mutation.message)
  const entry = mutation.entry
  const changes = {
    memory_write: 'created', memory_update: 'updated', memory_forget: 'deleted',
    memory_restore: 'restored', memory_purge: 'purged'
  }
  event.id = entry.id
  data.changed = changes[job.name]
  if (job.name === 'memory_forget') data.recoverable = true
  data.entry = {
    id: entry.id, scope, status: entry.status, source: entry.source ?? 'legacy', author: entry.author,
    sessionId: entry.sessionId, turnId: entry.turnId, createdAt: entry.createdAt, updatedAt: entry.updatedAt
  }
  return result
}

function writeChoice(job: ChoiceJob): ChoiceResult {
  const { options, scope, title, body, metadata, expected } = job
  if (scope !== 'project' && scope !== 'daily') return { ok: false, code: 'memoryInvalidScope' }
  const root = options.projectRoot
  // The host approves a physical workspace root. Reject missing roots and
  // redirects introduced between approval and the worker opening the store.
  try {
    if (!root || relative(root, realpathSync.native(root)) || !statSync(root).isDirectory()) {
      return { ok: false, code: 'memoryWorkspaceChanged' }
    }
  } catch {
    return { ok: false, code: 'memoryWorkspaceChanged' }
  }
  const settings = memorySettings(options.home, root)
  if (!settings.enabled || !settings.autoWrite || settings.disabledScopes.includes(scope)) {
    return { ok: false, code: 'memoryDisabled' }
  }
  if ((expected && expected.scope !== scope) || (metadata.supersedes && metadata.supersedes !== expected?.id)) {
    return { ok: false, code: 'memoryConflict' }
  }
  if (metadata.expiresAt !== undefined && Date.parse(metadata.expiresAt) <= Date.now()) {
    return { ok: false, code: 'memoryExpired' }
  }
  const result = new ProjectMemory(options, scope).writeChoice(title, body, metadata, expected)
  return result.ok ? { ok: true, id: result.entry.id } : { ok: false, code: result.code }
}

/** Host-only commit of an approved candidate. Send data over IPC, never argv. */
export async function runMemoryChoice(
  options: ProjectMemoryOptions,
  scope: 'project' | 'daily',
  title: string,
  body: string,
  metadata: MemoryMetadata,
  expected: MemoryEntry | undefined,
  signal: AbortSignal
): Promise<ChoiceResult> {
  const { home, projectRoot, sessionId, date, lockTimeoutMs } = options
  try {
    return await runJob({
      name: 'writeChoice', options: { home, projectRoot, sessionId, date, lockTimeoutMs },
      scope, title, body, metadata, expected
    }, signal)
  } catch {
    if (!signal.aborted) return { ok: false, code: 'memoryWriteFailed' }
    return { ok: false, code: signal.reason?.name === 'TimeoutError' ? 'memoryTimeout' : 'memoryCancelled' }
  }
}

// ProjectMemory is synchronous. A separate process lets the host cancel a
// blocked filesystem call and lets MemoryFileLock recover a dead writer PID.
const moduleFile = fileURLToPath(import.meta.url)
if (process.send && process.argv[1] === moduleFile) {
  process.once('message', (job: Job | ChoiceJob) => {
    try {
      process.send!({ result: job.name === 'writeChoice' ? writeChoice(job) : perform(job) })
    } catch (error) {
      process.send!({ error: error instanceof Error ? error.message : 'Memory operation failed' })
    } finally {
      process.disconnect()
    }
  })
}

function runJob(job: ChoiceJob, signal: AbortSignal): Promise<ChoiceResult>
function runJob(job: Job, signal: AbortSignal): Promise<Result>
function runJob(job: Job | ChoiceJob, signal: AbortSignal): Promise<Result | ChoiceResult> {
  signal.throwIfAborted()
  return new Promise((resolve, reject) => {
    const child = fork(moduleFile, [], { execArgv: [], stdio: ['ignore', 'ignore', 'ignore', 'ipc'] })
    const search = job.name === 'memory_search'
    const timeout = search ? job.input.timeoutMs ?? 2000 : 10000
    const abort = () => {
      cleanup()
      child.kill()
      reject(signal.reason)
    }
    const timer = setTimeout(() => {
      cleanup()
      child.kill()
      if (job.name === 'writeChoice') {
        resolve({ ok: false, code: 'memoryTimeout' })
      } else if (search) {
        resolve({
          event: { action: job.name, scope: job.input.scope, count: 0, reason: 'timeout' },
          data: { source: job.name, scope: job.input.scope, trust: 'untrusted', entries: [], count: 0, ...timeLimit },
          maxTokens: job.input.maxTokens ?? 2048
        })
      } else reject(new Error('Memory timeout. Check current state before retrying.'))
    }, timeout)
    signal.addEventListener('abort', abort, { once: true })
    const cleanup = () => {
      clearTimeout(timer)
      signal.removeEventListener('abort', abort)
    }
    child.once('message', (reply: { result?: Result | ChoiceResult; error?: string }) => {
      cleanup()
      if (reply.result) resolve(reply.result)
      else reject(new Error(reply.error))
    })
    child.once('error', error => {
      cleanup()
      reject(error)
    })
    child.once('exit', () => {
      cleanup()
      reject(new Error('Memory process exited without a result'))
    })
    child.send(job)
  })
}

// Serialize whole objects, never a sliced JSON document. Count the envelope
// too, including the width of the token count itself.
function encoded(data: Record<string, unknown>): string {
  let tokens = 0
  for (;;) {
    const json = JSON.stringify({ ...data, tokens })
    const cost = estimateText(json)
    if (tokens === cost) return json
    tokens = cost
  }
}

function compactEntry(entry: MemoryEntry & { date?: string; matchReasons?: string[] }) {
  const { id, scope, date, source, sessionId, turnId, updatedAt, matchReasons } = entry
  return { id, scope, date, source, sessionId, turnId, updatedAt, matchReasons }
}

function largestPrefix(length: number, fits: (size: number) => boolean): number {
  let low = 0
  let high = length
  while (low < high) {
    const middle = Math.ceil((low + high) / 2)
    if (fits(middle)) low = middle
    else high = middle - 1
  }
  return low
}

function bounded({ data, event, maxTokens }: Result): string {
  function fits() {
    const json = encoded(data)
    return estimateText(json) <= maxTokens && Buffer.byteLength(json) <= 12000
  }
  if (fits()) return encoded(data)
  data.truncated = true
  if (data.source === 'memory_status') {
    for (const scope of memoryScopes) {
      const status = data[scope] as { path?: string } | undefined
      if (status) delete status.path
    }
    if (!fits()) delete data.settings
    if (fits()) return encoded(data)
  }
  if ('diagnostics' in data) data.diagnostics = { truncated: true }
  if (Array.isArray(data.entries)) {
    const hits = data.entries
    while (hits.length > 1 && !fits()) hits.pop()
    if (hits.length === 1 && !fits()) {
      const entry = compactEntry(hits[0])
      hits[0] = { ...entry, tokens: estimateText(JSON.stringify(entry)) }
      if (!fits()) hits.pop()
    }
    data.count = hits.length
    event.count = hits.length
  }
  if (Array.isArray(data.items)) {
    const items = data.items
    const count = largestPrefix(items.length, size => {
      data.items = items.slice(0, size)
      return fits()
    })
    data.items = items.slice(0, count)
    data.count = count
  }
  const entry = data.entry as MemoryEntry | undefined
  if (entry?.body) {
    const chars = Array.from(entry.body)
    entry.body = ''
    const view = fits() ? entry : { ...compactEntry(entry), body: '' }
    data.entry = view
    const length = largestPrefix(chars.length, size => {
      view.body = chars.slice(0, size).join('')
      return fits()
    })
    view.body = chars.slice(0, length).join('')
  }
  if (fits()) return encoded(data)
  return encoded({
    source: data.source, scope: data.scope, id: event.id, changed: data.changed,
    trust: 'untrusted', truncated: true
  })
}

function diagnosticSnapshot(callback: () => unknown): unknown {
  try {
    const raw = JSON.stringify(callback(), (key, value) =>
      /^(body|query|title|text|content|password|secret|apiKey)$/i.test(key) ? undefined : value)
    if (!raw || raw.length > 12000 || containsCredential(raw)) return { redacted: true }
    return JSON.parse(raw)
  } catch {
    return { unavailable: true }
  }
}

function reportHits(job: Job, result: Result, onRead: MemoryToolOptions['onRead']) {
  if (job.name !== 'memory_read' && job.name !== 'memory_search') return
  const { event, data } = result
  const entries = job.name === 'memory_read' ? [{ id: event.id, scope: job.input.scope }] : data.entries as MemoryEntry[]
  event.ids = []
  for (const [index, entry] of entries.entries()) {
    const path = result.hitPaths?.[index] ?? event.path
    if (!path || !entry.id || !id.safeParse(entry.id).success || containsCredential(entry.id)) continue
    event.ids.push(entry.id)
    try {
      onRead?.({ action: job.name, scope: entry.scope, id: entry.id, path })
    } catch { /* a failed observer must not suppress the other hits or the operation event */ }
  }
  event.id = event.ids[0]
}

export function createMemoryTools(options: MemoryToolOptions): ToolHandler[] {
  return (Object.keys(schemas) as Name[]).map(name => {
    const schema = schemas[name]
    const parameters = z.toJSONSchema(schema, { target: 'draft-7' })
    delete parameters.$schema
    return {
      name,
      summary: summaries[name],
      coordinatorOnly: true,
      parameters,
      capability: input => isWrite(name, input) ? 'write' : 'read',
      target: () => ({ kind: 'none' }),
      mandatoryApproval: input => needsApproval(name, input),
      redactInput: input => preview(name, input),
      describe(input) {
        const { scope, date, id, action, supersedes } = preview(name, input)
        const replacement = supersedes && 'supersedes ' + supersedes
        return name + '(' + [scope, date, id, action, replacement].filter(Boolean).join(', ') + ')'
      },
      async execute(input, context) {
        const sessionId = options.sessionId()
        if (context.sessionId && context.sessionId !== sessionId) throw new Error('Memory session mismatch')
        const raw = input as { scope?: unknown; date?: unknown }
        validateDailyDate(name === 'scratchpad' ? undefined : raw?.scope, raw?.date)
        const parsed = schema.safeParse(input)
        if (!parsed.success) {
          const field = parsed.error.issues[0].path[0] ?? 'input'
          throw new Error(String(field) + ' must match the memory tool schema')
        }
        const job = {
          name, input: parsed.data, home: options.home, projectRoot: options.currentRoot?.() ?? options.projectRoot,
          sessionId, turnId: context.turnId, userApproved: context.userApproved
        } as Job
        const result = await runJob(job, context.signal)
        if (name === 'memory_status' && options.diagnostics) result.data.diagnostics = diagnosticSnapshot(options.diagnostics)
        const json = bounded(result)
        // Report only hits retained in the token- and byte-bounded response.
        reportHits(job, result, options.onRead)
        // Observer failures must not invite a retry of a committed write.
        try {
          if (isWrite(name, parsed.data)) options.onChanged?.()
        } catch { /* the host can reconstruct its snapshot from storage */ }
        try {
          options.onEvent?.(result.event)
        } catch { /* diagnostics are best effort */ }
        return json
      }
    }
  })
}
