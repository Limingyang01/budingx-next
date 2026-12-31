import { randomUUID } from 'node:crypto'
import { rmSync } from 'node:fs'
import { exclusive, readBounded, secureDirectory } from './memory-io.js'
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
  if (!Number.isFinite(Date.parse(createdAt)) || new Date(createdAt).toISOString() !== createdAt) return undefined
  return { pid, createdAt, nonce }
}

function processIsAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException)?.code !== 'ESRCH'
  }
}

/** A nonce-owned O_EXCL lock for one memory file. */
export class MemoryFileLock {
  private readonly file: string
  private owned?: string

  constructor(targetFile: string) {
    this.file = `${targetFile}.lock`
  }

  /** A zero timeout performs one exclusive create, without waiting or taking over a stale lock. */
  acquire(timeoutMs = 1500): MemoryLockResult {
    const nonce = randomUUID()
    const content = `${process.pid}\n${new Date().toISOString()}\n${nonce}\n`
    const busy = { acquired: false, code: 'memoryBusy', message: 'memory is being updated' } as const
    const unknown = { acquired: false, code: 'memoryLockUnknown', message: 'cannot verify memory lock' } as const
    if (!Number.isFinite(timeoutMs) || timeoutMs < 0) return unknown
    try {
      secureDirectory(dirname(this.file))
      const deadline = performance.now() + timeoutMs
      const wait = new Int32Array(new SharedArrayBuffer(4))
      for (;;) {
        try {
          exclusive(this.file, content)
          this.owned = nonce
          return { acquired: true }
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'EEXIST') return unknown
          if (timeoutMs === 0) return busy
        }
        const raw = readBounded(this.file, 1024)
        const owner = parseLock(raw)
        if (raw && !owner) return unknown
        if (owner?.pid === process.pid) return busy
        if (owner && !processIsAlive(owner.pid)) this.recover(owner)
        const remaining = deadline - performance.now()
        if (remaining <= 0) return owner ? busy : unknown
        Atomics.wait(wait, 0, 0, Math.min(15, remaining))
        if (performance.now() >= deadline) return owner ? busy : unknown
      }
    } catch {
      return unknown
    }
  }

  // Two observers of a dead owner must not unlink the winner's fresh lock.
  private recover(owner: LockRecord): void {
    const guard = this.file + '.recover'
    try {
      exclusive(guard, owner.nonce)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') return
      throw error
    }
    try {
      if (parseLock(readBounded(this.file, 1024))?.nonce === owner.nonce) rmSync(this.file)
    } finally {
      rmSync(guard)
    }
  }

  release(): void {
    if (!this.owned) return
    try {
      if (parseLock(readBounded(this.file, 1024))?.nonce === this.owned) rmSync(this.file)
    } catch {
      // Never release an unverifiable owner or mask the mutation result.
    }
    this.owned = undefined
  }
}
