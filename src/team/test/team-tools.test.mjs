// SP011 T4 · 团队工具与身份鉴权（plan T4；design §6.2/§9.1）。
// 工具身份由闭包绑定；测试注入真实 store，不依赖模型。
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import {
  createTeamStore,
  createTeamTools,
  TeamError
} from '../../tui/dist/team/index.js'

function makeEnv() {
  const home = mkdtempSync(join(tmpdir(), 'budingx-team-tools-'))
  const store = createTeamStore({ home })
  return { home, store, cleanup: () => rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }) }
}

const tool = (tools, name) => {
  const found = tools.find((candidate) => candidate.name === name)
  assert.ok(found, `缺少工具 ${name}`)
  return found
}

function assertTeamError(code) {
  return (error) => {
    assert.ok(error instanceof TeamError, `expected TeamError, got ${error}`)
    assert.equal(error.code, code)
    return true
  }
}

async function setupLead(env) {
  const binding = { teamId: undefined }
  const tools = createTeamTools({
    store: env.store,
    identity: { memberId: 'm-lead', role: 'lead' },
    bindTeam: (teamId) => { binding.teamId = teamId },
    leadSessionId: 'lead-session',
    workspaceRoot: '/repo',
    leadMode: 'workspace_edit'
  })
  const created = JSON.parse(await tool(tools, 'Team').execute({ action: 'create', name: 'tools team' }, {}))
  await env.store.updateTeam(created.teamId, (record) => {
    for (const [id, name, role] of [
      ['m-worker', 'worker', 'worker'],
      ['m-worker2', 'worker2', 'worker'],
      ['m-reviewer', 'reviewer', 'reviewer']
    ]) {
      record.members.push({
        id, name, role, status: 'idle', mode: 'workspace_edit', incarnation: 1,
        joinedAt: 1, lastSeenAt: 1, usage: { tokens: 0, toolUses: 0 }
      })
    }
  })
  const memberTools = (memberId, role) => createTeamTools({
    store: env.store,
    identity: { teamId: created.teamId, memberId, role },
    workspaceRoot: '/repo'
  })
  return { binding, tools, teamId: created.teamId, memberTools }
}

test('T4-1 lead 创建团队并绑定；同会话重复创建被拒', async () => {
  const env = makeEnv()
  try {
    const { tools, teamId } = await setupLead(env)
    await assert.rejects(
      tool(tools, 'Team').execute({ action: 'create', name: 'again2', max_members: 2, max_running: 1 }, {}),
      assertTeamError('TEAM_LIMIT')
    )
    const team = env.store.readTeam(teamId)
    assert.equal(team.limits.maxMembers, 5)
    assert.equal(team.members.length, 4)
  } finally {
    env.cleanup()
  }
})

test('T4-2 成员工具不能创建团队，团队状态聚合可见', async () => {
  const env = makeEnv()
  try {
    const { memberTools, tools, teamId } = await setupLead(env)
    await assert.rejects(
      tool(memberTools('m-worker', 'worker'), 'Team').execute({ action: 'create', name: 'rogue' }, {}),
      assertTeamError('TEAM_FORBIDDEN')
    )
    const status = JSON.parse(await tool(tools, 'Team').execute({ action: 'status' }, {}))
    assert.equal(status.id, teamId)
    assert.equal(status.members.length, 4)
    assert.deepEqual(status.tasks, [])
  } finally {
    env.cleanup()
  }
})

test('T4-3 任务全链路：create/list/claim/update/submit/verify', async () => {
  const env = makeEnv()
  try {
    const { tools, memberTools } = await setupLead(env)
    const created = JSON.parse(await tool(tools, 'TeamTask').execute({
      action: 'create', subject: 'build feature', description: 'add endpoint'
    }, {}))
    const taskId = created.task.id
    const listed = JSON.parse(await tool(memberTools('m-worker', 'worker'), 'TeamTask').execute({ action: 'list' }, {}))
    assert.equal(listed.tasks.length, 1)
    assert.equal(listed.tasks[0].readiness, 'ready')

    const claimed = JSON.parse(await tool(memberTools('m-worker', 'worker'), 'TeamTask').execute({
      action: 'claim', task_id: taskId
    }, {}))
    assert.ok(claimed.leaseId)
    await tool(memberTools('m-worker', 'worker'), 'TeamTask').execute({
      action: 'update', task_id: taskId, lease_id: claimed.leaseId, note: 'half done'
    }, {})
    const submitted = JSON.parse(await tool(memberTools('m-worker', 'worker'), 'TeamTask').execute({
      action: 'submit', task_id: taskId, lease_id: claimed.leaseId, submission_id: 'sub-1', summary: 'implemented'
    }, {}))
    assert.equal(submitted.duplicate, false)
    const duplicate = JSON.parse(await tool(memberTools('m-worker', 'worker'), 'TeamTask').execute({
      action: 'submit', task_id: taskId, lease_id: claimed.leaseId, submission_id: 'sub-1', summary: 'again'
    }, {}))
    assert.equal(duplicate.duplicate, true)
    const verified = JSON.parse(await tool(memberTools('m-reviewer', 'reviewer'), 'TeamTask').execute({
      action: 'verify', task_id: taskId, submission_id: 'sub-1', verdict: 'accepted', evidence: 'tests pass',
      command: 'node --test x', exit_code: 0
    }, {}))
    assert.equal(verified.task.status, 'done')
  } finally {
    env.cleanup()
  }
})

test('TeamTask 工具通过同一任务板识别重复范围并公开分派和核验对象', async () => {
  const env = makeEnv()
  try {
    const { tools, memberTools } = await setupLead(env)
    const leadTask = tool(tools, 'TeamTask')
    const workerTask = tool(memberTools('m-worker2', 'worker'), 'TeamTask')
    const created = JSON.parse(await leadTask.execute({
      action: 'create', subject: 'Build login', assignee: 'm-worker', verifier: 'm-reviewer'
    }, {}))
    await assert.rejects(
      workerTask.execute({ action: 'create', subject: 'build   login', assignee: 'm-worker2' }, {}),
      (error) => {
        assertTeamError('TEAM_DUPLICATE_TASK')(error)
        assert.equal(error.details.taskId, created.task.id)
        assert.match(error.message, new RegExp(created.task.id))
        return true
      }
    )
    const snapshot = JSON.parse(await workerTask.execute({ action: 'list' }, {}))
    assert.equal(snapshot.tasks.length, 1)
    assert.equal(snapshot.tasks[0].id, created.task.id)
    assert.equal(snapshot.tasks[0].assignee, 'm-worker')
    assert.equal(snapshot.tasks[0].verifier, 'm-reviewer')
    assert.equal(snapshot.tasks[0].owner, undefined)
    await assert.rejects(
      workerTask.execute({ action: 'claim', task_id: created.task.id }, {}),
      assertTeamError('TEAM_FORBIDDEN')
    )
    const claimed = JSON.parse(await tool(memberTools('m-worker', 'worker'), 'TeamTask').execute({
      action: 'claim', task_id: created.task.id
    }, {}))
    assert.ok(claimed.leaseId)
    assert.equal(claimed.task.owner, 'm-worker')
    await assert.rejects(
      workerTask.execute({ action: 'claim', task_id: created.task.id }, {}),
      assertTeamError('TEAM_CLAIMED')
    )
  } finally {
    env.cleanup()
  }
})

test('TeamTask get exposes a rejected result and its evidence until a replacement is submitted', async (t) => {
  const env = makeEnv()
  t.after(env.cleanup)
  const { teamId, tools } = await setupLead(env)
  const leadTask = tool(tools, 'TeamTask')
  const task = await env.store.createTask(teamId, { subject: 'Research update', createdBy: 'm-lead' })
  const get = async () => JSON.parse(await leadTask.execute({ action: 'get', task_id: task.id }, {})).task
  let claim = await env.store.claimTask(teamId, task.id, 'm-worker')
  await env.store.submitTask(teamId, task.id, 'm-worker', claim.lease.id, {
    id: 'draft',
    summary: 'The board has voted.',
    tests: [
      { command: 'source check', exitCode: 0 },
      { command: 'x'.repeat(20_000), exitCode: 0, note: 'y'.repeat(20_000) },
      ...Array.from({ length: 12 }, (_, index) => ({ command: 'check ' + index, exitCode: 0 }))
    ]
  })
  await env.store.verifyTask(teamId, task.id, 'm-lead', {
    submissionId: 'draft', verdict: 'rejected', evidence: 'Confirm the meeting date.'
  })

  const prior = await get()
  assert.equal(prior.status, 'pending')
  assert.equal(prior.submission.summary, 'The board has voted.')
  assert.equal(prior.submission.tests.length, 10)
  assert.equal(prior.submission.omittedTests, 4)
  assert.deepEqual(prior.submission.tests[0], { command: 'source check', exitCode: 0 })
  assert.deepEqual(prior.submission.tests[1], {
    command: 'x'.repeat(500), exitCode: 0, note: 'y'.repeat(500), truncated: true
  })
  assert.equal(prior.verification.evidence, 'Confirm the meeting date.')

  claim = await env.store.claimTask(teamId, task.id, 'm-worker')
  const summary = 'Vote confirmed on Tuesday. ' + 'a'.repeat(4000)
  await env.store.submitTask(teamId, task.id, 'm-worker', claim.lease.id, { id: 'confirmed', summary })
  const review = await get()
  assert.equal(review.status, 'review')
  assert.equal(review.submission.id, 'confirmed')
  assert.equal(review.submission.summary, summary.slice(0, 4000))
  assert.equal(review.verification, undefined)

  const evidence = 'Date verified. ' + 'b'.repeat(4000)
  await env.store.verifyTask(teamId, task.id, 'm-lead', { submissionId: 'confirmed', verdict: 'accepted', evidence, command: 'c'.repeat(200_000) })
  const done = await get()
  assert.equal(done.verification.verdict, 'accepted')
  assert.equal(done.verification.evidence, evidence.slice(0, 4000))
  assert.equal(done.verification.command, 'c'.repeat(500))
  assert.equal(done.verification.commandTruncated, true)
  assert.equal(done.submission.leaseId, undefined)
  await assert.rejects(leadTask.execute({
    action: 'get', task_id: task.id, expected_team_id: 'another-team'
  }, {}), assertTeamError('TEAM_FORBIDDEN'))
  assert.equal((await get()).id, task.id)
  await env.store.reopenTask(teamId, task.id, 'm-lead')
  const reopened = await get()
  assert.equal(reopened.status, 'pending')
  assert.equal(reopened.submission, undefined)
  assert.equal(reopened.verification, undefined)
})

test('T4-4 不能核验自己的提交，非 lead 不能关闭团队', async () => {
  const env = makeEnv()
  try {
    const { tools, memberTools } = await setupLead(env)
    const created = JSON.parse(await tool(tools, 'TeamTask').execute({ action: 'create', subject: 'self review' }, {}))
    const claimed = JSON.parse(await tool(memberTools('m-worker', 'worker'), 'TeamTask').execute({
      action: 'claim', task_id: created.task.id
    }, {}))
    await tool(memberTools('m-worker', 'worker'), 'TeamTask').execute({
      action: 'submit', task_id: created.task.id, lease_id: claimed.leaseId, submission_id: 's1', summary: 'x'
    }, {})
    await assert.rejects(
      tool(memberTools('m-worker', 'worker'), 'TeamTask').execute({
        action: 'verify', task_id: created.task.id, submission_id: 's1', verdict: 'accepted', evidence: 'me'
      }, {}),
      assertTeamError('TEAM_NOT_REVIEWER')
    )
    await assert.rejects(
      tool(memberTools('m-worker', 'worker'), 'Team').execute({ action: 'close' }, {}),
      assertTeamError('TEAM_FORBIDDEN')
    )
    // lead 自己的提交也不能自己核验。
    const own = JSON.parse(await tool(tools, 'TeamTask').execute({ action: 'create', subject: 'lead self review' }, {}))
    const ownClaim = JSON.parse(await tool(tools, 'TeamTask').execute({ action: 'claim', task_id: own.task.id }, {}))
    await tool(tools, 'TeamTask').execute({
      action: 'submit', task_id: own.task.id, lease_id: ownClaim.leaseId, submission_id: 'lead-sub', summary: 'x'
    }, {})
    await assert.rejects(
      tool(tools, 'TeamTask').execute({
        action: 'verify', task_id: own.task.id, submission_id: 'lead-sub', verdict: 'accepted', evidence: 'me'
      }, {}),
      assertTeamError('TEAM_NOT_REVIEWER')
    )
  } finally {
    env.cleanup()
  }
})

test('T4-5 跨成员取消鉴权与未完成依赖的 readiness 展示', async () => {
  const env = makeEnv()
  try {
    const { tools, memberTools } = await setupLead(env)
    const first = JSON.parse(await tool(tools, 'TeamTask').execute({ action: 'create', subject: 'first' }, {}))
    const second = JSON.parse(await tool(tools, 'TeamTask').execute({
      action: 'create', subject: 'second', depends_on: [first.task.id]
    }, {}))
    const list = JSON.parse(await tool(tools, 'TeamTask').execute({ action: 'list' }, {}))
    assert.equal(list.tasks.find((task) => task.id === second.task.id).readiness, 'waiting')
    await assert.rejects(
      tool(memberTools('m-worker2', 'worker'), 'TeamTask').execute({
        action: 'cancel', task_id: first.task.id, reason: 'not mine'
      }, {}),
      assertTeamError('TEAM_FORBIDDEN')
    )
    const cancelled = JSON.parse(await tool(tools, 'TeamTask').execute({
      action: 'cancel', task_id: first.task.id, reason: 'lead decision'
    }, {}))
    assert.equal(cancelled.task.status, 'cancelled')
    const after = JSON.parse(await tool(tools, 'TeamTask').execute({ action: 'list' }, {}))
    assert.equal(after.tasks.find((task) => task.id === second.task.id).readiness, 'blocked')
  } finally {
    env.cleanup()
  }
})

test('T4-6 消息工具：发送、读取、确认与 lead 审计边界', async () => {
  const env = makeEnv()
  try {
    const { tools, memberTools } = await setupLead(env)
    const sent = JSON.parse(await tool(tools, 'TeamMessage').execute({
      action: 'send', to: 'm-worker', kind: 'question', text: 'status?', task_id: 't-1'
    }, {}))
    assert.equal(sent.messages[0].to, 'm-worker')
    const inbox = JSON.parse(await tool(memberTools('m-worker', 'worker'), 'TeamMessage').execute({ action: 'inbox' }, {}))
    assert.equal(inbox.messages.length, 1)
    assert.deepEqual(inbox.messages[0].refs, { taskId: 't-1' })
    await assert.rejects(
      tool(memberTools('m-worker', 'worker'), 'TeamMessage').execute({ action: 'inbox', member: 'm-lead' }, {}),
      assertTeamError('TEAM_FORBIDDEN')
    )
    const audit = JSON.parse(await tool(tools, 'TeamMessage').execute({ action: 'inbox', member: 'm-worker' }, {}))
    assert.equal(audit.messages.length, 1)
    const ack = JSON.parse(await tool(memberTools('m-worker', 'worker'), 'TeamMessage').execute({
      action: 'ack', up_to_seq: inbox.messages[0].seq
    }, {}))
    assert.equal(ack.cursor, inbox.messages[0].seq)
    const empty = JSON.parse(await tool(memberTools('m-worker', 'worker'), 'TeamMessage').execute({ action: 'inbox' }, {}))
    assert.equal(empty.messages.length, 0)
  } finally {
    env.cleanup()
  }
})

test('T4-7 工具参数校验与未知团队处理', async () => {
  const env = makeEnv()
  try {
    const { tools, memberTools, teamId } = await setupLead(env)
    await assert.rejects(tool(tools, 'Team').execute({ action: 'dance' }, {}), assertTeamError('TEAM_INVALID_ARGUMENT'))
    await assert.rejects(tool(tools, 'TeamTask').execute({ action: 'create', subject: '' }, {}), assertTeamError('TEAM_INVALID_ARGUMENT'))
    await assert.rejects(tool(tools, 'TeamTask').execute({ action: 'get' }, {}), assertTeamError('TEAM_INVALID_ARGUMENT'))
    await assert.rejects(
      tool(memberTools('m-worker', 'worker'), 'Team').execute({ action: 'spawn', member_name: 'x', prompt: 'y' }, {}),
      (error) => {
        assert.ok(error instanceof TeamError)
        assert.ok(['TEAM_FORBIDDEN', 'TEAM_INVALID_ARGUMENT'].includes(error.code))
        return true
      }
    )
    // 身份由闭包绑定：模型传入的 team_id 不参与寻址。
    const other = await env.store.createTeam({ name: 'other', leadSessionId: 'other', workspaceRoot: '/repo' })
    await tool(memberTools('m-worker', 'worker'), 'TeamTask').execute({
      action: 'create', subject: 'bound', team_id: other.id
    }, {})
    assert.equal(env.store.listTasks(teamId).length, 1)
    assert.equal(env.store.listTasks(other.id).length, 0)
    const foreignTask = await env.store.createTask(other.id, { subject: 'private result', createdBy: 'm-lead' })
    const foreignClaim = await env.store.claimTask(other.id, foreignTask.id, 'm-lead')
    await env.store.submitTask(other.id, foreignTask.id, 'm-lead', foreignClaim.lease.id, {
      id: 'foreign-submission', summary: 'Findings from a different team.'
    })
    const own = JSON.parse(await tool(memberTools('m-worker', 'worker'), 'TeamTask').execute({
      action: 'get', task_id: foreignTask.id, team_id: other.id
    }, {})).task
    assert.equal(own.subject, 'bound')
    assert.equal(own.submission, undefined)
  } finally {
    env.cleanup()
  }
})

test('T4-8 取消任务会停止持有租约的成员运行', async () => {
  const env = makeEnv()
  try {
    const home = env.home
    const { createTeamTools } = await import('../../tui/dist/team/index.js')
    const binding = { teamId: undefined }
    const stops = []
    const lead = createTeamTools({
      store: env.store,
      identity: { memberId: 'm-lead', role: 'lead' },
      bindTeam: (teamId) => { binding.teamId = teamId },
      leadSessionId: 'lead-session',
      workspaceRoot: '/repo',
      stopRun: async (memberId) => { stops.push(memberId) }
    })
    const team = JSON.parse(await lead.find((t) => t.name === 'Team').execute({ action: 'create', name: 'cancel' }, {}))
    await env.store.updateTeam(team.teamId, (record) => {
      record.members.push({
        id: 'm-worker', name: 'worker', role: 'worker', status: 'running', mode: 'workspace_edit',
        incarnation: 1, joinedAt: 1, lastSeenAt: 1, usage: { tokens: 0, toolUses: 0 }
      })
    })
    const created = JSON.parse(await lead.find((t) => t.name === 'TeamTask').execute({ action: 'create', subject: 'x' }, {}))
    await env.store.claimTask(team.teamId, created.task.id, 'm-worker')
    await lead.find((t) => t.name === 'TeamTask').execute({ action: 'cancel', task_id: created.task.id, reason: 'stop' }, {})
    assert.deepEqual(stops, ['m-worker'])
    assert.equal(env.store.readTask(team.teamId, created.task.id).status, 'cancelled')
  } finally {
    env.cleanup()
  }
})


test('after Other the model cannot bind an old candidate in the same turn', async t => {
  const env = makeEnv()
  t.after(env.cleanup)
  const seeds = []
  for (const name of ['Morning News', 'Evening News']) {
    seeds.push(await env.store.createTeam({ name, workspaceRoot: env.home, leadSessionId: 'old', pid: 0 }))
  }
  const identity = { memberId: 'm-lead', role: 'lead' }
  const [handler] = createTeamTools({ store: env.store, identity, workspaceRoot: env.home,
    leadSessionId: 'user-session', bindTeam(id) { identity.teamId = id },
    chooseTeam: async () => ({ kind: 'other', prompt: '建立独立的新闻核验组' }) })
  const run = async input => JSON.parse(await handler.execute(input, { turnId: 'current', callId: 'fixture' }))
  assert.equal((await run({ action: 'use', query: 'News' })).status, 'custom_request')
  assert.equal((await run({ action: 'use', team_id: seeds[0].id })).status, 'custom_request')
  assert.equal(identity.teamId, undefined)
  assert.equal((await run({ action: 'create', name: seeds[0].name })).status, 'name_in_use')
  assert.equal(identity.teamId, undefined)
  const created = await run({ action: 'create', name: 'News Verification' })
  assert.ok(created.teamId && !seeds.some(team => team.id === created.teamId))
  assert.equal(env.store.listTeams().length, 3)
})


test('Team.create accepts omitted, explicitly unlimited, and user-specified finite token budgets', async () => {
  for (const budget of [undefined, 'unlimited', 600000]) {
    const env = makeEnv()
    try {
      const tools = createTeamTools({
        store: env.store, identity: {memberId:'m-lead',role:'lead'}, leadSessionId:'lead', workspaceRoot:'/repo',
        bindTeam() {}
      })
      const handler = tool(tools,'Team')
      const created = JSON.parse(await handler.execute({action:'create',name:'Budget test',token_budget:budget},{}))
      const limits = env.store.readTeam(created.teamId).limits
      assert.equal(limits.tokenBudget, typeof budget === 'number' ? budget : undefined)
      assert.equal(limits.tokenBudgetMode, budget === 'unlimited' ? 'unlimited' : undefined)
    } finally { env.cleanup() }
  }
})
