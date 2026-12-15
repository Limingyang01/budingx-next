import assert from 'node:assert/strict'
import test from 'node:test'
import { Session } from '../../tui/dist/core/session.js'

test('ordinary chat describes installed Computer Use and exposes its tools as ordinary tools', async () => {
  let capability = { supported: true, enabled: false, hasApplications: false }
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
      execute: async () => 'fixture' }]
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
    assert.ok(requests[0].tools.some(tool => tool.name === 'Computer'))
    capability = { supported: true, enabled: true, hasApplications: true }
    await submit()
    const enabled = context()
    assert.match(enabled, /已开启/)
    assert.match(enabled, /\/computer <任务>/)
    assert.doesNotMatch(enabled, /当前.*已关闭/)
    assert.ok(requests[1].tools.some(tool => tool.name === 'Computer'))
    capability = { supported: false, enabled: false }
    await submit()
    assert.match(context(), /当前宿主.*不支持/)
    assert.ok(requests[2].tools.some(tool => tool.name === 'Computer'))
  } finally { session.dispose() }
})

test('desktop tool use stays in ordinary history even when the legacy computerTask flag is passed', { timeout: 5000 }, async () => {
  const marker = 'desktop-tool-ordinary-marker'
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
      { name: 'Computer', computerTaskOnly: true, describe: () => 'Computer', execute: async () => 'desktop-observation' },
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
    assert.deepEqual(requests[0].tools.map(tool => tool.name).sort(), ['Computer', 'Read'])
    assert.match(JSON.stringify(requests[1].messages), /desktop-observation/)
    assert.match(JSON.stringify(journal), new RegExp(marker))
    assert.match(JSON.stringify(session.publicHistory), new RegExp(marker))
    assert.doesNotMatch(JSON.stringify(hooks), /desktop-observation/)
  } finally {
    session.dispose()
  }
})
