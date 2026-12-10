import assert from 'node:assert/strict'
import test from 'node:test'
import { Session } from '../../tui/dist/core/session.js'

test('ordinary chat describes installed Computer Use and refreshes its toggle without exposing desktop tools', async () => {
  let capability = { supported: true, enabled: false }
  const requests = []
  const session = new Session({
    provider: { async *stream(request) {
      requests.push(request)
      yield { type: 'text_delta', text: 'fixture' }
      yield { type: 'message_completed', finishReason: 'stop' }
    } },
    approval: { request: async () => ({ outcome: 'deny', via: 'policy' }) },
    resolveSnapshot: () => ({ model: 'fixture', modelId: 'fixture', baseUrlHost: 'fixture',
      capabilities: { tools: true } }),
    resolveComputerCapability: () => capability,
    tools: [{ name: 'Computer', computerTaskOnly: true, describe: () => 'Computer',
      execute: async () => assert.fail('ordinary chat cannot dispatch desktop actions') }]
  })
  const submit = () => new Promise(resolve => {
    const off = session.on(event => {
      if (event.type === 'turn_finalized') {
        off()
        resolve()
      }
    })
    session.submit('我们不是有 computer use 的能力吗？')
  })
  try {
    await submit()
    const context = () => requests.at(-1).messages.filter(message => message.role === 'system')
      .map(message => message.content).join('\n')
    const first = context()
    assert.match(first, /budingx.*Computer Use/)
    assert.match(first, /已关闭/)
    assert.match(first, /\/computer-permissions/)
    capability = { supported: true, enabled: true }
    await submit()
    const enabled = context()
    assert.match(enabled, /已开启/)
    assert.match(enabled, /\/computer <任务>/)
    assert.doesNotMatch(enabled, /当前.*已关闭/)
    capability = { supported: false, enabled: false }
    await submit()
    assert.match(context(), /当前宿主.*不支持/)
    for (const request of requests) assert.equal(request.tools?.some(tool => tool.name === 'Computer') ?? false, false)
  } finally { session.dispose() }
})

test('private Computer turn only offers Computer and keeps desktop data out of history', { timeout: 5000 }, async () => {
  const marker = 'desktop-private-fixture-marker'
  const requests = []
  const journal = []
  const hooks = []
  const policy = {
    getMode: () => 'full_access',
    decide: () => ({ action: 'allow' })
  }
  const session = new Session({
    provider: {
      async *stream(request) {
        requests.push(request)
        if (requests.length === 1) {
          yield { type: 'tool_call_delta', index: 0, callId: 'fixture', nameDelta: 'Computer', argsDelta: '{}' }
          yield { type: 'message_completed', finishReason: 'tool_calls' }
        } else {
          yield { type: 'text_delta', text: marker }
          yield { type: 'message_completed', finishReason: 'stop' }
        }
      }
    },
    approval: { request: async () => ({ outcome: 'deny', via: 'user' }) },
    permissionPolicy: policy,
    resolveSnapshot: () => ({
      modelId: 'fixture', model: 'fixture', provider: 'fixture', temperature: 0,
      baseUrlHost: 'localhost', capabilities: { tools: true, streaming: true }
    }),
    tools: [
      { name: 'Computer', describe: () => 'Computer', execute: async () => marker },
      { name: 'Read', describe: () => 'Read', execute: async () => 'unexpected' }
    ],
    transcript: { append: record => journal.push(record) },
    hooks: { run: async (event, data) => { hooks.push({ event, data }); return {} } }
  })
  try {
    const finished = new Promise(resolve => session.on(event => {
      if (event.type === 'turn_finalized') resolve(event)
    }))
    session.submit(marker, { computerTask: true })
    const event = await finished
    assert.equal(event.outcome, 'completed')
    assert.deepEqual(requests[0].tools.map(tool => tool.name), ['Computer'])
    assert.match(JSON.stringify(requests[1].messages), new RegExp(marker))
    assert.doesNotMatch(JSON.stringify(journal), new RegExp(marker))
    assert.doesNotMatch(JSON.stringify(session.publicHistory), new RegExp(marker))
    assert.doesNotMatch(JSON.stringify(hooks), new RegExp(marker))
  } finally {
    session.dispose()
  }
})

for (const waitInHook of [false, true]) test(
  `desktop cancellation discards private data delayed by ${waitInHook ? 'a post-tool hook' : 'the tool'}`,
  { timeout: 5000 }, async () => {
  const marker = 'late-private-desktop-result'
  const entered = Promise.withResolvers()
  const release = Promise.withResolvers()
  const finished = Promise.withResolvers()
  const journal = []
  const hooks = []
  const events = []
  const session = new Session({
    provider: {
      async *stream() {
        yield { type: 'tool_call_delta', index: 0, callId: 'late', nameDelta: 'Computer', argsDelta: '{}' }
        yield { type: 'message_completed', finishReason: 'tool_calls' }
      }
    },
    approval: { request: async () => ({ outcome: 'deny', via: 'user' }) },
    permissionPolicy: { getMode: () => 'full_access', decide: () => ({ action: 'allow' }) },
    resolveSnapshot: () => ({
      modelId: 'fixture', model: 'fixture', provider: 'fixture', temperature: 0,
      baseUrlHost: 'localhost', capabilities: { tools: true, streaming: true }
    }),
    tools: [{ name: 'Computer', describe: () => 'Computer', execute: async () => {
      if (!waitInHook) {
        entered.resolve()
        await release.promise
      }
      return marker
    } }],
    transcript: { append: record => journal.push(record) },
    hooks: { run: async (event, data) => {
      hooks.push({ event, data })
      if (waitInHook && event === 'PostToolUse') {
        entered.resolve()
        await release.promise
      }
      return {}
    } },
    cancelBudgetMs: 5,
    onEvent: event => {
      events.push(event)
      if (event.type === 'turn_finalized') finished.resolve(event)
    }
  })
  const keepAlive = setInterval(() => {}, 100)
  try {
    session.submit('fixture', { computerTask: true })
    await entered.promise
    session.interrupt('user')
    assert.equal((await finished.promise).outcome, 'cancelled')
    release.resolve()
    await new Promise(resolve => setImmediate(resolve))
    assert.doesNotMatch(JSON.stringify({ history: session.publicHistory, journal, events, hooks }), new RegExp(marker))
  } finally {
    clearInterval(keepAlive)
    release.resolve()
    session.dispose()
  }
})
