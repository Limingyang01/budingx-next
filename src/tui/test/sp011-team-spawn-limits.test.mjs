import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { ConfigStore } from '../dist/storage/config-store.js'
import { createProfile } from '../dist/storage/profiles.js'
import { createAgentRuntime } from '../dist/tui/runtime.js'

function fixture(t) {
  const home = mkdtempSync(join(tmpdir(), 'budingx-sp011-limits-'))
  const cwd = join(home, 'repo')
  let runtime
  t.after(() => {
    runtime?.session.dispose()
    rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 80 })
  })
  mkdirSync(cwd)
  const git = (args) => execFileSync('git', args, {
    cwd, encoding: 'utf8',
    env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: join(home, 'gitconfig') }
  }).trim()
  git(['init', '-q', '-b', 'main'])
  writeFileSync(join(cwd, 'base.txt'), 'fixture\n')
  git(['add', 'base.txt'])
  git(['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.test', 'commit', '-qm', 'init'])
  const configStore = new ConfigStore(join(home, 'config.json'))
  const baseUrl = 'http://127.0.0.1:9/v1'
  const profile = createProfile({ label: 'fixture', baseUrl, model: 'fixture', tools: true })
  configStore.save({ version: 1, models: [profile], defaultModelId: profile.id })
  const config = { profileId: profile.id, baseUrl, model: 'fixture', apiKey: 'fixture', timeoutMs: 5000, source: 'file' }
  runtime = createAgentRuntime({
    cwd, home, sessionId: 'sp011-spawn-limits', configStore, getConfig: () => config,
    mode: 'full_access', persistence: false,
    provider: {
      async *stream({ signal }) {
        await new Promise((resolve) => {
          if (signal?.aborted) resolve()
          else signal?.addEventListener('abort', resolve, { once: true })
        })
      }
    },
    approval: { request: async () => ({ outcome: 'allow', via: 'user' }) }
  })
  return {
    teams: runtime.teams,
    agents: runtime.agents,
    spawn: (name) => runtime.teams.spawnMember({ name, role: 'worker', isolation: 'worktree', prompt: '等待停止。' }),
    branches: () => git(['for-each-ref', '--format=%(refname:short)', 'refs/heads']).split(/\r?\n/),
    worktrees: () => git(['worktree', 'list', '--porcelain'])
  }
}

test('成员数达到上限时，拒绝派发且不创建工作树或分支', async (t) => {
  const { teams, agents, spawn, branches, worktrees } = fixture(t)
  const team = await teams.createTeam({ name: 'limits', originBranch: 'main', maxMembers: 2, maxRunning: 2 })
  await spawn('first')
  const before = { branches: branches(), worktrees: worktrees() }

  await assert.rejects(spawn('overflow'), { code: 'TEAM_LIMIT' })
  assert.deepEqual(teams.read(team.id).members.map(({ name }) => name).sort(), ['first', 'lead'])
  assert.equal(agents.list().length, 1)
  assert.deepEqual({ branches: branches(), worktrees: worktrees() }, before)
})

test('两个派发竞争最后一个并发名额时，仅获准成员拥有工作树和分支', async (t) => {
  const { teams, agents, spawn, branches, worktrees } = fixture(t)
  const team = await teams.createTeam({ name: 'limits', originBranch: 'main', maxMembers: 4, maxRunning: 1 })
  const results = await Promise.allSettled([spawn('alpha'), spawn('beta')])
  const accepted = results.filter(({ status }) => status === 'fulfilled')
  const rejected = results.filter(({ status }) => status === 'rejected')
  assert.equal(accepted.length, 1)
  assert.equal(rejected.length, 1)
  assert.equal(rejected[0].reason.code, 'TEAM_CONCURRENCY')

  const members = teams.read(team.id).members.filter(({ role }) => role !== 'lead')
  assert.equal(members.length, 1)
  const [member] = members
  assert.equal(member.id, accepted[0].value.memberId)
  assert.ok(member.worktree)
  assert.equal(agents.list().length, 1)
  assert.deepEqual(branches(), ['main', 'main-budingx/t-limits-' + member.name])
  assert.deepEqual(
    worktrees().split(/\r?\n/).filter((line) => line.startsWith('branch ')),
    ['branch refs/heads/main', 'branch refs/heads/main-budingx/t-limits-' + member.name]
  )
})
