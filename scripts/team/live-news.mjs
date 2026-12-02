import assert from 'node:assert/strict'
import { validateNewsBrief } from './support/live-news-brief.mjs'
import { execFileSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve, sep } from 'node:path'
import { setTimeout as pause } from 'node:timers/promises'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { parseEnv } from 'node:util'
import { acquireLiveRunLock } from './support/live-news-lock.mjs'

// Opt-in only: node scripts/team/live-news.mjs news-RUN --env PATH --authorized-live-20x1024-2usd
const worktree = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const artifacts = join(worktree, 'artifacts/quality-runs/SP011/live-news')
const runId = process.argv[2]
assert.match(runId ?? '', /^news-[a-z0-9-]+$/)
assert.ok(process.argv.includes('--authorized-live-20x1024-2usd'))
const envFlag = process.argv.indexOf('--env')
assert.ok(envFlag > 0 && process.argv[envFlag + 1], 'pass the authorized model configuration with --env')
const maxRequests = 20
const maxOutputTokens = 1024
const ratePerMillion = 10
const budgetUsd = 2
const maxReserved = Math.floor(budgetUsd * 1_000_000 / ratePerMillion)
const env = parseEnv(readFileSync(process.argv[envFlag + 1], 'utf8'))
const { BUDINGX_API_KEY: apiKey, BUDINGX_MODEL: model, BUDINGX_BASE_URL: configuredUrl } = env
assert.ok(apiKey && model && configuredUrl && Number(env.BUDINGX_E2E_BUDGET_USD) >= budgetUsd, 'explicit live fixture configuration missing')
const baseUrl = configuredUrl.replace(/\/+$/, '')
let endpoint
try {
  const u = new URL(baseUrl)
  if (u.protocol !== 'https:' || u.username || u.password || u.search || u.hash) throw new Error()
  endpoint = baseUrl + '/chat/completions'
} catch {
  throw new Error('invalid authorized fixture URL')
}
process.env.BUDINGX_LANGFUSE_ENABLED = '0'
process.env.BUDINGX_LANGFUSE_ENV_FILE = ''
process.env.BUDINGX_PROMPT_SUGGESTIONS = '0'
delete process.env.BUDINGX_TAVILY_API_KEY

const from = (path) => import(pathToFileURL(join(worktree, 'src/tui/dist', path)))
const { createAgentRuntime } = await from('tui/runtime.js')
const { ConfigStore } = await from('storage/config-store.js')
const { createProfile } = await from('storage/profiles.js')
const { createTeamStore } = await from('team/index.js')
const { createOpenAiProvider } = await from('provider/openai.js')
const sha = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: worktree, encoding: 'utf8' }).trim()
const emitted = ['tui/runtime.js', 'tui/team-host.js', 'team/supervisor.js', 'team/tools.js']
const dist = Object.fromEntries(emitted.map((file) => [file,
  createHash('sha256').update(readFileSync(join(worktree, 'src/tui/dist', file))).digest('hex')]))
const productVersion = JSON.parse(readFileSync(join(worktree, 'src/tui/package.json'), 'utf8')).version
const reportDir = join(artifacts, runId)
mkdirSync(artifacts, { recursive: true })
const releaseLiveRunLock = acquireLiveRunLock(join(artifacts, 'live-run.lock'), runId)
process.once('exit', releaseLiveRunLock)
mkdirSync(reportDir)
const transportLog = join(reportDir, 'request-ledger.jsonl')
const temporary = mkdtempSync(join(tmpdir(), 'bx011-news-'))
const home = join(temporary, 'home')
const cwd = join(temporary, 'workspace')
mkdirSync(home)
mkdirSync(cwd)
const stories = {
  transit: { file: 'transit-source.txt', marker: 'BX-3147', text:
    'FICTIONAL LOCAL DESK FIXTURE. Bulletin BX-3147 from the Harbour Transit Board. On December 12, 2026, the new North Quay shuttle makes its first public run at 14:20 local time. The route then runs at 23-minute intervals until 19:42. This is a temporary pilot on the otherwise closed tidal causeway, not a permanent schedule change. Source: local Harbour Transit Board dispatch dated December 9.' },
  market: { file: 'market-source.txt', marker: 'BX-6821', text:
    'FICTIONAL LOCAL DESK FIXTURE. Circular BX-6821 from the Docklands Market Office. The winter growers market moves indoors to Hall N7 on December 16, 2026. Organizers have set a limit of 284 visitor admissions for the opening hour. Existing vendor permits remain valid. Source: local Docklands Market Office circular dated December 10.' }
}
for (const {file, text} of Object.values(stories)) writeFileSync(join(cwd, file), `${text}\n`, 'utf8')
const markers = Object.values(stories).map(({ marker }) => marker)
const prompt = `Prepare one local news report from two independent desks in this workspace: ${stories.transit.file} and ${stories.market.file}.
You are the lead. Use Team create (name field-desk, maximum 3 members, 2 workers running); then create two distinct TeamTask rows, one intended for transit and one for market, each scoped to the matching file. Spawn a worker named transit and one named market with isolation="shared". Give each worker its actual task ID and its own filename, tell it to claim that exact task, Read only its assigned file, and submit its findings with its returned lease. The worker summary should preserve exact bulletin identifier, dates, named location, times and quantities in the source, and cite the filename. It should finish after successful submit. There is no implementation, commit, verification checklist or external research in this reading-only job.
For each spawn use the Team tool fields action="spawn", member_name="transit" or "market", role="worker", isolation="shared", and prompt containing the task ID and assigned filename. Member IDs beginning with m- are for the task board; the spawn name itself is transit or market.
Do not read the files yourself or take over their tasks. Once the two submissions are available, fetch each task by ID with TeamTask get to read the saved findings, then publish a combined report headed Field Desk Brief with exactly two Markdown level-two headings, "## Transit" and "## Market", and cite each source filename inside its own section, preserving the exact details. If they are still working, end the current turn after saying you will wait. The runtime delivers new task-submitted events without another user message. On each task-submitted event retrieve its task, and if one worker is still pending, end that turn so the next delivery can wake you. Avoid repeated polling.`

const report = { runId, sourceCommit: sha, productVersion, dist, model,
  maxRequests, maxOutputTokens, budgetUsd, ratePerMillion, maxReserved,
  estimatedGuardUsesRequestBytesPlusOutputLimit: true, billingVerified: false,
  requests: [], leadEvents: [], result: 'RUNNING' }
let runtime, failure, budgetBlocked = false
const stopRequests = new AbortController()
const calls = new Map()
const retrieved = new Map()
const leadVisibleMarkersBeforeGet = new Set()
const deadline = Date.now() + 5 * 60_000
const store = createTeamStore({ home })
const persist = () => writeFileSync(join(reportDir, 'summary.json'), JSON.stringify(report, null, 2) + '\n')
const safe = (error) => String(error?.message ?? error).replaceAll(apiKey, '[redacted]').replaceAll(baseUrl, '[gateway]').slice(0, 350)
const roleOf = (request) => request.messages.flatMap((message) => message.role === 'system' && typeof message.content === 'string'
  ? [/^Member: (transit|market) \(/m.exec(message.content)?.[1]].filter(Boolean) : [])[0] ?? 'lead'
const allow = {
  lead: { Team: new Set(['create', 'status', 'spawn']), TeamTask: new Set(['create', 'list', 'get']), TeamMessage: new Set(['inbox']) },
  member: { Read: new Set(), TeamTask: new Set(['list', 'get', 'claim', 'submit', 'note', 'update']), TeamMessage: new Set(['inbox', 'ack']) }
}

function validateCalls(role, calls) {
  const visible = role === 'lead' ? allow.lead : allow.member
  return [...calls.values()].map(({ name, argumentsJson }) => {
    const args = JSON.parse(argumentsJson || '{}')
    assert.ok(Object.hasOwn(visible, name), 'tool outside local synthetic exercise')
    if (name === 'Read') {
      const path = args.file_path ?? args.path
      assert.ok(path === stories[role].file || path === './' + stories[role].file, 'worker Read path outside assigned fixture file')
      return { name, file: stories[role].file }
    }
    assert.ok(visible[name].has(args.action), 'tool action outside local synthetic exercise')
    if (name === 'Team' && args.action === 'spawn') {
      assert.equal(args.isolation, 'shared', 'expected shared isolation for this fixture')
      assert.ok(Object.hasOwn(stories, args.member_name), 'expected fixture desk name for member_name')
      assert.equal(args.role ?? 'worker', 'worker')
    }
    // Submission evidence fields are descriptive. Read-only execution is
    // enforced by the tool allowlist and the runtime permission policy.
    return { name, action: args.action, ...(typeof args.task_id === 'string' ? { taskId: args.task_id } : {}),
      ...(name === 'Team' && args.action === 'spawn' ? { member: args.member_name } : {}) }
  })
}

const provider = {
  async *stream(request) {
    const role = roleOf(request)
    const visible = role === 'lead' ? allow.lead : allow.member
    if (role === 'lead') {
      const serialized = JSON.stringify(request.messages)
      for (const marker of markers) if (serialized.includes(marker) && ![...retrieved.values()].some((entry) => entry.markers.includes(marker))) {
        leadVisibleMarkersBeforeGet.add(marker)
      }
    }
    let row
    const actual = createOpenAiProvider({
      baseUrl, apiKey, limits: { maxAttempts: 1, connectTimeoutMs: 40000, idleStreamTimeoutMs: 40000 },
      fetchImpl: async (url, options) => {
        stopRequests.signal.throwIfAborted()
        assert.ok(String(url) === endpoint, 'request outside authorized model endpoint')
        const body = JSON.parse(String(options.body))
        assert.equal(body.max_completion_tokens ?? body.max_tokens, maxOutputTokens)
        const reserved = Buffer.byteLength(String(options.body), 'utf8') + maxOutputTokens + 512
        const charged = report.requests.reduce((sum, item) => sum + item.reserved, 0)
        if (report.requests.length >= maxRequests || charged + reserved > maxReserved || Date.now() >= deadline) {
          budgetBlocked = true
          throw new Error('authorized cumulative request, deadline, or reserved-token cap reached')
        }
        row = { runId, number: report.requests.length + 1, role, reserved, at: new Date().toISOString() }
        appendFileSync(transportLog, JSON.stringify(row) + '\n', 'utf8')
        report.requests.push(row)
        persist()
        const signal = options.signal ? AbortSignal.any([options.signal, stopRequests.signal]) : stopRequests.signal
        const response = await fetch(url, { ...options, signal, redirect: 'error' })
        row.httpStatus = response.status
        return response
      }
    })
    const pending = []
    const requested = new Map()
    try {
      for await (const event of actual.stream({ ...request, maxTokens: maxOutputTokens, reasoningEffort: 'low',
        tools: request.tools?.filter(({ name }) => Object.hasOwn(visible, name)).map((tool) => {
          if (tool.name !== 'Team') return tool
          const properties = tool.parameters.properties
          return { ...tool, parameters: { ...tool.parameters, properties: { ...properties,
            action: { ...properties.action, enum: [...visible.Team] },
            member_name: { ...properties.member_name, enum: Object.keys(stories) },
            role: { ...properties.role, enum: ['worker'] }, isolation: { ...properties.isolation, enum: ['shared'] }
          } } }
        }) })) {
        if (event.type === 'tool_call_delta') {
          const index = event.index ?? 0
          const call = requested.get(index) ?? { name: '', argumentsJson: '' }
          call.name += event.nameDelta ?? ''
          call.argumentsJson += event.argsDelta ?? ''
          requested.set(index, call)
          pending.push(event)
          continue
        }
        if (event.type === 'message_completed') {
          if (row && event.usage) row.usage = event.usage
          if (row && pending.length) {
            row.tools = validateCalls(role, requested)
            for (const fragment of pending) yield fragment
          }
        } else if (row && event.type === 'failed') row.errorCode = event.error.code
        yield event
      }
    } catch (error) {
      failure ??= safe(error)
      stopRequests.abort()
      throw error
    } finally {
      persist()
    }
  }
}

function record(event) {
  if (event.type === 'tool_call_completed') calls.set(event.callId, { name: event.name, input: event.input })
  if (event.type === 'tool_result') {
    const call = calls.get(event.callId)
    if (!call) return
    const item = { type: event.type, tool: call.name, action: call.input?.action, success: !event.isError }
    try {
      const data = JSON.parse(event.content)
      item.taskId = data.task?.id
      if (call.name === 'Team' && call.input?.action === 'spawn') item.worker = call.input.member_name
      if (call.name === 'TeamTask' && call.input?.action === 'get' && !event.isError && data.task?.submission?.summary) {
        const { id, by, summary } = data.task.submission
        const matching = markers.filter((marker) => summary.includes(marker))
        retrieved.set(data.task.id, { id, by, markers: matching })
        item.submission = { id, by, markers: matching }
      }
    } catch { /* error text is not persisted */ }
    report.leadEvents.push(item)
  } else if (event.type === 'turn_started' || event.type === 'input_injected') {
    report.leadEvents.push({ at: new Date().toISOString(), type: event.type, notification: Boolean(event.notification) })
  } else if (event.type === 'turn_finalized' || event.type === 'agent_finished') {
    report.leadEvents.push({ at: new Date().toISOString(), type: event.type, outcome: event.outcome, errorCode: event.error?.code })
  }
}

try {
  const configStore = new ConfigStore(join(home, 'config.json'))
  const profile = createProfile({ label: 'authorized-fixture', model, baseUrl, tools: true })
  configStore.save({ version: 1, models: [profile], defaultModelId: profile.id })
  runtime = createAgentRuntime({
    cwd, home, configStore, provider, sessionId: randomUUID(), mode: 'read_only', persistence: false,
    getConfig: () => ({ profileId: profile.id, baseUrl, model, apiKey, timeoutMs: 45000, source: 'file' }),
    approval: { request: async () => ({ outcome: 'deny', via: 'policy' }) }
  })
  runtime.session.on(record)
  persist()
  report.startedAt = new Date().toISOString()
  writeFileSync(join(reportDir, 'prompt.txt'), prompt + '\n')
  runtime.session.submit(prompt)
  let answer
  let lastActivity = { requests: 0, time: Date.now() }
  while (Date.now() < deadline) {
    if (budgetBlocked || failure) throw new Error(failure ?? 'safety cap prevented more requests')
    answer = runtime.session.history.filter(({ role }) => role === 'assistant').map(({ blocks }) =>
      blocks.filter(({ type }) => type === 'text').map(({ text }) => text).join('\n')).findLast((text) =>
      /field desk brief/i.test(text) && markers.every((marker) => text.includes(marker)))
    if (answer && !runtime.session.isBusy) {
      writeFileSync(join(reportDir, 'brief.md'), answer + '\n')
      report.briefSavedAt = new Date().toISOString()
      persist()
      break
    }
    if (lastActivity.requests !== report.requests.length) lastActivity = { requests: report.requests.length, time: Date.now() }
    if (!runtime.session.isBusy && Date.now() - lastActivity.time > 8_000 &&
      !runtime.teams.list().some(({ members }) => members.some(({ role, status }) => role !== 'lead' && ['starting', 'running'].includes(status)))) break
    await pause(75)
  }
  assert.ok(report.briefSavedAt && answer && !runtime.session.isBusy, 'lead did not deliver a combined brief with both fixture markers')
  assert.equal(leadVisibleMarkersBeforeGet.size, 0, 'lead was given a source marker before retrieving its task')
  assert.equal(runtime.session.history.filter(({ role, notificationDisplay }) => role === 'user' && !notificationDisplay).length, 1)
  const team = runtime.teams.list()[0]
  assert.equal(team.members.filter(({ role }) => role === 'worker').length, 2)
  assert.ok(report.leadEvents.some((event) => event.tool === 'Team' && event.action === 'create' && event.success))
  assert.equal(report.leadEvents.filter((event) => event.tool === 'Team' && event.action === 'spawn' && event.success).length, 2)
  assert.equal(report.leadEvents.filter((event) => event.tool === 'TeamTask' && event.action === 'create' && event.success).length, 2)
  for (const [tool, action] of [['Team', 'spawn'], ['TeamTask', 'create']]) {
    const attempts = report.requests.flatMap((request) => request.tools ?? []).filter((call) => call.name === tool && call.action === action)
    assert.equal(attempts.length, 2, 'extra dispatch or creation attempts')
  }
  const tasks = store.listTasks(team.id)
  const events = store.readEvents(team.id)
  report.teamEvents = events.filter(({ type }) => /^(task_(claimed|submitted)|member_(spawned|running))$/.test(type))
    .map(({ type, memberId, taskId }) => ({ type, memberId, taskId }))
  assert.equal(tasks.length, 2)
  report.submissions = []
  for (const [name, story] of Object.entries(stories)) {
    assert.ok(report.requests.some((request) => request.role === name &&
      request.tools?.some((call) => call.name === 'Read' && call.file === story.file)), 'worker did not read its assigned source')
    const target = tasks.find((task) => task.submission?.by === 'm-' + name)
    assert.ok(target && target.status === 'review', 'worker task was not submitted for review')
    if (target.assignee !== undefined) assert.equal(target.assignee, target.submission.by)
    for (const type of ['task_claimed', 'task_submitted']) {
      assert.deepEqual(events.filter((event) => event.type === type && event.taskId === target.id)
        .map((event) => event.memberId), [target.submission.by], type + ' must identify exactly one owner')
    }
    assert.ok(target.submission.summary.includes(story.marker), 'worker result did not contain its source marker')
    assert.ok(retrieved.get(target.id)?.markers.includes(story.marker), 'lead did not retrieve this worker result')
    report.submissions.push({ worker: name, taskId: target.id, submissionId: target.submission.id, marker: story.marker,
      source: story.file, retrieved: true })
  }
  assert.equal(report.teamEvents.filter(({ type }) => type === 'task_submitted').length, 2)
  assert.deepEqual(readdirSync(cwd).sort(), Object.values(stories).map(({ file }) => file).sort())
  const points = [Date.parse(report.startedAt), ...report.requests.map((row) => Date.parse(row.at)), Date.parse(report.briefSavedAt)]
  report.elapsedMs = points.at(-1) - points[0]
  report.maxRequestStartGapMs = Math.max(...points.slice(1).map((point, index) => point - points[index]))
  assert.ok(report.maxRequestStartGapMs < 60000, 'observed a full minute without a new request or final brief')
  report.result = 'PASS'
} catch (error) {
  report.result = 'FAIL'
  report.error = safe(error)
  const team = runtime?.teams.list()[0]
  if (team) {
    report.teamAtFailure = { members: team.members.map(({ name, status }) => ({ name, status })),
      tasks: store.listTasks(team.id).map(({ id, status, assignee, submission }) => ({ id, status, assignee, by: submission?.by })) }
  }
  process.exitCode = 1
} finally {
  stopRequests.abort()
  runtime?.session.dispose()
  await runtime?.shutdownTracing?.()
  report.requestCount = report.requests.length
  report.reserved = report.requests.reduce((sum, row) => sum + row.reserved, 0)
  report.guardEstimatedUsd = report.reserved * ratePerMillion / 1_000_000
  report.totalUsage = { input: report.requests.reduce((sum, row) => sum + (row.usage?.inputTokens ?? 0), 0),
    output: report.requests.reduce((sum, row) => sum + (row.usage?.outputTokens ?? 0), 0),
    responses: report.requests.filter(({ usage }) => usage).length }
  persist()
  releaseLiveRunLock()
  process.off('exit', releaseLiveRunLock)
  if (realpathSync.native(temporary).startsWith(realpathSync.native(tmpdir()) + sep + 'bx011-news-')) {
    rmSync(temporary, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  }
  console.log(JSON.stringify({ result: report.result, error: report.error, requests: report.requestCount,
    guardEstimatedUsd: report.guardEstimatedUsd, usage: report.totalUsage,
    submissions: report.submissions, artifact: reportDir }))
}
