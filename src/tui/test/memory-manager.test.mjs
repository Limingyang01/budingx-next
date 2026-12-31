import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { createMemoryTools } from '../dist/tui/memory-tools.js'
import { ProjectMemory } from '../dist/storage/project-memory.js'
import { MemoryFileLock } from '../dist/storage/memory-lock.js'
import { localDateStr } from '../dist/storage/memory-scope.js'

function fixture(t) {
  const home = mkdtempSync(join(tmpdir(), 'budingx-manager-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const root = join(home, 'work space')
  mkdirSync(root)
  const manager = new URL('../dist/tui/memory-manager.js', import.meta.url)
  const main = 'import { runMemoryManager } from ' + JSON.stringify(manager.href) +
    '; process.exitCode = await runMemoryManager(process.argv.slice(1))'
  function invoke(...args) {
    return spawnSync(process.execPath, ['--input-type=module', '-e', main, '--', ...args], {
      cwd: root, env: { ...process.env, HOME: home, USERPROFILE: home }, encoding: 'utf8', timeout: 15000
    })
  }
  function run(...args) {
    const result = invoke(...args)
    assert.equal(result.status, 0, result.stderr)
    return JSON.parse(result.stdout)
  }
  function reject(pattern, ...args) {
    const result = invoke(...args)
    assert.match(result.stderr, pattern)
    assert.equal(result.status, 1)
  }
  const tools = createMemoryTools({ home, projectRoot: root, sessionId: () => 's1' })
  const tool = async (name, args, userApproved = false) => JSON.parse(await tools.find(t => t.name === name)
    .execute(args, { signal: new AbortController().signal, approved: true, userApproved }))
  return { home, root, run, reject, tool }
}

test('daily --date and tool date recover or purge yesterday without touching today', async t => {
  const { home, root, run, tool, reject } = fixture(t)
  const yesterday = new Date()
  yesterday.setHours(12, 0, 0, 0)
  yesterday.setDate(yesterday.getDate() - 1)
  const date = localDateStr(yesterday)
  const daily = new ProjectMemory({ home, projectRoot: root, now: () => yesterday.toISOString() }, 'daily')
  const { entry } = daily.write('yesterday', 'carry over')
  assert.ok(daily.remove(entry.id).ok)
  const today = run('write', '--scope', 'daily', '--title', 'today', '--body', 'new note')
  const scope = ['--scope', 'daily', '--date', date]
  const target = { scope: 'daily', date, id: entry.id }
  const cli = [...scope, '--id', entry.id]
  await assert.rejects(tool('memory_restore', target), /approval/)
  assert.equal((await tool('memory_restore', target, true)).entry.id, entry.id)
  assert.equal(run('read', ...cli).entry.body, 'carry over')
  assert.equal(run('list', ...scope).entries[0].id, entry.id)
  assert.equal((await tool('memory_search', { scope: 'daily', date, query: 'carry' })).entries[0].id, entry.id)
  assert.equal((await tool('memory_read', target)).entry.body, 'carry over')
  assert.equal((await tool('memory_status', { scope: 'daily', date })).daily.entries, 1)
  const snapshot = run('export', ...scope).path
  assert.ok(snapshot.includes(date))
  run('delete', ...cli, '--confirm')
  assert.equal(existsSync(snapshot), false)
  run('restore', ...cli, '--confirm')
  await tool('memory_forget', target, true)
  await tool('memory_purge', target, true)
  reject(/memoryNotFound/, 'restore', ...cli, '--confirm')
  const another = await tool('memory_write', { scope: 'daily', date, title: 'backfill', body: 'other' })
  run('purge', ...scope, '--id', another.entry.id, '--confirm')
  assert.equal(run('status', ...scope).entries, 0)
  assert.deepEqual(run('list', '--scope', 'daily').entries.map(item => item.id), [today.entry.id])
})

test('date requires an explicit daily scope and a real YYYY-MM-DD calendar day', async t => {
  const { run, reject, tool } = fixture(t)
  const date = '2024-02-29'
  await assert.rejects(tool('memory_status', { date }), /daily/)
  await assert.rejects(tool('memory_write', { scope: 'project', title: 'x', body: 'y', date }), /daily/)
  reject(/daily/, 'list', '--scope', 'project', '--date', date)
  for (const invalid of ['2025-02-29', '2026-2-28', '../outside']) {
    await assert.rejects(tool('memory_status', { scope: 'daily', date: invalid }), /date/)
    reject(/date/, 'list', '--scope', 'daily', '--date', invalid)
  }
  assert.ok(run('status', '--scope', 'daily', '--date', date).path.includes(date))
  assert.equal(run('status').entries, 0)
})

test('expired creates and updates via CLI and tools preserve the original active topic and export', async t => {
  const { run, reject, tool } = fixture(t)
  const expiresAt = '2000-01-01T12:00:00+08:00'
  const { entry } = run('write', '--title', 'original', '--body', 'still active')
  const snapshot = run('export').path
  const args = { scope: 'project', title: 'replace', body: 'expired', expiresAt }
  await assert.rejects(tool('memory_update', { ...args, id: entry.id }, true), /memoryExpired|expiresAt/)
  await assert.rejects(tool('memory_write', { ...args, supersedes: entry.id }, true), /memoryExpired|expiresAt/)
  const cli = ['--title', 'replace', '--body', 'expired', '--expires-at', expiresAt]
  reject(/memoryExpired|expiresAt/, 'update', ...cli, '--id', entry.id, '--confirm')
  reject(/memoryExpired|expiresAt/, 'write', ...cli)
  assert.equal(existsSync(snapshot), true)
  assert.equal(run('read', '--id', entry.id).entry.body, 'still active')
  const future = new Date(Date.now() + 86400000).toISOString()
  run('update', '--id', entry.id, '--title', 'original', '--body', 'valid', '--expires-at', future, '--confirm')
  assert.equal((await tool('memory_read', { scope: 'project', id: entry.id })).entry.expiresAt, future)
})

test('AC-15 project settings override individual defaults, keep data and leave scratchpad usable', async t => {
  const { home, root, run, tool, reject } = fixture(t)
  const defaults = run('config')
  assert.deepEqual(defaults, {
    enabled: true, autoWrite: true, recall: true, disabledScopes: ['global'], mode: 'stable', maxTokens: 2048
  })
  const note = { scope: 'project', title: 'npm', body: 'verified' }
  const { entry } = await tool('memory_write', note)
  run('config', '--global', '--recall', 'off', '--mode', 'per-turn', '--confirm')
  run('config', '--auto-write', 'off', '--mode', 'refresh', '--max-tokens', '512')
  const { memorySettings } = await import('../dist/tui/memory-settings.js')
  assert.equal(memorySettings(home, root).recall, false)
  assert.equal(memorySettings(home, root).mode, 'refresh')
  assert.equal(memorySettings(home, root).maxTokens, 512)
  assert.equal(memorySettings(home, home).mode, 'per-turn')
  await assert.rejects(tool('memory_write', note), /disabled/)
  await assert.rejects(tool('memory_search', { scope: 'project', query: 'npm' }), /disabled/)
  run('config', '--enabled', 'off')
  assert.equal(run('read', '--id', entry.id).entry.body, 'verified')
  await tool('scratchpad', { action: 'add', text: 'draft' })
  run('config', '--enabled', 'on', '--auto-write', 'on', '--recall', 'on', '--disable-scope', 'project')
  await assert.rejects(tool('memory_read', { scope: 'project', id: entry.id }), /disabled/)
  reject(/scope/, 'config', '--disable-scope', 'unknown')
  reject(/session/, 'list', '--scope', 'session', '--session', '../escape')
})

test('AC-14/34/37 user and Agent deletion invalidate managed exports and require confirmation', async t => {
  const { run, reject, tool } = fixture(t)
  const { entry } = run('write', '--title', 'npm', '--body', 'verified')
  const id = ['--id', entry.id]
  assert.equal(run('list').entries[0].author, 'user')
  reject(/--confirm/, 'update', ...id, '--title', 'npm', '--body', 'updated')
  run('update', ...id, '--title', 'npm', '--body', 'updated', '--confirm')
  const first = run('export').path
  assert.match(readFileSync(first, 'utf8'), /updated/)
  reject(/--confirm/, 'delete', ...id)
  run('delete', ...id, '--confirm')
  assert.equal(existsSync(first), false)
  assert.equal(run('list').entries.length, 0)
  reject(/--confirm/, 'restore', ...id)
  run('restore', ...id, '--confirm')
  const second = run('export').path
  await tool('memory_forget', { scope: 'project', id: entry.id }, true)
  assert.equal(existsSync(second), false)
  reject(/--confirm/, 'purge', ...id)
  run('purge', ...id, '--confirm')
  reject(/memoryNotFound|purged/i, 'restore', ...id, '--confirm')
})

test('management lists every active ID and both status paths report the full active count', async t => {
  const { home, root, run, tool } = fixture(t)
  const store = new ProjectMemory({ home, projectRoot: root })
  const ids = []
  for (let i = 0; i < 4; i++) {
    const result = store.write('entry ' + i, '本'.repeat(700), { reason: '据'.repeat(500) })
    assert.ok(result.ok)
    ids.push(result.entry.id)
  }
  assert.ok(store.index().entries.length < ids.length)
  const listing = run('list')
  assert.deepEqual(listing.entries.map(item => item.id).sort(), ids.sort())
  assert.doesNotMatch(JSON.stringify(listing), /本{700}/)
  assert.equal(run('status').entries, 4)
  assert.equal((await tool('memory_status', { scope: 'project' })).project.entries, 4)
  assert.ok(store.remove(ids[0]).ok)
  assert.equal((await tool('memory_status', { scope: 'project' })).project.entries, 3)
})

test('AC-13 single-ID reads skip unrelated corrupt topics and distinguish an unreadable topic from a missing ID', async t => {
  const { home, root, run, tool, reject } = fixture(t)
  const store = new ProjectMemory({ home, projectRoot: root })
  const first = store.write('a', 'kept').entry
  const other = store.write('b', 'damaged').entry
  const topics = join(dirname(store.path), 'topics')
  const bad = readdirSync(topics).find(name => readFileSync(join(topics, name), 'utf8').includes('damaged'))
  writeFileSync(join(topics, bad), 'not the original topic')
  const read = id => tool('memory_read', { scope: 'project', id })
  assert.equal((await read(first.id)).entry.body, 'kept')
  assert.equal(run('read', '--id', first.id).entry.body, 'kept')
  await assert.rejects(read(other.id), /memoryCorrupt|memoryReadFailed|integrity/i)
  reject(/memoryCorrupt|memoryReadFailed|integrity/i, 'read', '--id', other.id)
  await assert.rejects(read('absent'), /not found/i)
})

test('managed export participates in the storage writer lock, including direct storage changes', t => {
  const { home, root, run, reject } = fixture(t)
  const store = new ProjectMemory({ home, projectRoot: root })
  const { entry } = run('write', '--title', 'one', '--body', 'version1')
  const lock = new MemoryFileLock(store.path)
  assert.ok(lock.acquire().acquired)
  try {
    reject(/memoryBusy/, 'export')
  } finally {
    lock.release()
  }
  const { path } = run('export')
  assert.equal(store.purge(entry.id).ok, true)
  assert.equal(existsSync(path), false)
})

test('AC-15 malformed settings fail closed, global scope needs enablement plus a fresh approval', async t => {
  const { home, run, reject, tool } = fixture(t)
  const note = { scope: 'global', title: 'theme', body: 'blue' }
  await assert.rejects(tool('memory_write', note, true), /disabled/)
  reject(/--confirm/, 'config', '--enable-scope', 'global')
  run('config', '--enable-scope', 'global', '--confirm')
  reject(/--confirm/, 'write', '--scope', 'global', '--title', 'theme', '--body', 'blue')
  await assert.rejects(tool('memory_write', note), /approval/)
  const { entry } = await tool('memory_write', note, true)
  const target = { scope: 'global', id: entry.id }
  await assert.rejects(tool('memory_read', target), /approval/)
  assert.equal((await tool('memory_read', target, true)).entry.body, 'blue')
  writeFileSync(join(home, '.budingx', 'memory', 'settings.json'), '{bad')
  await assert.rejects(tool('memory_read', target, true), /disabled|settings/)
})
