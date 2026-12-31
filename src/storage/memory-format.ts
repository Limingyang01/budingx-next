import type { MemoryEntry, MemoryMetadata } from './project-memory.js'

/** Maximum size of one entry body in characters. */
export const MAX_ENTRY_CHARS = 20000
/** Maximum number of entries in one memory file. */
export const MAX_ENTRIES = 200

export function active(entry: MemoryEntry, now: string): boolean {
  return entry.status === 'active' && (!entry.expiresAt || Date.parse(entry.expiresAt) > Date.parse(now))
}

export function validMetadata(meta: MemoryMetadata): boolean {
  const strings = [meta.source, meta.sessionId, meta.turnId, meta.reason, meta.supersedes, meta.expiresAt]
  if (strings.some(value => value !== undefined && (typeof value !== 'string' || !value.trim() || value.length > 512))) return false
  for (const values of [meta.tags, meta.references]) {
    if (values === undefined) continue
    if (!Array.isArray(values) || values.length > 32 ||
        values.some(value => typeof value !== 'string' || !value.trim() || value.length > 512)) return false
  }
  if (meta.author !== undefined && !['user', 'agent', 'system'].includes(meta.author)) return false
  if (meta.confidence !== undefined && !(Number.isFinite(meta.confidence) && meta.confidence >= 0 && meta.confidence <= 1)) return false
  return meta.expiresAt === undefined || Number.isFinite(Date.parse(meta.expiresAt))
}

export function hasSecret(fields: MemoryMetadata): boolean {
  return Object.values(fields).flat().some(value => typeof value === 'string' && containsCredential(value))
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

function unescapeBodyLine(line: string): string {
  return ESCAPED_BODY_LINE.test(line) || ESCAPED_META_LINE.test(line) ? line.slice(1) : line
}

export function parseEntries(raw: string): { entries: MemoryEntry[]; corrupt: boolean; corruptReason?: string } {
  const lines = raw.split(/\r?\n/)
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

// A complete per-topic word list can rule out misses without opening a file.
// Dense text, punctuation queries and mixed scripts fall back to file scanning.
export function keywords(body: string): string[] | undefined {
  const words = new Set<string>()
  let size = 0
  for (const [word] of body.toLowerCase().matchAll(/[\p{L}\p{N}_]+/gu)) {
    if (words.has(word)) continue
    size += word.length + 1
    if (size > 1024) return undefined
    words.add(word)
  }
  return [...words]
}
