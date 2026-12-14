import assert from 'node:assert/strict'
import test from 'node:test'
import { Session } from '../../tui/dist/core/session.js'

// 0.13.4：对齐 wincu 原仓——截图未能附加时不硬失败，保留文本观察并给出说明。
function fixture(toolResult, tracer, inspect) {
  const requests = []
  const session = new Session({
    tracer,
    resolveSystemContext: desktop => desktop ? "project rules" : "project rules and unavailable skills",
    resolveComputerCapability: () => ({ supported: true, enabled: true }),
    provider: { async *stream(request) {
      requests.push(request)
      inspect?.(request, session.computerRequest)
      if (requests.length === 1) {
        yield { type: 'tool_call_delta', index: 0, callId: 'call-1', nameDelta: 'Computer',
          argsDelta: JSON.stringify({ action: 'windows' }) }
        yield { type: 'message_completed', finishReason: 'tool_calls' }
        return
      }
      yield { type: 'text_delta', text: 'observed' }
      yield { type: 'message_completed', finishReason: 'stop' }
    } },
    permissionPolicy: { getMode: () => 'full_access', decide: () => ({ action: 'allow' }) },
    approval: { request: async () => ({ outcome: 'allow', via: 'policy' }) },
    resolveSnapshot: () => ({ model: 'fixture', modelId: 'fixture', baseUrlHost: 'fixture',
      capabilities: { tools: true, vision: true } }),
    tools: [{ name: 'Computer', computerTaskOnly: true, describe: () => 'Computer', execute: async () => { if (toolResult instanceof Error) throw toolResult; return toolResult } }]
  })
  return session
}

test('an undeliverable computer screenshot keeps the turn alive with an explicit note', async () => {
  const session = fixture({ text: 'uia tree', images: [{ mediaType: 'image/png', data: 'a'.repeat(64), width: 2000, height: 900 }] })
  const events = []
  session.on(event => events.push(event))
  const final = await new Promise(resolve => {
    const off = session.on(event => { if (event.type === 'turn_finalized') { off(); resolve(event) } })
    session.submit('use the computer', { computerTask: true })
  })
  try {
    assert.equal(final.outcome, 'completed')
    const result = events.find(event => event.type === 'tool_result' && event.callId === 'call-1')
    assert.ok(result, 'tool result must reach the model')
    assert.equal(result.isError, false, 'undeliverable image must not fail the tool call')
    assert.match(result.content, /截图未能附加/)
    assert.match(result.content, /uia tree/)
  } finally { session.dispose() }
})

test('desktop tracing reports tool outcomes without user, tool or assistant bodies', async () => {
  const records = []
  const session = fixture('private-window-marker', {
    begin(name, attrs) { records.push([name, attrs]); return { id: String(records.length) } },
    end(...args) { records.push(args) },
    setPayload(...args) { records.push(args) },
    setAttributes(...args) { records.push(args) }
  })
  try {
    await new Promise(resolve => {
      session.on(event => { if (event.type === 'turn_finalized') resolve() })
      session.submit('private-user-marker', { computerTask: true })
    })
    const trace = JSON.stringify(records)
    assert.match(trace, /tool.Computer/)
    assert.match(trace, /success/)
    assert.match(trace, /firstDeltaMs/)
    assert.match(trace, /retryCount/)
    assert.doesNotMatch(trace, /private-window-marker|private-user-marker|observed|call-1/)
  } finally { session.dispose() }
})

test('desktop requests keep project rules, omit chat-only guidance and expose request progress', async () => {
  const seen = []
  const session = fixture('ok', undefined, (request, progress) => seen.push({ request, progress }))
  try {
    await new Promise(resolve => {
      session.on(event => { if (event.type === 'turn_finalized') resolve() })
      session.submit('desktop test', { computerTask: true })
    })
    assert.equal(seen.length, 2)
    assert.deepEqual(seen.map(s => s.progress?.index), [1, 2])
    for (const { request } of seen) {
      const text = JSON.stringify(request.messages)
      assert.match(text, /project rules/)
      assert.match(text, /observe/)
      assert.doesNotMatch(text, /unavailable skills|普通聊天不暴露/)
    }
    assert.equal(session.computerRequest, undefined)
  } finally { session.dispose() }
})

test('an unconfirmed desktop receipt returns to the model so it can observe again', async () => {
  const attempts = []
  const error = Object.assign(new Error('unconfirmed desktop effect'), { code: 'BUDINGX_COMPUTER_014' })
  const session = fixture(error, undefined, req => attempts.push(req))
  try {
    const final = await new Promise(resolve => {
      session.on(event => { if (event.type === 'turn_finalized') resolve(event) })
      session.submit('desktop test', { computerTask: true })
    })
    assert.equal(attempts.length, 2, 'the model gets another request after the tool error')
    assert.equal(final.outcome, 'completed')
  } finally { session.dispose() }
})

test('desktop traces separate model, execution receipt and stop metadata without bodies', async () => {
  const records = []
  let session
  let calls = 0
  session = new Session({
    tracer: {
      begin(name, attrs) { records.push([name, attrs]); return { id: String(records.length) } },
      end(...args) { records.push(args) },
      setPayload(...args) { records.push(args) },
      setAttributes(...args) { records.push(args) }
    },
    resolveComputerCapability: () => ({ supported: true, enabled: true }),
    provider: { async *stream() {
      calls++
      if (calls === 1) {
        yield { type: 'tool_call_delta', index: 0, callId: 'call-1', nameDelta: 'Computer',
          argsDelta: JSON.stringify({ action: 'windows' }) }
        yield { type: 'message_completed', finishReason: 'tool_calls' }
        return
      }
      yield { type: 'text_delta', text: 'observed-private-reply' }
      yield { type: 'message_completed', finishReason: 'stop' }
    } },
    permissionPolicy: { getMode: () => 'full_access', decide: () => ({ action: 'allow' }) },
    approval: { request: async () => ({ outcome: 'allow', via: 'policy' }) },
    resolveSnapshot: () => ({ model: 'fixture', modelId: 'fixture', baseUrlHost: 'fixture',
      capabilities: { tools: true, vision: true } }),
    tools: [{ name: 'Computer', computerTaskOnly: true, describe: () => 'Computer',
      execute: async (_input, ctx) => {
        ctx.desktopReceipt?.({ status: 'unconfirmed' })
        throw Object.assign(new Error('private-tool-error'), { code: 'BUDINGX_COMPUTER_014' })
      } }]
  })
  try {
    await new Promise(resolve => {
      session.on(event => { if (event.type === 'turn_finalized') resolve() })
      session.submit('private-user-marker', { computerTask: true })
    })
    const trace = JSON.stringify(records)
    assert.match(trace, /desktopModelOutcome/)
    assert.match(trace, /desktopExecutionOutcome/)
    assert.match(trace, /desktopReceiptUnconfirmed/)
    assert.match(trace, /desktopStopSource/)
    assert.match(trace, /desktopReceipt/)
    assert.doesNotMatch(trace, /private-user-marker|private-tool-error|observed-private-reply/)
  } finally { session.dispose() }
})
