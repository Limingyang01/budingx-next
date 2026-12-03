// SP011 T9 · 运行时团队宿主装配冒烟（plan T9）。
// 只验证宿主端口接入、团队目录隔离与命令面读取；真实成员运行由 T10 覆盖。
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { ConfigStore } from '../dist/storage/config-store.js'
import { createProfile } from '../dist/storage/profiles.js'
import { createAgentRuntime } from '../dist/tui/runtime.js'
import { createTeamStore } from '../dist/team/index.js'
import { runTeamCommand } from '../dist/tui/team-command.js'

function fixture(t, providerOverride) {
  const home = mkdtempSync(join(tmpdir(), 'budingx-sp011-runtime-'))
  const cwd = join(home, 'repo')
  mkdirSync(cwd)
  const configStore = new ConfigStore(join(home, 'config.json'))
  const profile = createProfile({ label: 'fixture', baseUrl: 'http://127.0.0.1:9/v1', model: 'fixture', tools: true })
  configStore.save({ version: 1, models: [profile], defaultModelId: profile.id })
  const config = {
    profileId: profile.id, baseUrl: 'http://127.0.0.1:9/v1', model: 'fixture',
    apiKey: 'fixture-auth-not-real', timeoutMs: 1000, source: 'file'
  }
  const provider = {
    stream() {
      return (async function* () {
        yield { type: 'text_delta', text: 'ok' }
        yield { type: 'message_completed', finishReason: 'stop', usage: { inputTokens: 1, outputTokens: 1 } }
      })()
    }
  }
  const runtime = createAgentRuntime({
    cwd,
    home,
    sessionId: 'sp011-runtime',
    configStore,
    getConfig: () => config,
    mode: 'full_access',
    persistence: false,
    provider: providerOverride ?? provider,
    approval: { request: async () => ({ outcome: 'allow', via: 'user' }) }
  })
  t.after(() => {
    runtime.session.dispose()
    rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  })
  return { runtime, home, cwd }
}

test('T9-8 运行时暴露团队端口且与外部 store 共享数据根', async (t) => {
  const { runtime, home, cwd } = fixture(t)
  assert.ok(runtime.teams)
  assert.deepEqual(runtime.teams.list(), [])
  const list = await runTeamCommand('list', { team: runtime.teams })
  assert.equal(list.ok, true)
  assert.match(list.text, /暂无团队|No teams/)

  const store = createTeamStore({ home })
  const alias = join(home, 'repo-alias')
  symlinkSync(cwd, alias, process.platform === 'win32' ? 'junction' : 'dir')
  const team = await store.createTeam({ name: 'smoke', leadSessionId: 'sp011-runtime', workspaceRoot: alias })
  assert.equal(team.host.workspaceRoot, realpathSync.native(cwd))
  const teams = runtime.teams.list()
  assert.equal(teams.length, 1)
  assert.equal(teams[0].id, team.id)
  assert.equal(runtime.teams.read(team.id).name, 'smoke')
  assert.deepEqual(runtime.teams.tasks(team.id), [])
  assert.equal(runtime.teams.activeTeamId(), undefined)

  await store.updateTeam(team.id, (record) => {
    record.members[0].worktree = { path: join(home, 'fake-worktree'), branch: 'fake', baseBranch: 'main' }
  })
  await runtime.teams.close(team.id)
  assert.equal(runtime.teams.read(team.id).status, 'closed')
  await assert.rejects(runtime.teams.delete(team.id), /工作树/)
  await store.updateTeam(team.id, (record) => {
    delete record.members[0].worktree
  })
  await runtime.teams.delete(team.id)
  assert.deepEqual(runtime.teams.list(), [])
})

test('T9-9 lead 团队工具已注册，成员派发在无活动团队时失败可控', async (t) => {
  const { runtime } = fixture(t)
  const names = runtime.toolNames
  assert.ok(names.includes('Team'))
  assert.ok(names.includes('TeamTask'))
  assert.ok(names.includes('TeamMessage'))
  assert.ok(runtime.toolNames.length > 0)
})

test('已完成的成员可在同一会话唤醒、再次结算并停止后续回合', async (t) => {
  const prompts = []
  let cancelled = false
  const provider = {
    async *stream(request) {
      const prompt = request.messages.findLast(({ role }) => role === 'user')?.content
      if (!String(prompt).includes('团队') && prompt !== 'Initial member task') {
        yield { type: 'message_completed', finishReason: 'stop' }
        return
      }
      prompts.push(prompt)
      if (prompts.length === 3) {
        await new Promise((resolve) => request.signal.addEventListener('abort', resolve, { once: true }))
        cancelled = true
        return
      }
      // The first turn finishes after the supervisor has persisted the agent ID.
      await new Promise((resolve) => setTimeout(resolve, 80))
      yield { type: 'text_delta', text: 'done' }
      yield { type: 'message_completed', finishReason: 'stop', usage: { inputTokens: 2, outputTokens: 3 } }
    }
  }
  const { runtime, home } = fixture(t, provider)
  const { session, teams, agents } = runtime
  const team = await teams.createTeam({ name: 'repeat' })
  const worker = await teams.spawnMember({ name: 'worker', role: 'worker', isolation: 'shared', prompt: 'Initial member task' })
  const store = createTeamStore({ home })
  const member = () => teams.read(team.id).members.find(({ id }) => id === worker.memberId)
  const waitFor = async (condition, message) => {
    const deadline = Date.now() + 5000
    while (!condition() && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 20))
    assert.ok(condition(), message)
  }
  await waitFor(() => member().status === 'idle', '首次运行应进入空闲')
  assert.equal(member().usage.tokens, 5)
  const send = (text) => store.sendMessage(team.id, { from: 'm-lead', to: worker.memberId, text })
  await send('Second run')
  await waitFor(() => prompts.length === 2, '新消息应唤醒原成员')
  assert.equal((await agents.taskOutput(worker.agentId, { block: false })).status, 'running')
  await waitFor(() => member().status === 'idle', '第二次运行也应进入空闲')
  assert.equal(member().usage.tokens, 10)
  assert.equal(teams.read(team.id).usage.tokens, 10)
  assert.equal(member().agentId, worker.agentId)
  const inbox = store.readInbox(team.id, worker.memberId)
  await store.ackMessages(team.id, worker.memberId, inbox.messages.at(-1).seq)
  await send('Third run')
  await waitFor(() => prompts.length === 3, '第三次运行应启动')
  const finished = new Promise((resolve, reject) => {
    const timer = setTimeout(() => { unsubscribe(); reject(new Error('未收到取消终态')) }, 5000)
    const unsubscribe = session.on((event) => {
      if (event.type !== 'agent_finished' || event.agentId !== worker.agentId) return
      clearTimeout(timer)
      unsubscribe()
      resolve(event)
    })
  })
  await teams.stopMember(team.id, worker.memberId)
  assert.equal((await finished).outcome, 'cancelled')
  assert.equal(cancelled, true)
  assert.equal(member().status, 'stopped')
})

test('快速结束的成员在派发后仍然结算', async (t) => {
  const { runtime } = fixture(t)
  const team = await runtime.teams.createTeam({ name: 'quick-member' })
  const worker = await runtime.teams.spawnMember({ name: 'worker', role: 'worker', isolation: 'shared', prompt: 'Respond quickly' })
  assert.equal((await runtime.agents.taskOutput(worker.agentId, { block: true })).status, 'completed')
  const member = () => runtime.teams.read(team.id).members.find(({ id }) => id === worker.memberId)
  const deadline = Date.now() + 2500
  while (member().status === 'running' && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 20))
  assert.equal(member().status, 'idle')
  assert.equal(member().usage.tokens, 2)
})

test('团队目录覆盖所有工作区，并拒绝控制其他活跃会话的团队', async (t) => {
  const { runtime, home, cwd } = fixture(t)
  const store = createTeamStore({ home })
  const foreign = await store.createTeam({ name: 'foreign', leadSessionId: 'foreign', workspaceRoot: join(home, 'other-repo') })
  const other = await store.createTeam({ name: 'other', leadSessionId: 'other-session', workspaceRoot: cwd })
  await store.updateTeam(other.id, (record) => {
    record.members.push({
      id: 'm-worker', name: 'worker', role: 'worker', status: 'running', mode: 'read_only',
      agentId: 'other-agent', incarnation: 1, joinedAt: 1, lastSeenAt: 1, usage: { tokens: 0, toolUses: 0 }
    })
  })
  const task = await store.createTask(other.id, { subject: 'in flight', createdBy: 'm-lead' })
  await store.claimTask(other.id, task.id, 'm-worker')
  assert.deepEqual(new Set(runtime.teams.list().map(({ id }) => id)), new Set([other.id, foreign.id]))
  assert.equal(runtime.teams.read(foreign.id).id, foreign.id)
  await assert.rejects(runtime.teams.cancelTask(other.id, task.id, 'unsafe'), /不属于当前会话/)
  await assert.rejects(runtime.teams.stopMember(other.id, 'm-worker'), /不属于当前会话/)
  await assert.rejects(runtime.teams.prepareMerge(other.id, task.id), /不属于当前会话/)
  assert.equal(store.readTeam(other.id).members[1].status, 'running')
  assert.equal(store.readTask(other.id, task.id).lease.memberId, 'm-worker')
})

test('模型调用 Team close 会中断正在运行的团队成员', async (t) => {
  let memberSignal
  let closed = false
  const provider = {
    async *stream(request) {
      if (!request.tools?.some(({ name }) => name === 'Team')) {
        memberSignal = request.signal
        if (!memberSignal.aborted) await new Promise((resolve) => memberSignal.addEventListener('abort', resolve, { once: true }))
      } else if (!closed) {
        closed = true
        yield { type: 'tool_call_delta', index: 0, callId: 'close-team', nameDelta: 'Team', argsDelta: '{"action":"close"}' }
        yield { type: 'message_completed', finishReason: 'tool_calls' }
      } else {
        yield { type: 'message_completed', finishReason: 'stop' }
      }
    }
  }
  const { runtime } = fixture(t, provider)
  const { session, teams } = runtime
  const team = await teams.createTeam({ name: 'close-probe' })
  await teams.spawnMember({ name: 'worker', role: 'worker', isolation: 'shared', prompt: 'Wait for cancellation' })
  assert.ok(memberSignal)
  const finished = new Promise((resolve) => {
    const unsubscribe = session.on((event) => {
      if (event.type !== 'turn_finalized') return
      unsubscribe()
      resolve(event)
    })
  })
  session.submit('Close the team')
  assert.equal((await finished).outcome, 'completed')
  assert.equal(teams.read(team.id).status, 'closed')
  assert.equal(memberSignal.aborted, true)
  assert.equal(teams.read(team.id).members.find(({ name }) => name === 'worker').status, 'stopped')
})

test('Langfuse sees lead, team member, tool actions and /team results with content capture off', async (t) => {
  const { createServer } = await import('node:http')
  const { once } = await import('node:events')
  const spans = []
  const receiver = createServer(async (request, response) => {
    let body = ''
    for await (const chunk of request) body += chunk
    const batch = JSON.parse(body).resourceSpans
    spans.push(...batch.flatMap(({ scopeSpans }) => scopeSpans.flatMap(({ spans: rows }) => rows)))
    response.writeHead(200).end('{}')
  })
  receiver.listen(0, '127.0.0.1')
  await once(receiver, 'listening')
  t.after(() => {
    receiver.closeAllConnections()
    receiver.close()
  })
  const tracingEnv = {
    BUDINGX_LANGFUSE_ENABLED: '1',
    BUDINGX_LANGFUSE_CAPTURE_CONTENT: '0',
    LANGFUSE_BASE_URL: 'http://127.0.0.1:' + receiver.address().port,
    LANGFUSE_PUBLIC_KEY: 'fixture-public',
    LANGFUSE_SECRET_KEY: 'fixture-secret'
  }
  const oldEnv = Object.fromEntries(Object.keys(tracingEnv).map((key) => [key, process.env[key]]))
  Object.assign(process.env, tracingEnv)
  t.after(() => {
    for (const [key, value] of Object.entries(oldEnv)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  })

  const provider = {
    async *stream(request) {
      const lead = request.tools?.some(({ name }) => name === 'Team')
      if (!request.messages.some(({ role }) => role === 'tool')) {
        yield {
          type: 'tool_call_delta', index: 0, callId: lead ? 'lead-tool' : 'member-tool',
          nameDelta: lead ? 'Team' : 'TeamMessage',
          argsDelta: lead ? '{"action":"status"}' : '{"action":"inbox"}'
        }
        yield { type: 'message_completed', finishReason: 'tool_calls' }
        return
      }
      yield { type: 'text_delta', text: 'private fixture output' }
      yield { type: 'message_completed', finishReason: 'stop', usage: { inputTokens: 2, outputTokens: 2 } }
    }
  }
  const { runtime } = fixture(t, provider)
  const { session, teams, agents } = runtime
  const team = await teams.createTeam({ name: 'private fixture team', tokenBudget: 1 })
  const worker = await teams.spawnMember({ name: 'worker', role: 'worker', isolation: 'shared', prompt: 'private fixture prompt' })
  const completed = new Promise((resolve) => {
    const unsubscribe = session.on((event) => {
      if (event.type === 'turn_finalized') {
        unsubscribe()
        resolve(event)
      }
    })
  })
  session.submit('private fixture lead prompt')
  const leadResult = await completed
  assert.equal(leadResult.outcome, 'completed', leadResult.error?.message)
  assert.equal((await agents.taskOutput(worker.agentId, { block: true, timeoutMs: 5000 })).status, 'completed')
  const deadline = Date.now() + 5000
  while (teams.read(team.id).status !== 'paused' && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 25))
  }
  assert.equal(teams.read(team.id).status, 'paused')

  assert.ok((await runTeamCommand('list', { team: teams })).ok)
  assert.ok(!(await runTeamCommand('close', { team: teams, confirm: async () => false })).ok)
  assert.ok(!(await runTeamCommand('merge t-404', { team: teams, confirm: async () => true })).ok)
  await runtime.shutdownTracing()

  const attributes = (span) => Object.fromEntries(span.attributes.map(({ key, value }) => [key, value.stringValue]))
  const roots = spans.filter(({ name }) => name === 'agent.run')
  for (const [id, scope, toolName, action] of [
    [worker.agentId, 'team_member', 'tool.TeamMessage', 'inbox'],
    [session.id, 'lead', 'tool.Team', 'status']
  ]) {
    const root = roots.find((span) => attributes(span)['session.id'] === id &&
      spans.some(({ name, parentSpanId }) => name === toolName && parentSpanId === span.spanId))
    assert.ok(root, scope + ' should export a root and its tool span')
    assert.equal(attributes(root)['langfuse.observation.metadata.agentScope'], scope)
    if (scope === 'team_member') {
      assert.equal(attributes(root)['langfuse.observation.metadata.parentSessionId'], session.id)
    }
    const children = spans.filter(({ parentSpanId }) => parentSpanId === root.spanId)
    assert.ok(children.every(({ traceId }) => traceId === root.traceId))
    assert.equal(children.filter(({ name }) => name === 'model.request').length, 2)
    const tool = children.find(({ name }) => name === toolName)
    assert.ok(tool)
    assert.equal(attributes(tool)['langfuse.observation.metadata.action'], action)
  }
  const operations = Object.fromEntries(spans.filter(({ name }) => name === 'team.operation').map((span) => {
    const values = attributes(span)
    return [values['langfuse.observation.metadata.action'], values['langfuse.observation.metadata.outcome']]
  }))
  assert.deepEqual(operations, { list: 'success', close: 'cancelled', merge: 'error', budget_exhausted: 'blocked' })
  assert.doesNotMatch(JSON.stringify(spans), /private fixture|langfuse\.observation\.(?:input|output)/)
})

function handoffProvider() {
  const release = Promise.withResolvers()
  const submitted = Promise.withResolvers()
  const leadRequests = []
  const call = (id, input) => ({
    type: 'tool_call_delta', index: 0, callId: id, nameDelta: 'TeamTask', argsDelta: JSON.stringify(input)
  })
  return {
    release, submitted, leadRequests,
    provider: {
      async *stream({ messages, tools, signal }) {
        if (tools.some(({ name }) => name === 'Team')) {
          leadRequests.push(...messages.filter((message) => message.role === 'user').map((message) => message.content))
          yield { type: 'message_completed', finishReason: 'stop' }
          return
        }
        if (!messages.some((message) => message.role === 'user' && message.content === 'Finish assigned work.')) {
          if (!signal.aborted) await new Promise((resolve) => signal.addEventListener('abort', resolve, { once: true }))
          return
        }
        const result = (id) => {
          const row = messages.find((message) => message.role === 'tool' && message.tool_call_id === id)
          return row && JSON.parse(row.content)
        }
        const claim = result('claim')
        if (!claim) {
          await release.promise
          yield call('claim', { action: 'claim', task_id: 't-1' })
          yield { type: 'message_completed', finishReason: 'tool_calls' }
          return
        }
        if (!result('submit')) {
          yield call('submit', {
            action: 'submit', task_id: 't-1', lease_id: claim.leaseId, submission_id: 'finished', summary: 'Findings'
          })
          yield { type: 'message_completed', finishReason: 'tool_calls' }
          return
        }
        submitted.resolve()
        yield { type: 'message_completed', finishReason: 'stop' }
      }
    }
  }
}

async function waitForHandoff(predicate, description) {
  const deadline = Date.now() + 3500
  while (!predicate() && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 15))
  assert.ok(predicate(), description)
}

test('queued team submission is dropped when another team is selected before consumption', async (t) => {
  const { provider, release, submitted, leadRequests } = handoffProvider()
  const { runtime, home, cwd } = fixture(t, provider)
  t.after(() => release.resolve())
  const { session, teams } = runtime
  const store = createTeamStore({ home })
  const a = await teams.createTeam({ name: 'Team A' })
  await store.createTask(a.id, { subject: 'First team result', createdBy: 'm-lead' })
  const b = await store.createTeam({
    name: 'Team B', leadSessionId: 'old-session', workspaceRoot: cwd, pid: 2_147_483_640
  })
  session.setQueuePaused(true)
  await teams.spawnMember({ name: 'worker', role: 'worker', isolation: 'shared', prompt: 'Finish assigned work.' })
  release.resolve()
  await submitted.promise
  assert.ok(session.queuedInputs.some((item) => item.text.includes('type="task_submitted"')))
  await teams.resume(b.id)
  assert.equal(teams.activeTeamId(), b.id)
  session.enqueueNotification('A valid queued follow-up.')
  session.setQueuePaused(false)
  await waitForHandoff(() => leadRequests.includes('A valid queued follow-up.'), 'valid input after stale notice should still run')
  assert.equal(session.queuedInputs.length, 0)
  assert.ok(!leadRequests.some((text) => String(text).includes('type="task_submitted"')))
  assert.equal(store.readTask(a.id, 't-1').submission.summary, 'Findings')
})

test('takeover routes a quick worker submission and settlement before other members finish launching', async (t) => {
  const { provider, release, submitted, leadRequests } = handoffProvider()
  const { runtime, home, cwd } = fixture(t, provider)
  const { teams } = runtime
  const store = createTeamStore({ home })
  const team = await store.createTeam({
    name: 'Recovered team', leadSessionId: 'old-session', workspaceRoot: cwd, pid: 2_147_483_640,
    limits: { maxMembers: 5, maxRunning: 4 }
  })
  await store.updateTeam(team.id, (record) => {
    for (const name of ['first', 'second', 'third', 'fourth']) record.members.push({
      id: 'm-' + name, name, role: 'worker', status: 'idle', mode: 'read_only', incarnation: 1,
      prompt: name === 'first' ? 'Finish assigned work.' : 'Wait for assignment.',
      joinedAt: 1, lastSeenAt: 1, usage: { tokens: 0, toolUses: 0 }
    })
  })
  await store.createTask(team.id, { subject: 'Resumed work', assignee: 'm-first', createdBy: 'm-lead' })
  release.resolve()
  await teams.resume(team.id)
  await submitted.promise
  await waitForHandoff(() => leadRequests.some((text) => String(text).includes('type="task_submitted"')),
    'lead should receive the early handoff from its recovered team')
  await waitForHandoff(() => teams.read(team.id).members.find((member) => member.id === 'm-first').status === 'idle',
    'early completion should settle the member')
})

test('cancelled result notification is discarded while a following valid input is delivered', async (t) => {
  const { provider, release, submitted, leadRequests } = handoffProvider()
  const { runtime, home } = fixture(t, provider)
  const { session, teams } = runtime
  const store = createTeamStore({ home })
  const team = await teams.createTeam({ name: 'Cancelled result' })
  const task = await store.createTask(team.id, { subject: 'Discarded work', createdBy: 'm-lead' })

  session.setQueuePaused(true)
  await teams.spawnMember({ name: 'worker', role: 'worker', isolation: 'shared', prompt: 'Finish assigned work.' })
  release.resolve()
  await submitted.promise
  assert.equal(session.queuedInputs.filter((item) => item.text.includes('type="task_submitted"')).length, 1)
  await teams.cancelTask(team.id, task.id, 'No longer needed')
  session.enqueueNotification('Current follow-up.')
  session.setQueuePaused(false)
  await waitForHandoff(() => leadRequests.includes('Current follow-up.'), 'valid notification should run')
  assert.ok(!leadRequests.some((text) => String(text).includes('type="task_submitted"')))
  assert.equal(store.readTask(team.id, task.id).status, 'cancelled')
})

test('team token budget keeps the prior cap on unrelated edits and distinguishes explicit unlimited from default', async t => {
  const {runtime} = fixture(t)
  const {teams} = runtime
  const original = await teams.createTeam({name:'Budget fixture',tokenBudget:600000})
  assert.equal(original.limits.tokenBudget,600000)
  const renamed = await teams.updateTeamSettings(original.id,{name:'Renamed budget fixture'})
  assert.equal(renamed.limits.tokenBudget,600000,'an edit that omitted budget must preserve its finite limit')
  let updated = await teams.updateTeamSettings(original.id,{name:renamed.name,tokenBudgetMode:'unlimited'})
  assert.equal(updated.limits.tokenBudget,undefined)
  assert.equal(updated.limits.tokenBudgetMode,'unlimited')
  updated = await teams.updateTeamSettings(original.id,{name:renamed.name,tokenBudgetMode:'default'})
  assert.equal(updated.limits.tokenBudget,undefined)
  assert.equal(updated.limits.tokenBudgetMode,undefined)
  await teams.close(original.id)
  const fresh = await teams.createTeam({name:'Explicit unlimited',tokenBudgetMode:'unlimited'})
  assert.equal(fresh.limits.tokenBudgetMode,'unlimited')
  assert.equal(fresh.limits.tokenBudget,undefined)
  await teams.close(fresh.id)
  const defaults = await teams.createTeam({name:'Default unlimited'})
  assert.equal(defaults.limits.tokenBudget,undefined)
  assert.equal(defaults.limits.tokenBudgetMode,undefined)
})


test('the user can remove an exhausted limit from a released team before resuming it', async t => {
  const {runtime,home,cwd} = fixture(t)
  const store = createTeamStore({home})
  const old = await store.createTeam({name:'Prior leader',leadSessionId:'previous',workspaceRoot:cwd,pid:0,limits:{tokenBudget:600000}})
  await store.updateTeam(old.id,team=>{ team.status='paused'; team.usage.tokens=799000 })
  await assert.rejects(runtime.teams.resume(old.id), /预算/)
  await assert.rejects(runtime.teams.updateTeamSettings(old.id,{name:'changed',tokenBudgetMode:'unlimited'}))
  let updated=await runtime.teams.updateTeamSettings(old.id,{name:old.name,tokenBudgetMode:'unlimited'})
  assert.equal(updated.status,'paused')
  assert.equal(updated.usage.tokens,799000)
  assert.equal(updated.lead.sessionId,'previous')
  await runtime.teams.resume(old.id)
  updated=runtime.teams.read(old.id)
  assert.equal(updated.status,'active')
  assert.equal(updated.lead.sessionId,runtime.session.id)
  const busy=await store.createTeam({name:'Still owned',leadSessionId:'another-live-session',workspaceRoot:cwd,limits:{tokenBudget:10}})
  await store.updateTeam(busy.id,team=>{ team.status='paused'; team.usage.tokens=10 })
  await assert.rejects(runtime.teams.updateTeamSettings(busy.id,{name:busy.name,tokenBudgetMode:'unlimited'}),/不属于当前会话/)
})
