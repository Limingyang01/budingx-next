import assert from 'node:assert/strict'
import test from 'node:test'
import { Session } from '../../tui/dist/core/session.js'

const computerTool = { name: 'Computer', computerTaskOnly: true, describe: () => 'Computer', execute: async () => 'fixture' }
const snapshotTool = { name: 'windows_computer_use_snapshot', computerTaskOnly: true, describe: () => 'snapshot', execute: async () => 'tree' }

function fixture(prepare, capability = { supported: true, enabled: true, hasApplications: true }) {
  const events = []
  const requests = []
  const session = new Session({
    provider: { async *stream(request) {
      requests.push(request)
      yield { type: 'text_delta', text: 'fixture reply' }
      yield { type: 'message_completed', finishReason: 'stop' }
    } },
    permissionPolicy: { getMode: () => 'full_access', decide: () => ({ action: 'allow' }) },
    approval: { request: async () => ({ outcome: 'deny', via: 'policy' }) },
    resolveSnapshot: () => ({ model: 'fixture', modelId: 'fixture', baseUrlHost: 'fixture', capabilities: { tools: true } }),
    tools: [{ ...computerTool }],
    resolveComputerCapability: () => capability,
    prepareComputerTools: prepare
  })
  session.on(event => events.push(event))
  const submit = (text, options) => new Promise(resolve => {
    const off = session.on(event => { if (event.type === 'turn_finalized') { off(); resolve(event) } })
    session.submit(text, options)
  })
  return { session, events, requests, submit }
}

test('ordinary turn prepares desktop tools when Computer Use is ready and applications are authorized', async () => {
  const reports = []
  let calls = 0
  const f = fixture(async (signal, context, report) => {
    calls++
    assert.equal(context.sessionId, f.session.id)
    reports.push(typeof report)
    report?.('[1/2] 准备桌面工具')
    return [{ ...computerTool }, { ...snapshotTool }]
  })
  try {
    const outcome = await f.submit('帮我看看当前窗口')
    assert.equal(outcome.outcome, 'completed')
    assert.equal(calls, 1)
    assert.equal(reports[0], 'function')
    assert.ok(f.events.some(event => event.type === 'notice' && event.code === 'computer_provisioning'))
    assert.deepEqual(f.requests.at(-1).tools.map(tool => tool.name).sort(),
      ['Computer', 'windows_computer_use_snapshot'])
  } finally { f.session.dispose() }
})

test('ordinary chat continues when desktop tool preparation fails', async () => {
  const f = fixture(async () => { throw new Error('fixture engine unavailable') })
  try {
    const outcome = await f.submit('普通问题')
    assert.equal(outcome.outcome, 'completed')
    assert.ok(f.events.some(event => event.type === 'notice' && event.code === 'computer_provisioning' &&
      /准备失败/.test(event.text)))
    assert.equal(f.requests.at(-1).tools.some(tool => tool.name === 'Computer'), true)
  } finally { f.session.dispose() }
})

test('Esc during desktop tool preparation cancels the turn and aborts the prepare signal', async () => {
  let aborted = false
  const f = fixture(async signal => {
    await new Promise((resolve, reject) => {
      const timer = setTimeout(resolve, 200)
      signal.addEventListener('abort', () => {
        clearTimeout(timer)
        aborted = true
        reject(signal.reason ?? new Error('aborted'))
      }, { once: true })
    })
    return [{ ...computerTool }]
  })
  try {
    const done = f.submit('准备桌面工具时取消')
    await new Promise(resolve => setTimeout(resolve, 20))
    f.session.interrupt('user')
    const outcome = await done
    assert.equal(outcome.outcome, 'cancelled')
    assert.equal(aborted, true)
  } finally { f.session.dispose() }
})

test('disabled or unready Computer Use never prepares tools and ordinary chat still works', async () => {
  let calls = 0
  const f = fixture(async () => { calls++; return [{ ...computerTool }] },
    { supported: true, enabled: false, intentEnabled: false, provisioningState: 'idle', hasApplications: false })
  try {
    const outcome = await f.submit('普通聊天')
    assert.equal(outcome.outcome, 'completed')
    assert.equal(calls, 0)
    assert.equal(f.requests.at(-1).tools.some(tool => tool.name === 'Computer'), true)
  } finally { f.session.dispose() }
})
