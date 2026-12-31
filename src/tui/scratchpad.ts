// Adapted from jayzeng/pi-memory 0.4.2, index.ts (lines 93–99, 111–114,
// 153–154, 557–662, 785–795), commit 39e6b998a2279c8fad4a2c6c64e26828c1d6023e.
// Copyright (c) 2026 Jay Zeng. MIT. Retains line-preserving edits, adds
// session ownership, private atomic writes, conflict checks and bounded views.
import { dirname, join } from 'node:path'
import { checkDirectory, readBounded } from '../storage/memory-io.js'
import { localDateStr } from '../storage/memory-scope.js'
import { writeTextAtomic } from '../storage/atomic.js'
import { containsCredential, sessionMemoryDirectory } from '../storage/project-memory.js'
import { validSessionId } from '../storage/session-store.js'
import { withMemoryLock } from './memory-settings.js'

export const scratchpadActions = ['add', 'done', 'undo', 'clear_done', 'clear_all', 'list'] as const
type ScratchpadAction = typeof scratchpadActions[number]
const itemPattern = /^- \[([ xX])\] (.+)$/
const metaPattern = /^<!-- \d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2} \[[^\]\r\n]+\] -->$/
const maxBytes = 64 * 1024

function fileFor(home: string | undefined, sessionId: string): string {
  if (!validSessionId(sessionId)) throw new Error('Invalid scratchpad session')
  return join(sessionMemoryDirectory(sessionId, home), 'SCRATCHPAD.md')
}

function read(file: string): string {
  checkDirectory(dirname(file))
  const raw = readBounded(file, maxBytes)?.replace(/^\uFEFF/, '') ?? ''
  if (containsCredential(raw)) throw new Error('memorySecretRejected')
  return raw
}

function parseScratchpad(lines: string[]) {
  const items = []
  for (const [index, line] of lines.entries()) {
    const match = line.match(itemPattern)
    if (!match) continue
    const previous = lines[index - 1] ?? ''
    const timestamp = metaPattern.test(previous) ? previous.slice(5, 24) : undefined
    items.push({ done: match[1].toLowerCase() === 'x', text: match[2], timestamp })
  }
  return items
}

function timestamp(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0')
  return localDateStr(date) + ' ' + pad(date.getHours()) + ':' + pad(date.getMinutes()) + ':' + pad(date.getSeconds())
}

function mutate(lines: string[], action: ScratchpadAction, sessionId: string, text?: string): string[] {
  if (action === 'clear_done' || action === 'clear_all') {
    const out: string[] = []
    for (const line of lines) {
      const match = line.match(itemPattern)
      if (match && (action === 'clear_all' || match[1].toLowerCase() === 'x')) {
        if (metaPattern.test(out.at(-1) ?? '')) out.pop()
      } else {
        out.push(line)
      }
    }
    return out
  }
  const needle = text?.trim()
  if (!needle || /[\r\n\0]/.test(needle) || needle.length > 1000) throw new Error('Expected one line of 1–1000 characters')
  if (containsCredential(needle)) throw new Error('memorySecretRejected')
  if (action === 'add') {
    if (!lines.length) lines.push('# Scratchpad', '')
    lines.push('<!-- ' + timestamp(new Date()) + ' [' + sessionId + '] -->', '- [ ] ' + needle)
    return lines
  }
  const done = action === 'done'
  for (const [index, line] of lines.entries()) {
    const match = line.match(itemPattern)
    if (!match || (match[1].toLowerCase() === 'x') === done) continue
    if (!match[2].toLowerCase().includes(needle.toLowerCase())) continue
    lines[index] = (done ? '- [x] ' : '- [ ] ') + match[2]
    return lines
  }
  throw new Error('Matching scratchpad item not found')
}

function linesOf(raw: string): string[] {
  return raw ? raw.replace(/\r?\n$/, '').split(/\r?\n/) : []
}

export function scratchpad(home: string | undefined, sessionId: string, action: ScratchpadAction, text?: string) {
  const file = fileFor(home, sessionId)
  if (action === 'list') return parseScratchpad(linesOf(read(file)))
  return withMemoryLock(file, () => {
    const original = read(file)
    const lines = mutate(linesOf(original), action, sessionId, text)
    const newline = original.includes('\r\n') ? '\r\n' : '\n'
    const next = lines.join(newline) + newline
    if (Buffer.byteLength(next) > maxBytes) throw new Error('Scratchpad is full')
    if (read(file) !== original) throw new Error('memoryConflict: scratchpad edited externally')
    if (next !== original) writeTextAtomic(file, next)
    return parseScratchpad(lines)
  })
}

/** Only open items enter the working set. Unreadable data cannot block a turn. */
export function scratchpadText(home: string | undefined, sessionId: string): string {
  try {
    const open = scratchpad(home, sessionId, 'list').filter(item => !item.done)
    if (!open.length) return ''
    const lines = open.slice(0, 120).map(item => '- [ ] ' + item.text)
    return lines.join('\n').slice(0, 2000)
  } catch {
    return ''
  }
}
