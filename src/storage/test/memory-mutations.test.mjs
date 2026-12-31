import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import fs from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { ProjectMemory } from '../../tui/dist/storage/project-memory.js'
import { publish } from '../../tui/dist/storage/memory-files.js'
import { MemoryFileLock } from '../../tui/dist/storage/memory-lock.js'

function fixture(t) {
  const home = fs.mkdtempSync(join(tmpdir(), 'budingx-mutations-'))
  t.after(() => fs.rmSync(home, { recursive: true, force: true, maxRetries: 5 }))
  const projectRoot = join(home, 'workspace')
  fs.mkdirSync(projectRoot)
  const now = () => new Date(2026, 2, 1, 23, 59).toISOString()
  const options = { home, projectRoot, now, sessionId: 'testing' }
  return { options, store: new ProjectMemory(options) }
}

function saved(result) {
  assert.equal(result.ok, true, result.message)
  return result.entry
}

test('AC-17/36 lockTimeoutMs zero makes a single attempt while another process owns the lock', async t => {
  const { store, options } = fixture(t)
  const original = saved(store.write('first', 'preserved'))
  const damaged = new ProjectMemory({ ...options, lockTimeoutMs: 0 }, 'session')
  fs.mkdirSync(dirname(damaged.path), { recursive: true })
  fs.writeFileSync(damaged.path, 'invalid memory index')
  const moduleUrl = new URL('../../tui/dist/storage/memory-lock.js', import.meta.url)
  const child = spawn(process.execPath, ['--input-type=module', '-e', `
    import { MemoryFileLock } from ${JSON.stringify(moduleUrl.href)}
    const lock = new MemoryFileLock(process.argv[1])
    const other = new MemoryFileLock(process.argv[2])
    process.send({ acquired: lock.acquire().acquired && other.acquire().acquired })
    process.once('disconnect', () => {
      lock.release()
      other.release()
    })
    process.once('message', () => {
      lock.release()
      process.disconnect()
    })
  `, store.path, damaged.path], { stdio: ['ignore', 'ignore', 'inherit', 'ipc'], timeout: 15000 })
  const exited = once(child, 'exit')
  try {
    const [ready] = await Promise.race([once(child, 'message'), exited])
    assert.equal(ready?.acquired, true)
    const attempts = t.mock.method(fs, 'openSync')
    const waits = t.mock.method(Atomics, 'wait')
    syncBuiltinESMExports()
    const lockAttempts = () => attempts.mock.calls.filter(call => call.arguments[0] === store.path + '.lock' &&
      call.arguments[1] === 'wx').length
    try {
      const quick = new ProjectMemory({ ...options, lockTimeoutMs: 0 })
      assert.equal(quick.writeChoice('preference', 'blocked', {}).code, 'memoryBusy')
      assert.equal(lockAttempts(), 1)
      assert.equal(new MemoryFileLock(store.path).acquire(0).code, 'memoryBusy')
      assert.equal(lockAttempts(), 2)
      assert.equal(damaged.index().corrupt, true)
      assert.throws(() => damaged.findTitle('anything'))
      assert.equal(waits.mock.callCount(), 0)
      const limited = new ProjectMemory({ ...options, lockTimeoutMs: 45 })
      assert.equal(limited.update(original.id, 'first', 'blocked').code, 'memoryBusy')
      assert.ok(waits.mock.callCount() > 0)
      assert.ok(waits.mock.calls.reduce((sum, call) => sum + call.arguments[3], 0) <= 60)
      assert.deepEqual(store.get(original.id), original)
    } finally {
      attempts.mock.restore()
      waits.mock.restore()
      syncBuiltinESMExports()
    }
    child.send('release')
    saved(store.write('second', 'default timeout can retry'))
    saved(new ProjectMemory({ ...options, lockTimeoutMs: 0 }).write('third', 'free'))
    assert.equal(store.count(), 3)
  } finally {
    if (child.connected) child.disconnect()
    await exited
  }
})

test('AC-34 expired corrections leave the current fact intact, including automatic choices', t => {
  const { store, options } = fixture(t)
  const current = saved(store.write('style', 'use the existing rules'))
  const expected = store.findTitle('style')
  const before = fs.readFileSync(store.path)
  for (const expiresAt of [options.now(), '2020-06-01T04:00:00+04:00']) {
    const meta = { supersedes: current.id, expiresAt }
    for (const result of [
      store.update(current.id, 'style', 'bad update', { expiresAt }),
      store.write('style', 'bad replacement', meta),
      store.writeChoice('style', 'bad choice', meta, expected)
    ]) {
      assert.equal(result.ok, false)
      assert.equal(result.code, 'memoryExpired')
    }
    assert.deepEqual(fs.readFileSync(store.path), before)
    assert.deepEqual(store.get(current.id), current)
  }
  const valid = saved(store.writeChoice('style', 'valid change', {
    supersedes: current.id, expiresAt: '2030-02-01T00:00:00Z'
  }, expected))
  assert.equal(store.get(current.id), undefined)
  assert.equal(store.findTitle('style').id, valid.id)
  assert.equal(store.writeChoice('style', 'stale', {}, expected).code, 'memoryConflict')
  const historical = saved(store.write('historic', 'past data', { expiresAt: '2020-02-01' }))
  assert.equal(store.get(historical.id), undefined)
  assert.equal(store.count(), 1)
})

test('AC-14/37 historical daily operations use the selected day and the current recovery clock', t => {
  const { options } = fixture(t)
  const original = new ProjectMemory(options, 'daily')
  const note = saved(original.write('handoff', 'yesterday'))
  saved(original.remove(note.id))
  const next = { ...options, now: () => new Date(2026, 2, 2, 0, 1).toISOString() }
  const today = new ProjectMemory(next, 'daily')
  const separate = saved(today.write('handoff', 'today'))
  assert.equal(today.restore(note.id).code, 'memoryNotFound')
  const yesterday = new ProjectMemory({ ...next, date: '2026-03-01' }, 'daily')
  assert.equal(yesterday.path, original.path)
  assert.equal(saved(yesterday.restore(note.id)).body, 'yesterday')
  assert.equal(yesterday.get(note.id).updatedAt, next.now())
  saved(yesterday.remove(note.id))
  const late = new ProjectMemory({
    ...options, date: '2026-03-01', now: () => new Date(2026, 3, 5).toISOString()
  }, 'daily')
  assert.equal(late.restore(note.id).code, 'memoryExpired')
  saved(late.purge(note.id))
  assert.equal(original.restore(note.id).code, 'memoryNotFound')
  assert.deepEqual(today.get(separate.id), separate)
})

test('AC-16 daily dates require exact local calendar dates and cannot redirect other scopes', t => {
  const { options } = fixture(t)
  const daily = date => new ProjectMemory({ ...options, date }, 'daily')
  assert.match(daily('2024-02-29').path, /2024-02-29/)
  for (const value of [
    null, '', 20260301, '2026-3-01', '../2026-03-01', '2026-03-01 ', '2026-03-01T00:00:00Z',
    '2026-03-01\n', '2026-02-29', '2024-04-31', '2025-00-01', '2026-03-02'
  ]) assert.throws(() => daily(value), /date/i)
  for (const scope of ['project', 'worktree', 'repository', 'session', 'global']) {
    assert.throws(() => new ProjectMemory({ ...options, date: '2026-03-01' }, scope), /date/i)
  }
})

// Seed on-disk snapshots through the production serializer, without replaying
// 1,200 separate writes that could have collected earlier expired entries.
function seed(store, now, count, expiresAt) {
  const notes = Array.from({ length: count }, (_, i) => ({
    entry: {
      id: 'id-' + i, scope: store.scopeName, title: 'title-' + i, body: 'value-' + i,
      createdAt: now, updatedAt: now, status: 'active', expiresAt
    }
  }))
  publish(store.path, {}, notes, now)
}

function topicReads(t, store, run) {
  const topics = join(dirname(store.path), 'topics')
  const paths = []
  const original = fs.readFileSync
  const wrapped = t.mock.method(fs, 'readFileSync', (file, ...args) => {
    if (typeof file === 'string' && dirname(file) === topics) paths.push(file)
    return original(file, ...args)
  })
  syncBuiltinESMExports()
  try {
    run()
  } finally {
    wrapped.mock.restore()
    syncBuiltinESMExports()
  }
  return paths
}

test('AC-36 append and writeChoice avoid rereading 99 unrelated immutable topic bodies', t => {
  const { store, options } = fixture(t)
  seed(store, options.now(), 99)
  const reopened = new ProjectMemory(options)
  const reads = topicReads(t, reopened, () => {
    saved(reopened.writeChoice('preference', 'new value', { author: 'user' }))
  })
  assert.equal(reads.length, 0)
  const expected = reopened.findTitle('preference')
  const replaced = topicReads(t, reopened, () => {
    saved(reopened.writeChoice('preference', 'newer value', { supersedes: expected.id }, expected))
  })
  assert.equal(replaced.length, 1)
  assert.equal(store.count(), 100)
  assert.equal(store.get('id-98').body, 'value-98')
})

test('AC-36 same-size tampering and missing topics still block unrelated writes', t => {
  const { store, options } = fixture(t)
  seed(store, options.now(), 3)
  const topics = join(dirname(store.path), 'topics')
  const file = join(topics, fs.readdirSync(topics)[0])
  const before = fs.readFileSync(store.path)
  const original = fs.readFileSync(file, 'utf8')
  const stat = fs.statSync(file)
  fs.writeFileSync(file, original.replace('value-', 'other-'))
  fs.utimesSync(file, stat.atime, stat.mtime)
  assert.equal(store.write('safe', 'write').code, 'memoryCorrupt')
  assert.deepEqual(fs.readFileSync(store.path), before)
  fs.rmSync(file)
  assert.equal(store.writeChoice('safe', 'write', {}).code, 'memoryCorrupt')
  assert.deepEqual(fs.readFileSync(store.path), before)
})

test('AC-19/36 a v2 catalog without stamps verifies existing content once before reusing it', t => {
  const { options, store } = fixture(t)
  const entry = saved(store.write('existing', 'original topic'))
  const dir = dirname(store.path)
  const index = fs.readFileSync(store.path, 'utf8')
  const oldPath = join(dir, 'catalog-' + index.split(' ')[3] + '.json')
  const records = JSON.parse(fs.readFileSync(oldPath, 'utf8'))
  delete records[0].topicStamp
  const raw = JSON.stringify(records)
  const digest = text => createHash('sha256').update(text).digest('hex')
  const hash = digest(raw)
  const rows = index.slice(index.indexOf('\n') + 1)
  fs.writeFileSync(join(dir, 'catalog-' + hash + '.json'), raw)
  fs.writeFileSync(store.path, '# Memory v2 ' + hash + ' ' + digest(hash + rows) + '\n' + rows)
  const upgrade = topicReads(t, store, () => saved(store.write('next', 'second topic')))
  assert.equal(upgrade.length, 1)
  const reopened = new ProjectMemory(options)
  assert.deepEqual(reopened.get(entry.id), entry)
  const normal = topicReads(t, reopened, () => saved(reopened.write('last', 'third topic')))
  assert.equal(normal.length, 0)
})

test('AC-34/37 expired records at the physical limit release capacity on a successful write only', t => {
  const { store, options } = fixture(t)
  seed(store, options.now(), 1200, '2020-02-01')
  assert.equal(store.count(), 0)
  const before = fs.readFileSync(store.path)
  const failed = new ProjectMemory({ ...options, writeFile() { throw Error('publication failed') } })
  assert.equal(failed.write('new', 'failed').code, 'memoryWriteFailed')
  assert.deepEqual(fs.readFileSync(store.path), before)
  const topics = join(dirname(store.path), 'topics')
  assert.equal(fs.readdirSync(topics).length, 1200)
  const next = saved(store.write('new', 'active'))
  assert.equal(store.count(), 1)
  assert.equal(store.get(next.id).body, 'active')
  assert.equal(fs.readdirSync(topics).length, 1)
})

test('AC-35 real linked worktrees share repository memory, independent clones of one origin stay isolated', t => {
  const { options } = fixture(t)
  const { home, projectRoot } = options
  const env = {
    ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.toUpperCase().startsWith('GIT_'))),
    GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: join(home, 'empty-config'),
    HOME: home, USERPROFILE: home, XDG_CONFIG_HOME: home, GIT_TERMINAL_PROMPT: '0'
  }
  function git(cwd, ...args) {
    return execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', ...args], {
      cwd, env, encoding: 'utf8', windowsHide: true, timeout: 15000
    }).trim()
  }
  git(projectRoot, 'init', '-q', '-b', 'master')
  git(projectRoot, 'commit', '-qm', 'fixture', '--allow-empty')
  const main = join(home, 'primary clone')
  const clone = join(home, 'independent clone')
  const first = join(home, 'linked one')
  const second = join(home, 'linked two')
  for (const dir of [main, clone]) git(home, 'clone', '-q', '--local', projectRoot, dir)
  for (const dir of [first, second]) git(main, 'worktree', 'add', '-q', '--detach', dir, 'HEAD')
  assert.equal(git(main, 'remote', 'get-url', 'origin'), git(clone, 'remote', 'get-url', 'origin'))
  const memory = (root, scope) => new ProjectMemory({ ...options, projectRoot: root }, scope)
  const shared = saved(memory(first, 'repository').write('decision', 'shared'))
  assert.equal(memory(main, 'repository').get(shared.id).body, 'shared')
  assert.equal(memory(second, 'repository').get(shared.id).body, 'shared')
  assert.equal(memory(clone, 'repository').get(shared.id), undefined)
  const privateNote = saved(memory(first, 'worktree').write('local', 'first only'))
  for (const dir of [main, second, clone]) assert.equal(memory(dir, 'worktree').get(privateNote.id), undefined)
  const subdir = join(first, 'src')
  fs.mkdirSync(subdir)
  assert.equal(memory(subdir, 'worktree').get(privateNote.id).body, 'first only')
  git(subdir, 'init', '-q', '-b', 'master')
  assert.equal(memory(subdir, 'repository').get(shared.id), undefined)
})
