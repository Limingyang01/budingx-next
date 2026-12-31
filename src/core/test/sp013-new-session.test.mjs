import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { createCodingTaskTracker } from '../../tui/dist/core/coding.js'
import { Session } from '../../tui/dist/core/session.js'
import { createToolSearch } from '../../tui/dist/core/tool-search.js'
import { createSessionTranscript, TRANSCRIPT_FILE } from '../../tui/dist/storage/session-transcript.js'
import { summaryReply } from './compaction-fixture.mjs'

function fixture(context, options = {}) {
  const events = []
  const requests = []
  const remembered = new Set()
  const codingTask = createCodingTaskTracker()
  const tools = [
    { name: 'Computer', desktopTool: true, describe: () => 'computer', execute: async () => 'prior-tool' },
    { name: 'mcp__fixture', describe: () => 'fixture', execute: async () => 'fixture' }
  ]
  const toolSearch = createToolSearch({ tools, contextWindow: 1000, env: {} })
  tools.push(toolSearch.tool)
  const permissionPolicy = {
    getMode: () => 'full_access', setMode() {}, decide: () => ({ action: 'allow' }),
    clearRemembered: () => remembered.clear()
  }
  const session = new Session({
    id: 'prior', tools, toolSearch, permissionPolicy, codingTask,
    provider: { async *stream(request) {
      requests.push(request)
      if (requests.length === 1) {
        yield { type: 'tool_call_delta', index: 0, callId: 'prior-call', nameDelta: 'Computer', argsDelta: '{"action":"observe"}' }
        yield { type: 'message_completed', finishReason: 'tool_calls' }
        return
      }
      yield { type: 'text_delta', text: requests.length === 2 ? 'prior-answer' : 'fresh-answer' }
      yield { type: 'message_completed', finishReason: 'stop', usage: { inputTokens: 9, outputTokens: 3, cacheReadTokens: 1 } }
    } },
    resolveSystemContext: () => 'fixture-project-rule',
    resolveSnapshot: () => ({ model: 'fixture', modelId: 'fixture', baseUrlHost: 'fixture', capabilities: { tools: true } }),
    approval: { request: async () => ({ outcome: 'deny', via: 'policy' }) },
    planMode: { snapshot: () => ({}) },
    ...options
  })
  session.on(event => events.push(event))
  context.after(() => session.dispose())
  const submit = text => new Promise(resolve => {
    const off = session.on(event => {
      if (event.type === 'turn_finalized') {
        off()
        resolve(event)
      }
    })
    session.submit(text)
  })
  return { session, requests, events, submit, remembered, codingTask, toolSearch }
}

function pressureFixture(context, firstUsage, extra = {}) {
  const requests = []
  const run = fixture(context, {
    contextBudget: { maxTokens: 20000, reservedOutputTokens: 5000 },
    tools: [], toolSearch: undefined, resolveSystemContext: () => '',
    provider: { async *stream(request) {
      requests.push(request)
      const summary = JSON.stringify(request.messages).includes('<conversation>')
      yield { type: 'text_delta', text: summary ? summaryReply : 'ok' }
      yield { type: 'message_completed', finishReason: 'stop', usage: firstUsage }
    } },
    ...extra
  })
  return { ...run, requests, compactions: () => run.events.filter(event => event.type === 'context_compacted') }
}

test('AC21 automatic pressure uses measured prompt including cache plus only the appended messages', async context => {
  const run = pressureFixture(context, { inputTokens: 100, cacheReadTokens: 8000, cacheWriteTokens: 850, outputTokens: 9000 })
  await run.submit('first')
  await run.submit('x'.repeat(500))
  assert.equal(run.compactions().length, 1)
  const pressure = run.compactions()[0].estimatedBefore
  assert.ok(pressure > 9070 && pressure < 9200, String(pressure))
  assert.equal(run.requests.at(-1).messages.filter(message => message.content === 'first').length, 0)
})

test('AC21 low measured input prevents premature compaction until the request prefix changes', async context => {
  for (const changed of ['endpoint', 'tools', 'system', 'model']) {
    let altered = false
    const tools = []
    const run = pressureFixture(context, { inputTokens: 25, outputTokens: 5 }, {
      tools, resolveSystemContext: () => altered && changed === 'system' ? 'changed' : '',
      resolveSnapshot: () => ({ model: changed === 'model' && altered ? 'other' : 'first', modelId: 'fixed',
        baseUrlHost: changed === 'endpoint' && altered ? 'second' : 'first', capabilities: { tools: true } })
    })
    await run.submit('x'.repeat(38000))
    await run.submit('second')
    assert.equal(run.compactions().length, 0, changed)
    altered = true
    if (changed === 'tools') tools.push({ name: 'Example', describe: () => 'new', execute: async () => '' })
    await run.submit('third')
    assert.ok(run.compactions().length > 0, changed)
  }
})

test('AC21 first pressure counts tool schema, project instructions and a single dynamic hook attachment', async context => {
  const run = pressureFixture(context, undefined, {
    resolveSystemContext: () => 's'.repeat(14000),
    tools: [{ name: 'Example', describe: () => 'example', execute: async () => '',
      parameters: { type: 'object', description: 'p'.repeat(14000) } }]
  })
  run.session.restoreHistory([{ id: 'old', role: 'user', blocks: [{ type: 'text', text: 'old' }] }])
  run.session.hookContext.push('unique-hook-' + 'h'.repeat(11000))
  await run.submit('next')
  assert.equal(run.compactions().length, 1)
  assert.ok(run.compactions()[0].estimatedBefore >= 9750)
  assert.equal(JSON.stringify(run.requests.at(-1)).match(/unique-hook-/g)?.length, 1)
  assert.equal(run.session.hookContext.length, 0)
})

test('AC21 pressure counts vision tiles without charging for base64 text and honors image downgrade', async context => {
  for (const vision of [true, false]) {
    const run = pressureFixture(context, undefined, { resolveSnapshot: () => ({
      model: 'vision', modelId: 'vision', baseUrlHost: 'fixture', capabilities: { tools: true, vision }
    }) })
    run.session.restoreHistory([{ id: 'source', role: 'user', blocks: [
      { type: 'text', text: 'x'.repeat(34100) },
      { type: 'image', id: 1, mediaType: 'image/png', data: 'YQ=='.repeat(50000), width: 1024, height: 1024 }
    ] }])
    await run.submit('next')
    assert.equal(run.compactions().length, Number(vision))
    if (!vision) assert.doesNotMatch(JSON.stringify(run.requests), /image_url|data:image/)
    if (vision) assert.ok(run.compactions()[0].estimatedBefore < 9600)
  }
})

test('memory reset clears the visible conversation, counters and transient state, preserving the host', async context => {
  const starts = []
  const run = fixture(context, {
    hooks: { async run(event, input) {
      if (event === 'SessionStart') starts.push(input.session_id)
      return {}
    } }
  })
  const { session, requests, events, submit, remembered, codingTask, toolSearch } = run
  const prior = await submit('只用电脑 prior-prompt')
  assert.equal(prior.outcome, 'completed')
  assert.equal(session.computerUsageSummary().turnId, prior.turnId)
  assert.equal(session.usageTotals.requests, 1)
  codingTask.start('prior-goal')
  remembered.add('prior-approval')
  toolSearch.state.discovered.add('mcp__fixture')
  session.resetForNewSession('fresh')
  assert.equal(session.id, 'fresh')
  assert.deepEqual(session.history, [])
  assert.deepEqual(session.rewindCheckpoints, [])
  assert.equal(session.usage, undefined)
  assert.equal(session.computerUsageSummary(), undefined)
  assert.equal(session.usageTotals.inputTokens, 0)
  assert.equal(session.usageTotals.outputTokens, 0)
  assert.equal(session.usageTotals.cacheHitPercent, null)
  assert.equal(session.performance.requests, 0)
  assert.equal(session.performance.firstTokenMs, undefined)
  assert.equal(session.toolElapsedMs(prior.turnId, 'prior-call'), undefined)
  assert.equal(remembered.size, 0)
  assert.equal(codingTask.get(), undefined)
  assert.equal(toolSearch.state.discovered.size, 0)
  assert.deepEqual(events.filter(event => event.type === 'conversation_cleared'),
    [{ type: 'conversation_cleared', sessionId: 'fresh' }])
  assert.equal(requests.length, 2)
  await submit('continue')
  assert.deepEqual(starts, ['prior', 'fresh'])
  assert.equal(requests.length, 3)
  assert.ok(requests.at(-1).tools.some(tool => tool.name === 'ToolSearch'))
  assert.ok(!requests.at(-1).tools.some(tool => tool.name === 'mcp__fixture'))
  const body = JSON.stringify(requests.at(-1).messages)
  assert.match(body, /fixture-project-rule/)
  assert.match(body, /continue/)
  assert.doesNotMatch(body, /prior-|仅允许已授权桌面操作/)
  session.clearHistory()
  assert.deepEqual(events.at(-1), { type: 'conversation_cleared' })
  assert.equal(session.id, 'fresh')
  assert.deepEqual(session.history, [])
})

test('AC-19 clear discards delayed hook context, old automation and rewind counters, not queued user input', async context => {
  const pending = Promise.withResolvers()
  const { session, requests, submit } = fixture(context, {
    hooks: { async run(event) { return event === 'Stop' ? pending.promise : {} } }
  })
  await submit('只用电脑 prior-prompt')
  session.setQueuePaused(true)
  session.enqueueNotification('held')
  session.clearHistory()
  assert.equal(session.queuedInputs.length, 1)
  session.recycleQueued()
  pending.resolve({ additionalContext: ['pre-clear-hook'] })
  await new Promise(resolve => setImmediate(resolve))
  await submit('continue')
  assert.doesNotMatch(JSON.stringify(requests.at(-1).messages), /prior-prompt|pre-clear-hook|仅允许已授权桌面操作/)
  assert.equal(session.rewindTo(session.rewindCheckpoints[0].id).removedTurns, 1)
})

test('switching transcripts and then detaching into memory never appends to the old files', async context => {
  const home = mkdtempSync(join(tmpdir(), 'budingx-core-new-'))
  context.after(() => rmSync(home, { recursive: true, force: true, maxRetries: 4 }))
  const prior = createSessionTranscript({ sessionId: 'prior', home })
  const fresh = createSessionTranscript({ sessionId: 'fresh', home })
  const bytes = transcript => readFileSync(join(transcript.directory(), TRANSCRIPT_FILE))
  const { session, submit, requests } = fixture(context, { transcript: prior })
  await submit('prior-prompt')
  const original = bytes(prior)
  assert.match(original.toString(), /prior-tool/)
  session.resetForNewSession('fresh', fresh)
  assert.deepEqual(fresh.read().records, [])
  await submit('fresh-prompt')
  const written = bytes(fresh)
  assert.match(written.toString(), /fresh-prompt/)
  assert.doesNotMatch(written.toString(), /prior-/)
  assert.doesNotMatch(JSON.stringify(requests.at(-1).messages), /prior-/)
  session.resetForNewSession('memory-only')
  await submit('memory-prompt')
  assert.deepEqual(bytes(prior), original)
  assert.deepEqual(bytes(fresh), written)
  assert.equal(session.id, 'memory-only')
  assert.doesNotMatch(JSON.stringify(requests.at(-1).messages), /prior-|fresh-prompt/)
})

test('busy, queued, plan and pending-decision resets fail without mutating identity or work', async context => {
  const { session, submit, events } = fixture(context)
  const blocked = () => {
    const history = structuredClone(session.history)
    const queue = [...session.queuedInputs]
    const state = session.currentState
    assert.throws(() => session.resetForNewSession('blocked'), /idle|busy|active|空闲/i)
    assert.equal(session.id, 'prior')
    assert.equal(session.currentState, state)
    assert.deepEqual(session.history, history)
    assert.deepEqual(session.queuedInputs, queue)
  }
  session.setQueuePaused(true)
  const pending = submit('prior-prompt')
  blocked()
  assert.equal((await pending).outcome, 'completed')
  session.enqueueNotification('queued')
  assert.equal(session.currentState, 'idle')
  blocked()
  assert.deepEqual(session.recycleQueued(), ['queued'])
  assert.ok(session.enterPlanMode().ok)
  blocked()
  assert.ok(session.planMode.active)
  session.leavePlanMode()
  session.askForUserDecision('fixture decision')
  blocked()
  assert.ok(!events.some(event => event.type === 'conversation_cleared'))
})

test('invalid identity and reused transcript are rejected before clearing the old session', async context => {
  const records = []
  const transcript = { append: record => records.push(record) }
  const { session, submit } = fixture(context, { transcript })
  await submit('prior-prompt')
  const history = structuredClone(session.history)
  assert.throws(() => session.resetForNewSession('   '), /identity|id/i)
  assert.throws(() => session.resetForNewSession('prior'), /identity|id/i)
  assert.throws(() => session.resetForNewSession('fresh', transcript), /transcript/i)
  assert.equal(session.id, 'prior')
  assert.deepEqual(session.history, history)
  await submit('still-attached')
  assert.match(JSON.stringify(records), /still-attached/)
})

test('late context from the old Stop hook cannot cross into a new session', async context => {
  const gate = Promise.withResolvers()
  const { session, requests, submit } = fixture(context, {
    hooks: { async run(event, input) {
      if (event === 'Stop' && input.session_id === 'prior') return gate.promise
      return {}
    } }
  })
  await submit('prior-prompt')
  session.resetForNewSession('fresh')
  gate.resolve({ additionalContext: ['prior-hook-data'] })
  await submit('next')
  assert.doesNotMatch(JSON.stringify(requests.at(-1).messages), /prior-hook-data/)
})

test('a failed observer cannot undo the new identity or suppress later clear listeners', async context => {
  const { session, submit, events } = fixture(context, {
    onEvent(event) {
      if (event.type === 'conversation_cleared') throw new Error('observer failed')
    }
  })
  await submit('prior-prompt')
  const records = []
  session.resetForNewSession('fresh', { append: record => records.push(record) })
  assert.deepEqual(events.at(-1), { type: 'conversation_cleared', sessionId: 'fresh' })
  await submit('next-prompt')
  assert.match(JSON.stringify(records), /next-prompt/)
  assert.doesNotMatch(JSON.stringify(records), /prior-/)
})

test('the idle status callback cannot switch transcripts before the final turn record', async context => {
  const oldRecords = []
  const newRecords = []
  const { session, submit } = fixture(context, { transcript: { append: record => oldRecords.push(record) } })
  let blocked = false
  session.on(event => {
    if (event.type !== 'status' || event.state !== 'idle') return
    try {
      session.resetForNewSession('fresh', { append: record => newRecords.push(record) })
    } catch {
      blocked = true
    }
  })
  const turn = await submit('prior-prompt')
  assert.equal(blocked, true)
  assert.equal(oldRecords.at(-1).turnId, turn.turnId)
  assert.deepEqual(newRecords, [])
})
