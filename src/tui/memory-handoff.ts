import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { ProjectMemory } from '../storage/project-memory.js'
import { memorySettings } from './memory-settings.js'
import type { MemoryEvent } from './memory-projection.js'

type Handoff = {
  home?: string
  projectRoot: string
  sessionId: string
  turnId: string
  reason: 'compaction' | 'exit' | 'switch'
  body?: string
  decisions: string[]
  allowUpdate: boolean
}

function persist(job: Handoff) {
  const { home, projectRoot, sessionId, turnId, reason, body } = job
  const settings = memorySettings(home, projectRoot)
  const events: MemoryEvent[] = []
  if (!settings.enabled || !settings.autoWrite) return events
  const disabled = settings.disabledScopes
  const options = { home, projectRoot, sessionId, lockTimeoutMs: 0 }
  const meta = { sessionId, turnId, author: 'system' as const, tags: ['handoff'], reason, confidence: 1 }
  if (job.decisions.length && !disabled.includes('daily') && !disabled.includes('project')) {
    const project = new ProjectMemory(options)
    const ids = job.decisions.filter(id => project.get(id))
    if (ids.length) {
      // Log references only. A later correction or purge cannot be undone by
      // an independent copy of the text in an older daily log.
      const daily = new ProjectMemory(options, 'daily')
      const text = 'Project memory IDs: ' + ids.join(', ')
      const title = 'Project decisions'
      const previous = daily.findTitle(title)
      if (previous?.body !== text) {
        const result = daily.writeChoice(title, text, { ...meta, source: 'daily-handoff' }, previous)
        events.push({ action: 'handoff', scope: 'daily', ...(result.ok ? { id: result.entry.id, reason } : { reason: result.code }) })
      }
    }
  }
  if (body && !disabled.includes('session')) {
    const session = new ProjectMemory(options, 'session')
    const title = 'Session handoff'
    const previous = session.findTitle(title)
    if (previous && (!job.allowUpdate || previous.source !== 'session-handoff' || previous.body === body)) return events
    const result = session.writeChoice(title, body, {
      ...meta, source: 'session-handoff', supersedes: previous?.id
    }, previous)
    events.push({ action: 'handoff', scope: 'session', ...(result.ok ? { id: result.entry.id, reason } : { reason: result.code }) })
  }
  return events
}

// Session disposal and switching are synchronous. Keep an absolute deadline,
// avoid background writes after disposal, and never put private data on argv.
const moduleFile = fileURLToPath(import.meta.url)
export function runHandoff(job: Handoff, timeout = 1500): MemoryEvent[] {
  const result = spawnSync(process.execPath, [moduleFile], {
    input: JSON.stringify(job), encoding: 'utf8', windowsHide: true,
    timeout, killSignal: 'SIGKILL', maxBuffer: 8192
  })
  if (result.status === 0) return JSON.parse(result.stdout)
  const timedOut = (result.error as NodeJS.ErrnoException | undefined)?.code === 'ETIMEDOUT'
  return [{ action: 'handoff', reason: timedOut ? 'timeout' : 'unavailable' }]
}

if (process.argv[1] === moduleFile) {
  const job: Handoff = JSON.parse(readFileSync(0, 'utf8'))
  process.stdout.write(JSON.stringify(persist(job)))
}
