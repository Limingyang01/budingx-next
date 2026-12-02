// SP011 T6 · 团队监督器：派发、停止、心跳、唤醒、预算与重启接管（plan T6；design §6）。
// 宿主端口用内存 fake 记录调用；团队状态与租约走真实 store。
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import {
  createTeamStore,
  createTeamSupervisor,
  TeamError
} from '../../tui/dist/team/index.js'

function assertTeamError(code) {
  return (error) => {
    assert.ok(error instanceof TeamError, `expected TeamError, got ${error}`)
    assert.equal(error.code, code)
    return true
  }
}

function makeEnv(lock) {
  const home = mkdtempSync(join(tmpdir(), 'budingx-team-supervisor-'))
  const clock = { value: 1_700_000_000_000 }
  const store = createTeamStore({ home, now: () => clock.value, lock })
  return {
    home,
    store,
    clock,
    cleanup: () => rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  }
}

function makeHost() {
  const calls = { launch: [], submit: [], stop: [], notify: [] }
  let listener
  return {
    calls,
    host: {
      launch: async ({ member }) => {
        calls.launch.push({ memberId: member.id, prompt: member.prompt })
        return { agentId: `agent-${member.id}` }
      },
      submit: (agentId, prompt) => {
        calls.submit.push({ agentId, prompt })
        return true
      },
      stop: (agentId) => {
        calls.stop.push(agentId)
        return true
      },
      onSettled: (fn) => {
        listener = fn
        return () => { listener = undefined }
      },
      notify: (text) => calls.notify.push(text)
    },
    settle: (agentId, result) => listener({ agentId, ...result })
  }
}

async function setup(env, options = {}) {
  const team = await env.store.createTeam({
    name: options.name ?? 'supervised',
    leadSessionId: 'lead',
    workspaceRoot: '/repo',
    limits: {
      maxMembers: options.maxMembers ?? 4,
      maxRunning: options.maxRunning ?? 3,
      leaseTtlMs: 60_000,
      ...(options.tokenBudget ? { tokenBudget: options.tokenBudget } : {})
    },
    ...(options.pid ? { pid: options.pid } : {})
  })
  const fake = makeHost()
  const supervisor = createTeamSupervisor({
    store: env.store,
    host: fake.host,
    now: () => env.clock.value,
    pollMs: 60_000,
    heartbeatMs: 1_000,
    minWakeIntervalMs: 0
  })
  if (options.start !== false) supervisor.start(team.id)
  return { teamId: team.id, supervisor, fake }
}

test('T6-6 派发成员：身份、启动、成员数与并发上限', async () => {
  const env = makeEnv()
  try {
    const { teamId, supervisor, fake } = await setup(env, { maxMembers: 2, maxRunning: 1 })
    const member = await supervisor.spawnMember(teamId, {
      name: 'worker', role: 'worker', prompt: 'do the work'
    })
    assert.equal(member.id, 'm-worker')
    assert.equal(member.status, 'running')
    assert.equal(member.mode, 'workspace_edit')
    assert.equal(fake.calls.launch.length, 1)
    assert.equal(fake.calls.launch[0].prompt, 'do the work')
    await assert.rejects(
      supervisor.spawnMember(teamId, { name: 'worker', role: 'worker', prompt: 'x' }),
      assertTeamError('TEAM_MEMBER_EXISTS')
    )
    await assert.rejects(
      supervisor.spawnMember(teamId, { name: 'worker2', role: 'worker', prompt: 'x' }),
      assertTeamError('TEAM_LIMIT')
    )
    await env.store.updateTeam(teamId, (team) => { team.limits.maxMembers = 4 })
    await assert.rejects(
      supervisor.spawnMember(teamId, { name: 'worker2', role: 'worker', prompt: 'x' }),
      assertTeamError('TEAM_CONCURRENCY')
    )
  } finally {
    env.cleanup()
  }
})

test('T6-7 心跳续租与成员存活时间更新', async () => {
  const env = makeEnv()
  try {
    const { teamId, supervisor } = await setup(env)
    await supervisor.spawnMember(teamId, { name: 'worker', role: 'worker', prompt: 'x' })
    await env.store.createTask(teamId, { subject: 't', createdBy: 'm-lead' })
    const claimed = await env.store.claimTask(teamId, 't-1', 'm-worker')
    env.clock.value += 40_000
    await supervisor.tick()
    const task = env.store.readTask(teamId, 't-1')
    assert.equal(task.lease.expiresAt, env.clock.value + 60_000)
    const member = env.store.readTeam(teamId).members.find((entry) => entry.id === 'm-worker')
    assert.equal(member.lastSeenAt, env.clock.value)
    assert.ok(claimed.lease.id)
  } finally {
    env.cleanup()
  }
})

test('T6-8 停止成员：传播到宿主并释放租约回 pending', async () => {
  const env = makeEnv()
  try {
    const { teamId, supervisor, fake } = await setup(env)
    await supervisor.spawnMember(teamId, { name: 'worker', role: 'worker', prompt: 'x' })
    await env.store.createTask(teamId, { subject: 't', createdBy: 'm-lead' })
    await env.store.claimTask(teamId, 't-1', 'm-worker')
    const stopped = await supervisor.stopMember(teamId, 'worker')
    assert.equal(stopped.status, 'stopped')
    assert.deepEqual(fake.calls.stop, ['agent-m-worker'])
    assert.equal(env.store.readTask(teamId, 't-1').status, 'pending')
    await assert.rejects(supervisor.stopMember(teamId, 'm-lead'), assertTeamError('TEAM_FORBIDDEN'))
  } finally {
    env.cleanup()
  }
})

test('T6-9 成员结束：状态、用量归集、通知与未提交租约回收', async () => {
  const env = makeEnv()
  try {
    const { teamId, supervisor, fake } = await setup(env)
    await supervisor.spawnMember(teamId, { name: 'worker', role: 'worker', prompt: 'x' })
    await env.store.createTask(teamId, { subject: 't', createdBy: 'm-lead' })
    await env.store.claimTask(teamId, 't-1', 'm-worker')
    fake.settle('agent-m-worker', { status: 'completed', tokens: 7, toolUses: 2, text: 'done' })
    await new Promise((resolve) => setTimeout(resolve, 30))
    const team = env.store.readTeam(teamId)
    const member = team.members.find((entry) => entry.id === 'm-worker')
    assert.equal(member.status, 'idle')
    assert.equal(member.usage.tokens, 7)
    assert.equal(team.usage.tokens, 7)
    assert.ok(fake.calls.notify.some((text) => text.includes('member_idle')))
    assert.equal(env.store.readTask(teamId, 't-1').status, 'pending')
    assert.ok(env.store.readTask(teamId, 't-1').progress.notes.some((note) => note.text.includes('未提交')))
  } finally {
    env.cleanup()
  }
})

test('T6-10 空闲唤醒：未读消息与指派任务触发 submit', async () => {
  const env = makeEnv()
  try {
    const { teamId, supervisor, fake } = await setup(env)
    await supervisor.spawnMember(teamId, { name: 'worker', role: 'worker', prompt: 'x' })
    fake.settle('agent-m-worker', { status: 'completed', tokens: 1, toolUses: 1 })
    await new Promise((resolve) => setTimeout(resolve, 30))
    await env.store.sendMessage(teamId, { from: 'm-lead', to: 'm-worker', text: 'ping' })
    await supervisor.tick()
    assert.equal(fake.calls.submit.length, 1)
    assert.ok(fake.calls.submit[0].prompt.includes('TeamMessage inbox'))
    const running = env.store.readTeam(teamId).members.find((entry) => entry.id === 'm-worker')
    assert.equal(running.status, 'running')
  } finally {
    env.cleanup()
  }
})

test('未指派任务保持公开认领，指派后只唤醒对应成员并遵循并发上限', async (t) => {
  const env = makeEnv()
  t.after(env.cleanup)
  const { teamId, supervisor, fake } = await setup(env, { maxRunning: 2 })
  for (const name of ['first', 'second']) await supervisor.spawnMember(teamId, { name, role: 'worker', prompt: 'x' })
  await env.store.updateTeam(teamId, (team) => {
    team.limits.maxRunning = 1
    for (const member of team.members) if (member.role === 'worker') member.status = 'idle'
  })
  await env.store.createTask(teamId, { subject: 'unassigned', createdBy: 'm-lead' })
  await supervisor.tick()
  assert.deepEqual(fake.calls.submit, [])
  const first = await env.store.createTask(teamId, { subject: 'first only', assignee: 'm-first', createdBy: 'm-lead' })
  await env.store.createTask(teamId, { subject: 'second only', assignee: 'm-second', createdBy: 'm-lead' })
  await Promise.all([supervisor.tick(), supervisor.tick()])
  assert.deepEqual(fake.calls.submit.map(({ agentId }) => agentId), ['agent-m-first'])
  assert.match(fake.calls.submit[0].prompt, new RegExp(first.id))
  supervisor.dispose()
})

test('T6-11 预算超限：暂停团队并通知', async () => {
  const env = makeEnv()
  try {
    const { teamId, supervisor, fake } = await setup(env, { tokenBudget: 10 })
    await supervisor.spawnMember(teamId, { name: 'worker', role: 'worker', prompt: 'x' })
    fake.settle('agent-m-worker', { status: 'completed', tokens: 10, toolUses: 1 })
    await new Promise((resolve) => setTimeout(resolve, 30))
    await supervisor.tick()
    const team = env.store.readTeam(teamId)
    assert.equal(team.status, 'paused')
    assert.ok(env.store.readEvents(teamId).some((event) => event.type === 'budget_exhausted'))
    assert.ok(fake.calls.notify.some((text) => text.includes('budget_exhausted')))
  } finally {
    env.cleanup()
  }
})

test('T6-12 重启接管：拒绝静默占用，resume 显式重建 lost 成员', async () => {
  const env = makeEnv()
  try {
    const { teamId, supervisor, fake } = await setup(env, { pid: 999_999, start: false })
    // 旧进程遗留的成员记录（直接写团队文档，模拟崩溃前状态）。
    await env.store.updateTeam(teamId, (team) => {
      team.members.push({
        id: 'm-old', name: 'old', role: 'worker', status: 'running', mode: 'workspace_edit',
        incarnation: 1, prompt: 'old member task', agentId: 'agent-old',
        joinedAt: 1, lastSeenAt: 1, usage: { tokens: 0, toolUses: 0 }
      })
    })
    assert.throws(() => supervisor.start(teamId), assertTeamError('TEAM_FOREIGN_HOST'))
    const resumed = await supervisor.resume(teamId)
    assert.equal(resumed.length, 1)
    assert.equal(resumed[0].status, 'running')
    assert.equal(resumed[0].incarnation, 2)
    assert.equal(fake.calls.launch.length, 1)
    const team = env.store.readTeam(teamId)
    assert.equal(team.host.pid, process.pid)
    assert.ok(env.store.readEvents(teamId).some((event) => event.type === 'team_reaped'))
    assert.ok(supervisor.isRunning(teamId))
  } finally {
    env.cleanup()
  }
})

test('准备工作树时保留并发名额，其他团队写操作与停止仍可完成', async () => {
  const env = makeEnv({ timeoutMs: 150, pollMs: 5 })
  const { teamId, supervisor, fake } = await setup(env, { maxRunning: 1 })
  const entered = Promise.withResolvers()
  const finish = Promise.withResolvers()
  const worktree = { path: '/worktrees/worker', branch: 'team-worker', baseBranch: 'main' }
  const spawn = supervisor.spawnMember(teamId, {
    name: 'worker', role: 'worker', prompt: 'x',
    prepareWorkspace: async (_team, _name, workspace) => {
      entered.resolve()
      await finish.promise
      workspace.worktree = worktree
      return workspace
    }
  })
  const result = spawn.catch((error) => error)
  try {
    await entered.promise
    const task = await env.store.createTask(teamId, { subject: 'work during preparation', createdBy: 'm-lead' })
    assert.equal(task.status, 'pending')
    await assert.rejects(supervisor.spawnMember(teamId, {
      name: 'overflow', role: 'worker', prompt: 'x',
      prepareWorkspace: async () => { assert.fail('overflow must not prepare a workspace') }
    }), assertTeamError('TEAM_CONCURRENCY'))
    await supervisor.stopMember(teamId, 'worker')
    finish.resolve()

    assertTeamError('TEAM_FORBIDDEN')(await result)
    assert.deepEqual(fake.calls.launch, [])
    const member = env.store.readTeam(teamId).members.find(({ id }) => id === 'm-worker')
    assert.equal(member.status, 'stopped')
    assert.deepEqual(member.worktree, worktree)
    assert.equal(member.workspacePending, undefined)
  } finally {
    finish.resolve()
    await result
    supervisor.dispose()
    env.cleanup()
  }
})

test('关闭团队后，尚未完成工作树准备的派发不会启动成员', async () => {
  const env = makeEnv({ timeoutMs: 150, pollMs: 5 })
  const { teamId, supervisor, fake } = await setup(env)
  const entered = Promise.withResolvers()
  const finish = Promise.withResolvers()
  const spawn = supervisor.spawnMember(teamId, {
    name: 'reviewer', role: 'reviewer', prompt: 'x',
    prepareWorkspace: async () => {
      entered.resolve()
      await finish.promise
      return {}
    }
  })
  const result = spawn.catch((error) => error)
  try {
    await entered.promise
    await env.store.updateTeam(teamId, (team) => { team.status = 'closed' })
    finish.resolve()

    assertTeamError('TEAM_FORBIDDEN')(await result)
    assert.deepEqual(fake.calls.launch, [])
    const member = env.store.readTeam(teamId).members.find(({ id }) => id === 'm-reviewer')
    assert.equal(member.status, 'stopped')
    assert.equal(member.workspacePending, undefined)
  } finally {
    finish.resolve()
    await result
    supervisor.dispose()
    env.cleanup()
  }
})
