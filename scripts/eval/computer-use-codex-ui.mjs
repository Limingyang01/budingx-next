import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { createLiveBudget } from './lib/live-budget.mjs'
import { createComputerToolHost } from '../../src/tui/dist/computer/tools.js'
import { COMPUTER_ERROR, ComputerError } from '../../src/tui/dist/computer/errors.js'
import { WindowsComputerDriver } from '../../src/tui/dist/computer/windows-driver.js'
import { Session } from '../../src/tui/dist/core/session.js'
import { createOpenAiProvider } from '../../src/tui/dist/provider/openai.js'

const enabled = process.platform === 'win32' && process.env.BUDINGX_COMPUTER_CODEX_LIVE === '1'
const probePath = fileURLToPath(new URL('./sp013-fixtures/codex-composer-probe.ps1', import.meta.url))
const permittedActions = ['windows', 'activate', 'snapshot', 'type', 'click']
const editorLabel = 'composer'
const sendLabel = 'send'
const BOOT_TIMEOUT = 10000

function greetingAllowed(text, nonce) {
  return typeof text === 'string' && !/[\p{Cc}\p{Cf}]/u.test(text) && new RegExp(
    '^(?:Hi|Hello|Hey)[!.] Please reply (?:only with|with only|with) PONG-' + nonce + '[.!]?$'
  ).test(text)
}

function toolSurface(tool, hwnd, nonce) {
  return {
    ...tool,
    summary: 'Use windows, activate the authorized window if needed, then snapshot. Click the empty composer if it is not focused, type the greeting and click verified Send once. Snapshot may show a posted receipt.',
    parameters: {
      type: 'object', additionalProperties: false, required: ['action'],
      properties: {
        action: { type: 'string', enum: permittedActions },
        window: { type: 'string' }, label: { type: 'string' }, generation: { type: 'integer' },
        text: { type: 'string' }
      }
    },
    preflight(input, owner) {
      const action = input?.action
      if (!permittedActions.includes(action) || Object.keys(input).some(
        key => !['action', 'window', 'label', 'generation', 'text'].includes(key)
      ) || (input.window !== undefined && input.window !== hwnd) ||
          (action === 'type' && (input.label !== editorLabel || !greetingAllowed(input.text, nonce))) ||
          (action === 'click' && ![editorLabel, sendLabel].includes(input.label))) return COMPUTER_ERROR.TARGET_DENIED
      return tool.preflight?.(input, owner)
    }
  }
}

function configuration() {
  const env = process.env
  const hwnd = env.BUDINGX_COMPUTER_CODEX_HWND
  const title = env.BUDINGX_COMPUTER_CODEX_TITLE?.trim()
  assert(/^\d{1,16}$/.test(hwnd ?? '') && Number(hwnd) > 0 &&
    title && title.length <= 256 && !/[\p{Cc}\p{Cf}]/u.test(title), 'EXACT_CODEX_WINDOW_AND_TITLE_REQUIRED')
  const control = resolve(env.BUDINGX_COMPUTER_CODEX_CONTROL ?? '.')
  assert(dirname(control).toLowerCase() === resolve(tmpdir()).toLowerCase() &&
    /^sp013-codex-live-[a-z0-9-]{6,60}$/i.test(basename(control)), 'UNIQUE_TEMP_CONTROL_DIR_REQUIRED')
  const priorRequests = Number(env.BUDINGX_COMPUTER_CODEX_PRIOR_REQUESTS)
  const priorCost = Number(env.BUDINGX_COMPUTER_CODEX_PRIOR_USD)
  const maxRequests = Math.min(10, Number(env.BUDINGX_E2E_MAX_REQUESTS) - priorRequests)
  const maxCost = Number(env.BUDINGX_E2E_BUDGET_USD) - priorCost
  const price = Math.max(0.01, Number(env.BUDINGX_E2E_PRICE_PER_1K_TOKENS || 0))
  const maxOutputTokens = Math.min(384, Number(env.BUDINGX_E2E_MAX_TOKENS))
  const base = URL.parse(env.BUDINGX_BASE_URL ?? '')
  const apiKey = env.BUDINGX_API_KEY
  const model = env.BUDINGX_MODEL
  assert(apiKey && /^[-\w.]+$/.test(model ?? '') && base?.protocol === 'https:' &&
    !base.username && !base.password && !base.search && !base.hash &&
    Number.isSafeInteger(priorRequests) && priorRequests >= 0 && Number.isFinite(priorCost) && priorCost >= 0 &&
    Number.isSafeInteger(maxRequests) && maxRequests >= 5 && Number.isFinite(maxCost) && maxCost > 0 &&
    Number.isFinite(price) && Number.isSafeInteger(maxOutputTokens) && maxOutputTokens >= 64, 'BOUNDED_LIVE_CONFIG_REQUIRED')
  // The adapter gets the credential in memory. Desktop fixture subprocesses do not inherit it.
  delete env.BUDINGX_API_KEY
  for (const name of ['BUDINGX_LANGFUSE_PUBLIC_KEY', 'BUDINGX_LANGFUSE_SECRET_KEY', 'BUDINGX_TAVILY_API_KEY']) delete env[name]
  return { hwnd, title, control, base, apiKey, model, maxRequests, maxCost, price, maxOutputTokens }
}

async function until(check, timeout, message) {
  const deadline = performance.now() + timeout
  do {
    const result = await check()
    if (result) return result
    await delay(100)
  } while (performance.now() < deadline)
  throw Error(message)
}

async function probe(target, title, expected = '') {
  const powershell = join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  let result
  try {
    const { stdout } = await promisify(execFile)(powershell, [
      '-NoProfile', '-NonInteractive', '-STA', '-ExecutionPolicy', 'Bypass', '-File', probePath,
      '-Handle', target.hwnd, '-Title', title, '-ExpectedProcessId', String(target.pid),
      '-ExpectedPath', target.path, '-ExpectedStartTicks', target.processStartedAt,
      ...(expected ? ['-Expected', expected] : [])
    ], { windowsHide: true, timeout: BOOT_TIMEOUT, maxBuffer: 8192 })
    result = JSON.parse(stdout)
  } catch {
    throw Error('SCOPED_CODEX_PROBE_FAILED')
  }
  assert(result.chatActive === true && Number.isInteger(result.postedCount),
    /^CHAT_DOCUMENT_\w+$/.test(result.error ?? '') ? result.error : 'AUTHORIZED_CHAT_NOT_READY')
  return result
}

function sameTarget(left, right) {
  return left.hwnd === right.hwnd && left.pid === right.pid && left.processStartedAt === right.processStartedAt &&
    left.path.toLowerCase() === right.path.toLowerCase()
}

function deny() { throw new ComputerError(COMPUTER_ERROR.TARGET_DENIED) }

function scopeDriver(native, pinned, title, nonce, state) {
  let observation
  let generation = 0
  async function windows() {
    const candidates = (await native.windows()).filter(window => sameTarget(window, pinned))
    return candidates.map(window => ({ ...window, title: 'Authorized Codex chat' }))
  }
  function requireTarget(target) {
    if (!sameTarget(target, pinned) || !target.foreground) deny()
  }
  function publicControl(label, name, controlType, bounds) {
    return { label, name, controlType, bounds, automationId: label, patterns: [], isEnabled: true, isPassword: false }
  }
  async function snapshot(window) {
    requireTarget(window.foreground ? window : (await windows()).find(row => row.hwnd === window.hwnd) ?? window)
    let current
    try {
      current = await probe(pinned, title, state.typedText)
    } catch (error) {
      state.probeFailure = error.message
      throw error
    }
    const elements = []
    if (current.composer?.focused || (current.composer?.clickable && current.composer.draftState === 'empty')) {
      elements.push({ ...publicControl(editorLabel, 'Message composer', 'Edit', current.composer.bounds), focused: current.composer.focused,
        value: current.composer.draftState === 'expected' ? 'Verified test greeting' : '' })
    }
    if (current.send && current.composer?.draftState === 'expected' && !state.sendAttempted)
      elements.push(publicControl(sendLabel, 'Send', 'Button', current.send.bounds))
    if (state.posted) elements.push(publicControl('receipt', 'Test greeting posted once', 'Text', window.bounds))
    observation = { window, generation: ++generation, elements }
    return observation
  }
  return {
    windows, snapshot,
    displays: () => native.displays(),
    screenshot: deny, launch: deny,
    stop: () => native.stop(),
    close: () => native.close(),
    async perform(target, action) {
      if (action.kind === 'activate') {
        if (!sameTarget(target, pinned) || state.activated) deny()
        state.activated = true
        try {
          return await native.perform(target, action)
        } catch (error) {
          state.activationFailure = error.code ?? 'ACTIVATION_FAILED'
          throw error
        }
      }
      requireTarget(target)
      const element = observation?.generation === action.at?.generation &&
        observation.elements.find(row => row.label === action.at.label)
      if (!element) deny()
      const current = await probe(pinned, title, state.typedText)
      if (action.kind === 'click' && element.label === editorLabel) {
        if (state.focusAttempted || state.typeAttempted || action.button !== 'left' || action.count !== 1 ||
            !current.composer?.clickable || current.composer.draftState !== 'empty' || current.postedCount !== 0) deny()
        state.focusAttempted = true
        const { left, top, width, height } = current.composer.bounds
        await native.perform(target, { kind: 'click', button: 'left', count: 1,
          at: { x: left + Math.floor(width / 2), y: top + Math.floor(height / 2) } })
        await until(async () => {
          const result = await probe(pinned, title)
          return result.composer?.focused && result.composer.draftState === 'empty'
        }, 5000, 'CODEX_COMPOSER_NOT_FOCUSED')
        return
      }
      if (action.kind === 'type') {
        if (state.typeAttempted || !greetingAllowed(action.text, nonce) || element.label !== editorLabel ||
            !current.composer?.focused || current.composer.draftState !== 'empty' || current.postedCount !== 0) deny()
        state.typeAttempted = true
        state.typedText = action.text
        // Native revalidates HWND/PID, foreground and focused/non-password editor. The actual value came from the model.
        await native.perform(target, { kind: 'type', text: action.text })
        await until(async () => {
          const result = await probe(pinned, title, state.typedText)
          return result.composer?.focused && result.composer.draftState === 'expected' && result.postedCount === 0
        }, 7000, 'CODEX_DRAFT_NOT_VERIFIED')
        state.draftVerified = true
        return
      }
      if (action.kind !== 'click' || element.label !== sendLabel || action.button !== 'left' || action.count !== 1 ||
          !state.draftVerified || !state.approved() || state.sendAttempted || current.postedCount !== 0 ||
          !current.composer?.focused || current.composer.draftState !== 'expected' || !current.send) deny()
      const { left, top, width, height } = current.send.bounds
      state.sendAttempted = true
      await native.perform(target, { kind: 'click', button: 'left', count: 1,
        at: { x: left + Math.floor(width / 2), y: top + Math.floor(height / 2) } })
      await until(async () => {
        const result = await probe(pinned, title, state.typedText)
        assert(result.postedCount <= 1, 'CODEX_DUPLICATE_POST_DETECTED')
        return result.postedCount === 1 && result.composer?.draftState !== 'expected'
      }, 18000, 'CODEX_POST_NOT_VERIFIED')
      state.posted = true
    }
  }
}

async function writeReceipt(path, receipt) {
  await writeFile(path, JSON.stringify(receipt) + '\n', { flag: 'wx', mode: 0o600 })
}

async function awaitApproval(control, request) {
  await writeReceipt(join(control, 'approval-request.json'), request)
  return until(async () => {
    let receipt
    try {
      receipt = JSON.parse(await readFile(join(control, 'approval-response.json'), 'utf8'))
    } catch (error) {
      if (error.code === 'ENOENT') return
      throw Error('INVALID_APPROVAL_RECEIPT')
    }
    assert(Object.entries(request).every(([key, value]) => receipt[key] === value) &&
      ['allow', 'deny'].includes(receipt.decision), 'APPROVAL_RECEIPT_DOES_NOT_MATCH')
    return receipt.decision
  }, 90000, 'SEND_APPROVAL_TIMED_OUT')
}

test('Codex live scope rejects arbitrary text, coordinates, launch and other HWNDs', () => {
  const tool = toolSurface({}, '11', 'EABF01234567')
  const type = { action: 'type', window: '11', label: 'composer', generation: 1,
    text: 'Hello! Please reply only with PONG-EABF01234567.' }
  assert.equal(tool.preflight(type), undefined)
  assert.equal(tool.preflight({ ...type, text: 'Hi! Please reply with only PONG-EABF01234567' }), undefined)
  for (const input of [
    { action: 'launch', app: 'cmd.exe' }, { action: 'key', keys: 'Enter' }, { action: 'screenshot' },
    { action: 'click', window: '11', label: 'send', x: 1, y: 1 }, { ...type, window: '12' },
    { ...type, text: type.text + '\nSecond message' }, { ...type, text: type.text + '\n' },
    { ...type, text: 'PONG-EABF01234567' }
  ]) assert.equal(tool.preflight(input), COMPUTER_ERROR.TARGET_DENIED)
})

test('real model uses Ink /computer to post one greeting in the authorized Codex chat', {
  skip: !enabled, timeout: 400_000
}, async t => {
  const config = configuration()
  const nonce = randomBytes(6).toString('hex').toUpperCase()
  await mkdir(config.control, { mode: 0o700 })
  const home = await mkdtemp(join(tmpdir(), 'budingx-sp013-codex-live-'))
  const budget = createLiveBudget(config.control, config, false)
  budget.startTask(config.maxRequests, { maxOutputTokens: config.maxOutputTokens })
  const native = new WindowsComputerDriver()
  const outcomes = []
  const statuses = []
  const state = {
    approved: () => outcomes.some(event => event.type === 'approval_resolved' &&
      event.requestId === activeApproval && event.outcome === 'allow' && event.via === 'user')
  }
  let activeApproval
  let host
  let session
  let uiRoot
  let final
  try {
    await writeReceipt(join(config.control, 'waiting-for-focus.json'), {
      state: 'waiting-for-exact-chat', window: config.hwnd
    })
    let initialIdentity
    const pinned = await until(async () => {
      const candidate = (await native.windows()).find(window => window.hwnd === config.hwnd)
      if (!candidate) return
      assert(candidate.app.toLowerCase() === 'chatgpt.exe' && basename(candidate.path).toLowerCase() === 'chatgpt.exe' &&
        candidate.processStartedAt && Number.isSafeInteger(candidate.pid), 'AUTHORIZED_CODEX_HWND_IDENTITY_REQUIRED')
      initialIdentity ??= candidate
      assert(sameTarget(candidate, initialIdentity), 'AUTHORIZED_CODEX_HWND_IDENTITY_CHANGED')
      return candidate
    }, 10000, 'AUTHORIZED_CODEX_WINDOW_UNAVAILABLE')
    await native.close()
    await writeReceipt(join(config.control, 'ready.json'), {
      state: 'authorized-window-verified', window: pinned.hwnd
    })
    host = createComputerToolHost({
      home, getMode: () => 'full_access', owner: () => session?.id,
      driver: () => scopeDriver(new WindowsComputerDriver(), pinned, config.title, nonce, state),
      inventory: async () => [],
      checkPolicy: path => !path || path.toLowerCase() === pinned.path.toLowerCase(),
      onStop: () => session?.interrupt('user')
    })
    const metered = budget.meter(createOpenAiProvider({
      baseUrl: config.base.href.replace(/\/$/, ''), apiKey: config.apiKey,
      limits: { maxAttempts: 1, connectTimeoutMs: 15000, idleStreamTimeoutMs: 20000 },
      async fetchImpl(url, init) {
        assert(new URL(url).origin === config.base.origin, 'MODEL_ENDPOINT_CHANGED')
        const payload = JSON.parse(init.body)
        assert(payload.tools?.every(tool => tool.function.name === 'Computer') !== false &&
          payload.messages.every(message => typeof message.content === 'string' || message.content === null) &&
          !init.body.includes(JSON.stringify(pinned.path).slice(1, -1)), 'UNAPPROVED_MODEL_PAYLOAD')
        const response = await budget.fetch(url, { ...init, redirect: 'error' })
        statuses.push(response.status)
        return response
      }
    }))
    const { mountTty } = await import('../../src/tui/test/helpers/mount-tty.mjs')
    const policy = { getMode: () => 'full_access', decide: () => ({ action: 'allow', reason: 'explicitly scoped Codex acceptance' }) }
    const ui = await mountTty(t, {
      strategy: 'ascii', config: { model: config.model },
      commandOverrides: {
        computer: args => host.command(session.id, args), computerSupported: true,
        computerPermissions: host.permissions,
        permission: { policy, workspace: { root: home }, checkpointChanges: () => [] }
      },
      sessionFactory({ gateway, root }) {
        uiRoot = root
        session = new Session({
          provider: metered, approval: gateway, tools: [toolSurface(host.tool, pinned.hwnd, nonce)],
          permissionPolicy: policy, maxIterations: config.maxRequests,
          resolveReasoningEffort: () => 'low',
          resolveSnapshot: () => ({ modelId: 'sp013-codex-live', model: config.model,
            baseUrlHost: 'configured', capabilities: { tools: true, vision: false } })
        })
        session.on(event => outcomes.push(event))
        return session
      }
    })
    assert(host.permissions?.platformSupported && !host.permissions.enabled, 'COMPUTER_PERMISSION_PANEL_REQUIRED')
    const panelTitle = /Computer Use (?:权限|permissions)/
    await ui.send('/computer-permissions\r')
    await ui.waitFor(frame => panelTitle.test(frame) && /关闭 \(OFF\)|Disabled \(OFF\)/.test(frame))
    await ui.send(' ')
    await ui.waitFor(frame => /Authorized Codex chat[^\n]*(?:观察 关|Observe off)[^\n]*(?:输入 关|Input off)/.test(frame),
      20_000)
    await ui.send('o')
    await ui.waitFor(frame => /Authorized Codex chat[^\n]*(?:观察 开|Observe on)[^\n]*(?:输入 关|Input off)/.test(frame),
      30_000)
    await ui.send('i')
    await ui.waitFor(frame => /Authorized Codex chat[^\n]*(?:观察 开|Observe on)[^\n]*(?:输入 开|Input on)/.test(frame),
      30_000)
    const { windows } = await host.permissions.list()
    assert(windows.length === 1 && windows[0].hwnd === pinned.hwnd &&
      windows[0].observe && windows[0].input, 'EXACT_PANEL_WINDOW_GRANTS_REQUIRED')
    state.panelGranted = true
    await ui.send('\x1b')
    await ui.waitFor(frame => !panelTitle.test(frame))
    const task = 'Post one short English test greeting in the authorized Codex chat. ' +
      'Choose Hi!, Hello!, or Hey! then say Please reply only with PONG-' + nonce + '. ' +
      'Find the authorized window. Activate if it is in the background. Snapshot and click the Message composer if needed, ' +
      'then take a fresh snapshot, type and click Send once after it appears. ' +
      'The local reviewer will confirm the send. Use the latest label and generation. Stop once the posted receipt appears.'
    await ui.send('/computer ' + task + '\r')
    const approval = await until(() => {
      assert(!outcomes.some(event => event.type === 'turn_finalized'), 'MODEL_FINISHED_BEFORE_SEND_APPROVAL')
      return outcomes.find(event => event.type === 'approval_requested')
    }, 60000, 'MODEL_DID_NOT_REQUEST_SEND')
    assert(approval.name === 'Computer' && approval.preview?.[0] === '确认此单次操作 click' &&
      approval.preview.includes('Send') && state.draftVerified, 'INCORRECT_SEND_APPROVAL')
    activeApproval = approval.requestId
    await ui.waitFor(frame => /需要审批|Approval needed/.test(frame) && frame.includes('Computer') && frame.includes('Send'))
    const fresh = await probe(pinned, config.title, state.typedText)
    assert(fresh.composer?.focused && fresh.composer.draftState === 'expected' && fresh.send &&
      fresh.postedCount === 0, 'DRAFT_CHANGED_BEFORE_APPROVAL')
    const decision = await awaitApproval(config.control, {
      requestId: activeApproval, window: pinned.hwnd, challenge: randomUUID(),
      greetingSha256: createHash('sha256').update(state.typedText).digest('hex')
    })
    await ui.send(decision === 'allow' ? '1' : '\x1b')
    assert(decision === 'allow', 'SEND_DECLINED')
    final = await until(() => outcomes.find(event => event.type === 'turn_finalized'), 55000, 'MODEL_TURN_DID_NOT_FINISH')
    assert(final.outcome === 'completed' && state.posted && state.approved(), 'CODEX_LIVE_POST_UNVERIFIED')
    assert.equal(outcomes.filter(event => event.type === 'approval_requested').length, 1)
    assert(statuses.length > 0 && statuses.every(status => status === 200) && !budget.taskBudgetExceeded(), 'LIVE_MODEL_REQUESTS_FAILED')
    const independent = await probe(pinned, config.title, state.typedText)
    assert(independent.postedCount === 1 && independent.composer?.draftState !== 'expected', 'INDEPENDENT_POST_COUNT_FAILED')
    t.diagnostic('Confirmed one post through the signed-in Codex UI and ' + statuses.length + ' successful model request(s).')
  } finally {
    session?.interrupt('user')
    try {
      await host?.close()
    } finally {
      await native.close()
      budget.settleCancelledRequest()
      await writeReceipt(join(config.control, 'receipt.json'), {
        finalized: final?.outcome ?? null, panelGranted: Boolean(state.panelGranted), activated: Boolean(state.activated),
        activationFailure: state.activationFailure, probeFailure: state.probeFailure, typeAttempted: Boolean(state.typeAttempted),
        draftVerified: Boolean(state.draftVerified), sendAttempted: Boolean(state.sendAttempted),
        observedOnePost: Boolean(state.posted), approvals: outcomes.filter(event => event.type === 'approval_requested').length,
        statuses, budget: budget.summary()
      })
      await rm(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
      if (uiRoot) await rm(uiRoot, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
    }
  }
})
