import { createHash } from 'node:crypto'
import { lstatSync, readdirSync, rmSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { estimateText } from '../core/context-budget.js'
import { backupPath } from './paths.js'
import {
  active, containsCredential, hasSecret, keywords, MAX_ENTRY_CHARS, MAX_ENTRIES, parseEntries, validMetadata
} from './memory-format.js'
import type { MemoryEntry, MemoryScope, MemoryRead } from './project-memory.js'
import { checkDirectory, exclusive, publishIndex, readBounded, secureDirectory, syncDirectory } from './memory-io.js'
import { MemoryFileLock } from './memory-lock.js'

// MEMORY.md is the only commit point. All files it references are immutable.
// The catalog holds the full list of previews, keyword sets and recovery
// records, even when only a small subset fits into the startup snapshot.
export type StoredNote = {
  entry: MemoryEntry
  topic?: string
  topicStamp?: string
  previousHash?: string
  words?: string[]
  deletedAt?: string
}

type State = { raw?: string; archive?: string; catalog?: string; recoveredPurge?: string }
const maxLegacy = 16 * 1024 * 1024
const maxCatalog = 8 * 1024 * 1024
const maxTopic = 96 * 1024
export const maxIndex = 25000
const maxRecords = 1200
const digestPattern = /^[0-9a-f]{64}$/
const header = /^# Memory v2 ([0-9a-f]{64}) ([0-9a-f]{64})$/

function digest(raw: string): string {
  return createHash('sha256').update(raw).digest('hex')
}

function verify(condition: unknown): asserts condition {
  if (!condition) throw new Error('memory integrity check failed')
}

function backup(file: string, raw: string): void {
  if (containsCredential(raw)) return
  const target = backupPath(file)
  const previous = readBounded(target, maxLegacy)
  if (previous === raw) return
  if (previous !== undefined) {
    const retained = target + '.' + digest(previous)
    if (readBounded(retained, maxLegacy) === undefined) exclusive(retained, previous)
    rmSync(target)
  }
  exclusive(target, raw)
}

function verifyEntry(entry: MemoryEntry, scope: MemoryScope): void {
  verify(entry && typeof entry.id === 'string' && entry.id.trim() && entry.id.length <= 256)
  verify(entry.scope === scope && typeof entry.title === 'string' && entry.title.length <= 512)
  verify(typeof entry.body === 'string' && entry.body.trim() && entry.body.length <= MAX_ENTRY_CHARS)
  verify(Number.isFinite(Date.parse(entry.createdAt)) &&
    (entry.updatedAt === undefined || Number.isFinite(Date.parse(entry.updatedAt))))
  verify(validMetadata(entry) && !hasSecret(entry))
}

function excerpt(entry: MemoryEntry): MemoryEntry {
  const body = Array.from(entry.body.replace(/\s+/g, ' ')).slice(0, 160).join('')
  return { ...entry, body }
}

function rows(entries: MemoryEntry[], now: string): string {
  const recent = entries.filter(entry => active(entry, now)).reverse()
  recent.sort((a, b) => Date.parse(b.updatedAt ?? b.createdAt) - Date.parse(a.updatedAt ?? a.createdAt))
  let result = ''
  let tokens = 2048
  let bytes = maxIndex - 160
  for (const entry of recent.slice(0, MAX_ENTRIES)) {
    const line = '- ' + JSON.stringify(excerpt(entry)) + '\n'
    const cost = estimateText(line)
    const size = Buffer.byteLength(line)
    if (cost > tokens || size > bytes) continue
    tokens -= cost
    bytes -= size
    result += line
  }
  return result
}

function previews(text: string, scope: MemoryScope): MemoryEntry[] {
  const entries = text.trimEnd().split('\n').filter(Boolean).map(line => {
    verify(line.startsWith('- '))
    const entry: MemoryEntry = JSON.parse(line.slice(2))
    verifyEntry(entry, scope)
    verify(entry.status === 'active' && entry.body.length <= 320)
    return entry
  })
  verify(entries.length <= MAX_ENTRIES && estimateText(text) <= 2048)
  return entries
}

function parseIndex(input: string, scope: MemoryScope): { catalog?: string; entries: MemoryEntry[] } {
  const raw = input.replace(/^\uFEFF/, '')
  const split = raw.indexOf('\n')
  const version = header.exec(raw.slice(0, split))
  if (version) {
    const [, catalog, checksum] = version
    const text = raw.slice(split + 1)
    verify(Buffer.byteLength(raw) <= maxIndex && digest(catalog + text) === checksum)
    return { catalog, entries: previews(text, scope) }
  }
  verify(!raw.startsWith('# Memory v') && !raw.includes('\0'))
  verify(/^(?:# Memory\s*)?(?:##\s|$)/.test(raw.trimStart()))
  for (const match of raw.matchAll(/^-\s+scope:\s*(.+)$/gm)) verify(match[1].trim() === scope)
  const legacy = parseEntries(raw)
  verify(!legacy.corrupt && legacy.entries.length <= MAX_ENTRIES)
  verify(!raw.trim() || raw.trim() === '# Memory' || legacy.entries.length)
  verify(new Set(legacy.entries.map(entry => entry.id)).size === legacy.entries.length)
  for (const entry of legacy.entries) {
    verifyEntry(entry, scope)
    entry.status = 'active'
  }
  return { entries: legacy.entries }
}

function readMain(
  file: string, scope: MemoryScope, writing: boolean, lockTimeoutMs?: number
): State & { entries: MemoryEntry[] } {
  checkDirectory(dirname(file))
  const raw = readBounded(file, maxLegacy)
  try {
    if (raw === undefined) {
      // An absent commit point is only empty for a fresh store. Never collect
      // existing generations after a user or a failed restore lost MEMORY.md.
      const dir = dirname(file)
      if (lstatSync(dir, { throwIfNoEntry: false }) &&
          readdirSync(dir).some(name => /^catalog-[0-9a-f]{64}\.json$/.test(name))) {
        const pending = readBounded(file + '.pending', 256)
        if (readBounded(file, maxLegacy) !== undefined) return readMain(file, scope, writing, lockTimeoutMs)
        verify(pending?.endsWith('\ninitial'))
      }
      return { raw, entries: [], catalog: undefined }
    }
    verify(raw.length > 0)
    return { raw, ...parseIndex(raw, scope) }
  } catch (error) {
    // A reader must not recreate a backup after a concurrent purge.
    const lock = writing ? undefined : new MemoryFileLock(file)
    if (!lock || lock.acquire(lockTimeoutMs).acquired) {
      try {
        if (raw && readBounded(file, maxLegacy) === raw) backup(file, raw)
      } finally {
        lock?.release()
      }
    }
    throw error
  }
}

export function readIndex(file: string, scope: MemoryScope, now: string, lockTimeoutMs?: number): MemoryRead {
  try {
    const { entries, catalog } = readMain(file, scope, false, lockTimeoutMs)
    const snapshot = catalog ? entries : previews(rows(entries, now), scope)
    return { entries: snapshot.filter(entry => active(entry, now)), corrupt: false }
  } catch {
    return { entries: [], corrupt: true, corruptReason: 'memory index failed integrity checks' }
  }
}

function topicPath(file: string, hash: string): string {
  verify(digestPattern.test(hash))
  return join(dirname(file), 'topics', hash + '.md')
}

function catalogPath(file: string, hash: string): string {
  verify(digestPattern.test(hash))
  return join(dirname(file), 'catalog-' + hash + '.json')
}

// Immutable topic names are content hashes. Keep the last verified file
// identity in the checksummed catalog so even a fresh process can avoid
// reopening unchanged bodies. A replacement or metadata change requires
// verification, including edits that preserve the byte count and mtime.
function topicStamp(path: string): string {
  const stat = lstatSync(path, { bigint: true })
  verify(stat.isFile() && stat.nlink === 1n && stat.size <= maxTopic)
  return [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(':')
}

function verifyTopics(file: string, notes: StoredNote[]): void {
  for (const note of notes) {
    verify(note.topic)
    const stamp = topicStamp(topicPath(file, note.topic))
    if (note.topicStamp === stamp) continue
    // Older v2 catalogs acquire stamps on their first successful mutation.
    readTopic(file, note)
    note.topicStamp = stamp
  }
}

export function readTopic(file: string, note: StoredNote): MemoryEntry {
  if (!note.topic) return note.entry
  const raw = readBounded(topicPath(file, note.topic), maxTopic)
  verify(raw && digest(raw) === note.topic)
  const prefix = '## ' + note.entry.id + ' · ' + note.entry.title + '\n\n'
  verify(raw.startsWith(prefix))
  const body = raw.slice(prefix.length).trim()
  verify(body && body.length <= MAX_ENTRY_CHARS && !containsCredential(body))
  return { ...note.entry, body }
}

function readCatalog(file: string, hash: string, scope: MemoryScope): StoredNote[] {
  const text = readBounded(catalogPath(file, hash), maxCatalog)
  verify(text && digest(text) === hash)
  const notes: StoredNote[] = JSON.parse(text)
  verify(Array.isArray(notes) && notes.length <= maxRecords)
  for (const note of notes) {
    verifyEntry(note.entry, scope)
    verify(note.topic && digestPattern.test(note.topic))
    verify(['active', 'deleted', 'superseded'].includes(note.entry.status ?? ''))
    if (note.entry.status !== 'active') verify(note.deletedAt && Number.isFinite(Date.parse(note.deletedAt)))
  }
  return notes
}

function archiveNotes(raw: string, scope: MemoryScope, migratedAt: string): StoredNote[] {
  const entries: MemoryEntry[] = JSON.parse(raw.replace(/^\uFEFF/, ''))
  verify(Array.isArray(entries) && entries.length <= maxRecords)
  return entries.map(entry => {
    verifyEntry(entry, scope)
    // v1 had no retention policy. Start its recovery window on migration.
    return { entry: { ...entry, status: 'deleted' }, deletedAt: migratedAt }
  })
}

// A concurrent writer may retire an old generation while we open it. Retry
// only when the commit point changed. Never run a mutation callback twice.
export function loadSnapshot<T>(
  file: string, scope: MemoryScope, consume: (notes: StoredNote[], state: State) => T,
  mutationTime?: string, lockTimeoutMs?: number
): T {
  const writing = mutationTime !== undefined
  for (let attempt = 0; ; attempt++) {
    const { raw, entries, catalog } = readMain(file, scope, writing, lockTimeoutMs)
    try {
      checkDirectory(join(dirname(file), 'topics'))
      const state: State = { raw, catalog }
      const notes: StoredNote[] = catalog ? readCatalog(file, catalog, scope) : entries.map(entry => ({ entry }))
      if (writing) {
        const pending = file + '.pending'
        const record = readBounded(pending, 256)
        if (record !== undefined) {
          const [next, purge] = record.split('\n')
          if (catalog && catalog === next) {
            cleanRetired(file, catalogPath(file, catalog), notes, !!purge)
            state.recoveredPurge = purge
          }
          rmSync(pending)
        }
        if (catalog) {
          verifyTopics(file, notes)
        } else {
          const archive = file + '.deleted.json'
          state.archive = readBounded(archive, maxLegacy)
          if (state.archive !== undefined) {
            try {
              notes.push(...archiveNotes(state.archive, scope, mutationTime))
            } catch (error) {
              backup(archive, state.archive)
              throw error
            }
          }
        }
      }
      verify(new Set(notes.map(note => note.entry.id)).size === notes.length)
      return consume(notes, state)
    } catch (error) {
      if (writing || attempt >= 3 || readBounded(file, maxLegacy) === raw) throw error
    }
  }
}

function cleanRetired(file: string, catalog: string, notes: StoredNote[], purge: boolean): void {
  const dir = dirname(file)
  const topics = join(dir, 'topics')
  const keep = new Set(notes.map(note => note.topic + '.md'))
  for (const name of readdirSync(topics)) {
    if (/^[0-9a-f]{64}\.md$/.test(name) && !keep.has(name)) rmSync(join(topics, name))
  }
  for (const name of readdirSync(dir)) {
    const path = join(dir, name)
    if (/^catalog-[0-9a-f]{64}\.json$/.test(name) && path !== catalog) rmSync(path)
    if (purge && /^MEMORY\.md(?:\.deleted\.json)?\.bak\.[0-9a-f]{64}$/.test(name)) rmSync(path)
    if (/^MEMORY\.md(?:\.export\.json|\.deleted\.json)?\.[a-f0-9-]{36}\.tmp$/.test(name)) rmSync(path)
  }
  rmSync(file + '.export.json', { force: true })
  if (lstatSync(file + '.deleted.json', { throwIfNoEntry: false })) {
    // Only discard the superseded v1 archive if the migration backed it up.
    const archive = file + '.deleted.json'
    verify(readBounded(archive, maxLegacy) === readBounded(backupPath(archive), maxLegacy))
    rmSync(archive)
  }
  if (purge) {
    for (const path of [backupPath(file), backupPath(file + '.deleted.json')]) rmSync(path, { force: true })
  }
}

export function publish(
  file: string, state: State, notes: StoredNote[], now: string, purgeId: string | undefined,
  writer?: (path: string, content: string) => void
): void {
  const dir = dirname(file)
  const topics = join(dir, 'topics')
  secureDirectory(topics)
  verify(notes.length <= maxRecords)
  const created: string[] = []
  function stage(path: string, content: string): void {
    const existing = readBounded(path, Buffer.byteLength(content))
    if (existing === undefined) {
      exclusive(path, content)
      created.push(path)
    } else verify(existing === content)
  }

  let catalog: string
  try {
    const stored = notes.map(note => {
      if (note.topic) return note
      const entry = note.entry
      const raw = '## ' + entry.id + ' · ' + entry.title + '\n\n' + entry.body + '\n'
      const topic = digest(raw)
      const path = topicPath(file, topic)
      stage(path, raw)
      return { ...note, entry: excerpt(entry), topic, topicStamp: topicStamp(path), words: keywords(entry.body) }
    })
    const json = JSON.stringify(stored)
    verify(Buffer.byteLength(json) <= maxCatalog)
    const hash = digest(json)
    catalog = catalogPath(file, hash)
    // If the process dies after rename, the next writer finishes cleanup
    // against exactly this generation. No body or raw ID enters the journal.
    const purge = purgeId === undefined ? '' : digest(purgeId)
    stage(file + '.pending', [hash, purge, state.raw === undefined ? 'initial' : ''].join('\n'))
    stage(catalog, json)
    const text = rows(stored.map(note => note.entry), now)
    if (!state.catalog && state.raw) backup(file, state.raw)
    if (state.archive) backup(file + '.deleted.json', state.archive)
    syncDirectory(topics)
    syncDirectory(dir)
    publishIndex(file, '# Memory v2 ' + hash + ' ' + digest(hash + text) + '\n' + text, writer)
    notes = stored
  } catch (error) {
    for (const path of created) rmSync(path, { force: true })
    throw error
  }
  syncDirectory(dir)
  cleanRetired(file, catalog, notes, purgeId !== undefined)
  syncDirectory(topics)
  syncDirectory(dir)
  rmSync(file + '.pending')
}
