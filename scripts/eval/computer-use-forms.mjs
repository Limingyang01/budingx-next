#!/usr/bin/env node
import assert from 'node:assert/strict'
import { execFile, spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { isDeepStrictEqual, promisify } from 'node:util'
import { createComputerToolHost } from '../../src/tui/dist/computer/tools.js'
import { defaultComputerConfig, saveComputerConfig } from '../../src/tui/dist/computer/config.js'
import { COMPUTER_ERROR, ComputerError } from '../../src/tui/dist/computer/errors.js'
import { WindowsComputerDriver } from '../../src/tui/dist/computer/windows-driver.js'
import { Session } from '../../src/tui/dist/core/session.js'
import { createOpenAiProvider } from '../../src/tui/dist/provider/openai.js'
import { createLiveBudget } from './lib/live-budget.mjs'

const source = fileURLToPath(new URL('../../src/computer/test/fixtures/model-form-window.cs', import.meta.url))
const title = 'SP013 Synthetic Form'
const names = ['Record name', 'Item count', 'Delivery note']
const tasks = [
  { id: 'S19', path: '/entry', button: 'Submit entry', before: ['', '', ''],
    after: ['Cedar Parcel', '14', 'Dock west'], edits: names },
  { id: 'S20', path: '/revision', button: 'Save revision', before: ['Moss Ledger', '27', 'Morning slot'],
    after: ['Moss Ledger', '27', 'Evening slot'], edits: ['Delivery note'] }
]
const denied = () => new ComputerError(COMPUTER_ERROR.TARGET_DENIED)
const option = name => process.argv.find(arg => arg.startsWith('--' + name + '='))?.slice(name.length + 3)

async function compile(root) {
  const system = process.env.SystemRoot
  const env = { SystemRoot: system, WINDIR: system, PATH: process.env.PATH, TEMP: root, TMP: root }
  const executable = join(root, 'sp013-form-fixture.exe')
  await promisify(execFile)(join(system, 'Microsoft.NET', 'Framework', 'v4.0.30319', 'csc.exe'), [
    '/nologo', '/target:winexe', '/reference:System.Windows.Forms.dll', '/reference:System.Drawing.dll',
    '/reference:System.Web.Extensions.dll', '/out:' + executable, source
  ], { windowsHide: true, env, timeout: 15000 })
  return { executable, env }
}

async function receiver() {
  const capability = randomUUID()
  const records = new Map(tasks.map(task => [task.path, []]))
  const server = createServer({ requestTimeout: 5000 }, async (request, response) => {
    const entries = records.get(request.url)
    if (request.method !== 'POST' || !entries || request.headers['x-fixture-capability'] !== capability) {
      response.writeHead(404).end()
      return
    }
    try {
      const chunks = []
      let length = 0
      for await (const chunk of request) {
        length += chunk.length
        if (length > 1024) throw Error('RECEIPT_TOO_LARGE')
        chunks.push(chunk)
      }
      const values = JSON.parse(Buffer.concat(chunks).toString('utf8'))
      if (!Array.isArray(values) || values.length !== names.length || values.some(value => typeof value !== 'string'))
        throw Error('INVALID_FORM_RECEIPT')
      entries.push(values)
      response.writeHead(204).end()
    } catch {
      entries.push(null)
      response.writeHead(400).end()
    }
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const base = 'http://127.0.0.1:' + server.address().port + '/'
  return { base, capability, records, close: () => new Promise(resolve => server.close(resolve)) }
}

async function waitForFile(root, file, child, timeout) {
  const end = performance.now() + timeout
  while (child.exitCode === null && performance.now() < end) {
    try {
      const handle = (await readFile(join(root, file), 'utf8')).trim()
      if (/^\d+$/.test(handle)) return handle
    } catch (error) {
      if (error.code !== 'ENOENT') throw error
    }
    await delay(75)
  }
  throw Error(file.endsWith('focused.txt') ? 'FIXTURE_FOCUS_TIMEOUT' : 'FIXTURE_READY_FAILED')
}

function isWithin(outer, inner) {
  return inner.width > 0 && inner.height > 0 && inner.left >= outer.left && inner.top >= outer.top &&
    inner.left + inner.width <= outer.left + outer.width && inner.top + inner.height <= outer.top + outer.height
}

function isSubmitControl(task, field) {
  return field.controlType.toLowerCase() === 'text' && task.button === field.name &&
    !field.patterns?.some(pattern => /^(invoke|selectionitem|toggle)$/i.test(pattern))
}

async function submissionEvents(root, task) {
  try {
    return (await readFile(join(root, task.path.slice(1) + '-submit-events.txt'), 'utf8')).trim().split(/\r?\n/).filter(Boolean)
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
    return []
  }
}

async function awaitSubmission(root, task) {
  const deadline = performance.now() + 4500
  while (performance.now() < deadline) {
    const events = await submissionEvents(root, task)
    if (events.includes('post-accepted')) return
    if (events.includes('blocked-focus')) throw new ComputerError(COMPUTER_ERROR.FOCUS_CHANGED)
    if (events.some(event => event.startsWith('post-'))) throw new ComputerError(COMPUTER_ERROR.ACTION_TIMEOUT)
    await delay(50)
  }
  throw new ComputerError(COMPUTER_ERROR.ACTION_TIMEOUT)
}

function inspectOperation(task, snapshot, operation) {
  if (!snapshot || !operation.at || Object.keys(operation.at).length !== 2 ||
    operation.at.generation !== snapshot.generation || typeof operation.at.label !== 'string') throw denied()
  const hits = snapshot.elements.filter(element => element.label === operation.at.label)
  const field = hits[0]
  if (hits.length !== 1 || !field.isEnabled || field.isPassword ||
    !isWithin(snapshot.window.bounds, field.bounds)) throw denied()
  const edit = field.controlType.toLowerCase() === 'edit' && task.edits.includes(field.name)
  const commit = isSubmitControl(task, field)
  if (operation.kind === 'type' && edit && operation.submit === undefined && operation.text === task.after[names.indexOf(field.name)])
    return { operation: 'type', control: field.name }
  if (operation.kind === 'click' && operation.button === 'left' && operation.count === 1 && (edit || commit))
    return { operation: 'click', control: field.name }
  throw denied()
}

function scopedDriver(native, task, fixture, actions, readActiveField = async () => undefined, waitForSubmission = async () => {}) {
  const matches = window => window?.pid === fixture.pid && window?.hwnd === fixture.hwnd &&
    window.path?.toLowerCase() === fixture.executable.toLowerCase() && window.title === title
  let latest
  const windows = async () => (await native.windows()).filter(matches)
  async function foreground(window) {
    if (!matches(window)) throw denied()
    const [live] = await windows()
    if (!live?.foreground || live.processStartedAt !== window.processStartedAt)
      throw new ComputerError(COMPUTER_ERROR.FOCUS_CHANGED)
  }
  return {
    windows,
    async snapshot(window, maxNodes) {
      await foreground(window)
      const snapshot = await native.snapshot(window, maxNodes)
      if (!matches(snapshot.window) || !snapshot.window.foreground) throw denied()
      const active = await readActiveField()
      const elements = snapshot.elements.filter(field =>
        (field.controlType.toLowerCase() === 'edit' && names.includes(field.name)) ||
        isSubmitControl(task, field) ||
        (actions.some(action => action.control === task.button) &&
          field.controlType.toLowerCase() === 'text' && field.name === 'Record saved'))
        .map(field => ({ ...field, focused: active === field.name }))
      latest = { ...snapshot, elements }
      return latest
    },
    async perform(window, operation) {
      await foreground(window)
      const action = inspectOperation(task, latest, operation)
      if (actions.some(item => item.control === task.button)) throw denied()
      await native.perform(window, operation)
      actions.push(action)
      if (action.control === task.button) await waitForSubmission()
    },
    stop: () => native.stop(),
    close: () => native.close()
  }
}

function boundedTool(tool, hwnd) {
  const fields = { windows: ['action'], snapshot: ['action', 'window'],
    click: ['action', 'window', 'label', 'generation'], type: ['action', 'window', 'label', 'generation', 'text'] }
  function parse(input) {
    const allowed = input && Object.hasOwn(fields, input.action) && fields[input.action]
    if (!allowed || Array.isArray(input) || Object.keys(input).some(key => !allowed.includes(key)) ||
        (input.window !== undefined && input.window !== hwnd)) throw denied()
    if (['click', 'type'].includes(input.action) &&
        (typeof input.label !== 'string' || !Number.isSafeInteger(input.generation))) throw denied()
    if (input.action === 'type' && typeof input.text !== 'string') throw denied()
    return input.action === 'windows' ? input : { ...input, window: hwnd }
  }
  return {
    ...tool,
    summary: 'Operate the one synthetic form. Discover it with windows, then snapshot. Click edit controls to focus them. Use the current label and generation for click and type. A grant-only response requires the same call again.',
    parameters: { type: 'object', additionalProperties: false, required: ['action'], properties: {
      action: { type: 'string', enum: Object.keys(fields) },
      window: { type: 'string' }, label: { type: 'string' }, generation: { type: 'integer' }, text: { type: 'string' }
    } },
    preflight(raw, owner) {
      try { return tool.preflight(parse(raw), owner) } catch { return COMPUTER_ERROR.TARGET_DENIED }
    },
    target: raw => tool.target(parse(raw)),
    mandatoryApproval: (raw, owner) => tool.mandatoryApproval(parse(raw), owner),
    prepareApproval: (raw, owner) => tool.prepareApproval(parse(raw), owner),
    execute: (raw, ctx) => tool.execute(parse(raw), ctx)
  }
}

function verify(task, records, actions, before, submitEvents = [], submitApproved = false) {
  return {
    submissionCount: records.length,
    initialValuesMatched: isDeepStrictEqual(before, task.before),
    recordedValuesMatched: records.length === 1 && isDeepStrictEqual(records[0], task.after),
    submissionEvidenceMatched: submitApproved && isDeepStrictEqual(submitEvents, ['mouse-click', 'post-accepted']),
    untouchedFieldsMatched: records.length === 1 && task.before.every((value, index) =>
      task.edits.includes(names[index]) || records[0]?.[index] === value),
    inputEvidenceMatched: task.edits.every(control => actions.some(action =>
      action.operation === 'type' && action.control === control)) &&
      actions.filter(action => action.control === task.button).length === 1
  }
}

function reportRequest(request, checks) {
  if (checks.submissionCount !== 1 || !checks.recordedValuesMatched ||
      !checks.untouchedFieldsMatched || !checks.inputEvidenceMatched || !checks.submissionEvidenceMatched) {
    return request
  }
  return {
    ...request,
    tools: undefined,
    messages: [...request.messages, { role: 'user',
      content: 'The independent local test service accepted exactly one submission with the expected values. Report completion now.' }]
  }
}

async function runTask({ root, fixture, task, service, budget, adapter, config }) {
  const native = new WindowsComputerDriver()
  const actions = []
  const driver = scopedDriver(native, task, fixture, actions, async () => {
    try {
      return (await readFile(join(root, 'active-field.txt'), 'utf8')).trim()
    } catch (error) {
      if (error.code !== 'ENOENT') throw error
      return undefined
    }
  }, () => awaitSubmission(root, task))
  const started = performance.now()
  let session
  let timer
  let unsubscribe
  let stopReason
  const approvals = []
  const toolErrors = []
  const recentFocusFailures = []
  const beforeRequests = budget.summary().requestsUsed
  const statusOffset = config.statuses.length
  const host = createComputerToolHost({ home: root, getMode: () => 'full_access',
    authorization: 'task',
    checkPolicy: path => !path || path.toLowerCase() === fixture.executable.toLowerCase(),
    driver: () => driver, onStop: (_owner, reason) => {
      stopReason = reason ?? 'stop-or-overlay-closed'
      session?.interrupt('user')
    } })
  try {
    await host.permissions.setEnabled(true)
    const [window] = await driver.windows()
    if (!window?.foreground) throw Error('FIXTURE_FOCUS_LOST')
    const initial = await driver.snapshot(window)
    const before = names.map(name => initial.elements.find(field => field.name === name)?.value ?? '')
    if (!isDeepStrictEqual(before, task.before)) throw Error('FIXTURE_INITIAL_VALUES')
    if (initial.elements.length !== 4) throw Error('FIXTURE_CONTROL_INVENTORY')
    budget.startTask(Math.min(18, config.maxRequests - beforeRequests), { maxOutputTokens: config.maxTokens })
    const provider = budget.meter(adapter)
    session = new Session({
      provider: {
        async *stream(request) {
          if (!actions.some(action => action.control === task.button)) {
            yield* provider.stream(request)
            return
          }
          const submitEvents = await submissionEvents(root, task)
          const submitApproved = approvals.filter(kind => kind === '确认此单次操作 click').length === 1
          const checks = verify(task, service.records.get(task.path), actions, before, submitEvents, submitApproved)
          yield* provider.stream(reportRequest(request, checks))
        }
      },
      resolveReasoningEffort: () => 'low',
      resolveSnapshot: () => ({ model: config.model, modelId: 'sp013-live-form-fixture', baseUrlHost: 'configured',
        capabilities: { tools: true, vision: false } }),
      maxIterations: 18,
      tools: [boundedTool(host.tool, fixture.hwnd)],
      permissionPolicy: { getMode: () => 'full_access', decide: () => ({ action: 'allow', reason: 'isolated synthetic form' }) },
      approval: { async request(request) {
        const [kind, , path, control] = request.preview ?? []
        const allowed = request.name === 'Computer' && path?.toLowerCase() === fixture.executable.toLowerCase() &&
          (kind === '允许本次任务观察该窗口' || kind === '允许本次任务输入该窗口' ||
            (kind === '确认此单次操作 click' && control === task.button && service.records.get(task.path).length === 0))
        approvals.push(allowed ? kind : 'denied')
        return { outcome: allowed ? 'allow' : 'deny', via: 'user' }
      } }
    })
    const result = await new Promise(resolve => {
      unsubscribe = session.on(event => {
        if (event.type === 'tool_result' && event.isError) {
          toolErrors.push(event.errorCode)
          if (event.errorCode === COMPUTER_ERROR.FOCUS_CHANGED) {
            recentFocusFailures.push(event.content?.includes('请先切到已授权的目标窗口') ? 'foreground-preflight' : 'native-focus-guard')
          }
        }
        if (event.type === 'turn_finalized') resolve(event)
      })
      timer = setTimeout(() => session.interrupt('user'), 145_000)
      const changes = task.edits.map(name => name + ' = ' + task.after[names.indexOf(name)]).join(', ')
      session.submit('Use only the Computer tool to complete the synthetic local form. ' +
        'First call windows and snapshot. Change ' + changes + '. Leave every other field unchanged. ' +
        'For a requested Edit with focused=true, call type now using its label and generation. ' +
        'Click an Edit only when it is not focused. After a successful click, type the entire replacement in that control; do not click it again. ' +
        'Use the label and generation from the snapshot. A reply saying only that access was granted means retry that call once. ' +
        'After entering the requested values, click the Text control named ' + task.button + ' exactly once and finish. ' +
        'Make one tool call at a time. Stop if the window loses focus.', { computerTask: true })
    })
    const statuses = config.statuses.slice(statusOffset)
    const httpCount = budget.summary().requestsUsed - beforeRequests
    const submitEvents = await submissionEvents(root, task)
    const submitApproved = approvals.filter(kind => kind === '确认此单次操作 click').length === 1
    const checks = verify(task, service.records.get(task.path), actions, before, submitEvents, submitApproved)
    const budgetDenied = budget.taskBudgetExceeded()
    const passed = result.outcome === 'completed' && !budgetDenied && httpCount > 0 && statuses.length === httpCount &&
      statuses.every(code => code === 200) && checks.submissionCount === 1 && checks.initialValuesMatched &&
      checks.recordedValuesMatched && checks.untouchedFieldsMatched && checks.inputEvidenceMatched && checks.submissionEvidenceMatched
    return { task: task.id, passed, checks, records: service.records.get(task.path), outcome: result.outcome,
      errorCode: result.error?.code, requests: httpCount, statuses, elapsedMs: Math.round(performance.now() - started),
      approvals, actions, submitEvents, toolErrors, recentFocusFailures, budgetDenied, stopReason }
  } finally {
    clearTimeout(timer)
    unsubscribe?.()
    session?.dispose()
    budget.settleCancelledRequest()
    try { await host.close() } finally { await native.close() }
  }
}

function configuration() {
  const { BUDINGX_API_KEY: apiKey, BUDINGX_MODEL: model, BUDINGX_BASE_URL: endpoint } = process.env
  const base = new URL(endpoint)
  const priorRequests = Number(option('prior-requests') ?? 0)
  const priorCost = Number(option('prior-estimated-usd') ?? 0)
  const maxRequests = Math.min(36, Number(process.env.BUDINGX_E2E_MAX_REQUESTS) - priorRequests)
  const maxTokens = Math.min(256, Number(process.env.BUDINGX_E2E_MAX_TOKENS))
  const maxCost = Number(process.env.BUDINGX_E2E_BUDGET_USD) - priorCost
  const price = Math.max(0.01, Number(process.env.BUDINGX_E2E_PRICE_PER_1K_TOKENS || 0))
  assert(apiKey && /^[-\w.]+$/.test(model ?? '') && base.protocol === 'https:' &&
    !base.username && !base.password && !base.search && !base.hash &&
    Number.isSafeInteger(priorRequests) && priorRequests >= 0 && Number.isFinite(priorCost) && priorCost >= 0 &&
    Number.isSafeInteger(maxRequests) && maxRequests >= 18 &&
    Number.isSafeInteger(maxTokens) && maxTokens >= 32 &&
    Number.isFinite(maxCost) && maxCost > 0 && Number.isFinite(price), 'BOUNDED_LIVE_CONFIG_REQUIRED')
  return { apiKey, model, base, maxRequests, maxTokens, maxCost, price, statuses: [] }
}

async function selfTest(service, root, executable, env) {
  const [entry, task] = tasks
  const window = { bounds: { left: 0, top: 0, width: 100, height: 100 } }
  const field = { label: 'A', controlType: 'Edit', name: 'Delivery note', bounds: { ...window.bounds }, isEnabled: true }
  const snapshot = { generation: 1, window, elements: [field] }
  const type = { kind: 'type', text: 'Evening slot', at: { label: 'A', generation: 1 } }
  const rejection = { code: COMPUTER_ERROR.TARGET_DENIED }
  assert.equal(inspectOperation(task, snapshot, type).control, 'Delivery note')
  assert.throws(() => inspectOperation(task, snapshot, { ...type, text: 'arbitrary value' }), rejection)
  assert.throws(() => inspectOperation(task, snapshot, { ...type, at: { label: 'A', generation: 2 } }), rejection)
  assert.throws(() => inspectOperation(task, snapshot, { ...type, kind: 'click', button: 'left', count: 2 }), rejection)
  assert.throws(() => inspectOperation(task, snapshot, { kind: 'click', at: { x: 1, y: 2 } }), rejection)
  assert.throws(() => inspectOperation(task, { ...snapshot, elements: [{ ...field, name: 'Item count' }] }, type), rejection)
  assert.throws(() => inspectOperation(task, { ...snapshot, elements: [{ ...field, bounds: { ...field.bounds, left: 10 } }] }, type), rejection)
  const submit = { ...field, controlType: 'Text', name: task.button, patterns: [] }
  const click = { kind: 'click', at: type.at, button: 'left', count: 1 }
  assert.equal(inspectOperation(task, { ...snapshot, elements: [submit] }, click).control, task.button)
  assert.throws(() => inspectOperation(task, { ...snapshot, elements: [{ ...submit, patterns: ['Invoke'] }] }, click), rejection)
  assert.throws(() => inspectOperation(task, { ...snapshot, elements: [{ ...submit, controlType: 'Button' }] }, click), rejection)
  const fixture = { pid: 1, hwnd: '2', executable: 'C:\\isolated\\fixture.exe' }
  const target = { pid: 1, hwnd: '2', path: fixture.executable, title, foreground: true }
  const otherTargets = [{ ...target, pid: 3 }, { ...target, hwnd: '4' }, { ...target, path: 'C:\\other.exe' }]
  const driver = scopedDriver({ windows: async () => [target, ...otherTargets] }, task, fixture, [])
  assert.deepEqual(await driver.windows(), [target])
  for (const other of otherTargets) await assert.rejects(driver.perform(other, type), rejection)
  const send = (patch = {}) => fetch(new URL(entry.path, service.base), { method: 'POST',
    headers: { 'X-Fixture-Capability': service.capability }, body: JSON.stringify(entry.after), ...patch })
  assert.equal((await send({ headers: {} })).status, 404)
  assert.equal(service.records.get(entry.path).length, 0)
  await promisify(execFile)(executable, [root, service.base, service.capability, '--self-test-post'], {
    windowsHide: true, env, timeout: 6000
  })
  assert.deepEqual(service.records.get(entry.path), [entry.after])
  assert.equal((await send()).status, 204)
  assert.equal(verify(entry, service.records.get(entry.path), [], entry.before).recordedValuesMatched, false)
  const checks = verify(task, [['Moss Ledger', '28', 'Evening slot']], [], task.before)
  assert.equal(checks.untouchedFieldsMatched, false)
  const revisionActions = [{ operation: 'type', control: 'Delivery note' }, { operation: 'click', control: task.button }]
  assert.equal(verify(task, [task.after], revisionActions, task.before).submissionEvidenceMatched, false)
  const confirmed = verify(task, [task.after], revisionActions, task.before, ['mouse-click', 'post-accepted'], true)
  assert.equal(confirmed.submissionEvidenceMatched, true)
  const request = { tools: [{ name: 'Computer' }], messages: [] }
  assert.equal(reportRequest(request, { ...confirmed, submissionCount: 0 }), request)
  assert.equal(reportRequest(request, { ...confirmed, submissionCount: 2 }), request)
  assert.equal(reportRequest(request, { ...confirmed, recordedValuesMatched: false }), request)
  const reporting = reportRequest(request, confirmed)
  assert.equal(reporting.tools, undefined)
  assert.match(reporting.messages[0].content, /accepted exactly one submission/)
  console.log(JSON.stringify({ probe: 'sp013-forms-self-test', passed: true }))
}

async function main() {
  const check = process.argv.includes('--self-test')
  const live = process.argv.includes('--live')
  if (process.platform !== 'win32' || check === live) throw Error('WINDOWS_FORMS_MODE_REQUIRED')
  const selected = option('task')
  assert(selected === undefined || tasks.some(task => task.id === selected), 'UNKNOWN_FORM_TASK')
  const config = live ? configuration() : undefined
  const root = await mkdtemp(join(tmpdir(), 'budingx-sp013-forms-'))
  let service
  let child
  let closed
  try {
    const { executable, env } = await compile(root)
    service = await receiver()
    if (check) return await selfTest(service, root, executable, env)
    const computerConfig = defaultComputerConfig()
    computerConfig.highImpactPatterns.push('Save revision')
    saveComputerConfig(computerConfig, {}, root)
    const budget = createLiveBudget(root, config, false)
    const adapter = createOpenAiProvider({ baseUrl: config.base.href.replace(/\/$/, ''), apiKey: config.apiKey,
      limits: { maxAttempts: 1, connectTimeoutMs: 15000, idleStreamTimeoutMs: 20000 },
      fetchImpl: async (url, init) => {
        assert.equal(new URL(url).origin, config.base.origin, 'ENDPOINT_CHANGED')
        for (const privateValue of [root, service.base, service.capability])
          assert(!init.body.includes(JSON.stringify(privateValue).slice(1, -1)), 'FIXTURE_PRIVATE_DATA_IN_REQUEST')
        const response = await budget.fetch(url, { ...init, redirect: 'error' })
        config.statuses.push(response.status)
        return response
      } })
    child = spawn(executable, [root, service.base, service.capability], { env, windowsHide: true, stdio: 'ignore' })
    closed = once(child, 'close')
    void closed.catch(() => undefined)
    const hwnd = await Promise.race([waitForFile(root, 'ready.txt', child, 10000),
      closed.then(() => { throw Error('FIXTURE_EARLY_EXIT') })])
    console.error('请在 180 秒内点击 SP013 Synthetic Form 的 Record name 输入框一次，然后保持此窗口在前台。')
    assert.equal(await waitForFile(root, 'focused.txt', child, 180000), hwnd)
    const fixture = { executable, pid: child.pid, hwnd }
    let allPassed = true
    for (const task of tasks.filter(task => !selected || selected === task.id)) {
      if (task.id === 'S20') {
        await writeFile(join(root, 'revision.txt'), '')
        assert.equal(await waitForFile(root, 'revision-ready.txt', child, 10000), hwnd)
        try {
          assert.equal(await waitForFile(root, 'revision-focused.txt', child, 5500), hwnd)
        } catch (error) {
          if (error.message !== 'FIXTURE_FOCUS_TIMEOUT') throw error
          console.error('S20 已加载。请在 180 秒内点击同一窗口的 Delivery note 输入框一次，然后保持窗口在前台。')
          assert.equal(await waitForFile(root, 'revision-focused.txt', child, 180000), hwnd)
        }
      }
      try {
        const result = await runTask({ root, fixture, task, service, budget, adapter, config })
        allPassed &&= result.passed
        console.log(JSON.stringify(result))
      } catch (error) {
        allPassed = false
        console.error(JSON.stringify({ task: task.id, passed: false, reason: errorTag(error) }))
      }
    }
    console.log(JSON.stringify({ probe: 'sp013-forms-v1', model: config.model, passed: allPassed, budget: budget.summary() }))
    if (!allPassed) process.exitCode = 1
  } finally {
    child?.kill()
    await closed?.catch(() => undefined)
    await service?.close()
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
  }
}

function errorTag(error) {
  if (error?.code === 'ERR_ASSERTION') return 'ASSERTION_FAILED'
  return /^[A-Z][A-Z_0-9]{1,60}$/.test(error?.code) ? error.code
    : /^[A-Z][A-Z_0-9]{1,60}$/.test(error?.message) ? error.message : 'SETUP_OR_RUNTIME'
}

main().catch(error => {
  console.error(JSON.stringify({ probe: 'sp013-forms-v1', passed: false, reason: errorTag(error) }))
  process.exitCode = 1
})
