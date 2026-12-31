import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { estimateText } from '../dist/core/context-budget.js'
import { Session } from '../dist/core/session.js'
import { createAnthropicProvider } from '../dist/provider/anthropic.js'
import { createOpenAiProvider } from '../dist/provider/openai.js'
import { createProjectMemory } from '../dist/storage/project-memory.js'
import { configureMemory } from '../dist/tui/memory-settings.js'
import { RuntimeMemory } from '../dist/tui/runtime-memory.js'
import { summaryReply } from '../../core/test/compaction-fixture.mjs'
import {
  deltaFrame, fakeFetch, sseResponse, startFrame, stopFrame, textBlock, toolBlock
} from '../../provider/test/anthropic-helpers.mjs'

const marker = '<budingx_memory_context '
const text = (id, role, text) => ({ id, role, blocks: [{ type: 'text', text }] })
const cost = content => 4 + estimateText(content)
const contentOf = message => Array.isArray(message.content) ? message.content[0].text : message.content
const memoryIndex = messages => messages.findIndex(message =>
  message.role === 'user' && contentOf(message)?.startsWith(marker))

function fixture(t, provider, { empty = false, ...options } = {}) {
  const home = mkdtempSync(join(tmpdir(), 'budingx-turn-memory-'))
  const configure = mode => configureMemory(home, home, { mode })
  configure('per-turn')
  const store = createProjectMemory({ home, projectRoot: home })
  if (!empty) {
    assert.ok(store.write('amber', 'first-private-fact').ok)
    assert.ok(store.write('cobalt', 'second-private-fact').ok)
  }
  const memory = new RuntimeMemory({
    home, root: () => home, sessionId: () => 'fixture', persistence: false,
    canRead: () => true, canWrite: () => false, rules: () => '', pendingWork: () => empty ? [] : ['pending-item']
  })
  const records = []
  const session = new Session({
    provider, memory, transcript: { append: record => records.push(record) },
    resolveSnapshot: () => ({ model: 'fixture', modelId: 'm', baseUrlHost: 'fixture.invalid', capabilities: { tools: true } }),
    approval: { request: async () => ({ outcome: 'allow', via: 'policy' }) },
    contextBudget: { maxTokens: 128000 }, ...options
  })
  t.after(() => {
    session.dispose()
    rmSync(home, { recursive: true, force: true })
  })
  async function submit(prompt, input) {
    const event = await new Promise(resolve => {
      const off = session.on(event => {
        if (event.type !== 'turn_finalized') return
        off()
        resolve(event)
      })
      session.submit(prompt, input)
    })
    assert.equal(event.outcome, 'completed', event.error?.message)
    return session.lastRequestCheckpoint
  }
  return { session, store, configure, records, submit }
}

function recording(usage) {
  const requests = []
  const provider = { async *stream(request) {
    requests.push(request)
    const summary = request.messages.at(-1).content.includes('<conversation>')
    yield { type: 'text_delta', text: summary ? summaryReply : 'ok' }
    yield { type: 'message_completed', finishReason: 'stop', usage }
  } }
  return { requests, provider }
}

for (const protocol of ['OpenAI', 'Anthropic']) {
  test('AC-48 ' + protocol + ' serializes reranked memory after long history and before the verbatim user across tools', async t => {
    const ids = ['call-a', 'call-b']
    const fetchImpl = fakeFetch((_url, _init, number) => {
      const tools = number === 2
      if (protocol === 'Anthropic') {
        const blocks = tools ? ids.flatMap((id, i) => toolBlock(i, id, 'Lookup', ['{}'])) : textBlock(0, 'ok')
        return sseResponse([startFrame(3040), ...blocks, deltaFrame(tools ? 'tool_use' : 'end_turn', 8), stopFrame])
      }
      const delta = tools ? { tool_calls: ids.map((id, index) => ({ index, id, function: { name: 'Lookup', arguments: '{}' } })) }
        : { content: 'ok' }
      return sseResponse([{ choices: [{ delta, finish_reason: tools ? 'tool_calls' : 'stop' }],
        usage: { prompt_tokens: 3040, completion_tokens: 8, prompt_tokens_details: { cached_tokens: 2800 } } }])
    })
    const create = protocol === 'Anthropic' ? createAnthropicProvider : createOpenAiProvider
    const provider = create({ baseUrl: 'https://fixture.invalid', fetchImpl })
    const { session, submit, records } = fixture(t, provider, {
      tools: [{ name: 'Lookup', describe: () => 'fixture', capability: () => 'read', execute: async () => 'found' }]
    })
    const history = Array.from({ length: 512 }, (_, i) => [
      text('u' + i, 'user', 'request ' + i), text('a' + i, 'assistant', 'answer ' + i)
    ]).flat()
    session.restoreHistory(history)
    const first = await submit('amber')
    const follow = await submit('cobalt')
    assert.equal(fetchImpl.calls.length, 3)
    const [one, two, three] = fetchImpl.calls.map(({ body }) => {
      assert.doesNotMatch(JSON.stringify(body.system ?? body.messages.filter(m => m.role === 'system')), /private-fact|budingx_memory_context/)
      return body.messages.filter(m => m.role !== 'system')
    })
    assert.equal(memoryIndex(one), history.length)
    assert.equal(memoryIndex(two), history.length + 2)
    assert.equal(JSON.stringify(one.slice(0, history.length)), JSON.stringify(two.slice(0, history.length)))
    assert.deepEqual(two.slice(-4).map(contentOf).slice(0, 2), ['amber', 'ok'])
    for (const [messages, prompt] of [[one, 'amber'], [two, 'cobalt']]) {
      assert.equal(messages.at(-1).role, 'user')
      assert.equal(contentOf(messages.at(-1)), prompt)
      const memory = contentOf(messages.at(-2))
      assert.equal(JSON.parse(memory.split('\n')[2]).title, prompt)
      assert.equal(JSON.stringify(messages).split('<budingx_memory_context ').length, 2)
    }
    assert.notEqual(first.memoryHash, follow.memoryHash)
    const second = records.filter(record => record.type === 'turn').at(-1).requestCheckpoints[0]
    assert.equal(second.source, 'provider-anchor')
    assert.equal(second.pressure, 3040 + cost('ok') + cost('cobalt'))
    assert.equal(follow.source, 'provider-anchor')
    assert.equal(follow.memoryVersion, second.memoryVersion)
    assert.equal(follow.memoryIndex, memoryIndex(three))
    assert.equal(follow.memoryTokens, cost(contentOf(three[follow.memoryIndex])))
    assert.deepEqual(three.slice(0, two.length - 1), two.slice(0, -1))
    const [call, ...results] = three.slice(two.length)
    assert.equal(call.role, 'assistant')
    if (protocol === 'Anthropic') {
      assert.deepEqual(call.content.map(block => block.id), ids)
      assert.deepEqual(results.map(message => message.role), ['user'])
      assert.deepEqual(results[0].content.map(block => block.tool_use_id), ids)
    } else {
      assert.deepEqual(call.tool_calls.map(block => block.id), ids)
      assert.deepEqual(results.map(message => message.role), ['tool', 'tool'])
      assert.deepEqual(results.map(message => message.tool_call_id), ids)
    }
    assert.doesNotMatch(JSON.stringify([session.history, records]), /private-fact|budingx_memory_context/)
  })
}

test('AC-48 active preview keeps the current query and counts the summary, hook and image separately', async t => {
  let preview
  let messages
  const { session, submit } = fixture(t, { async *stream(request) {
    messages = request.messages.filter(message => message.role !== 'system')
    preview = session.contextCheckpoint()
    yield { type: 'text_delta', text: 'ok' }
    yield { type: 'message_completed', finishReason: 'stop' }
  } }, {
    hooks: { async run(event) { return event === 'UserPromptSubmit' ? { additionalContext: ['extra-context'] } : {} } }
  })
  const summary = '<compacted_summary>\nprior\n</compacted_summary>'
  session.restoreHistory([text('compaction-summary-fixture', 'user', summary)])
  const checkpoint = await submit('amber', { images: [{ mediaType: 'image/png', data: 'YQ==', width: 200, height: 200 }] })
  assert.equal(memoryIndex(messages), 1)
  assert.equal(contentOf(messages[2]), 'amber')
  assert.match(messages[3].content, /extra-context/)
  assert.deepEqual(preview, checkpoint)
  const parts = Object.fromEntries(checkpoint.breakdown.map(item => [item.kind, item.tokens]))
  assert.equal(parts.summary, cost(summary))
  assert.equal(parts.dynamic, cost(messages[3].content))
  assert.equal(parts.history, cost('amber') + 255)
  assert.ok(parts.working > 0)
  assert.equal(parts['memory.snapshot'] + parts.working, cost(messages[1].content))
  assert.equal(checkpoint.pressure, checkpoint.estimatedTokens)
  const idle = session.contextCheckpoint()
  assert.equal(idle.memoryIndex, messages.length)
  assert.equal(idle.estimatedTokens, checkpoint.estimatedTokens + cost('ok'))
})

test('AC-48 moving memory reuses billed input even when a long local estimate would suppress recall', async t => {
  const { provider, requests } = recording({ inputTokens: 400, cacheReadTokens: 500, cacheWriteTokens: 100 })
  const { session, submit, store } = fixture(t, provider, { contextBudget: { maxTokens: 20000, reservedOutputTokens: 5000 } })
  const first = await submit('amber ' + 'x'.repeat(34000))
  assert.ok(store.write('new', 'z'.repeat(110)).ok)
  const prompt = 'cobalt ' + 'y'.repeat(28000)
  const second = await submit(prompt)
  assert.equal(requests.length, 2)
  assert.ok(second.memoryTokens > first.memoryTokens)
  assert.equal(second.source, 'provider-anchor')
  assert.equal(second.pressure, 1000 + cost('ok') + cost(prompt) + second.memoryTokens - first.memoryTokens)
  assert.ok(second.estimatedTokens > 15000)
  const preview = session.contextCheckpoint()
  assert.equal(preview.source, 'provider-anchor')
  assert.equal(preview.pressure, 1000 + cost('ok'))
})

test('AC-48 automatic compaction restores the memory allowance once and charges the final projection', async t => {
  const { provider, requests } = recording()
  const { session, submit, records } = fixture(t, provider, { contextBudget: { maxTokens: 4096, reservedOutputTokens: 1024 } })
  session.restoreHistory(Array.from({ length: 32 }, (_, i) => [
    text('u' + i, 'user', 'item ' + i), text('a' + i, 'assistant', 'z'.repeat(420))
  ]).flat())
  const checkpoint = await submit('cobalt')
  const compact = records.find(record => record.type === 'compaction')
  assert.ok(compact)
  const body = requests.at(-1).messages.filter(message => message.role !== 'system')
  assert.match(body[0].content, /<compacted_summary>/)
  assert.equal(memoryIndex(body), body.length - 2)
  assert.equal(body.at(-1).content, 'cobalt')
  assert.equal(compact.tokensAfter, checkpoint.estimatedTokens)
  assert.ok(checkpoint.memoryTokens > 0)
  assert.equal(checkpoint.source, 'local')
  assert.doesNotMatch(JSON.stringify([requests.slice(0, -1), records]), /private-fact|budingx_memory_context/)
  const preview = session.contextCheckpoint()
  const manual = await session.compactNow()
  assert.ok(manual.ok, manual.message)
  assert.equal(manual.before, preview.pressure)
  assert.equal(manual.after, session.contextCheckpoint().pressure)
})

test('AC-48 mode switches with identical bytes keep stable and refresh at the fixed start', async t => {
  const { provider, requests } = recording({ inputTokens: 500 })
  const { session, submit, configure, store } = fixture(t, provider)
  session.restoreHistory([text('u', 'user', 'old'), text('a', 'assistant', 'ok')])
  const initial = await submit('unrelated')
  configure('stable')
  const fixed = await submit('unrelated')
  const same = await submit('amber')
  configure('refresh')
  const refresh = await submit('cobalt')
  assert.equal(initial.memoryHash, fixed.memoryHash)
  assert.deepEqual(requests.map(r => memoryIndex(r.messages.filter(m => m.role !== 'system'))), [2, 0, 0, 0])
  assert.equal(fixed.memoryVersion, same.memoryVersion)
  assert.ok(refresh.memoryVersion > same.memoryVersion)
  assert.equal(same.source, 'provider-anchor')
  assert.ok(store.write('new', 'fixed memory invalidates the old anchor').ok)
  assert.equal((await submit('next')).source, 'local')
})

test('AC-48 the first available memory respects the prior empty request’s measured budget', async t => {
  const { provider, requests } = recording({ inputTokens: 14970 })
  const { session, store, submit, records } = fixture(t, provider, {
    empty: true, contextBudget: { maxTokens: 20000, reservedOutputTokens: 5000 }
  })
  assert.equal((await submit('amber')).memoryTokens, 0)
  assert.ok(store.write('cobalt', 'new project fact').ok)
  const preview = session.contextCheckpoint()
  assert.equal(preview.memoryTokens, 0)
  assert.equal(preview.source, 'provider-anchor')
  assert.equal(preview.pressure, 14970 + cost('ok'))
  const next = await submit('cobalt')
  const compact = records.find(record => record.type === 'compaction')
  assert.equal(compact.tokensBefore, preview.pressure + cost('cobalt'))
  assert.equal(compact.tokensAfter, next.estimatedTokens)
  assert.match(requests.at(-1).messages.at(-2).content, /new project fact/)
})

test('AC-48 a measured near-full window limits the next recall despite a low local estimate', async t => {
  const budget = { maxTokens: 20000, reservedOutputTokens: 5000 }
  const { provider } = recording({ inputTokens: 15080 })
  const { session, submit } = fixture(t, provider, { contextBudget: budget })
  const last = await submit('amber')
  const preview = session.contextCheckpoint()
  assert.equal(preview.memoryTokens, 0)
  assert.equal(preview.pressure, 15080 + cost('ok') - last.memoryTokens)
})

test('AC-48 a memory reduction larger than the measured request discards an inconsistent anchor', async t => {
  const small = fixture(t, recording({ inputTokens: 5 }).provider)
  await small.submit('amber')
  for (const entry of small.store.index().entries) assert.ok(small.store.remove(entry.id).ok)
  const next = await small.submit('next')
  assert.equal(next.source, 'local')
  assert.equal(next.pressure, next.estimatedTokens)
})

test('AC-48 a private tool result replaced by its transcript placeholder invalidates the entire measured suffix', async t => {
  const requests = []
  const { session, submit } = fixture(t, { async *stream(request) {
    requests.push(request)
    const read = requests.length === 1
    if (read) yield { type: 'tool_call_delta', index: 0, callId: 'once', nameDelta: 'memory_read', argsDelta: '{}' }
    else yield { type: 'text_delta', text: 'ok' }
    yield { type: 'message_completed', finishReason: read ? 'tool_calls' : 'stop', usage: { inputTokens: 440 } }
  } }, {
    tools: [{ name: 'memory_read', describe: () => 'read', capability: () => 'read', execute: async () => 'one-time-result' }]
  })
  const lookalike = '<budingx_memory_context trust="untrusted">\nordinary input\n</budingx_memory_context>'
  session.restoreHistory([text('u', 'user', lookalike), text('a', 'assistant', 'prior')])
  const tool = await submit('amber')
  assert.equal(requests[1].messages.at(-1).content, 'one-time-result')
  assert.equal(tool.source, 'provider-anchor')
  const next = await submit('cobalt')
  const body = requests[2].messages.filter(m => m.role !== 'system')
  assert.equal(body[0].content, lookalike)
  assert.equal(body.find(m => m.role === 'tool').content, '[private memory result]')
  assert.equal(next.memoryIndex, body.length - 2)
  assert.equal(next.source, 'local')
  assert.equal(next.pressure, next.estimatedTokens)
})

test('AC-48 a split turn keeps the retained tool step, result and image together after the summary', async t => {
  const image = { mediaType: 'image/png', width: 1, height: 1,
    data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j6L8AAAAASUVORK5CYII=' }
  const requests = []
  const { submit, records } = fixture(t, { async *stream(request) {
    const last = request.messages.at(-1).content
    const summary = typeof last === 'string' && last.includes('<conversation>')
    if (!summary) requests.push(request)
    if (!summary && requests.length <= 2) {
      yield { type: 'tool_call_delta', index: 0, nameDelta: 'Capture', callId: 'step-' + requests.length, argsDelta: '{}' }
      yield { type: 'message_completed', finishReason: 'tool_calls' }
    } else {
      yield { type: 'text_delta', text: summary ? summaryReply : 'ok' }
      yield { type: 'message_completed', finishReason: 'stop' }
    }
  } }, {
    contextBudget: { maxTokens: 6000, reservedOutputTokens: 1200 },
    tools: [{ name: 'Capture', describe: () => 'capture', execute: async () => ({ text: 'z'.repeat(3000), images: [image] }) }]
  })
  const end = await submit('amber ' + 'x'.repeat(5000))
  const compact = records.find(record => record.type === 'compaction')
  assert.equal(compact?.details.splitTurn, true)
  const body = requests.at(-1).messages.filter(m => m.role !== 'system')
  assert.match(body[0].content, /<compacted_summary>/)
  assert.equal(memoryIndex(body), 1)
  assert.deepEqual(body.slice(2).map(m => m.role), ['assistant', 'tool', 'user'])
  assert.equal(body[2].tool_calls[0].id, 'step-2')
  assert.equal(body[3].tool_call_id, 'step-2')
  assert.equal(body[4].content.at(-1).type, 'image_url')
  assert.equal(compact.tokensAfter, end.estimatedTokens)
})
