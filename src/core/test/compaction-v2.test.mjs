import assert from 'node:assert/strict'
import { test } from 'node:test'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Session } from '../../tui/dist/core/session.js'
import { createContextBudgetManager, unfinishedToolCalls } from '../../tui/dist/core/context-budget.js'
import { computeModels, emptyStats, ingestRecord } from '../../tui/dist/tui/diagnostics/stats.js'
import { createSessionTranscript, messagesFromRecords } from '../../tui/dist/storage/session-transcript.js'

const snapshot = { model: 'summary-model', modelId: 'm', baseUrlHost: 'fixture.invalid', capabilities: { tools: true } }
const usage = { inputTokens: 41, outputTokens: 19, cacheReadTokens: 12, cacheWriteTokens: 8 }
const brief = `<summary>
## Goal
Ship the parser
## Constraints & Preferences
Keep the public API
## Progress
### Done
Read parser
### In Progress
Testing
### Blocked
None
## Key Decisions
Use streaming
## Next Steps
Run fixtures
## Critical Context
Parser handles CSV
</summary>`
const text = (id, role, text) => ({ id, role, blocks: [{ type: 'text', text }] })
const call = (id, name, input) => ({ id, role: 'assistant', blocks: [{ type: 'tool_use', id, name, input }] })
const result = (id, content = 'ok', isError = false) => ({
  id: 'result-' + id, role: 'tool', blocks: [{ type: 'tool_result', callId: id, content, isError }]
})
const history = [
  text('u1', 'user', '禁止更改公共接口。'),
  call('r1', 'Read', { file_path: 'a.ts' }), result('r1'),
  call('r2', 'Read', { path: 'b.ts' }), result('r2'),
  call('w', 'Write', { path: 'skip.ts' }), result('w', 'denied', true),
  text('a1', 'assistant', 'Parser handles CSV. ' + 'z'.repeat(2100))
]
function* reply(content = brief, finishReason = 'stop') {
  yield { type: 'text_delta', text: content }
  yield { type: 'usage', usage: { inputTokens: 10 } }
  yield { type: 'message_completed', finishReason, usage }
}
function fixture(t, stream = () => reply(), options = {}) {
  const requests = []
  const records = []
  const events = []
  const session = new Session({
    approval: { async request() { return { outcome: 'deny', via: 'policy' } } },
    provider: { async *stream(request) {
      requests.push(request)
      yield* stream(request, requests.length)
    } },
    resolveSnapshot: () => snapshot,
    transcript: { append: record => records.push(record) },
    contextBudget: { maxTokens: 10000 },
    ...options
  })
  session.on(event => events.push(event))
  session.restoreHistory(history)
  t.after(() => session.dispose())
  return { session, requests, records, events }
}
function billing(records) {
  const stats = emptyStats()
  for (const record of records) ingestRecord(stats, record, { isSubagent: false, sessionId: 'fixture' })
  return computeModels(stats)
}

function submit(session, prompt = 'continue') {
  return new Promise(resolve => {
    const off = session.on(event => {
      if (event.type !== 'turn_finalized') return
      off()
      resolve(event)
    })
    session.submit(prompt)
  })
}

test('AC-08/28 branch handoff remains untrusted context through two compactions and replay', async t => {
  const { session, requests, records } = fixture(t)
  const handoff = { type: 'context', source: 'branch-summary', content: 'Branch summary from left. Preserve migration-481.' }
  const source = [
    { id: 'handoff', role: 'user', blocks: [handoff] },
    { id: 'hook', role: 'user', blocks: [{ type: 'context', source: 'runtime:context', content: 'private-hook-742' }] },
    ...history
  ]
  session.restoreHistory(source)
  const first = await session.compactNow()
  assert.equal(first.ok, true, first.message)
  const prompt = requests[0].messages.at(-1).content
  assert.match(prompt, /branch-summary.*migration-481/s)
  assert.doesNotMatch(prompt, /private-hook-742/)
  const log = source.map(message => ({ type: 'message', ...message })).concat(records)
  const replayed = messagesFromRecords(log)
  assert.deepEqual(replayed.flatMap(message => message.blocks).filter(block => block.type === 'context'), [handoff])
  session.restoreHistory([...replayed, text('latest', 'user', 'continue')])
  const next = await session.compactNow()
  assert.equal(next.ok, true, next.message)
  assert.match(requests[1].messages.at(-1).content, /migration-481/)
  assert.deepEqual(session.history.flatMap(message => message.blocks).filter(block => block.type === 'context'), [handoff])
  await submit(session)
  assert.ok(requests.at(-1).messages.some(m => m.role === 'user' && m.content.includes('migration-481')))
})

test('AC-07/08/28 replay carries the previous brief, constraints, plan, decisions and verified cumulative files', async t => {
  const { session, records, requests } = fixture(t, undefined, { resolvePlanText: () => 'plan-456\nverify-789' })
  const tail = [text('u2', 'user', 'Now implement'), call('e', 'Edit', { file_path: 'a.ts' }), result('e')]
  const source = [...history, ...tail]
  session.restoreHistory(source)
  const before = await session.compactNow()
  assert.equal(before.ok, true, before.message)
  const record = records.at(-1)
  assert.equal(record.firstKeptEntryId, 'u2')
  assert.equal(record.tokensBefore, before.before)
  assert.equal(record.tokensAfter, before.after)
  assert.equal(record.summaryModel, snapshot.model)
  assert.equal(record.version, 2)
  assert.deepEqual(record.usage, usage)
  assert.equal(session.usageTotals.requests, 1)
  assert.equal(session.usageTotals.inputTokens, 61)
  assert.deepEqual(record.readFiles, ['a.ts', 'b.ts'])
  assert.deepEqual(record.modifiedFiles, [])
  assert.equal(JSON.stringify(requests[0].messages).split('Parser handles CSV').length, 2)
  assert.doesNotMatch(JSON.stringify(requests[0].messages), /Now implement/)
  const log = source.map(m => ({ type: 'message', ...m })).concat(records)
  const restored = messagesFromRecords(JSON.parse(JSON.stringify(log)))
  assert.deepEqual(restored, session.history)
  const next = fixture(t, () => reply(brief.replace('Use streaming', 'Use iterators')))
  next.session.restoreHistory([...restored, text('u3', 'user', 'next'), text('a3', 'assistant', 'fine')])
  const second = await next.session.compactNow()
  assert.equal(second.ok, true, second.message)
  const wire = JSON.stringify(next.requests[0].messages)
  assert.match(wire, /Use streaming/)
  assert.match(wire, /Now implement/)
  const latest = next.records.at(-1)
  assert.deepEqual(latest.readFiles, ['b.ts'])
  assert.deepEqual(latest.modifiedFiles, ['a.ts'])
  const view = JSON.stringify(next.session.history)
  for (const fact of ['Use streaming', 'Use iterators', '禁止更改公共接口', 'plan-456', 'verify-789'])
    assert.ok(view.includes(fact), fact)
  assert.equal(view.split('<compacted_summary>').length, 2)
})

test('AC-28 a fresh process can reconstruct the effective projection and billing metadata from the raw JSONL', async t => {
  const home = mkdtempSync(join(tmpdir(), 'budingx-compact-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const transcript = createSessionTranscript({ home, sessionId: 'fixture' })
  const source = [...history, text('active', 'user', 'new task'), text('reply', 'assistant', 'checking')]
  for (const message of source) transcript.append({ type: 'message', ...message })
  const { session } = fixture(t, undefined, { transcript })
  session.restoreHistory(source)
  const answer = await session.compactNow()
  assert.equal(answer.ok, true, answer.message)
  const storage = new URL('../../tui/dist/storage/session-transcript.js', import.meta.url)
  const script = `
    import { createSessionTranscript, messagesFromRecords } from '${storage.href}'
    const { records } = createSessionTranscript({ home: process.argv[1], sessionId: 'fixture' }).read()
    process.stdout.write(JSON.stringify({
      messages: messagesFromRecords(records), raw: records.filter(r => r.type === 'message').length, last: records.at(-1)
    }))
  `
  const child = spawnSync(process.execPath, ['--input-type=module', '-e', script, home], { encoding: 'utf8' })
  assert.equal(child.status, 0, child.stderr)
  const { messages, raw, last } = JSON.parse(child.stdout)
  assert.equal(raw, source.length)
  assert.deepEqual(messages, session.history)
  assert.equal(last.firstKeptEntryId, 'active')
  assert.deepEqual(last.usage, usage)
  assert.deepEqual(last.readFiles, ['a.ts', 'b.ts'])
})

test('AC-27 split a long turn only at a safe assistant step, including parallel and unknown results', () => {
  const first = call('one', 'Read', { path: 'x' })
  first.blocks.push(...call('lost', 'Write', { path: 'y' }).blocks)
  const recent = call('two', 'Edit', { path: 'z' })
  const messages = [text('u', 'user', 'review'), first, result('one', 'a'.repeat(6000)), recent, result('two')]
  const compact = createContextBudgetManager().compact({ messages, maxTokens: 1000, summaryText: brief }, [])
  assert.equal(compact.compacted, true)
  assert.deepEqual(compact.messages.slice(-2), [recent, result('two')])
  assert.deepEqual(compact.artifacts.droppedIds, ['u', 'one', 'result-one'])
  const unknown = compact.messages.flatMap(m => m.blocks).find(b => b.callId === 'lost')
  assert.equal(unknown.isError, true)
  assert.match(unknown.content, /未知/)
  const interleaved = [messages[0], first, recent, result('one', 'a'.repeat(6000)), result('two')]
  assert.equal(createContextBudgetManager().compact({ messages: interleaved, maxTokens: 1000 }, []).compacted, false)
})

test('AC-27 a later turn reusing the ID of an interrupted write cannot settle it', async t => {
  const { session, records } = fixture(t)
  const source = [
    text('q1', 'user', 'write'), call('same', 'Write', { path: 'pending.txt' }),
    text('q2', 'user', 'read'), { ...call('same', 'Read', { path: 'read.txt' }), id: 'second' },
    result('same'), text('q3', 'user', 'next')
  ]
  const unknown = [{ callId: 'same', name: 'Write' }]
  assert.deepEqual(unfinishedToolCalls(source), unknown)
  session.restoreHistory(source)
  const compacted = await session.compactNow()
  assert.equal(compacted.ok, true, compacted.message)
  const record = records.at(-1)
  assert.deepEqual(record.readFiles, ['read.txt'])
  assert.deepEqual(record.modifiedFiles, [])
  assert.deepEqual(unfinishedToolCalls(session.history), unknown)
  const carried = record.synthetic.flatMap(message => message.blocks)
  assert.equal(carried.find(block => block.type === 'tool_use').name, 'Write')
  assert.equal(carried.find(block => block.type === 'tool_result').isError, true)
})

test('AC-27 a result without a call in its own turn cannot validate an earlier interrupted write', async t => {
  const { session, requests } = fixture(t)
  const source = [
    text('q1', 'user', 'write'), call('same', 'Write', { path: 'pending.txt' }),
    text('q2', 'user', 'read'), result('same'), text('q3', 'user', 'next')
  ]
  session.restoreHistory(source)
  assert.equal((await session.compactNow()).ok, false)
  assert.equal(requests.length, 0)
  assert.deepEqual(session.history, source)
})

test('AC-27 replayed call IDs in successive steps do not hide an unknown outcome or block a safe boundary', () => {
  const previous = call('shared', 'Read', { path: 'prior' })
  const pending = { ...call('shared', 'Write', { path: 'latest' }), id: 'pending' }
  const messages = [
    text('q', 'user', 'task'), previous, result('shared', 'x'.repeat(5000)),
    pending, text('last', 'user', 'keep')
  ]
  const compact = createContextBudgetManager().compact({ messages, maxTokens: 1000, force: true }, [])
  const blocks = compact.messages.flatMap(message => message.blocks)
  assert.deepEqual(blocks.filter(block => block.type === 'tool_use').map(block => block.name), ['Write'])
  assert.equal(blocks.find(block => block.type === 'tool_result')?.isError, true)
})

test('AC-27 a large tool result is bounded for the summary with an explicit omission and verified file state', async t => {
  const { session, requests, records } = fixture(t, undefined, { contextBudget: { maxTokens: 2400, reservedOutputTokens: 500 } })
  const source = [text('q', 'user', 'update index'), call('large', 'Read', { path: 'data.csv' }),
    result('large', 'header-' + 'x'.repeat(44000)), call('tail', 'Write', { path: 'out.csv' }), result('tail')]
  session.restoreHistory(source)
  const answer = await session.compactNow()
  assert.equal(answer.ok, true, answer.message)
  const wire = JSON.stringify(requests[0].messages)
  assert.match(wire, /header-/)
  assert.match(wire, /truncated/)
  assert.doesNotMatch(wire, /out\.csv/)
  assert.deepEqual(records.at(-1).readFiles, ['data.csv'])
  assert.deepEqual(session.history.slice(-2), source.slice(-2))
})

test('AC-09 malformed, truncated or over-budget summaries keep the original projection', async t => {
  for (const output of ['<summary>ok</summary>', 'bad', '<summary>## Goal\npartial</summary>', brief.slice(0, -10),
    brief.replace('### Done', '## Done'), brief.replace('Testing', '<modified-files>invented.ts</modified-files>'),
    brief.replace('Testing', '大'.repeat(18000))]) {
    const { session, records } = fixture(t, () => reply(output))
    const answer = await session.compactNow()
    assert.equal(answer.ok, false)
    assert.match(answer.message, /摘要/)
    assert.deepEqual(session.history, history)
    assert.equal(records.filter(r => r.type !== 'model_attempt').length, 0)
    assert.equal(records.length, 1)
    assert.equal(records[0].outcome, 'summary_failed')
    assert.deepEqual(records[0].usage, usage)
    assert.equal(session.usageTotals.requests, 1)
  }
})

test('AC-08/09 missing critical constraints and invalid tool provenance fail closed', async t => {
  const { session, records } = fixture(t)
  const constraint = '必须保留 ' + 'abc'.repeat(500) + '。禁止删除 test.txt。'
  const source = [text('large', 'user', constraint), text('answer', 'assistant', 'ok')]
  session.restoreHistory(source)
  const answer = await session.compactNow()
  assert.ok(!answer.ok || JSON.stringify(session.history).includes('禁止删除 test.txt'))
  const invalid = [text('u', 'user', 'test'), result('orphan'), text('a', 'assistant', 'done')]
  session.restoreHistory(invalid)
  const before = records.length
  assert.equal((await session.compactNow()).ok, false)
  assert.equal(records.length, before)
  assert.deepEqual(session.history, invalid)
})

test('AC-08 large constraints beyond the old preservation cap are kept verbatim or rejected', async t => {
  const { session } = fixture(t, undefined, { contextBudget: { maxTokens: 1600, reservedOutputTokens: 250 } })
  const source = [text('u', 'user', '必须保留 ' + 'a'.repeat(1460) + '。不得推送。'), text('a', 'assistant', 'ok')]
  session.restoreHistory(source)
  const answer = await session.compactNow()
  assert.equal(answer.ok, true, answer.message)
  assert.match(JSON.stringify(session.history), /不得推送。/)
})

test('AC-08/09 a legacy paragraph cannot replace an existing structured brief', async t => {
  const { session, records } = fixture(t, (request, index) => reply(index === 1 ? brief : '<summary>short</summary>'))
  assert.equal((await session.compactNow()).ok, true)
  const source = [...session.history, text('u2', 'user', 'Continue'), text('a2', 'assistant', 'running')]
  session.restoreHistory(source)
  assert.equal((await session.compactNow()).ok, false)
  assert.deepEqual(session.history, source)
  assert.equal(records.filter(r => r.type === 'compaction').length, 1)
  assert.equal(records.filter(r => r.outcome === 'summary_failed').length, 1)
})

test('AC-09 transactional compaction persists before publishing and can be retried', async t => {
  let fail = true
  const order = []
  const { session } = fixture(t, undefined, { transcript: { append(record) {
    if (fail) throw new Error('disk full')
    order.push(record.type)
  } } })
  session.on(event => { if (event.type === 'context_compacted') order.push(event.type) })
  assert.equal((await session.compactNow()).ok, false)
  assert.deepEqual(session.history, history)
  assert.deepEqual(order, [])
  fail = false
  assert.equal((await session.compactNow()).ok, true)
  assert.deepEqual(order, ['compaction', 'context_compacted'])
})

test('AC-09 cancellation and timeout stop waiting even for a provider ignoring AbortSignal', async t => {
  for (const cancel of [true, false]) {
    const controller = new AbortController()
    const { session, requests } = fixture(t, async function* () {
      if (cancel) controller.abort()
      await new Promise(resolve => setTimeout(resolve, 120))
      yield* reply()
    }, { contextBudget: { maxTokens: 10000, summaryTimeoutMs: 20 } })
    const answer = await session.compactNow(undefined, controller.signal)
    assert.equal(answer.ok, false)
    assert.match(answer.message, cancel ? /取消/ : /超时/)
    assert.ok(requests[0].signal.aborted)
    assert.deepEqual(session.history, history)
  }
})

test('AC-11 manual budget includes transient memory while summary and transcript exclude its content', async t => {
  let content = 'prior-memory'
  const memory = {
    snapshot: () => ({ content, tokens: 10, workingTokens: 0, count: 1, hash: 'hash', truncated: false, reason: 'fixture' }),
    propose() {},
    record() {}
  }
  const { session, requests, records } = fixture(t, (request, index) => reply(index === 1 ? brief : 'done'), { memory })
  const before = session.contextCheckpoint()
  const answer = await session.compactNow()
  assert.equal(answer.ok, true, answer.message)
  assert.equal(answer.before, before.pressure)
  assert.doesNotMatch(JSON.stringify(requests[0]), /prior-memory/)
  assert.doesNotMatch(JSON.stringify(records), /prior-memory/)
  content = 'refreshed-memory'
  await submit(session)
  assert.ok(requests.at(-1).messages.some(m => m.role === 'user' && m.content === content))
})

test('AC-09/10 preflight uses the live target window and rejects oversized indivisible input before dispatch', async t => {
  const contextBudget = { maxTokens: 10000 }
  const { session, requests } = fixture(t, undefined, { contextBudget })
  session.restoreHistory([text('u', 'user', 'x'.repeat(8000)), text('a', 'assistant', 'done')])
  contextBudget.maxTokens = 1000
  const answer = await session.compactNow()
  assert.equal(answer.ok, false)
  assert.equal(requests.length, 0)
  assert.equal(session.history[0].id, 'u')
})

test('AC-27/11 very long tool turn uses bounded incremental summaries and resumes at the latest complete step', async t => {
  let rules = 'initial-rules'
  const { session, requests, records } = fixture(t, function* (request) {
    if (JSON.stringify(request.messages).includes('<conversation>')) yield* reply()
    else yield* reply('done')
  }, {
    resolveSystemContext: () => ({ key: rules, text: rules }),
    contextBudget: { maxTokens: 1800, reservedOutputTokens: 300 }
  })
  const steps = [text('u', 'user', '必须保留 API')]
  for (let i = 0; i < 6; i++) steps.push(call('read-' + i, 'Read', { path: i + '.ts' }), result('read-' + i, 'x'.repeat(2000)))
  session.restoreHistory(steps)
  const answer = await session.compactNow()
  assert.equal(answer.ok, true, answer.message)
  assert.ok(requests.length > 1)
  assert.match(JSON.stringify(requests[1].messages), /Use streaming/)
  const compact = records.at(-1)
  assert.ok(compact.firstKeptEntryId.startsWith('read-'))
  assert.equal(compact.details.requests, requests.length)
  assert.equal(compact.usage.inputTokens, requests.length * 41)
  assert.equal(compact.usage.cacheReadTokens, requests.length * 12)
  assert.equal(compact.usage.cacheWriteTokens, requests.length * 8)
  assert.equal(compact.usage.outputTokens, requests.length * 19)
  assert.equal(session.usageTotals.requests, requests.length)
  assert.equal(billing(records)[0].input, requests.length * 61)
  assert.equal(billing(records)[0].output, requests.length * 19)
  assert.deepEqual(session.history.slice(-2), steps.slice(-2))
  rules = 'new-rules'
  await submit(session)
  assert.match(JSON.stringify(requests.at(-1).messages), /new-rules/)
})

test('AC-09 failed automatic summary never falls back to silent deletion', async t => {
  const { session, records } = fixture(t, function* (request) {
    if (JSON.stringify(request.messages).includes('<conversation>'))
      yield { type: 'failed', error: { class: 'network', code: 'fixture', message: 'offline', retryable: true } }
    else yield* reply('done')
  }, { contextBudget: { maxTokens: 1800 } })
  session.restoreHistory([...history, text('u2', 'user', 'new'), text('a2', 'assistant', 'y'.repeat(1300))])
  await submit(session)
  assert.ok(session.history.some(m => m.id === 'u1'))
  assert.ok(!records.some(r => r.type === 'compaction'))
})

test('AC-09/28 failed automatic summary and main request are both billed in /stats', async t => {
  const { session, records } = fixture(t, function* (request, index) {
    yield { type: 'text_delta', text: index === 1 ? 'malformed-summary-123' : 'done' }
    yield { type: 'message_completed', finishReason: 'stop', usage: { inputTokens: index === 1 ? 20 : 30 } }
  }, { contextBudget: { maxTokens: 1500, reservedOutputTokens: 300 } })
  assert.equal((await submit(session)).outcome, 'completed')
  assert.equal(session.usageTotals.inputTokens, 50)
  assert.equal(billing(records)[0].input, 50)
  const failed = records.filter(r => r.type === 'model_attempt')
  assert.equal(failed.length, 1)
  assert.equal(failed[0].outcome, 'summary_failed')
  assert.equal(failed[0].model, snapshot.model)
  assert.deepEqual(failed[0].usage, { inputTokens: 20 })
  assert.deepEqual(failed[0].blocks, [])
  assert.doesNotMatch(JSON.stringify(records), /malformed-summary-123/)
})

test('AC-09/28 a failed second segment bills the completed segment and the partial usage once', async t => {
  const { session, requests, records } = fixture(t, function* (request, index) {
    if (index === 1) return yield* reply()
    yield { type: 'usage', usage: { inputTokens: 12, outputTokens: 4 } }
    yield { type: 'failed', error: { class: 'network', code: 'fixture', message: 'offline', retryable: true } }
  }, { contextBudget: { maxTokens: 1800, reservedOutputTokens: 300 } })
  const source = [text('start', 'user', 'inspect the files')]
  for (let i = 0; i < 6; i++) source.push(call('r' + i, 'Read', { path: i + '.ts' }), result('r' + i, 'x'.repeat(2000)))
  session.restoreHistory(source)
  assert.equal((await session.compactNow()).ok, false)
  assert.equal(requests.length, 2)
  assert.deepEqual(session.history, source)
  assert.equal(records.filter(record => record.type === 'compaction').length, 0)
  assert.deepEqual(records.map(r => [r.type, r.outcome, r.usage]), [
    ['model_attempt', 'summary_failed', usage],
    ['model_attempt', 'summary_failed', { inputTokens: 12, outputTokens: 4 }]
  ])
  assert.equal(billing(records)[0]?.input, 73)
  assert.equal(billing(records)[0].output, 23)
  assert.equal(session.usageTotals.inputTokens, 73)
  assert.equal(session.usageTotals.outputTokens, 23)
})

test('AC-29 length keeps partial text but charges only one record with or without recovery', async t => {
  for (const budget of [undefined, { maxTokens: 10000 }]) {
    const { session, records } = fixture(t, function* () {
      yield { type: 'text_delta', text: 'partial' }
      yield { type: 'message_completed', finishReason: 'length', usage: { inputTokens: 10, outputTokens: 3 } }
    }, { contextBudget: budget })
    session.restoreHistory([])
    assert.equal((await submit(session)).outcome, 'length_capped')
    assert.equal(messagesFromRecords(records).at(-1).blocks[0].text, 'partial')
    assert.equal(billing(records)[0].input, 10)
    assert.equal(billing(records)[0].output, 3)
    const charged = records.filter(r => (r.type === 'model_attempt' || r.type === 'message') && r.usage)
    assert.deepEqual(charged.map(r => r.type), [budget ? 'model_attempt' : 'message'])
  }
})

test('AC-29 recovery accounts for failed input, summary and successful retry exactly once', async t => {
  const { session, records } = fixture(t, function* (request, index) {
    if (index === 1) {
      yield { type: 'usage', usage: { inputTokens: 5 } }
      yield { type: 'failed', error: { class: 'context_overflow', code: 'full', message: 'full', retryable: false } }
    } else yield* reply(index === 2 ? brief : 'resolved')
  })
  const done = await submit(session)
  assert.equal(done.outcome, 'completed')
  assert.equal(session.usageTotals.requests, 3)
  assert.equal(session.usageTotals.inputTokens, 127)
  assert.equal(session.usageTotals.outputTokens, 38)
  assert.equal(billing(records)[0].input, 127)
  assert.equal(billing(records)[0].output, 38)
  assert.equal(records.filter(r => r.type === 'turn').length, 1)
})

test('AC-29 a truncated tool call is never executed, even after the retry', async t => {
  let executed = 0
  const { session, records } = fixture(t, function* (request) {
    if (JSON.stringify(request.messages).includes('<conversation>')) return yield* reply()
    yield { type: 'tool_call_delta', callId: 'call', nameDelta: 'Write', argsDelta: '{}' }
    yield { type: 'message_completed', finishReason: 'length', usage }
  }, { tools: [{ name: 'Write', description: 'write', summary: 'write', execute() { executed++ } }] })
  const done = await submit(session)
  assert.equal(done.outcome, 'length_capped')
  assert.equal(executed, 0)
  assert.equal(records.filter(r => r.type === 'model_attempt').length, 2)
  assert.ok(!records.some(r => r.type === 'tool_step'))
})

for (const terminal of ['length', 'context_overflow']) {
  test('AC-29 ' + terminal + ' persists and publishes before compaction, retries once without draining queued input', async t => {
    const order = []
    const { session, requests } = fixture(t, function* (request) {
      if (JSON.stringify(request.messages).includes('<conversation>')) {
        order.push('summary')
        yield* reply()
        return
      }
      order.push('main')
      if (order.length === 1) {
        session.submit('queued A')
        session.submit('queued B')
      }
      if (terminal === 'length') yield* reply('partial', 'length')
      else yield { type: 'failed', error: { class: terminal, code: 'fixture', message: 'full', retryable: false } }
    }, { transcript: { append(record) {
      if (record.type === 'model_attempt') order.push(record.outcome)
      if (record.type === 'compaction') order.push('persist')
    } }, queueAutostartMs: 5000 })
    session.on(event => {
      if (event.type === 'notice' && event.code === 'context_overflow') order.push('notice')
      if (event.type === 'context_compacted') order.push('applied')
    })
    const done = await submit(session)
    assert.deepEqual(order.slice(0, 7), ['main', terminal, 'notice', 'summary', 'persist', 'applied', 'main'])
    assert.equal(requests.length, 3)
    assert.equal(done.outcome, terminal === 'length' ? 'length_capped' : 'error')
    assert.deepEqual(session.queuedInputs.map(input => input.text), ['queued A', 'queued B'])
    const retry = JSON.stringify(requests.at(-1).messages)
    assert.doesNotMatch(retry, /partial|queued A|queued B/)
    assert.match(retry, /continue/)
  })
}
