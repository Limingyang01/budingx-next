// SP011 T6 · AgentRegistry 成员扩展（plan T6；design §6.2）。
// 覆盖宿主工具表、环境、权限策略与审批网关覆盖；安全底线与档位上限不放宽。
import assert from 'node:assert/strict'
import test from 'node:test'
import { Session } from '../../tui/dist/core/session.js'
import { createAgentRegistry } from '../../tui/dist/core/agent-runtime.js'

const SNAPSHOT = { modelId: 'test-model', model: 'test-model', baseUrlHost: 'example.test', capabilities: { tools: true } }
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

const textEvents = (text) => [
  { type: 'text_delta', text },
  { type: 'message_completed', finishReason: 'stop', usage: { inputTokens: 1, outputTokens: 1 } }
]
const toolCallEvents = (callId, name, args = '{}') => [
  { type: 'tool_call_delta', index: 0, callId, nameDelta: name, argsDelta: args },
  { type: 'message_completed', finishReason: 'tool_calls', usage: { inputTokens: 1, outputTokens: 1 } }
]

function makeProvider(scripts) {
  const requests = []
  let call = 0
  return {
    requests,
    stream(request) {
      requests.push(request)
      const script = scripts[Math.min(call, scripts.length - 1)]
      call++
      return (async function* () {
        for (const event of script) yield event
      })()
    }
  }
}

function fakePolicy(mode, decide = () => ({ action: 'allow', reason: 'test allow' })) {
  let current = mode
  const calls = []
  return {
    calls,
    getMode: () => current,
    setMode: (next) => { current = next },
    decide(request) {
      calls.push(request)
      return decide(request)
    },
    remember: () => {},
    canRemember: () => true
  }
}

function toolStub(name, capability = 'read', extra = {}) {
  return {
    name,
    describe: () => name,
    capability: () => capability,
    execute: async () => `${name} result`,
    ...extra
  }
}

function makeParent(provider, mode = 'full_access') {
  return new Session({
    provider,
    approval: { request: async () => ({ outcome: 'allow', via: 'user' }) },
    resolveSnapshot: () => SNAPSHOT,
    permissionPolicy: fakePolicy(mode),
    queueAutostartMs: 100000
  })
}

const definition = {
  name: 'general-purpose',
  description: 'test member',
  source: 'user',
  body: 'You are a team member.',
  background: true
}

function makeRegistry({ parentMode = 'full_access', childProvider, tools, environment } = {}) {
  const provider = childProvider ?? makeProvider([textEvents('done')])
  return {
    provider,
    registry: createAgentRegistry({
      parentSession: makeParent(makeProvider([textEvents('parent ok')]), parentMode),
      tools: tools ?? [toolStub('Read'), toolStub('Agent'), toolStub('AskUserQuestion')],
      provider,
      resolveSnapshot: () => SNAPSHOT,
      approval: { request: async () => ({ outcome: 'allow', via: 'user' }) },
      policy: fakePolicy(parentMode),
      createChildPolicy: (mode) => fakePolicy(mode),
      ...(environment ? { environment } : {}),
      contextBudget: undefined
    })
  }
}

async function settle(registry, agentId) {
  const result = await registry.taskOutput(agentId, { block: true, timeoutMs: 5000 })
  assert.ok(['completed', 'failed', 'cancelled'].includes(result.status), `unexpected ${result.status}`)
  return result
}

test('T6-1 宿主工具表覆盖父工具表，仅保留 ALWAYS_DENY 安全底线', async () => {
  const { registry, provider } = makeRegistry()
  const result = await registry.spawn({
    definition,
    prompt: 'task',
    description: 'member',
    callId: 'c1',
    turnId: 't1',
    runInBackground: true,
    tools: [
      toolStub('Read'), toolStub('TeamTask'), toolStub('TeamMessage'),
      toolStub('Agent'), toolStub('AskUserQuestion'), toolStub('Bash', 'execute')
    ]
  })
  assert.equal(result.status, 'async_launched')
  await settle(registry, result.agentId)
  const names = (provider.requests[0].tools ?? []).map((tool) => tool.name)
  assert.ok(names.includes('TeamTask'), names.join(','))
  assert.ok(names.includes('TeamMessage'))
  assert.ok(names.includes('Bash'))
  assert.ok(!names.includes('Agent'))
  assert.ok(!names.includes('AskUserQuestion'))
})

test('T6-2 成员环境说明替代 registry 级 environment', async () => {
  const { registry, provider } = makeRegistry({ environment: 'parent-env' })
  const result = await registry.spawn({
    definition,
    prompt: 'task',
    description: 'member',
    callId: 'c1',
    turnId: 't1',
    runInBackground: true,
    environment: 'member-env: worktree /tmp/wt'
  })
  await settle(registry, result.agentId)
  const system = provider.requests[0].messages.filter((message) => message.role === 'system').map((message) => message.content).join('\n\n')
  assert.ok(system.includes('member-env: worktree /tmp/wt'))
  assert.ok(!system.includes('parent-env'))
})

test('T6-3 宿主策略档位高于父会话时拒绝派发并释放并发槽位', async () => {
  const { registry } = makeRegistry({ parentMode: 'workspace_edit' })
  const rejected = await registry.spawn({
    definition,
    prompt: 'task',
    description: 'member',
    callId: 'c1',
    turnId: 't1',
    runInBackground: true,
    permissionPolicy: fakePolicy('full_access')
  })
  assert.equal(rejected.status, 'failed')
  assert.match(rejected.text, /exceeds the parent mode/)
  assert.equal(registry.list().length, 0)

  const accepted = await registry.spawn({
    definition: { ...definition, background: false },
    prompt: 'ok',
    description: 'normal',
    callId: 'c2',
    turnId: 't1',
    runInBackground: false
  })
  assert.equal(accepted.status, 'completed')
})

test('T6-4 宿主策略被实际用于工具决策', async () => {
  const provider = makeProvider([toolCallEvents('c1', 'Write'), textEvents('done')])
  const policy = fakePolicy('read_only', () => ({ action: 'deny', reason: 'read only' }))
  const { registry } = makeRegistry({
    childProvider: provider,
    tools: [toolStub('Write', 'write')]
  })
  const result = await registry.spawn({
    definition,
    prompt: 'task',
    description: 'member',
    callId: 'c1',
    turnId: 't1',
    runInBackground: true,
    tools: [toolStub('Write', 'write')],
    permissionPolicy: policy
  })
  await settle(registry, result.agentId)
  assert.ok(policy.calls.length >= 1)
  assert.ok(JSON.stringify(provider.requests.at(-1).messages).includes('read only'))
})

test('T6-5 宿主审批网关替代后台默认拒绝', async () => {
  const provider = makeProvider([toolCallEvents('c1', 'Write'), textEvents('done')])
  const decisions = []
  const { registry } = makeRegistry({
    childProvider: provider,
    tools: [toolStub('Write', 'write')]
  })
  const approval = {
    request: async (request) => {
      decisions.push(request)
      return { outcome: 'allow', via: 'user' }
    }
  }
  const result = await registry.spawn({
    definition,
    prompt: 'task',
    description: 'member',
    callId: 'c1',
    turnId: 't1',
    runInBackground: true,
    tools: [toolStub('Write', 'write')],
    permissionPolicy: fakePolicy('workspace_edit', () => ({ action: 'ask', reason: 'needs approval' })),
    approval
  })
  await settle(registry, result.agentId)
  assert.equal(decisions.length, 1)
  assert.equal(decisions[0].tool ?? decisions[0].name, 'Write')
  await sleep(10)
})

test('T6-6 通用子代理不继承协调器工具，宿主工具表保留', async () => {
  const { registry, provider } = makeRegistry({
    tools: [toolStub('Read'), toolStub('TeamTask', 'read', { coordinatorOnly: true })]
  })
  const sync = await registry.spawn({
    definition: { ...definition, background: false },
    prompt: 'task',
    description: 'normal',
    callId: 'c1',
    turnId: 't1',
    runInBackground: false
  })
  assert.equal(sync.status, 'completed')
  const names = (provider.requests[0].tools ?? []).map((tool) => tool.name)
  assert.ok(names.includes('Read'))
  assert.ok(!names.includes('TeamTask'))

  const providedProvider = makeProvider([textEvents('done')])
  const second = makeRegistry({ childProvider: providedProvider })
  const result = await second.registry.spawn({
    definition,
    prompt: 'task',
    description: 'member',
    callId: 'c2',
    turnId: 't1',
    runInBackground: true,
    tools: [toolStub('Read'), toolStub('TeamTask', 'read', { coordinatorOnly: true })]
  })
  await settle(second.registry, result.agentId)
  const memberNames = (providedProvider.requests[0].tools ?? []).map((tool) => tool.name)
  assert.ok(memberNames.includes('TeamTask'))
})
