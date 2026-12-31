// Project memory (SP005 design §7, AC PM-01..PM-08).
//
// Layout:
//   ~/.budingx/memory/projects/<projectKey>/MEMORY.md   project scoped notes
//   ~/.budingx/memory/sessions/<sessionId>/MEMORY.md   session scoped notes
//
// Project and session memory live in different directories, so one project can
// never see another project's notes and a sibling session never sees another
// session's notes. Nothing is ever written into the user's project directory.
//
// Entries look like:
//
//   ## <entryId> · <title>
//   - created: 2026-01-01T00:00:00.000Z
//   - scope: project
//   <body>
import { createHash } from 'node:crypto'
import { realpathSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { writeTextAtomic } from './atomic.js'
import { backupPath, dataRoot } from './paths.js'
import { MemoryFileLock } from './memory-lock.js'
import {
  ensurePrivateDirectory,
  isRegularFile,
  readPrivateFile,
  restrictToOwner,
  writePrivateFile
} from './private-file.js'

/** Name of the memory file inside a memory directory. */
export const MEMORY_FILE = 'MEMORY.md'
/** Maximum size of one entry body in characters. */
export const MAX_ENTRY_CHARS = 20000
/** Maximum number of entries in one memory file. */
export const MAX_ENTRIES = 200

export type MemoryScope = 'project' | 'session'

export type MemoryEntry = {
  id: string
  title: string
  body: string
  scope: MemoryScope
  createdAt: string
  updatedAt?: string
  source?: string
}

export type MemoryRead = {
  entries: MemoryEntry[]
  /** The file could not be parsed; the original was kept and backed up. */
  corrupt: boolean
  corruptReason?: string
}

export type MemoryWriteResult =
  | { ok: true; entry: MemoryEntry; file: string }
  | { ok: false; code: string; message: string }

export type MemoryMutationResult =
  | { ok: true; entry: MemoryEntry; file: string }
  | { ok: false; code: string; message: string }

export type ProjectMemoryOptions = {
  home?: string
  /** Workspace root of the project; used to derive a stable project key. */
  projectRoot?: string
  /** Session id, used for session scoped memory. */
  sessionId?: string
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
  return join(dataRoot(home), 'memory', 'sessions', sessionId)
}

/** Path of the memory file of one scope. */
export function memoryFilePath(scope: MemoryScope, options: ProjectMemoryOptions): string {
  const directory =
    scope === 'project'
      ? options.projectRoot
        ? projectMemoryDirectory(options.projectRoot, options.home)
        : join(dataRoot(options.home), 'memory', 'projects')
      : options.sessionId
        ? sessionMemoryDirectory(options.sessionId, options.home)
        : join(dataRoot(options.home), 'memory', 'sessions')
  return join(directory, MEMORY_FILE)
}

/**
 * Credential style content is refused instead of being written (PM-05).
 *
 * Only patterns with a real secret shape are matched here. The old catch-all
 * `key: value` rule rejected ordinary engineering notes such as
 * "password: none" or "token: not configured" (SP005 review M1), so generic
 * `name: value` pairs are handled by looksLikeSecretValue below.
 */
const CREDENTIAL_PATTERNS: RegExp[] = [
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/,
  /\bBearer\s+[A-Za-z0-9._~+/=-]{12,}/i,
  /\bsk-[A-Za-z0-9_-]{16,}\b/,
  /\bgh[posru]_[A-Za-z0-9]{16,}\b/,
  /\bgithub_pat_[A-Za-z0-9_]{20,}\b/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/,
  /\bAIza[0-9A-Za-z_-]{35}\b/,
  /\beyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}\b/
]

/** `name: value` pairs whose value might be a secret. */
const GENERIC_SECRET_PATTERN =
  /\b(?:api[_-]?key|secret(?:[_-]?key)?|password|passwd|client[_-]?secret|(?:access|refresh|id|auth)[_-]?token)\s*[:=]\s*(["']?)([^\s"']{6,})\1/gi

/** Values that describe a credential instead of carrying one. */
const PLACEHOLDER_VALUES = new Set([
  'none', 'nil', 'null', 'true', 'false', 'variable', 'variables', 'unset',
  'missing', 'required', 'redacted', 'changeme', 'change-me', 'example',
  'placeholder', 'todo', 'configured', 'needed', 'see', 'readme', 'env',
  'environment', 'secret', 'token', 'password', 'undefined', 'empty', 'blank',
  'encrypted', 'optional'
])

/**
 * True when a `name: value` pair carries an actual secret rather than prose.
 * Placeholders, references, prose words and sentences are all allowed.
 */
function looksLikeSecretValue(raw: string): boolean {
  const value = raw.replace(/^["']|["',;.)]+$/g, '')
  if (!value) return false
  if (value.startsWith('<') || value.startsWith('$') || value.startsWith('{')) return false
  if (PLACEHOLDER_VALUES.has(value.toLowerCase())) return false
  // A single lowercase dictionary word is prose ("secret: rotated monthly").
  if (/^[a-z]{6,}$/.test(value)) return false
  // A real secret has mixed case, digits or symbols.
  return /[A-Z0-9]/.test(value) || /[-_.~+/=@!#%^*]/.test(value)
}

/** True when the text carries credential style content. */
export function containsCredential(text: string): boolean {
  if (CREDENTIAL_PATTERNS.some((pattern) => pattern.test(text))) return true
  for (const match of text.matchAll(GENERIC_SECRET_PATTERN)) {
    if (looksLikeSecretValue(match[2])) return true
  }
  return false
}

/**
 * Lines inside a body that would otherwise be read as structure are escaped
 * with a leading backslash (SP005 review H3). Without this, a body containing
 * a Markdown H2 truncated the entry and invented a phantom one on read.
 */
const ESCAPED_BODY_LINE = /^\\##\s/
const ESCAPED_META_LINE = /^\\-\s+(created|updated|scope|source):/

function escapeBodyLine(line: string): string {
  return /^##\s/.test(line) || /^-\s+(created|updated|scope|source):/.test(line) ? `\\${line}` : line
}

function unescapeBodyLine(line: string): string {
  return ESCAPED_BODY_LINE.test(line) || ESCAPED_META_LINE.test(line) ? line.slice(1) : line
}

/** One line titles only: a newline in a title could forge a whole entry. */
function sanitizeEntryTitle(title: string): string {
  const single = title.replace(/\r?\n/g, ' ').trim()
  return (single || 'Untitled note').slice(0, 120)
}

export function parseEntries(raw: string): { entries: MemoryEntry[]; corrupt: boolean; corruptReason?: string } {
  const lines = raw.split('\n')
  const entries: MemoryEntry[] = []
  let current: MemoryEntry | undefined
  let body: string[] = []
  const flush = () => {
    if (current) {
      entries.push({ ...current, body: body.join('\n').trim() })
    }
    current = undefined
    body = []
  }
  for (const line of lines) {
    const heading = line.match(/^##\s+(.+)$/)
    if (heading) {
      flush()
      const headingText = heading[1]
      const separator = headingText.indexOf('·')
      const id = separator >= 0 ? headingText.slice(0, separator).trim() : headingText.trim()
      const title = separator >= 0 ? headingText.slice(separator + 1).trim() : ''
      current = { id, title, body: '', scope: 'project', createdAt: '' }
      continue
    }
    const meta = line.match(/^-\s+created:\s*(.+)$/)
    if (meta && current) {
      current.createdAt = meta[1].trim()
      continue
    }
    const scopeMeta = line.match(/^-\s+scope:\s*(.+)$/)
    if (scopeMeta && current) {
      current.scope = scopeMeta[1].trim() === 'session' ? 'session' : 'project'
      continue
    }
    const updatedMeta = line.match(/^-\s+updated:\s*(.+)$/)
    if (updatedMeta && current) {
      current.updatedAt = updatedMeta[1].trim()
      continue
    }
    const sourceMeta = line.match(/^-\s+source:\s*(.+)$/)
    if (sourceMeta && current) {
      current.source = sourceMeta[1].trim()
      continue
    }
    if (current) body.push(unescapeBodyLine(line))
  }
  flush()
  // Integrity: a file with real content but no readable entry cannot be
  // understood. Report it instead of pretending it is empty (PM-06).
  const meaningful = lines
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !/^#[^#]/.test(line))
  if (entries.length === 0 && meaningful.length > 0) {
    return {
      entries: [],
      corrupt: true,
      corruptReason: 'memory file has content but no readable entries'
    }
  }
  return { entries, corrupt: false }
}

function serializeEntry(entry: MemoryEntry): string {
  const body = entry.body
    .trim()
    .split('\n')
    .map(escapeBodyLine)
    .join('\n')
  return [
    `## ${entry.id} · ${entry.title}`,
    `- created: ${entry.createdAt}`,
    `- scope: ${entry.scope}`,
    ...(entry.updatedAt ? [`- updated: ${entry.updatedAt}`] : []),
    ...(entry.source ? [`- source: ${entry.source}`] : []),
    '',
    body,
    ''
  ].join('\n')
}

function serializeEntries(entries: readonly MemoryEntry[]): string {
  return ['# Memory', '', ...entries.flatMap((entry) => serializeEntry(entry).split('\n'))]
    .join('\n')
    .replace(/\n+$/, '\n')
}

/**
 * Memory store for one scope. Writes are atomic and never destroy the
 * original file: a failed write leaves the previous content in place.
 */
export class ProjectMemory {
  private readonly file: string
  private readonly archive: string
  private readonly scope: MemoryScope
  private readonly now: () => string
  private readonly writeFile: (file: string, content: string) => void

  constructor(options: ProjectMemoryOptions, scope: MemoryScope = 'project') {
    this.scope = scope
    this.file = memoryFilePath(scope, options)
    this.archive = `${this.file}.deleted.json`
    this.now = options.now ?? defaultNow
    this.writeFile = options.writeFile ?? writeTextAtomic
  }

  get path(): string {
    return this.file
  }

  get scopeName(): MemoryScope {
    return this.scope
  }

  /** Read all entries. A corrupt file is kept and backed up. */
  read(): MemoryRead {
    if (!isRegularFile(this.file)) return { entries: [], corrupt: false }
    const raw = readPrivateFile(this.file)
    if (raw === undefined) return { entries: [], corrupt: false }
    try {
      const parsed = parseEntries(raw)
      // Keep a copy of the original next to it before anything may rewrite it.
      if (parsed.corrupt) this.backup()
      return parsed
    } catch (error) {
      this.backup()
      return {
        entries: [],
        corrupt: true,
        corruptReason: `memory file is corrupt; a backup was kept and the original was not erased (${
          error instanceof Error ? error.message : String(error)
        })`
      }
    }
  }

  /** Append one entry under the memory-file lock. */
  write(title: string, body: string): MemoryWriteResult {
    const trimmedBody = body.trim()
    const entryTitle = sanitizeEntryTitle(title)
    const invalid = this.validateContent(entryTitle, trimmedBody)
    if (invalid) return invalid
    const lock = new MemoryFileLock(this.file)
    const acquired = lock.acquire()
    if (!acquired.acquired) return { ok: false, code: acquired.code, message: acquired.message }
    try {
      const current = this.read()
      if (current.corrupt) return { ok: false, code: 'memoryCorrupt', message: current.corruptReason ?? 'memory file is corrupt' }
      if (current.entries.length >= MAX_ENTRIES) {
        return {
          ok: false,
          code: 'memoryTooManyEntries',
          message: `memory file already holds ${current.entries.length} entries; the limit is ${MAX_ENTRIES}`
        }
      }
      const createdAt = this.now()
      const entry: MemoryEntry = {
        id: createHash('sha256').update(`${createdAt}|${entryTitle}|${trimmedBody}`).digest('hex').slice(0, 12),
        title: entryTitle,
        body: trimmedBody,
        scope: this.scope,
        createdAt,
        updatedAt: createdAt
      }
      this.writeEntries([...current.entries, entry])
      return { ok: true, entry, file: this.file }
    } catch (error) {
      return {
        ok: false,
        code: 'memoryWriteFailed',
        message: error instanceof Error ? error.message : String(error)
      }
    } finally {
      lock.release()
    }
  }

  update(id: string, title: string, body: string): MemoryMutationResult {
    const trimmedBody = body.trim()
    const entryTitle = sanitizeEntryTitle(title)
    const invalid = this.validateContent(entryTitle, trimmedBody)
    if (invalid) return invalid
    const lock = new MemoryFileLock(this.file)
    const acquired = lock.acquire()
    if (!acquired.acquired) return { ok: false, code: acquired.code, message: acquired.message }
    try {
      const current = this.read()
      if (current.corrupt) return { ok: false, code: 'memoryCorrupt', message: current.corruptReason ?? 'memory file is corrupt' }
      const previous = current.entries.find((entry) => entry.id === id)
      if (!previous) return { ok: false, code: 'memoryNotFound', message: `memory entry ${id} was not found` }
      const entry: MemoryEntry = { ...previous, title: entryTitle, body: trimmedBody, updatedAt: this.now() }
      this.writeEntries(current.entries.map((item) => item.id === id ? entry : item))
      return { ok: true, entry, file: this.file }
    } catch (error) {
      return { ok: false, code: 'memoryWriteFailed', message: error instanceof Error ? error.message : String(error) }
    } finally {
      lock.release()
    }
  }

  search(query: string, limit = 5): MemoryEntry[] {
    const normalized = query.trim().toLowerCase()
    if (!normalized) return []
    const terms = normalized.split(/\s+/).filter(Boolean)
    return this.read().entries
      .map((entry) => {
        const title = entry.title.toLowerCase()
        const body = entry.body.toLowerCase()
        const titleHits = terms.filter((term) => title.includes(term)).length
        const bodyHits = terms.filter((term) => body.includes(term)).length
        return { entry, score: titleHits * 3 + bodyHits }
      })
      .filter((item) => item.score > 0)
      .sort((a, b) => b.score - a.score || (b.entry.updatedAt ?? b.entry.createdAt).localeCompare(a.entry.updatedAt ?? a.entry.createdAt) || a.entry.id.localeCompare(b.entry.id))
      .slice(0, Math.max(0, limit))
      .map((item) => item.entry)
  }

  remove(id: string): MemoryMutationResult {
    const lock = new MemoryFileLock(this.file)
    const acquired = lock.acquire()
    if (!acquired.acquired) return { ok: false, code: acquired.code, message: acquired.message }
    try {
      const current = this.read()
      if (current.corrupt) return { ok: false, code: 'memoryCorrupt', message: current.corruptReason ?? 'memory file is corrupt' }
      const entry = current.entries.find((item) => item.id === id)
      if (!entry) return { ok: false, code: 'memoryNotFound', message: `memory entry ${id} was not found` }
      const archive = this.readArchive()
      this.writeEntries(current.entries.filter((item) => item.id !== id))
      try {
        this.writeArchive([...archive.filter((item) => item.id !== id), { ...entry, updatedAt: this.now() }])
      } catch (error) {
        try { this.writeEntries(current.entries) } catch { /* Preserve the primary error. */ }
        return { ok: false, code: 'memoryWriteFailed', message: error instanceof Error ? error.message : String(error) }
      }
      return { ok: true, entry, file: this.file }
    } catch (error) {
      return { ok: false, code: 'memoryWriteFailed', message: error instanceof Error ? error.message : String(error) }
    } finally {
      lock.release()
    }
  }

  restore(id: string): MemoryMutationResult {
    const lock = new MemoryFileLock(this.file)
    const acquired = lock.acquire()
    if (!acquired.acquired) return { ok: false, code: acquired.code, message: acquired.message }
    try {
      const current = this.read()
      if (current.corrupt) return { ok: false, code: 'memoryCorrupt', message: current.corruptReason ?? 'memory file is corrupt' }
      if (current.entries.some((item) => item.id === id)) {
        return { ok: false, code: 'memoryConflict', message: `memory entry ${id} already exists` }
      }
      const archive = this.readArchive()
      const entry = archive.find((item) => item.id === id)
      if (!entry) return { ok: false, code: 'memoryNotFound', message: `deleted memory entry ${id} was not found` }
      this.writeEntries([...current.entries, { ...entry, updatedAt: this.now() }])
      try {
        this.writeArchive(archive.filter((item) => item.id !== id))
      } catch (error) {
        try { this.writeEntries(current.entries) } catch { /* Preserve the primary error. */ }
        return { ok: false, code: 'memoryWriteFailed', message: error instanceof Error ? error.message : String(error) }
      }
      return { ok: true, entry, file: this.file }
    } catch (error) {
      return { ok: false, code: 'memoryWriteFailed', message: error instanceof Error ? error.message : String(error) }
    } finally {
      lock.release()
    }
  }

  private validateContent(title: string, body: string): { ok: false; code: string; message: string } | undefined {
    if (!body) return { ok: false, code: 'memoryEmpty', message: 'memory entry body must not be empty' }
    if (body.length > MAX_ENTRY_CHARS) {
      return { ok: false, code: 'memoryEntryTooLong', message: `memory entry is ${body.length} characters; the limit is ${MAX_ENTRY_CHARS}` }
    }
    if (containsCredential(body) || containsCredential(title)) {
      return { ok: false, code: 'memorySecretRejected', message: 'memory entry looks like it contains a credential and was refused' }
    }
    return undefined
  }

  private writeEntries(entries: readonly MemoryEntry[]): void {
    ensurePrivateDirectory(join(this.file, '..'))
    this.writeFile(this.file, serializeEntries(entries))
    restrictToOwner(this.file)
  }

  private readArchive(): MemoryEntry[] {
    const raw = readPrivateFile(this.archive)
    if (!raw) return []
    try {
      const parsed = JSON.parse(raw)
      return Array.isArray(parsed) ? parsed.filter((entry) => entry && typeof entry.id === 'string') : []
    } catch {
      try { writePrivateFile(backupPath(this.archive), raw) } catch { /* Keep the archive untouched. */ }
      return []
    }
  }

  private writeArchive(entries: readonly MemoryEntry[]): void {
    writeTextAtomic(this.archive, JSON.stringify(entries, null, 2) + '\n')
    restrictToOwner(this.archive)
  }

  private backup(): void {
    try {
      const raw = readPrivateFile(this.file)
      if (raw === undefined) return
      writePrivateFile(backupPath(this.file), raw)
    } catch {
      // A failing backup must not destroy the original file.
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
  const read = memory.read()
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
