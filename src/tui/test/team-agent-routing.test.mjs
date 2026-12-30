import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { createAgentRuntime } from '../dist/tui/runtime.js'
import { createTeamStore } from '../dist/team/store.js'

async function fixture(t) {
  const home = await mkdtemp(join(tmpdir(), 'budingx-team-intent-'))
  const calls = [],
    events = [],
    script = []
  const provider = {
    async *stream(request) {
      calls.push(request)
      const item = script.shift()
      const batch = (typeof item === 'function' ? await item(request) : item) || []
      for (const [index, [name, args, id]] of batch.entries())
        yield { type: 'tool_call_delta', index, nameDelta: name, callId: id, argsDelta: JSON.stringify(args) }
      if (!batch.length) yield { type: 'text_delta', text: 'ok' }
      yield { type: 'message_completed', finishReason: batch.length ? 'tool_calls' : 'stop' }
    }
  }
  const runtime = createAgentRuntime({
    cwd: home,
    home,
    provider,
    mode: 'full_access',
    sessionId: 'test',
    persistence: true,
    configStore: { load: () => ({ models: [
      { id: 'fixture', model: 'fixture', baseUrl: 'http://127.0.0.1:9', capabilities: { tools: true } }
    ] }) },
    getConfig: () => ({
      profileId: 'fixture',
      model: 'fixture',
      baseUrl: 'http://127.0.0.1:9',
      timeoutMs: 5000
    }),
    approval: { request: async () => ({ outcome: 'deny', via: 'user' }) }
  })
  runtime.session.on((e) => events.push(e))
  t.after(async () => {
    runtime.session.dispose()
    await rm(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  })
  async function turn(prompt, batch) {
    if (batch) script.push(batch)
    return new Promise((resolve) => {
      const off = runtime.session.on((e) => {
        if (e.type === 'turn_finalized') {
          off()
          resolve(e)
        }
      })
      runtime.session.submit(prompt)
    })
  }
  return { runtime, calls, events, turn, home, store: createTeamStore({ home }) }
}

test('ordinary multi-agent requests expose Agent and coding tools; invented Team create cannot persist a team', async (t) => {
  const { turn, calls, events, store } = await fixture(t)
  await turn('用多个 agent 并行分析这段代码', [
    ['Team', { action: 'create', name: 'invented', explicit_new: true }, 'invented-team']
  ])
  const names = calls[0].tools.map((x) => x.name)
  assert.ok(names.includes('Agent') && names.includes('Read'))
  assert.ok(!names.some((n) => ['Team', 'TeamTask', 'TeamMessage'].includes(n)))
  assert.deepEqual(store.listTeams(), [])
  assert.ok(events.some((e) => e.type === 'tool_result' && e.callId === 'invented-team' && e.isError))
  await turn('使用现有团队并行处理这几项工作')
  assert.ok(calls.at(-1).tools.some((x) => x.name === 'Team'))
})

test('team budget exhaustion stops sibling Agent and prevents autonomous follow-up until the user responds', async (t) => {
  const { runtime, turn, calls, events, home, store } = await fixture(t)
  const team = await store.createTeam({
    name: 'existing',
    workspaceRoot: home,
    leadSessionId: 'old',
    limits: { tokenBudget: 4 }
  })
  await store.updateTeam(team.id, (r) => {
    r.usage.tokens = 4
    r.status = 'paused'
  })
  const before = calls.length
  await turn('请使用 existing 团队继续', [
    ['Team', { action: 'use', team_id: team.id }, 'use'],
    ['Agent', { description: 'unauthorized fallback', prompt: 'continue' }, 'fallback']
  ])
  assert.equal(calls.length, before + 1)
  assert.ok(
    events.some(
      (e) => e.type === 'notice' && /预算/.test(e.text) && /调整/.test(e.text) && /切换/.test(e.text)
    )
  )
  assert.ok(!events.some((e) => e.type === 'agent_started'))
  assert.match(JSON.stringify(runtime.session.history), /调整.{0,80}切换/u)
  runtime.session.enqueueNotification('ordinary background completion', 'background')
  await new Promise((r) => setTimeout(r, 120))
  assert.equal(calls.length, before + 1)
  await turn('明确切换为独立 Agent 方案')
  assert.ok(calls.length > before + 1)
})

test('mentioning teams as the research subject does not request a persistent team', async (t) => {
  const { turn, calls } = await fixture(t)
  for (const prompt of [
    '用多个 Agent 调研各团队的工作方式',
    'Use multiple agents to evaluate Teams and Slack',
    '让三个代理并行完成，不用建团队'
  ]) {
    await turn(prompt)
    assert.ok(!calls.at(-1).tools.some((x) => x.name === 'Team'), prompt)
  }
  for (const prompt of [
    '请创建一个持久团队，由多个 Agent 担任成员',
    'Use multiple agents to create a persistent team',
    '用多个 Agent，复用已有团队'
  ]) {
    await turn(prompt)
    assert.ok(
      calls.at(-1).tools.some((x) => x.name === 'Team'),
      prompt
    )
  }
})

test('an old team exhausting its budget cannot interrupt unrelated parallel work', async (t) => {
  const { runtime, turn, store, events } = await fixture(t)
  const team = await runtime.teams.createTeam({ name: 'old-team', tokenBudget: 8 })
  const started = Promise.withResolvers(),
    release = Promise.withResolvers()
  const pending = turn('请用多 Agent 调研文档', async (request) => {
    started.resolve(request.signal)
    await release.promise
    return []
  })
  try {
    const signal = await started.promise
    await store.updateTeam(team.id, (r) => {
      r.usage.tokens = 8
    })
    const deadline = Date.now() + 8000
    while (!events.some((e) => e.type === 'notice' && /old-team.*预算/.test(e.text))) {
      assert.ok(Date.now() < deadline, 'Supervisor did not report the old team budget')
      await new Promise((r) => setTimeout(r, 20))
    }
    assert.equal(store.readTeam(team.id).status, 'paused')
    assert.equal(signal.aborted, false)
  } finally {
    release.resolve()
  }
  assert.equal((await pending).outcome, 'completed')
})
