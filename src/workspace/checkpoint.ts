// Session checkpoint store and undo (SP003 design §3.6, AC CP-05/CP-06).
// The store keeps, for every write, the previous content and the
// fingerprint of what we believe is now on disk. Undo only rolls back a
// change when the disk still matches our change: the moment a foreign
// edit is detected, automatic undo stops and the user's work is kept.
import { existsSync, readFileSync, rmSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { diffLines, type DiffHunk } from './diff.js'
import type { Workspace } from './paths.js'
import { contentFingerprint, writeWorkspaceFile } from './write.js'

export type ChangeRecord = {
  id: string
  path: string
  operation: 'create' | 'update'
  /** Previous content; undefined for a created file. */
  before?: string
  after: string
  diff: DiffHunk[]
  /** Fingerprint of the content this change put on disk. */
  fingerprintAfter: string
  turnId?: string
  at: string
  undone: boolean
}

export type UndoOutcome = {
  undone: boolean
  paths: string[]
  /** Why automatic undo stopped (foreign change detected, nothing to do). */
  reason?: string
}

export type CheckpointStore = {
  record(input: {
    path: string
    operation: 'create' | 'update'
    before?: string
    after: string
    diff: DiffHunk[]
    fingerprintAfter: string
    turnId?: string
  }, write?: () => void): ChangeRecord
  /** Records still eligible for undo, newest last. */
  open(): ChangeRecord[]
  /** All records in order, for the /diff dialog and change_set events. */
  changes(): ChangeRecord[]
  undoPath(workspace: Workspace, path: string): UndoOutcome
  undoTurn(workspace: Workspace, turnId?: string): UndoOutcome
  prepareRewind(workspace: Workspace, turnIds: ReadonlySet<string>): () => UndoOutcome
  clear(): void
}

export function createCheckpointStore(options: {
  records?: ChangeRecord[]
  missing?: ReadonlyMap<string, number>
  save?: (entry: ChangeRecord) => void
  retire?: (entry: ChangeRecord) => void
  allow?: (path: string) => boolean
} = {}): CheckpointStore {
  const records = options.records ?? []

  function record(input: Parameters<CheckpointStore['record']>[0], write?: () => void): ChangeRecord {
    const entry: ChangeRecord = {
      id: randomUUID(),
      path: input.path,
      operation: input.operation,
      ...(input.before !== undefined ? { before: input.before } : {}),
      after: input.after,
      diff: input.diff,
      fingerprintAfter: input.fingerprintAfter,
      ...(input.turnId ? { turnId: input.turnId } : {}),
      at: new Date().toISOString(),
      undone: false
    }
    options.save?.(entry)
    write?.()
    records.push(entry)
    return entry
  }

  function open(): ChangeRecord[] {
    return records.filter((entry) => !entry.undone)
  }

  function crossesGap(entry: ChangeRecord | undefined) {
    if (!options.missing?.size) return false
    if (!entry || entry.turnId && options.missing.has(entry.turnId)) return true
    const index = records.indexOf(entry)
    return [...options.missing.values()].some(boundary => boundary > index)
  }

  function undoOne(workspace: Workspace, entry: ChangeRecord): UndoOutcome {
    if (options.allow && !options.allow(entry.path))
      return { undone: false, paths: [], reason: 'File undo denied by current policy or session lock' }
    let resolved
    try {
      resolved = workspace.resolve(entry.path)
    } catch (error) {
      return { undone: false, paths: [], reason: error instanceof Error ? error.message : 'path unreadable' }
    }
    if (resolved.relative !== entry.path) {
      return { undone: false, paths: [], reason: `File path changed: ${entry.path}; automatic undo stopped` }
    }
    if (resolved.isDirectory) {
      return { undone: false, paths: [], reason: `Path is now a directory: ${entry.path}; automatic undo stopped` }
    }
    if (entry.operation === 'create') {
      if (!resolved.existed) {
        // Already removed: count the create as rolled back by the user.
        entry.undone = true
        return { undone: true, paths: [entry.path] }
      }
      const current = contentFingerprint(readFileSync(resolved.real))
      if (current !== entry.fingerprintAfter) {
        return {
          undone: false,
          paths: [],
          reason: `${entry.path} was changed after we created it; automatic undo stopped to keep those changes`
        }
      }
      rmSync(resolved.real)
      entry.undone = true
      return { undone: true, paths: [entry.path] }
    }
    if (!resolved.existed) {
      return {
        undone: false,
        paths: [],
        reason: `${entry.path} no longer exists; automatic undo stopped`
      }
    }
    const current = contentFingerprint(readFileSync(resolved.real))
    if (current !== entry.fingerprintAfter) {
      return {
        undone: false,
        paths: [],
        reason: `${entry.path} was changed after our edit; automatic undo stopped to keep those changes`
      }
    }
    writeWorkspaceFile(workspace, {
      path: entry.path,
      content: entry.before ?? '',
      expectedFingerprint: current,
      expectedPath: resolved.real,
      normalizeLineEndings: false
    })
    entry.undone = true
    return { undone: true, paths: [entry.path] }
  }

  function undoSet(workspace: Workspace, selected: ChangeRecord[]): UndoOutcome {
    const undonePaths: string[] = []
    // Walk backwards so chained edits to one file restore in order.
    for (const entry of [...selected].reverse()) {
      let outcome: UndoOutcome
      try {
        outcome = undoOne(workspace, entry)
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error)
        return { undone: undonePaths.length > 0, paths: undonePaths, reason }
      }
      if (!outcome.undone) {
        return { undone: undonePaths.length > 0, paths: undonePaths, reason: outcome.reason }
      }
      undonePaths.push(...outcome.paths)
      try {
        options.retire?.(entry)
      } catch {
        return { undone: true, paths: undonePaths, reason: 'File restored, but undo state could not be saved' }
      }
    }
    return { undone: selected.length > 0, paths: undonePaths }
  }

  return {
    record,
    open,
    changes: () => [...records],
    prepareRewind(workspace, turnIds) {
      if ([...turnIds].some(id => options.missing?.has(id))) throw new Error('checkpoint')
      const selected = open().filter(entry => entry.turnId && turnIds.has(entry.turnId))
      const expected = new Map<string, string | undefined>()
      for (const entry of [...selected].reverse()) {
        if (options.allow && !options.allow(entry.path)) throw new Error('permission')
        const resolved = workspace.resolve(entry.path)
        if (resolved.relative !== entry.path || resolved.isDirectory) throw new Error('conflict')
        const current = expected.has(entry.path) ? expected.get(entry.path)
          : resolved.existed ? contentFingerprint(readFileSync(resolved.real)) : undefined
        if (current !== entry.fingerprintAfter && !(entry.operation === 'create' && current === undefined))
          throw new Error('conflict')
        expected.set(entry.path, entry.before === undefined ? undefined : contentFingerprint(entry.before))
      }
      return () => undoSet(workspace, selected)
    },
    undoPath(workspace, path) {
      const target = open().filter((entry) => entry.path === workspace.resolve(path).relative)
      const newest = target.at(-1)
      if (crossesGap(newest)) return { undone: false, paths: [], reason: 'Incomplete file checkpoints' }
      if (!newest) return { undone: false, paths: [], reason: `no session change to undo for ${path}` }
      return undoSet(workspace, [newest])
    },
    undoTurn(workspace, turnId) {
      const pending = open()
      const latest = pending.at(-1)
      const targetTurn = turnId ?? latest?.turnId
      if (crossesGap(turnId ? pending.findLast(entry => entry.turnId === turnId) : latest))
        return { undone: false, paths: [], reason: 'Incomplete file checkpoints for this turn' }
      const selected = targetTurn
        ? pending.filter((entry) => entry.turnId === targetTurn)
        : latest ? [latest] : []
      if (selected.length === 0)
        return { undone: false, paths: [], reason: 'no session changes to undo' }
      return undoSet(workspace, selected)
    },
    clear() {
      records.length = 0
    }
  }
}

export type ChangeDiff = {
  path: string
  operation: 'create' | 'update' | 'delete'
  hunks: DiffHunk[]
}

/** Compute either a turn's net changes or session baselines versus disk. */
export function changeDiffs(
  workspace: Workspace,
  changes: ChangeRecord[],
  turnId?: string
): ChangeDiff[] {
  const byPath = new Map<string, { first: ChangeRecord; last: ChangeRecord }>()
  for (const record of changes) {
    if (turnId !== undefined && record.turnId !== turnId) continue
    const previous = byPath.get(record.path)
    byPath.set(record.path, { first: previous?.first ?? record, last: record })
  }

  const results: ChangeDiff[] = []
  for (const [path, { first, last }] of byPath) {
    const before = first.before
    let after: string | undefined = last.after
    if (turnId === undefined) {
      try {
        const target = workspace.resolve(path)
        after = target.existed && !target.isDirectory
          ? readFileSync(target.real, 'utf8')
          : undefined
      } catch {
        continue
      }
    }
    if (before === after) continue
    results.push({
      path,
      operation: before === undefined ? 'create' : after === undefined ? 'delete' : 'update',
      hunks: diffLines(before ?? '', after ?? '')
    })
  }
  return results
}
