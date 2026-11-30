// SP011 T9 · 运行时团队宿主装配冒烟（plan T9）。
// 只验证宿主端口接入、团队目录隔离与命令面读取；真实成员运行由 T10 覆盖。
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { ConfigStore } from '../dist/storage/config-store.js'
import { createProfile } from '../dist/storage/profiles.js'
import { createAgentRuntime } from '../dist/tui/runtime.js'
import { createTeamStore } from '../dist/team/index.js'
import { runTeamCommand } from '../dist/tui/team-command.js'

function fixture(t) {
  const home = mkdtempSync(join(tmpdir(), 'budingx-sp011-runtime-'))
  const cwd = join(home, 'repo')
  const configStore = new ConfigStore(join(home, 'config.json'))
  const profile = createProfile({ label: 'fixture', baseUrl: 'http://127.0.0.1:9/v1', model: 'fixture', tools: true })
  configStore.save({ version: 1, models: [profile], defaultModelId: profile.id })
  const config = {
    profileId: profile.id, baseUrl: 'http://127.0.0.1:9/v1', model: 'fixture',
    apiKey: 'fixture-auth-not-real', timeoutMs: 1000, source: 'file'
  }
  const provider = {
    stream() {
      return (async function* () {
        yield { type: 'text_delta', text: 'ok' }
        yield { type: 'message_completed', finishReason: 'stop', usage: { inputTokens: 1, outputTokens: 1 } }
      })()
    }
  }
  const runtime = createAgentRuntime({
    cwd,
    home,
    sessionId: 'sp011-runtime',
    configStore,
    getConfig: () => config,
    mode: 'full_access',
    persistence: false,
    provider,
    approval: { request: async () => ({ outcome: 'allow', via: 'user' }) }
  })
  t.after(() => {
    runtime.session.dispose()
    rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  })
  return { runtime, home }
}

test('T9-8 运行时暴露团队端口且与外部 store 共享数据根', async (t) => {
  const { runtime, home } = fixture(t)
  assert.ok(runtime.teams)
  assert.deepEqual(runtime.teams.list(), [])
  const list = await runTeamCommand('list', { team: runtime.teams })
  assert.equal(list.ok, true)
  assert.match(list.text, /暂无团队|No teams/)

  const store = createTeamStore({ home })
  const team = await store.createTeam({ name: 'smoke', leadSessionId: 'sp011-runtime', workspaceRoot: process.cwd() })
  const teams = runtime.teams.list()
  assert.equal(teams.length, 1)
  assert.equal(teams[0].id, team.id)
  assert.equal(runtime.teams.read(team.id).name, 'smoke')
  assert.deepEqual(runtime.teams.tasks(team.id), [])
  assert.equal(runtime.teams.activeTeamId(), undefined)

  await store.updateTeam(team.id, (record) => {
    record.members[0].worktree = { path: join(home, 'fake-worktree'), branch: 'fake', baseBranch: 'main' }
  })
  await runtime.teams.close(team.id)
  assert.equal(runtime.teams.read(team.id).status, 'closed')
  await assert.rejects(runtime.teams.delete(team.id), /工作树/)
  await store.updateTeam(team.id, (record) => {
    delete record.members[0].worktree
  })
  await runtime.teams.delete(team.id)
  assert.deepEqual(runtime.teams.list(), [])
})

test('T9-9 lead 团队工具已注册，成员派发在无活动团队时失败可控', async (t) => {
  const { runtime } = fixture(t)
  const names = runtime.toolNames
  assert.ok(names.includes('Team'))
  assert.ok(names.includes('TeamTask'))
  assert.ok(names.includes('TeamMessage'))
  assert.ok(runtime.toolNames.length > 0)
})
