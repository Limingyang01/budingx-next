import { join } from 'node:path'
import type { ChangeRecordSummary } from '../core/events.js'
import { createCheckpointStore, type ChangeRecord } from '../workspace/checkpoint.js'
import { diffLines } from '../workspace/diff.js'
import { contentFingerprint } from '../workspace/write.js'
import { writeJsonAtomic } from './atomic.js'
import { readPrivateFile, sessionDirectory } from './private-file.js'
import { sessionWorkspaceId } from './session-store.js'

export function sessionCheckpoints(options: {
  sessionId: string
  root: string
  home?: string
  changes?: readonly ChangeRecordSummary[]
  owned: () => boolean
  allow: (path: string) => boolean
}) {
  const { sessionId, home, allow } = options
  const workspace = sessionWorkspaceId(options.root)
  const records: ChangeRecord[] = []
  const missing = new Map<string, number>()
  const file = (id: string) => {
    if (!/^[a-f0-9-]{36}$/.test(id)) throw new Error('Invalid checkpoint ID')
    return join(sessionDirectory(sessionId, home), 'checkpoint-' + id + '.json')
  }
  function persist(entry: ChangeRecord) {
    if (!options.owned()) throw new Error('Session writer lock changed')
    const { id, path, operation, turnId, at, before, after, fingerprintAfter, undone } = entry
    writeJsonAtomic(file(id), {
      version: 1, sessionId, workspace, id, path, operation, turnId, at, before,
      fingerprintBefore: before === undefined ? null : contentFingerprint(before), after, fingerprintAfter, undone
    })
  }
  const seen = new Set<string>()
  for (const summary of options.changes ?? []) {
    if (!summary.turnId || seen.has(summary.id)) continue
    seen.add(summary.id)
    try {
      const saved = JSON.parse(readPrivateFile(file(summary.id)) ?? '')
      if (saved.version !== 1 || saved.sessionId !== sessionId || saved.workspace !== workspace ||
          saved.id !== summary.id || saved.path !== summary.path || saved.turnId !== summary.turnId ||
          saved.operation !== summary.operation || saved.at !== summary.at ||
          typeof saved.undone !== 'boolean' || typeof saved.after !== 'string' ||
          saved.fingerprintAfter !== contentFingerprint(saved.after) ||
          (saved.operation === 'create' ? saved.before !== undefined || saved.fingerprintBefore !== null :
            saved.operation !== 'update' || typeof saved.before !== 'string' || saved.fingerprintBefore !== contentFingerprint(saved.before)))
        throw new Error('Invalid checkpoint')
      records.push({ id: saved.id, path: saved.path, operation: saved.operation, turnId: saved.turnId, at: saved.at,
        before: saved.before, after: saved.after, fingerprintAfter: saved.fingerprintAfter, undone: saved.undone,
        diff: diffLines(saved.before ?? '', saved.after) })
    } catch {
      missing.set(summary.turnId, records.length)
    }
  }
  return createCheckpointStore({
    records, missing, allow: path => options.owned() && allow(path), save: persist, retire: persist
  })
}
