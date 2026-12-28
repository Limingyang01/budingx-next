import assert from 'node:assert/strict'
import test from 'node:test'
import { Session } from '../../tui/dist/core/session.js'
import { ERROR_CODES } from '../../tui/dist/core/constants.js'
import { namesContact, namesDesktopTransfer } from '../../tui/dist/computer/wechat-conversation.js'

function fixture(computerExecute = async () => 'fixture', firstReply = 'fixture receipt', actions = ['observe']) {
  const requests = []
  const records = []
  const seen = []
  const steps = [...actions]
  const snapshot = { model: 'fixture', modelId: 'fixture', baseUrlHost: 'fixture', capabilities: { tools: true } }
  const session = new Session({
    resolveComputerCapability: () => ({ supported: true, enabled: true, hasApplications: true, platform: 'macOS' }),
    provider: { async *stream(request) {
      requests.push(request)
      const action = steps.shift()
      if (action) {
        yield { type: 'tool_call_delta', index: 0, callId: 'computer-call-' + requests.length, nameDelta: 'Computer',
          argsDelta: JSON.stringify({ action }) }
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

const transfer = '将桌面上名为 test001.txt 的文档通过微信发给菜菜'
const switched = '我已切换到微信窗口'

test('explicit continuation after Esc keeps the interrupted desktop instruction only for the same task', async t => {
  for (const reply of ['继续', '改发给小李', 'clear', 'revoke']) {
    const inputs = []
    const f = fixture(async (_, ctx) => {
      inputs.push(ctx.userRequest)
      return 'window observed'
    }, 'done', ['observe', 'open_conversation', 'prepare_attachment'])
    t.after(() => f.session.dispose())
    const off = f.session.on(event => {
      if (event.type === 'tool_result') {
        off()
        f.session.interrupt('user', reply === 'revoke' ? 'revoked' : undefined)
      }
    })
    assert.equal((await f.submit(transfer)).outcome, 'cancelled')
    if (reply === 'clear') f.session.clearHistory()
    const next = reply === '改发给小李' ? reply : '继续'
    await f.submit(next)
    const expected = reply === '继续' ? transfer : next
    assert.deepEqual(inputs, [transfer, expected, expected])
    if (reply === '继续') {
      assert.match(JSON.stringify(f.requests[1].messages), /window observed/)
      assert.match(JSON.stringify(f.requests[1].messages), /重新观察/)
    }
  }
})

function transferFixture(blocked = true) {
  const inputs = []
  const f = fixture(async ({ action }, ctx) => {
    inputs.push(ctx.userRequest)
    if (blocked && action === 'observe')
      throw Object.assign(new Error('请手动打开窗口'), { code: 'BUDINGX_COMPUTER_023' })
    return 'ok'
  }, '请切换到微信窗口', ['observe', null, 'prepare_attachment', null, 'open_conversation'])
  return { ...f, inputs }
}

test('macOS manual window recovery uses the original transfer once for validation and guidance', async t => {
  const f = transferFixture()
  t.after(() => f.session.dispose())
  await f.submit(transfer)
  await f.submit(switched)
  assert.equal(f.inputs[1], transfer)
  assert.ok(namesContact(f.inputs[1], '菜菜'))
  assert.ok(namesDesktopTransfer(f.inputs[1], 'test001.txt', '菜菜'))
  assert.equal(namesDesktopTransfer(f.inputs[1], 'other.txt', '菜菜'), false)
  assert.equal(namesDesktopTransfer(f.inputs[1], 'test001.txt', '小李'), false)
  assert.match(JSON.stringify(f.requests[2]), /select_attachment/)
  assert.match(JSON.stringify(f.session.publicHistory), /我已切换到微信窗口/)
  await f.submit(switched)
  assert.equal(f.inputs[2], switched)
})

test('round 10 window setup can resume through observation and both WeChat checks', async t => {
  const inputs = []
  const f = fixture(async ({ action }, ctx) => {
    inputs.push(ctx.userRequest)
    if (inputs.length === 1) throw Object.assign(new Error('missing window'), { code: 'BUDINGX_COMPUTER_022' })
    if (inputs.length === 4) throw Object.assign(new Error('manual switch'), { code: 'BUDINGX_COMPUTER_023' })
    return action
  }, '请切换到微信窗口', [
    'prepare_attachment', 'list_windows', 'select', 'observe', null,
    'windows', 'select', 'observe', 'open_conversation', 'prepare_attachment'
  ])
  t.after(() => f.session.dispose())
  await f.submit(transfer)
  await f.submit(switched)
  assert.deepEqual(inputs.slice(4), [switched, switched, switched, transfer, transfer])
})

test('a different instruction, completed observation or cleared session discards the transfer', async t => {
  for (const reply of ['我已切换到微信窗口，别发了', '打开微信', '改发给小李', '继续', '换个话题', 'clear', 'completed']) {
    const f = transferFixture(reply !== 'completed')
    t.after(() => f.session.dispose())
    await f.submit(transfer)
    if (reply === 'clear') f.session.clearHistory()
    const next = ['clear', 'completed'].includes(reply) ? switched : reply
    await f.submit(next)
    await f.submit(switched)
    assert.deepEqual(f.inputs, [transfer, next, switched])
  }
})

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
