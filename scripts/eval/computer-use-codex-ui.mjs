import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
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
const chatLabel = 'authorized-chat'
const editorLabel = 'composer'
const sendLabel = 'send'
const BOOT_TIMEOUT = 10000

function greetingAllowed(text, nonce) {
  return typeof text === 'string' && !/[\p{Cc}\p{Cf}]/u.test(text) && new RegExp(
    '^(?:Hi|Hello|Hey)[!.] Please reply (?:only with|with only|with) PONG-' + nonce + '[.!]?$'
  ).test(text)
}

function toolSurface(tool, hwnd, nonce, state) {
  return {
    ...tool,
    summary: state?.resuming
      ? 'Use windows and snapshot to locate the verified Send button in the authorized chat. Click it once. Do not enter text.'
      : 'Use windows, then snapshot. Open the authorized chat if its sidebar entry appears. Focus the empty composer, type the greeting and click verified Send once.',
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
          (action === 'click' && ![chatLabel, editorLabel, sendLabel].includes(input.label))) return COMPUTER_ERROR.TARGET_DENIED
      if (state) {
        const validGeneration = state.observation && state.observation.generation === input.generation &&
          state.observation.elements.some(element => element.label === input.label)
        state.actions.push({ action, label: [chatLabel, editorLabel, sendLabel].find(label => label === input.label),
          generation: Number.isSafeInteger(input.generation) ? input.generation : undefined, current: state.observation?.generation })
        if ((action === 'click' || action === 'type') && !validGeneration)
          return 'Use the matching label and generation from the most recent snapshot.'
      }
      return tool.preflight?.(input, owner)
    }
  }
}

function configuration() {
  const env = process.env
  const hwnd = env.BUDINGX_COMPUTER_CODEX_HWND
  const title = env.BUDINGX_COMPUTER_CODEX_TITLE?.trim()
  const draft = env.BUDINGX_COMPUTER_CODEX_VERIFIED_DRAFT
  const draftNonce = draft?.match(/PONG-([0-9A-F]{12})[.!]?$/)?.[1]
  assert(draft === undefined || (draftNonce && greetingAllowed(draft, draftNonce)), 'VERIFIED_TEST_DRAFT_REQUIRED')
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
  return { hwnd, title, draft, draftNonce, control, base, apiKey, model, maxRequests, maxCost, price, maxOutputTokens }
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
  assert((result.chatActive === true || (!expected && result.chatLink?.bounds)) && Number.isInteger(result.postedCount),
    /^CHAT_DOCUMENT_\w+$/.test(result.error ?? '') ? result.error : 'AUTHORIZED_CHAT_NOT_READY')
  return result
}

function sameTarget(left, right) {
  return left.hwnd === right.hwnd && left.pid === right.pid && left.processStartedAt === right.processStartedAt &&
    left.path.toLowerCase() === right.path.toLowerCase()
}

function deny() { throw new ComputerError(COMPUTER_ERROR.TARGET_DENIED) }

function center({ left, top, width, height }) {
  return { x: left + Math.floor(width / 2), y: top + Math.floor(height / 2) }
}

function scopeDriver(native, pinned, title, nonce, state) {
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
    if (!sameTarget(window, pinned)) deny()
    let current
    try {
      current = await until(async () => {
        if (!(await windows()).some(row => row.foreground)) return
        const observed = await probe(pinned, title, state.typedText)
        if (state.resuming && !state.sendAttempted &&
            !(observed.send && observed.composer?.focused && observed.composer.draftState === 'expected')) return
        return observed
      }, 4000, 'AUTHORIZED_CODEX_SNAPSHOT_NOT_READY')
    } catch (error) {
      state.probeFailure = error.message
      throw error
    }
    const elements = []
    if (current.chatLink && !state.openAttempted && !state.typeAttempted)
      elements.push(publicControl(chatLabel, 'Open authorized Codex chat', 'ListItem', current.chatLink.bounds))
    if (current.composer?.focused || (current.composer?.clickable && current.composer.draftState === 'empty')) {
      elements.push({ ...publicControl(editorLabel, 'Message composer', 'Edit', current.composer.bounds), focused: current.composer.focused,
        value: current.composer.draftState === 'expected' ? 'Verified test greeting' : '' })
    }
    if (current.send && current.composer?.draftState === 'expected' && !state.sendAttempted)
      elements.push(publicControl(sendLabel, 'Send', 'Button', current.send.bounds))
    if (state.posted) elements.push(publicControl('receipt', 'Test greeting posted once', 'Text', window.bounds))
    state.observation = { window, generation: ++generation, elements }
    return state.observation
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
      const element = state.observation?.generation === action.at?.generation &&
        state.observation.elements.find(row => row.label === action.at.label)
      if (!element) deny()
      const current = await probe(pinned, title, state.typedText)
      if (action.kind === 'click' && element.label === chatLabel) {
        if (state.openAttempted || state.typeAttempted || action.button !== 'left' || action.count !== 1 ||
            current.chatActive || !current.chatLink || current.postedCount !== 0) deny()
        state.openAttempted = true
        await native.perform(target, { kind: 'click', button: 'left', count: 1, at: center(current.chatLink.bounds) })
        await until(async () => {
          try {
            return (await probe(pinned, title)).chatActive
          } catch (error) {
            if (error.message !== 'CHAT_DOCUMENT_NOT_FOUND') throw error
          }
        }, 7000, 'AUTHORIZED_CODEX_CHAT_DID_NOT_OPEN')
        state.chatOpened = true
        return
      }
      if (action.kind === 'click' && element.label === editorLabel) {
        if (state.focusAttempted || state.typeAttempted || action.button !== 'left' || action.count !== 1 ||
            !current.composer?.clickable || current.composer.draftState !== 'empty' || current.postedCount !== 0) deny()
        state.focusAttempted = true
        await native.perform(target, { kind: 'click', button: 'left', count: 1,
          at: center(current.composer.bounds) })
        await until(async () => {
          const result = await probe(pinned, title)
          return result.composer?.focused && result.composer.draftState === 'empty'
        }, 5000, 'CODEX_COMPOSER_NOT_FOCUSED')
        state.focusVerified = true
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
      state.sendAttempted = true
      await native.perform(target, { kind: 'click', button: 'left', count: 1, at: current.send.point })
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

test('Codex live scope requires the latest observation to click the authorized sidebar row or send', () => {
  const state = { actions: [], observation: { generation: 2, elements: [{ label: chatLabel }] } }
  const tool = toolSurface({}, '11', 'EABF01234567', state)
  const click = { action: 'click', window: '11', label: chatLabel, generation: 2 }
  assert.equal(tool.preflight(click), undefined)
  assert.match(tool.preflight({ ...click, generation: 1 }), /most recent snapshot/)
  assert.match(tool.preflight({ ...click, label: sendLabel }), /most recent snapshot/)
  assert.equal(tool.preflight({ ...click, label: 'unrelated-chat' }), COMPUTER_ERROR.TARGET_DENIED)
})

test('real model uses Ink /computer to post one greeting in the authorized Codex chat', {
  skip: !enabled, timeout: 400_000
}, async t => {
  const config = configuration()
  const nonce = config.draftNonce ?? randomBytes(6).toString('hex').toUpperCase()
  await mkdir(config.control, { mode: 0o700 })
  const home = await mkdtemp(join(tmpdir(), 'budingx-sp013-codex-live-'))
  const budget = createLiveBudget(config.control, config, false)
  budget.startTask(config.maxRequests, { maxOutputTokens: config.maxOutputTokens })
  const native = new WindowsComputerDriver()
  const outcomes = []
  const statuses = []
  const state = {
    actions: [],
    resuming: Boolean(config.draft),
    typedText: config.draft,
    draftVerified: Boolean(config.draft),
    approved: () => state.panelGranted === true
  }
  let host
  let session
  let uiRoot
  let final
  try {
    await writeReceipt(join(config.control, 'waiting-for-window.json'), {
      state: 'waiting-for-authorized-foreground-window', window: config.hwnd
    })
    let initialIdentity
    const pinned = await until(async () => {
      const candidate = (await native.windows()).find(window => window.hwnd === config.hwnd)
      if (!candidate) return
      assert(candidate.app.toLowerCase() === 'chatgpt.exe' && basename(candidate.path).toLowerCase() === 'chatgpt.exe' &&
        candidate.processStartedAt && Number.isSafeInteger(candidate.pid), 'AUTHORIZED_CODEX_HWND_IDENTITY_REQUIRED')
      initialIdentity ??= candidate
      assert(sameTarget(candidate, initialIdentity), 'AUTHORIZED_CODEX_HWND_IDENTITY_CHANGED')
      if (!candidate.foreground) return
      state.foregroundSeen = true
      try {
        const current = await probe(candidate, config.title, config.draft)
        if (config.draft) {
          if (current.composer?.draftState === 'expected' && current.composer.focused &&
              current.send && current.postedCount === 0) return candidate
        } else if (current.chatLink || (current.composer?.draftState === 'empty' &&
            (current.composer.focused || current.composer.clickable))) return candidate
      } catch (error) {
        if (error.message !== 'CHAT_DOCUMENT_NOT_FOUND') throw error
      }
    }, 90000, 'AUTHORIZED_CODEX_WINDOW_OR_CHAT_NOT_READY')
    await native.close()
    await writeReceipt(join(config.control, 'ready.json'), {
      state: 'authorized-window-verified', window: pinned.hwnd
    })
    host = createComputerToolHost({
      home, getMode: () => 'full_access', owner: () => session?.id,
      driver: () => scopeDriver(new WindowsComputerDriver(), pinned, config.title, nonce, state),
      inventory: async () => [],
      checkPolicy: path => !path || path.toLowerCase() === pinned.path.toLowerCase(),
      onStop: (_owner, reason) => {
        state.stopReason = reason ?? 'stop'
        session?.interrupt('user')
      }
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
          provider: metered, approval: gateway, tools: [toolSurface(host.tool, pinned.hwnd, nonce, state)],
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
    await until(async () => {
      const frame = ui.last()
      const row = frame.split('\n').find(line => line.includes('Authorized Codex chat'))
      if (/Updating…|正在更新…/.test(frame)) return
      if (!row) {
        if (/Enabled \(ON\)|开启 \(ON\)/.test(frame)) await ui.send('r')
        return
      }
      if (/观察 关|Observe off/.test(row)) {
        await ui.send('o')
        return
      }
      if (/输入 关|Input off/.test(row)) {
        await ui.send('i')
        return
      }
      return /观察 开|Observe on/.test(row) && /输入 开|Input on/.test(row)
    }, 30000, 'AUTHORIZED_PANEL_GRANTS_NOT_READY')
    const { windows } = await host.permissions.list()
    assert(windows.length === 1 && windows[0].hwnd === pinned.hwnd &&
      windows[0].observe && windows[0].input, 'EXACT_PANEL_WINDOW_GRANTS_REQUIRED')
    state.panelGranted = true
    await ui.send('\x1b')
    await ui.waitFor(frame => !panelTitle.test(frame))
    const task = config.draft
      ? 'Send the single verified test greeting already present in the authorized Codex chat. ' +
        'Call windows, snapshot, then click the Send button once using its latest label and generation. ' +
        'When the posted receipt appears, say Done and stop. Do not enter new text.'
      : 'Post one short English test greeting in the authorized Codex chat. ' +
      'Choose Hi!, Hello!, or Hey! then say Please reply only with PONG-' + nonce + '. ' +
      'Find the authorized window and take a snapshot. Activate only if foreground is false. Click Open authorized Codex chat if present. ' +
      'Click the Message composer if it is not focused. Use the latest snapshot to type and click Send once when it appears. ' +
      'Use the latest label and generation. Stop once the posted receipt appears.'
    await ui.send('/computer ' + task + '\r')
    final = await until(() => {
      assert(!outcomes.some(event => event.type === 'approval_requested'), 'UNEXPECTED_SEND_APPROVAL')
      return outcomes.find(event => event.type === 'turn_finalized')
    }, 90000, 'MODEL_TURN_DID_NOT_FINISH')
    assert(final.outcome === 'completed' && state.posted && state.approved(), 'CODEX_LIVE_POST_UNVERIFIED')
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
        openAttempted: Boolean(state.openAttempted), chatOpened: Boolean(state.chatOpened),
        activationFailure: state.activationFailure, probeFailure: state.probeFailure,
        focusAttempted: Boolean(state.focusAttempted), focusVerified: Boolean(state.focusVerified), typeAttempted: Boolean(state.typeAttempted),
        resumedDraft: Boolean(config.draft),
        draftVerified: Boolean(state.draftVerified), sendAttempted: Boolean(state.sendAttempted),
        observedOnePost: Boolean(state.posted), approvals: outcomes.filter(event => event.type === 'approval_requested').length,
        foregroundSeen: Boolean(state.foregroundSeen),
        stopReason: state.stopReason, actions: state.actions,
        toolErrors: outcomes.filter(event => event.type === 'tool_result' && event.isError)
          .map(event => ({ code: event.errorCode, detail: event.content.match(/\b(?:CHAT_DOCUMENT_\w+|CODEX_[A-Z_]+|BUDINGX_COMPUTER_\d+)\b/)?.[0] })),
        statuses, budget: budget.summary()
      })
      await rm(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
      if (uiRoot) await rm(uiRoot, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
    }
  }
})
