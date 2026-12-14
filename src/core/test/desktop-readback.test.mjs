import assert from 'node:assert/strict'
import test from 'node:test'
import { Session } from '../../tui/dist/core/session.js'
import { encodePng } from '../../tui/dist/imaging/png.js'

for (const vision of [true, false, undefined]) test('unconfirmed desktop input has no forced model readback request: ' + vision, async () => {
  const requests = []
  const records = []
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
    transcript: { append: rec => records.push(rec) },
    permissionPolicy: { getMode: () => 'full_access', decide: () => ({ action: 'allow' }) },
    approval: { request: async () => ({ outcome: 'allow', via: 'policy' }) },
    resolveSnapshot: () => ({ model: 'fixture', modelId: 'fixture', baseUrlHost: 'fixture', capabilities: { tools: true, ...(vision === undefined ? {} : { vision }) } }),
    tools: [
      { name: 'Computer', computerTaskOnly: true, execute: async () => '', describe: () => 'Computer' },
      { name: 'windows_computer_use_type_text', computerTaskOnly: true, describe: () => 'type', redactInput: () => ({}),
        execute: async (_, ctx) => { offered = typeof ctx.readDesktopEdit
          return JSON.stringify({ ok: true, action: 'type_text', length: 16, verification: 'unconfirmed' }) } }
    ]
  })
  try {
    await new Promise(resolve => {
      session.on(e => { if (e.type === 'turn_finalized') resolve() })
      session.submit('private-goal', { computerTask: true })
    })
    assert.equal(offered, 'undefined')
    assert.equal(requests.length, 2)
    assert.doesNotMatch(JSON.stringify(requests), /image_url|data:image/)
    assert.doesNotMatch(JSON.stringify({ records, history: session.publicHistory }), /private-goal|private-expected/)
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
    tools: [{ name: 'Computer', computerTaskOnly: true, describe: () => 'observe',
      execute: async () => ({ text: 'step-' + calls.length, images: [{ data: images[calls.length - 1], mediaType: 'image/png', width: 4, height: 2 }] }) }]
  })
  try {
    await new Promise(resolve => {
      session.on(e => { if (e.type === 'turn_finalized') resolve() })
      session.submit('desktop test', { computerTask: true })
    })
    const last = JSON.stringify(calls.at(-1))
    assert.ok(last.includes(images[1]) && !last.includes(images[0]))
    assert.ok(last.includes('step-1') && last.includes('step-2'))
  } finally { session.dispose() }
})
