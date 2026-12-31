import { randomUUID } from 'node:crypto'
import { rmSync } from 'node:fs'
import { createPrivateFileExclusive, ensurePrivateDirectory, readPrivateFile } from './private-file.js'
import { dirname } from 'node:path'

export type MemoryLockResult =
  | { acquired: true }
  | { acquired: false; code: 'memoryBusy' | 'memoryLockUnknown'; message: string }

type LockRecord = { pid: number; createdAt: string; nonce: string }

function parseLock(raw: string | undefined): LockRecord | undefined {
  if (!raw) return undefined
  const [pidText, createdAt, nonce] = raw.trim().split('\n')
  const pid = Number(pidText)
  if (!Number.isSafeInteger(pid) || pid <= 0 || !createdAt || !nonce) return undefined
  if (new Date(createdAt).toISOString() !== createdAt) return undefined
  return { pid, createdAt, nonce }
}

function processIsAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException)?.code === 'EPERM'
  }
}

/** A nonce-owned O_EXCL lock for one memory file. */
export class MemoryFileLock {
  private readonly file: string
  private owned?: string

  constructor(targetFile: string) {
    this.file = `${targetFile}.lock`
  }

  acquire(): MemoryLockResult {
    ensurePrivateDirectory(dirname(this.file))
    const nonce = randomUUID()
    const content = `${process.pid}\n${new Date().toISOString()}\n${nonce}\n`
    try {
      createPrivateFileExclusive(this.file, content)
      this.owned = nonce
      return { acquired: true }
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code !== 'EEXIST') {
        return {
          acquired: false,
          code: 'memoryLockUnknown',
          message: error instanceof Error ? error.message : String(error)
        }
      }
    }

    const raw = readPrivateFile(this.file)
    const record = parseLock(raw)
    if (!record) {
      return {
        acquired: false,
        code: 'memoryLockUnknown',
        message: 'memory lock exists but its owner record is unreadable'
      }
    }
    if (processIsAlive(record.pid)) {
      return {
        acquired: false,
        code: 'memoryBusy',
        message: `memory is being updated by process ${record.pid}`
      }
    }

    // A dead owner can be taken over only when the record has not changed.
    if (readPrivateFile(this.file) !== raw) {
      return {
        acquired: false,
        code: 'memoryBusy',
        message: 'memory lock changed while recovering a stale owner'
      }
    }
    try {
      rmSync(this.file)
      createPrivateFileExclusive(this.file, content)
      this.owned = nonce
      return { acquired: true }
    } catch {
      return {
        acquired: false,
        code: 'memoryBusy',
        message: 'memory lock changed while recovering a stale owner'
      }
    }
  }

  release(): void {
    if (!this.owned) return
    const raw = readPrivateFile(this.file)
    const record = parseLock(raw)
    if (record?.nonce === this.owned) {
      try { rmSync(this.file) } catch { /* Releasing a lock must not throw. */ }
    }
    this.owned = undefined
  }
}
