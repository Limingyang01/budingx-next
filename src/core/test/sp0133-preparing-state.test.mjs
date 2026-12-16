import assert from 'node:assert/strict'
import test from 'node:test'
import { Session } from '../../tui/dist/core/session.js'

test('browser key failure guides desktop observation and one input step before returning to Browser', async t => {
  const seen = []
  const requests = []
  const capability = { supported: true, enabled: true, hasApplications: true }
  const queue = [['Browser', 'keypress'], ['Computer', 'observe'], ['computer_snapshot', 'snapshot'], ['computer_keypress', 'keypress'], ['Browser', 'download'], ['Browser', 'snapshot']]
  const tool = (name, desktopTool = false) => ({
    name, desktopTool, describe: () => name,
    async execute(input, ctx) {
      seen.push([name, input.action])
      if (name === 'Browser' && input.action === 'keypress') throw Object.assign(new Error('Unsupported shortcut'), { code: 'BROWSER_UNSUPPORTED' })
      if (input.action === 'download') throw Object.assign(new Error('No direct link'), { code: 'BROWSER_DOWNLOAD_LINK_REQUIRED' })
      if (name === 'Computer') ctx.desktopToolsReady([computer, tool('computer_snapshot', true), tool('computer_keypress', true), tool('Shell')])
      return 'observed'
    }
  })
  const computer = tool('Computer', true)
  const session = new Session({
    provider: { async *stream(req) {
      requests.push(req)
      const step = queue.shift()
      if (step) yield { type: 'tool_call_delta', index: 0, callId: 'call-' + requests.length,
        nameDelta: step[0], argsDelta: JSON.stringify({ action: step[1] }) }
      else yield { type: 'text_delta', text: 'done' }
      yield { type: 'message_completed', finishReason: step ? 'tool_calls' : 'stop' }
    } },
    permissionPolicy: { getMode: () => 'full_access', decide: () => ({ action: 'allow' }) },
    approval: { request: async () => ({ outcome: 'deny', via: 'policy' }) },
    resolveSnapshot: () => ({ model: 'fixture', modelId: 'fixture', baseUrlHost: 'fixture', capabilities: { tools: true } }),
    tools: [tool('Browser'), computer, tool('Shell')],
    resolveComputerCapability: () => capability
  })
  t.after(() => session.dispose())
  const run = options => new Promise(resolve => {
    const off = session.on(event => { if (event.type === 'turn_finalized') { off(); resolve(event) } })
    session.submit('导出网页图表后在桌面查看', { browserTask: true, ...options })
  })
  const expected = queue.slice()
  assert.equal((await run()).outcome, 'completed')
  assert.deepEqual(seen, expected)
  const names = req => req.tools.map(tool => tool.name)
  assert.deepEqual(names(requests[0]), ['Browser', 'Computer'])
  assert.match(JSON.stringify(requests[1].messages.at(-1)), /computer_keypress/)
  assert.deepEqual(names(requests[2]), ['Browser', 'Computer', 'computer_snapshot', 'computer_keypress'])
  assert.match(JSON.stringify(requests[2].messages.at(-1)), /computer_keypress/)
  assert.doesNotMatch(JSON.stringify(requests[3].messages.at(-1)), /computer_keypress/)
  assert.match(JSON.stringify(requests[0].messages), /headless=false/)
  queue.push(['Browser', 'keypress'])
  await run({ allowedSkillTools: ['Browser'] })
  assert.deepEqual(names(requests.at(-1)), ['Browser'])
  assert.doesNotMatch(JSON.stringify(requests.at(-1).messages.at(-1)), /computer_keypress/)
  capability.enabled = false
  await run()
  assert.deepEqual(names(requests.at(-1)), ['Browser'])
})

const computerTool = { name: 'Computer', desktopTool: true, describe: () => 'Computer', execute: async () => 'fixture' }
const snapshotTool = { name: 'windows_computer_use_snapshot', desktopTool: true, describe: () => 'snapshot', execute: async () => 'tree' }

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
    tools: [{ ...computerTool }, { name: 'HiddenTeam', availableForRequest: () => false, describe: () => 'hidden' }],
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

test('prepared desktop handlers belong only to the eligible turn', async () => {
  const capability = { supported: true, enabled: true, hasApplications: true }
  let calls = 0
  const f = fixture(async () => {
    if (++calls > 1) throw Error('engine offline')
    return [computerTool, snapshotTool]
  }, capability)
  try {
    await f.submit('first')
    capability.hasApplications = false
    await f.submit('revoked')
    capability.hasApplications = true
    await f.submit('failed discovery')
    await f.submit('restricted', { allowedSkillTools: ['Read'] })
    assert.deepEqual(f.requests.map(r => r.tools?.map(t => t.name) ?? []),
      [['Computer', snapshotTool.name], ['Computer'], ['Computer'], []])
    assert.equal(calls, 2)
  } finally { f.session.dispose() }
})

test('revocation during discovery discards the late catalog', async () => {
  const capability = { supported: true, enabled: true, hasApplications: true }
  const f = fixture(async () => {
    capability.hasApplications = false
    return [computerTool, snapshotTool]
  }, capability)
  try {
    await f.submit('ordinary question')
    assert.deepEqual(f.requests[0].tools.map(tool => tool.name), ['Computer'])
  } finally { f.session.dispose() }
})
