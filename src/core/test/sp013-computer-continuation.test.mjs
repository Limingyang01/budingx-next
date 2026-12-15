import assert from 'node:assert/strict'
import test from 'node:test'
import { Session } from '../../tui/dist/core/session.js'
import { ERROR_CODES } from '../../tui/dist/core/constants.js'

function fixture(computerExecute = async () => 'fixture', firstReply = 'fixture receipt') {
  const requests = []
  const records = []
  const seen = []
  const snapshot = { model: 'fixture', modelId: 'fixture', baseUrlHost: 'fixture', capabilities: { tools: true } }
  const session = new Session({
    resolveComputerCapability: () => ({ supported: true, enabled: true, hasApplications: true }),
    provider: { async *stream(request) {
      requests.push(request)
      if (requests.length === 1) {
        yield { type: 'tool_call_delta', index: 0, callId: 'computer-call', nameDelta: 'Computer',
          argsDelta: '{"action":"observe"}' }
        yield { type: 'message_completed', finishReason: 'tool_calls' }
      } else {
        yield { type: 'text_delta', text: firstReply }
        yield { type: 'message_completed', finishReason: 'stop' }
      }
    } },
    permissionPolicy: { getMode: () => 'full_access', decide: () => ({ action: 'allow' }) },
    approval: { request: async () => ({ outcome: 'deny', via: 'policy' }) },
    resolveSnapshot: () => structuredClone(snapshot),
    tools: [
      { name: 'Computer', desktopTool: true, describe: () => 'Computer', execute: async (input, ctx) => {
        seen.push(ctx.computerTask)
        return computerExecute(input, ctx)
      } },
      { name: 'Read', describe: () => 'Read', execute: async () => 'file' }
    ],
    transcript: { append: record => records.push(record) }
  })
  const submit = (text, options) => new Promise(resolve => {
    const off = session.on(event => { if (event.type === 'turn_finalized') { off(); resolve(event) } })
    session.submit(text, options)
  })
  return { session, requests, records, seen, submit }
}

test('ordinary chat exposes Computer Use tools alongside ordinary tools', async () => {
  const f = fixture(async () => 'desktop-observation')
  try {
    await f.submit('请查看当前桌面窗口')
    const request = f.requests[0]
    assert.deepEqual(request.tools.map(tool => tool.name).sort(), ['Computer', 'Read'])
    assert.equal(f.seen[0], undefined, 'ordinary turns no longer require a hidden computerTask flag')
    assert.ok(f.records.some(record => record.type === 'message'))
  } finally { f.session.dispose() }
})

test('desktop tool calls stay in ordinary history and the next user message keeps their context', async () => {
  const f = fixture(async () => '已发送给测试联系人', '已发送给测试联系人')
  try {
    await f.submit('在微信里给测试联系人发送第一条消息')
    const second = f.requests.at(-1)
    assert.match(JSON.stringify(second.messages), /desktop-observation|已发送给测试联系人|Computer/)
    await f.submit('再发一条，主要介绍一下你自己')
    const third = f.requests.at(-1)
    const transcript = JSON.stringify(third.messages)
    assert.match(transcript, /在微信里给测试联系人发送第一条消息/)
    assert.match(transcript, /已发送给测试联系人/)
    assert.deepEqual(third.tools.map(tool => tool.name).sort(), ['Computer', 'Read'])
    assert.match(JSON.stringify(f.session.publicHistory), /在微信里给测试联系人发送第一条消息/)
    assert.match(JSON.stringify(f.records), /在微信里给测试联系人发送第一条消息/)
  } finally { f.session.dispose() }
})

test('host text classification no longer enters a separate Computer mode', async () => {
  const f = fixture(async () => 'ok', 'normal chat')
  try {
    await f.submit('打开微信，搜索测试联系人，不要发送任何消息')
    assert.deepEqual(f.requests[0].tools.map(tool => tool.name).sort(), ['Computer', 'Read'])
    await f.submit('普通问题')
    assert.deepEqual(f.requests.at(-1).tools.map(tool => tool.name).sort(), ['Computer', 'Read'])
    assert.match(JSON.stringify(f.requests.at(-1).messages), /打开微信，搜索测试联系人/)
  } finally { f.session.dispose() }
})

test('Computer preflight failures participate in the existing same-arguments circuit breaker', async () => {
  let requests = 0
  let executions = 0
  const session = new Session({
    provider: { async *stream() {
      requests++
      if (requests <= 6) yield { type: 'tool_call_delta', index: 0, callId: 'bad-' + requests,
        nameDelta: 'Computer', argsDelta: '{"action":"type"}' }
      else yield { type: 'text_delta', text: 'gave up' }
      yield { type: 'message_completed', finishReason: requests <= 6 ? 'tool_calls' : 'stop' }
    } },
    permissionPolicy: { getMode: () => 'full_access', decide: () => ({ action: 'allow' }) },
    approval: { request: async () => ({ outcome: 'deny', via: 'policy' }) },
    resolveSnapshot: () => ({ model: 'fixture', modelId: 'fixture', baseUrlHost: 'fixture', capabilities: { tools: true } }),
    tools: [{ name: 'Computer', desktopTool: true, describe: () => 'Computer',
      preflight: () => 'type requires text', execute: async () => { executions++; return '' } }]
  })
  try {
    const done = new Promise(resolve => session.on(event => { if (event.type === 'turn_finalized') resolve(event) }))
    session.submit('临时窗测试')
    const result = await done
    assert.equal(requests, 3)
    assert.equal(executions, 0)
    assert.equal(result.outcome, 'error')
    assert.equal(result.error.code, ERROR_CODES.coreToolLoopDetected)
  } finally { session.dispose() }
})

test('first consent exposes native actions in this turn without leaking into the next one', async () => {
  const native = { name: 'windows_computer_use_click', desktopTool: true, describe: () => 'click', execute: async () => 'clicked' }
  const f = fixture(async (_, ctx) => {
    ctx.desktopToolsReady([native])
    return 'observed'
  })
  try {
    await f.submit('observe')
    await f.submit('next turn')
    assert.deepEqual(f.requests.map(r => r.tools.some(tool => tool.name === native.name)), [false, true, false])
  } finally { f.session.dispose() }
})
