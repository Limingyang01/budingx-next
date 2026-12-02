import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { test } from 'node:test'
import { acquireLiveRunLock } from '../../../scripts/team/support/live-news-lock.mjs'

const helper = new URL('../../../scripts/team/support/live-news-lock.mjs', import.meta.url).href

const legacyProgram = `
import { once } from 'node:events'
import { writeFileSync } from 'node:fs'
const [path, runId, scenario] = process.argv.slice(1)
writeFileSync(path, JSON.stringify({ runId, pid: process.pid }), { flag: 'wx' })
if (scenario === 'interrupted-recovery') {
  writeFileSync(path + '.recovering', JSON.stringify({ runId, pid: process.pid }), { flag: 'wx' })
}
process.stdin.resume()
console.log('held')
await once(process.stdin, 'data')
`

const contenderProgram = `
import { once } from 'node:events'
import { acquireLiveRunLock } from ${JSON.stringify(helper)}
const [path, runId] = process.argv.slice(1)
process.stdin.resume()
console.log('ready')
await once(process.stdin, 'data')
try {
  const release = acquireLiveRunLock(path, runId)
  console.log('held')
  await once(process.stdin, 'data')
  release()
} catch (error) {
  if (error.code !== 'LIVE_RUN_LOCKED') throw error
  console.log('busy')
} finally {
  process.stdin.pause()
}
`

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'budingx-live-news-lock-'))
  const path = join(root, 'live-run.lock')
  const children = []
  t.after(async () => {
    for (const { child } of children) {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
    }
    await Promise.allSettled(children.map(({ closed }) => closed))
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  })
  function start(program, runId, ...args) {
    const child = spawn(process.execPath, ['--input-type=module', '-e', program, path, runId, ...args], { windowsHide: true })
    const closed = once(child, 'close')
    const output = createInterface({ input: child.stdout })
    children.push({ child, closed })
    let stderr = ''
    child.stderr.setEncoding('utf8').on('data', (data) => { stderr += data })
    const nextLine = () => Promise.race([
      once(output, 'line'),
      closed.then(([code, signal]) => { throw new Error(`Fixture ended (${code ?? signal}): ${stderr}`) })
    ])
    return {
      child, closed, nextLine, first: nextLine(),
      async crash() {
        assert.equal(child.kill('SIGKILL'), true)
        const [code, signal] = await closed
        assert.ok(code !== 0 || signal, 'fixture owner should exit without running cleanup')
      }
    }
  }
  return { root, path, start }
}

test('live news gate preserves a live legacy owner and recovers when its process actually crashes', { timeout: 10_000 }, async (t) => {
  const { path, start } = fixture(t)
  const owner = start(legacyProgram, 'legacy')
  assert.deepEqual(await owner.first, ['held'])
  const before = readFileSync(path, 'utf8')
  assert.throws(() => acquireLiveRunLock(path, 'news-waiting'), { code: 'LIVE_RUN_LOCKED' })
  assert.equal(readFileSync(path, 'utf8'), before)
  await owner.crash()
  const release = acquireLiveRunLock(path, 'news-recovered')
  try {
    const result = JSON.parse(readFileSync(path, 'utf8'))
    assert.equal(result.pid, process.pid)
    assert.equal(result.runId, 'news-recovered')
  } finally {
    release()
  }
})

test('only one simultaneous start can take a crashed run owner', { timeout: 10_000 }, async (t) => {
  const { path, root, start } = fixture(t)
  const stale = start(legacyProgram, 'crashed')
  assert.deepEqual(await stale.first, ['held'])
  await stale.crash()

  const runIds = ['news-first', 'news-second']
  const children = runIds.map((id) => start(contenderProgram, id))
  assert.deepEqual(await Promise.all(children.map(({ first }) => first)), [['ready'], ['ready']])
  const resultLines = children.map(({ nextLine }) => nextLine())
  for (const { child } of children) child.stdin.write('start\n')
  const statuses = (await Promise.all(resultLines)).map(([status]) => status)
  assert.deepEqual([...statuses].sort(), ['busy', 'held'])
  const winner = statuses.indexOf('held')
  assert.equal(JSON.parse(readFileSync(path, 'utf8')).runId, runIds[winner])
  children[winner].child.stdin.write('release\n')
  assert.deepEqual((await Promise.all(children.map(({ closed }) => closed))).map(([code]) => code), [0, 0])
  assert.deepEqual(readdirSync(root), [])
})

test('a crashed recovery claimant leaves the gate recoverable', { timeout: 10_000 }, async (t) => {
  const { path, root, start } = fixture(t)
  const stale = start(legacyProgram, 'crashed-recovery', 'interrupted-recovery')
  assert.deepEqual(await stale.first, ['held'])
  await stale.crash()
  acquireLiveRunLock(path, 'news-recovered')()
  assert.deepEqual(readdirSync(root), [])
})

test('an abruptly terminated current owner leaves a recoverable lock', { timeout: 10_000 }, async (t) => {
  const { path, root, start } = fixture(t)
  const child = start(contenderProgram, 'news-current')
  assert.deepEqual(await child.first, ['ready'])
  const held = child.nextLine()
  child.child.stdin.write('start\n')
  assert.deepEqual(await held, ['held'])
  assert.ok(JSON.parse(readFileSync(path, 'utf8')).token)
  await child.crash()
  acquireLiveRunLock(path, 'news-recovered')()
  assert.deepEqual(readdirSync(root), [])
})

test('releasing an earlier handle again does not remove the new owner', (t) => {
  const { path } = fixture(t)
  const release = acquireLiveRunLock(path, 'news-first')
  release()
  const releaseNext = acquireLiveRunLock(path, 'news-second')
  try {
    release()
    assert.equal(JSON.parse(readFileSync(path, 'utf8')).runId, 'news-second')
  } finally {
    releaseNext()
  }
})

test('an unreadable legacy run owner is kept for inspection', (t) => {
  const { path } = fixture(t)
  writeFileSync(path, '{')
  assert.throws(() => acquireLiveRunLock(path, 'news-waiting'), { code: 'LIVE_RUN_LOCKED' })
  assert.equal(readFileSync(path, 'utf8'), '{')
})
