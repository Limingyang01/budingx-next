import assert from 'node:assert/strict'
import test from 'node:test'
import { Session } from '../../tui/dist/core/session.js'
import { ERROR_CODES } from '../../tui/dist/core/constants.js'

function fixture(firstReply = '请在 /computer-permissions 授权测试应用，完成后说好了。') {
  const requests = []
  const records = []
  const snapshot = { model: 'fixture', modelId: 'fixture', baseUrlHost: 'fixture', capabilities: { tools: true } }
  const session = new Session({
    resolveComputerCapability: () => ({ supported: true, enabled: true }),
    provider: { async *stream(request) {
      requests.push(request)
      yield { type: 'text_delta', text: requests.length === 1 ? firstReply : 'fixture receipt' }
      yield { type: 'message_completed', finishReason: 'stop' }
    } },
    permissionPolicy: { getMode: () => 'full_access', decide: () => ({ action: 'allow' }) },
    approval: { request: async () => ({ outcome: 'deny', via: 'policy' }) },
    resolveSnapshot: () => structuredClone(snapshot),
    tools: [
      { name: 'Computer', computerTaskOnly: true, describe: () => 'Computer', execute: async () => 'fixture' },
      { name: 'Read', describe: () => 'Read', execute: async () => assert.fail('unrelated tool') }
    ],
    transcript: { append: record => records.push(record) }
  })
  const submit = (text, options) => new Promise(resolve => {
    const off = session.on(event => { if (event.type === 'turn_finalized') { off(); resolve(event) } })
    session.submit(text, options)
  })
  return { session, requests, records, submit, snapshot }
}

for (const followup of ['好了', '再试试看', '继续吧', '已授权，继续']) test(
  `desktop followup ${followup} retains its task privately and restricts tools`, async () => {
  const f = fixture()
  const goal = '在临时聊天窗的测试会话输入 CONTINUATION-SECRET-42 并核对，不操作其他应用'
  try {
    await f.submit(goal, { computerTask: true })
    await f.submit(followup)
    const request = f.requests.at(-1)
    assert.match(JSON.stringify(request.messages), /CONTINUATION-SECRET-42/)
    assert.match(JSON.stringify(request.messages), /computer-permissions/)
    assert.deepEqual(request.tools.map(tool => tool.name), ['Computer'])
    assert.doesNotMatch(JSON.stringify({ history: f.session.publicHistory, records: f.records }), /CONTINUATION-SECRET-42/)
  } finally { f.session.dispose() }
})

for (const ack of ['好', '好的', '好了', 'ok', 'done', '那好了', '那好', '现在好了', '已授权']) test(
  `acknowledgement ${ack} after a completed send does not reopen the desktop task`, async () => {
  const f = fixture('已发送并核对到临时窗口回执；任务完成。')
  try {
    await f.submit('COMPLETED-SEND-PRIVATE', { computerTask: true })
    await f.submit(ack)
    assert.equal(f.requests.at(-1).tools.some(tool => tool.name === 'Computer'), false)
    assert.doesNotMatch(JSON.stringify(f.requests.at(-1).messages), /COMPLETED-SEND-PRIVATE/)
  } finally { f.session.dispose() }
})

for (const boundary of ['topic', 'clear', 'identity', 'restore']) test(
  `desktop context does not cross ${boundary} boundaries`, async () => {
  const f = fixture()
  try {
    await f.submit('PRIVATE-GOAL-BOUNDARY', { computerTask: true })
    if (boundary === 'topic') await f.submit('解释一下 TypeScript 的泛型')
    if (boundary === 'clear') f.session.clearHistory()
    if (boundary === 'identity') f.session.adoptIdentity({ id: 'another-chat' })
    if (boundary === 'restore') f.session.restoreHistory([])
    await f.submit('再试试看')
    assert.doesNotMatch(JSON.stringify(f.requests.at(-1).messages), /PRIVATE-GOAL-BOUNDARY/)
    assert.equal(f.requests.at(-1).tools.some(tool => tool.name === 'Computer'), false)
  } finally { f.session.dispose() }
})

for (const changed of ['modelId', 'model', 'baseUrlHost']) test(
  `private desktop continuation is discarded when ${changed} changes`, async () => {
  const f = fixture('请授权后继续；PRIVATE-OBSERVED-MARKER')
  try {
    await f.submit('PRIVATE-PROVIDER-GOAL', { computerTask: true })
    f.snapshot[changed] = 'other-provider-or-model'
    await f.submit('继续')
    assert.doesNotMatch(JSON.stringify(f.requests.at(-1).messages), /PRIVATE-(?:PROVIDER-GOAL|OBSERVED-MARKER)/)
    assert.equal(f.requests.at(-1).tools.some(tool => tool.name === 'Computer'), false)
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
    tools: [{ name: 'Computer', computerTaskOnly: true, describe: () => 'Computer',
      preflight: () => 'type requires text', execute: async () => { executions++; return '' } }]
  })
  try {
    const done = new Promise(resolve => session.on(event => { if (event.type === 'turn_finalized') resolve(event) }))
    session.submit('临时窗测试', { computerTask: true })
    const result = await done
    assert.equal(requests, 3)
    assert.equal(executions, 0)
    assert.equal(result.outcome, 'error')
    assert.equal(result.error.code, ERROR_CODES.coreToolLoopDetected)
  } finally { session.dispose() }
})

test('private executor discovery preserves upstream required schemas and stays lazy for ordinary chat', async () => {
  const requests = []
  let preparations = 0
  const computer = { name: 'Computer', computerTaskOnly: true, describe: () => 'control', execute: async () => '' }
  const type = { name: 'ComputerType', computerTaskOnly: true, describe: () => 'type', execute: async () => '',
    parameters: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] } }
  const session = new Session({
    provider: { async *stream(request) { requests.push(request); yield { type: 'message_completed', finishReason: 'stop' } } },
    permissionPolicy: { getMode: () => 'full_access', decide: () => ({ action: 'allow' }) },
    approval: { request: async () => ({ outcome: 'deny', via: 'policy' }) },
    resolveSnapshot: () => ({ model: 'fixture', modelId: 'fixture', baseUrlHost: 'fixture', capabilities: { tools: true } }),
    tools: [computer, { name: 'Read', describe: () => 'read', execute: async () => '' }],
    prepareComputerTools: async () => { preparations++; return [computer, type] }
  })
  const submit = (text, options) => new Promise(resolve => {
    const off = session.on(event => { if (event.type === 'turn_finalized') { off(); resolve(event) } })
    session.submit(text, options)
  })
  try {
    await submit('你好')
    assert.equal(preparations, 0)
    await submit('临时测试窗口输入', { computerTask: true })
    assert.equal(preparations, 1)
    assert.deepEqual(requests.at(-1).tools.map(tool => tool.name), ['Computer', 'ComputerType'])
    assert.deepEqual(requests.at(-1).tools.find(tool => tool.name === 'ComputerType').parameters.required, ['text'])
    await submit('解释泛型')
    assert.equal(preparations, 1)
    assert.equal(requests.at(-1).tools.some(tool => tool.name.startsWith('Computer')), false)
  } finally { session.dispose() }
})

test('disabled Computer Use never prepares or downloads the executor', async () => {
  let preparations = 0
  const session = new Session({
    provider: { async *stream() { assert.fail('disabled desktop request must not reach provider') } },
    permissionPolicy: { getMode: () => 'full_access', decide: () => ({ action: 'allow' }) },
    approval: { request: async () => ({ outcome: 'deny', via: 'policy' }) },
    resolveSnapshot: () => ({ model: 'fixture', modelId: 'fixture', baseUrlHost: 'fixture', capabilities: { tools: true } }),
    resolveComputerCapability: () => ({ supported: true, enabled: false }),
    prepareComputerTools: async () => { preparations++; return [] }
  })
  try {
    const done = new Promise(resolve => session.on(event => { if (event.type === 'turn_finalized') resolve(event) }))
    session.submit('fixture', { computerTask: true })
    assert.equal((await done).outcome, 'error')
    assert.equal(preparations, 0)
  } finally { session.dispose() }
})

test('grant acknowledgement keeps the original task identity even when its first turn could not prepare', async () => {
  let enabled = false
  const contexts = []
  const computer = { name: 'Computer', computerTaskOnly: true, describe: () => 'control', execute: async () => '' }
  const session = new Session({
    provider: { async *stream() { yield { type: 'message_completed', finishReason: 'stop' } } },
    permissionPolicy: { getMode: () => 'full_access', decide: () => ({ action: 'allow' }) },
    approval: { request: async () => ({ outcome: 'deny', via: 'policy' }) },
    resolveSnapshot: () => ({ model: 'fixture', modelId: 'fixture', baseUrlHost: 'fixture', capabilities: { tools: true } }),
    resolveComputerCapability: () => ({ supported: true, enabled }), tools: [computer],
    prepareComputerTools: async (_signal, context) => { contexts.push(context); return [computer] }
  })
  const submit = (text, options) => new Promise(resolve => {
    const off = session.on(event => { if (event.type === 'turn_finalized') { off(); resolve(event) } })
    session.submit(text, options)
  })
  try {
    const first = await submit('在临时应用输入测试文本', { computerTask: true })
    assert.equal(contexts.length, 0)
    enabled = true
    await submit('好了')
    assert.equal(contexts[0].continuation, true)
    assert.equal(contexts[0].taskId, first.turnId)
    await submit('这是另一个新的完整临时窗口任务', { computerTask: true })
    assert.equal(contexts[1].continuation, false)
    assert.notEqual(contexts[1].taskId, contexts[0].taskId)
  } finally { session.dispose() }
})

for (const boundary of ['identity', 'restore']) test(
  `a late private reply cannot recreate desktop context after an active ${boundary} change`, async () => {
  const entered = Promise.withResolvers(), release = Promise.withResolvers()
  const requests = []
  const session = new Session({
    provider: { async *stream(request) {
      requests.push(request)
      if (requests.length === 1) { entered.resolve(); await release.promise }
      yield { type: 'text_delta', text: '请授权测试应用后再试' }
      yield { type: 'message_completed', finishReason: 'stop' }
    } },
    approval: { request: async () => ({ outcome: 'deny', via: 'policy' }) },
    permissionPolicy: { getMode: () => 'full_access', decide: () => ({ action: 'allow' }) },
    resolveSnapshot: () => ({ model: 'fixture', modelId: 'fixture', baseUrlHost: 'fixture', capabilities: { tools: true } }),
    tools: [{ name: 'Computer', computerTaskOnly: true, describe: () => 'computer', execute: async () => '' }]
  })
  const submit = (text, options) => new Promise(resolve => {
    const off = session.on(event => { if (event.type === 'turn_finalized') { off(); resolve(event) } })
    session.submit(text, options)
  })
  try {
    const first = submit('OLD-CHAT-PRIVATE-GOAL', { computerTask: true })
    await entered.promise
    if (boundary === 'identity') session.adoptIdentity({ id: 'new-chat' })
    else session.restoreHistory([])
    release.resolve()
    await first
    await submit('再试试看')
    assert.doesNotMatch(JSON.stringify(requests.at(-1).messages), /OLD-CHAT-PRIVATE-GOAL/)
    assert.equal(requests.at(-1).tools?.some(tool => tool.name === 'Computer') ?? false, false)
  } finally { release.resolve(); session.dispose() }
})

test('explicit desktop references carry the adjacent human request across retries without unrelated history', async () => {
  const f = fixture('Use /computer for this request')
  try {
    await f.submit('unrelated-private-1234')
    await f.submit('用微信给测试联系人发送“HANDOFF-原文-42”')
    await f.submit('用微信发这条消息', { computerTask: true })
    for (const text of [undefined, '继续', '再试试看']) {
      if (text) await f.submit(text)
      const request = f.requests.at(-1)
      assert.match(JSON.stringify(request.messages), /HANDOFF-原文-42/)
      assert.doesNotMatch(JSON.stringify(request.messages), /unrelated-private-1234/)
      assert.deepEqual(request.tools.map(tool => tool.name), ['Computer'])
    }
    await f.submit('打开记事本写一段别的内容', { computerTask: true })
    assert.doesNotMatch(JSON.stringify(f.requests.at(-1)), /HANDOFF-原文-42/)
  } finally { f.session.dispose() }
})

test('a drafted reply is available by explicit reference but never across model changes', async () => {
  const f = fixture('DRAFT-BODY-78')
  try {
    await f.submit('帮我起草一封邮件')
    await f.submit('把刚才的邮件发给测试联系人', { computerTask: true })
    assert.match(JSON.stringify(f.requests.at(-1)), /DRAFT-BODY-78/)
    await f.submit('HUMAN-PRIVATE-42')
    f.snapshot.modelId = 'other'
    await f.submit('发送上面的内容', { computerTask: true })
    assert.doesNotMatch(JSON.stringify(f.requests.at(-1)), /HUMAN-PRIVATE-42/)
  } finally { f.session.dispose() }
})

test('a private clarification preserves the task and supplied answer through a later continuation', async () => {
  const f = fixture('这条消息的具体内容是什么？请把要发送的原文发给我。')
  try {
    await f.submit('给测试联系人发消息', { computerTask: true })
    await f.submit('正文是“ANSWER-PRIVATE-99”')
    await f.submit('继续')
    const request = f.requests.at(-1)
    assert.match(JSON.stringify(request.messages), /给测试联系人发消息/)
    assert.match(JSON.stringify(request.messages), /ANSWER-PRIVATE-99/)
    assert.deepEqual(request.tools.map(tool => tool.name), ['Computer'])
    assert.doesNotMatch(JSON.stringify([f.records, f.session.publicHistory]), /ANSWER-PRIVATE-99/)
  } finally { f.session.dispose() }
})

test('unrelated chat after a desktop question stays outside desktop mode', async () => {
  const f = fixture('请把要发送的原文发给我。')
  try {
    await f.submit('PRIVATE-GOAL', { computerTask: true })
    await f.submit('解释一下 TypeScript 泛型')
    assert.equal(f.requests.at(-1).tools.some(t => t.name === 'Computer'), false)
    assert.doesNotMatch(JSON.stringify(f.requests.at(-1)), /PRIVATE-GOAL/)
  } finally { f.session.dispose() }
})

for (const prompt of ['用微信给测试联系人发送消息：“你好”', '帮我打开微信，搜索测试联系人', '打开微信，搜索测试联系人，不要发送任何消息', '用微信给同事发：会议取消', '打开记事本，输入测试数据', '在 Excel 里填写上面的数据', '帮我用电脑点击保存按钮', 'Open Notepad and type hello']) {
  test('natural desktop action enters the private executor: ' + prompt, async () => {
    const f = fixture()
    try {
      await f.submit(prompt)
      assert.deepEqual(f.requests.at(-1).tools.map(tool => tool.name), ['Computer'])
      assert.doesNotMatch(JSON.stringify(f.session.publicHistory), /测试联系人|测试数据|点击保存按钮|hello/)
    } finally { f.session.dispose() }
  })
}
for (const prompt of ['能用微信发消息吗？', '为什么微信发送消息失败？', '写一个自动打开微信的脚本', '不要用微信发送消息', '翻译“打开微信发送消息”', '帮我起草微信消息', '解释如何打开记事本', '帮我打开 README.md', '我刚才用微信发了消息', '请问怎么用微信发消息', '不要打开微信，帮我起草消息', '帮我分析用微信发消息的问题']) {
  test('ordinary requests stay in chat: ' + prompt, async () => {
    const f = fixture()
    try {
      await f.submit(prompt)
      assert.equal(f.requests.at(-1).tools.some(tool => tool.name === 'Computer'), false)
    } finally { f.session.dispose() }
  })
}
test('natural language handoff from a draft retains the prior text without a slash command', async () => {
  const f = fixture('DRAFT-TEST-910')
  try {
    await f.submit('帮我起草给同事的问候')
    await f.submit('用微信给测试联系人发这条消息')
    const request = f.requests.at(-1)
    assert.match(JSON.stringify(request.messages), /DRAFT-TEST-910/)
    assert.deepEqual(request.tools.map(tool => tool.name), ['Computer'])
  } finally { f.session.dispose() }
})

test('a plain send request can refer to a WeChat draft without repeating the application', async () => {
  const f = fixture('DRAFT-FOR-CHAT')
  try {
    await f.submit('帮我起草给测试同事的微信消息')
    await f.submit('把刚才的草稿发出去')
    const request = f.requests.at(-1)
    assert.deepEqual(request.tools.map(tool => tool.name), ['Computer'])
    assert.match(JSON.stringify(request.messages), /DRAFT-FOR-CHAT/)
  } finally { f.session.dispose() }
})

for (const boundary of ['clear','restore','switch']) test('ordinary handoff cleared on ' + boundary, async () => {
  const f = fixture('DRAFT-HIDDEN')
  try {
    await f.submit('起草 OLD-MESSAGE')
    if (boundary === 'clear') f.session.clearHistory()
    if (boundary === 'restore') f.session.restoreHistory([])
    if (boundary === 'switch') f.session.adoptIdentity({ id: 'other-session' })
    await f.submit('用微信发这条消息')
    assert.doesNotMatch(JSON.stringify(f.requests.at(-1)), /DRAFT-HIDDEN|OLD-MESSAGE/)
  } finally { f.session.dispose() }
})

test('a direct text answer to an explicit request for the message stays private', async () => {
  const f = fixture('请把要发送的消息原文发给我。')
  try {
    await f.submit('用微信给同事发条消息')
    await f.submit('你好，我在做测试。')
    assert.deepEqual(f.requests.at(-1).tools.map(t => t.name), ['Computer'])
    assert.match(JSON.stringify(f.requests.at(-1).messages), /用微信给同事/)
    assert.doesNotMatch(JSON.stringify(f.session.publicHistory), /你好，我在做测试/)
  } finally { f.session.dispose() }
})

test('a new question after an explicit request for text never becomes a message body', async () => {
  const f = fixture('请把要发送的消息原文发给我。')
  try {
    await f.submit('用微信给同事发条消息')
    await f.submit('为什么你不能直接操作？')
    assert.equal(f.requests.at(-1).tools.some(t => t.name === 'Computer'), false)
  } finally { f.session.dispose() }
})
