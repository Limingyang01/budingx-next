// Project and session directories retain their SP005 identities. A v2 MEMORY.md
// publishes a bounded snapshot and points to immutable Markdown topics.
import { createHash, randomUUID } from 'node:crypto'
import { realpathSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { dataRoot } from './paths.js'
import { MemoryFileLock } from './memory-lock.js'
import { gitRoots, isValidDailyDate, localDateStr } from './memory-scope.js'
import { loadSnapshot, publish, readIndex, readTopic, type StoredNote } from './memory-files.js'
import { active, containsCredential, hasSecret, MAX_ENTRIES, MAX_ENTRY_CHARS, validMetadata } from './memory-format.js'
import { searchNotes } from './memory-search.js'

/** Name of the memory file inside a memory directory. */
export const MEMORY_FILE = 'MEMORY.md'
export { active, MAX_ENTRIES, MAX_ENTRY_CHARS, containsCredential, parseEntries } from './memory-format.js'

export type MemoryScope = 'project' | 'session' | 'global' | 'repository' | 'worktree' | 'daily'

export type MemoryMetadata = {
  tags?: string[]
  references?: string[]
  source?: string
  sessionId?: string
  turnId?: string
  author?: 'user' | 'agent' | 'system'
  confidence?: number
  reason?: string
  supersedes?: string
  expiresAt?: string
}

export type MemoryEntry = MemoryMetadata & {
  id: string
  title: string
  body: string
  scope: MemoryScope
  createdAt: string
  updatedAt?: string
  status?: 'active' | 'deleted' | 'superseded' | 'purged'
}

export type MemoryFilters = {
  tags?: string[]
  since?: string
  until?: string
  onTimeout?: () => void
}
export type MemoryMatch = MemoryEntry & { matchReasons?: string[]; score?: number }

export type MemoryRead = {
  entries: MemoryEntry[]
  /** The file could not be parsed; the original was kept and backed up. */
  corrupt: boolean
  corruptReason?: string
}

export type MemoryWriteResult =
  | { ok: true; entry: MemoryEntry; file: string }
  | { ok: false; code: string; message: string }

export type MemoryMutationResult = MemoryWriteResult

export type ProjectMemoryOptions = {
  home?: string
  /** Workspace root of the project; used to derive a stable project key. */
  projectRoot?: string
  /** Session id, used for session scoped memory. */
  sessionId?: string
  /** Select a local daily log by YYYY-MM-DD. The current clock still governs expiry. */
  date?: string
  /** Lock contention budget in milliseconds. Defaults to 1500. Zero tries once. */
  lockTimeoutMs?: number
  now?: () => string
  /**
   * Injectable writer used by the tests to prove that a failed write leaves
   * the previous content untouched (AC PM-04). The production default writes
   * atomically (temporary file, fsync, rename).
   */
  writeFile?: (file: string, content: string) => void
}

function defaultNow(): string {
  return new Date().toISOString()
}

function canonicalProjectPath(projectRoot: string): string {
  const absolute = resolve(projectRoot)
  let canonical = absolute
  try {
    canonical = realpathSync.native(absolute)
  } catch {
    // A project directory may not exist yet. The absolute path is still a
    // stable identity for the current process and can be canonicalized later.
  }
  const normalized = canonical.replace(/\\/g, '/').replace(/\/+$/, '') || '/'
  return process.platform === 'win32' ? normalized.toLowerCase() : normalized
}

/**
 * Stable, path safe key of a project directory: the sanitized directory name
 * plus a short hash of the normalized absolute path. Two different roots
 * never share a key; the same root always maps to the same key.
 */
export function projectKeyOf(projectRoot: string): string {
  const normalized = canonicalProjectPath(projectRoot)
  const hash = createHash('sha256').update(normalized).digest('hex').slice(0, 16)
  const name = normalized.replace(/[\\/]+$/, '').split('/').pop() ?? 'project'
  const safeName = name.replace(/[^A-Za-z0-9._-]/g, '-').slice(0, 40) || 'project'
  return `${safeName}-${hash}`
}

/** Directory of the project scoped memory. */
export function projectMemoryDirectory(projectRoot: string, home?: string): string {
  return join(dataRoot(home), 'memory', 'projects', projectKeyOf(projectRoot))
}

/** Directory of the session scoped memory. */
export function sessionMemoryDirectory(sessionId: string, home?: string): string {
  if (!/^[a-zA-Z0-9_-][a-zA-Z0-9._-]*$/.test(sessionId) || sessionId.endsWith('.')) {
    throw new Error('invalid memory session ID')
  }
  return join(dataRoot(home), 'memory', 'sessions', sessionId)
}

export function memoryFilePath(scope: MemoryScope, options: ProjectMemoryOptions): string {
  if (options.date !== undefined && scope !== 'daily') throw new Error('date requires daily memory scope')
  const root = join(dataRoot(options.home), 'memory')
  if (scope === 'global') return join(root, 'global', MEMORY_FILE)
  if (scope === 'session') {
    return join(sessionMemoryDirectory(options.sessionId ?? '', options.home), MEMORY_FILE)
  }
  const project = options.projectRoot
  if (!project) throw new Error('memory scope requires a project root')
  if (scope === 'project') return join(projectMemoryDirectory(project, options.home), MEMORY_FILE)
  if (scope === 'daily') {
    const today = localDateStr(new Date((options.now ?? defaultNow)()))
    if (options.date !== undefined && (!isValidDailyDate(options.date) || options.date > today)) {
      throw new Error('invalid daily memory date: expected YYYY-MM-DD through today')
    }
    return join(root, 'daily', projectKeyOf(project), options.date ?? today, MEMORY_FILE)
  }
  const roots = gitRoots(project, options.home)
  if (scope === 'repository') return join(root, 'repositories', projectKeyOf(roots.common), MEMORY_FILE)
  if (scope === 'worktree') return join(root, 'worktrees', projectKeyOf(roots.tree), MEMORY_FILE)
  throw new Error('unknown memory scope')
}

/** One line titles only: a newline in a title could forge a whole entry. */
function sanitizeEntryTitle(title: string): string {
  const single = title.replace(/[\r\n]+/g, ' ').trim()
  return Array.from(single || 'Untitled note').slice(0, 120).join('')
}

type Failure = Extract<MemoryMutationResult, { ok: false }>
type Change = (notes: StoredNote[], now: string, file: string, recoveredPurge?: string) => MemoryEntry | Failure

function fail(code: string, message: string): Failure {
  return { ok: false, code, message }
}

const missing = () => fail('memoryNotFound', 'memory entry was not found')
const conflict = () => fail('memoryConflict', 'memory entry conflicts with a later fact')
const retentionMs = 30 * 86400000

function expired(note: StoredNote, now: string): boolean {
  const time = Date.parse(now)
  if (note.entry.expiresAt && Date.parse(note.entry.expiresAt) <= time) return true
  return !!note.deletedAt && time - Date.parse(note.deletedAt) >= retentionMs
}

function validate(title: string, body: string, meta: MemoryMetadata): Failure | undefined {
  if (!body) return fail('memoryEmpty', 'memory entry body must not be empty')
  if (body.length > MAX_ENTRY_CHARS) return fail('memoryEntryTooLong', 'memory entry exceeds the size limit')
  if (!validMetadata(meta) || Buffer.byteLength(JSON.stringify(meta)) > 4096) {
    return fail('memoryInvalidMetadata', 'invalid or oversized memory metadata')
  }
  if (containsCredential(title) || containsCredential(body) || hasSecret(meta)) {
    return fail('memorySecretRejected', 'memory entry looks like it contains a credential and was refused')
  }
}

export class ProjectMemory {
  private readonly file: string
  private readonly now: () => string

  constructor(private readonly options: ProjectMemoryOptions, private readonly scope: MemoryScope = 'project') {
    this.now = options.now ?? defaultNow
    this.file = memoryFilePath(scope, options)
  }

  get path(): string {
    return this.scope === 'daily' && this.options.date === undefined ? memoryFilePath(this.scope, this.options) : this.file
  }

  get scopeName(): MemoryScope {
    return this.scope
  }

  index(): MemoryRead {
    return readIndex(this.path, this.scope, this.now(), this.options.lockTimeoutMs)
  }

  private readSnapshot<T>(file: string, consume: (notes: StoredNote[]) => T): T {
    return loadSnapshot(file, this.scope, consume, undefined, this.options.lockTimeoutMs)
  }

  /** Count every live record, including those outside the startup budget. */
  count(): number {
    const now = this.now()
    try {
      return this.readSnapshot(this.path, notes => notes.filter(note => active(note.entry, now)).length)
    } catch {
      throw new Error('memoryCorrupt')
    }
  }

  get(id: string): MemoryEntry | undefined {
    const file = this.path
    const now = this.now()
    try {
      return this.readSnapshot(file, notes => {
        const note = notes.find(item => item.entry.id === id)
        return note && active(note.entry, now) ? readTopic(file, note) : undefined
      })
    } catch {
      throw new Error('memoryCorrupt')
    }
  }

  read(): MemoryRead {
    const now = this.now()
    const file = this.path
    try {
      return this.readSnapshot(file, notes => ({
        entries: notes.filter(note => active(note.entry, now)).map(note => readTopic(file, note)),
        corrupt: false
      }))
    } catch {
      return { entries: [], corrupt: true, corruptReason: 'memory file has no readable entries or failed integrity checks' }
    }
  }

  search(query: string, limit = 5, filters: MemoryFilters = {}): MemoryMatch[] {
    const file = this.path
    const now = this.now()
    try {
      return this.readSnapshot(file, notes => searchNotes(file, notes, now, query, limit, filters))
    } catch {
      return []
    }
  }

  write(title: string, body: string, meta: MemoryMetadata = {}): MemoryWriteResult {
    return this.save(undefined, title, body, meta)
  }

  findTitle(title: string): MemoryEntry | undefined {
    const file = this.path
    const now = this.now()
    return this.readSnapshot(file, notes => {
      const note = notes.findLast(item => item.entry.title === sanitizeEntryTitle(title) && active(item.entry, now))
      return note && readTopic(file, note)
    })
  }

  /** Revalidate the proposed correction under the same lock as the replacement. */
  writeChoice(title: string, body: string, meta: MemoryMetadata, expected?: MemoryEntry): MemoryWriteResult {
    return this.save(undefined, title, body, meta, { expected })
  }

  update(id: string, title: string, body: string, meta: MemoryMetadata = {}): MemoryMutationResult {
    if (this.scope === 'daily') return fail('memoryAppendOnly', 'daily notes are append-only')
    return this.save(id, title, body, meta)
  }

  private save(id: string | undefined, title: string, body: string, meta: MemoryMetadata,
    choice?: { expected?: MemoryEntry }): MemoryMutationResult {
    const metadata: MemoryMetadata = {}
    for (const key of ['tags', 'references', 'source', 'sessionId', 'turnId', 'author', 'confidence', 'reason', 'supersedes', 'expiresAt'] as const) {
      if (meta[key] !== undefined) Object.assign(metadata, { [key]: meta[key] })
    }
    if (this.options.sessionId) metadata.sessionId ??= this.options.sessionId
    const invalid = validate(title, body.trim(), metadata)
    if (invalid) return invalid
    return this.mutate((notes, now, file) => {
      if (choice) {
        const existing = notes.findLast(note => note.entry.title === sanitizeEntryTitle(title) && active(note.entry, now))
        const expected = choice.expected
        if (existing?.entry.id !== expected?.id || existing?.entry.updatedAt !== expected?.updatedAt ||
            existing && readTopic(file, existing).body !== expected?.body) return conflict()
      }
      const previous = notes.find(note => note.entry.id === id)
      if (id !== undefined && (!previous || !active(previous.entry, now))) return missing()
      if ((previous || metadata.supersedes) && metadata.expiresAt && Date.parse(metadata.expiresAt) <= Date.parse(now)) {
        return fail('memoryExpired', 'a memory correction must expire in the future')
      }
      if (metadata.supersedes && metadata.supersedes !== previous?.entry.supersedes) {
        if (this.scope === 'daily' || metadata.supersedes === id) return conflict()
        const old = notes.find(note => note.entry.id === metadata.supersedes)
        if (!old || !active(old.entry, now)) return conflict()
        old.entry.status = 'superseded'
        old.deletedAt = now
      }
      const entry: MemoryEntry = {
        ...previous?.entry,
        ...metadata,
        id: id ?? randomUUID(),
        title: sanitizeEntryTitle(title),
        body: body.trim(),
        scope: this.scope,
        status: 'active',
        createdAt: previous?.entry.createdAt ?? now,
        updatedAt: now
      }
      if (previous) {
        notes[notes.indexOf(previous)] = { entry, previousHash: previous.topic }
      } else {
        notes.push({ entry })
      }
      return entry
    })
  }

  remove(id: string): MemoryMutationResult {
    return this.mutate((notes, now, file) => {
      const note = notes.find(item => item.entry.id === id)
      if (!note || !active(note.entry, now)) return missing()
      note.deletedAt = now
      note.entry.status = 'deleted'
      note.entry.updatedAt = now
      return readTopic(file, note)
    })
  }

  restore(id: string): MemoryMutationResult {
    return this.mutate((notes, now, file) => {
      const note = notes.find(item => item.entry.id === id)
      if (!note) return missing()
      const entry = note.entry
      if (entry.status !== 'deleted') return conflict()
      if (expired(note, now)) {
        return fail('memoryExpired', 'memory recovery period expired')
      }
      if (notes.some(other => other !== note && active(other.entry, now) &&
          (other.entry.supersedes === id || other.entry.title.toLowerCase() === entry.title.toLowerCase()))) return conflict()
      delete note.deletedAt
      entry.status = 'active'
      entry.updatedAt = now
      return readTopic(file, note)
    })
  }

  purge(id: string): MemoryMutationResult {
    return this.mutate((notes, now, _file, recoveredPurge) => {
      const index = notes.findIndex(item => item.entry.id === id)
      if (index < 0 && recoveredPurge !== createHash('sha256').update(id).digest('hex')) return missing()
      const createdAt = index < 0 ? now : notes.splice(index, 1)[0].entry.createdAt
      return { id, scope: this.scope, title: '', body: '', status: 'purged', createdAt, updatedAt: now }
    })
  }

  private mutate(change: Change): MemoryMutationResult {
    const file = this.path
    const lock = new MemoryFileLock(file)
    const acquired = lock.acquire(this.options.lockTimeoutMs)
    if (!acquired.acquired) return fail(acquired.code, acquired.message)
    try {
      const now = this.now()
      return loadSnapshot(file, this.scope, (notes, state) => {
        const entry = change(notes, now, file, state.recoveredPurge)
        if (!('id' in entry)) return entry
        // A new historical record can be imported already expired. Collect
        // previous expired records only as part of a successful publication.
        const kept = notes.filter(note => note.entry.id === entry.id || !expired(note, now))
        if (kept.filter(note => active(note.entry, now)).length > MAX_ENTRIES) {
          return fail('memoryTooManyEntries', 'memory scope has reached its entry limit')
        }
        try {
          const purgeId = entry.status === 'purged' ? entry.id : kept.length < notes.length ? '' : undefined
          publish(file, state, kept, now, purgeId, this.options.writeFile)
          return { ok: true, entry, file } as const
        } catch {
          return fail('memoryWriteFailed', 'memory publication or cleanup failed')
        }
      }, now)
    } catch {
      return fail('memoryCorrupt', 'memory data failed integrity checks')
    } finally {
      lock.release()
    }
  }
}

/** Factory for the project scoped memory of one workspace root. */
export function createProjectMemory(options: ProjectMemoryOptions): ProjectMemory {
  return new ProjectMemory(options, 'project')
}

/** Factory for the session scoped memory. */
export function createSessionMemory(options: ProjectMemoryOptions): ProjectMemory {
  return new ProjectMemory(options, 'session')
}

/**
 * Read the memory text that is injected into the model context. Returns an
 * empty string when there is nothing to inject.
 */
export function memoryContextText(scope: MemoryScope, options: ProjectMemoryOptions): string {
  const memory = new ProjectMemory(options, scope)
  const read = memory.index()
  if (read.entries.length === 0) return ''
  const lines = read.entries.map((entry) => {
    const metadata = [
      `id=${entry.id}`,
      `updated=${entry.updatedAt ?? entry.createdAt}`,
      ...(entry.source ? [`source=${entry.source}`] : [])
    ].join(' ')
    return `- [${entry.title}] (${metadata}) ${entry.body.replace(/\n+/g, ' ')}`
  })
  return [`<${scope}_memory source="${memory.path}">`, ...lines, `</${scope}_memory>`].join('\n')
}
