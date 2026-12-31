import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm, mkdir, realpath, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createAgentRuntime } from '../dist/tui/runtime.js'
import { createTeamStore } from '../dist/team/store.js'
import { mountTty } from './helpers/mount-tty.mjs'

async function setup(t) {
  const home = await mkdtemp(join(tmpdir(), 'budingx-team-discovery-'))
  const cwd = join(home, 'workspace')
  await mkdir(cwd)
  const runtimes = []
  t.after(async () => {
    for (const runtime of runtimes) runtime.session.dispose()
    await rm(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  })
  const store = createTeamStore({ home })
  function start(workspace = cwd, memberProvider, interactiveTeamChoices = false) {
    const receipts = []
    const turns = []
    let action,
      callId,
      result,
      serial = 0
    const provider = {
      async *stream(request) {
        if (memberProvider && !request.tools?.some((t) => t.name === 'Team')) {
          yield* memberProvider(request)
          return
        }
        if (action) {
          const input = action
          action = undefined
          yield {
            type: 'tool_call_delta',
            index: 0,
            callId,
            nameDelta: 'Team',
            argsDelta: JSON.stringify(input)
          }
          yield { type: 'message_completed', finishReason: 'tool_calls' }
        } else {
          yield { type: 'text_delta', text: 'done' }
          yield { type: 'message_completed', finishReason: 'stop' }
        }
      }
    }
    const runtime = createAgentRuntime({
      home,
      cwd: workspace,
      interactiveTeamChoices,
      onTraceReceipt: (r) => receipts.push(r),
      mode: 'full_access',
      provider,
      configStore: {
        load: () => ({ models: [
          { id: 'tool-fixture', model: 'fixture', baseUrl: 'http://localhost', capabilities: { tools: true } }
        ] })
      },
      getConfig: () => ({
        profileId: 'tool-fixture',
        model: 'fixture',
        baseUrl: 'http://localhost',
        apiKey: '',
        timeoutMs: 5000
      }),
      approval: {
        request() {
          throw Error('unexpected approval')
        }
      }
    })
    runtimes.push(runtime)
    runtime.session.on((e) => {
      if (e.type === 'tool_result' && e.callId === callId) result = e
    })
    async function team(input) {
      action = input
      result = undefined
      callId = 'team-' + ++serial
      await new Promise((resolve) => {
        const off = runtime.session.on((e) => {
          if (e.type === 'turn_finalized') {
            turns.push(e.turnId)
            off()
            resolve()
          }
        })
        runtime.session.submit('Use the Team tool for this request.')
      })
      assert.ok(result, 'normal agent session should dispatch Team')
      assert.equal(result.isError, false, result.content)
      return JSON.parse(result.content)
    }
    return { runtime, team, receipts, turns }
  }
  return { home, cwd, store, start }
}

test('agent discovers existing team from member and task context before creating a differently named team', async (t) => {
  const { cwd, home, store, start } = await setup(t)
  const reusable = await store.createTeam({
    name: 'Morning Desk',
    workspaceRoot: cwd,
    leadSessionId: 'previous',
    pid: 0
  })
  await store.createTask(reusable.id, {
    subject: '采集每日科技新闻',
    description: '收集新闻，整理晨报',
    createdBy: 'm-lead'
  })
  const other = join(home, 'workspace-b')
  await mkdir(other)
  const { team, runtime, receipts, turns } = start(other)
  const result = await team({ action: 'create', name: '科技新闻抓取组' })
  assert.equal(result.status, 'requires_choice')
  assert.equal(result.candidates[0].id, reusable.id)
  assert.match(JSON.stringify(result.candidates[0]), /采集每日科技新闻/)
  assert.equal(runtime.teams.activeTeamId(), undefined)
  const listing = await team({ action: 'list', query: '采集新闻' })
  assert.equal(listing.candidates[0].id, reusable.id)
  const bound = await team({ action: 'use', name: reusable.id })
  assert.equal(bound.teamId, reusable.id)
  assert.equal(runtime.teams.activeTeamId(), reusable.id)
  assert.equal(store.readTeam(reusable.id).lead.sessionId, runtime.session.id)
  assert.equal(store.listTeams().length, 1)
  assert.equal(store.readTeam(reusable.id).host.workspaceRoot, await realpath(cwd))
  if (process.env.BUDINGX_TEAM_TEST_LANGFUSE === '1') {
    assert.equal(process.env.BUDINGX_LANGFUSE_CAPTURE_CONTENT, '0')
    assert.ok(runtime.shutdownTracing)
    await runtime.shutdownTracing()
    const selected = turns.map((id) => receipts.find((r) => r.turnId === id))
    assert.equal(selected.length, 3)
    assert.ok(selected.every(Boolean))
    const { fetchObservations, loadLangfuseConfig } =
      await import('../../../scripts/langfuse/query-traces.mjs')
    const config = loadLangfuseConfig()
    assert.ok(['localhost', '127.0.0.1', '[::1]'].includes(new URL(config.baseUrl).hostname))
    for (const [index, receipt] of selected.entries()) {
      assert.equal(receipt.sent, true)
      const expected = ['create', 'list', 'use'][index]
      let spans = []
      const deadline = Date.now() + 40_000
      while (Date.now() < deadline) {
        spans = await fetchObservations(config, { traceId: receipt.traceId })
        if (spans.filter((s) => s.name === 'tool.Team').length === 1) break
        await new Promise((resolve) => setTimeout(resolve, 500))
      }
      const teamSpan = spans.find((s) => s.name === 'tool.Team')
      assert.ok(teamSpan, 'Missing tool.Team span')
      assert.equal(teamSpan.metadata?.action, expected)
      assert.notEqual(teamSpan.level, 'ERROR')
      assert.equal(spans.filter((s) => s.name === 'model.request').length, 2)
      t.diagnostic(
        JSON.stringify({
          traceId: receipt.traceId,
          sessionId: receipt.sessionId,
          action: expected,
          tool: 'tool.Team',
          count: 1,
          models: 2,
          outcome: teamSpan.metadata?.outcome,
          level: teamSpan.level
        })
      )
    }
  }
})

test('live owners are protected and a new session can reuse its predecessor by slug after disposal', async (t) => {
  const { store, start } = await setup(t)
  const first = start()
  const original = await first.runtime.teams.createTeam({ name: 'News Desk' })
  const second = start()
  let listed = await second.team({ action: 'list' })
  assert.equal(listed.candidates.find((c) => c.id === original.id).availability, 'busy')
  const denied = await second.team({ action: 'use', name: original.id })
  assert.equal(denied.status, 'unavailable')
  assert.equal(store.readTeam(original.id).lead.sessionId, first.runtime.session.id)
  first.runtime.session.dispose()
  const reused = await second.team({ action: 'create', name: 'news-desk' })
  assert.equal(reused.teamId, original.id)
  assert.equal(reused.reused, true)
  assert.equal(store.listTeams().length, 1)
})

test('no match in use, ambiguous purpose and closed team do not create or attach', async (t) => {
  const { cwd, home, store, start } = await setup(t)
  const { team, runtime } = start()
  const missing = await team({ action: 'use', name: 'Nothing' })
  assert.equal(missing.status, 'not_found')
  const one = await store.createTeam({ name: 'News One', workspaceRoot: cwd, leadSessionId: 'a', pid: 0 })
  const two = await store.createTeam({ name: 'News Two', workspaceRoot: cwd, leadSessionId: 'b', pid: 0 })
  await store.createTeam({ name: 'Private other workspace', workspaceRoot: home, leadSessionId: 'x', pid: 0 })
  const ambiguous = await team({ action: 'use', name: 'news' })
  assert.equal(ambiguous.status, 'requires_choice')
  assert.deepEqual(ambiguous.candidates.map((c) => c.id).sort(), [one.id, two.id].sort())
  await store.updateTeam(one.id, (r) => {
    r.status = 'closed'
  })
  const closed = await team({ action: 'create', name: 'News One' })
  assert.equal(closed.status, 'unavailable')
  assert.equal(runtime.teams.activeTeamId(), undefined)
  assert.equal(store.listTeams().length, 3)
})

test('shared member reads the team checkout after binding from a different workspace', async (t) => {
  const { cwd, home, store, start } = await setup(t)
  const other = join(home, 'other-checkout')
  await mkdir(other)
  await writeFile(join(cwd, 'scope.txt'), 'Team source checkout')
  await writeFile(join(other, 'scope.txt'), 'Unrelated checkout')
  const existing = await store.createTeam({
    name: 'Builders',
    workspaceRoot: cwd,
    leadSessionId: 'past',
    pid: 0
  })
  let resolveRead
  const read = new Promise((resolve) => {
    resolveRead = resolve
  })
  let turn = 0
  const { team } = start(other, async function* (request) {
    if (!turn++) {
      yield {
        type: 'tool_call_delta',
        index: 0,
        callId: 'member-read',
        nameDelta: 'Read',
        argsDelta: '{"file_path":"scope.txt"}'
      }
      yield { type: 'message_completed', finishReason: 'tool_calls' }
      return
    }
    resolveRead(
      request.messages
        .filter((m) => m.role === 'tool')
        .map((m) => m.content)
        .join(' ')
    )
    yield { type: 'text_delta', text: 'done' }
    yield { type: 'message_completed', finishReason: 'stop' }
  })
  assert.equal((await team({ action: 'use', team_id: existing.id })).teamId, existing.id)
  await team({
    action: 'spawn',
    member_name: 'reader',
    role: 'worker',
    isolation: 'shared',
    prompt: 'Read scope.txt'
  })
  const result = await Promise.race([
    read,
    new Promise((_, reject) => {
      const timer = setTimeout(() => reject(Error('child did not read')), 6000)
      timer.unref()
    })
  ])
  assert.match(result, /Team source checkout/)
  assert.doesNotMatch(result, /Unrelated checkout/)
})

test('new work can create a team after discovery; related candidates require a deliberate choice', async (t) => {
  const { cwd, store, start } = await setup(t)
  await store.createTeam({ name: 'Existing newsroom', workspaceRoot: cwd, leadSessionId: 'past', pid: 0 })
  const { team } = start()
  assert.equal(
    (await team({ action: 'create', name: 'Database Bench', explicit_new: true })).status,
    'requires_choice'
  )
  await team({ action: 'list' })
  const created = await team({ action: 'create', name: 'Database Bench' })
  assert.equal(created.name, 'Database Bench')
  assert.equal(store.listTeams().length, 2)
})

test('use with a clear purpose binds directly; competing topic matches leave identity unbound',async t=>{
  const {home,cwd,store,start}=await setup(t)
  const news=await store.createTeam({name:'Morning Desk',workspaceRoot:cwd,leadSessionId:'previous',pid:0})
  await store.createTask(news.id,{subject:'整理每日科技新闻简报',description:'科技新闻采集与核验',createdBy:'m-lead'})
  const beta=join(home,'another-checkout')
  await mkdir(beta)
  const first=start(beta)
  const direct=await first.team({action:'use',query:'科技新闻抓取和整理'})
  assert.equal(direct.teamId,news.id)
  assert.equal(direct.reused,true)
  first.runtime.session.dispose()
  const other=await store.createTeam({name:'Night Desk',workspaceRoot:cwd,leadSessionId:'previous-two',pid:0})
  await store.createTask(other.id,{subject:'整理科技新闻报道',description:'采集与核验',createdBy:'m-lead'})
  const second=start(beta)
  const choices=await second.team({action:'use',query:'科技新闻抓取和整理'})
  assert.equal(choices.status,'requires_choice')
  assert.deepEqual(choices.candidates.map(c=>c.id).sort(),[news.id,other.id].sort())
  assert.equal(second.runtime.teams.activeTeamId(),undefined)
})


test('interactive ambiguous teams show one option per team and accept a custom new-team brief', async t => {
  const { store, cwd, start } = await setup(t)
  const teams = []
  for (const name of ['News Desk A', 'News Desk B']) {
    teams.push(await store.createTeam({ name, workspaceRoot: cwd, leadSessionId: 'previous', pid: 0 }))
  }
  const { team, runtime } = start(cwd, undefined, true)
  const brief = '请新建一个 AI News 编辑部，专门核验科技新闻来源。'
  let requested
  runtime.session.on(event => {
    if (event.type !== 'question_requested') return
    requested = event.question
    queueMicrotask(() => runtime.session.answerQuestion(requested.questionId, {
      [requested.questions[0].question]: brief
    }))
  })
  const result = await team({ action: 'use', query: 'News Desk' })
  assert.ok(requested, 'the TUI should receive a question card')
  assert.equal(requested.allowFreeText, true)
  assert.deepEqual(requested.questions[0].options.map(o => o.label), teams.map(t => t.name))
  assert.equal(result.status, 'custom_request')
  assert.equal(result.prompt, brief)
  assert.ok(runtime.session.history.some(message => message.role === 'user' &&
    message.blocks.some(block => block.type === 'text' && block.text === brief)))
  assert.equal(runtime.teams.activeTeamId(), undefined)
  assert.equal(store.listTeams().length, 2)
  const created = await team({ action: 'create', name: 'AI News', explicit_new: true })
  assert.equal(created.name, 'AI News')
  assert.equal(store.listTeams().length, 3)
})


test('choosing a team binds exactly its ID; cancelling leaves every team untouched', async t => {
  const { store, cwd, start } = await setup(t)
  const teams = []
  for (const name of ['News Alpha', 'News Beta']) {
    teams.push(await store.createTeam({name, workspaceRoot: cwd, leadSessionId: 'previous', pid: 0}))
  }
  const { runtime, team } = start(cwd, undefined, true)
  let cancel = true
  runtime.session.on(event => {
    if (event.type !== 'question_requested') return
    const request = event.question
    queueMicrotask(() => {
      if (cancel) runtime.session.cancelQuestion(request.questionId)
      else runtime.session.answerQuestion(request.questionId, { [request.questions[0].question]: teams[1].name })
    })
  })
  assert.equal((await team({action:'use',query:'News'})).status,'cancelled')
  assert.equal(runtime.teams.activeTeamId(), undefined)
  cancel = false
  assert.equal((await team({action:'use',query:'News'})).teamId, teams[1].id)
  assert.equal(runtime.teams.activeTeamId(), teams[1].id)
  assert.equal(store.listTeams().length, 2)
})


test('Other accepts typed text even when it is identical to an existing label', async t => {
  const { store, cwd, start } = await setup(t)
  for (const name of ['News Alpha', 'News Beta']) {
    await store.createTeam({ name, workspaceRoot: cwd, leadSessionId: 'prev', pid: 0 })
  }
  const { team, runtime } = start(cwd, undefined, true)
  const ui = await mountTty(t, { sessionFactory: () => runtime.session, config: { model: 'fixture' } })
  const pending = team({ action: 'use', query: 'News' })
  await ui.waitFor(frame => frame.includes('News Alpha') && frame.includes('News Beta') && frame.includes('其他（'))
  await ui.send('\x1b[B')
  await ui.send('\x1b[B')
  await ui.send('News Alpha')
  await ui.waitFor(frame => frame.includes('其他（输入自定义答案）: News Alpha'))
  await ui.send('\r')
  const result = await pending
  assert.equal(result.status, 'custom_request')
  assert.equal(result.prompt, 'News Alpha')
  assert.equal(runtime.teams.activeTeamId(), undefined)
  assert.equal(store.listTeams().length, 2)
})
