import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { createTeamStore } from '../dist/team/index.js'
import { ConfigStore } from '../dist/storage/config-store.js'
import { createProfile } from '../dist/storage/profiles.js'
import { createAgentRuntime } from '../dist/tui/runtime.js'

function* toolCalls(...calls) {
  for (const [index, call] of calls.entries()) {
    yield { type: 'tool_call_delta', index, callId: call.id, nameDelta: 'TeamTask', argsDelta: JSON.stringify(call.input) }
  }
  yield { type: 'message_completed', finishReason: 'tool_calls' }
}

function* answer(text) {
  yield { type: 'text_delta', text }
  yield { type: 'message_completed', finishReason: 'stop' }
}

function toolResult(messages, callId) {
  const event = messages.findLast((message) => message.role === 'tool' && message.tool_call_id === callId)
  return event ? JSON.parse(event.content) : undefined
}

async function waitFor(predicate, description) {
  const deadline = Date.now() + 8000
  while (!predicate() && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 20))
  assert.ok(predicate(), description)
}

test('two read-only research members hand results to the lead through TeamTask get', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'budingx-team-handoff-'))
  const cwd = join(home, 'repo')
  mkdirSync(cwd)
  const configStore = new ConfigStore(join(home, 'config.json'))
  const profile = createProfile({ label: 'Fixture', baseUrl: 'http://127.0.0.1:9/v1', model: 'fixture', tools: true })
  configStore.save({ version: 1, models: [profile], defaultModelId: profile.id })
  const reports = [
    { name: 'transit', title: 'Transit board update', finding: 'The East Loop pilot extends evening buses to 10 pm on weekdays.' },
    { name: 'parks', title: 'Parks department update', finding: 'Riverside Park reopens on Saturday after the trail resurfacing.' }
  ]
  const tasks = new Map()
  const read = new Map()
  const releaseMembers = Promise.withResolvers()
  let list
  let finalReport
  const provider = {
    async *stream(request) {
      const { messages } = request
      const lead = request.tools.some(({ name }) => name === 'Team')
      if (lead) {
        const reportRequested = messages.some((message) => message.role === 'user' &&
          message.content === 'Write a two-brief local news report.')
        if (!reportRequested || finalReport !== undefined) {
          yield* answer('Team status noted.')
          return
        }
        const ready = messages.filter((message) => message.role === 'user' &&
          typeof message.content === 'string' && message.content.includes('type="task_submitted"'))
        if (ready.length < reports.length) {
          yield* answer('I will compile the two briefs when the findings are ready.')
          return
        }
        list = toolResult(messages, 'lead-list')
        if (!list) {
          yield* toolCalls({ id: 'lead-list', input: { action: 'list' } })
          return
        }
        const unread = list.tasks.filter(({ id }) => !toolResult(messages, 'lead-get-' + id))
        if (unread.length) {
          yield* toolCalls(...unread.map(({ id }) => ({ id: 'lead-get-' + id, input: { action: 'get', task_id: id } })))
          return
        }
        for (const { id } of list.tasks) read.set(id, toolResult(messages, 'lead-get-' + id)?.task)
        finalReport = [...read.values()].map((task) => task?.submission?.summary).filter(Boolean).join('\n')
        yield* answer(finalReport || 'No findings are available from the task board.')
        return
      }

      const prompt = messages.find(({ role }) => role === 'user')?.content
      const report = reports.find(({ name }) => prompt === 'Research the ' + name + ' news update.')
      assert.ok(report, 'fixture received an unknown research assignment')
      const taskId = tasks.get(report.name).id
      const claimId = 'claim-' + report.name
      const submitId = 'submit-' + report.name
      const claim = toolResult(messages, claimId)
      if (!claim) {
        yield* toolCalls({ id: claimId, input: { action: 'claim', task_id: taskId } })
        return
      }
      if (!toolResult(messages, submitId)) {
        yield* toolCalls({
          id: submitId,
          input: { action: 'submit', task_id: taskId, lease_id: claim.leaseId,
            submission_id: 'finding-' + report.name, summary: report.finding }
        })
        return
      }
      const retryId = 'retry-' + report.name
      if (!toolResult(messages, retryId)) {
        yield* toolCalls({
          id: retryId,
          input: { action: 'submit', task_id: taskId, lease_id: claim.leaseId,
            submission_id: 'finding-' + report.name, summary: 'This duplicate must not replace the first summary.' }
        })
        return
      }
      assert.equal(toolResult(messages, retryId).duplicate, true)
      await releaseMembers.promise
      yield* answer('Research submitted for review.')
    }
  }
  const runtime = createAgentRuntime({
    cwd, home, configStore, provider, sessionId: 'team-handoff', mode: 'read_only', persistence: false,
    getConfig: () => ({
      profileId: profile.id, baseUrl: profile.baseUrl, model: profile.model,
      apiKey: 'fixture-only', timeoutMs: 1000, source: 'file'
    }),
    approval: { request: async () => ({ outcome: 'allow', via: 'user' }) }
  })
  t.after(() => {
    releaseMembers.resolve()
    runtime.session.dispose()
    rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  })
  const team = await runtime.teams.createTeam({ name: 'news desk' })
  const store = createTeamStore({ home })
  for (const { name, title } of reports) {
    tasks.set(name, await store.createTask(team.id, { subject: title, createdBy: 'm-lead' }))
  }
  runtime.session.submit('Write a two-brief local news report.')
  await waitFor(() => runtime.session.history.some((message) => message.role === 'assistant' && message.blocks.some(
    (block) => block.type === 'text' && block.text === 'I will compile the two briefs when the findings are ready.'
  )), 'lead should wait for the findings after a single user prompt')

  for (const { name } of reports) {
    await runtime.teams.spawnMember({
      name, role: 'worker', isolation: 'shared', prompt: 'Research the ' + name + ' news update.'
    })
  }

  await waitFor(() => store.listTasks(team.id).every(({ status }) => status === 'review'), 'both findings should be submitted')
  for (const { name, finding } of reports) {
    assert.equal(store.readTask(team.id, tasks.get(name).id).submission.summary, finding)
  }

  await waitFor(() => read.size === reports.length, 'the handoff notices should prompt the lead to read both tasks')
  assert.deepEqual(list.tasks.map((task) => task.status), ['review', 'review'])
  for (const { name, finding } of reports) {
    assert.equal(read.get(tasks.get(name).id)?.submission?.summary, finding)
  }
  await waitFor(() => runtime.session.history.some((message) =>
    message.role === 'assistant' && message.blocks.some((block) => block.type === 'text' && block.text === finalReport)), 'lead should publish the combined report')
  const notifications = () => runtime.session.history.filter((message) => message.notificationDisplay)
    .flatMap((message) => message.blocks.flatMap((block) => block.type === 'text' ? [block.text] : []))
  await waitFor(() => notifications().filter((text) => text.includes('type="task_submitted"')).length === 2,
    'the lead should receive one handoff per submit while both members are still running')
  assert.ok(runtime.teams.read(team.id).members.filter(({ role }) => role === 'worker').every(({ status }) => status === 'running'))
  for (const { name, finding } of reports) {
    assert.ok(finalReport.includes(finding))
    const notice = notifications().find((text) => text.includes('task_id="' + tasks.get(name).id + '"'))
    assert.match(notice, /TeamTask get/)
    assert.ok(!notice.includes(finding), 'result text is available only through get')
  }
  assert.ok(list.tasks.every((task) => !task.submission), 'list must stay compact')
  releaseMembers.resolve()
  await waitFor(() => runtime.teams.read(team.id).members.filter(({ role }) => role === 'worker').every(({ status }) => status === 'idle'),
    'both workers should settle')
  assert.equal(notifications().length, 2)
  assert.deepEqual(readdirSync(cwd), [])
})
