// SP011 T9 · /team 命令（plan T9；design §9.1）。
// 命令面只做展示与授权编排；合并/回收语义由团队层单测覆盖。
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createCommandRegistry } from '../../tui/dist/tui/commands/registry.js'
import { registerBuiltinCommands } from '../../tui/dist/tui/commands/index.js'
import { runTeamCommand } from '../../tui/dist/tui/team-command.js'

function makeSurface(overrides = {}) {
  const calls = []
  const confirms = []
  const team = {
    id: 'alpha-1234abcd',
    name: 'alpha',
    slug: 'alpha',
    status: 'active',
    limits: { maxMembers: 5, maxRunning: 3, leaseTtlMs: 60_000 },
    usage: { tokens: 10, tasks: 1 },
    members: [
      { id: 'm-lead', name: 'lead', role: 'lead', status: 'running', mode: 'workspace_edit' },
      {
        id: 'm-worker', name: 'worker', role: 'worker', status: 'idle', mode: 'workspace_edit',
        worktree: { path: '/wt/worker', branch: 'main-budingx/t-alpha-worker', baseBranch: 'main' }
      }
    ]
  }
  const tasks = [{
    id: 't-1', status: 'in_progress', dependsOn: [], blocks: [], assignee: 'm-worker',
    progress: { attempts: 1, notes: [] },
    lease: { memberId: 'm-worker', expiresAt: Date.now() + 30_000 }
  }]
  const mergePreview = {
    taskId: 't-1',
    source: { branch: 'main-budingx/t-alpha-worker', head: 'a'.repeat(40), path: '/wt/worker' },
    target: { branch: 'main', head: 'b'.repeat(40), path: '/repo' },
    verification: { by: 'm-lead', evidence: 'tests pass' },
    stat: ' feature.txt | 1 +',
    files: [{ status: 'A', path: 'feature.txt' }]
  }
  const surface = {
    list: () => [team],
    read: (id) => { assert.equal(id, team.id); return team },
    tasks: (id) => { assert.equal(id, team.id); return tasks },
    activeTeamId: () => team.id,
    resume: async (id) => { calls.push(['resume', id]); return [] },
    stopMember: async (id, ref) => { calls.push(['stop', id, ref]); return { id: ref, status: 'stopped' } },
    cancelTask: async (id, taskId) => { calls.push(['cancel', id, taskId]); return { id: taskId } },
    close: async (id) => { calls.push(['close', id]); return { ...team, status: 'closed' } },
    prepareDelete: async () => ({teamId:team.id,teamName:team.name,token:'fixture',worktrees:[]}),
    delete: async (id) => { calls.push(['delete', id]) },
    prepareMerge: async (id, taskId) => { calls.push(['prepareMerge', id, taskId]); return mergePreview },
    merge: async (id, taskId) => { calls.push(['merge', id, taskId]); return mergePreview },
    prepareMemberRemoval: async (id, ref) => {
      calls.push(['prepareRemove', id, ref])
      return { memberId: 'm-worker', name: ref, path: '/wt/worker', branch: 'main-budingx/t', head: 'c'.repeat(40), pendingFiles: 2, unmergedCommits: 1 }
    },
    removeMember: async (id, ref, options) => {
      calls.push(['removeMember', id, ref, options])
      return { path: '/wt/worker', discardedFiles: 2, discardedCommits: 1 }
    },
    prepareReviewRemoval: async (id, ref) => {
      calls.push(['prepareReview', id, ref])
      return { memberId: 'm-worker', taskId: 't-1', path: '/wt/review', commit: 'd'.repeat(40), pendingFiles: 1 }
    },
    removeReview: async (id, ref, options) => {
      calls.push(['removeReview', id, ref, options])
      return { path: '/wt/review', discardedFiles: 1 }
    },
    ...overrides
  }
  const confirm = (answer) => async (request) => {
    confirms.push(request)
    return typeof answer === 'function' ? answer(request) : answer
  }
  return { surface, calls, confirms, confirm, team, tasks }
}

test('T9-1 /team list 与 status 展示成员、任务负责人/依赖/readiness', async () => {
  const { surface } = makeSurface()
  const list = await runTeamCommand('list', { team: surface })
  assert.ok(list.text.includes('alpha'))
  assert.ok(list.text.includes('*'))
  const status = await runTeamCommand('status alpha', { team: surface })
  assert.ok(status.text.includes('m-worker'))
  assert.ok(status.text.includes('t-1'))
  assert.ok(status.text.includes('owner=m-worker'))
  assert.ok(status.text.includes('lease='))
  const pendingSurface = makeSurface()
  pendingSurface.surface.tasks = () => [
    { id: 't-3', status: 'pending', dependsOn: [], blocks: ['t-2'], progress: { attempts: 0, notes: [] } },
    { id: 't-2', status: 'pending', dependsOn: ['t-3'], blocks: [], progress: { attempts: 0, notes: [] } }
  ]
  pendingSurface.surface.read = () => pendingSurface.team
  const pending = await runTeamCommand('status', { team: pendingSurface.surface })
  assert.ok(pending.text.includes('readiness=waiting'))
})

test('T9-2 缺少宿主或未知子命令给出用法', async () => {
  assert.equal((await runTeamCommand('list', {})).ok, false)
  const { surface } = makeSurface()
  const unknown = await runTeamCommand('dance', { team: surface })
  assert.equal(unknown.ok, false)
  assert.match(unknown.text, /用法/)
})

test('T9-3 合并需要确认；拒绝不执行，批准展示源/目标与核验', async () => {
  const denied = makeSurface()
  const deniedResult = await runTeamCommand('merge t-1', {
    team: denied.surface, confirm: denied.confirm(false)
  })
  assert.equal(deniedResult.ok, false)
  assert.equal(denied.calls.filter(([name]) => name === 'merge').length, 0)

  const approved = makeSurface()
  const result = await runTeamCommand('merge t-1', {
    team: approved.surface, confirm: approved.confirm(true)
  })
  assert.equal(result.ok, true)
  assert.ok(approved.confirms[0].summary.includes('main-budingx/t-alpha-worker'))
  assert.ok(approved.confirms[0].preview.some((line) => line.includes('核验')))
  assert.ok(result.text.includes('已合并'))
})

test('T9-4 回收成员：预览残留、--discard 传递与授权 id', async () => {
  const denied = makeSurface()
  await runTeamCommand('remove worker --discard', {
    team: denied.surface, confirm: denied.confirm(false)
  })
  assert.equal(denied.calls.filter(([name]) => name === 'removeMember').length, 0)

  const env = makeSurface()
  const result = await runTeamCommand('remove worker --discard', {
    team: env.surface, confirm: env.confirm(true)
  })
  assert.equal(result.ok, true)
  const call = env.calls.find(([name]) => name === 'removeMember')
  assert.ok(call, JSON.stringify(env.calls))
  const options = call[3]
  assert.equal(options.discardChanges, true)
  assert.ok(options.authorizationId.startsWith('team-remove-'))
  assert.equal(options.expected.path, '/wt/worker')
  assert.ok(env.confirms[0].preview.some((line) => line.includes('未提交文件 2')))
  assert.ok(env.confirms[0].preview.some((line) => line.includes('确认后会丢弃')))
})

test('T9-5 审查工作树回收走同一确认与授权路径', async () => {
  const env = makeSurface()
  const result = await runTeamCommand('remove-review worker', {
    team: env.surface, confirm: env.confirm(true)
  })
  assert.equal(result.ok, true)
  const call = env.calls.find(([name]) => name === 'removeReview')
  assert.ok(call)
  assert.equal(call[3].expectedCommit, 'd'.repeat(40))
  assert.equal(call[3].discardChanges, false)
  assert.ok(!env.confirms[0].preview.some((line) => line.includes('确认后会丢弃')))
})

test('T9-6 resume/close/delete 均需确认，delete 拒绝时不执行', async () => {
  const env = makeSurface()
  await runTeamCommand('resume alpha', { team: env.surface, confirm: env.confirm(true) })
  await runTeamCommand('close alpha', { team: env.surface, confirm: env.confirm(true) })
  const denied = await runTeamCommand('delete alpha', { team: env.surface, confirm: env.confirm(false) })
  assert.equal(denied.ok, false)
  assert.equal(env.calls.filter(([name]) => name === 'delete').length, 0)
  const approved = await runTeamCommand('delete alpha', { team: env.surface, confirm: env.confirm(true) })
  assert.equal(approved.ok, true)
  assert.deepEqual(env.calls.filter(([name]) => name === 'delete'), [['delete', env.team.id]])
})

test('T9-7 /team 已注册到内置命令注册表', () => {
  const registry = registerBuiltinCommands(createCommandRegistry())
  assert.ok(registry.get('team'))
  assert.match(registry.get('team').summary, /团队/)
})

test('T9-10 /team 无参数在交互模式下打开团队面板', async () => {
  const { surface } = makeSurface()
  const registry = registerBuiltinCommands(createCommandRegistry())
  const result = await registry.get('team').run('', { interactive: true, team: surface, lang: 'zh' })
  assert.equal(result.kind, 'text')
  assert.equal(result.outcome?.handled, true)
  assert.equal(result.outcome?.openTeam, true)
})

test('T9 通过面板确认时使用精确团队 ID 和已展示的操作快照', async () => {
  const env = makeSurface()
  const shadow = { ...env.team, id: 'shadow-1234', name: env.team.id, slug: env.team.id }
  env.surface.list = () => [shadow, env.team]
  const preview = await env.surface.prepareMerge(env.team.id, 't-1')
  env.surface.merge = async (id, taskId, expected) => {
    assert.equal(id, env.team.id)
    assert.equal(taskId, preview.taskId)
    assert.equal(expected, preview)
    return expected
  }
  const result = await runTeamCommand('merge t-1', {
    team: env.surface, teamId: env.team.id, confirm: env.confirm(true)
  })
  assert.equal(result.ok, true, result.text)
})

test('SP012 /team delete previews each checkout once and passes the exact accepted snapshot', async () => {
  const env = makeSurface()
  env.team.status = 'closed'
  const snapshot = {
    teamId: env.team.id, teamName: env.team.name, token: 'test-only-preview',
    worktrees: [
      { memberId: 'm1', name:'worker', kind:'member', path:'/wt/worker', pendingFiles:2, unmergedCommits:1 },
      { memberId: 'm2', name:'reviewer', kind:'review', path:'/wt/review', pendingFiles:0, unmergedCommits:0 }
    ]
  }
  let deletions = 0
  env.surface.prepareDelete = async id => {
    assert.equal(id, env.team.id)
    return snapshot
  }
  env.surface.delete = async (id, expected) => {
    assert.equal(id, env.team.id)
    assert.strictEqual(expected, snapshot)
    deletions++
  }
  for (const accept of [false,true]) {
    const result = await runTeamCommand('delete alpha', {team:env.surface, confirm:env.confirm(accept)})
    const request = env.confirms.at(-1)
    assert.match(request.summary,/alpha/)
    for (const value of ['/wt/worker','/wt/review','审查','2','未提交']) assert.ok(request.preview.join('\n').includes(value))
    assert.equal(result.ok,accept)
    assert.equal(deletions, Number(accept))
  }
  assert.equal(env.confirms.length,2)
  const cmd = registerBuiltinCommands(createCommandRegistry()).get('team')
  await cmd.run('delete alpha',{interactive:false,team:env.surface,confirm:env.confirm(true)})
  assert.equal(env.confirms.length,2)
  assert.equal(deletions,1)
})

test('/team delete confirms closing an active team before preparing checkout removal', async () => {
  const env = makeSurface()
  const events = []
  env.surface.close = async id => {
    assert.equal(id, env.team.id)
    events.push('close')
    env.team.status = 'closed'
    return env.team
  }
  env.surface.prepareDelete = async id => {
    assert.equal(id, env.team.id)
    assert.equal(env.team.status, 'closed')
    events.push('preview')
    return { teamId: id, teamName: env.team.name, token: 'snapshot', worktrees: [] }
  }
  env.surface.delete = async (id, preview) => {
    assert.equal(id, env.team.id)
    assert.equal(preview.token, 'snapshot')
    events.push('delete')
  }
  await runTeamCommand('delete alpha', { team: env.surface, confirm: async request => {
    assert.match(request.summary, /关闭团队/)
    events.push('cancel-close')
    return false
  } })
  assert.deepEqual(events, ['cancel-close'])
  const declined = await runTeamCommand('delete alpha', { team: env.surface, confirm: async request => {
    if (request.summary.includes('关闭团队')) {
      events.push('confirm-close')
      return true
    }
    assert.match(request.summary, /永久删除/)
    events.push('cancel-delete')
    return false
  } })
  assert.match(declined.text, /团队保持关闭/)
  assert.deepEqual(events, ['cancel-close', 'confirm-close', 'close', 'preview', 'cancel-delete'])
  const accepted = await runTeamCommand('delete alpha', { team: env.surface, confirm: async request => {
    assert.match(request.summary, /永久删除/)
    events.push('confirm-delete')
    return true
  } })
  assert.equal(accepted.ok, true)
  assert.deepEqual(events.slice(-3), ['preview', 'confirm-delete', 'delete'])
})
