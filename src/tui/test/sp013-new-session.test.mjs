import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { ConfigStore } from '../dist/storage/config-store.js'
import { createProfile } from '../dist/storage/profiles.js'
import { inspectWriterLock, SessionStore, WRITER_LOCK_FILE } from '../dist/storage/session-store.js'
import { TRANSCRIPT_FILE } from '../dist/storage/session-transcript.js'
import { commandHelp, runCommand } from '../dist/tui/commands.js'
import { getDefaultRegistry } from '../dist/tui/commands/index.js'
import { reduceFrame } from '../dist/tui/render/reducer.js'
import { initialFrame } from '../dist/tui/render/types.js'
import { createAgentRuntime } from '../dist/tui/runtime.js'
import { scanStats } from '../dist/tui/diagnostics/stats.js'
import { mountTty } from './helpers/mount-tty.mjs'

const approval = { tool: 'WebFetch', capability: 'network' }

function editingProvider(steps) {
  let index = 0
  return {
    async *stream() {
      const step = steps[index++]
      if (step) {
        yield { type: 'tool_call_delta', index: 0, callId: 'call-' + index, nameDelta: step[0], argsDelta: JSON.stringify(step[1]) }
        yield { type: 'message_completed', finishReason: 'tool_calls' }
      } else {
        yield { type: 'text_delta', text: 'reply-' + index }
        yield { type: 'message_completed', finishReason: 'stop', usage: { inputTokens: 50, outputTokens: 10, cacheReadTokens: 10 } }
      }
    }
  }
}

const writeStep = (path, content) => ['Write', { file_path: path, content }]

test('AC21 new and fork never grant the previous session file undo rights; resume restores its own changes', async context => {
  const { runtime, session, cwd } = fixture(context, { mode: 'full_access', provider: editingProvider([writeStep('a.txt', 'one'), null, writeStep('b.txt', 'two')]) })
  await turn(session, 'make a')
  const first = runtime.checkpoint.open().map(change => change.id)
  assert.equal(first.length, 1)
  assert.equal(runtime.newSession().ok, true)
  const second = session.id
  assert.equal(runtime.checkpoint.undoTurn(runtime.workspace).undone, false)
  await turn(session, 'make b')
  assert.equal(runtime.sessions.fork().ok, true)
  assert.equal(runtime.checkpoint.open().length, 0)
  assert.equal(runtime.checkpoint.undoTurn(runtime.workspace).undone, false)
  assert.equal(runtime.sessions.resume('original').ok, true)
  assert.deepEqual(runtime.checkpoint.open().map(change => change.id), first)
  assert.equal(runtime.checkpoint.undoTurn(runtime.workspace).undone, true)
  assert.equal(runtime.sessions.resume(second).ok, true)
  assert.deepEqual(runtime.checkpoint.open().map(change => change.path), ['b.txt'])
  assert.equal(runtime.sessions.resume('original').ok, true)
  assert.deepEqual(runtime.checkpoint.open(), [])
  assert.equal(readFileSync(join(cwd, 'b.txt'), 'utf8'), 'two')
})

test('AC21 rewind writes an ordered boundary, preserves the prefix and does not revive removed messages', async context => {
  const { session, runtime, store } = fixture(context)
  await turn(session, 'prefix')
  await turn(session, 'dropped-secret')
  const first = session.rewindCheckpoints[0].id
  assert.equal(session.rewindTo(session.rewindCheckpoints[1].id).ok, true)
  assert.doesNotMatch(JSON.stringify(store.restore('original').messages), /dropped-secret/)
  assert.equal(runtime.sessions.resume('original').ok, true)
  await turn(session, 'replacement')
  assert.equal(runtime.sessions.fork().ok, true)
  assert.doesNotMatch(JSON.stringify(session.history), /dropped-secret/)
  assert.equal(runtime.sessions.resume('original').ok, true)
  assert.equal(session.rewindTo(first).ok, true)
  assert.deepEqual(store.restore('original').messages, [])
  assert.doesNotMatch(JSON.stringify(store.searchIndex().filter(row => row.sessionId === 'original')), /dropped-secret|prefix|replacement/)
})

test('AC21 restored rewind binds all edits to actual turns and skips text-only turns and manual undo', async context => {
  const { runtime, session, cwd, home, config, store } = fixture(context, { mode: 'full_access', provider: editingProvider([
    writeStep('note.txt', 'base'), null, null, writeStep('note.txt', 'edited'), writeStep('extra.txt', 'new'), writeStep('note.txt', 'last'), null, null
  ]) })
  for (const prompt of ['base','text only','edit','tail']) await turn(session, prompt)
  assert.equal(runtime.checkpoint.undoPath(runtime.workspace, 'extra.txt').undone, true)
  session.dispose()
  const second = createAgentRuntime({ home, cwd, configStore: new ConfigStore(join(home, 'config.json')), getConfig: () => config, persistence: true, mode: 'full_access', provider: editingProvider([]) })
  context.after(() => second.session.dispose())
  assert.equal(second.sessions.resume('original').ok, true)
  const restored = second.session
  const tail = restored.rewindTo(restored.rewindCheckpoints.at(-1).id)
  assert.equal(tail.ok, true)
  assert.equal(readFileSync(join(cwd, 'note.txt'), 'utf8'), 'last')
  const result = restored.rewindTo(restored.rewindCheckpoints[1].id)
  assert.equal(result.ok, true)
  assert.deepEqual(result.paths, ['note.txt'])
  assert.equal(readFileSync(join(cwd, 'note.txt'), 'utf8'), 'base')
  assert.equal(second.checkpoint.open().length, 1)
  assert.doesNotMatch(JSON.stringify(store.restore('original').messages), /tail|text only|edited/)
})

test('AC21 rewind stops before changing any file on foreign edits, invalid targets or denied writes', async context => {
  const { session, runtime, cwd, store } = fixture(context, { mode: 'full_access', provider: editingProvider([writeStep('first', 'one'), writeStep('second', 'two')]) })
  await turn(session, 'write two')
  assert.equal(session.rewindTo(session.history.at(-1).id).ok, false)
  const id = session.rewindCheckpoints[0].id
  writeFileSync(join(cwd, 'first'), 'foreign')
  assert.equal(session.rewindTo(id).ok, false)
  assert.equal(readFileSync(join(cwd, 'first'), 'utf8'), 'foreign')
  assert.equal(readFileSync(join(cwd, 'second'), 'utf8'), 'two')
  writeFileSync(join(cwd, 'first'), 'one')
  runtime.setPermissionMode('read_only')
  assert.equal(session.rewindTo(id).ok, false)
  assert.equal(runtime.checkpoint.undoTurn(runtime.workspace).undone, false)
  assert.equal(runtime.checkpoint.open().length, 2)
  assert.equal(session.rewindCheckpoints.length, 1)
  assert.ok(store.restore('original').messages.length > 0)
})

test('AC21 resume resets the active usage, cache and performance window only', async context => {
  const { session, runtime } = fixture(context)
  await turn(session, 'old')
  runtime.newSession()
  await turn(session, 'other')
  assert.ok(session.usageTotals.requests > 0)
  assert.equal(runtime.sessions.resume('original').ok, true)
  assert.equal(session.usageTotals.requests, 0)
  assert.equal(session.usageTotals.cacheHitPercent, null)
  assert.equal(session.performance.requestMs.p95, 0)
  await turn(session, 'next')
  assert.equal(session.usageTotals.requests, 1)
})

test('AC21 a missing latest checkpoint never falls back to undoing an older turn', async context => {
  const { session, runtime, store, cwd } = fixture(context, { mode: 'full_access', provider: editingProvider([
    writeStep('older', 'one'), null, writeStep('newer', 'two')
  ]) })
  await turn(session, 'first')
  await turn(session, 'second')
  const missing = runtime.checkpoint.open().at(-1)
  const file = join(store.directory('original'), 'checkpoint-' + missing.id + '.json')
  const saved = JSON.parse(readFileSync(file, 'utf8'))
  for (const damaged of [{ ...saved, sessionId: 'foreign' }, { ...saved, after: 'changed' }, undefined]) {
    if (damaged) writeFileSync(file, JSON.stringify(damaged))
    else rmSync(file)
    assert.equal(runtime.sessions.resume('original').ok, true)
    const result = session.rewindTo(session.rewindCheckpoints.at(-1).id)
    assert.equal(result.ok, false)
    assert.equal(result.reason, 'checkpoint')
    assert.equal(runtime.checkpoint.undoTurn(runtime.workspace).undone, false)
    assert.equal(readFileSync(join(cwd, 'older'), 'utf8'), 'one')
    assert.equal(readFileSync(join(cwd, 'newer'), 'utf8'), 'two')
    assert.equal(session.rewindCheckpoints.length, 2)
  }
})

test('AC21 rewind of unbound legacy messages is conversation-only and keeps the session lock requirement', async context => {
  const { session, runtime, store } = fixture(context)
  const port = store.restore(session.id).transcript
  port.append({ type: 'message', id: 'legacy', role: 'user', blocks: [{ type: 'text', text: 'old prompt' }] })
  assert.ok(runtime.sessions.resume(session.id).ok)
  assert.equal(session.rewindCheckpoints[0].conversationOnly, true)
  const lock = join(store.directory(session.id), WRITER_LOCK_FILE)
  const owner = readFileSync(lock, 'utf8')
  try {
    writeFileSync(lock, 'another owner')
    assert.equal(session.rewindTo('legacy').ok, false)
    assert.equal(store.restore(session.id).messages.length, 1)
  } finally {
    writeFileSync(lock, owner)
  }
  assert.equal(session.rewindTo('legacy').conversationOnly, true)
  assert.deepEqual(store.restore(session.id).messages, [])
})

test('AC21 failed rewind storage keeps both the file and the conversation', async context => {
  const { session, runtime, cwd } = fixture(context, { mode: 'full_access', provider: editingProvider([writeStep('doc', 'content')]) })
  await turn(session, 'write')
  assert.equal(runtime.checkpoint.open().length, 1)
  context.mock.method(session.options.transcript, 'append', () => { throw new Error('unavailable') })
  const result = session.rewindTo(session.rewindCheckpoints[0].id)
  assert.equal(result.ok, false)
  assert.equal(readFileSync(join(cwd, 'doc'), 'utf8'), 'content')
  assert.equal(session.rewindCheckpoints.length, 1)
})

function fixture(context, { firstTool, gate, ...options } = {}) {
  const home = mkdtempSync(join(tmpdir(), 'budingx-new-'))
  const cwd = join(home, 'project')
  mkdirSync(cwd)
  mkdirSync(join(cwd, '.git'))
  const configStore = new ConfigStore(join(home, 'config.json'))
  const profile = createProfile({ label: 'fixture', model: 'fixture', baseUrl: 'https://fixture.invalid/v1', tools: true })
  configStore.save({ version: 1, models: [profile], defaultModelId: profile.id })
  const config = { profileId: profile.id, model: profile.model, baseUrl: profile.baseUrl, apiKey: '', timeoutMs: 3000, source: 'file' }
  const requests = []
  const runtime = createAgentRuntime({
    home, cwd, configStore, getConfig: () => config, sessionId: 'original', persistence: true,
    mode: 'workspace_edit', approval: { request: async () => assert.fail('unexpected approval') },
    provider: { async *stream(request) {
      requests.push(request)
      if (gate) await gate
      if (firstTool && requests.length === 1) {
        yield { type: 'tool_call_delta', index: 0, callId: 'old-call', nameDelta: firstTool.name, argsDelta: JSON.stringify(firstTool.args) }
        yield { type: 'message_completed', finishReason: 'tool_calls' }
        return
      }
      yield { type: 'text_delta', text: requests.length === 1 ? 'first-reply' : 'next-reply' }
      yield { type: 'message_completed', finishReason: 'stop', usage: { inputTokens: 100, outputTokens: 8, cacheReadTokens: 100 } }
    } },
    ...options
  })
  context.after(() => {
    runtime.session.dispose()
    rmSync(home, { recursive: true, force: true, maxRetries: 5 })
  })
  const store = new SessionStore({ home, workspaceRoot: cwd })
  const lock = (id) => inspectWriterLock(id, home)
  const transcript = (id) => readFileSync(join(store.directory(id), TRANSCRIPT_FILE), 'utf8')
  return { home, cwd, store, lock, transcript, config, requests, runtime, session: runtime.session }
}

function turn(session, text) {
  return new Promise((resolve, reject) => {
    const off = session.on((event) => {
      if (event.type !== 'turn_finalized') return
      off()
      if (event.outcome !== 'completed') reject(new Error(JSON.stringify(event)))
      else resolve()
    })
    session.submit(text)
  })
}

test('AC-12.1 /new is an immediate local command with localized results and no clear fallback', async () => {
  const command = getDefaultRegistry().get('new')
  assert.equal(command.name, 'new')
  assert.equal(command.kind, 'local')
  assert.equal(command.immediate, true)
  assert.equal(command.supportsNonInteractive, true)
  const session = { clearHistory() { assert.fail('must not clear the original') } }
  for (const lang of ['zh', 'en']) {
    const context = { session, lang, interactive: false }
    const missing = await runCommand('/new', context)
    assert.match(missing.error, lang === 'zh' ? /不可用/ : /unavailable/i)
    const result = await runCommand('/new', { ...context, newSession: () => ({ ok: true, sessionId: 'fresh' }) })
    assert.match(result.message, lang === 'zh' ? /已开启新会话/ : /new session/i)
    assert.equal(result.prompt, undefined)
    const failed = await runCommand('/new', { ...context, newSession: () => ({ ok: false, message: 'reason' }) })
    assert.match(failed.error, /reason/)
    assert.match(commandHelp(lang), /^\s*\/new\s+/m)
    assert.doesNotMatch(commandHelp(lang), /\/clear[^\n]*\/new/)
  }
})

test('AC-12.2 new identities reset the entire frame, unlike /clear in the current session', async context => {
  const { runtime, session } = fixture(context, { persistence: false })
  const empty = initialFrame('workspace_edit')
  const frame = { ...empty, queue: ['old'], denials: [{ tool: 'Write' }], changes: [{ path: 'old.txt' }] }
  let current = frame
  const off = session.on(event => { current = reduceFrame(current, event) })
  await runCommand('/clear', { session })
  assert.deepEqual(current, frame)
  const result = await runCommand('/new', { session, newSession: runtime.newSession })
  off()
  assert.equal(result.error, undefined)
  assert.deepEqual(current, empty)
})

test('AC-12.1/2 persistent /new isolates model requests, usage and approvals, keeps settings and resumes the original', async context => {
  const prompts = []
  const mcp = { tools: [], statuses: [] }
  const { runtime, session, requests, cwd, lock, store, transcript } = fixture(context, {
    firstTool: { name: 'Read', args: { path: 'note.txt' } }, mcp,
    hooks: { async run(event, input) {
      if (event === 'UserPromptSubmit') prompts.push(input.session_id)
      return { blocked: false }
    } }
  })
  writeFileSync(join(cwd, 'note.txt'), 'old-tool-result')
  writeFileSync(join(cwd, 'AGENTS.md'), 'persistent-rule')
  const skill = join(cwd, '.budingx', 'skills', 'fixture')
  mkdirSync(skill, { recursive: true })
  writeFileSync(join(skill, 'SKILL.md'), '---\nname: fixture\ndescription: persistent-skill\n---\nFixture')
  runtime.effort.set('high')
  runtime.policy.setRules([{ id: 'kept', tool: 'Write', action: 'deny' }])
  runtime.policy.remember(approval)
  assert.equal(runtime.policy.decide(approval).action, 'allow')
  const original = session.id
  await turn(session, 'old-prompt')
  assert.match(JSON.stringify(requests.at(-1).messages), /old-tool-result/)
  assert.ok(session.usageTotals.requests > 0)
  assert.ok(runtime.sessions.rename('old-title').ok)
  const before = transcript(original)
  const originalHistory = structuredClone(session.history)
  const originalCheckpoint = runtime.checkpoint
  const result = runtime.newSession()
  assert.equal(result.ok, true, result.message)
  const fresh = session.id
  assert.equal(fresh, result.sessionId)
  assert.notEqual(fresh, original)
  assert.equal(lock(fresh).state, 'active')
  assert.equal(lock(original).state, 'free')
  assert.deepEqual(session.history, [])
  assert.equal(session.usageTotals.requests, 0)
  assert.equal(runtime.contextUsage.usage().source, 'none')
  assert.equal(session.planMode.active, false)
  assert.equal(store.summary(fresh).title, 'Untitled session')
  assert.equal(store.summary(fresh).permissionMode, 'workspace_edit')
  assert.deepEqual(store.restore(fresh).transcript.read().records.map(row => row.type), ['session_started', 'permission_mode'])
  assert.equal(runtime.workspace.root, cwd)
  assert.equal(runtime.policy.getMode(), 'workspace_edit')
  assert.equal(runtime.policy.decide(approval).action, 'ask')
  assert.equal(runtime.policy.listRules()[0].id, 'kept')
  assert.notEqual(runtime.checkpoint, originalCheckpoint)
  assert.equal(runtime.effort.current(), 'high')
  assert.equal(runtime.mcp, mcp)
  assert.equal(requests.length, 2)
  await turn(session, 'fresh-prompt')
  assert.deepEqual(prompts, [original, fresh])
  const request = requests.at(-1)
  assert.equal(request.model, 'fixture')
  assert.deepEqual(request.messages.map(message => message.role).filter(role => role !== 'system'), ['user'])
  assert.match(JSON.stringify(request.messages), /fresh-prompt/)
  assert.match(JSON.stringify(request.messages), /persistent-rule/)
  assert.match(JSON.stringify(request.messages), /persistent-skill/)
  assert.doesNotMatch(JSON.stringify(request.messages), /old-prompt|old-call|old-tool-result|next-reply|\/new/)
  assert.equal(transcript(original), before)
  assert.equal(store.summary(fresh).title, 'fresh-prompt')
  assert.deepEqual(new Set(runtime.sessions.list().map(entry => entry.sessionId)), new Set([original, fresh]))
  assert.ok(runtime.newSession().ok)
  assert.ok(![original, fresh].includes(session.id))
  assert.ok(runtime.sessions.resume(original).ok)
  assert.deepEqual(session.history, originalHistory)
  assert.equal(transcript(original), before)
  assert.equal(store.summary(original).title, 'old-title')
  assert.equal(lock(original).state, 'active')
})

test('AC-12.1/3 memory-only /new rotates repeatedly; /clear keeps identity and /reset does nothing', async context => {
  const { runtime, session, requests } = fixture(context, { persistence: false })
  await turn(session, 'old-prompt')
  runtime.policy.remember(approval)
  const ids = new Set([session.id])
  for (const lang of ['zh', 'en']) {
    const result = await runCommand('/new', { session, lang, newSession: runtime.newSession })
    assert.match(result.message, lang === 'zh' ? /未保存/ : /not saved/i)
    assert.equal(ids.has(session.id), false)
    ids.add(session.id)
    assert.deepEqual(session.history, [])
    assert.equal(runtime.policy.decide(approval).action, 'ask')
  }
  assert.equal(requests.length, 1)
  const current = session.id
  await turn(session, 'local-message')
  const before = structuredClone(session.history)
  assert.match((await runCommand('/reset', { session, skills: [] })).error, /unknown command/i)
  assert.deepEqual(session.history, before)
  assert.equal(session.id, current)
  assert.match((await runCommand('/clear', { session })).message, /cleared/i)
  assert.deepEqual(session.history, [])
  assert.equal(session.id, current)
})

test('AC-19 clear persists for resume, restart, search and fork without erasing historical usage or identity', async context => {
  const { runtime, session, home, cwd, store, lock, transcript, requests } = fixture(context)
  const original = session.id
  const writer = lock(original).identity
  const commands = { session, sessions: runtime.sessions, lang: 'zh' }
  const stats = () => scanStats({ sessionsDir: store.sessionsRoot, today: new Date().toISOString().slice(0, 10), range: 'all' }).stats
  await turn(session, 'before-clear-private')
  const prior = transcript(original)
  const initial = stats()
  assert.equal(initial.sessionMessages[original], 2)
  assert.ok(session.usageTotals.requests > 0)
  assert.match((await runCommand('/clear', commands)).message, /已清空/)
  assert.equal(session.id, original)
  assert.equal(lock(original).identity, writer)
  assert.deepEqual(session.history, [])
  assert.equal(session.usageTotals.requests, 0)
  assert.equal(session.usageTotals.cacheHitPercent, null)
  assert.equal(requests.length, 1)
  assert.ok(transcript(original).startsWith(prior))
  assert.deepEqual(stats(), initial)
  assert.deepEqual(store.restore(original).messages, [])
  assert.equal(store.summary(original).messageCount, 0)
  assert.doesNotMatch(JSON.stringify(store.searchIndex()), /before-clear-private/)
  assert.equal((await runCommand('/resume ' + original, commands)).error, undefined)
  assert.deepEqual(session.history, [])
  await turn(session, 'after-clear-visible')
  assert.doesNotMatch(JSON.stringify(requests.at(-1).messages), /before-clear-private|first-reply/)
  assert.equal((await runCommand('/resume ' + original, commands)).error, undefined)
  await turn(session, 'after-same-session-resume')
  assert.match(JSON.stringify(requests.at(-1).messages), /after-clear-visible/)
  assert.doesNotMatch(JSON.stringify(requests.at(-1).messages), /before-clear-private|first-reply/)
  assert.equal(stats().sessionMessages[original], 6)
  assert.equal(store.summary(original).messageCount, 4)
  assert.ok(runtime.newSession().ok)
  assert.equal((await runCommand('/fork ' + original, commands)).error, undefined)
  assert.notEqual(session.id, original)
  assert.match(JSON.stringify(session.history), /after-clear-visible/)
  assert.doesNotMatch(JSON.stringify(session.history), /before-clear-private|first-reply/)
  const reopened = new SessionStore({ home, workspaceRoot: cwd })
  assert.deepEqual(reopened.restore(original).messages, session.history)
  assert.match(transcript(original), /before-clear-private/)
  assert.doesNotMatch(transcript(session.id), /before-clear-private|first-reply/)
})

test('AC-19 repeated clear after a partial tail survives immediate exit and retains explicit titles and review records', async context => {
  const { session, runtime, store, transcript } = fixture(context)
  const id = session.id
  await turn(session, 'first-secret')
  assert.ok(runtime.sessions.rename('saved-label').ok)
  const port = store.restore(id).transcript
  port.append({ type: 'tool_step', ts: new Date().toISOString(), turnId: 'check', callId: 'uncertain',
    name: 'Fixture', status: 'needs_review' })
  assert.ok((await runCommand('/clear', { session })).message)
  await turn(session, 'second-secret')
  writeFileSync(join(store.directory(id), TRANSCRIPT_FILE), '{"type":"message"', { flag: 'a' })
  assert.ok((await runCommand('/clear', { session })).message)
  assert.deepEqual(store.restore(id).messages, [])
  session.dispose()
  const restored = store.restore(id)
  assert.deepEqual(restored.messages, [])
  assert.equal(restored.summary.title, 'saved-label')
  assert.equal(restored.needsReview[0].callId, 'uncertain')
  assert.equal(restored.transcript.read().corruptLines, 1)
  assert.match(transcript(id), /first-secret/)
  assert.match(transcript(id), /second-secret/)
})

function assertUsageRetained(session, prior) {
  const { elapsedMs, ...totals } = session.usageTotals
  assert.ok(elapsedMs >= prior.elapsedMs)
  assert.deepEqual({ ...totals, elapsedMs: prior.elapsedMs }, prior)
}

test('AC-19 a rejected clear cannot lose the current context, counters or writer', async context => {
  const { session, runtime, transcript, lock, requests } = fixture(context)
  await turn(session, 'unchanged-prompt')
  const history = structuredClone(session.history)
  const usage = session.usageTotals
  const prior = transcript(session.id)
  const owner = lock(session.id).identity
  const events = []
  session.on(event => events.push(event))
  const port = session.options.transcript
  const broken = context.mock.method(port, 'append', () => { throw new Error('private-error-detail') })
  try {
    for (const lang of ['zh','en']) {
      const result = await runCommand('/clear', { session, lang })
      assert.match(result.error, lang === 'zh' ? /保存.*保留/ : /save.*kept/i)
      assert.equal(result.message, undefined)
      assert.doesNotMatch(result.error, /private-error-detail/)
    }
  } finally {
    broken.mock.restore()
  }
  assert.equal(transcript(session.id), prior)
  assert.equal(lock(session.id).identity, owner)
  assert.deepEqual(session.history, history)
  assertUsageRetained(session, usage)
  assert.ok(!events.some(event => event.type === 'conversation_cleared'))
  assert.equal(runtime.sessions.list().length, 1)
  await turn(session, 'still-active')
  assert.match(JSON.stringify(requests.at(-1).messages), /unchanged-prompt/)
  assert.equal(events.at(-1).persistenceError, undefined)
})

test('AC-19 busy clear is refused before changing usage or persistent history', async context => {
  const gate = Promise.withResolvers()
  const { session, runtime, transcript } = fixture(context)
  await turn(session, 'prior')
  const provider = session.options.resolveProvider()
  context.mock.method(session.options, 'resolveProvider', () => ({ async *stream(request) {
    await gate.promise
    yield* provider.stream(request)
  } }))
  const usage = session.usageTotals
  const pending = turn(session, 'in-progress')
  try {
    assert.ok(session.isBusy)
    const before = transcript(session.id)
    const outcome = await runCommand('/clear', { session, lang: 'zh' })
    assert.match(outcome.error, /回合/)
    assertUsageRetained(session, usage)
    assert.equal(transcript(session.id), before)
  } finally {
    gate.resolve()
    await pending
  }
  assert.match(JSON.stringify(runtime.sessions.read(session.id).messages), /prior/)
})

test('AC-12.3 fixed serve identity cannot be replaced even when idle', async context => {
  const { runtime, session, transcript } = fixture(context, { sessionWriterOwnedExternally: true })
  await turn(session, 'keep-fixed')
  const before = transcript(session.id)
  const result = runtime.newSession()
  assert.equal(result.ok, false)
  assert.match(result.message, /fixed/i)
  assert.equal(session.id, 'original')
  assert.match(JSON.stringify(session.history), /keep-fixed/)
  assert.equal(transcript(session.id), before)
})

test('AC-12.3 lock/create failure keeps the original writer, approvals, history and subsequent writes', async context => {
  const { runtime, session, transcript, lock, store } = fixture(context)
  await turn(session, 'keep-this')
  runtime.policy.remember(approval)
  const before = transcript(session.id)
  const owner = lock(session.id).identity
  const history = structuredClone(session.history)
  const checkpoint = runtime.checkpoint
  for (const [target, method, fail] of [
    [SessionStore.prototype, 'acquire', () => ({ acquired: false, reason: 'lock failed' })],
    [SessionStore.prototype, 'create', () => { throw new Error('creation failed') }],
    [session, 'replacePlanModeHost', () => { throw new Error('switch failed') }]
  ]) {
    const injected = context.mock.method(target, method, fail)
    const result = runtime.newSession()
    injected.mock.restore()
    assert.equal(result.ok, false)
    assert.match(result.message, /failed/)
    assert.equal(session.id, 'original')
    assert.equal(lock(session.id).identity, owner)
    assert.deepEqual(readdirSync(store.sessionsRoot), ['original'])
    assert.equal(transcript(session.id), before)
    assert.deepEqual(session.history, history)
    assert.equal(runtime.checkpoint, checkpoint)
    assert.equal(runtime.policy.decide(approval).action, 'allow')
  }
  await turn(session, 'still-writing')
  assert.match(transcript('original'), /still-writing/)
})

test('AC-12.3 a pending decision rejects the switch after staging, without losing old state or leaving an orphan', async context => {
  const { runtime, session, lock, store, transcript } = fixture(context)
  await turn(session, 'prior')
  session.askForUserDecision('pending decision')
  runtime.policy.remember(approval)
  const prior = transcript(session.id)
  const owner = lock(session.id).identity
  assert.equal(runtime.newSession().ok, false)
  assert.equal(session.id, 'original')
  assert.equal(lock(session.id).identity, owner)
  assert.equal(transcript(session.id), prior)
  assert.deepEqual(readdirSync(store.sessionsRoot), ['original'])
  assert.equal(runtime.policy.decide(approval).action, 'allow')
  assert.match(JSON.stringify(session.history), /pending decision/)
  await turn(session, 'user decision')
  assert.match(transcript(session.id), /user decision/)
})

test('AC-12.3 a failing notification after identity change cannot orphan the committed writer', async context => {
  const { runtime, session, lock, transcript } = fixture(context)
  await turn(session, 'old message')
  const previous = transcript(session.id)
  const off = session.on(event => {
    if (event.type === 'conversation_cleared') throw new Error('observer failed')
  })
  const result = runtime.newSession()
  off()
  assert.equal(result.ok, true)
  assert.equal(result.sessionId, session.id)
  assert.equal(lock('original').state, 'free')
  assert.equal(lock(session.id).state, 'active')
  await turn(session, 'after notification')
  assert.match(transcript(session.id), /after notification/)
  assert.equal(transcript('original'), previous)
})

test('AC-12.3 loss of writer ownership never silently falls back to memory or removes another lock', async context => {
  const { runtime, session, lock, store } = fixture(context)
  const file = join(store.directory(session.id), WRITER_LOCK_FILE)
  writeFileSync(file, process.pid + '\n' + new Date().toISOString() + '\n')
  const replacement = lock(session.id)
  assert.equal(replacement.state, 'active')
  assert.equal(runtime.newSession().ok, false)
  assert.equal(session.id, 'original')
  assert.deepEqual(readdirSync(store.sessionsRoot), ['original'])
  assert.equal(lock(session.id).identity, replacement.identity)
})

test('AC-12.3 busy, queued and plan mode reject without cancelling, dropping inputs or rotating writers', async context => {
  const { runtime, session, lock } = fixture(context)
  const owner = lock(session.id).identity
  const reject = () => {
    const history = structuredClone(session.history)
    assert.equal(runtime.newSession().ok, false)
    assert.equal(session.id, 'original')
    assert.equal(lock(session.id).identity, owner)
    assert.deepEqual(session.history, history)
  }
  const done = turn(session, 'active')
  try {
    reject()
    session.setQueuePaused(true)
    session.submit('queued')
  } finally {
    await done
  }
  assert.equal(session.isBusy, false)
  reject()
  assert.deepEqual(session.recycleQueued(), ['queued'])
  session.setQueuePaused(false)
  assert.ok(session.enterPlanMode().ok)
  reject()
  assert.equal(session.planMode.active, true)
})

test('TaskOutput follows the active runtime runner and cannot read a prior session after /new', async context => {
  const windows = process.platform === 'win32'
  const command = windows ? "Write-Output 'job-finished'" : "printf 'job-finished'"
  let query
  const { runtime, session } = fixture(context, {
    persistence: false, mode: 'full_access',
    provider: { async *stream() {
      if (query) {
        const { name, args } = query
        query = undefined
        yield { type: 'tool_call_delta', index: 0, callId: name + '-' + results.length, nameDelta: name, argsDelta: JSON.stringify(args) }
        yield { type: 'message_completed', finishReason: 'tool_calls' }
      } else yield { type: 'message_completed', finishReason: 'stop' }
    } }
  })
  const results = []
  session.on(event => { if (event.type === 'tool_result') results.push(event) })
  const launch = async () => {
    query = { name: windows ? 'PowerShell' : 'Bash', args: { command, run_in_background: true } }
    await turn(session, 'launch task')
    const id = /background_task_id: (task-[\w-]+)/.exec(results.at(-1).content)?.[1]
    assert.ok(id)
    const deadline = performance.now() + 8000
    const status = () => runtime.taskPanel.list().find(row => row.id === id)?.status
    while (status() === 'running' && performance.now() < deadline) await delay(25)
    assert.equal(status(), 'completed')
    return id
  }
  const inspect = async id => {
    query = { name: 'TaskOutput', args: { background_task_id: id } }
    await turn(session, 'inspect task')
    return results.at(-1)
  }
  const first = await launch()
  assert.match((await inspect(first)).content, /status: completed[\s\S]*job-finished/)
  assert.ok(runtime.newSession().ok)
  const previous = await inspect(first)
  assert.equal(previous.isError, true)
  assert.doesNotMatch(previous.content, /job-finished/)
  assert.match((await inspect(await launch())).content, /status: completed[\s\S]*job-finished/)
})

test('AC-12.3 a running background shell blocks /new and remains independently stoppable', async context => {
  const windows = process.platform === 'win32'
  const { runtime, session } = fixture(context, {
    persistence: false, mode: 'full_access',
    firstTool: { name: windows ? 'PowerShell' : 'Bash',
      args: { command: windows ? 'Start-Sleep -Seconds 10' : 'sleep 10', run_in_background: true } }
  })
  await turn(session, 'start fixture')
  const task = runtime.taskPanel.list().find(row => row.kind === 'shell')
  assert.equal(task?.status, 'running')
  try {
    assert.equal(runtime.newSession().ok, false)
    assert.equal(session.id, 'original')
    assert.equal(runtime.taskPanel.list().find(row => row.id === task.id)?.status, 'running')
  } finally {
    assert.equal(runtime.taskPanel.stop(task).result, 'requested')
    const deadline = performance.now() + 8000
    const status = () => runtime.taskPanel.list().find(row => row.id === task.id)?.status
    while (status() === 'running' && performance.now() < deadline) await delay(25)
    assert.equal(status(), 'cancelled')
  }
})

test('AC-12.3 active and background local fixture agents block /new without stopping them', async context => {
  const gate = Promise.withResolvers()
  const { runtime, session } = fixture(context, { persistence: false, gate: gate.promise })
  const started = Promise.withResolvers()
  const off = session.on(event => {
    if (event.type === 'agent_started') started.resolve()
  })
  const running = runtime.agents.spawn({
    definition: { name: 'fixture', description: 'fixture', source: 'user', body: 'test' },
    prompt: 'fixture', description: 'fixture', turnId: 'turn', callId: 'call'
  })
  try {
    await started.promise
    assert.equal(runtime.agents.list()[0].state, 'running')
    assert.equal(runtime.newSession().ok, false)
    assert.equal(runtime.agents.background('call'), true)
    assert.equal(runtime.newSession().ok, false)
    assert.equal(runtime.agents.list()[0].state, 'backgrounded')
    assert.equal(session.id, 'original')
  } finally {
    off()
    gate.resolve()
    const result = await running
    await runtime.agents.taskOutput(result.agentId, { block: true, timeoutMs: 3000 })
  }
})

for (const fullScreen of [false, true]) {
  test('AC-12.1 /new clears the real Ink view and /resume restores it, fullScreen=' + fullScreen, async context => {
    const { runtime, session, requests, config, cwd, home } = fixture(context)
    const ui = await mountTty(context, {
      strategy: fullScreen ? 'pixel' : 'ascii', config, fullScreen, sessionFactory: () => session,
      commandOverrides: { newSession: runtime.newSession, sessions: runtime.sessions, contextUsage: runtime.contextUsage, cwd, home }
    })
    await ui.send('first-message\r')
    await ui.waitFor(frame => frame.includes('first-reply') && frame.includes('%') && !session.isBusy)
    await ui.send('/new\r')
    const fresh = await ui.waitFor(frame => /已开启新会话|new session/i.test(frame))
    assert.doesNotMatch(fresh, /first-message|first-reply|\d+\.\d+%/)
    assert.notEqual(session.id, 'original')
    assert.equal(requests.length, 1)
    await ui.send('\x1b[A')
    assert.doesNotMatch(ui.last(), /first-message|\/new\b/)
    await ui.send('another-message\r')
    const reply = await ui.waitFor(frame => frame.includes('next-reply') && !session.isBusy)
    assert.doesNotMatch(reply, /first-message|first-reply/)
    assert.doesNotMatch(JSON.stringify(requests.at(-1).messages), /first-message|first-reply|\/new/)
    await ui.send('/resume original\r')
    const resumed = await ui.waitFor(frame => frame.includes('first-reply'))
    assert.doesNotMatch(resumed, /another-message|next-reply/)
    assert.equal(requests.length, 2)
  })
}

test('AC-12.3 Ink refuses busy /new immediately instead of queuing it for the next boundary', async context => {
  const gate = Promise.withResolvers()
  const { runtime, session, config, home, cwd } = fixture(context, { gate: gate.promise, persistence: false })
  const ui = await mountTty(context, {
    strategy: 'ascii', config, sessionFactory: () => session, commandOverrides: { newSession: runtime.newSession, home, cwd }
  })
  try {
    await ui.send('still-active\r')
    await ui.waitFor(() => session.isBusy)
    await ui.send('/new\r')
    await ui.waitFor(frame => /busy|wait for/i.test(frame))
    assert.equal(session.isBusy, true)
  } finally {
    gate.resolve()
  }
  await ui.waitFor(frame => frame.includes('first-reply') && !session.isBusy)
  assert.equal(session.id, 'original')
})

test('AC-12.3 pipe CLI handles /new without a model and reports unsaved memory mode', context => {
  const home = mkdtempSync(join(tmpdir(), 'budingx-new-pipe-'))
  context.after(() => rmSync(home, { recursive: true, force: true, maxRetries: 5 }))
  const cli = fileURLToPath(new URL('../dist/tui/cli.js', import.meta.url))
  const result = spawnSync(process.execPath, [cli], {
    cwd: home, windowsHide: true, input: '/new\n/exit\n', timeout: 15000, encoding: 'utf8',
    env: { HOME: home, USERPROFILE: home, PATH: process.env.PATH, SystemRoot: process.env.SystemRoot }
  })
  assert.equal(result.status, 0, result.stderr)
  assert.match(result.stdout, /new session.*not saved/i)
})
