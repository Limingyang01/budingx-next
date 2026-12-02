import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { BUILT_IN_AGENTS } from '../dist/core/agent-definitions.js'
import { createProfile } from '../dist/storage/profiles.js'
import { createTeamStore } from '../dist/team/index.js'
import { createAgentRuntime } from '../dist/tui/runtime.js'
import { mountTty } from './helpers/mount-tty.mjs'

const done = { type: 'message_completed', finishReason: 'stop' }

async function mountTeamScreen(t, { provider = { async *stream() { yield done } }, prepareWorkspace } = {}) {
  const configProfile = createProfile({ label: 'screen', baseUrl: 'http://127.0.0.1:9/v1', model: 'fixture', tools: true })
  const commandOverrides = {}
  let runtime
  const ui = await mountTty(t, {
    columns: 66, rows: 24, fullScreen: true, strategy: 'ascii',
    config: { profileId: configProfile.id, baseUrl: configProfile.baseUrl, model: 'fixture', apiKey: 'fixture', source: 'file' },
    commandOverrides,
    sessionFactory({ root, gateway, configStore, getConfig }) {
      const cwd = join(root, 'repo')
      mkdirSync(cwd)
      writeFileSync(join(cwd, 'seed.txt'), 'local fixture data\n')
      prepareWorkspace?.(cwd, root)
      configStore.save({ version: 1, models: [configProfile], defaultModelId: configProfile.id })
      runtime = createAgentRuntime({
        cwd, home: root, configStore, getConfig, approval: gateway, provider,
        mode: 'workspace_edit', persistence: false
      })
      Object.assign(commandOverrides, { team: runtime.teams, taskPanel: runtime.taskPanel, agents: runtime.agents })
      return runtime.session
    }
  })
  t.after(() => rmSync(ui.root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }))
  return { ui, runtime }
}

test('typing /t and selecting /team opens the team manager', async (t) => {
  const { ui } = await mountTeamScreen(t)
  await ui.send('/t')
  await ui.waitFor((frame) => frame.includes('/tasks') && frame.includes('/team'))
  await ui.send('\x1b[B\r')
  await ui.waitFor((frame) => frame.includes('Team management') && frame.includes('N New'))
})

test('two team members occupy one prompt row and keep their results in /tasks', { timeout: 15_000 }, async (t) => {
  const involved = ['first-worker', 'second-worker', 'ordinary-agent']
  const entered = new Map(involved.map((name) => [name, Promise.withResolvers()]))
  const releases = new Map(involved.map((name) => [name, Promise.withResolvers()]))
  const provider = {
    async *stream({ messages }) {
      const prompt = messages.find(({ role }) => role === 'user')?.content
      const name = involved.find((candidate) => prompt === candidate)
      if (name) {
        if (!messages.some(({ role }) => role === 'tool')) {
          yield {
            type: 'tool_call_delta', index: 0, callId: name,
            nameDelta: 'Read', argsDelta: '{"file_path":"seed.txt"}'
          }
          yield { type: 'message_completed', finishReason: 'tool_calls' }
          return
        }
        entered.get(name).resolve()
        await releases.get(name).promise
        yield { type: 'text_delta', text: `Result from ${name}` }
      }
      yield done
    }
  }
  t.after(() => {
    for (const release of releases.values()) release.resolve()
  })
  const { ui, runtime } = await mountTeamScreen(t, { provider })

  await runtime.teams.createTeam({ name: 'layout' })
  for (const name of involved.slice(0, 2)) {
    await runtime.teams.spawnMember({ name, role: 'worker', isolation: 'shared', prompt: name })
  }
  await Promise.all(involved.slice(0, 2).map((name) => entered.get(name).promise))
  const active = await ui.waitFor((frame) => /^Running 2 agents|^2 team agents running/m.test(frame))
  assert.match(active, /^2 team agents running - \/team$/m)
  assert.doesNotMatch(active, /team layout\/|^Read\s*$|Backgrounded agent|Running 2 agents/m)
  assert.equal(active.split('\n').filter((line) => line.includes('team agents running')).length, 1)

  const ordinary = await runtime.agents.spawn({
    definition: BUILT_IN_AGENTS[0], prompt: 'ordinary-agent', description: 'team ordinary background agent',
    callId: 'ordinary', turnId: 'ordinary', runInBackground: true
  })
  assert.equal(ordinary.status, 'async_launched')
  await entered.get('ordinary-agent').promise
  const mixed = await ui.waitFor((frame) => /^team ordinary background agent\s*\nRead\s*$/m.test(frame))
  assert.match(mixed, /^2 team agents running - \/team$/m)
  assert.doesNotMatch(mixed, /Running 3 agents|team layout\//)
  releases.get('ordinary-agent').resolve()
  await ui.waitFor((frame) => !/^team ordinary background agent$/m.test(frame))

  releases.get('first-worker').resolve()
  const one = await ui.waitFor((frame) => /^1 team agent running - \/team$/m.test(frame))
  assert.doesNotMatch(one, /^team layout\/|^Read\s*$/m)
  releases.get('second-worker').resolve()
  const settled = await ui.waitFor((frame) => !/team agents? running|^team layout\/|^team ordinary/m.test(frame))
  assert.doesNotMatch(settled, /^Read\s*$|Backgrounded agent/m)

  await ui.send('/tasks\r')
  const tasks = await ui.waitFor((frame) => frame.includes('Background tasks'))
  assert.match(tasks, /Team agent layout\/first-worker · completed/)
  assert.match(tasks, /Team agent layout\/second-worker · completed/)
  await ui.send('\r')
  const detail = await ui.waitFor((frame) => frame.includes('Task details'))
  assert.match(detail, /Result from first-worker/)
})

test('/team creates, edits, and switches teams from its keyboard manager', { timeout: 15_000 }, async (t) => {
  const { ui, runtime } = await mountTeamScreen(t, {
    prepareWorkspace(cwd, root) {
      const git = (...args) => execFileSync('git', args, {
        cwd, env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: join(root, 'gitconfig') }
      })
      git('init', '-q', '-b', 'team-origin')
      git('add', 'seed.txt')
      git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.test', 'commit', '-qm', 'baseline')
    }
  })
  await ui.send('/team\r')
  const empty = await ui.waitFor((frame) => frame.includes('No teams'))
  assert.match(empty, /N New/)
  await ui.send('n')
  await ui.waitFor((frame) => frame.includes('Create team') && frame.includes('Team name'))
  for (const value of ['layout', '4', '2', '500']) await ui.send(`${value}\r`)
  assert.deepEqual(runtime.teams.list(), [], 'The draft stays local until Save')
  await ui.send('\r')
  await ui.waitFor((frame) => frame.includes('Team created'))
  const [saved] = runtime.teams.list()
  assert.equal(saved.name, 'layout')
  assert.equal(saved.host.originBranch, 'team-origin')
  assert.equal(saved.limits.maxMembers, 4)
  assert.equal(saved.limits.maxRunning, 2)
  assert.equal(saved.limits.tokenBudget, 500)
  assert.equal(runtime.teams.activeTeamId(), saved.id)
  await runtime.teams.spawnMember({ name: 'panel-worker', role: 'worker', prompt: 'Fixture worktree check.' })
  const worker = runtime.teams.read(saved.id).members.find(({ name }) => name === 'panel-worker')
  assert.ok(worker?.worktree)
  assert.equal(worker.worktree.baseBranch, 'team-origin')
  assert.notEqual(worker.worktree.path, saved.host.workspaceRoot)

  await ui.send('e')
  await ui.waitFor((frame) => frame.includes('Edit team') && frame.includes('layout'))
  await ui.send('\x15draft\x1b')
  assert.equal(runtime.teams.read(saved.id).name, 'layout')
  await ui.send('e')
  await ui.send('\x15revised\r')
  await ui.send('\x159\r')
  await ui.send('\r')
  await ui.send('\x15\r\r')
  await ui.waitFor((frame) => frame.includes('Team saved'))
  const revised = runtime.teams.read(saved.id)
  assert.equal(revised.name, 'revised')
  assert.equal(revised.limits.maxMembers, 9)
  assert.equal(revised.limits.maxRunning, 2)
  assert.equal(revised.limits.tokenBudget, undefined)

  await ui.waitFor(() => runtime.teams.read(saved.id).members.find(({ id }) => id === worker.id)?.status === 'idle')
  const dirtyFile = join(worker.worktree.path, 'unsaved.txt')
  writeFileSync(dirtyFile, 'fixture-only unsaved work\n')
  await ui.send('\r\x1b[B')
  const memberScreen = await ui.waitFor((frame) => /> \[Member\] panel-worker/.test(frame))
  assert.match(memberScreen, /Shift\+W/)
  await ui.send('W')
  await ui.waitFor((frame) => frame.includes('Discard and reclaim') && frame.includes('Y Confirm'))
  await ui.send('n')
  await ui.waitFor((frame) => /> \[Member\] panel-worker/.test(frame))
  assert.ok(existsSync(dirtyFile), 'declining the destructive preview preserves the worktree')
  await ui.send('W')
  await ui.waitFor((frame) => frame.includes('Discard and reclaim') && frame.includes('Y Confirm'))
  await ui.send('y')
  await ui.waitFor((frame) => frame.includes('已回收') && !frame.includes('Shift+W'))
  assert.equal(existsSync(worker.worktree.path), false)
  await ui.send('\x1b')

  const backup = await createTeamStore({ home: ui.root }).createTeam({
    name: 'another', leadSessionId: runtime.session.id, workspaceRoot: saved.host.workspaceRoot
  })
  await ui.waitFor((frame) => frame.includes('another'))
  assert.equal(runtime.teams.activeTeamId(), saved.id)
  await ui.send('\x1b[B')
  await ui.waitFor((frame) => />\s+another/.test(frame))
  await ui.send('u')
  await ui.waitFor((frame) => frame.includes('Team selected'))
  assert.equal(runtime.teams.activeTeamId(), backup.id)
  await ui.send('\r')
  await ui.waitFor((frame) => frame.includes('Members') && frame.includes('lead'))
  await ui.send('\x1b')
  await ui.send('c')
  await ui.waitFor((frame) => frame.includes('Y Confirm'))
  await ui.send('n')
  await ui.waitFor((frame) => frame.includes('Team management'))
  assert.equal(runtime.teams.read(backup.id).status, 'active')
  await ui.send('c')
  await ui.waitFor((frame) => frame.includes('Y Confirm'))
  await ui.send('y')
  await ui.waitFor((frame) => frame.includes('D Delete'))
  assert.equal(runtime.teams.read(backup.id).status, 'closed')
})
