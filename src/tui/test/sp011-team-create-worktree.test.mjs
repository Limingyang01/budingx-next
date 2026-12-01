// Exercise the interactive UI entry without spending model quota. Only the provider is a fixture.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { createProfile } from '../dist/storage/profiles.js'
import { createAgentRuntime } from '../dist/tui/runtime.js'
import { mountTty } from './helpers/mount-tty.mjs'

for (const { title, detached, isolation } of [
  { title: 'TUI Team create 记录当前分支，随后可派发独立工作树成员', detached: false, isolation: 'worktree' },
  { title: 'TUI Team create 在分离 HEAD 时仍可派发共享工作区成员', detached: true, isolation: 'shared' }
]) {
  test(title, async (t) => {
    const home = mkdtempSync(join(tmpdir(), 'budingx-sp011-team-create-'))
    const cwd = join(home, 'repo')
    const cleanups = []
    let ui
    t.after(async () => {
      for (const cleanup of cleanups.reverse()) await cleanup()
      const options = { recursive: true, force: true, maxRetries: 8, retryDelay: 80 }
      if (ui) rmSync(ui.root, options)
      rmSync(home, options)
    })
    mkdirSync(cwd)
    const git = (args, directory = cwd) => execFileSync('git', args, {
      cwd: directory, encoding: 'utf8',
      env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: join(home, 'gitconfig') }
    }).trim()
    const originBranch = 'isolated-origin'
    git(['init', '-q', '-b', originBranch])
    writeFileSync(join(cwd, 'README.md'), '# SP011 fixture\n')
    git(['add', 'README.md'])
    git(['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.test', 'commit', '-qm', 'baseline'])
    const originCommit = git(['rev-parse', 'HEAD'])
    if (detached) git(['switch', '--detach', originCommit])

    const toolInputs = [
      { action: 'create', name: 'entry-probe', max_members: 2, max_running: 1 },
      { action: 'spawn', member_name: 'worker', prompt: 'Reply briefly.', role: 'worker', isolation }
    ]
    let next = 0
    const provider = {
      async *stream(request) {
        if (request.tools?.some(({ name }) => name === 'Team') && next < toolInputs.length) {
          const input = toolInputs[next++]
          yield {
            type: 'tool_call_delta', index: 0, callId: input.action,
            nameDelta: 'Team', argsDelta: JSON.stringify(input)
          }
          yield { type: 'message_completed', finishReason: 'tool_calls' }
          return
        }
        yield { type: 'text_delta', text: 'Fixture done.' }
        yield { type: 'message_completed', finishReason: 'stop' }
      }
    }
    let runtime
    const events = []
    const config = { baseUrl: 'http://127.0.0.1:9/v1', model: 'fixture', apiKey: '', timeoutMs: 3000, source: 'file' }
    const commandOverrides = { cwd, home }
    ui = await mountTty({ after: (cleanup) => cleanups.push(cleanup) }, {
      strategy: 'ascii', config, commandOverrides,
      sessionFactory({ configStore }) {
        const profile = createProfile({ label: 'fixture', baseUrl: config.baseUrl, model: config.model, tools: true })
        config.profileId = profile.id
        configStore.save({ version: 1, models: [profile], defaultModelId: profile.id })
        runtime = createAgentRuntime({
          cwd, home, configStore, getConfig: () => config, provider,
          mode: 'full_access', persistence: false,
          approval: { request: async () => ({ outcome: 'allow', via: 'user' }) }
        })
        commandOverrides.team = runtime.teams
        runtime.session.on((event) => events.push(event))
        return runtime.session
      }
    })

    await ui.send('Create a team and spawn the first member.\r')
    await ui.waitFor(() => events.some(({ type }) => type === 'turn_finalized'), 16000)
    for (const callId of ['create', 'spawn']) {
      const result = events.find((event) => event.type === 'tool_result' && event.callId === callId)
      assert.ok(result, 'expected a result from Team ' + callId)
      assert.equal(result.isError, false, 'Team ' + callId + ': ' + result.content)
    }

    const [team] = runtime.teams.list()
    assert.equal(team.host.originBranch, detached ? undefined : originBranch)
    const member = team.members.find(({ name }) => name === 'worker')
    assert.ok(member?.agentId)
    assert.ok(runtime.agents.get(member.agentId))
    if (detached) {
      assert.equal(member.worktree, undefined)
      assert.equal(git(['branch', '--show-current']), '')
    } else {
      const { path, branch, baseBranch } = member.worktree
      assert.equal(baseBranch, originBranch)
      assert.notEqual(path, cwd)
      assert.equal(git(['branch', '--show-current'], path), branch)
      assert.equal(git(['rev-parse', 'HEAD'], path), originCommit)
      assert.equal(git(['branch', '--show-current']), originBranch)
    }
  })
}
