import assert from 'node:assert/strict'
import test from 'node:test'
import { Session } from '../../tui/dist/core/session.js'

const computerTool = { name: 'Computer', computerTaskOnly: true, describe: () => 'Computer', execute: async () => 'fixture' }

function fixture(prepare, capability = { supported: true, enabled: false, intentEnabled: true, provisioningState: 'provisioning' }) {
  const events = []
  const session = new Session({
    provider: { async *stream() {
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
  return { session, events, submit }
}

test('computer turn shows a dedicated preparing state with progress notices instead of silent thinking', async () => {
  let release
  const gate = new Promise(resolve => { release = resolve })
  const reports = []
  const f = fixture(async (signal, context, report) => {
    reports.push(report)
    report?.('[3/7] 安装受管 Python 3.14.2')
    await gate
    return [{ ...computerTool }]
  })
  try {
    const done = f.submit('用记事本写入测试文本', { computerTask: true })
    await new Promise(resolve => setTimeout(resolve, 20))
    const states = f.events.filter(event => event.type === 'status').map(event => event.state)
    assert.ok(states.includes('preparing'), 'turn must enter preparing while provisioning is in flight')
    assert.ok(!states.includes('requesting'), 'must not disguise provisioning as model requesting')
    const notice = f.events.find(event => event.type === 'notice' && event.code === 'computer_provisioning')
    assert.ok(notice, 'progress must surface as a notice')
    assert.match(notice.text, /3\/7/)
    release()
    const outcome = await done
    assert.equal(outcome.outcome, 'completed')
    const after = f.events.filter(event => event.type === 'status').map(event => event.state)
    assert.ok(after.includes('requesting'), 'after ready the turn proceeds to the model request')
  } finally { f.session.dispose() }
})

test('provisioning failure finalizes the turn with the provisioning reason', async () => {
  const f = fixture(async () => { throw new Error('官方 uv 下载失败（GitHub: timeout）') })
  try {
    const outcome = await f.submit('用记事本写入测试文本', { computerTask: true })
    assert.equal(outcome.outcome, 'error')
    assert.equal(outcome.error.code, 'COMPUTER_EXECUTOR_UNAVAILABLE')
    assert.match(outcome.error.message, /官方 uv 下载失败/)
  } finally { f.session.dispose() }
})

test('Esc during preparing cancels the turn and aborts the prepare signal', async () => {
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
    const done = f.submit('用记事本写入测试文本', { computerTask: true })
    await new Promise(resolve => setTimeout(resolve, 20))
    f.session.interrupt('user')
    const outcome = await done
    assert.equal(outcome.outcome, 'cancelled')
    assert.equal(aborted, true)
  } finally { f.session.dispose() }
})

test('intent disabled still rejects computer turns without entering preparing', async () => {
  const f = fixture(async () => [{ ...computerTool }],
    { supported: true, enabled: false, intentEnabled: false, provisioningState: 'idle' })
  try {
    const outcome = await f.submit('用记事本写入测试文本', { computerTask: true })
    assert.equal(outcome.outcome, 'error')
    assert.equal(outcome.error.code, 'COMPUTER_TASK_UNAVAILABLE')
    assert.ok(!f.events.some(event => event.type === 'status' && event.state === 'preparing'))
  } finally { f.session.dispose() }
})
