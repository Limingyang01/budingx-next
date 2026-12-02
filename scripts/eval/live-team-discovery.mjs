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
  if (
    !process.argv.includes('--live') ||
    env.BUDINGX_LANGFUSE_ENABLED !== '1' ||
    env.BUDINGX_LANGFUSE_CAPTURE_CONTENT !== '0'
  )
    throw Error('LIVE_OPT_IN_REQUIRED')
  const config = loadLangfuseConfig()
  if (!['127.0.0.1', 'localhost', '[::1]'].includes(new URL(config.baseUrl).hostname))
    throw Error('LOCAL_TRACING_REQUIRED')
  const url = new URL(env.BUDINGX_BASE_URL)
  const requested = Number(process.argv.find((arg) => arg.startsWith('--max-requests='))?.split('=')[1] ?? 4)
  const maxRequests = Math.min(4, requested, Number(env.BUDINGX_E2E_MAX_REQUESTS))
  const maxTokens = Math.min(512, Number(env.BUDINGX_E2E_MAX_TOKENS))
  const maxCost = Number(env.BUDINGX_E2E_BUDGET_USD)
  const price = Math.max(0.01, Number(env.BUDINGX_E2E_PRICE_PER_1K_TOKENS || 0))
  if (
    !env.BUDINGX_API_KEY ||
    !env.BUDINGX_MODEL ||
    !Number.isSafeInteger(maxRequests) ||
    maxRequests < 1 ||
    !Number.isSafeInteger(maxTokens) ||
    maxTokens < 1 ||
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
        // Keep the real Team tool schema and its answers. Strip ancillary host details from the provider fixture.
        payload.messages = [
          { role: 'user', content: prompt },
          ...payload.messages.filter(
            (m) => m.role === 'tool' || (m.role === 'assistant' && m.tool_calls?.length)
          )
        ]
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
    const seededList = process.argv.includes('--after-list')
    const localFinish = process.argv.includes('--local-finish')
    let localCompletions = 0
    let phase = 0
    runtime = createAgentRuntime({
      home,
      cwd,
      mode: 'workspace_edit',
      maxIterations: maxRequests + (seededList ? 1 : 0) + (localFinish ? 1 : 0),
      provider: {
        async *stream(request) {
          if (localFinish && budget.summary().requestsUsed >= maxRequests) {
            localCompletions++
            yield {type:'message_completed',finishReason:'stop'}
            return
          }
          if (seededList && phase++ === 0) {
            yield {
              type: 'tool_call_delta',
              index: 0,
              callId: 'fixture-list',
              nameDelta: 'Team',
              argsDelta: '{"action":"list","query":"科技新闻采集"}'
            }
            yield { type: 'message_completed', finishReason: 'tool_calls' }
            return
          }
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
    let spans = []
    const deadline = Date.now() + 40_000
    while (Date.now() < deadline) {
      spans = await fetchObservations(config, { traceId: receipt.traceId })
      if (
        spans.some((s) => s.name === 'agent.run') &&
        spans.filter((s) => s.name === 'model.request').length === budget.summary().requestsUsed + (seededList ? 1 : 0) + localCompletions
      )
        break
      await delay(500)
    }
    const steps = spans
      .filter((s) => s.name === 'tool.Team')
      .sort((a, b) => String(a.startTime).localeCompare(String(b.startTime)))
      .map((s) => ({ action: s.metadata?.action, outcome: s.metadata?.outcome }))
    const bound = runtime.teams.activeTeamId() === candidate.id
    const extraTeams = store.listTeams().length - 1
    console.log(
      JSON.stringify({
        traceId: receipt.traceId,
        sessionId: receipt.sessionId,
        outcome: end.outcome,
        seededList,
        localCompletions,
        tokenUsage:budget.summary().tokens,
        requests: budget.summary().requestsUsed,
        modelSpans: spans.filter((s) => s.name === 'model.request').length,
        steps,
        bound,
        extraTeams
      })
    )
    if (
      !bound ||
      extraTeams ||
      !['use','list/use'].includes(steps.map(s => s.action).join('/')) ||
      !steps.every(s => s.outcome === 'success')
    )
      process.exitCode = 1
  } finally {
    runtime?.session.dispose()
    await rm(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 60 })
  }
}
main().catch(() => {
  console.error('LIVE_TEAM_VERIFICATION_FAILED')
  process.exitCode = 1
})
