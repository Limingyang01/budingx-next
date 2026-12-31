// Session index, cross-process recovery and writer locking (SP005 design §5,
// AC SR-01..SR-11).
//
// The store never re-executes anything. Restoring a session gives back the
// transcript contents, the recorded permission mode and the list of tool
// steps whose outcome is unknown; the caller decides what to do next.
import { createHash, randomUUID } from 'node:crypto'
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  rmdirSync
} from 'node:fs'
import { join, resolve } from 'node:path'
import { homedir } from 'node:os'
import type { ChangeRecordSummary, Message as CoreMessage } from '../core/events.js'
import type { PermissionMode } from '../core/permissions.js'
import { unfinishedToolCalls } from '../core/context-budget.js'
import type { SessionWorktreeBinding } from '../core/transcript.js'
import { writeJsonAtomic, writeTextAtomic } from './atomic.js'
import { branchSummary, describeNodes, forkRecords, orderSessions, projectSession, type SessionTreeEntry } from './session-tree.js'
import {
  PRIVATE_DIR_MODE,
  createPrivateFileExclusive,
  ensurePrivateDirectory,
  isRegularFile,
  readPrivateFile,
  sessionDirectory,
  writePrivateFile
} from './private-file.js'
import {
  TRANSCRIPT_FILE,
  TRANSCRIPT_VERSION,
  conversationStart,
  createSessionTranscript,
  messagesFromRecords,
  needsReviewSteps,
  type SessionTranscript,
  type TranscriptRecord
} from './session-transcript.js'

export type { SessionTreeEntry } from './session-tree.js'

/** Name of the session index file. */
export const SESSION_INDEX_FILE = 'sessions.json'
/** Name of the per-session metadata file. */
export const SESSION_META_FILE = 'meta.json'
/** Name of the writer lock file. */
export const WRITER_LOCK_FILE = 'writer.lock'
const SESSION_SEARCH_LIMIT = 200
const SESSION_SEARCH_TEXT_BYTES = 256 * 1024
const UNTITLED_SESSION = 'Untitled session'

export type SessionSummary = {
  sessionId: string
  title: string
  createdAt: string
  updatedAt: string
  turns: number
  messageCount: number
  permissionMode?: PermissionMode
}

export type SessionMeta = {
  schemaVersion: number
  sessionId: string
  title: string
  createdAt: string
  updatedAt: string
  turns: number
  permissionMode?: PermissionMode
  userTitle?: string
  forkedFrom?: { sessionId: string; messageId?: string }
}

export type SessionChangeResult = { ok: true; sessionId: string } | { ok: false; message: string }
export type NewSessionWriter = { sessionId: string; lock: SessionWriterLock; transcript: SessionTranscript }
export type SessionSearchEntry = SessionSummary & { body: string }

export type RestoreStatus = 'restored' | 'not_found' | 'unsupported_schema' | 'corrupt' | 'locked' | 'workspace_mismatch'

export type RestoreResult = {
  status: RestoreStatus
  summary?: SessionSummary
  messages: Message[]
  transcript?: SessionTranscript
  changes?: ChangeRecordSummary[]
  worktree?: SessionWorktreeBinding
  worktreeOriginBranch?: string
  /** Tool steps whose outcome is unknown; must be checked, never replayed. */
  needsReview: { name: string; callId: string; detail?: string }[]
  /** Non-fatal problems found while reading (e.g. skipped corrupt lines). */
  warnings: string[]
  message?: string
}

export type SessionStoreOptions = {
  home?: string
  now?: () => string
  /** Pass the same canonical root that the workspace tools use. */
  workspaceRoot?: string
}

/** Messages restored from a transcript. */
type Message = { id: string; role: 'user' | 'assistant' | 'tool'; blocks: unknown[] }

function defaultNow(): string {
  return new Date().toISOString()
}

function workspaceIds(root: string): string[] {
  const absolute = resolve(root)
  let legacy = absolute
  try {
    legacy = realpathSync(absolute)
  } catch {
    // Older records can carry the absolute spelling of an unavailable root.
  }
  let canonical = legacy
  try {
    canonical = realpathSync.native(absolute)
  } catch {
    // Use the path spelling that can still be resolved.
  }
  return [...new Set([canonical, legacy])]
    .map((path) => createHash('sha256').update(path).digest('hex'))
}

export function sessionWorkspaceId(root: string): string {
  return workspaceIds(root)[0]
}

export function validSessionId(sessionId: string): boolean {
  return /^[a-z0-9][a-z0-9_-]{0,127}$/i.test(sessionId)
}

function sessionsRoot(home?: string): string {
  return join(home ? join(home, '.budingx') : join(homedir(), '.budingx'), 'sessions')
}

function sanitizeTitle(text: string): string {
  const trimmed = text.replace(/\s+/g, ' ').trim()
  if (!trimmed) return UNTITLED_SESSION
  return trimmed.length > 80 ? trimmed.slice(0, 79) + '…' : trimmed
}

function savedTitle(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() && value.trim() !== UNTITLED_SESSION ? value : undefined
}

function firstPromptTitle(records: TranscriptRecord[], discarded: ReadonlySet<string>): string | undefined {
  const dropped = new Set(records.flatMap(record =>
    record.type === 'compaction' && record.reason === 'rewind' && Array.isArray(record.droppedIds) ? record.droppedIds : []))
  for (let index = conversationStart(records); index < records.length; index++) {
    const record = records[index]
    if (record.type !== 'message' || record.role !== 'user' || discarded.has(record.id) || dropped.has(record.id) ||
        record.notificationDisplay || !Array.isArray(record.blocks)) continue
    const text = record.blocks
      .flatMap((block) => block?.type === 'text' && typeof block.text === 'string' ? [block.text] : [])
      .join(' ').trim()
    if (text) return sanitizeTitle(text)
  }
  return undefined
}

function isPermissionMode(value: unknown): value is PermissionMode {
  return value === 'read_only' || value === 'workspace_edit' || value === 'full_access'
}

/**
 * Writer lock. A live lock (its pid is still running) rejects the other
 * writer explicitly. A stale lock is never deleted silently: the caller has
 * to pass force to take over, so a crashed process does not cause a silent
 * takeover of somebody else's session.
 */
/** Observed writer-lock state; `active` means the pid is alive right now. */
export type WriterLockInfo = {
  pid?: number
  createdAt?: string
  active: boolean
  state: 'free' | 'active' | 'stale' | 'unknown'
  identity?: string
}

export class SessionWriterLock {
  private readonly file: string
  /** Fingerprint of the exact lock file created by this instance. */
  private owned: string | undefined

  constructor(
    sessionId: string,
    private readonly home?: string
  ) {
    this.file = join(sessionDirectory(sessionId, home), WRITER_LOCK_FILE)
  }

  get path(): string {
    return this.file
  }

  /** True while this instance created the lock and has not released it. */
  get isOwned(): boolean {
    return this.owned !== undefined && this.inspect().identity === this.owned
  }

  /**
   * Observe the lock without changing it. Callers get the pid and creation
   * time and decide from `active` whether a writer is alive; they must not
   * parse the human-readable acquisition reason.
   */
  inspect(): WriterLockInfo {
    return this.observe()
  }

  private observe(expected?: string): WriterLockInfo {
    const unknown = { active: false, state: 'unknown' } as const
    try {
      const stat = lstatSync(this.file, { bigint: true })
      if (!stat.isFile() || stat.size > 256n) return unknown
      const raw = readPrivateFile(this.file)
      if (expected !== undefined && raw !== expected) return unknown
      const match = raw?.match(/^(\d+)\n([^\n]+)\n(?:([a-f0-9-]{36})\n)?$/)
      if (!match) return unknown
      const pid = Number(match[1])
      const createdAt = match[2]!
      if (!Number.isSafeInteger(pid) || pid <= 0 || pid > 0x7fffffff ||
          new Date(createdAt).toISOString() !== createdAt) return unknown
      // Legacy records have PID and timestamp. Bind confirmation to the
      // file identity too. New records additionally carry a random nonce.
      const identity = createHash('sha256').update([stat.dev, stat.ino, stat.birthtimeNs, raw].join(':')).digest('hex')
      const state = processState(pid)
      return { pid, createdAt, identity, active: state === 'active', state }
    } catch (error) {
      return (error as NodeJS.ErrnoException).code === 'ENOENT' ? { active: false, state: 'free' } : unknown
    }
  }

  acquire(options: { force?: boolean; expected?: string } = {}): { acquired: true } | { acquired: false; reason: string } {
    ensurePrivateDirectory(join(this.file, '..'))
    if (!options.expected) {
      const first = this.tryCreate()
      if (first === 'created') return { acquired: true }
      if (first !== 'exists') return { acquired: false, reason: first }
    }
    const owner = this.inspect()
    if (owner.active) return { acquired: false, reason: 'session is locked by a running process (pid ' + owner.pid + ')' }
    if (owner.state !== 'stale' || (options.expected && options.expected !== owner.identity))
      return { acquired: false, reason: 'session lock is unknown or changed; refresh /resume' }
    if (!options.force)
      return { acquired: false, reason: 'session has a stale lock; confirm takeover in /resume' }

    // Serialize recovery, then compare again before removing. Ordinary
    // writers still compete for the vacant lock through O_EXCL.
    const guard = this.file + '.handoff-' + owner.identity
    let held = false
    try {
      createPrivateFileExclusive(guard, randomUUID())
      held = true
      const checked = this.inspect()
      if (checked.state === 'stale' && checked.identity === owner.identity) {
        rmSync(this.file)
        if (this.tryCreate() === 'created') return { acquired: true }
      }
    } catch {
      // Competing recovery or inaccessible file. Fail closed.
    } finally {
      if (held) {
        try { rmSync(guard) } catch { /* Leave ambiguous handoffs blocked. */ }
      }
    }
    return { acquired: false, reason: 'session lock changed; refresh /resume (' + this.inspect().state + ')' }
  }

  /** Create the lock file atomically; 'exists' means somebody got there first. */
  private tryCreate(): 'created' | 'exists' | string {
    try {
      const content = `${process.pid}\n${defaultNow()}\n${randomUUID()}\n`
      createPrivateFileExclusive(this.file, content)
      this.owned = this.observe(content).identity
      if (!this.owned) return 'cannot verify session lock'
      return 'created'
    } catch (error) {
      const code = (error as NodeJS.ErrnoException)?.code
      if (code === 'EEXIST') return 'exists'
      return error instanceof Error ? error.message : String(error)
    }
  }

  /**
   * Release the lock. Only the process that created it may remove it
   * (SP005 review H2: an unconditional remove let a non-owner delete another
   * process's lock, after which a third process could acquire it too).
   */
  release(): void {
    const wasOwned = this.isOwned
    this.owned = undefined
    if (!wasOwned) return
    try {
      rmSync(this.file, { force: true })
    } catch {
      // Releasing a lock must never throw.
    }
  }
}

/** Inspect the writer lock of a session without acquiring it. */
export function inspectWriterLock(sessionId: string, home?: string): WriterLockInfo {
  return new SessionWriterLock(sessionId, home).inspect()
}

function processState(pid: number): WriterLockInfo['state'] {
  try {
    process.kill(pid, 0)
    return 'active'
  } catch (error) {
    // EPERM means the process exists but belongs to another user.
    const code = (error as NodeJS.ErrnoException)?.code
    return code === 'ESRCH' ? 'stale' : code === 'EPERM' ? 'active' : 'unknown'
  }
}

/**
 * Session index, branch creation and recovery.
 */
export class SessionStore {
  private readonly root: string
  private readonly now: () => string
  private readonly sourceWorkspaceIds?: string[]

  constructor(private readonly options: SessionStoreOptions = {}) {
    this.root = sessionsRoot(options.home)
    this.now = options.now ?? defaultNow
    this.sourceWorkspaceIds = options.workspaceRoot === undefined ? undefined : workspaceIds(options.workspaceRoot)
  }

  /** Directory that holds all session directories. */
  get sessionsRoot(): string {
    return this.root
  }

  /** Directory of one session. */
  directory(sessionId: string): string {
    return sessionDirectory(sessionId, this.options.home)
  }

  private sessionIds(): string[] {
    try {
      return readdirSync(this.root, { withFileTypes: true })
        .filter((entry) => entry.isDirectory() && validSessionId(entry.name))
        .map((entry) => entry.name)
    } catch {
      return []
    }
  }

  /** List known sessions, newest first. */
  list(): SessionSummary[] {
    const summaries: SessionSummary[] = []
    for (const sessionId of this.sessionIds()) {
      const summary = this.readSummary(sessionId, true)
      if (summary) summaries.push(summary)
    }
    return summaries.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
  }

  tree(currentId: string): SessionTreeEntry[] {
    if (!validSessionId(currentId)) return []
    let workspaceIds = this.sourceWorkspaceIds
    if (!workspaceIds) {
      const read = createSessionTranscript({ sessionId: currentId, home: this.options.home }).read()
      const current = read.records.find(record => record.type === 'session_started')
      if (current?.sessionId !== currentId) return []
      workspaceIds = [current.workspaceId ?? '']
    }
    const entries: SessionTreeEntry[] = []
    for (const sessionId of this.sessionIds()) {
      const { records, unsupported } = createSessionTranscript({ sessionId, home: this.options.home }).read()
      const started = records.find(record => record.type === 'session_started')
      if (unsupported || started?.sessionId !== sessionId || !workspaceIds.includes(started.workspaceId ?? '')) continue
      const projection = projectSession(records)
      const summary = this.summarize(sessionId, records, {
        excludeEmpty: sessionId !== currentId, projection
      })
      if (!summary) continue
      const origin = started.forkedFrom ?? this.readMeta(sessionId)?.forkedFrom
      entries.push({
        sessionId, title: summary.title, current: sessionId === currentId,
        ...(origin && projection.start === 0 ? { forkedFrom: origin } : {}),
        leafId: projection.selected?.message.id, nodes: describeNodes(projection)
      })
    }
    return orderSessions(entries)
  }

  /** Summary of one session, or undefined when there is none. */
  summary(sessionId: string): SessionSummary | undefined {
    return this.readSummary(sessionId)
  }

  private readSummary(sessionId: string, excludeEmpty = false): SessionSummary | undefined {
    if (!validSessionId(sessionId)) return undefined
    const read = createSessionTranscript({ sessionId, home: this.options.home }).read()
    return this.summarize(sessionId, read.records, { excludeEmpty: excludeEmpty && read.corruptLines === 0 })
  }

  searchIndex(): SessionSearchEntry[] {
    const entries: SessionSearchEntry[] = []
    for (const summary of this.list().slice(0, SESSION_SEARCH_LIMIT)) {
      const read = createSessionTranscript({ sessionId: summary.sessionId, home: this.options.home }).read()
      if (read.unsupported || read.corruptLines || !read.records.length || !this.ownsTranscript(read.records)) continue
      const messages = messagesFromRecords(read.records)
      const chunks: string[] = []
      let remaining = SESSION_SEARCH_TEXT_BYTES
      for (let index = messages.length - 1; index >= 0 && remaining > 0; index--) {
        const message = messages[index]
        if (message.role === 'tool' || message.notificationDisplay) continue
        const text = message.blocks.flatMap((block) => block.type === 'text' ? [block.text] : []).join('')
        if (!text) continue
        const bytes = Buffer.from(text + '\n')
        const firstByte = Math.max(0, bytes.length - remaining)
        // If the boundary falls inside a UTF-8 character, start from the next character.
        let start = firstByte
        while (start < bytes.length && (bytes[start] & 0xc0) === 0x80) start++
        chunks.unshift(bytes.toString('utf8', start))
        remaining -= bytes.length - firstByte
      }
      entries.push({ ...summary, body: chunks.join('') })
    }
    return entries
  }

  private ownsTranscript(records: TranscriptRecord[]): boolean {
    if (this.sourceWorkspaceIds === undefined) return true
    const started = records.find((record) => record.type === 'session_started')
    return this.sourceWorkspaceIds.includes(started?.workspaceId ?? '')
  }

  private summarize(
    sessionId: string,
    records: TranscriptRecord[],
    options: { excludeEmpty?: boolean; projection?: ReturnType<typeof projectSession> } = {}
  ): SessionSummary | undefined {
    if (!this.ownsTranscript(records)) return undefined
    const meta = this.readMeta(sessionId)
    if (!meta && records.length === 0) return undefined
    const started = records.find((record) => record.type === 'session_started')
    const userTitle = typeof meta?.userTitle === 'string' && meta.userTitle.trim() ? meta.userTitle : undefined
    const { messages, discarded } = options.projection ?? projectSession(records)
    const title = userTitle ?? savedTitle(meta?.title) ?? savedTitle(started?.title) ?? firstPromptTitle(records, discarded)
    const turns = Math.max(meta?.turns ?? 0, records.filter((record) => record.type === 'turn').length)
    // A TUI launch reserves the writer immediately. Its startup/permission records
    // alone do not make a discoverable history; direct read and restore still work.
    if (options.excludeEmpty && !title && turns === 0 &&
        !records.some((record) => record.type !== 'session_started' && record.type !== 'permission_mode')) return undefined
    const messageCount = messages.length
    const createdAt = meta?.createdAt ?? started?.ts ?? this.now()
    const permission = records.findLast((record) => record.type === 'permission_mode' && isPermissionMode(record.mode))
    const permissionMode = permission?.type === 'permission_mode' ? permission.mode : meta?.permissionMode
    const updatedAt = records.reduce(
      (latest, record) => record.type !== 'session_started' && typeof record.ts === 'string' && record.ts > latest ? record.ts : latest,
      meta?.updatedAt ?? createdAt
    )
    return {
      sessionId,
      title: title ?? UNTITLED_SESSION,
      createdAt,
      updatedAt,
      turns,
      messageCount,
      ...(permissionMode ? { permissionMode } : {})
    }
  }

  /** Read the metadata file of one session. */
  readMeta(sessionId: string): SessionMeta | undefined {
    const file = join(this.directory(sessionId), SESSION_META_FILE)
    if (!isRegularFile(file)) return undefined
    const raw = readPrivateFile(file)
    if (!raw) return undefined
    let parsed: unknown
    try {
      parsed = JSON.parse(raw)
    } catch {
      return undefined
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return undefined
    const meta = parsed as SessionMeta
    if (typeof meta.schemaVersion === 'number' && meta.schemaVersion > TRANSCRIPT_VERSION) {
      return undefined
    }
    return meta
  }

  /** Write (or update) the metadata of one session. */
  writeMeta(meta: SessionMeta): void {
    const directory = this.directory(meta.sessionId)
    ensurePrivateDirectory(directory)
    writeJsonAtomic(join(directory, SESSION_META_FILE), {
      ...meta,
      schemaVersion: TRANSCRIPT_VERSION
    })
  }

  rename(sessionId: string, title: string, writer: SessionWriterLock): SessionChangeResult {
    if (!validSessionId(sessionId) || !writer.isOwned || writer.path !== join(this.directory(sessionId), WRITER_LOCK_FILE)) {
      return { ok: false, message: 'Session is not owned by this writer' }
    }
    const userTitle = title.trim()
    if (!userTitle || /\p{Cc}/u.test(userTitle) || Array.from(userTitle).length > 80) {
      return { ok: false, message: 'Provide a single-line title of 1–80 characters' }
    }
    try {
      const summary = this.summary(sessionId)
      if (!summary) return { ok: false, message: 'Session has no readable metadata or transcript' }
      const existing = this.readMeta(sessionId)
      const { messageCount: _messageCount, ...summaryMeta } = summary
      this.writeMeta({
        ...summaryMeta,
        ...existing,
        schemaVersion: TRANSCRIPT_VERSION,
        sessionId,
        userTitle,
        updatedAt: this.now()
      })
      return { ok: true, sessionId }
    } catch (error) {
      return { ok: false, message: error instanceof Error ? error.message : 'Session rename failed' }
    }
  }

  create(
    options: { permissionMode?: PermissionMode; worktree?: SessionWorktreeBinding } = {},
    activate?: (created: NewSessionWriter) => void
  ): SessionChangeResult {
    const sessionId = randomUUID()
    const directory = this.directory(sessionId)
    const staging = join(directory, '.starting')
    const file = join(directory, TRANSCRIPT_FILE)
    let reserved = false
    let lock: SessionWriterLock | undefined
    try {
      ensurePrivateDirectory(this.root)
      mkdirSync(directory, { mode: PRIVATE_DIR_MODE })
      reserved = true
      const claim = this.acquire(sessionId)
      if (!claim.acquired) throw new Error(claim.reason)
      lock = claim.lock
      const ts = this.now()
      const records: TranscriptRecord[] = [{
        type: 'session_started', ts, schemaVersion: TRANSCRIPT_VERSION, sessionId,
        title: UNTITLED_SESSION, workspaceId: this.sourceWorkspaceIds?.[0]
      }]
      if (options.permissionMode) records.push({ type: 'permission_mode', ts, mode: options.permissionMode })
      if (options.worktree) records.push({
        type: 'worktree_binding', ts, binding: options.worktree, originBranch: options.worktree.baseBranch
      })
      createPrivateFileExclusive(staging, records.map(record => JSON.stringify(record)).join('\n') + '\n')
      if (!lock.isOwned) throw new Error('New session writer lock changed')
      renameSync(staging, file)
      if (activate) {
        const transcript = createSessionTranscript({ sessionId, home: this.options.home, now: this.now })
        activate({ sessionId, lock, transcript })
      } else lock.release()
      return { ok: true, sessionId }
    } catch (error) {
      if (lock?.isOwned) {
        for (const path of [staging, file]) {
          try { rmSync(path, { force: true }) } catch {}
        }
        lock.release()
      }
      if (reserved) {
        try { rmdirSync(directory) } catch {}
      }
      return { ok: false, message: error instanceof Error ? error.message : 'Session creation failed' }
    }
  }

  fork(sourceId: string, options: {
    permissionMode?: PermissionMode
    messages?: readonly CoreMessage[]
    atMessageId?: string
  } = {}): SessionChangeResult {
    if (!validSessionId(sourceId)) return { ok: false, message: 'Invalid source session ID' }
    const transcript = createSessionTranscript({ sessionId: sourceId, home: this.options.home })
    const read = transcript.read()
    const started = read.records.find((record) => record.type === 'session_started')
    const { atMessageId } = options
    const projection = projectSession(read.records, atMessageId)
    const source = this.summarize(sourceId, read.records, { projection })
    if (read.unsupported || read.corruptLines || started?.sessionId !== sourceId || !source) {
      return { ok: false, message: 'Source session is missing, damaged, or belongs to a different workspace' }
    }
    if (projection.invalid) return { ok: false, message: 'Source session has a damaged message path' }
    if (atMessageId !== undefined && (!projection.selected?.forkable || unfinishedToolCalls(projection.messages).length)) {
      return { ok: false, message: 'Select a completed assistant turn from /sessions --tree' }
    }
    const at = this.now()
    const sessionId = randomUUID()
    const title = sanitizeTitle(`分支 · ${source.title}`)
    const history = forkRecords(projection, atMessageId)
    const messages = atMessageId === undefined && options.messages ? [...options.messages] : projection.messages
    const extra = messages.slice(projection.messages.length)
    if (projection.messages.some((message, index) => message.id !== messages[index]?.id) ||
        extra.some(message => read.records.some(record => record.type === 'message' && record.id === message.id))) {
      return { ok: false, message: 'Session history changed. Resume the saved session before forking' }
    }
    const messageId = projection.selected?.message.id
    const forkedFrom = { sessionId: sourceId, ...(messageId ? { messageId } : {}) }
    const known = new Set(history.flatMap((record) => record.type === 'tool_step' ? [record.callId] : []))
    const review: TranscriptRecord[] = unfinishedToolCalls(messages)
      .filter(({ callId }) => !known.has(callId))
      .map(({ callId, name }) => ({
        type: 'tool_step', ts: at, turnId: sessionId, callId, name,
        status: 'needs_review', detail: 'Copied from a source session with an unfinished tool call'
      }))
    const rank: Record<PermissionMode, number> = { read_only: 0, workspace_edit: 1, full_access: 2 }
    const historical = history.findLast(record => record.type === 'permission_mode')
    let permissionMode = source.permissionMode
    for (const mode of [historical?.mode, options.permissionMode]) {
      if (mode && (!permissionMode || rank[mode] < rank[permissionMode])) permissionMode = mode
    }
    const records: TranscriptRecord[] = [
      { type: 'session_started', ts: at, schemaVersion: TRANSCRIPT_VERSION, sessionId, title,
        workspaceId: this.sourceWorkspaceIds?.[0] ?? started.workspaceId, forkedFrom, inheritedRecords: history.length },
      ...history,
      ...extra.map((message, index) => ({
        ...message, parentId: index ? extra[index - 1].id : messageId, ts: at, type: 'message' as const
      })),
      ...review,
      ...(permissionMode ? [{ type: 'permission_mode' as const, ts: at, mode: permissionMode }] : [])
    ]
    const meta: SessionMeta = {
      schemaVersion: TRANSCRIPT_VERSION, sessionId, title, createdAt: at, updatedAt: at,
      turns: history.filter(record => record.type === 'turn').length,
      ...(permissionMode ? { permissionMode } : {}),
      forkedFrom
    }
    let stage: string | undefined
    try {
      stage = mkdtempSync(join(ensurePrivateDirectory(this.root), '.fork-'))
      writePrivateFile(join(stage, TRANSCRIPT_FILE), records.map((record) => JSON.stringify(record)).join('\n') + '\n')
      writeJsonAtomic(join(stage, SESSION_META_FILE), meta)
      renameSync(stage, this.directory(sessionId))
      return { ok: true, sessionId }
    } catch (error) {
      if (stage) {
        for (const file of [TRANSCRIPT_FILE, SESSION_META_FILE]) {
          try { rmSync(join(stage, file), { force: true }) } catch {}
        }
        try { rmdirSync(stage) } catch {}
      }
      return { ok: false, message: error instanceof Error ? error.message : 'Session fork failed' }
    }
  }

  /** Read and validate both immutable inputs before committing a single target line. */
  appendBranchSummary(sourceId: string, targetId: string, sourceWriter: SessionWriterLock, targetWriter: SessionWriterLock): CoreMessage {
    const owns = (id: string, writer: SessionWriterLock) =>
      validSessionId(id) && writer.path === join(this.directory(id), WRITER_LOCK_FILE) && writer.isOwned
    if (sourceId === targetId || !owns(sourceId, sourceWriter) || !owns(targetId, targetWriter)) {
      throw new Error('Both branch writer locks must be owned')
    }
    const readBranch = (sessionId: string) => {
      const transcript = createSessionTranscript({ sessionId, home: this.options.home })
      const file = join(transcript.directory(), TRANSCRIPT_FILE)
      const raw = readPrivateFile(file)
      const { records, corruptLines, unsupported } = transcript.read()
      const started = records.find(record => record.type === 'session_started')
      if (!raw?.endsWith('\n') || corruptLines || unsupported || started?.sessionId !== sessionId) {
        throw new Error('Incomplete or damaged branch transcript')
      }
      if (!this.ownsTranscript(records)) throw new Error('Branch belongs to another workspace')
      const projection = projectSession(records)
      if (projection.invalid) throw new Error('Damaged branch path')
      return { file, raw, projection, workspaceId: started.workspaceId }
    }
    const source = readBranch(sourceId)
    const target = readBranch(targetId)
    if (!this.sourceWorkspaceIds && source.workspaceId !== target.workspaceId) {
      throw new Error('Branches belong to different workspaces')
    }
    const { content, provenance } = branchSummary(sourceId, source.projection, target.projection)
    const message: CoreMessage = {
      id: randomUUID(), role: 'user', blocks: [{ type: 'context', source: 'branch-summary', content }]
    }
    const record: TranscriptRecord = {
      type: 'message', ts: this.now(), ...message, parentId: target.projection.selected?.message.id, branchSummary: provenance
    }
    if (!sourceWriter.isOwned || !targetWriter.isOwned) throw new Error('Branch writer lock changed')
    // Keep even a failed fsync from leaving a partial handoff at the tail.
    writeTextAtomic(target.file, target.raw + JSON.stringify(record) + '\n')
    return message
  }

  /**
   * Restore a session from disk. This never runs a tool and never widens the
   * permission mode of the restored session.
   */
  restore(sessionId: string): RestoreResult {
    if (!validSessionId(sessionId) || !existsSync(this.directory(sessionId))) {
      return {
        status: 'not_found',
        messages: [],
        needsReview: [],
        warnings: [],
        message: `session ${sessionId} was not found`
      }
    }
    const transcript = createSessionTranscript({ sessionId, home: this.options.home })
    const read = transcript.read()
    const warnings: string[] = []
    if (read.unsupported) {
      return {
        status: 'unsupported_schema',
        messages: [],
        needsReview: [],
        warnings,
        message: `session ${sessionId} uses transcript schema ${read.schemaVersion}, newer than supported ${TRANSCRIPT_VERSION}; it was left untouched`
      }
    }
    if (read.corruptLines > 0) {
      warnings.push(
        `${read.corruptLines} transcript line(s) could not be read and were skipped; the original file was kept`
      )
    }
    const records = read.records
    if (!this.ownsTranscript(records)) {
      return {
        status: 'workspace_mismatch',
        messages: [],
        needsReview: [],
        warnings: [],
        message: 'Session belongs to another workspace or has no saved workspace identity'
      }
    }
    const projection = projectSession(records)
    const { messages } = projection
    const summary = this.summarize(sessionId, records, { projection })
    if (!summary) {
      return {
        status: 'not_found',
        messages: [],
        needsReview: [],
        warnings,
        message: `session ${sessionId} has no readable transcript`
      }
    }
    const review = needsReviewSteps(records).map((record) => {
      const step = record as Extract<TranscriptRecord, { type: 'tool_step' }>
      return {
        name: step.name,
        callId: step.callId,
        ...(step.detail ? { detail: step.detail } : {})
      }
    })
    if (review.length > 0) {
      warnings.push(
        `${review.length} tool step(s) have an unknown outcome and were not replayed; check their result before continuing`
      )
    }
    const worktree = records.findLast((record) => record.type === 'worktree_binding')
    return {
      status: 'restored',
      summary,
      messages,
      transcript,
      changes: records.flatMap((record) => record.type === 'change_set' && Array.isArray(record.changes) ? record.changes : []),
      ...(worktree?.type === 'worktree_binding'
        ? { worktree: worktree.binding, worktreeOriginBranch: worktree.originBranch }
        : {}),
      needsReview: review,
      warnings
    }
  }

  /** Acquire the writer lock of one session. */
  acquire(sessionId: string, options: { force?: boolean; expected?: string } = {}):
    | { acquired: true; lock: SessionWriterLock }
    | { acquired: false; reason: string } {
    const lock = new SessionWriterLock(sessionId, this.options.home)
    const result = lock.acquire(options)
    if (!result.acquired) return result
    return { acquired: true, lock }
  }
}

/** Convenience factory mirroring the other storage modules. */
export function createSessionStore(options: SessionStoreOptions = {}): SessionStore {
  return new SessionStore(options)
}

/**
 * Initialize a session: create its directory and write the start record.
 * The title is the first user text of the session.
 */
export function startSession(options: {
  sessionId: string
  title?: string
  home?: string
  now?: () => string
  workspaceRoot?: string
}): { transcript: SessionTranscript; directory: string } {
  if (!validSessionId(options.sessionId)) throw new Error('Invalid session ID')
  const directory = ensurePrivateDirectory(sessionDirectory(options.sessionId, options.home))
  const transcript = createSessionTranscript({
    sessionId: options.sessionId,
    home: options.home,
    ...(options.now ? { now: options.now } : {})
  })
  const read = transcript.read()
  if (read.unsupported) throw new Error('Session transcript uses an unsupported schema')
  const started = read.records.find((record) => record.type === 'session_started')
  const ids = options.workspaceRoot === undefined ? undefined : workspaceIds(options.workspaceRoot)
  const workspaceId = ids?.[0]
  if (ids && (read.records.length > 0 || read.corruptLines > 0) && !ids.includes(started?.workspaceId ?? '')) {
    throw new Error('Existing session cannot be attached to this workspace')
  }
  if (!started) {
    transcript.append({
      type: 'session_started',
      ts: (options.now ?? defaultNow)(),
      schemaVersion: TRANSCRIPT_VERSION,
      sessionId: options.sessionId,
      ...(workspaceId ? { workspaceId } : {}),
      ...(options.title ? { title: sanitizeTitle(options.title) } : {})
    })
  }
  return { transcript, directory }
}

export { sanitizeTitle }
