import assert from 'node:assert/strict'
import test from 'node:test'
import { Session } from '../../tui/dist/core/session.js'
import { encodePng } from '../../tui/dist/imaging/png.js'
import { normalizeForApi } from '../../tui/dist/core/normalize.js'
import { renderMessagesForSummary } from '../../tui/dist/core/compact-summary.js'

test('desktop arguments stay with the originating turn, never replay display metadata or persist private values', async t => {
  const requests = [], inputs = [], events = []
  const steps = [
    { x: 48, y: 65, coordinateSpace: 'image' },
    { elementId: 'private-target' },
    { redactedFields: ['x', 'y'] }
  ]
  const session = new Session({
    provider: { async *stream(req) {
      const args = steps[requests.length]
      requests.push(req)
      if (args) yield { type: 'tool_call_delta', index: 0, callId: 'c' + requests.length,
        nameDelta: 'computer_click', argsDelta: JSON.stringify(args) }
      else yield { type: 'text_delta', text: 'done' }
      yield { type: 'message_completed', finishReason: args ? 'tool_calls' : 'stop' }
    } },
    resolveSnapshot: () => ({ model: 'fixture', modelId: 'fixture', baseUrlHost: 'fixture', capabilities: { tools: true } }),
    permissionPolicy: { getMode: () => 'full_access', decide: () => ({ action: 'allow' }) },
    approval: { request: async () => ({ outcome: 'deny', via: 'policy' }) },
    tools: [{ name: 'computer_click', desktopTool: true, describe: () => 'click',
      redactInput: input => ({ redactedFields: Object.keys(input) }),
      execute: async input => { inputs.push(input); return 'fixture' }
    }]
  })
  t.after(() => session.dispose())
  session.on(event => { if (event.type === 'tool_call_completed') events.push(event.input) })
  const submit = () => new Promise(resolve => {
    const off = session.on(event => { if (event.type === 'turn_finalized') { off(); resolve() } })
    session.submit('fixture')
  })
  await submit()
  const calls = req => req.messages.flatMap(m => m.tool_calls ?? []).map(c => JSON.parse(c.function.arguments))
  assert.deepEqual(calls(requests[2]), steps.slice(0, 2))
  assert.deepEqual(inputs.slice(0, 2), steps.slice(0, 2))
  assert.match(JSON.stringify(events), /redactedFields/)
  assert.doesNotMatch(JSON.stringify([events, session.history]), /private-target/)
  assert.doesNotMatch(JSON.stringify(requests), /redactedFields/)
  assert.doesNotMatch(renderMessagesForSummary(session.history), /redactedFields|private-target/)
  assert.doesNotMatch(JSON.stringify(normalizeForApi(session.history)), /redactedFields|private-target/)
  await submit()
  assert.doesNotMatch(JSON.stringify(requests.at(-1)), /redactedFields|private-target/)
  assert.equal(calls(requests.at(-1)).length, 3)
  assert.deepEqual(normalizeForApi([{ role: 'assistant', blocks: [
    { type: 'tool_use', id: 'other', name: 'Other', input: { redactedFields: 'legitimate' } }
  ] }])[0].tool_calls[0].function.arguments, '{"redactedFields":"legitimate"}')
})

for (const vision of [true, false, undefined]) test('unconfirmed desktop input has no forced model readback request: ' + vision, async () => {
  const requests = []
  let offered
  const session = new Session({
    provider: { async *stream(request) {
      requests.push(request)
      if (requests.length === 1) {
        yield { type: 'tool_call_delta', index: 0, callId: 'test', nameDelta: 'windows_computer_use_type_text',
          argsDelta: '{"text":"private-expected"}' }
        yield { type: 'message_completed', finishReason: 'tool_calls' }
      } else {
        yield { type: 'text_delta', text: 'done' }
        yield { type: 'message_completed', finishReason: 'stop', usage: { inputTokens: 10, outputTokens: 3 } }
      }
    } },
    permissionPolicy: { getMode: () => 'full_access', decide: () => ({ action: 'allow' }) },
    approval: { request: async () => ({ outcome: 'allow', via: 'policy' }) },
    resolveSnapshot: () => ({ model: 'fixture', modelId: 'fixture', baseUrlHost: 'fixture', capabilities: { tools: true, ...(vision === undefined ? {} : { vision }) } }),
    tools: [
      { name: 'Computer', desktopTool: true, execute: async () => '', describe: () => 'Computer' },
      { name: 'windows_computer_use_type_text', desktopTool: true, describe: () => 'type', redactInput: () => ({}),
        execute: async (_, ctx) => { offered = typeof ctx.readDesktopEdit
          return JSON.stringify({ ok: true, action: 'type_text', length: 16, verification: 'unconfirmed' }) } }
    ]
  })
  try {
    await new Promise(resolve => {
      session.on(e => { if (e.type === 'turn_finalized') resolve() })
      session.submit('use desktop tool')
    })
    assert.equal(offered, 'undefined')
    assert.equal(requests.length, 2)
    assert.doesNotMatch(JSON.stringify(requests), /image_url|data:image/)
    assert.equal(session.usageTotals.requests, 1)
  } finally { session.dispose() }
})

test('desktop followups keep the latest frame and earlier text without retransmitting obsolete pixels', async () => {
  const calls = []
  const images = [13, 34].map(color => encodePng(4, 2, Buffer.alloc(32, color)).toString('base64'))
  const session = new Session({
    provider: { async *stream(req) {
      calls.push(req)
      if (calls.length < 3) yield { type: 'tool_call_delta', index: 0, callId: 'c' + calls.length,
        nameDelta: 'Computer', argsDelta: '{"action":"observe"}' }
      yield { type: 'message_completed', finishReason: calls.length === 3 ? 'stop' : 'tool_calls' }
    } },
    permissionPolicy: { getMode: () => 'full_access', decide: () => ({ action: 'allow' }) },
    approval: { request: async () => ({ outcome: 'allow', via: 'policy' }) },
    resolveSnapshot: () => ({ model: 'fixture', modelId: 'fixture', baseUrlHost: 'fixture', capabilities: { tools: true } }),
    tools: [{ name: 'Computer', desktopTool: true, describe: () => 'observe',
      execute: async () => ({ text: 'step-' + calls.length, images: [{ data: images[calls.length - 1], mediaType: 'image/png', width: 4, height: 2 }] }) }]
  })
  try {
    await new Promise(resolve => {
      session.on(e => { if (e.type === 'turn_finalized') resolve() })
      session.submit('desktop test')
    })
    const last = JSON.stringify(calls.at(-1))
    assert.ok(last.includes(images[1]) && !last.includes(images[0]))
    assert.ok(last.includes('step-1') && last.includes('step-2'))
  } finally { session.dispose() }
})
