import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { BUILT_IN_AGENTS } from '../dist/core/agent-definitions.js'
import { createProfile } from '../dist/storage/profiles.js'
import { createMemberWorktree, createTeamStore } from '../dist/team/index.js'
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
  const mixed = await ui.waitFor((frame) => frame.includes('Running 1 agent…') && frame.includes('team ordinary background agent'))
  assert.match(mixed, /^2 team agents running - \/team$/m)
  assert.doesNotMatch(mixed, /Running 3 agents|team layout\/|^Read\s*$|Backgrounded agent/m)
  releases.get('ordinary-agent').resolve()
  await ui.waitFor((frame) => !frame.includes('Running 1 agent…'))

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
  assert.match(detail, /Recent tools: Read/)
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

test('SP012 Team D previews dirty worktree, Escape preserves files and Y deletes the confirmed team', {timeout:20000}, async t => {
  const {ui,runtime} = await mountTeamScreen(t,{prepareWorkspace(cwd) {
    const git=(...args)=>execFileSync('git',['-C',cwd,...args],{stdio:'pipe'})
    git('init','-q','-b','team-delete-base')
    git('add','seed.txt')
    git('-c','user.name=Fixture','-c','user.email=fixture@example.test','commit','-qm','baseline')
  }})
  const team=await runtime.teams.createTeam({name:'delete-fixture'})
  await runtime.teams.spawnMember({name:'fixture-worker',role:'worker',prompt:'Fixture task.'})
  await ui.waitFor(()=>runtime.teams.read(team.id).members.find(m=>m.name==='fixture-worker')?.status==='idle')
  const worker=runtime.teams.read(team.id).members.find(m=>m.name==='fixture-worker')
  const dirty=join(worker.worktree.path,'uncommitted.txt')
  writeFileSync(dirty,'fixture only\n')
  await runtime.teams.close(team.id)
  await ui.send('/team\r')
  await ui.waitFor(frame=>frame.includes('D Delete'))
  await ui.send('d')
  await ui.waitFor(frame=>frame.includes('Y Confirm') && frame.includes('fixture-worker') && frame.includes('uncommitted'))
  await ui.send('\x1b')
  await ui.waitFor(frame=>frame.includes('D Delete'))
  assert.ok(existsSync(dirty))
  assert.equal(runtime.teams.read(team.id).status,'closed')
  await ui.send('d')
  await ui.waitFor(frame=>frame.includes('Y Confirm') && frame.includes('uncommitted'))
  await ui.send('y')
  await ui.waitFor(frame=>frame.includes('No teams') && frame.includes('Deleted team'))
  assert.equal(existsSync(worker.worktree.path),false)
  assert.equal(runtime.teams.list().length,0)
  if (runtime.shutdownTracing) {
    await runtime.shutdownTracing()
    t.diagnostic("team delete trace session: " + runtime.session.id)
  }
})

test('SP012 slash delete confirmation scrolls to the end of long checkout paths', async t => {
  const record = { id:'closed-list', name:'closed-list', status:'closed' }
  const preview = {
    teamId:record.id, teamName:record.name, token:'fixture', worktrees:Array.from({length:8},(_,i)=>({
      memberId:'w'+i, name:'worker'+i, kind:'member', pendingFiles:i, unmergedCommits:0,
      path:'/long-path-'+'nested/'.repeat(12)+'end-'+i
    }))
  }
  let deleted=0
  const team = { list:()=>[record], activeTeamId:()=>record.id, prepareDelete:async()=>preview, delete:async()=>{deleted++} }
  const ui=await mountTty(t,{columns:50,rows:18,fullScreen:true,strategy:'ascii',commandOverrides:{team}})
  t.after(()=>rmSync(ui.root,{recursive:true,force:true}))
  await ui.send('/team delete closed-list\r')
  await ui.waitFor(frame=>frame.includes('Permanently delete') && frame.includes('PgDn'))
  const hasLastPath = frame => frame.split('\n')
    .map(line => line.match(/^│(.*)│$/)?.[1].trimEnd() ?? '').join('').includes(preview.worktrees[7].path)
  for (let page = 0; page < 10 && !hasLastPath(ui.last()); page++) await ui.send('\x1b[6~')
  await ui.waitFor(frame => hasLastPath(frame) && frame.includes('confirm'))
  await ui.send('n')
  assert.equal(deleted,0)
})

test('/team budget explicitly selects unlimited or default without typing a number', {timeout:12000}, async t=>{
  const {ui,runtime}=await mountTeamScreen(t)
  await ui.send('/team\r')
  await ui.waitFor(frame=>frame.includes('No teams'))
  await ui.send('n')
  await ui.waitFor(frame=>frame.includes('Create team'))
  await ui.send('Budget choices\r\r\r')
  await ui.waitFor(frame=>frame.includes('Default (unlimited)'))
  await ui.send(' ')
  await ui.waitFor(frame=>frame.includes('Unlimited (explicit)'))
  await ui.send('\r\r')
  await ui.waitFor(frame=>frame.includes('Team created'))
  const [team]=runtime.teams.list()
  assert.equal(team.limits.tokenBudgetMode,'unlimited')
  assert.equal(team.limits.tokenBudget,undefined)
  await ui.send('e')
  await ui.send('\r\r\r600000\r\r')
  await ui.waitFor(frame=>frame.includes('Team saved'))
  assert.equal(runtime.teams.read(team.id).limits.tokenBudget,600000)
  await ui.send('e')
  await ui.send('\r\r\r ')
  await ui.waitFor(frame=>frame.includes('Unlimited (explicit)'))
  await ui.send('\r\r')
  await ui.waitFor(frame=>frame.includes('Team saved'))
  assert.equal(runtime.teams.read(team.id).limits.tokenBudget,undefined)
})

test('D closes a stale team without restarting members and requires a second worktree confirmation', { timeout: 25000 }, async t => {
  const { ui, runtime } = await mountTeamScreen(t, { prepareWorkspace(cwd) {
    const git = (...args) => execFileSync('git', ['-C', cwd, ...args], { stdio: 'pipe' })
    git('init', '-q', '-b', 'team-delete-base')
    git('add', 'seed.txt')
    git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.test', 'commit', '-qm', 'baseline')
  } })
  const home = ui.root
  const store = createTeamStore({ home })
  const team = await store.createTeam({
    name: 'stale-delete', workspaceRoot: join(home, 'repo'), originBranch: 'team-delete-base',
    leadSessionId: 'ended-session', pid: 0
  })
  const tree = await createMemberWorktree({ team, memberName: 'old-worker', home })
  const draft = join(tree.path, 'draft.txt')
  writeFileSync(draft, 'fixture draft\n')
  await store.updateTeam(team.id, record => {
    record.members.push({
      ...record.members[0], id: 'm-old-worker', name: 'old-worker', role: 'worker',
      status: 'running', prompt: 'must not restart', worktree: tree
    })
  })
  const task = await store.createTask(team.id, { subject: 'stale leased task', createdBy: 'm-lead' })
  await store.claimTask(team.id, task.id, 'm-old-worker')
  await ui.send('/team\r')
  await ui.waitFor(frame => frame.includes('stale-delete'))
  await ui.send('d')
  await ui.waitFor(frame => frame.includes('Close team') && frame.includes('Y Confirm'))
  await ui.send('n')
  await ui.waitFor(frame => frame.includes('Team management'))
  assert.equal(store.readTeam(team.id).status, 'active')
  assert.ok(existsSync(draft))
  await ui.send('d')
  await ui.waitFor(frame => frame.includes('Close team') && frame.includes('Y Confirm'))
  await ui.send('y')
  await ui.waitFor(frame => frame.includes('Permanently delete') && frame.includes('old-worker') && frame.includes('Y Confirm'))
  assert.equal(store.readTeam(team.id).status, 'closed')
  const oldWorker = store.readTeam(team.id).members.find(member => member.id === 'm-old-worker')
  assert.equal(oldWorker.status, 'stopped')
  assert.equal(oldWorker.incarnation, team.members[0].incarnation)
  assert.equal(oldWorker.agentId, undefined)
  assert.equal(store.readTask(team.id, task.id).status, 'cancelled')
  assert.equal(store.readTask(team.id, task.id).lease, undefined)
  await ui.send('n')
  await ui.waitFor(frame => frame.includes('Team management'))
  assert.ok(existsSync(draft))
  await ui.send('d')
  await ui.waitFor(frame => frame.includes('Permanently delete') && frame.includes('Y Confirm'))
  await ui.send('y')
  await ui.waitFor(frame => frame.includes('No teams'))
  assert.equal(runtime.teams.list().length, 0)
  assert.ok(!existsSync(tree.path))
})

test('closing for deletion rejects a live owner, a foreign host and malformed ownership', async t => {
  const { ui, runtime } = await mountTeamScreen(t)
  const store = createTeamStore({ home: ui.root })
  for (const ownership of [{ pid: process.pid }, { pid: 0, hostId: 'foreign-fixture' }, { pid: -1 }]) {
    const team = await store.createTeam({
      name: 'keep-' + ownership.pid, leadSessionId: 'other-session',
      workspaceRoot: join(ui.root, 'repo'), ...ownership
    })
    await assert.rejects(runtime.teams.close(team.id), /会话|主机/)
    assert.equal(store.readTeam(team.id).status, 'active')
  }
})
