// SP011 T5 · 成员消息：收件箱、序号、游标、确认与广播（plan T5；design §7）。
// 证据层级：L1 真实文件 + 锁；重启通过新建 store 实例模拟。
import assert from 'node:assert/strict'
import { appendFileSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { createTeamStore, TeamError } from '../../tui/dist/team/index.js'

function makeEnv() {
  const home = mkdtempSync(join(tmpdir(), 'budingx-team-mail-'))
  const clock = { value: 1_700_000_000_000 }
  const store = createTeamStore({ home, now: () => clock.value })
  return {
    home,
    store,
    clock,
    reopen: () => createTeamStore({ home, now: () => clock.value }),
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

async function setupTeam(env, members = [['m-worker', 'worker', 'worker']]) {
  const team = await env.store.createTeam({ name: 'mail', leadSessionId: 'lead', workspaceRoot: '/repo' })
  await env.store.updateTeam(team.id, (record) => {
    for (const [id, name, role] of members) {
      record.members.push({
        id, name, role, status: 'idle', mode: 'workspace_edit', incarnation: 1,
        joinedAt: env.clock.value, lastSeenAt: env.clock.value, usage: { tokens: 0, toolUses: 0 }
      })
    }
  })
  return team.id
}

test('T5-1 点对点消息：未读、重复读取、确认后不再投递、重启保持', async () => {
  const env = makeEnv()
  try {
    const teamId = await setupTeam(env)
    const sent = await env.store.sendMessage(teamId, {
      from: 'm-lead', to: 'm-worker', kind: 'question', text: '进度如何？'
    })
    assert.equal(sent.messages.length, 1)
    assert.equal(sent.messages[0].seq, 1)
    assert.equal(sent.messages[0].to, 'm-worker')
    const firstRead = env.store.readInbox(teamId, 'm-worker')
    assert.equal(firstRead.messages.length, 1)
    assert.equal(firstRead.messages[0].text, '进度如何？')
    assert.equal(firstRead.cursor, 0)
    const secondRead = env.store.readInbox(teamId, 'm-worker')
    assert.deepEqual(secondRead.messages.map((message) => message.id), firstRead.messages.map((message) => message.id))
    assert.equal(await env.store.ackMessages(teamId, 'm-worker', 1), 1)
    assert.equal(env.store.readInbox(teamId, 'm-worker').messages.length, 0)
    assert.equal(env.reopen().readInbox(teamId, 'm-worker').messages.length, 0)
  } finally {
    env.cleanup()
  }
})

test('T5-2 游标只能前进，ack 超过末条会裁剪', async () => {
  const env = makeEnv()
  try {
    const teamId = await setupTeam(env)
    await env.store.sendMessage(teamId, { from: 'm-lead', to: 'm-worker', text: 'one' })
    await env.store.sendMessage(teamId, { from: 'm-lead', to: 'm-worker', text: 'two' })
    assert.equal(await env.store.ackMessages(teamId, 'm-worker', 2), 2)
    assert.equal(await env.store.ackMessages(teamId, 'm-worker', 1), 2)
    assert.equal(await env.store.ackMessages(teamId, 'm-worker', 99), 2)
    assert.equal(env.store.readInbox(teamId, 'm-worker').cursor, 2)
  } finally {
    env.cleanup()
  }
})

test('T5-3 广播：每个活跃成员一条、共享 broadcastId、跳过已停止成员', async () => {
  const env = makeEnv()
  try {
    const teamId = await setupTeam(env, [
      ['m-worker', 'worker', 'worker'],
      ['m-worker2', 'worker2', 'worker'],
      ['m-reviewer', 'reviewer', 'reviewer'],
      ['m-gone', 'gone', 'worker']
    ])
    await env.store.updateTeam(teamId, (record) => {
      record.members.find((member) => member.id === 'm-gone').status = 'stopped'
    })
    const sent = await env.store.sendMessage(teamId, { from: 'm-lead', to: '*', text: 'standup 10:00' })
    assert.equal(sent.messages.length, 3)
    assert.ok(sent.broadcastId)
    assert.ok(sent.messages.every((message) => message.broadcastId === sent.broadcastId))
    for (const memberId of ['m-worker', 'm-worker2', 'm-reviewer']) {
      const inbox = env.store.readInbox(teamId, memberId)
      assert.equal(inbox.messages.length, 1, memberId)
      assert.equal(inbox.messages[0].seq, 1)
    }
    assert.equal(env.store.readInbox(teamId, 'm-lead').messages.length, 0)
  } finally {
    env.cleanup()
  }
})

test('T5-4 非法收件人、空正文、超长正文与非法类型被拒', async () => {
  const env = makeEnv()
  try {
    const teamId = await setupTeam(env)
    await assert.rejects(
      env.store.sendMessage(teamId, { from: 'm-lead', to: 'm-missing', text: 'x' }),
      assertTeamError('TEAM_MEMBER_NOT_FOUND')
    )
    await assert.rejects(
      env.store.sendMessage(teamId, { from: 'm-lead', to: 'm-worker', text: '   ' }),
      assertTeamError('TEAM_INVALID_ARGUMENT')
    )
    await assert.rejects(
      env.store.sendMessage(teamId, { from: 'm-lead', to: 'm-worker', text: 'x'.repeat(5000) }),
      assertTeamError('TEAM_INVALID_ARGUMENT')
    )
    await assert.rejects(
      env.store.sendMessage(teamId, { from: 'm-lead', to: 'm-worker', text: 'x', kind: 'order' }),
      assertTeamError('TEAM_INVALID_ARGUMENT')
    )
  } finally {
    env.cleanup()
  }
})

test('T5-5 团队隔离：成员不能审计他人收件箱，lead 可以且不推进对方游标', async () => {
  const env = makeEnv()
  try {
    const teamId = await setupTeam(env)
    await env.store.sendMessage(teamId, { from: 'm-lead', to: 'm-worker', text: 'secret' })
    assert.throws(() => env.store.readInbox(teamId, 'm-worker', { member: 'm-lead' }), assertTeamError('TEAM_FORBIDDEN'))
    const audit = env.store.readInbox(teamId, 'm-lead', { member: 'm-worker' })
    assert.equal(audit.messages.length, 1)
    assert.equal(env.store.readInbox(teamId, 'm-worker').messages.length, 1)
    assert.equal(env.store.readInbox(teamId, 'm-worker').cursor, 0)
  } finally {
    env.cleanup()
  }
})

test('T5-6 坏行跳过且不影响后续消息与序号', async () => {
  const env = makeEnv()
  try {
    const teamId = await setupTeam(env)
    await env.store.sendMessage(teamId, { from: 'm-lead', to: 'm-worker', text: 'first' })
    appendFileSync(join(env.store.teamPath(teamId), 'mailbox', 'm-worker.jsonl'), '{broken json\n')
    await env.store.sendMessage(teamId, { from: 'm-lead', to: 'm-worker', text: 'second' })
    const inbox = env.store.readInbox(teamId, 'm-worker')
    assert.deepEqual(inbox.messages.map((message) => message.text), ['first', 'second'])
    assert.deepEqual(inbox.messages.map((message) => message.seq), [1, 2])
  } finally {
    env.cleanup()
  }
})

test('T5-7 refs 与发送者被保留，接收方读取可见', async () => {
  const env = makeEnv()
  try {
    const teamId = await setupTeam(env)
    await env.store.sendMessage(teamId, {
      from: 'm-lead', to: 'm-worker', kind: 'handoff', text: 'take t-3',
      refs: { taskId: 't-3', path: 'src/a.ts' }
    })
    const [message] = env.store.readInbox(teamId, 'm-worker').messages
    assert.equal(message.from, 'm-lead')
    assert.equal(message.kind, 'handoff')
    assert.deepEqual(message.refs, { taskId: 't-3', path: 'src/a.ts' })
  } finally {
    env.cleanup()
  }
})
