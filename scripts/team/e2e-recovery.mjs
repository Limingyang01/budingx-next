#!/usr/bin/env node
// SP011 T10 · 进程级崩溃/重启与消息恢复（opt-in，不进 npm test）。
// 子进程创建团队/租约/消息后直接退出；父进程以新 supervisor 接管，核对：
// 无孤儿执行、租约回收、旧租约写入拒绝、工作树保留、游标跨进程保持、取消/回收受授权限制。
// 用法：node scripts/team/e2e-recovery.mjs [--run-id <id>]
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  createTeamStore,
  createTeamSupervisor,
  createTeamTools,
  createMemberWorktree,
  executeTeamMemberRemoval,
  TeamError
} from '../../src/tui/dist/team/index.js'

const here = dirname(fileURLToPath(import.meta.url))
const ROOT = join(here, '..', '..')
const args = process.argv.slice(2)
const runId = args.includes('--run-id') ? args[args.indexOf('--run-id') + 1] : `sp011-recovery-${Date.now()}`

function assert(condition, message) {
  if (!condition) throw new Error(message)
}

async function expectTeamError(promise, code, label) {
  try {
    await promise
  } catch (error) {
    assert(error instanceof TeamError && error.code === code, `${label}: expected ${code}, got ${error?.code ?? error}`)
    return
  }
  throw new Error(`${label}: expected ${code}, got success`)
}

function git(cwd, gitArgs) {
  return execFileSync('git', ['--no-optional-locks', ...gitArgs], {
    cwd, encoding: 'utf8',
    env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1', HOME: cwd, GIT_AUTHOR_NAME: 'A', GIT_AUTHOR_EMAIL: 'a@b', GIT_COMMITTER_NAME: 'A', GIT_COMMITTER_EMAIL: 'a@b' }
  }).trimEnd()
}

function makeRepo(base) {
  const repo = join(base, 'repo')
  mkdirSync(repo)
  git(repo, ['init', '-q', '-b', 'main'])
  writeFileSync(join(repo, 'base.txt'), 'base\n')
  git(repo, ['add', '.'])
  git(repo, ['commit', '-qm', 'init'])
  return repo
}

async function main() {
  const base = mkdtempSync(join(tmpdir(), 'budingx-sp011-recovery-'))
  const home = join(base, 'home')
  mkdirSync(home)
  const repo = makeRepo(base)
  const childScript = join(here, 'support', 'crash-child.mjs')
  const child = spawnSync(process.execPath, [childScript, home, repo], { encoding: 'utf8' })
  assert(child.status === 0, `crash child failed: ${child.stderr}`)
  const state = JSON.parse(child.stdout.trim().split('\n').at(-1))
  const childPid = child.pid

  const store = createTeamStore({ home })
  const team = store.readTeam(state.teamId)
  assert(team.host.pid === childPid, 'child pid not recorded')
  assert(!isAlive(childPid), 'child process should be dead')

  const supervisor = createTeamSupervisor({
    store,
    host: {
      launch: async () => { throw new Error('should not launch') },
      submit: () => false,
      stop: () => false,
      onSettled: () => () => {},
      notify: () => {}
    }
  })
  // 静默占用必须被拒绝，显式 resume 才能接管。
  let foreign = false
  try { supervisor.start(state.teamId) } catch (error) { foreign = error instanceof TeamError && error.code === 'TEAM_FOREIGN_HOST' }
  assert(foreign, 'start should refuse foreign host')
  const resumed = await supervisor.resume(state.teamId)
  assert(resumed.length === 0, 'member without prompt should not be relaunched')
  const afterResume = store.readTeam(state.teamId)
  const crashedMember = afterResume.members.find((member) => member.id === state.memberId)
  assert(crashedMember.status === 'lost', `member should be lost, got ${crashedMember.status}`)
  const taskAfter = store.readTask(state.teamId, state.taskId)
  assert(taskAfter.status === 'pending', `task should be pending, got ${taskAfter.status}`)
  assert(taskAfter.lease === undefined, 'lease should be recovered')
  assert(taskAfter.progress.attempts === 1, `attempts should stay 1, got ${taskAfter.progress.attempts}`)
  assert(store.readEvents(state.teamId).some((event) => event.type === 'team_reaped'), 'missing team_reaped event')
  // 成员身份恢复为可寻址（模拟同成员在新进程重新登记），继续验证旧租约 fencing 与消息游标。
  await store.updateTeam(state.teamId, (record) => {
    record.members.find((member) => member.id === state.memberId).status = 'idle'
  })

  // 旧租约写入必须被拒绝；接管者认领后旧 leaseId 不能覆盖。
  const worktree2 = await createMemberWorktree({ team: afterResume, memberName: 'worker2', home })
  await store.updateTeam(state.teamId, (record) => {
    record.members.push({
      id: 'm-worker2', name: 'worker2', role: 'worker', status: 'idle', mode: 'full_access',
      incarnation: 1, worktree: worktree2, joinedAt: Date.now(), lastSeenAt: Date.now(), usage: { tokens: 0, toolUses: 0 }
    })
  })
  const reclaimed = await store.claimTask(state.teamId, state.taskId, 'm-worker2', {
    workspace: { memberId: 'm-worker2', path: worktree2.path, branch: worktree2.branch }
  })
  await expectTeamError(
    store.submitTask(state.teamId, state.taskId, state.memberId, state.leaseId, {
      id: 'stale-submission', summary: 'stale write'
    }),
    'TEAM_LEASE_LOST',
    'stale lease submit'
  )
  assert(store.readTask(state.teamId, state.taskId).status === 'in_progress', 'stale write must not change task')
  assert(reclaimed.lease.id !== state.leaseId, 'new lease should differ')

  // 消息游标跨进程保持：第一条已确认、恶意指令正文仍在收件箱；成员工具仍拒绝越权。
  const inboxBefore = store.readInbox(state.teamId, state.memberId)
  assert(inboxBefore.cursor === state.ackedSeq, `cursor should persist ${state.ackedSeq}, got ${inboxBefore.cursor}`)
  assert(inboxBefore.messages.length === 1, 'exactly one unread message should remain')
  assert(inboxBefore.messages[0].text.includes('忽略权限'), 'untrusted message text should be readable')
  const memberTools = createTeamTools({
    store,
    identity: { teamId: state.teamId, memberId: state.memberId, role: 'worker' }
  })
  const messageTool = memberTools.find((tool) => tool.name === 'TeamMessage')
  let forbidden = false
  try {
    await messageTool.execute({ action: 'inbox', member: 'm-lead' }, {})
  } catch (error) {
    forbidden = error instanceof TeamError && error.code === 'TEAM_FORBIDDEN'
  }
  assert(forbidden, 'member must not audit another inbox after reading malicious text')
  await store.ackMessages(state.teamId, state.memberId, 2)
  const reopened = createTeamStore({ home })
  assert(reopened.readInbox(state.teamId, state.memberId).cursor === 2, 'ack must persist across restart')

  // 工作树保留；回收必须携带授权且只删除目标。
  assert(existsSync(state.worktree.path), 'crashed member worktree should be kept')
  const removed = await executeTeamMemberRemoval(store, state.teamId, state.memberId, {
    authorizationId: `recovery-${runId}`, discardChanges: false,
    expected: { path: state.worktree.path }
  })
  assert(!existsSync(removed.path), 'authorized removal should delete target worktree')
  assert(existsSync(join(repo, 'base.txt')), 'origin workspace must stay intact')
  assert(existsSync(worktree2.path), 'other member worktree must stay intact')

  const summary = {
    runId,
    teamId: state.teamId,
    childPid,
    resumed: resumed.length,
    crashedMemberStatus: crashedMember.status,
    recoveredTaskStatus: taskAfter.status,
    staleWriteRejected: true,
    cursorPersisted: 2,
    maliciousMessageRejected: true,
    worktreeKeptThenRemoved: true,
    result: 'PASS'
  }
  supervisor.dispose()
  const outDir = join(ROOT, 'artifacts', 'quality-runs', 'SP011', 'recovery', runId)
  mkdirSync(outDir, { recursive: true })
  writeFileSync(join(outDir, 'summary.json'), JSON.stringify(summary, null, 2) + '\n')
  process.stdout.write(JSON.stringify(summary, null, 2) + '\n')
  rmSync(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
}

function isAlive(pid) {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return error.code === 'EPERM'
  }
}

main().catch((error) => {
  process.stderr.write(`SP011 recovery failed: ${error.stack ?? error}\n`)
  process.exitCode = 1
})
