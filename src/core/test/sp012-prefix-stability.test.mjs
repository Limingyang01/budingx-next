// SP012 0.12.2 · prefix stability / tool stability / compaction reuse
// (PC-04, PC-05, PC-06, PC-09). Request-shape assertions over a recording provider.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Session } from '../../tui/dist/core/session.js'
import { summaryFor } from './compaction-fixture.mjs'

const SNAPSHOT = { modelId: 'm', model: 'test-model', baseUrlHost: 'h', capabilities: { tools: true } }

function recordingProvider(responses) {
  const requests = []
  let index = 0
  return {
    requests,
    provider: {
      async *stream(request) {
        requests.push(request)
        const script = responses[Math.min(index++, responses.length - 1)]
        for (const event of script) yield event
      }
    }
  }
}

const done = [{ type: 'text_delta', text: 'ok' }, { type: 'message_completed', finishReason: 'stop', usage: { inputTokens: 10, outputTokens: 2 } }]

function mkSession(provider, extra = {}) {
  return new Session({
    provider,
    resolveSnapshot: () => SNAPSHOT,
    approval: { request: async () => ({ outcome: 'allow', via: 'policy' }) },
    queueAutostartMs: 100000,
    ...extra
  })
}

async function waitIdle(session) {
  const started = Date.now()
  while (session.isBusy && Date.now() - started < 5000) await new Promise((r) => setTimeout(r, 5))
}

test('PC-04: S1/S2 byte-stable across turns; dynamic context not in system', async () => {
  const { provider, requests } = recordingProvider([done, done])
  const session = mkSession(provider, {
    resolveSystemContext: () => ({ key: 'proj-1', text: 'PROJECT RULES STATIC' })
  })
  session.submit('first')
  await waitIdle(session)
  session.submit('second')
  await waitIdle(session)
  assert.equal(requests.length, 2)
  const sys = (r) => r.messages.filter((m) => m.role === 'system').map((m) => m.content)
  assert.deepEqual(sys(requests[0]), sys(requests[1]))
  assert.equal(sys(requests[0]).length, 2)
  assert.ok(sys(requests[0])[1].includes('PROJECT RULES STATIC'))
  // S1 carries model id; no volatile deferred/hook text in system
  assert.ok(!JSON.stringify(sys(requests[0])).includes('<available-deferred-tools>'))
  session.dispose()
})

test('hook context extends the tool-loop prefix and survives transcript reconstruction', async (t) => {
  const toolCall = [
    { type: 'tool_call_delta', index: 0, callId: 'read1', nameDelta: 'Read', argsDelta: '{}' },
    { type: 'message_completed', finishReason: 'tool_calls' }
  ]
  const { provider, requests } = recordingProvider([toolCall, done, done])
  const records = []
  const session = mkSession(provider, {
    resolveSystemContext: () => 'PROJECT RULES STATIC',
    tools: [{ name: 'Read', capability: () => 'read', describe: () => 'Read', execute: async () => 'file content' }],
    hooks: {
      async run(event) {
        if (event === 'UserPromptSubmit') return { blocked: false, additionalContext: ['SUBMIT CONTEXT'] }
        if (event === 'PostToolUse') return { blocked: false, additionalContext: ['POST TOOL CONTEXT'] }
        return { blocked: false }
      }
    },
    transcript: { append: (record) => records.push(structuredClone(record)) }
  })
  t.after(() => session.dispose())
  session.submit('read the file')
  await waitIdle(session)
  assert.equal(requests.length, 2)
  const [first, second] = requests
  assert.match(JSON.stringify(first.messages), /SUBMIT CONTEXT/)
  assert.deepEqual(second.messages.slice(0, first.messages.length), first.messages)
  assert.match(second.messages.at(-1).content, /POST TOOL CONTEXT/)
  const restored = mkSession(provider, {
    resolveSystemContext: () => 'PROJECT RULES STATIC'
  })
  t.after(() => restored.dispose())
  restored.restoreHistory(records.filter((r) => r.type === 'message'))
  restored.submit('continue')
  await waitIdle(restored)
  assert.deepEqual(requests[2].messages.slice(0, second.messages.length), second.messages)
})

test('session cache hit rate is input-weighted over reported samples only', async (t) => {
  const responses = [
    { inputTokens: 800, outputTokens: 1 },
    { inputTokens: 300, cacheReadTokens: 0, outputTokens: 1 },
    { inputTokens: 100, cacheReadTokens: 600, outputTokens: 1 }
  ].map((usage) => [done[0], { ...done[1], usage }])
  const { provider } = recordingProvider(responses)
  const session = mkSession(provider)
  t.after(() => session.dispose())
  for (let i = 0; i < responses.length; i++) {
    session.submit('test ' + i)
    await waitIdle(session)
    assert.equal(session.usageTotals.cacheHitPercent, [null, '0.00', '60.00'][i])
  }
  assert.equal(session.usageTotals.inputTokens, 1800)
})

test('PC-06: effort frozen within a turn, changes next turn', async () => {
  const { provider, requests } = recordingProvider([done, done])
  let effort = 'low'
  const session = mkSession(provider, { resolveReasoningEffort: () => effort })
  session.submit('go')
  await waitIdle(session)
  effort = 'high'
  session.submit('again')
  await waitIdle(session)
  assert.equal(requests[0].reasoningEffort, 'low')
  assert.equal(requests[1].reasoningEffort, 'high')
  session.dispose()
})

test('PC-05: tools serialization stable across turns and registration order preserved', async () => {
  const tool = (name) => ({
    name, concurrencySafe: true, summary: name + ' desc',
    parameters: { type: 'object', properties: {} },
    capability: () => 'read', describe: () => name,
    execute: async () => 'ok'
  })
  const tools = [tool('Read'), tool('Grep'), tool('Edit')]
  const { provider, requests } = recordingProvider([done, done])
  const session = mkSession(provider, { tools })
  session.submit('a')
  await waitIdle(session)
  session.submit('b')
  await waitIdle(session)
  assert.deepEqual(requests[0].tools.map((t) => t.name), ['Read', 'Grep', 'Edit'])
  assert.equal(JSON.stringify(requests[0].tools), JSON.stringify(requests[1].tools))
  session.dispose()
})

test('PC-09: compaction summary request reuses main system prefix and tools', async () => {
  const summaryDone = [{ type: 'text_delta', text: summaryFor('早期摘要') }, { type: 'message_completed', finishReason: 'stop' }]
  const { provider, requests } = recordingProvider([summaryDone, done, done])
  const tool = { name: 'Read', concurrencySafe: true, summary: 'read', parameters: { type: 'object', properties: {} }, capability: () => 'read', describe: () => 'Read', execute: async () => 'ok' }
  const session = mkSession(provider, {
    tools: [tool, { ...tool, name: 'Restricted', availableForRequest: () => false }],
    resolveReasoningEffort: () => 'low',
    resolveSystemContext: () => ({ key: 'k', text: 'STABLE PROJECT CONTEXT' }),
    contextBudget: { maxTokens: 20000, reservedOutputTokens: 2000 }
  })
  const history = []
  for (let i = 0; i < 12; i++) {
    history.push({ id: 'u' + i, role: 'user', blocks: [{ type: 'text', text: 'step' + i + ' ' + 'x'.repeat(2000) }] })
    history.push({ id: 'a' + i, role: 'assistant', blocks: [{ type: 'text', text: 'ok' + 'y'.repeat(2000) }] })
  }
  session.restoreHistory(history)
  session.submit('continue')
  await waitIdle(session)
  const summaryRequest = requests.find((r) => JSON.stringify(r.messages).includes('<conversation>'))
  assert.ok(summaryRequest, 'summary request issued')
  assert.match(JSON.stringify(requests.at(-1).messages), /早期摘要/)
  const mainRequest = requests.at(-1)
  const system = (r) => r.messages.filter((m) => m.role === 'system')
  assert.deepEqual(system(summaryRequest), system(mainRequest))
  assert.deepEqual(summaryRequest.tools, mainRequest.tools)
  assert.deepEqual(summaryRequest.tools.map((t) => t.name), ['Read'])
  assert.equal(summaryRequest.reasoningEffort, mainRequest.reasoningEffort)
  session.dispose()
})
