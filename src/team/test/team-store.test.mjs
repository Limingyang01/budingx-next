// SP011 T1 · 团队存储、锁与 schema（plan T1；design §4.5）。
// 证据层级：L1 文件系统与真实子进程；不使用 mock 替代被锁/被写的契约。
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync, existsSync } from 'node:fs'
import { hostname, tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import {
  acquireTeamLock,
  createTeamStore,
  readTeamLockInfo,
  teamLockPath,
  teamSlug,
  TEAM_FILE,
  TeamError
} from '../../tui/dist/team/index.js'

const here = dirname(fileURLToPath(import.meta.url))
const support = (name) => join(here, 'support', name)

function makeEnv(options = {}) {
  const home = mkdtempSync(join(tmpdir(), 'budingx-team-'))
  const store = createTeamStore({ home, ...options })
  return {
    home,
    store,
    cleanup: () => rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  }
}

const teamInput = (extra = {}) => ({
  name: 'alpha',
  leadSessionId: 'session-1',
  workspaceRoot: '/repo',
  ...extra
})

function assertTeamError(code) {
  return (error) => {
    assert.ok(error instanceof TeamError, `expected TeamError, got ${error}`)
    assert.equal(error.code, code)
    return true
  }
}

function waitForLine(child, needle) {
  return new Promise((resolve, reject) => {
    let out = ''
    child.stdout.on('data', (chunk) => {
      out += chunk
      if (out.includes(needle)) resolve()
    })
    child.on('exit', (code) => reject(new Error(`child exited ${code}: ${out}`)))
    child.on('error', reject)
  })
}

test('T1-1 创建团队：目录、lead 成员、限额与 team_created 事件', async () => {
  const env = makeEnv()
  try {
    const team = await env.store.createTeam(teamInput({
      originBranch: 'master',
      limits: { maxMembers: 3, maxRunning: 2, leaseTtlMs: 60_000, tokenBudget: 5000 }
    }))
    assert.equal(team.schema, 1)
    assert.match(team.id, new RegExp(`^alpha-[0-9a-f]{8}$`))
    assert.equal(team.name, 'alpha')
    assert.equal(team.status, 'active')
    assert.equal(team.revision, 1)
    assert.deepEqual(team.limits, { maxMembers: 3, maxRunning: 2, leaseTtlMs: 60_000, tokenBudget: 5000 })
    assert.deepEqual(team.host.originBranch, 'master')
    assert.equal(team.lead.memberId, 'm-lead')
    assert.equal(team.members.length, 1)
    assert.equal(team.members[0].role, 'lead')
    assert.equal(team.members[0].mode, 'workspace_edit')
    for (const dir of ['tasks', 'mailbox', 'cursors']) {
      assert.ok(existsSync(join(env.store.teamPath(team.id), dir)), `缺少 ${dir}`)
    }
    assert.ok(existsSync(join(env.store.teamPath(team.id), TEAM_FILE)))
    assert.deepEqual(env.store.readTeam(team.id), team)
    assert.equal(env.store.listTeams().length, 1)
    const events = env.store.readEvents(team.id)
    assert.equal(events.at(-1)?.type, 'team_created')
  } finally {
    env.cleanup()
  }
})

test('T1-2 重名按 slug 拒绝，非法名与非法限额被拒', async () => {
  const env = makeEnv()
  try {
    await env.store.createTeam(teamInput({ name: 'Alpha Team' }))
    await assert.rejects(env.store.createTeam(teamInput({ name: 'alpha team' })), assertTeamError('TEAM_NAME_TAKEN'))
    await assert.rejects(env.store.createTeam(teamInput({ name: '   ' })), assertTeamError('TEAM_NAME_INVALID'))
    await assert.rejects(env.store.createTeam(teamInput({ name: 'x'.repeat(81) })), assertTeamError('TEAM_NAME_INVALID'))
    await assert.rejects(
      env.store.createTeam(teamInput({ name: 'bad-limits', limits: { maxMembers: 2, maxRunning: 3 } })),
      assertTeamError('TEAM_INVALID_ARGUMENT')
    )
    assert.equal(env.store.listTeams().length, 1)
  } finally {
    env.cleanup()
  }
})

test('T1-3 非 ASCII 团队名使用哈希 slug，仍可寻址', () => {
  assert.match(teamSlug('前端组'), /^team-[0-9a-f]{12}$/)
  assert.equal(teamSlug('Alpha Team'), 'alpha-team')
  assert.equal(teamSlug('  alpha__team  '), 'alpha__team')
})

test('T1-4 更新团队：revision 递增，CAS 失败不写盘', async () => {
  const env = makeEnv()
  try {
    const team = await env.store.createTeam(teamInput())
    const updated = await env.store.updateTeam(team.id, (record) => {
      record.status = 'paused'
    }, { ifRevision: team.revision })
    assert.equal(updated.revision, 2)
    assert.equal(updated.status, 'paused')
    assert.ok(updated.updatedAt >= team.updatedAt)
    await assert.rejects(
      env.store.updateTeam(team.id, (record) => {
        record.status = 'closed'
      }, { ifRevision: 1 }),
      assertTeamError('TEAM_STALE_REVISION')
    )
    const reread = env.store.readTeam(team.id)
    assert.equal(reread.status, 'paused')
    assert.equal(reread.revision, 2)
  } finally {
    env.cleanup()
  }
})

test('T1-5 mutator 抛错时不写入，revision 不变', async () => {
  const env = makeEnv()
  try {
    const team = await env.store.createTeam(teamInput())
    await assert.rejects(
      env.store.updateTeam(team.id, () => {
        throw new Error('boom')
      }),
      /boom/
    )
    assert.equal(env.store.readTeam(team.id).revision, 1)
  } finally {
    env.cleanup()
  }
})

test('T1-6 schema 不支持与损坏 JSON 分别报错，缺失团队为 NOT_FOUND', async () => {
  const env = makeEnv()
  try {
    const team = await env.store.createTeam(teamInput())
    const file = join(env.store.teamPath(team.id), TEAM_FILE)
    const original = JSON.parse(readFileSync(file, 'utf8'))
    writeFileSync(file, JSON.stringify({ ...original, schema: 2 }))
    assert.throws(() => env.store.readTeam(team.id), assertTeamError('TEAM_SCHEMA_UNSUPPORTED'))
    writeFileSync(file, '{not json')
    assert.throws(() => env.store.readTeam(team.id), assertTeamError('TEAM_CORRUPT'))
    assert.throws(() => env.store.readTeam('missing-00000000'), assertTeamError('TEAM_NOT_FOUND'))
  } finally {
    env.cleanup()
  }
})

test('T1-7 事件只追加，读取按 limit 返回尾部', async () => {
  const env = makeEnv()
  try {
    const team = await env.store.createTeam(teamInput())
    await env.store.appendEvent(team.id, { type: 'member_added', memberId: 'm-worker', detail: 'worker' })
    await env.store.appendEvent(team.id, { type: 'task_created', taskId: 't-1' })
    const tail = env.store.readEvents(team.id, 2)
    assert.deepEqual(tail.map((event) => event.type), ['member_added', 'task_created'])
    assert.ok(tail.every((event) => event.teamId === team.id && typeof event.at === 'number'))
  } finally {
    env.cleanup()
  }
})

test('T1-8 锁互斥：第二个获取者超时 TEAM_BUSY，释放后可获取', async () => {
  const env = makeEnv()
  const dir = join(env.home, 'lock-target')
  try {
    mkdirSync(dir, { recursive: true })
    const first = await acquireTeamLock(dir)
    await assert.rejects(
      acquireTeamLock(dir, { timeoutMs: 80, pollMs: 10 }),
      assertTeamError('TEAM_BUSY')
    )
    first.release()
    const second = await acquireTeamLock(dir, { timeoutMs: 500 })
    assert.equal(second.tookOver, false)
    second.release()
    assert.equal(readTeamLockInfo(teamLockPath(dir)), undefined)
  } finally {
    env.cleanup()
  }
})

test('T1-9 陈旧锁接管：死 pid / 其他 host 超龄才接管', async () => {
  const env = makeEnv()
  const dir = join(env.home, 'stale-lock')
  try {
    mkdirSync(dir, { recursive: true })
    const stale = { token: 'stale-token', pid: 999_999, hostId: 'other-host', at: Date.now() - 60_000 }
    writeFileSync(teamLockPath(dir), JSON.stringify(stale))
    const handle = await acquireTeamLock(dir, { staleMs: 1_000, timeoutMs: 500 })
    assert.equal(handle.tookOver, true)
    handle.release()
  } finally {
    env.cleanup()
  }
})

test('T1-10 活锁不被接管：同 host 存活 pid 即使超龄也只等超时', async () => {
  const env = makeEnv()
  const dir = join(env.home, 'live-lock')
  try {
    mkdirSync(dir, { recursive: true })
    const live = { token: 'live-token', pid: process.pid, hostId: hostname(), at: Date.now() - 60_000 }
    writeFileSync(teamLockPath(dir), JSON.stringify(live))
    await assert.rejects(
      acquireTeamLock(dir, { staleMs: 1_000, timeoutMs: 80, pollMs: 10 }),
      assertTeamError('TEAM_BUSY')
    )
    assert.equal(readTeamLockInfo(teamLockPath(dir))?.token, 'live-token')
  } finally {
    env.cleanup()
  }
})

test('T1-11 错误 token 的释放不删除他人持有的锁', async () => {
  const env = makeEnv()
  const dir = join(env.home, 'token-lock')
  try {
    mkdirSync(dir, { recursive: true })
    const handle = await acquireTeamLock(dir)
    writeFileSync(teamLockPath(dir), JSON.stringify({ token: 'other', pid: process.pid, hostId: hostname(), at: Date.now() }))
    handle.release()
    assert.equal(readTeamLockInfo(teamLockPath(dir))?.token, 'other')
  } finally {
    env.cleanup()
  }
})

test('T1-12 跨进程：子进程持锁期间父进程超时，退出后可获取', async () => {
  const env = makeEnv()
  const dir = join(env.home, 'cross-lock')
  mkdirSync(dir, { recursive: true })
  const child = spawn(process.execPath, [support('lock-holder.mjs'), dir, '1200'], {
    stdio: ['ignore', 'pipe', 'inherit']
  })
  try {
    await waitForLine(child, 'locked')
    await assert.rejects(
      acquireTeamLock(dir, { timeoutMs: 150, pollMs: 10 }),
      assertTeamError('TEAM_BUSY')
    )
    await new Promise((resolve) => child.on('exit', resolve))
    const handle = await acquireTeamLock(dir, { timeoutMs: 1_000 })
    handle.release()
  } finally {
    child.kill()
    env.cleanup()
  }
})

test('T1-13 跨进程并发创建同名团队：只有一个成功', async () => {
  const env = makeEnv()
  try {
    const run = () => new Promise((resolve) => {
      const child = spawn(process.execPath, [support('create-team.mjs'), env.home, 'race'], {
        stdio: ['ignore', 'pipe', 'pipe']
      })
      let out = ''
      let err = ''
      child.stdout.on('data', (chunk) => { out += chunk })
      child.stderr.on('data', (chunk) => { err += chunk })
      child.on('exit', () => resolve({ out, err }))
    })
    const [a, b] = await Promise.all([run(), run()])
    const results = [a, b].map(({ out }) => JSON.parse(out.trim()))
    const ok = results.filter((result) => result.ok)
    const failed = results.filter((result) => !result.ok)
    assert.equal(ok.length, 1, JSON.stringify(results))
    assert.equal(failed.length, 1, JSON.stringify(results))
    assert.equal(failed[0].code, 'TEAM_NAME_TAKEN')
    assert.equal(env.store.listTeams().length, 1)
  } finally {
    env.cleanup()
  }
})
