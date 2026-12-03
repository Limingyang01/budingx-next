// Opt-in run against a configured provider and a local Langfuse project. Only synthetic teams are used.
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { createAgentRuntime } from '../../src/tui/dist/tui/runtime.js'
import { createOpenAiProvider } from '../../src/tui/dist/provider/openai.js'
import { createTeamStore } from '../../src/tui/dist/team/store.js'
import { fetchObservations, loadLangfuseConfig } from '../langfuse/query-traces.mjs'
import { createLiveBudget } from './lib/live-budget.mjs'

const prompt = '用已有的科技新闻采集团队。'

async function main() {
  const env = process.env
  const otherBrief = process.argv.includes('--other-brief')
  const newTeamName = 'AI Research Desk'
  const brief = '请新建一个名为 AI Research Desk 的团队，负责核验人工智能研究新闻。现在只创建团队，不创建任务或成员。'
  if (
    !process.argv.includes('--live') ||
    env.BUDINGX_LANGFUSE_ENABLED !== '1' ||
    env.BUDINGX_LANGFUSE_CAPTURE_CONTENT !== '1'
  )
    throw Error('LIVE_OPT_IN_REQUIRED')
  if (process.argv.includes('--after-list') || process.argv.includes('--local-finish'))
    throw Error('Real-model verification requires an unseeded run and a real final response')
  const config = loadLangfuseConfig()
  if (!['127.0.0.1', 'localhost', '[::1]'].includes(new URL(config.baseUrl).hostname))
    throw Error('LOCAL_TRACING_REQUIRED')
  const url = new URL(env.BUDINGX_BASE_URL)
  const requested = Number(
    process.argv.find((arg) => arg.startsWith('--max-requests='))?.split('=')[1] ??
      env.BUDINGX_E2E_MAX_REQUESTS
  )
  const maxRequests = Math.min(requested, Number(env.BUDINGX_E2E_MAX_REQUESTS))
  const maxTokens = Number(env.BUDINGX_E2E_MAX_TOKENS)
  const maxCost = Number(env.BUDINGX_E2E_BUDGET_USD)
  const price = Math.max(0.01, Number(env.BUDINGX_E2E_PRICE_PER_1K_TOKENS || 0))
  if (
    !env.BUDINGX_API_KEY ||
    !env.BUDINGX_MODEL ||
    !Number.isSafeInteger(maxRequests) ||
    maxRequests < 1 ||
    !Number.isSafeInteger(maxTokens) ||
    maxTokens < 1 ||
    !Number.isFinite(maxCost) ||
    !(maxCost > 0) ||
    !Number.isFinite(price) ||
    url.protocol !== 'https:' ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  )
    throw Error('INVALID_LIVE_CONFIG')
  const home = await mkdtemp(join(tmpdir(), 'budingx-live-team-reuse-'))
  let runtime
  try {
    const original = join(home, 'alpha'),
      cwd = join(home, 'beta')
    await Promise.all([mkdir(original), mkdir(cwd)])
    const store = createTeamStore({ home })
    const candidate = await store.createTeam({
      name: 'Morning Desk',
      workspaceRoot: original,
      leadSessionId: 'past',
      pid: 0
    })
    await store.createTask(candidate.id, {
      subject: '每日科技新闻采集与核验',
      description: '整理科技新闻摘要',
      createdBy: 'm-lead'
    })
    const peer = await store.createTeam({
      name: otherBrief ? 'Evening Desk' : 'Build Desk', workspaceRoot: cwd, leadSessionId: 'other', pid: 0
    })
    if (otherBrief) await store.createTask(peer.id, {
      subject: '每日科技新闻采集与核验', description: '整理科技新闻摘要', createdBy: 'm-lead'
    })
    const teamIds = () =>
      store
        .listTeams()
        .map((team) => team.id)
        .sort()
    const originalIds = teamIds()
    const budget = createLiveBudget(home, { maxRequests, maxCost, price }, false)
    budget.startTask(maxRequests, { maxOutputTokens: maxTokens })
    const adapter = createOpenAiProvider({
      baseUrl: url.href.replace(/\/$/, ''),
      apiKey: env.BUDINGX_API_KEY,
      limits: { maxAttempts: 1, connectTimeoutMs: 20_000, idleStreamTimeoutMs: 35_000 },
      fetchImpl: async (endpoint, init) => {
        if (new URL(endpoint).origin !== url.origin) throw Error('ENDPOINT_MISMATCH')
        const payload = JSON.parse(init.body)
        if (payload.tools?.length !== 1 || payload.tools[0]?.function?.name !== 'Team')
          throw Error('TEAM_SCHEMA_REQUIRED')
        // Keep the runtime's actual conversation and strip the temporary home path before sending it.
        const request = JSON.stringify(payload, (k, v) =>
          typeof v === 'string'
            ? v.replaceAll(JSON.stringify(home).slice(1, -1), 'sandbox').replaceAll(home, 'sandbox')
            : v
        )
        return budget.fetch(endpoint, { ...init, body: request, redirect: 'error' })
      }
    })
    const metered = budget.meter(adapter)
    const receipts = []
    runtime = createAgentRuntime({
      home,
      cwd,
      mode: 'workspace_edit',
      interactiveTeamChoices: otherBrief,
      maxIterations: maxRequests,
      provider: {
        preserveToolReasoning: metered.preserveToolReasoning,
        async *stream(request) {
          const team = request.tools?.filter((tool) => tool.name === 'Team')
          yield* metered.stream({ ...request, tools: team, maxTokens, reasoningEffort: 'low' })
        }
      },
      onTraceReceipt: (r) => receipts.push(r),
      configStore: {
        load: () => ({
          models: [{ id: 'tool-fixture', model: env.BUDINGX_MODEL, capabilities: { tools: true } }]
        })
      },
      getConfig: () => ({
        profileId: 'tool-fixture',
        model: env.BUDINGX_MODEL,
        apiKey: '',
        baseUrl: 'http://localhost',
        timeoutMs: 5000
      }),
      approval: { request: async () => ({ outcome: 'deny', via: 'user' }) }
    })
    let choice
    if (otherBrief) runtime.session.on(event => {
      if (event.type !== 'question_requested') return
      const question = event.question.questions[0]
      const labels = question.options.map(option => option.label)
      assert.deepEqual([...labels].sort(), [candidate.name, peer.name].sort())
      assert.equal(event.question.allowFreeText, true)
      assert.equal(runtime.teams.activeTeamId(), undefined)
      assert.deepEqual(teamIds(), originalIds)
      choice = { labels, allowFreeText: true, brief }
      // The test user types in Other. All tool decisions still come from the real model.
      queueMicrotask(() => runtime.session.answerQuestion(event.question.questionId, { [question.question]: brief }))
    })
    const done = new Promise((resolve) => {
      runtime.session.on((e) => {
        if (e.type === 'turn_finalized') resolve(e)
      })
    })
    runtime.session.submit(prompt)
    const end = await done
    await runtime.shutdownTracing()
    const receipt = receipts.find((r) => r.turnId === end.turnId)
    assert.ok(receipt?.sent, 'trace did not reach local Langfuse')
    const requests = budget.summary().requestsUsed
    const runtimeSteps = runtime.session.history
      .flatMap((message) => message.blocks)
      .filter((block) => block.type === 'tool_use' && block.name === 'Team')
    let spans = []
    const deadline = Date.now() + 40_000
    while (Date.now() < deadline) {
      spans = await fetchObservations(config, { traceId: receipt.traceId })
      if (
        spans.some((span) => span.name === 'agent.run' && span.metadata?.outcome) &&
        spans.filter((span) => span.name === 'model.request').length === requests &&
        spans.filter((span) => span.name === 'tool.Team').length === runtimeSteps.length
      )
        break
      await delay(500)
    }
    const roots = spans.filter((span) => span.name === 'agent.run')
    const toolSpans = spans
      .filter((span) => span.name === 'tool.Team')
      .sort((a, b) => String(a.startTime).localeCompare(String(b.startTime)))
    const steps = toolSpans.map((span) => ({
      action: span.metadata?.action,
      outcome: span.metadata?.outcome
    }))
    const useOutput = span => {
      let value = span.output
      for (let n = 0; n < 2 && typeof value === 'string'; n++) value = JSON.parse(value)
      return value
    }
    const bindings = toolSpans
      .filter((span) => span.metadata?.action === 'use')
      .map((span) => {
        const output = useOutput(span)
        return { teamId: output?.teamId, reused: output?.reused }
      })
    const finalIds = teamIds()
    const activeTeamId = runtime.teams.activeTeamId()
    const current = store.readTeam(candidate.id)
    const modelSpans = spans.filter((span) => span.name === 'model.request').length
    console.log(
      JSON.stringify({
        traceId: receipt.traceId,
        sessionId: runtime.session.id,
        model: env.BUDINGX_MODEL,
        outcome: end.outcome,
        requests,
        maxRequests,
        maxTokens,
        tokenUsage: budget.summary().tokens,
        modelSpans,
        steps,
        bindings,
        choice,
        originalTeamId: candidate.id,
        activeTeamId,
        originalIds,
        finalIds,
        ownerMatches: current.lead.sessionId === runtime.session.id
      })
    )
    assert.equal(end.outcome, 'completed', 'real model must finish the turn')
    assert.equal(budget.taskBudgetExceeded(), undefined)
    assert.equal(roots.length, 1)
    assert.equal(roots[0].metadata?.outcome, 'success')
    assert.ok(spans.every((span) => span.sessionId === runtime.session.id && (otherBrief || span.level !== 'ERROR')))
    assert.ok(toolSpans.every((span) => span.parentObservationId === roots[0].id))
    assert.equal(modelSpans, requests)
    assert.deepEqual(
      steps.map((step) => step.action),
      runtimeSteps.map((block) => block.input.action)
    )
    if (otherBrief) {
      assert.ok(choice, 'the model must open the chooser before creating')
      const custom = toolSpans.findIndex(span => span.metadata?.outcome === 'success' &&
        useOutput(span)?.status === 'custom_request' && useOutput(span)?.prompt === brief)
      const creates = toolSpans.filter(span => span.metadata?.action === 'create')
      assert.equal(creates.length, 1)
      assert.ok(custom >= 0 && custom < toolSpans.indexOf(creates[0]))
      assert.equal(creates[0].metadata?.outcome, 'success')
      assert.ok(activeTeamId && !originalIds.includes(activeTeamId))
      assert.equal(useOutput(creates[0]).teamId, activeTeamId)
      assert.deepEqual(finalIds, [...originalIds, activeTeamId].sort())
      assert.equal(store.readTeam(activeTeamId).name, newTeamName)
      assert.equal(store.readTeam(activeTeamId).lead.sessionId, runtime.session.id)
      for (const team of [candidate, peer]) assert.equal(store.readTeam(team.id).lead.sessionId, team.lead.sessionId)
      return
    }
    assert.ok(steps.every((step) => step.outcome === 'success' && step.action !== 'create'))
    assert.ok(bindings.length > 0, 'Langfuse did not record Team.use')
    for (const binding of bindings) assert.deepEqual(binding, { teamId: candidate.id, reused: true })
    assert.equal(activeTeamId, candidate.id)
    assert.equal(current.lead.sessionId, runtime.session.id)
    assert.equal(current.host.workspaceRoot, candidate.host.workspaceRoot)
    assert.deepEqual(finalIds, originalIds)
  } finally {
    runtime?.session.dispose()
    await rm(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 60 })
  }
}
main().catch((error) => {
  console.error(
    error instanceof assert.AssertionError ? error.message : 'LIVE_TEAM_VERIFICATION_FAILED: ' + error.name
  )
  process.exitCode = 1
})
