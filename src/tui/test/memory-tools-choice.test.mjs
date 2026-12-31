import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, realpathSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { MemoryFileLock } from '../dist/storage/memory-lock.js'
import { ProjectMemory } from '../dist/storage/project-memory.js'
import { configureMemory } from '../dist/tui/memory-settings.js'
import * as tools from '../dist/tui/memory-tools.js'

function fixture(t) {
  assert.equal(typeof tools.runMemoryChoice, 'function', 'host needs a cancellable writeChoice entry point')
  const home = realpathSync.native(mkdtempSync(join(tmpdir(), 'budingx-choice-')))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const options = { home, projectRoot: home, sessionId: 's1' }
  const meta = { author: 'user', source: 'user-message', sessionId: 's1', turnId: 't1', tags: ['preference'] }
  const store = new ProjectMemory(options, 'project')
  const run = (body, expected, signal = new AbortController().signal) =>
    tools.runMemoryChoice(options, 'project', 'language', body,
      { ...meta, supersedes: expected?.id }, expected, signal)
  return { home, options, meta, store, run }
}

test('approved choices write project and daily notes, revalidate the exact expected version and return only IDs', async t => {
  const { options, meta, store, run } = fixture(t)
  const result = await run('English')
  const first = store.get(result.id)
  assert.deepEqual(result, { ok: true, id: first.id })
  assert.equal(first.turnId, meta.turnId)
  assert.equal(first.body, 'English')
  assert.ok(store.update(first.id, first.title, 'manual change').ok)
  const rejected = await run('stale override', first)
  assert.deepEqual(rejected, { ok: false, code: 'memoryConflict' })
  const edited = store.get(first.id)
  assert.equal(edited.body, 'manual change')
  const correction = await run('Chinese', edited)
  assert.ok(correction.ok)
  assert.equal(store.get(correction.id).supersedes, first.id)
  assert.equal(store.get(first.id), undefined)
  const daily = await tools.runMemoryChoice(options, 'daily', 'next', 'check release', meta, undefined,
    new AbortController().signal)
  assert.ok(daily.ok)
  assert.equal(new ProjectMemory(options, 'daily').get(daily.id).body, 'check release')
})

test('a disabled project or redirected workspace cannot receive a previously approved candidate', async t => {
  const { home, options, meta, run, store } = fixture(t)
  configureMemory(home, home, { autoWrite: false })
  assert.deepEqual(await run('blocked'), { ok: false, code: 'memoryDisabled' })
  configureMemory(home, home, { autoWrite: true, scopes: { project: false } })
  assert.deepEqual(await run('blocked'), { ok: false, code: 'memoryDisabled' })
  configureMemory(home, home, { scopes: { project: true } })
  const redirected = join(home, 'previous-directory')
  symlinkSync(home, redirected, process.platform === 'win32' ? 'junction' : 'dir')
  const result = await tools.runMemoryChoice({ ...options, projectRoot: redirected }, 'project',
    'language', 'redirected', meta, undefined, new AbortController().signal)
  assert.deepEqual(result, { ok: false, code: 'memoryWorkspaceChanged' })
  assert.equal(store.count(), 0)
})

test('choice cancellation and timeouts stop a blocked writer without a delayed replacement', async t => {
  const { store, run } = fixture(t)
  const first = store.write('language', 'English').entry
  const cancelled = { ok: false, code: 'memoryCancelled' }
  assert.deepEqual(await run('already cancelled', first, AbortSignal.abort()), cancelled)
  const lock = new MemoryFileLock(store.path)
  assert.ok(lock.acquire().acquired)
  try {
    const controller = new AbortController()
    const pending = run('cancelled', first, controller.signal)
    controller.abort()
    assert.deepEqual(await pending, cancelled)
    const timeout = await run('timed out', first, AbortSignal.timeout(300))
    assert.deepEqual(timeout, { ok: false, code: 'memoryTimeout' })
  } finally {
    lock.release()
  }
  const retried = await run('retry', first)
  assert.ok(retried.ok)
  assert.equal(store.get(retried.id).body, 'retry')
  assert.equal(store.count(), 1)
})
