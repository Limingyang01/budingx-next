import assert from 'node:assert/strict'
import test from 'node:test'
import { Session } from '../../tui/dist/core/session.js'
import { encodePng } from '../../tui/dist/imaging/png.js'

test('visual readback is a separate bounded tool-free request that never receives the expected text', async () => {
  const frames = { before: encodePng(4, 2, Buffer.alloc(32, 42)).toString('base64'),
    after: encodePng(4, 2, Buffer.alloc(32, 100)).toString('base64') }
  const requests = []
  const records = []
  let reading
  const session = new Session({
    provider: { async *stream(request) {
      requests.push(request)
      if (requests.length === 1) {
        yield { type: 'tool_call_delta', index: 0, callId: 'test', nameDelta: 'windows_computer_use_type_text',
          argsDelta: '{"text":"private-expected"}' }
        yield { type: 'message_completed', finishReason: 'tool_calls' }
      } else {
        yield { type: 'text_delta', text: requests.length === 2 ? '{"before":"","after":"local-reading"}' : 'done' }
        yield { type: 'message_completed', finishReason: 'stop', usage: { inputTokens: 10, outputTokens: 3 } }
      }
    } },
    transcript: { append: rec => records.push(rec) },
    permissionPolicy: { getMode: () => 'full_access', decide: () => ({ action: 'allow' }) },
    approval: { request: async () => ({ outcome: 'allow', via: 'policy' }) },
    resolveSnapshot: () => ({ model: 'fixture', modelId: 'fixture', baseUrlHost: 'fixture', capabilities: { tools: true, vision: true } }),
    tools: [
      { name: 'Computer', computerTaskOnly: true, execute: async () => '', describe: () => 'Computer' },
      { name: 'windows_computer_use_type_text', computerTaskOnly: true, describe: () => 'type', redactInput: () => ({}),
        execute: async (_, ctx) => { reading = await ctx.readDesktopEdit(frames, ctx.signal); return 'ok' } }
    ]
  })
  try {
    await new Promise(resolve => {
      session.on(e => { if (e.type === 'turn_finalized') resolve() })
      session.submit('private-goal', { computerTask: true })
    })
    assert.equal(requests.length, 3)
    assert.deepEqual(reading, { before: '', after: 'local-reading' })
    assert.equal(requests[1].tools, undefined)
    assert.equal(requests[1].messages.at(-1).content.filter(p => p.type === 'image_url').length, 2)
    assert.doesNotMatch(JSON.stringify(requests[1]), /private-goal|private-expected/)
    for (const data of [requests[2], records, session.publicHistory]) {
      assert.doesNotMatch(JSON.stringify(data), /local-reading|image\/png;base64/)
    }
    assert.equal(session.usageTotals.requests, 2)
  } finally { session.dispose() }
})
