// Snapshot invalidation and per-section clipping adapted from pi-memory 0.4.2
// index.ts (truncateText, buildMemoryContext, refreshMemorySnapshot).
// Copyright (c) 2026 Jay Zeng, MIT. See the bundled memory notices.
import { estimateText } from '../core/context-budget.js'
import type { MemorySnapshot } from '../core/memory-context.js'
import { hashKey } from '../core/prompt-cache.js'
import { containsCredential, ProjectMemory, type MemoryEntry, type MemoryScope } from '../storage/project-memory.js'
import { localDateStr } from '../storage/memory-scope.js'
import { memoryTerms } from '../storage/memory-search.js'
import { memorySettings } from './memory-settings.js'
import { scratchpadText } from './scratchpad.js'

export type MemoryOwner = {
  home?: string
  root: () => string
  sessionId: () => string
  persistence: boolean
  canRead: (tool: string) => boolean
  pendingWork?: () => string[]
}

export type MemoryEvent = {
  action: string
  scope?: string
  id?: string
  reason?: string
  count?: number
}

const begin = '<budingx_memory_context trust="untrusted">\n'
const end = '\n</budingx_memory_context>'
const maxBytes = 16384
const maxRows = 32

function truncateText(text: string, maxChars: number) {
  if (text.length <= maxChars) return text
  const marker = ' … '
  const keep = maxChars - marker.length
  const headCount = Math.ceil(keep / 2)
  const tailCount = Math.floor(keep / 2)
  return text.slice(0, headCount).replace(/[\uD800-\uDBFF]$/, '') + marker +
    text.slice(text.length - tailCount).replace(/^[\uDC00-\uDFFF]/, '')
}

// One JSON record per line. Tool content and old Markdown are untrusted data.
function encode(value: object) {
  return JSON.stringify(value).replaceAll('<', '\\u003c').replaceAll('>', '\\u003e')
}

type Section = MemoryScope | 'working'
type Row = { scope: Section; id: string; value: string; reason: string }

function row(entry: MemoryEntry, reason: string, date?: string): Row {
  return {
    scope: entry.scope, id: entry.id, reason,
    value: encode({
      scope: entry.scope, id: entry.id, date, title: truncateText(entry.title, 96),
      excerpt: truncateText(entry.body, 160), updated: entry.updatedAt ?? entry.createdAt
    })
  }
}

function ranked(entries: MemoryEntry[], terms: string[]) {
  const list = entries.map(entry => {
    const content = [entry.title, entry.body, ...(entry.tags ?? [])].join(' ').toLowerCase()
    return { entry, matches: terms.filter(term => content.includes(term)).length }
  })
  return list.sort((a, b) => b.matches - a.matches || Number(b.entry.author === 'user') - Number(a.entry.author === 'user'))
}

function pack(rows: Row[], budget: number) {
  const chosen: Row[] = []
  const perScope = new Map<Section, number>()
  let content = ''
  let workingTokens = 0
  for (const item of rows) {
    if (chosen.length === maxRows) break
    const cost = estimateText(item.value + '\n')
    const used = (perScope.get(item.scope) ?? 0) + cost
    if (used > Math.min(1024, Math.max(128, Math.floor(budget * 0.55)))) continue
    const next = content ? content + '\n' + item.value : item.value
    const wire = begin + next + end
    if (Buffer.byteLength(wire) > maxBytes || estimateText(wire) + 4 > budget) continue
    chosen.push(item)
    content = next
    perScope.set(item.scope, used)
    if (item.scope === 'working') workingTokens += cost
  }
  return { content: content ? begin + content + end : '', workingTokens, chosen }
}

export class MemoryProjection {
  private previous?: MemorySnapshot
  private revision = 0
  private changed = 'startup'
  private date?: string
  private turnId?: string
  private selection: { scope: string; id: string; reason: string }[] = []
  private timestamp?: string
  private degraded: string[] = []
  private readonly events: (MemoryEvent & { at: string })[] = []

  constructor(private readonly owner: MemoryOwner) {}

  event(event: MemoryEvent) {
    this.events.push({ ...event, at: new Date().toISOString() })
    if (this.events.length > 24) this.events.shift()
  }

  refresh(reason: string) {
    this.changed = reason
    this.previous = undefined
    this.selection = []
    this.timestamp = undefined
    if (reason === 'switch' || reason === 'clear') {
      this.events.length = 0
      this.turnId = undefined
      this.degraded = []
      this.revision = 0
    }
  }

  diagnostics() {
    const snapshot = this.previous
    return {
      version: this.revision, createdAt: this.timestamp, hash: snapshot?.hash,
      reason: snapshot?.reason ?? this.changed, tokens: snapshot?.tokens ?? 0,
      count: snapshot?.count ?? 0, truncated: snapshot?.truncated ?? false,
      entries: this.selection, degraded: this.degraded, events: this.events.slice(-10)
    }
  }

  snapshot(limit: number, turnId?: string, query = ''): MemorySnapshot | undefined {
    const { home, persistence, canRead } = this.owner
    const projectRoot = this.owner.root()
    const sessionId = this.owner.sessionId()
    const settings = memorySettings(home, projectRoot)
    const budget = Math.min(limit, settings.maxTokens)
    const enabled = settings.enabled && settings.recall && canRead('memory_read')
    if (budget < 64) {
      this.refresh(enabled ? 'budget' : 'disabled')
      return
    }
    const now = new Date()
    const day = localDateStr(now)
    const timestamp = now.toISOString()
    const yesterday = new Date(now)
    yesterday.setDate(yesterday.getDate() - 1)
    const terms = settings.mode === 'per-turn' ? memoryTerms(query) : []
    const sections: Row[][] = []
    this.degraded = []
    const tasks = this.owner.pendingWork?.().slice(0, 6) ?? []
    if (persistence && canRead('scratchpad')) {
      try {
        tasks.push(...scratchpadText(home, sessionId).split('\n').filter(Boolean).slice(0, 8))
      } catch {
        this.degraded.push('scratchpad')
      }
    }
    // Live plan and checklist take precedence over stale persisted handoffs.
    sections.push(tasks.filter(text => !containsCredential(text)).map((text, i) => ({
      scope: 'working', id: String(i), reason: 'open', value: encode({ pending: truncateText(text, 200) })
    })))
    const scopes: MemoryScope[] = ['session', 'worktree', 'project', 'repository', 'daily', 'global']
    for (const scope of enabled ? scopes : []) {
      if (settings.disabledScopes.includes(scope) || scope === 'session' && !persistence) continue
      try {
        const section: Row[] = []
        for (const date of scope === 'daily' ? [day, localDateStr(yesterday)] : [undefined]) {
          const store = new ProjectMemory({ home, projectRoot, sessionId, date, now: () => timestamp, lockTimeoutMs: 0 }, scope)
          const index = store.index()
          if (index.corrupt) {
            this.degraded.push(date ? scope + '/' + date : scope)
            continue
          }
          const entries = index.entries.filter(entry =>
            entry.source !== 'daily-handoff' && entry.source !== 'session-handoff' &&
            !containsCredential(entry.title + '\n' + entry.body))
          for (const { entry, matches } of ranked(entries, terms))
            section.push(row(entry, matches ? 'keyword' : entry.author === 'user' ? 'user' : 'recent', date))
        }
        sections.push(section)
      } catch {
        this.degraded.push(scope)
      }
    }

    // Interleave scopes, preserving their local ranking even under pressure.
    const rows: Row[] = []
    for (let i = 0; i < maxRows; i++) {
      for (const section of sections) if (section[i]) rows.push(section[i])
    }
    const { content, chosen, workingTokens } = pack(rows, budget)
    const hash = hashKey(content)
    const perTurn = settings.mode === 'per-turn' && turnId && this.turnId !== turnId
    const truncated = chosen.length < rows.length
    const unchanged = this.previous?.hash === hash && day === this.date && this.previous.truncated === truncated &&
      (this.previous.reason === 'disabled') === !enabled
    if (unchanged && !perTurn && settings.mode !== 'refresh') {
      if (turnId && turnId !== this.turnId) {
        this.turnId = turnId
        this.event({ action: 'recall', reason: enabled ? 'stable' : 'disabled', count: chosen.length })
      }
      return content ? this.previous : undefined
    }
    const reason = !enabled ? 'disabled' : this.date && day !== this.date ? 'new-day' : perTurn ? 'per-turn' :
      this.previous ? (settings.mode === 'refresh' ? 'refresh' : 'index-changed') : this.changed
    this.selection = chosen.map(({ scope, id, reason }) => ({ scope, id, reason }))
    this.date = day
    this.turnId = turnId
    this.timestamp = timestamp
    this.revision++
    this.previous = {
      content, hash, reason, count: chosen.length, entries: this.selection, truncated, version: this.revision, createdAt: timestamp,
      tokens: content ? estimateText(content) + 4 : 0, workingTokens
    }
    this.event({ action: 'recall', reason, count: chosen.length })
    return content ? this.previous : undefined
  }
}
