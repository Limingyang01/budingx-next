import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { BUILT_IN_AGENTS } from '../dist/core/agent-definitions.js'
import { createAgentRegistry } from '../dist/core/agent-runtime.js'
import { ProjectMemory, projectKeyOf } from '../dist/storage/project-memory.js'
import { createTeamStore } from '../dist/team/index.js'
import { prepareAgentMemory } from '../dist/tui/agent-memory.js'
import { runCommand } from '../dist/tui/commands.js'
import { configureMemory, memorySettings } from '../dist/tui/memory-settings.js'
import { createMemoryTools } from '../dist/tui/memory-tools.js'
import { createAgentRuntime } from '../dist/tui/runtime.js'
import { createWorkspace } from '../dist/workspace/paths.js'
import { createPermissionPolicy } from '../dist/workspace/policy.js'

const prompt = 'Inspect the delegated fixture'
const search = { scope: 'project', query: 'private-needle' }
const agent = { description: 'Inspect fixture', prompt }
const definition = BUILT_IN_AGENTS.find(item => item.name === 'general-purpose')
const cli = fileURLToPath(new URL('../dist/tui/cli.js', import.meta.url))
const memoryNames = request => (request.tools ?? []).map(tool => tool.name)
  .filter(name => name.startsWith('memory_') || name === 'scratchpad')
const response = request => request.messages.findLast(message => message.role === 'tool')?.content

test('AC-45 /context memory shows only delegated receipt fields and preserves ordinary events', async () => {
  const events = [
    { action: 'memory_search', agentId: 'agent-one', parentSessionId: 'lead-session', source: 'teamScopes',
      scopes: ['session', 'daily'], scope: 'daily', count: 2, outcome: 'allowed', query: 'private-query', path: 'private-path' },
    { action: 'memory_read', agentId: 'agent-two', parentSessionId: 'lead-session', source: 'agentScopes',
      scopes: [], scope: 'project', outcome: 'blocked', reason: 'revoked', body: 'private-body', id: 'private-id' },
    { action: 'memory_forget', id: 'removed-id' }
  ]
  const context = { budget: () => ({ memory: { count: 0, entries: [], degraded: [], events } }) }
  const { message } = await runCommand('/context memory', { context, interactive: true })
  for (const value of ['agent-one', 'agent-two', 'lead-session', 'teamScopes', 'agentScopes',
    'session,daily', 'allowed', 'count=2', 'blocked', 'revoked', 'removed-id']) assert.ok(message.includes(value), value)
  assert.doesNotMatch(message, /private-/)
})

function project(t) {
  const home = realpathSync.native(mkdtempSync(join(tmpdir(), 'budingx-agent-memory-')))
  const cwd = join(home, 'sample project')
  mkdirSync(cwd)
  t.after(() => rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }))
  const settings = join(home, '.budingx', 'memory', 'settings', projectKeyOf(cwd) + '.json')
  function config(...args) {
    return spawnSync(process.execPath, [cli, 'memory', 'config', ...args], {
      cwd, encoding: 'utf8', timeout: 15000,
      env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, HOME: home, USERPROFILE: home }
    })
  }
  return { home, cwd, settings, config }
}

test('AC-45 project grants default to empty, preserve older settings and never inherit a global grant', t => {
  const { home, cwd, settings } = project(t)
  configureMemory(home, cwd, { mode: 'refresh', scopes: { daily: false } })
  assert.deepEqual(memorySettings(home, cwd).agentScopes, [])
  assert.deepEqual(memorySettings(home, cwd).teamScopes, [])
  assert.throws(() => configureMemory(home, undefined, { teamScopes: ['project'] }))
  configureMemory(home, cwd, { agentScopes: ['session', 'daily'], teamScopes: ['worktree'] })
  const current = memorySettings(home, cwd)
  assert.equal(current.mode, 'refresh')
  assert.ok(current.disabledScopes.includes('daily'))
  assert.deepEqual(current.teamScopes, ['worktree'])
  assert.deepEqual(memorySettings(home, home).agentScopes, [])
  writeFileSync(settings, '{"agentScopes":["project","global"]}')
  assert.deepEqual(memorySettings(home, cwd).agentScopes, [])
  assert.equal(memorySettings(home, cwd).enabled, false)
})

test('AC-45 real CLI separates grants, rejects invalid scopes atomically and supports none', t => {
  const { config, settings } = project(t)
  const grant = config('--agent-scopes', 'project,session,daily', '--team-scopes', 'repository,worktree')
  assert.equal(grant.status, 0, grant.stderr)
  assert.deepEqual(JSON.parse(grant.stdout).agentScopes, ['project', 'session', 'daily'])
  const saved = readFileSync(settings, 'utf8')
  for (const args of [['--agent-scopes', 'project,global'], ['--team-scopes', 'workspace'],
    ['--agent-scopes', 'none,daily'], ['--team-scopes', 'project,,session'],
    ['--global', '--confirm', '--agent-scopes', 'project']]) {
    assert.equal(config(...args).status, 1, args.join(' '))
    assert.equal(readFileSync(settings, 'utf8'), saved)
  }
  const revoked = JSON.parse(config('--agent-scopes', 'none').stdout)
  assert.deepEqual(revoked.agentScopes, [])
  assert.deepEqual(revoked.teamScopes, ['repository', 'worktree'])
  assert.deepEqual(JSON.parse(config('--team-scopes', 'none').stdout).teamScopes, [])
})

function fixture(t, grants = {}, options = {}) {
  let runtime
  t.after(() => runtime?.session.dispose())
  const files = project(t)
  const { home, cwd, settings } = files
  mkdirSync(dirname(settings), { recursive: true })
  writeFileSync(settings, JSON.stringify(grants))
  const parent = [], child = [], steps = [], approvals = []
  const profile = { id: 'fixture', model: 'fixture', baseUrl: 'https://fixture.invalid', capabilities: { tools: true } }
  const provider = {
    async *stream(request) {
      const isChild = request.messages.some(message => message.role === 'user' && message.content === prompt)
      const requests = isChild ? child : parent
      requests.push(request)
      const next = isChild ? steps.shift() : requests.length === 1 ? options.launch : undefined
      const invocation = typeof next === 'function' ? await next() : next
      if (invocation) {
        const [name, input] = invocation
        yield { type: 'tool_call_delta', index: 0, callId: 'call-' + requests.length,
          nameDelta: name, argsDelta: JSON.stringify(input) }
        yield { type: 'message_completed', finishReason: 'tool_calls' }
      } else {
        yield { type: 'text_delta', text: 'done' }
        yield { type: 'message_completed', finishReason: 'stop' }
      }
    }
  }
  runtime = createAgentRuntime({
    cwd, home, sessionId: 'lead-session', provider, mode: 'read_only', hooks: options.hooks,
    configStore: { load: () => ({ models: [profile] }) },
    getConfig: () => ({ ...profile, profileId: profile.id, apiKey: '', timeoutMs: 5000 }),
    approval: { request: async request => { approvals.push(request); return { outcome: 'deny', via: 'user' } } }
  })
  const { session, agents, teams } = runtime
  const store = (scope, sessionId = session.id) => new ProjectMemory({ home, projectRoot: cwd, sessionId }, scope)
  const audit = () => runtime.context.budget().memory.events.filter(event => event.agentId)
  const spawn = overrides => agents.spawn({ ...agent, definition, callId: 'delegate', turnId: 'turn', ...overrides })
  function turn(allowedSkillTools) {
    return new Promise(resolve => {
      const off = session.on(event => {
        if (event.type !== 'turn_finalized') return
        off()
        resolve(event.outcome)
      })
      session.submit('Please run this task with the requested team or agent', { allowedSkillTools })
    })
  }
  return { ...files, store, child, parent, steps, approvals, runtime, provider, agents, teams, audit, spawn, turn }
}

test('AC-45 Agent dispatch reads the parent session and searches project with no model-supplied grant', async t => {
  const f = fixture(t, {}, { launch: ['Agent', agent] })
  const grant = f.config('--agent-scopes', 'project,session')
  assert.equal(grant.status, 0, grant.stderr)
  const { id } = f.store('session').write('note', 'parent-only-detail').entry
  f.store('session', 'another-session').write('note', 'other-secret')
  f.store('project').write('topic', 'private-needle')
  f.steps.push(['memory_search', search], ['memory_read', { scope: 'session', id }])
  assert.equal(await f.turn(), 'completed')
  assert.ok(memoryNames(f.parent[0]).includes('memory_write'))
  assert.deepEqual(memoryNames(f.child[0]), ['memory_read', 'memory_search'])
  for (const tool of f.child[0].tools.filter(tool => memoryNames(f.child[0]).includes(tool.name))) {
    assert.deepEqual(tool.parameters.properties.scope.enum, ['project', 'session'])
    assert.doesNotMatch(JSON.stringify(tool), /workspace|global|sessionId/)
  }
  assert.equal(JSON.parse(response(f.child[1])).count, 1)
  assert.equal(JSON.parse(response(f.child[2])).entry.body, 'parent-only-detail')
  const [record] = f.agents.list()
  assert.doesNotMatch(JSON.stringify(record.session.history), /private-needle|parent-only-detail|other-secret/)
  assert.doesNotMatch(JSON.stringify(f.child), /other-secret/)
  assert.deepEqual(f.audit().map(e => [e.agentId, e.parentSessionId, e.source, e.action, e.scope, e.outcome, e.count]), [
    [record.agentId, 'lead-session', 'agentScopes', 'memory_search', 'project', 'allowed', 1],
    [record.agentId, 'lead-session', 'agentScopes', 'memory_read', 'session', 'allowed', 1]
  ])
  assert.doesNotMatch(JSON.stringify(f.audit()), /private-needle|parent-only-detail|other-secret|sample project/)
})

test('AC-45 Agent can only narrow scopes and inherits the active skill tool allowlist', async t => {
  const f = fixture(t, { agentScopes: ['project', 'session'] }, {
    launch: ['Agent', { ...agent, memory_scopes: ['session', 'repository'], parentSessionId: 'another-session' }]
  })
  f.store('session').write('note', 'private-needle')
  f.steps.push(['memory_search', { ...search, scope: 'session' }], ['memory_search', search])
  assert.equal(await f.turn(['Agent', 'memory_search']), 'completed')
  assert.deepEqual(memoryNames(f.child[0]), ['memory_search'])
  assert.deepEqual(f.child[0].tools[0].parameters.properties.scope.enum, ['session'])
  assert.equal(JSON.parse(response(f.child[1])).count, 1)
  assert.equal(f.audit().at(-1).outcome, 'blocked')
  assert.deepEqual(f.audit().at(-1).scopes, ['session'])
})

test('AC-45 no project grant means no delegated reads and an audit of rejected write or scratchpad calls', async t => {
  const f = fixture(t)
  f.steps.push(['memory_write', { ...search, title: 'fake', body: 'private-write' }], ['scratchpad', { action: 'list' }])
  await f.spawn({ memoryScopes: ['project'] })
  assert.deepEqual(memoryNames(f.child[0]), [])
  assert.deepEqual(f.audit().map(e => [e.action, e.outcome]), [['memory_write', 'blocked'], ['scratchpad', 'blocked']])
  assert.equal(f.store('project').count(), 0)
  assert.doesNotMatch(JSON.stringify(f.audit()), /private-write|private-needle/)
  assert.doesNotMatch(JSON.stringify(f.child), /private-write|private-needle/)
  assert.doesNotMatch(JSON.stringify(f.agents.list()[0].session.history), /private-write|private-needle/)
})

test('AC-45 a host-provided team tool table cannot forward the coordinator memory handlers', async t => {
  const f = fixture(t, { agentScopes: ['project'], teamScopes: ['project'] })
  const tools = createMemoryTools({ home: f.home, projectRoot: f.cwd, sessionId: () => 'lead-session' })
  await f.spawn({ traceScope: 'team_member', tools })
  assert.deepEqual(memoryNames(f.child.at(-1)), [])
})

test('AC-45 registry enforces the read-only delegated tool boundary even for a misconfigured host', async t => {
  const f = fixture(t)
  const tools = createMemoryTools({ home: f.home, projectRoot: f.cwd, sessionId: () => 'lead-session' })
  const registry = createAgentRegistry({
    parentSession: f.runtime.session, tools, provider: f.provider, policy: f.runtime.policy,
    resolveSnapshot: () => ({ model: 'fixture', modelId: 'fixture', capabilities: { tools: true } }),
    approval: { request: async () => ({ outcome: 'deny', via: 'user' }) },
    createChildPolicy: () => createPermissionPolicy({ workspace: f.runtime.workspace }),
    prepareMemory: () => () => ({
      tools: tools.map(tool => ({ ...tool, coordinatorOnly: tool.name === 'memory_read' })),
      blocked() {}
    })
  })
  t.after(() => registry.dispose())
  await registry.spawn({ ...agent, callId: 'call', turnId: 'turn', definition,
    allowedToolNames: ['memory_read', 'memory_write', 'scratchpad'] })
  assert.deepEqual(memoryNames(f.child[0]), [])
})

test('AC-45 repository, worktree and daily searches stay in their own scope and respect child policy changes', async t => {
  const scopes = ['repository', 'worktree', 'daily']
  const f = fixture(t, { agentScopes: scopes })
  const policy = createPermissionPolicy({ workspace: createWorkspace(f.cwd), mode: 'read_only' })
  for (const scope of scopes) {
    f.store(scope).write('topic', 'private-needle ' + scope)
    f.steps.push(['memory_search', { ...search, scope }])
  }
  f.steps.push(() => {
    policy.setRules([{ id: 'block', tool: 'memory_search', action: 'deny' }])
    return ['memory_search', { ...search, scope: 'repository' }]
  })
  await f.spawn({ permissionPolicy: policy })
  assert.deepEqual(memoryNames(f.child[0]), ['memory_read', 'memory_search'])
  assert.deepEqual(f.child.slice(1, 4).map(request =>
    JSON.parse(response(request)).entries.map(entry => entry.scope)), [['repository'], ['worktree'], ['daily']])
  assert.equal(f.audit().at(-1).outcome, 'blocked')
  assert.match(f.audit().at(-1).reason, /policy/i)
})

test('AC-45 delegated tools reject global, aggregate, forged owner and non-schema inputs before approval', async t => {
  const f = fixture(t, { agentScopes: ['project', 'session'], scopes: { global: true } })
  f.store('project').write('note', 'private-needle')
  f.steps.push(['memory_search', { ...search, scope: 'global' }], ['memory_search', { ...search, scope: 'workspace' }],
    ['memory_search', { ...search, sessionId: 'another-session' }], ['memory_search', { ...search, parentSessionId: 'fake' }],
    ['memory_search', { ...search, projectRoot: 'other' }])
  await f.spawn()
  assert.equal(f.audit().length, 5)
  assert.ok(f.audit().every(event => event.outcome === 'blocked'))
  assert.deepEqual(f.approvals, [])
  assert.doesNotMatch(JSON.stringify(f.child.slice(1).map(response)), /private-needle/)
})

test('AC-45 background delegation respects definitions, live policy, scope switches and revocation', async t => {
  const f = fixture(t, { agentScopes: ['project'] })
  f.store('project').write('topic', 'private-needle')
  const change = patch => () => {
    configureMemory(f.home, f.cwd, patch)
    return ['memory_search', search]
  }
  f.steps.push(['memory_search', search], change({ scopes: { project: false } }),
    change({ scopes: { project: true }, recall: false }), change({ recall: true }), () => {
      f.runtime.policy.setRules([{ id: 'block', tool: 'memory_search', action: 'deny' }])
      return ['memory_search', search]
    }, () => {
      f.runtime.policy.setRules([])
      return ['memory_search', search]
    }, change({ agentScopes: [] }))
  const result = await f.spawn({ runInBackground: true, definition: { ...definition, disallowedTools: ['memory_read'] } })
  assert.equal(result.status, 'async_launched')
  assert.equal((await f.agents.taskOutput(result.agentId)).status, 'completed')
  assert.deepEqual(memoryNames(f.child[0]), ['memory_search'])
  assert.equal(JSON.parse(response(f.child[1])).count, 1)
  assert.deepEqual(f.audit().map(e => e.outcome), ['allowed', 'blocked', 'blocked', 'allowed', 'blocked', 'allowed', 'blocked'])
  assert.match(f.audit()[4].reason, /policy/i)
  assert.match(f.audit().at(-1).reason, /revoked/i)
})

test('AC-45 parent hooks block reads, rewrites and mid-hook revocation without receiving search text', async t => {
  const calls = []
  const hooks = { async run(event, input) {
    if (event !== 'PreToolUse') return { blocked: false }
    calls.push(input)
    if (calls.length === 1) return { blocked: true, reason: 'private-reason' }
    if (calls.length === 2) return { blocked: false, updatedInput: { scope: 'global' } }
    configureMemory(f.home, f.cwd, { agentScopes: [] })
    return { blocked: false, permissionDecision: 'allow' }
  } }
  const f = fixture(t, { agentScopes: ['project'] }, { hooks })
  f.steps.push(...Array.from({ length: 3 }, () => ['memory_search', search]))
  await f.spawn()
  assert.equal(calls.length, 3)
  assert.deepEqual(f.audit().map(e => e.outcome), ['blocked', 'blocked', 'blocked'])
  assert.match(f.audit()[0].reason, /hook/)
  assert.match(f.audit()[2].reason, /revoked/)
  assert.doesNotMatch(JSON.stringify([calls, f.audit(), f.child]), /private-needle|private-reason/)
})

test('AC-45 a foreign session ID cannot select a note, failure hooks and diagnostics expose no content', async t => {
  const calls = []
  const hooks = { async run(event, input) {
    calls.push({ event, input })
    return { blocked: false }
  } }
  const f = fixture(t, { agentScopes: ['session'] }, { hooks })
  const { id } = f.store('session', 'foreign-session').write('secret', 'foreign-detail').entry
  f.steps.push(['memory_read', { scope: 'session', id }])
  const result = await f.spawn()
  assert.equal(result.status, 'completed')
  assert.deepEqual(calls.map(call => call.event), ['PreToolUse', 'PostToolUseFailure'])
  assert.equal(calls[1].input.agent_id, result.agentId)
  assert.equal(calls[1].input.session_id, 'lead-session')
  assert.equal(calls[1].input.tool_response.is_error, true)
  assert.equal(f.audit().at(-1).reason, 'not-found')
  assert.doesNotMatch(JSON.stringify([calls, f.child, f.audit()]), /foreign-detail|foreign-session/)
})

test('AC-45 binding rejects a different child, revoked tool, switched session, switched or replaced workspace', async t => {
  const { home, cwd } = project(t)
  configureMemory(home, cwd, { agentScopes: ['project'] })
  new ProjectMemory({ home, projectRoot: cwd }).write('topic', 'private-needle')
  const original = createWorkspace(cwd)
  const policy = createPermissionPolicy({ workspace: original })
  let active = original
  let owner = 'lead'
  let allowed = true
  const events = []
  const bind = prepareAgentMemory({
    home, workspace: () => active, sessionId: () => owner, policy, onEvent: event => events.push(event)
  }, { agentId: 'child', parentSessionId: 'lead', team: false, allows: () => allowed })
  const tool = bind(policy).tools.find(tool => tool.name === 'memory_search')
  const run = (sessionId = 'child') => tool.execute(search, { sessionId, signal: new AbortController().signal })
  assert.equal(JSON.parse(await run()).count, 1)
  await assert.rejects(run('lead'), /session-changed/)
  allowed = false
  await assert.rejects(run(), /allowlist/)
  allowed = true
  owner = 'foreign'
  await assert.rejects(run(), /session-changed/)
  assert.ok(events.every(event => event.parentSessionId === 'lead'))
  owner = 'lead'
  active = createWorkspace(home)
  await assert.rejects(run(), /workspace-changed/)
  active = original
  renameSync(cwd, join(home, 'original'))
  mkdirSync(cwd)
  await assert.rejects(run(), /workspace-changed/)
})

test('AC-45 revocation while completing a read withholds the result and reports the live subset', async t => {
  const hooks = { async run(event, input) {
    if (event === 'PostToolUse') {
      assert.equal(input.tool_response.content, '[private memory result]')
      configureMemory(f.home, f.cwd, { agentScopes: ['session', 'repository'] })
    }
    return { blocked: false }
  } }
  const f = fixture(t, { agentScopes: ['session', 'project'] }, { hooks })
  f.store('project').write('topic', 'private-needle')
  f.steps.push(['memory_search', search], ['memory_search', { ...search, scope: 'repository' }])
  await f.spawn()
  assert.deepEqual(f.audit().map(e => [e.outcome, e.scopes]), [['blocked', ['session']], ['blocked', ['session']]])
  assert.doesNotMatch(JSON.stringify(f.child), /private-needle/)
})

test('AC-45 Team shared members require teamScopes and lose access on revocation', async t => {
  const f = fixture(t, { agentScopes: ['project'] })
  f.store('session').write('topic', 'private-needle')
  await f.teams.createTeam({ name: 'test', originBranch: 'fixture' })
  const launch = async name => {
    const { agentId } = await f.teams.spawnMember({ name, role: 'worker', isolation: 'shared', prompt })
    await f.agents.taskOutput(agentId)
    return agentId
  }
  await launch('first')
  assert.deepEqual(memoryNames(f.child[0]), [])
  configureMemory(f.home, f.cwd, { teamScopes: ['session'] })
  const request = ['memory_search', { ...search, scope: 'session' }]
  f.steps.push(request, () => {
    configureMemory(f.home, f.cwd, { teamScopes: [] })
    return request
  })
  const id = await launch('second')
  assert.deepEqual(memoryNames(f.child[1]), ['memory_read', 'memory_search'])
  assert.ok(f.child[1].tools.some(tool => tool.name === 'TeamTask'))
  assert.equal(JSON.parse(response(f.child[2])).count, 1)
  assert.deepEqual(f.audit().map(e => [e.agentId, e.source, e.outcome]), [
    [id, 'teamScopes', 'allowed'], [id, 'teamScopes', 'blocked']
  ])
})

test('AC-45 Team tool forwards the lead allowlist and checks the live team workspace', async t => {
  const f = fixture(t, { teamScopes: ['project'] }, {
    launch: ['Team', { action: 'spawn', member_name: 'worker', role: 'worker', isolation: 'shared', prompt }]
  })
  const team = await f.teams.createTeam({ name: 'review', originBranch: 'fixture' })
  const store = createTeamStore({ home: f.home })
  f.steps.push(['memory_search', search], async () => {
    await store.updateTeam(team.id, record => { record.host.workspaceRoot = f.home })
    return ['memory_search', search]
  })
  assert.equal(await f.turn(['Team', 'memory_search']), 'completed')
  const [record] = f.agents.list()
  await f.agents.taskOutput(record.agentId)
  assert.deepEqual(memoryNames(f.child[0]), ['memory_search'])
  assert.deepEqual(f.audit().map(e => e.outcome), ['allowed', 'blocked'])
})
