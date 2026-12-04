import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { createOpenAiProvider } from '../../../tui/dist/provider/openai.js'
import { createLiveBudget } from '../../../../scripts/eval/lib/live-budget.mjs'
import { fetchObservations, loadLangfuseConfig } from '../../../../scripts/langfuse/query-traces.mjs'
import { mountTty } from '../../../tui/test/helpers/mount-tty.mjs'
import { createAgentRuntime } from '../../../tui/dist/tui/runtime.js'
import { runCommand } from '../../../tui/dist/tui/commands.js'

const enabled = process.env.BUDINGX_BROWSER_E2E === '1'
const headed = process.env.BUDINGX_BROWSER_PROMPT_HEADED === '1'

function completed(session) {
  return new Promise(resolve => {
    const off = session.on(event => {
      if (event.type === 'turn_finalized') {
        off()
        resolve(event)
      }
    })
  })
}

function liveProvider(home) {
  const env = process.env
  assert.equal(env.BUDINGX_LANGFUSE_ENABLED, '1')
  assert.equal(env.BUDINGX_LANGFUSE_CAPTURE_CONTENT, '0')
  const config = loadLangfuseConfig()
  assert.ok(['localhost', '127.0.0.1', '[::1]'].includes(new URL(config.baseUrl).hostname))
  const base = new URL(env.BUDINGX_BASE_URL)
  assert.ok(env.BUDINGX_MODEL && env.BUDINGX_API_KEY && base.protocol === 'https:')
  assert.ok(!base.username && !base.password && !base.search && !base.hash)
  const maxRequests = Math.min(8, Number(env.BUDINGX_E2E_MAX_REQUESTS))
  const maxTokens = Math.min(2048, Number(env.BUDINGX_E2E_MAX_TOKENS))
  const maxCost = Number(env.BUDINGX_E2E_BUDGET_USD)
  const price = Math.max(0.01, Number(env.BUDINGX_E2E_PRICE_PER_1K_TOKENS || 0))
  assert.ok(Number.isInteger(maxRequests) && maxRequests > 0)
  assert.ok(Number.isInteger(maxTokens) && maxTokens > 0 && Number.isFinite(price))
  assert.ok(Number.isFinite(maxCost) && maxCost > 0)
  const budget = createLiveBudget(home, {maxRequests, maxCost, price}, false)
  budget.startTask(maxRequests, {maxOutputTokens:maxTokens})
  const adapter = createOpenAiProvider({
    baseUrl: base.href.replace(/\/$/, ''), apiKey: env.BUDINGX_API_KEY,
    limits: {maxAttempts:1, connectTimeoutMs:20000, idleStreamTimeoutMs:35000},
    fetchImpl: (endpoint, init) => {
      assert.equal(new URL(endpoint).origin, base.origin)
      const body = JSON.parse(init.body)
      assert.deepEqual(body.tools?.map(tool => tool.function.name), ['Browser'])
      const safeBody = JSON.stringify(body, (_key, value) => typeof value === 'string' ?
        value.replaceAll(JSON.stringify(home).slice(1,-1), 'sandbox').replaceAll(home,'sandbox') : value)
      return budget.fetch(endpoint, {...init, body:safeBody, redirect:'error'})
    }
  })
  return {config, budget, provider: budget.meter(adapter), maxRequests, maxTokens}
}

async function exercise(t, live) {
  let count = 0
  const server = createServer((req, res) => {
    if (req.method === 'POST' && req.url === '/record') return res.end(String(++count))
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
    res.end('<button id="record">登记一次</button><output>尚未登记</output>' +
      '<script>record.onclick = async () => {const r = await fetch("/record", {method:"POST"});' +
      'document.querySelector("output").textContent="登记次数："+await r.text()}</script>')
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => {
    server.closeAllConnections()
    return new Promise(resolve => server.close(resolve))
  })
  const url = 'http://127.0.0.1:' + server.address().port
  const task = '打开 ' + url + '，点击一次“登记一次”，查看并告诉我页面显示的登记次数。请保留页面。'
  const home = await mkdtemp(join(tmpdir(), 'budingx-browser-prompt-'))
  await mkdir(join(home,'.budingx'))
  await writeFile(join(home,'.budingx','browser.json'), JSON.stringify({allowedOrigins:[url]}))
  const connection = live ? liveProvider(home) : undefined
  const traceReceipts = []
  const approvals = []
  const toolSets = []
  const actions = []
  const outcomes = []
  let followup = false
  let ref
  const nextActions = [
    () => ({ action: 'open', url, ...(headed ? { headless: false } : {}) }),
    () => ({ action: 'snapshot' }),
    () => ({ action: 'click', ref }),
    () => ({ action: 'wait', for: 'text', value: '登记次数：1' }),
    () => ({ action: 'snapshot' })
  ]
  const runtime = createAgentRuntime({
    cwd: home, home, mode: 'full_access', maxIterations:connection?.maxRequests ?? 10,
    onTraceReceipt: receipt => traceReceipts.push(receipt),
    configStore: { load: () => ({models: [{id:'fixture', capabilities:{tools:true}}]}) },
    getConfig: () => ({model:live ? process.env.BUDINGX_MODEL : 'fixture', profileId:'fixture', baseUrl:'http://localhost', timeoutMs:5000}),
    approval: { request: async req => { approvals.push(req.name); return {outcome:'deny', via:'user'} } },
    provider: {
      preserveToolReasoning: connection?.provider.preserveToolReasoning,
      async *stream(req) {
        toolSets.push(req.tools?.map(tool => tool.name) ?? [])
        if (connection && !followup) {
          yield* connection.provider.stream({...req, maxTokens:connection.maxTokens,reasoningEffort:'low'})
          return
        }
        const next = nextActions.shift()
        if (next) {
          const args = next()
          yield { type:'tool_call_delta', index:0, callId:'browser-' + (actions.length+1), nameDelta:'Browser', argsDelta:JSON.stringify(args) }
          yield { type:'message_completed', finishReason:'tool_calls' }
        } else {
          yield { type:'text_delta', text:followup ? '已停止。' : '页面显示登记次数为 1。' }
          yield { type:'message_completed', finishReason:'stop' }
        }
      }
    }
  })
  t.after(async () => {
    await runtime.browser('close')
    await runtime.shutdownTracing?.()
    runtime.session.dispose()
    await rm(home, {recursive:true,force:true,maxRetries:10,retryDelay:100})
  })
  runtime.session.on(event => {
    if (event.type === 'tool_call_completed' && event.name === 'Browser') actions.push(event.input.action)
    if (event.type !== 'tool_result') return
    outcomes.push(event)
    if (event.isError || actions.at(-1) !== 'snapshot') return
    ref = JSON.parse(event.content).refs.find(entry => entry.name === '登记一次')?.ref
  })
  const context = {
    browser: runtime.browser,
    permission: {policy:runtime.policy,workspace:runtime.workspace,checkpointChanges:()=>[]}
  }
  // Check dispatch first so an unrecognized slash command fails promptly, before waiting for a turn.
  const parsed = await runCommand('/browser ' + task, {...context,session:runtime.session,lang:'zh'})
  assert.equal(parsed.prompt?.text, task)
  const ui = await mountTty(t, {
    sessionFactory:()=>runtime.session, config:{model:'fixture'}, commandOverrides:context
  })
  const end = completed(runtime.session)
  await ui.send('/browser ' + task + '\r')
  const turn = await end
  assert.equal(turn.outcome, 'completed')
  if (!live) assert.deepEqual(actions, ['open','snapshot','click','wait','snapshot'])
  assert.ok(actions.includes('open') && actions.includes('click') && actions.includes('snapshot'), actions.join(','))
  assert.ok(outcomes.every(result => !result.isError), JSON.stringify(outcomes.map(r=>[r.callId,r.errorCode])))
  const status = JSON.parse(await runtime.browser('status'))
  if (!live) assert.equal(status.headless, !headed)
  t.diagnostic(status.version + (status.headless ? ' (headless)' : ' (headed)'))
  const completedPage = JSON.parse(await runtime.browser('snapshot'))
  assert.match(completedPage.text, /登记次数：1/)
  ref = completedPage.refs.find(entry => entry.name === '登记一次').ref
  assert.ok(runtime.session.history.filter(m => m.role === 'assistant').at(-1)?.blocks.some(
    block => block.type === 'text' && /1|一/.test(block.text)), 'answer should report the count')
  assert.ok(toolSets.length && toolSets.every(names => names.length === 1 && names[0] === 'Browser'))
  assert.deepEqual(approvals, [])
  assert.equal(count, 1)

  const promptActions = [...actions]
  followup = true
  nextActions.length = 0
  nextActions.push(() => ({action:'click',ref}))
  const finished = completed(runtime.session)
  await ui.send('请再按一次按钮\r')
  assert.equal((await finished).outcome, 'completed')
  assert.deepEqual(approvals, ['Browser'])
  assert.ok(outcomes.at(-1).isError)
  assert.equal(count, 1)
  if (!connection) {
    const runBrowserTurn = async (goal, calls) => {
      const start = outcomes.length
      nextActions.push(...calls)
      const done = completed(runtime.session)
      await ui.send('/browser ' + goal + '\r')
      assert.equal((await done).outcome, 'completed')
      const results = outcomes.slice(start)
      assert.equal(results.length, calls.length)
      assert.ok(results.every(result => !result.isError), JSON.stringify(results.map(r => r.errorCode)))
      return results.map(result => JSON.parse(result.content))
    }
    const continued = await runBrowserTurn('继续用当前页面，不要打开新标签，再登记一次。', [
      () => ({ action: 'newTab', url }),
      () => ({ action: 'snapshot' }),
      () => ({ action: 'click', ref }),
      () => ({ action: 'wait', for: 'text', value: '登记次数：2' })
    ])
    assert.ok(continued.every(result => result.pageId === completedPage.pageId))
    assert.ok(continued.every(result => result.pages.length === 1))
    assert.equal(count, 2)
    const [tab, snapshot] = await runBrowserTurn('请打开一个新页签访问 ' + url, [
      () => ({ action: 'newTab', url }), () => ({ action: 'snapshot' })
    ])
    assert.equal(tab.pages.length, 2)
    assert.notEqual(tab.pageId, completedPage.pageId)
    assert.equal(snapshot.pageId, tab.pageId)
    const [original] = await runBrowserTurn('查看原来的页面', [
      () => ({ action: 'snapshot', pageId: completedPage.pageId })
    ])
    assert.match(original.text, /登记次数：2/)
    assert.equal(original.pages.length, 2)
    const [navigated, nextPage] = await runBrowserTurn('继续访问 ' + url + '/next', [
      () => ({ action: 'newTab', url: url + '/next' }), () => ({ action: 'snapshot' })
    ])
    assert.equal(navigated.pageId, completedPage.pageId)
    assert.equal(navigated.pages.find(page => page.pageId === navigated.pageId).url, url + '/next')
    assert.equal(nextPage.pageId, completedPage.pageId)
    assert.equal(nextPage.pages.length, 2)
    assert.deepEqual(approvals, ['Browser'])
  }
  if (connection) {
    await runtime.shutdownTracing()
    const receipt = traceReceipts.find(r => r.turnId === turn.turnId)
    assert.ok(receipt?.sent, 'browser prompt trace was not sent')
    const run = connection.budget.summary()
    const deadline = Date.now()+40000
    let spans = []
    while (Date.now() < deadline) {
      spans = await fetchObservations(connection.config, {traceId:receipt.traceId})
      if (spans.some(s => s.name === 'agent.run' && s.metadata?.outcome) &&
        spans.filter(s => s.name === 'model.request').length === run.requestsUsed &&
        spans.filter(s => s.name === 'tool.Browser').length === promptActions.length) break
      await delay(500)
    }
    const roots = spans.filter(s => s.name === 'agent.run')
    assert.equal(roots.length, 1)
    assert.equal(roots[0].metadata?.outcome, 'success')
    assert.equal(spans.filter(s => s.name === 'model.request').length,run.requestsUsed)
    const tools = spans.filter(s => s.name === 'tool.Browser')
    assert.equal(tools.length,promptActions.length)
    assert.ok(spans.every(s=>s.sessionId === runtime.session.id && s.level !== 'ERROR'))
    assert.ok(tools.every(s => s.parentObservationId === roots[0].id && s.metadata?.outcome === 'success'))
    t.diagnostic(JSON.stringify({traceId:receipt.traceId, sessionId:runtime.session.id, model:process.env.BUDINGX_MODEL,
      requests:run.requestsUsed,tokens:run.tokens,actions:promptActions,serverCount:count,browserTaskApprovals:0,
      ordinaryTurnApprovals:approvals.length}))
  }
}

test('natural /browser prompt drives Chromium from the TUI, then returns to ordinary approvals',
  {skip:!enabled, timeout:60000}, t => exercise(t,false))

test('live model fulfills a /browser prompt using the isolated local page and Langfuse',
  {skip:!enabled || process.env.BUDINGX_BROWSER_PROMPT_LIVE !== '1', timeout:180000}, t => exercise(t,true))
