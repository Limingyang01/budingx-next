// SP011 T10 · 真实运行时取消传播（plan T10；AC-TEAM-TASK-03）。
// 真实 Session/AgentRegistry + 挂起 Provider：取消任务必须停止成员运行。
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { ConfigStore } from '../dist/storage/config-store.js'
import { createProfile } from '../dist/storage/profiles.js'
import { createAgentRuntime } from '../dist/tui/runtime.js'
import { createTeamStore } from '../dist/team/index.js'

async function waitFor(predicate, timeoutMs = 5000) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    if (await predicate()) return
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  throw new Error('waitFor timeout')
}

test('T10-1 取消任务停止真实成员运行并保留终态', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'budingx-sp011-cancel-'))
  const repo = join(home, 'repo')
  mkdirSync(repo)
  const git = (args) => execFileSync('git', args, {
    cwd: repo, encoding: 'utf8',
    env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1', HOME: repo, GIT_AUTHOR_NAME: 'A', GIT_AUTHOR_EMAIL: 'a@b', GIT_COMMITTER_NAME: 'A', GIT_COMMITTER_EMAIL: 'a@b' }
  })
  git(['init', '-q', '-b', 'main'])
  writeFileSync(join(repo, 'base.txt'), 'base\n')
  git(['add', '.'])
  git(['commit', '-qm', 'init'])

  const configStore = new ConfigStore(join(home, 'config.json'))
  const profile = createProfile({ label: 'cancel', baseUrl: 'http://127.0.0.1:9/v1', model: 'cancel', tools: true })
  configStore.save({ version: 1, models: [profile], defaultModelId: profile.id })
  const config = { profileId: profile.id, baseUrl: 'http://127.0.0.1:9/v1', model: 'cancel', apiKey: 'x', timeoutMs: 5000, source: 'file' }
  const provider = {
    stream(request) {
      return (async function* () {
        await new Promise((resolve, reject) => {
          if (request.signal?.aborted) return reject(new Error('aborted'))
          request.signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true })
        })
      })()
    }
  }
  const runtime = createAgentRuntime({
    cwd: repo, home, sessionId: 'sp011-cancel', configStore, getConfig: () => config,
    mode: 'full_access', persistence: false, provider, maxIterations: 5,
    approval: { request: async () => ({ outcome: 'allow', via: 'user' }) }
  })
  t.after(() => {
    runtime.session.dispose()
    rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  })
  const store = createTeamStore({ home })
  const team = await runtime.teams.createTeam({
    name: 'cancel', originBranch: 'main', maxMembers: 3, maxRunning: 2
  })
  const spawned = await runtime.teams.spawnMember({
    name: 'worker', role: 'worker', prompt: '等待取消，不要执行任何工具。', isolation: 'worktree'
  })
  await waitFor(() => runtime.agents.list().some((agent) => agent.agentId === spawned.agentId && agent.state === 'running'))
  const member = store.readTeam(team.id).members.find((entry) => entry.id === spawned.memberId)
  assert.ok(member.worktree)
  const task = await store.createTask(team.id, { subject: 'cancel me', createdBy: 'm-lead' })
  await store.claimTask(team.id, task.id, spawned.memberId, {
    workspace: { memberId: spawned.memberId, path: member.worktree.path, branch: member.worktree.branch }
  })
  await runtime.teams.cancelTask(team.id, task.id, '用户取消')
  await waitFor(() => store.readTask(team.id, task.id).status === 'cancelled')
  await waitFor(() => {
    const current = store.readTeam(team.id).members.find((entry) => entry.id === spawned.memberId)
    return current.status === 'stopped'
  })
  const agent = runtime.agents.get(spawned.agentId)
  assert.ok(['cancelled', 'failed'].includes(agent.state), String(agent.state))
  assert.equal(store.readTask(team.id, task.id).lease, undefined)
  assert.ok(store.readEvents(team.id).some((event) => event.type === 'task_cancelled'))

  // 关闭团队必须停止仍在运行的成员；带工作树时删除团队必须被拒绝。
  const second = await runtime.teams.spawnMember({
    name: 'worker2', role: 'worker', prompt: '等待关闭，不要执行工具。', isolation: 'worktree'
  })
  await waitFor(() => runtime.agents.list().some((agent) => agent.agentId === second.agentId && agent.state === 'running'))
  await runtime.teams.close(team.id)
  await waitFor(() => store.readTeam(team.id).members.find((entry) => entry.id === second.memberId).status === 'stopped')
  assert.equal(store.readTeam(team.id).status, 'closed')
  await assert.rejects(runtime.teams.delete(team.id), /工作树/)
})
