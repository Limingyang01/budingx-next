// SP011 T2/T3 · 任务域、依赖、认领与租约（plan T2/T3；design §5）。
// 证据层级：L1 真实文件存储 + 锁；时间通过注入时钟推进。
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import {
  assertAcyclic,
  createTeamStore,
  findDependencyCycle,
  TeamError
} from '../../tui/dist/team/index.js'

function makeEnv() {
  const home = mkdtempSync(join(tmpdir(), 'budingx-team-tasks-'))
  const clock = { value: 1_700_000_000_000 }
  const store = createTeamStore({ home, now: () => clock.value })
  return {
    home,
    store,
    clock,
    cleanup: () => rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  }
}

function assertTeamError(code) {
  return (error) => {
    assert.ok(error instanceof TeamError, `expected TeamError, got ${error}`)
    assert.equal(error.code, code)
    return true
  }
}

async function setupTeam(env, members = []) {
  const team = await env.store.createTeam({
    name: 'tasks',
    leadSessionId: 'lead-session',
    workspaceRoot: '/repo',
    limits: { leaseTtlMs: 60_000 }
  })
  if (members.length > 0) {
    await env.store.updateTeam(team.id, (record) => {
      for (const [id, name, role] of members) {
        record.members.push({
          id,
          name,
          role,
          status: 'idle',
          mode: 'workspace_edit',
          incarnation: 1,
          joinedAt: env.clock.value,
          lastSeenAt: env.clock.value,
          usage: { tokens: 0, toolUses: 0 }
        })
      }
    })
  }
  return team.id
}

test('T2-1 创建任务：ID 单调、依赖双向、团队计数与事件', async () => {
  const env = makeEnv()
  try {
    const teamId = await setupTeam(env, [['m-worker', 'worker', 'worker']])
    const first = await env.store.createTask(teamId, {
      subject: 'scaffold',
      description: 'create files',
      createdBy: 'm-lead'
    })
    assert.equal(first.id, 't-1')
    assert.equal(first.revision, 1)
    assert.equal(first.status, 'pending')
    const second = await env.store.createTask(teamId, {
      subject: 'implement',
      createdBy: 'm-lead',
      dependsOn: ['t-1']
    })
    assert.equal(second.id, 't-2')
    assert.deepEqual(second.dependsOn, ['t-1'])
    assert.deepEqual(env.store.readTask(teamId, 't-1').blocks, ['t-2'])
    assert.deepEqual(env.store.listTasks(teamId).map((task) => task.id), ['t-1', 't-2'])
    const team = env.store.readTeam(teamId)
    assert.equal(team.counters.nextTask, 3)
    assert.equal(team.usage.tasks, 2)
    assert.equal(env.store.readEvents(teamId).at(-1)?.type, 'task_created')
  } finally {
    env.cleanup()
  }
})

test('同一活动任务标题的并发创建只分配一个 ID 与一个执行权', async () => {
  const env = makeEnv()
  try {
    const teamId = await setupTeam(env, [
      ['m-worker', 'worker', 'worker'],
      ['m-worker2', 'worker2', 'worker']
    ])
    const prerequisite = await env.store.createTask(teamId, { subject: 'Define contract', createdBy: 'm-lead' })
    const contract = await env.store.claimTask(teamId, prerequisite.id, 'm-worker')
    await env.store.submitTask(teamId, contract.id, 'm-worker', contract.lease.id, {
      id: 'contract', summary: 'Agreed interface'
    })
    await env.store.verifyTask(teamId, contract.id, 'm-lead', {
      submissionId: 'contract', verdict: 'accepted', evidence: 'Contract reviewed'
    })
    const otherStore = createTeamStore({ home: env.home, now: () => env.clock.value })
    const results = await Promise.allSettled([
      env.store.createTask(teamId, {
        subject: 'Implement login page',
        description: 'Implement the full login flow',
        createdBy: 'm-lead',
        assignee: 'm-worker',
        dependsOn: [prerequisite.id]
      }),
      otherStore.createTask(teamId, {
        subject: '  IMPLEMENT   Login page  ',
        description: 'Implement the entire login UI and flow',
        createdBy: 'm-worker2',
        assignee: 'm-worker2'
      })
    ])

    const created = results.filter((result) => result.status === 'fulfilled').map((result) => result.value)
    const claimed = await Promise.all(created.map((task) => env.store.claimTask(teamId, task.id, task.assignee)))
    assert.deepEqual(claimed.map((task) => task.id), ['t-2'])
    assert.ok(claimed[0].lease.id)
    const existing = created[0]
    const rejected = results.find((result) => result.status === 'rejected')
    assertTeamError('TEAM_DUPLICATE_TASK')(rejected.reason)
    assert.equal(rejected.reason.details.taskId, existing.id)
    assert.deepEqual(env.store.listTasks(teamId).map((task) => task.id), ['t-1', 't-2'])
    assert.deepEqual(env.store.readTask(teamId, prerequisite.id).blocks, existing.dependsOn.length ? [existing.id] : [])
    assert.equal(env.store.readTeam(teamId).counters.nextTask, 3)
    assert.equal(env.store.readTeam(teamId).usage.tasks, 2)
    assert.equal(env.store.readEvents(teamId).filter((event) => event.type === 'task_created').length, 2)
  } finally {
    env.cleanup()
  }
})

test('不同范围可并行，取消后可重建同标题，已有活动任务时不能重开旧任务', async () => {
  const env = makeEnv()
  try {
    const teamId = await setupTeam(env)
    const first = await env.store.createTask(teamId, { subject: 'Login page a11y', createdBy: 'm-lead' })
    const different = await env.store.createTask(teamId, { subject: 'Login page API', createdBy: 'm-lead' })
    assert.notEqual(first.id, different.id)
    await env.store.cancelTask(teamId, first.id, 'm-lead', 'replace')
    const replacement = await env.store.createTask(teamId, { subject: 'login page a11y', createdBy: 'm-lead' })
    assert.notEqual(first.id, replacement.id)
    await assert.rejects(
      env.store.reopenTask(teamId, first.id, 'm-lead'),
      (error) => {
        assertTeamError('TEAM_DUPLICATE_TASK')(error)
        assert.equal(error.details.taskId, replacement.id)
        return true
      }
    )
    assert.equal(env.store.readTask(teamId, first.id).status, 'cancelled')
  } finally {
    env.cleanup()
  }
})

test('T2-2 依赖未完成阻止认领，依赖完成后放行', async () => {
  const env = makeEnv()
  try {
    const teamId = await setupTeam(env, [
      ['m-worker', 'worker', 'worker'],
      ['m-reviewer', 'reviewer', 'reviewer']
    ])
    await env.store.createTask(teamId, { subject: 'first', createdBy: 'm-lead' })
    await env.store.createTask(teamId, { subject: 'second', createdBy: 'm-lead', dependsOn: ['t-1'] })
    await assert.rejects(env.store.claimTask(teamId, 't-2', 'm-worker'), assertTeamError('TEAM_NOT_READY'))

    const claimed = await env.store.claimTask(teamId, 't-1', 'm-worker')
    const leaseId = claimed.lease.id
    const submitted = await env.store.submitTask(teamId, 't-1', 'm-worker', leaseId, {
      id: 'sub-1',
      summary: 'done first',
      tests: [{ command: 'node --test x', exitCode: 0 }]
    })
    assert.equal(submitted.task.status, 'review')
    await env.store.verifyTask(teamId, 't-1', 'm-reviewer', {
      submissionId: 'sub-1',
      verdict: 'accepted',
      evidence: 'tests pass',
      command: 'node --test x',
      exitCode: 0
    })
    assert.equal(env.store.readTask(teamId, 't-1').status, 'done')
    const second = await env.store.claimTask(teamId, 't-2', 'm-worker')
    assert.equal(second.status, 'in_progress')
  } finally {
    env.cleanup()
  }
})

test('T2-3 依赖失败/取消后任务 blocked，认领被拒并列出失败依赖', async () => {
  const env = makeEnv()
  try {
    const teamId = await setupTeam(env, [['m-worker', 'worker', 'worker']])
    await env.store.createTask(teamId, { subject: 'first', createdBy: 'm-lead' })
    await env.store.createTask(teamId, { subject: 'second', createdBy: 'm-lead', dependsOn: ['t-1'] })
    await env.store.cancelTask(teamId, 't-1', 'm-lead', 'no longer needed')
    await assert.rejects(
      env.store.claimTask(teamId, 't-2', 'm-worker'),
      (error) => {
        assertTeamError('TEAM_BLOCKED')(error)
        assert.deepEqual(error.details.blocked, ['t-1'])
        return true
      }
    )
  } finally {
    env.cleanup()
  }
})

test('T2-4 依赖环检测与非法依赖被拒', async () => {
  const env = makeEnv()
  try {
    const teamId = await setupTeam(env)
    await env.store.createTask(teamId, { subject: 'a', createdBy: 'm-lead' })
    await assert.rejects(
      env.store.createTask(teamId, { subject: 'bad', createdBy: 'm-lead', dependsOn: ['t-99'] }),
      assertTeamError('TEAM_INVALID_ARGUMENT')
    )
    const cycle = [{ id: 't-1', dependsOn: ['t-2'] }, { id: 't-2', dependsOn: ['t-1'] }]
    assert.deepEqual(findDependencyCycle(cycle), ['t-1', 't-2', 't-1'])
    assert.throws(() => assertAcyclic(cycle), assertTeamError('TEAM_INVALID_ARGUMENT'))
  } finally {
    env.cleanup()
  }
})

test('T3-1 并发认领只有一人成功', async () => {
  const env = makeEnv()
  try {
    const teamId = await setupTeam(env, [
      ['m-worker', 'worker', 'worker'],
      ['m-worker2', 'worker2', 'worker']
    ])
    await env.store.createTask(teamId, { subject: 'race', createdBy: 'm-lead' })
    const results = await Promise.allSettled([
      env.store.claimTask(teamId, 't-1', 'm-worker'),
      env.store.claimTask(teamId, 't-1', 'm-worker2')
    ])
    const fulfilled = results.filter((result) => result.status === 'fulfilled')
    const rejected = results.filter((result) => result.status === 'rejected')
    assert.equal(fulfilled.length, 1)
    assert.equal(rejected.length, 1)
    assert.equal(rejected[0].reason.code, 'TEAM_CLAIMED')
    const task = env.store.readTask(teamId, 't-1')
    assert.equal(task.lease.memberId, fulfilled[0].value.lease.memberId)
  } finally {
    env.cleanup()
  }
})

test('T3-2 租约过期自动回收，旧租约写入被拒', async () => {
  const env = makeEnv()
  try {
    const teamId = await setupTeam(env, [
      ['m-worker', 'worker', 'worker'],
      ['m-worker2', 'worker2', 'worker']
    ])
    await env.store.createTask(teamId, { subject: 'slow', createdBy: 'm-lead' })
    const claimed = await env.store.claimTask(teamId, 't-1', 'm-worker')
    const oldLease = claimed.lease.id
    env.clock.value += 60_001
    const reclaimed = await env.store.claimTask(teamId, 't-1', 'm-worker2')
    assert.equal(reclaimed.lease.memberId, 'm-worker2')
    assert.equal(reclaimed.progress.attempts, 2)
    await assert.rejects(
      env.store.submitTask(teamId, 't-1', 'm-worker', oldLease, { id: 'old-sub', summary: 'late' }),
      assertTeamError('TEAM_LEASE_LOST')
    )
    assert.equal(env.store.readTask(teamId, 't-1').status, 'in_progress')
  } finally {
    env.cleanup()
  }
})

test('T3-3 续租延长 TTL，进度更新要求有效租约', async () => {
  const env = makeEnv()
  try {
    const teamId = await setupTeam(env, [['m-worker', 'worker', 'worker']])
    await env.store.createTask(teamId, { subject: 'long', createdBy: 'm-lead' })
    const claimed = await env.store.claimTask(teamId, 't-1', 'm-worker')
    env.clock.value += 40_000
    const renewed = await env.store.renewTaskLease(teamId, 't-1', 'm-worker', claimed.lease.id)
    assert.equal(renewed.lease.expiresAt, env.clock.value + 60_000)
    const progressed = await env.store.updateTaskProgress(teamId, 't-1', 'm-worker', claimed.lease.id, 'half way')
    assert.equal(progressed.progress.notes.at(-1).text, 'half way')
    await assert.rejects(
      env.store.updateTaskProgress(teamId, 't-1', 'm-worker', 'wrong-lease', 'nope'),
      assertTeamError('TEAM_LEASE_LOST')
    )
  } finally {
    env.cleanup()
  }
})

test('T3-4 提交幂等：同一 submission.id 重复提交不覆盖、revision 不变', async () => {
  const env = makeEnv()
  try {
    const teamId = await setupTeam(env, [['m-worker', 'worker', 'worker']])
    await env.store.createTask(teamId, { subject: 'submit', createdBy: 'm-lead' })
    const claimed = await env.store.claimTask(teamId, 't-1', 'm-worker')
    const first = await env.store.submitTask(teamId, 't-1', 'm-worker', claimed.lease.id, {
      id: 'sub-1',
      summary: 'first summary'
    })
    assert.equal(first.duplicate, false)
    const revision = first.task.revision
    const again = await env.store.submitTask(teamId, 't-1', 'm-worker', claimed.lease.id, {
      id: 'sub-1',
      summary: 'different summary'
    })
    assert.equal(again.duplicate, true)
    const task = env.store.readTask(teamId, 't-1')
    assert.equal(task.revision, revision)
    assert.equal(task.submission.summary, 'first summary')
  } finally {
    env.cleanup()
  }
})

test('T3-5 核验规则：不能核验自己、reject 回 pending、重复核验幂等、reopen 需 lead', async () => {
  const env = makeEnv()
  try {
    const teamId = await setupTeam(env, [
      ['m-worker', 'worker', 'worker'],
      ['m-reviewer', 'reviewer', 'reviewer']
    ])
    await env.store.createTask(teamId, { subject: 'review me', createdBy: 'm-lead' })
    const claimed = await env.store.claimTask(teamId, 't-1', 'm-worker')
    await env.store.submitTask(teamId, 't-1', 'm-worker', claimed.lease.id, { id: 'sub-1', summary: 'work' })
    await assert.rejects(
      env.store.verifyTask(teamId, 't-1', 'm-worker', {
        submissionId: 'sub-1', verdict: 'accepted', evidence: 'self'
      }),
      assertTeamError('TEAM_NOT_REVIEWER')
    )
    const rejected = await env.store.verifyTask(teamId, 't-1', 'm-reviewer', {
      submissionId: 'sub-1', verdict: 'rejected', evidence: 'test failure'
    })
    assert.equal(rejected.task.status, 'pending')
    assert.equal(env.store.readTask(teamId, 't-1').lastError.code, 'TEAM_VERIFY_REJECTED')

    const claimedAgain = await env.store.claimTask(teamId, 't-1', 'm-worker')
    await env.store.submitTask(teamId, 't-1', 'm-worker', claimedAgain.lease.id, { id: 'sub-2', summary: 'again' })
    const accepted = await env.store.verifyTask(teamId, 't-1', 'm-reviewer', {
      submissionId: 'sub-2', verdict: 'accepted', evidence: 'ok'
    })
    assert.equal(accepted.task.status, 'done')
    const duplicate = await env.store.verifyTask(teamId, 't-1', 'm-reviewer', {
      submissionId: 'sub-2', verdict: 'accepted', evidence: 'ok'
    })
    assert.equal(duplicate.duplicate, true)
    await assert.rejects(env.store.reopenTask(teamId, 't-1', 'm-worker'), assertTeamError('TEAM_FORBIDDEN'))
    const reopened = await env.store.reopenTask(teamId, 't-1', 'm-lead')
    assert.equal(reopened.status, 'pending')
    assert.equal(reopened.submission, undefined)
  } finally {
    env.cleanup()
  }
})

test('T3-6 取消鉴权、stale revision 与成员校验', async () => {
  const env = makeEnv()
  try {
    const teamId = await setupTeam(env, [
      ['m-worker', 'worker', 'worker'],
      ['m-worker2', 'worker2', 'worker']
    ])
    await env.store.createTask(teamId, { subject: 'cancel me', createdBy: 'm-lead', assignee: 'm-worker' })
    await assert.rejects(env.store.claimTask(teamId, 't-1', 'm-worker2'), assertTeamError('TEAM_FORBIDDEN'))
    await assert.rejects(env.store.claimTask(teamId, 't-1', 'm-missing'), assertTeamError('TEAM_MEMBER_NOT_FOUND'))
    const claimed = await env.store.claimTask(teamId, 't-1', 'm-worker')
    await assert.rejects(
      env.store.updateTask(teamId, 't-1', () => {}, { ifRevision: claimed.revision - 1 }),
      assertTeamError('TEAM_STALE_REVISION')
    )
    await assert.rejects(env.store.cancelTask(teamId, 't-1', 'm-reviewer', 'nope'), assertTeamError('TEAM_MEMBER_NOT_FOUND'))
    const cancelled = await env.store.cancelTask(teamId, 't-1', 'm-lead', 'stop work')
    assert.equal(cancelled.status, 'cancelled')
    assert.equal(cancelled.lease, undefined)
  } finally {
    env.cleanup()
  }
})

test('T3-7 批量回收过期租约并记录事件', async () => {
  const env = makeEnv()
  try {
    const teamId = await setupTeam(env, [['m-worker', 'worker', 'worker']])
    await env.store.createTask(teamId, { subject: 'expire', createdBy: 'm-lead' })
    await env.store.claimTask(teamId, 't-1', 'm-worker')
    env.clock.value += 60_001
    const recovered = await env.store.recoverExpiredLeases(teamId)
    assert.equal(recovered.length, 1)
    assert.equal(recovered[0].status, 'pending')
    assert.ok(env.store.readEvents(teamId).some((event) => event.type === 'lease_expired'))
  } finally {
    env.cleanup()
  }
})

test('a submission ID is immutable across rejection and reopening and its accepted receipt is retryable', async (t) => {
  const env = makeEnv()
  t.after(env.cleanup)
  const teamId = await setupTeam(env, [['m-worker', 'worker', 'worker'], ['m-worker2', 'worker2', 'worker']])
  const task = await env.store.createTask(teamId, { subject: 'Independent review', createdBy: 'm-lead' })
  const submit = (lease, id, summary, actor = 'm-worker') =>
    env.store.submitTask(teamId, task.id, actor, lease, { id, summary })
  const verify = (id, verdict) =>
    env.store.verifyTask(teamId, task.id, 'm-lead', { submissionId: id, verdict, evidence: 'Reviewed exact draft' })

  const first = await env.store.claimTask(teamId, task.id, 'm-worker')
  await submit(first.lease.id, 'version-one', 'First draft')
  await verify('version-one', 'rejected')
  assert.equal((await submit(first.lease.id, 'version-one', 'First draft')).duplicate, true)
  const second = await env.store.claimTask(teamId, task.id, 'm-worker')
  await assert.rejects(submit(second.lease.id, 'version-one', 'Replacement'), assertTeamError('TEAM_ALREADY_SUBMITTED'))
  await submit(second.lease.id, 'version-two', 'Replacement')
  await assert.rejects(verify('version-one', 'accepted'), assertTeamError('TEAM_INVALID_ARGUMENT'))
  await verify('version-two', 'accepted')
  assert.equal((await submit(second.lease.id, 'version-two', 'Replacement')).duplicate, true)
  await assert.rejects(submit(second.lease.id, 'version-two', 'Replacement', 'm-worker2'), assertTeamError('TEAM_ALREADY_SUBMITTED'))

  await env.store.updateTask(teamId, task.id, (legacy) => { delete legacy.submission.leaseId })
  assert.equal((await submit(second.lease.id, 'version-two', 'Replacement')).duplicate, true)

  await env.store.reopenTask(teamId, task.id, 'm-lead')
  const third = await env.store.claimTask(teamId, task.id, 'm-worker')
  for (const prior of ['version-one', 'version-two']) {
    await assert.rejects(submit(third.lease.id, prior, 'Reopened work'), assertTeamError('TEAM_ALREADY_SUBMITTED'))
  }
  await submit(third.lease.id, 'version-three', 'Reopened work')
  await assert.rejects(verify('version-two', 'accepted'), assertTeamError('TEAM_INVALID_ARGUMENT'))
  assert.equal(env.store.readTask(teamId, task.id).submission.summary, 'Reopened work')
})
