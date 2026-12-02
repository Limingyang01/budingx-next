import { randomUUID } from 'node:crypto'
import { linkSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

function locked(path, reason) {
  return Object.assign(new Error(`Live run lock ${reason}: ${path}`), { code: 'LIVE_RUN_LOCKED' })
}

function readLock(path) {
  try {
    return readFileSync(path, 'utf8')
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
    return undefined
  }
}

function assertStale(path, contents) {
  let pid
  try { pid = JSON.parse(contents)?.pid } catch { /* an incomplete legacy record has no trustworthy owner */ }
  if (!Number.isSafeInteger(pid) || pid <= 0 || pid > 2_147_483_647) throw locked(path, 'has no readable owner')
  try {
    process.kill(pid, 0)
  } catch (error) {
    if (error.code === 'ESRCH') return
  }
  throw locked(path, `is held by process ${pid}`)
}

export function acquireLiveRunLock(path, runId) {
  const token = randomUUID()
  const contents = JSON.stringify({ runId, pid: process.pid, token })
  const candidate = join(dirname(path), '.live-run-owner-' + token)
  // Publish complete owner metadata in one exclusive operation. A crash while
  // writing the candidate leaves the public lock untouched.
  writeFileSync(candidate, contents, { flag: 'wx', mode: 0o600 })
  const release = () => {
    if (readLock(path) === contents) rmSync(path, { force: true })
  }
  function publish() {
    try {
      linkSync(candidate, path)
      return true
    } catch (error) {
      if (error.code !== 'EEXIST') throw error
      return false
    }
  }

  try {
    for (;;) {
      if (publish()) return release
      const existing = readLock(path)
      if (existing === undefined) continue
      assertStale(path, existing)

      // Serialize stale removal separately. Re-read under that guard so a
      // contender cannot remove an owner that acquired since the first read.
      // If a recoverer crashes, the same protocol can recover its guard.
      const releaseRecovery = acquireLiveRunLock(path + '.recovering', runId)
      try {
        const current = readLock(path)
        if (current !== undefined) {
          assertStale(path, current)
          rmSync(path, { force: true })
        }
        if (publish()) return release
      } finally {
        releaseRecovery()
      }
    }
  } finally {
    rmSync(candidate, { force: true })
  }
}
