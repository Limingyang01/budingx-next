// SP012 0.12.2 · prefix stability / tool stability / compaction reuse
// (PC-04, PC-05, PC-06, PC-09). Request-shape assertions over a recording provider.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Session } from '../../tui/dist/core/session.js'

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
  const summaryDone = [{ type: 'text_delta', text: '<summary>早期摘要</summary>' }, { type: 'message_completed', finishReason: 'stop' }]
  const { provider, requests } = recordingProvider([summaryDone, done, done])
  const tool = { name: 'Read', concurrencySafe: true, summary: 'read', parameters: { type: 'object', properties: {} }, capability: () => 'read', describe: () => 'Read', execute: async () => 'ok' }
  const session = mkSession(provider, {
    tools: [tool],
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
  const sys = summaryRequest.messages.filter((m) => m.role === 'system').map((m) => m.content).join('\n')
  assert.ok(sys.includes('STABLE PROJECT CONTEXT'), 'summary reuses S2')
  assert.ok((summaryRequest.tools ?? []).some((t) => t.name === 'Read'), 'summary reuses tools')
  session.dispose()
})