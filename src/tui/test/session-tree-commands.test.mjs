import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { ConfigStore } from '../dist/storage/config-store.js'
import { SessionStore, inspectWriterLock } from '../dist/storage/session-store.js'
import { runCommand } from '../dist/tui/commands.js'
import { createAgentRuntime } from '../dist/tui/runtime.js'

test('AC-25 /sessions --tree shows origins, active leaf and fork points, /fork forwards the selected id', async () => {
  const calls = []
  const sessions = {
    list: () => [],
    tree: () => [
      { sessionId: 'root', title: 'first', leafId: 'start', nodes: [{ id: 'start', role: 'assistant', forkable: true }] },
      { sessionId: 'child', title: 'second', forkedFrom: { sessionId: 'root', messageId: 'start' },
        current: true, leafId: 'finish', nodes: [
          { id: 'start', role: 'assistant', forkable: true },
          { id: 'finish', role: 'assistant', parentId: 'start', model: 'fixture', effort: 'high', forkable: true }
        ] }
    ],
    fork(...args) { calls.push(args); return { ok: true, sessionId: 'copy' } }
  }
  const context = { session: { id: 'child' }, sessions }
  const view = await runCommand('/sessions --tree', context)
  assert.match(view.message, /root.*child.*root.*start/s)
  assert.match(view.message, /finish.*fixture.*high/s)
  assert.match(view.message, /current/i)
  assert.match(view.message, /--at/)
  assert.match((await runCommand('/fork root --at start', context)).message, /copy/)
  assert.match((await runCommand('/fork --at finish', context)).message, /copy/)
  assert.deepEqual(calls, [['root', undefined, 'start'], [undefined, undefined, 'finish']])
  for (const input of ['/fork --at', '/fork root --at', '/fork --at q extra', '/fork --at --at']) {
    assert.ok((await runCommand(input, context)).error)
  }
  assert.equal(calls.length, 2)
})

test('AC-25/26 flags require token boundaries and preserve legal session ids containing double hyphens', async () => {
  const calls = []
  const context = { session: { id: 'current' }, sessions: {
    resume(id) { calls.push(id); return { ok: true } },
    fork(id) { calls.push(id); return { ok: true, sessionId: 'copy' } }
  } }
  assert.equal((await runCommand('/resume name--summary', context)).error, undefined)
  assert.ok((await runCommand('/fork source--at answer', context)).error)
  assert.deepEqual(calls, ['name--summary'])
})

test('AC-06/25 ordinary /fork after a provider failure follows live history and preserves the original session', async t => {
  const home = mkdtempSync(join(tmpdir(), 'budingx-failed-turn-fork-'))
  let round = 0
  const { session, sessions } = createAgentRuntime({
    home, cwd: home, sessionId: 'source', persistence: true,
    configStore: new ConfigStore(join(home, 'config.json')),
    getConfig: () => ({ model: 'fixture', baseUrl: 'https://fixture.invalid', apiKey: '', timeoutMs: 3000, source: 'file' }),
    approval: { request: async () => assert.fail('unexpected approval') },
    provider: { async *stream() {
      if (++round === 2) {
        yield { type: 'failed', error: { class: 'unknown', code: 'FIXTURE', message: 'fixture', retryable: false } }
        return
      }
      yield { type: 'text_delta', text: 'answer-' + round }
      yield { type: 'message_completed', finishReason: 'stop', usage: { inputTokens: 10, outputTokens: 3 } }
    } }
  })
  t.after(() => {
    session.dispose()
    rmSync(home, { recursive: true, force: true, maxRetries: 5 })
  })
  const submit = text => new Promise(resolve => {
    const off = session.on(event => {
      if (event.type !== 'turn_finalized') return
      off()
      resolve(event.outcome)
    })
    session.submit(text)
  })
  const store = new SessionStore({ home, workspaceRoot: home })
  const command = input => runCommand(input, { session, sessions })
  assert.equal(await submit('first'), 'completed')
  assert.equal(await submit('discard-this'), 'error')
  assert.equal(await submit('last'), 'completed')
  const history = structuredClone(session.history)
  assert.doesNotMatch(JSON.stringify(history), /discard-this/)
  const file = join(store.directory('source'), 'transcript.jsonl')
  const before = readFileSync(file, 'utf8')
  assert.match(before, /discard-this/)
  assert.equal((await command('/fork')).error, undefined)
  assert.notEqual(session.id, 'source')
  assert.deepEqual(session.history, history)
  assert.equal(readFileSync(file, 'utf8'), before)
  assert.deepEqual(store.restore('source').messages, history)
  assert.equal((await command('/resume source')).error, undefined)
  assert.deepEqual(session.history, history)
  assert.equal(readFileSync(file, 'utf8'), before)
  assert.equal(round, 3)
})

test('AC-06/25/26 real session switches, failed handoff and the next provider request use the selected leaf', async t => {
  const home = mkdtempSync(join(tmpdir(), 'budingx-branch-switch-'))
  const requests = []
  const runtime = createAgentRuntime({
    home, cwd: home, sessionId: 'source', persistence: true,
    configStore: new ConfigStore(join(home, 'config.json')),
    getConfig: () => ({ model: 'fixture', baseUrl: 'https://fixture.invalid', apiKey: '', timeoutMs: 3000, source: 'file' }),
    approval: { request: async () => assert.fail('unexpected approval') },
    provider: { async *stream(request) {
      requests.push(request)
      yield { type: 'text_delta', text: 'fixture response' }
      yield { type: 'message_completed', finishReason: 'stop' }
    } }
  })
  const { session, sessions } = runtime
  t.after(() => {
    session.dispose()
    rmSync(home, { recursive: true, force: true, maxRetries: 5 })
  })
  const store = new SessionStore({ home, workspaceRoot: home })
  const read = id => readFileSync(join(store.directory(id), 'transcript.jsonl'), 'utf8')
  const command = input => runCommand(input, { session, sessions })
  const turn = text => new Promise((resolve, reject) => {
    const off = session.on(event => {
      if (event.type !== 'turn_finalized') return
      off()
      if (event.outcome === 'completed') resolve()
      else reject(new Error(event.outcome))
    })
    session.submit(text)
  })
  await turn('shared-turn')
  const first = session.history.at(-1).id
  await turn('source-only')
  const original = read('source')
  assert.equal((await command('/fork --at ' + first)).error, undefined)
  const branch = session.id
  assert.notEqual(branch, 'source')
  assert.equal(session.history.at(-1).id, first)
  assert.ok((await command('/resume source --summary')).error)
  assert.equal(session.id, branch)
  assert.equal(inspectWriterLock('source', home).state, 'free')
  assert.equal(inspectWriterLock(branch, home).state, 'active')
  assert.equal(read('source'), original)
  await turn('branch-only')
  assert.doesNotMatch(JSON.stringify(requests.at(-1).messages), /source-only/)
  const before = read(branch)
  assert.equal((await command('/resume source --summary')).error, undefined)
  assert.equal(session.id, 'source')
  assert.equal(read(branch), before)
  await turn('continued')
  const messages = requests.at(-1).messages
  assert.equal(messages.filter(item => JSON.stringify(item).includes('shared-turn')).length, 1)
  const handoff = messages.find(item => JSON.stringify(item).includes('branch-only'))
  assert.equal(handoff.role, 'user')
  assert.match(JSON.stringify(handoff), /branch/)
  assert.deepEqual(store.restore('source').messages, session.history)
  assert.equal((await command('/resume ' + branch)).error, undefined)
  assert.equal(read(branch), before)
  assert.doesNotMatch(JSON.stringify(session.history), /source-only|continued/)
})

test('AC-26 /resume --summary keeps stale-lock confirmation, cancellation, warnings and explicit opt-in', async () => {
  const calls = []
  let accepted = false
  const context = {
    session: { id: 'source' }, interactive: true, confirm: async () => accepted,
    sessions: {
      list: () => [{ sessionId: 'target' }],
      inspectLock: () => ({ state: 'stale', identity: 'confirmed', pid: 123 }),
      resume(id, expected, summary) {
        calls.push([id, expected, summary])
        return { ok: true, warnings: ['fixture warning'], needsReview: [{ name: 'Write', callId: 'uncertain' }] }
      }
    }
  }
  assert.match((await runCommand('/resume target --summary', context)).message, /cancel/i)
  assert.equal(calls.length, 0)
  accepted = true
  const resumed = await runCommand('/resume target --summary', context)
  assert.match(resumed.message, /uncertain.*fixture warning/s)
  assert.ok((await runCommand('/resume target', context)).message)
  assert.deepEqual(calls, [['target', 'confirmed', true], ['target', 'confirmed', undefined]])
  assert.ok((await runCommand('/resume --summary', context)).error)
  assert.ok((await runCommand('/resume target --summary extra', context)).error)
  assert.equal(calls.length, 2)
})
