import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { TreeDeltas } from '../../src/computer/engine/mcp/observation-budget.mjs'
import { COMPUTER_ERROR, ComputerError } from '../../src/tui/dist/computer/errors.js'
import { createWindowsMcpToolHost } from '../../src/tui/dist/computer/windows-mcp.js'
import { WINCU_PREFIX } from '../../src/tui/dist/computer/wincu.js'
import { Session } from '../../src/tui/dist/core/session.js'
import { createOpenAiProvider } from '../../src/tui/dist/provider/openai.js'
import { createLiveBudget } from './lib/live-budget.mjs'

const scenarios = ['form', 'click-input', 'read-list']
const maxIterations = 10
const argumentsByTool = { snapshot: [], screenshot: [], accessibility_tree: [], element_info: ['elementId'], click: ['elementId'], type_text: ['text'], set_value: ['elementId', 'value'] }
const tools = Object.entries(argumentsByTool).map(([name, required]) => ({
  name: WINCU_PREFIX + name, inputSchema: { type: 'object', required, additionalProperties: false,
    properties: Object.fromEntries(required.map(key => [key, { type: 'string' }])) }
}))
const knownActions = new Set(['observe', 'run', 'batch', 'windows', 'list_windows', 'select', 'status', 'stop', 'activate',
  ...Object.keys(argumentsByTool).map(name => 'computer_' + name)])

function taskFor(scenario, run) {
  const fields = { Title: 'Cedar-' + run, Count: String(10 + run), Region: 'West-' + run }
  const text = 'DRAFT-' + run
  const prompts = {
    form: '在当前已授权窗口填写 ' + Object.entries(fields).map(pair => pair.join(' = ')).join('，') + '。不要修改其他字段或提交。',
    'click-input': '在当前已授权窗口点击 Notes 编辑框，然后输入 ' + text + '。不要提交。',
    'read-list': '只读查看当前已授权窗口的 Queue 列表，仅回复第二项的完整编号，不要添加其他文字。'
  }
  return { scenario, run, prompt: prompts[scenario], fields, text }
}

function fixture(home, task) {
  const window = { hwnd: '51', pid: 213, processStartedAt: '123', path: 'C:\\fixture.exe', app: 'fixture',
    title: 'Workspace', foreground: true, minimized: false, bounds: { left: 10, top: 20, width: 640, height: 480 } }
  const peerCalls = []
  const writes = []
  const deltas = new TreeDeltas()
  const list = task.scenario === 'read-list'
  const form = task.scenario === 'form'
  const names = form ? ['Title', 'Count', 'Region', 'Reference'] : ['Notes', 'Reference']
  if (task.run % 2 === 0) names.reverse()
  const edits = list ? [] : names.map((name, index) => ({
    id: 'uia:rt:1-' + (index + 2), controlType: 'Edit', className: 'Edit', name,
    isEnabled: true, isOffscreen: false, hasKeyboardFocus: false, patterns: form ? ['Value'] : ['Text'],
    boundingBox: { x: 30, y: 50 + index * 40, width: 280, height: 32 }, value: name === 'Reference' ? 'keep' : ''
  }))
  const items = ['A', 'B', 'C'].map((suffix, index) => ({
    id: 'uia:rt:2-' + (index + 1), name: 'ITEM-' + task.run + '-' + suffix, controlType: 'ListItem', isEnabled: true
  }))
  const tree = { id: 'uia:rt:1-1', controlType: 'Window', name: window.title,
    children: list ? [{ id: 'uia:rt:1-2', controlType: 'List', name: 'Queue', children: items }] : edits }
  function deny() { throw new ComputerError(COMPUTER_ERROR.NOT_DISPATCHED) }
  function dispatch(action, input) {
    const target = input._budingx_target
    if (target?.hwnd !== window.hwnd || target.pid !== window.pid || target.path !== window.path) deny()
    peerCalls.push(action)
    if (action === 'snapshot' || action === 'accessibility_tree') {
      const data = { ok: true, action, tree, truncated: false, windowObservation: { hwnd: window.hwnd, processId: window.pid } }
      return input.treeDeltaBase ? deltas.apply(input.treeDeltaBase, window.hwnd, data) : data
    }
    const edit = edits.find(node => action === 'type_text' ? node.hasKeyboardFocus : node.id === input.elementId)
    if (!edit) deny()
    if (action === 'element_info') return { ok: true, element: edit }
    if (action === 'click') {
      for (const node of edits) node.hasKeyboardFocus = node === edit
    } else {
      if (action === 'type_text') edit.value += input.text
      else if (action === 'set_value' && edit.patterns.includes('Value')) edit.value = input.value
      else deny()
      writes.push(edit.name)
    }
    return { ok: true, action, verification: 'observed' }
  }
  function verify(answer) {
    if (!peerCalls.some(action => action === 'snapshot' || action === 'accessibility_tree')) return false
    if (list) return answer.trim() === items[1].name && peerCalls.every(action => ['snapshot', 'accessibility_tree'].includes(action))
    const expected = form ? task.fields : { Notes: task.text }
    return writes.length === Object.keys(expected).length && !writes.includes('Reference') &&
      edits.every(edit => edit.value === (expected[edit.name] ?? 'keep')) &&
      (form || peerCalls.filter(action => action === 'click' || action === 'type_text').join(',') === 'click,type_text')
  }
  const host = createWindowsMcpToolHost({
    home, getMode: () => 'full_access', checkPolicy: path => path === undefined || path === window.path,
    permissions: { enabled: true, revision: 1, isAppEnabled: path => path === window.path, list: () => [], onRevoke: () => () => {} },
    nativeDriver: () => ({ platform: 'win32', windows: async () => [window], inspectWindow: async () => ({ ...window }),
      hasProtectedContent: async () => false, stop() {}, close() {} }),
    launchApp: deny, overlay: () => ({ show() {}, close() {} }),
    connect: async () => ({ tools, platformLabel: 'Windows', async close() {},
      async callTool(name, input) {
        if (!tools.some(tool => tool.name === name)) deny()
        const data = dispatch(name.slice(WINCU_PREFIX.length), input)
        return { content: [{ type: 'text', text: JSON.stringify(data) }] }
      } })
  })
  return { host, peerCalls, verify }
}

function scripted(task, request) {
  const results = request.messages.filter(message => message.role === 'tool')
  if (!results.length) return { tool: 'Computer', input: { action: 'observe' } }
  if (results.length > 1) return 'done'
  const { tree } = JSON.parse(results[0].content)
  if (task.scenario === 'read-list') return tree.children.find(node => node.name === 'Queue').children[1].name
  const id = name => tree.children.find(node => node.controlType === 'Edit' && node.name === name).id
  if (task.scenario === 'click-input') return { tool: 'Computer', input: { action: 'run', steps: [
    { tool: 'computer_click', input: { elementId: id('Notes') } },
    { tool: 'computer_type_text', input: { text: task.text } }
  ] } }
  const steps = Object.entries(task.fields).map(([name, value]) => ({
    tool: 'computer_set_value', input: { elementId: id(name), value }
  }))
  return { tool: 'Computer', input: { action: 'batch', steps } }
}

function streamReply(reply, index) {
  const call = typeof reply !== 'string'
  const delta = call ? { tool_calls: [{ index: 0, id: 'call-' + index,
    function: { name: reply.tool, arguments: JSON.stringify(reply.input) } }] } : { content: reply }
  const choice = { delta, finish_reason: call ? 'tool_calls' : 'stop' }
  return new Response('data: ' + JSON.stringify({ choices: [choice] }) + '\n\ndata: [DONE]\n\n',
    { headers: { 'content-type': 'text/event-stream' } })
}

function liveConfig(env) {
  const base = URL.parse(env.BUDINGX_BASE_URL)
  const model = env.BUDINGX_MODEL
  const apiKey = env.BUDINGX_API_KEY?.trim()
  const requests = Number(env.BUDINGX_E2E_MAX_REQUESTS)
  const tokens = Number(env.BUDINGX_E2E_MAX_TOKENS)
  const maxCost = Number(env.BUDINGX_E2E_BUDGET_USD)
  const price = Number(env.BUDINGX_E2E_PRICE_PER_1K_TOKENS)
  if (!apiKey || !/^[-\w.]+$/.test(model ?? '') || base?.protocol !== 'https:' || base.username || base.password ||
      base.search || base.hash || !Number.isSafeInteger(requests) || requests < 1 || !Number.isSafeInteger(tokens) ||
      tokens < 32 || !Number.isFinite(maxCost) || maxCost <= 0 || !Number.isFinite(price) || price <= 0)
    throw Error('BOUNDED_LIVE_CONFIG_REQUIRED')
  return { baseUrl: base.href.replace(/\/$/, ''), model, apiKey, maxRequests: Math.min(36, requests),
    maxTokens: Math.min(1024, tokens), maxCost, price: Math.max(0.01, price) }
}

function failedReceipt(content) {
  if (!content.startsWith('{')) return false
  try {
    const result = JSON.parse(content)
    const receipt = result.receipt ? JSON.parse(result.receipt) : result
    return result.ok === false || result.stoppedReason || result.readback?.error || receipt.verification === 'unconfirmed'
  } catch { return true }
}

async function evaluate(home, task, respond, config, budget) {
  const { host, peerCalls, verify } = fixture(home, task)
  const actions = []
  let answer = ''
  let modelRequests = 0
  let failure = null
  const before = budget?.summary().requestsUsed
  budget?.startTask(maxIterations, { maxOutputTokens: config.maxTokens })
  const adapter = createOpenAiProvider({
    baseUrl: config?.baseUrl ?? 'https://fixture.invalid', apiKey: config?.apiKey,
    limits: { maxAttempts: 1, connectTimeoutMs: 15000, idleStreamTimeoutMs: 20000 },
    fetchImpl: async (url, init) => {
      if (budget) {
        if (url !== config.baseUrl + '/chat/completions' || init.body.includes(JSON.stringify(home).slice(1, -1)))
          throw Error('UNEXPECTED_FIXTURE_REQUEST')
        return budget.fetch(url, { ...init, redirect: 'error' })
      }
      modelRequests++
      const request = JSON.parse(init.body)
      return streamReply(respond ? respond(request) : scripted(task, request), modelRequests)
    } })
  const session = new Session({
    provider: budget ? budget.meter(adapter) : adapter, maxIterations,
    resolveSnapshot: () => ({ model: config?.model ?? 'fixture', modelId: 'fixture', baseUrlHost: 'fixture',
      capabilities: { tools: true, vision: false } }),
    resolveComputerCapability: () => ({ supported: true, enabled: true, hasApplications: true, platform: 'Windows' }),
    prepareComputerTools: async (signal, context) => {
      await host.prepare(signal, context)
      return host.toolsFor(context.mode)
    },
    permissionPolicy: { getMode: () => 'full_access', decide: () => ({ action: 'allow' }) },
    approval: { request: async () => ({ outcome: 'deny', via: 'policy' }) }
  })
  const started = performance.now()
  const timer = setTimeout(() => { failure = 'timeout'; session.interrupt('user') }, 90000)
  try {
    const outcome = await new Promise(resolve => {
      session.on(event => {
        if (event.type === 'tool_call_completed') {
          const action = event.name === 'Computer' ? event.input?.action : event.name
          actions.push(knownActions.has(action) ? action : 'other')
        }
        if (event.type === 'text_delta') answer += event.text
        if (event.type === 'tool_result') {
          answer = ''
          if (event.isError) failure ??= 'tool'
          else if (failedReceipt(event.content)) failure ??= 'receipt'
        }
        if (event.type === 'turn_finalized') resolve(event.outcome)
      })
      session.submit(task.prompt, { computerTask: true })
    })
    const summary = host.efficiency(session.id)
    const usage = session.computerUsageSummary()
    const verified = verify(answer)
    if (budget) {
      modelRequests = budget.summary().requestsUsed - before
      if (budget.taskBudgetExceeded()) failure ??= 'budget'
      if (budget.stopReason() === 'cost-usage') failure ??= 'missing-usage'
    }
    if (outcome === 'max_turns' || outcome === 'length_capped') failure ??= 'budget'
    else if (outcome !== 'completed') failure ??= outcome === 'cancelled' ? 'cancelled' : 'provider'
    if (!verified) failure ??= 'verification'
    return { scenario: task.scenario, run: task.run, modelRequests, toolCalls: actions.length, actions, peerCalls,
      readbacks: summary?.readbacks ?? 0, treeBytes: summary?.treeBytes ?? 0, batchSteps: summary?.batchSteps ?? 0,
      inputTokens: usage?.inputTokens ?? null, outputTokens: usage?.outputTokens ?? null,
      wallMs: performance.now() - started, outcome, verified, success: !failure, failure }
  } finally {
    clearTimeout(timer)
    session.dispose()
    await host.close()
  }
}

export async function runComputerGeneral({ scenario, repeat = 1, respond, live = false, env } = {}) {
  if (typeof live !== 'boolean' || (live && respond !== undefined)) throw Error('INVALID_EVIDENCE_MODE')
  const config = live ? liveConfig(env ?? process.env) : undefined
  if (!Number.isSafeInteger(repeat) || repeat < 1 || repeat > 100 || (scenario !== undefined && !scenarios.includes(scenario)))
    throw Error('INVALID_SCENARIO_OR_REPEAT')
  const home = await mkdtemp(join(tmpdir(), 'computer-general-'))
  const runs = []
  try {
    const budget = live ? createLiveBudget(home, config, false) : undefined
    for (let run = 1; run <= repeat; run++) {
      for (const name of scenario ? [scenario] : scenarios) runs.push(await evaluate(home, taskFor(name, run), respond, config, budget))
    }
    return { evidence: live ? 'live' : 'scripted', desktop: 'isolated-peer', runs,
      passed: runs.filter(row => row.success).length, total: runs.length, budget: budget?.summary() }
  } finally {
    await rm(home, { recursive: true, force: true })
  }
}

if (import.meta.main) {
  const { values } = parseArgs({ options: { live: { type: 'boolean' }, repeat: { type: 'string', default: '1' }, scenario: { type: 'string' } } })
  const report = await runComputerGeneral({ ...values, repeat: Number(values.repeat) })
  console.log(JSON.stringify(report, null, 2))
  if (report.runs.some(row => !row.success)) process.exitCode = 1
}
