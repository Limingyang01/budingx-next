import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { runCanTask, startFixtureProvider, textSse, toolCallSse } from '../../../scripts/eval/lib/can-runner.mjs'
import { createLiveBudget } from '../../../scripts/eval/lib/live-budget.mjs'
import { createOpenAiProvider } from '../dist/provider/openai.js'

const root = fileURLToPath(new URL('../../../', import.meta.url))
const exec = promisify(execFile)

async function batch(t, { handlers = [textSse('fixture answer')], limits = {} } = {}) {
  const server = await startFixtureProvider(handlers)
  const workspace = mkdtempSync(join(tmpdir(), 'budingx-batch-test-'))
  t.after(async () => {
    await server.close()
    rmSync(workspace, { recursive: true, force: true })
  })
  cpSync(join(root, 'scripts', 'eval'), join(workspace, 'scripts', 'eval'), { recursive: true })
  mkdirSync(join(workspace, 'src', 'tui'), { recursive: true })
  symlinkSync(join(root, 'src', 'tui', 'dist'), join(workspace, 'src', 'tui', 'dist'), 'junction')
  const task = (id) => ({
    id, category: 'LOC', group: 'coding_regression', version: 1, budget: 'B',
    instruction: 'Complete the isolated fixture task',
    checks: [{ kind: 'outcome', outcome: 'completed' }]
  })
  writeFileSync(join(workspace, 'scripts', 'eval', 'tasks', 'set-cp-v1.json'), JSON.stringify([task('first'), task('second')]))
  const env = {
    BUDINGX_API_KEY: 'fixture', BUDINGX_BASE_URL: server.baseUrl, BUDINGX_MODEL: 'fixture',
    BUDINGX_E2E_MAX_REQUESTS: 1, ...limits
  }
  writeFileSync(join(workspace, '.env.e2e.local'), Object.entries(env).map(([key, value]) => key + '=' + value).join('\n'))
  const dir = join(workspace, 'artifacts', 'quality-runs', 'SP010', 'coding-parity-checkpoint', 'batch')
  return {
    requests: server.requests,
    async run(mode, tasks) {
      const args = ['scripts/eval/live.mjs', '--set', 'cp-v1', '--repeats', '1', mode, 'batch', '--tasks', tasks]
      try {
        await exec(process.execPath, args, { cwd: workspace, env: { ...process.env, HOME: workspace, USERPROFILE: workspace }, timeout: 30_000 })
        return 0
      } catch (error) {
        if (typeof error.code !== 'number') throw error
        return error.code
      }
    },
    result(id) { return JSON.parse(readFileSync(join(dir, 'results', id + '-1.json'), 'utf8')) },
    summary() { return JSON.parse(readFileSync(join(dir, 'summary.json'), 'utf8')) }
  }
}

test('live batch resume reuses completed results and continues the cumulative request cap', async (t) => {
  const app = await batch(t)
  assert.equal(await app.run('--run-id', 'first'), 0)
  assert.equal(app.result('first').status, 'passed')
  assert.equal(await app.run('--resume', 'first,second'), 0)
  assert.equal(app.requests.length, 1)
  assert.equal(app.result('second').status, 'unverified')
  assert.equal(app.summary().budget.requestsUsed, 1)
  assert.equal(app.summary().totals.passed, 1)
})

test('live batch enforces the remaining HTTP request cap within a task', async (t) => {
  const app = await batch(t, {
    handlers: [toolCallSse('read', 'Glob', { pattern: '*.txt' }), textSse('should not be requested')]
  })
  assert.equal(await app.run('--run-id', 'first'), 1)
  assert.equal(app.requests.length, 1)
  assert.equal(app.result('first').failureClass, 'BUDGET')
})

test('live batch does not dispatch a request with a zero dollar budget', async (t) => {
  const app = await batch(t, { limits: { BUDINGX_E2E_BUDGET_USD: 0 } })
  assert.equal(await app.run('--run-id', 'first'), 0)
  assert.equal(app.requests.length, 0)
  assert.equal(app.result('first').status, 'unverified')
})

test('live batch carries observed usage cost across resumes', async (t) => {
  const usage = 'data: ' + JSON.stringify({
    choices: [{ delta: { content: 'fixture answer' }, finish_reason: 'stop' }],
    usage: { prompt_tokens: 500, completion_tokens: 500, total_tokens: 1000 }
  }) + '\n\ndata: [DONE]\n\n'
  const app = await batch(t, {
    handlers: [usage],
    limits: { BUDINGX_E2E_MAX_REQUESTS: 2, BUDINGX_E2E_BUDGET_USD: 1, BUDINGX_E2E_PRICE_PER_1K_TOKENS: 1 }
  })
  assert.equal(await app.run('--run-id', 'first'), 0)
  assert.equal(await app.run('--resume', 'second'), 0)
  assert.equal(app.requests.length, 1)
  assert.equal(app.result('second').status, 'unverified')
  assert.equal(app.summary().budget.costUsed, 1)
})

test('a planned CAN cancellation charges the reservation without a usage receipt and preserves it across resumes', async (t) => {
  const workspace = mkdtempSync(join(tmpdir(), 'budingx-can-cancel-cost-'))
  const server = await startFixtureProvider([undefined, textSse('next request')])
  t.after(async () => {
    await server.close()
    rmSync(workspace, { recursive: true, force: true })
  })
  const limits = { maxRequests: 4, maxCost: 1, price: 1 }
  const budget = createLiveBudget(workspace, limits, false)
  budget.startTask(4, { maxOutputTokens: 128 })
  const body = JSON.stringify({ messages: [{ role: 'user', content: 'controlled cancellation' }], max_tokens: 128 })
  const controller = new AbortController()
  const endpoint = server.baseUrl + '/chat/completions'
  const pending = assert.rejects(budget.fetch(endpoint, { method: 'POST', body, signal: controller.signal }))
  controller.abort()
  await pending
  assert.equal(budget.stopReason(), 'cost-usage')
  budget.settleCancelledRequest()
  assert.equal(budget.stopReason(), undefined)
  const resumed = createLiveBudget(workspace, limits, true)
  assert.equal(resumed.summary().requestsUsed, 1)
  assert.equal(resumed.summary().estimatedTokens, Buffer.byteLength(body) + 128)
  assert.ok(resumed.summary().costUsed > 0)
  assert.equal(resumed.stopReason(), undefined)
})

test('priced CAN refuses to dispatch a request whose reservation exceeds remaining cost', async (t) => {
  const workspace = mkdtempSync(join(tmpdir(), 'budingx-can-cost-reservation-'))
  const server = await startFixtureProvider([textSse('should not be requested')])
  t.after(async () => {
    await server.close()
    rmSync(workspace, { recursive: true, force: true })
  })
  const budget = createLiveBudget(workspace, { maxRequests: 4, maxCost: 0.01, price: 1 }, false)
  budget.startTask(4, { maxOutputTokens: 128 })
  const body = JSON.stringify({ messages: [{ role: 'user', content: 'controlled' }], max_tokens: 128 })
  await assert.rejects(budget.fetch(server.baseUrl, { method: 'POST', body }), /exhausted: cost/)
  assert.equal(server.requests.length, 0)
  assert.equal(budget.summary().requestsUsed, 0)
})

test('the priced CAN runner resumes a cancelled turn when the interrupted stream omitted usage', async (t) => {
  const workspace = mkdtempSync(join(tmpdir(), 'budingx-priced-can-'))
  const usage = 'data: ' + JSON.stringify({
    choices: [], usage: { prompt_tokens: 8, completion_tokens: 8, total_tokens: 16 }
  }) + '\n\n'
  const metered = (sse) => sse.replace('data: [DONE]', usage + 'data: [DONE]')
  const done = metered(textSse('fixture answer'))
  const server = await startFixtureProvider([
    metered(toolCallSse('write-once', 'Write', { path: 'side-effect.txt', content: 'once' })),
    (body) => body.messages.at(-1).role === 'user' ? done : undefined,
    done
  ])
  t.after(async () => {
    await server.close()
    rmSync(workspace, { recursive: true, force: true })
  })
  const budget = createLiveBudget(workspace, { maxRequests: 10, maxCost: 10, price: 1 }, false)
  budget.startTask(10, { maxOutputTokens: 128 })
  const provider = budget.meter(createOpenAiProvider({
    baseUrl: server.baseUrl, apiKey: '', fetchImpl: budget.fetch, limits: { maxAttempts: 1 }
  }))
  const result = await runCanTask({ id: 'priced-can-fixture', category: 'CAN' }, {
    provider, onPlannedCancellation: budget.settleCancelledRequest, budget: { timeoutMs: 10_000 }
  })
  assert.equal(result.can.firstTurn.outcome, 'cancelled')
  assert.equal(result.can.resumeOk, true)
  assert.equal(result.status, 'passed', JSON.stringify({ can: result.can, budget: budget.summary() }))
  assert.equal(result.can.secondTurn.outcome, 'completed')
  assert.equal(budget.summary().tokens, 32)
  assert.ok(budget.summary().estimatedTokens > 0)
  assert.equal(budget.taskBudgetExceeded(), undefined)
  assert.ok(server.requests.every((request) => request.max_tokens === 128))
})
