// SP011 T9 · 运行时团队宿主装配冒烟（plan T9）。
// 只验证宿主端口接入、团队目录隔离与命令面读取；真实成员运行由 T10 覆盖。
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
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
  return { runtime, home }
}

test('T9-8 运行时暴露团队端口且与外部 store 共享数据根', async (t) => {
  const { runtime, home } = fixture(t)
  assert.ok(runtime.teams)
  assert.deepEqual(runtime.teams.list(), [])
  const list = await runTeamCommand('list', { team: runtime.teams })
  assert.equal(list.ok, true)
  assert.match(list.text, /暂无团队|No teams/)

  const store = createTeamStore({ home })
  const team = await store.createTeam({ name: 'smoke', leadSessionId: 'sp011-runtime', workspaceRoot: process.cwd() })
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
