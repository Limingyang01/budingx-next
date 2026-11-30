// SP011 团队排他锁（design §4.5）：O_EXCL 创建 + 陈旧锁接管。
// 与 SessionWriterLock 保持同一语义：活锁不静默删除，接管只针对
// 「超龄且 pid 不存活 / 来自其他 host」的锁；接管事实由调用方记事件。
import { readFileSync, statSync, unlinkSync, renameSync } from 'node:fs'
import { hostname } from 'node:os'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { createPrivateFileExclusive } from '../storage/private-file.js'
import { TeamError } from './types.js'

export const DEFAULT_LOCK_TIMEOUT_MS = 5_000
export const DEFAULT_LOCK_STALE_MS = 30_000
const DEFAULT_POLL_MS = 25

export type TeamLockOptions = {
  timeoutMs?: number
  staleMs?: number
  pollMs?: number
  now?: () => number
  hostId?: string
  isProcessAlive?: (pid: number) => boolean
}

export type TeamLockInfo = {
  token: string
  pid: number
  hostId: string
  at: number
}

export type TeamLockHandle = {
  path: string
  token: string
  tookOver: boolean
  release(): void
}

export function teamLockPath(directory: string): string {
  return join(directory, 'lock')
}

export function isProcessAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM'
  }
}

/** 读取锁文件；不存在或内容损坏时返回 undefined（损坏由超龄判定处理）。 */
export function readTeamLockInfo(path: string): TeamLockInfo | undefined {
  let text: string
  try {
    text = readFileSync(path, 'utf8')
  } catch {
    return undefined
  }
  try {
    const value = JSON.parse(text) as Partial<TeamLockInfo>
    if (typeof value.token !== 'string' || typeof value.pid !== 'number' ||
      typeof value.hostId !== 'string' || typeof value.at !== 'number') {
      return undefined
    }
    return { token: value.token, pid: value.pid, hostId: value.hostId, at: value.at }
  } catch {
    return undefined
  }
}

function lockAge(path: string, now: () => number): number {
  try {
    const stat = statSync(path)
    return now() - stat.mtimeMs
  } catch {
    return Number.POSITIVE_INFINITY
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, Math.max(1, ms)))
}

/**
 * 获取目录内的团队锁。超时抛 TEAM_BUSY；接管陈旧锁时 tookOver=true。
 * 获取后必须在 finally 中 release()。
 */
export async function acquireTeamLock(directory: string, options: TeamLockOptions = {}): Promise<TeamLockHandle> {
  const path = teamLockPath(directory)
  const timeoutMs = options.timeoutMs ?? DEFAULT_LOCK_TIMEOUT_MS
  const staleMs = options.staleMs ?? DEFAULT_LOCK_STALE_MS
  const pollMs = options.pollMs ?? DEFAULT_POLL_MS
  const now = options.now ?? Date.now
  const hostId = options.hostId ?? hostname()
  const alive = options.isProcessAlive ?? isProcessAlive
  const token = randomUUID()
  const deadline = now() + timeoutMs
  let tookOver = false
  let takeoverAttempts = 0

  for (;;) {
    try {
      createPrivateFileExclusive(path, JSON.stringify({ token, pid: process.pid, hostId, at: now() }, null, 2) + '\n')
      return {
        path,
        token,
        tookOver,
        release: () => {
          const current = readTeamLockInfo(path)
          if (current?.token !== token) return
          try {
            unlinkSync(path)
          } catch {
            // 已被接管或删除：释放是幂等的。
          }
        }
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
    }

    const info = readTeamLockInfo(path)
    const stale = info === undefined
      ? lockAge(path, now) > staleMs
      : now() - info.at > staleMs && (!alive(info.pid) || info.hostId !== hostId)
    if (stale && takeoverAttempts < 3) {
      takeoverAttempts += 1
      const parked = `${path}.stale.${token}`
      try {
        renameSync(path, parked)
        try {
          unlinkSync(parked)
        } catch {
          // 停放的陈旧锁删不掉不影响接管；下次启动不会再看到它。
        }
        tookOver = true
        continue
      } catch {
        // 持有者刚释放或另一个进程已接管：立即重试。
        continue
      }
    }

    if (now() >= deadline) {
      throw new TeamError('TEAM_BUSY', `团队锁被占用：${path}`, { path, timeoutMs })
    }
    await sleep(pollMs)
  }
}
