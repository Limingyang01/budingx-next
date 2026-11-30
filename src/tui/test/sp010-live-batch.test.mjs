import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { startFixtureProvider, textSse, toolCallSse } from '../../../scripts/eval/lib/can-runner.mjs'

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
