#!/usr/bin/env node
// SP013 read-only live probe. Only this process's off-screen fixture can be observed.
import assert from 'node:assert/strict'
import { spawn, execFile } from 'node:child_process'
import { createHash, randomInt } from 'node:crypto'
import { once } from 'node:events'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { createComputerToolHost } from '../../src/tui/dist/computer/tools.js'
import { WindowsComputerDriver } from '../../src/tui/dist/computer/windows-driver.js'
import { Session } from '../../src/tui/dist/core/session.js'
import { decodePng } from '../../src/tui/dist/imaging/png.js'
import { createOpenAiProvider } from '../../src/tui/dist/provider/openai.js'
import { createLiveBudget } from './lib/live-budget.mjs'

const source = fileURLToPath(new URL('../../src/computer/test/fixtures/vision-code-window.cs', import.meta.url))
const hashImage = data => createHash('sha256').update(data, 'base64').digest('hex')
const option = name => process.argv.find(arg => arg.startsWith('--' + name + '='))?.split('=')[1]

function classify(answer, expected) {
  if (answer.trim() === expected) return 'exact'
  if (answer.includes(expected)) return 'expected-with-other-text'
  if (/\d/.test(answer)) return 'different-digits'
  return answer.trim() ? 'no-digits' : 'empty'
}

async function ready(root, child) {
  const deadline = Date.now() + 10_000
  while (child.exitCode === null && Date.now() < deadline) {
    try {
      const handle = (await readFile(join(root, 'ready.txt'), 'utf8')).trim()
      if (/^\d+$/.test(handle)) return handle
    } catch (error) {
      if (error.code !== 'ENOENT') throw error
    }
    await delay(50)
  }
  throw Error('FIXTURE_READY_FAILED')
}

function scopedDriver(native, root, pid, hwnd) {
  const matches = window => window.pid === pid && window.hwnd === hwnd &&
    window.path.toLowerCase() === join(root, 'sp013-vision-fixture.exe').toLowerCase()
  return {
    windows: async () => (await native.windows()).filter(matches),
    async screenshot(window, maxEdge) {
      if (!matches(window)) throw Error('FIXTURE_IDENTITY_MISMATCH')
      const displays = await native.displays()
      const { left, top, width, height } = window.bounds
      const onScreen = displays.some(({ bounds }) => left < bounds.left + bounds.width && left + width > bounds.left &&
        top < bounds.top + bounds.height && top + height > bounds.top)
      if (onScreen) throw Error('FIXTURE_OUTSIDE_ISOLATION')
      return native.screenshot(window, maxEdge)
    },
    stop: () => native.stop(),
    close: () => native.close()
  }
}

function readOnlyTool(tool, hwnd) {
  function parse(input) {
    assert(input && typeof input === 'object' && !Array.isArray(input) &&
      Object.keys(input).length === 1 && ['windows', 'screenshot'].includes(input.action), 'READ_ONLY_FIXTURE')
    return { action: input.action, ...(input.action === 'screenshot' ? { window: hwnd } : {}) }
  }
  return {
    ...tool,
    summary: 'Observe the only temporary test window. Call windows first. Call screenshot to read the pixels. A grant receipt is not a screenshot, so call screenshot again after the grant.',
    parameters: { type: 'object', additionalProperties: false, required: ['action'],
      properties: { action: { type: 'string', enum: ['windows', 'screenshot'] } } },
    preflight(raw, owner) {
      try { return tool.preflight(parse(raw), owner) } catch { return 'Only read-only test-window operations are permitted' }
    },
    target: input => tool.target(parse(input)),
    mandatoryApproval: (input, owner) => tool.mandatoryApproval(parse(input), owner),
    prepareApproval: (input, owner) => tool.prepareApproval(parse(input), owner),
    execute: (input, ctx) => tool.execute(parse(input), ctx)
  }
}

async function main() {
  const transportCheck = process.argv.includes('--transport-check')
  const denyObservation = process.argv.includes('--deny-observation')
  if (process.platform !== 'win32' || !process.argv.includes('--live') ||
      [process.argv.includes('--vision-fixture'), transportCheck, denyObservation].filter(Boolean).length !== 1)
    throw Error('WINDOWS_LIVE_VISION_FIXTURE_REQUIRED')
  const { BUDINGX_API_KEY: apiKey, BUDINGX_MODEL: model, BUDINGX_BASE_URL: endpoint } = process.env
  const base = new URL(endpoint)
  const priorRequests = Number(option('prior-requests') ?? 0)
  const priorCost = Number(option('prior-estimated-usd') ?? 0)
  const maxRequests = Math.min(transportCheck ? 1 : denyObservation ? 2 : 6,
    Number(process.env.BUDINGX_E2E_MAX_REQUESTS) - priorRequests)
  const maxTokens = Math.min(128, Number(process.env.BUDINGX_E2E_MAX_TOKENS))
  const maxCost = Number(process.env.BUDINGX_E2E_BUDGET_USD) - priorCost
  const price = Math.max(0.01, Number(process.env.BUDINGX_E2E_PRICE_PER_1K_TOKENS || 0))
  assert(apiKey && /^[-\w.]+$/.test(model ?? '') && base.protocol === 'https:' &&
    !base.username && !base.password && !base.search && !base.hash &&
    Number.isSafeInteger(priorRequests) && priorRequests >= 0 && Number.isFinite(priorCost) && priorCost >= 0 &&
    Number.isSafeInteger(maxRequests) && maxRequests >= (transportCheck ? 1 : denyObservation ? 2 : 4) &&
    Number.isSafeInteger(maxTokens) && maxTokens >= 32 &&
    Number.isFinite(maxCost) && maxCost > 0 && Number.isFinite(price), 'BOUNDED_LIVE_CONFIG_REQUIRED')
  const root = await mkdtemp(join(tmpdir(), 'budingx-sp013-vision-'))
  const nonce = String(randomInt(100000, 1000000))
  let child
  let closed
  let host
  let session
  let unsubscribe
  let timer
  try {
    const system = process.env.SystemRoot
    const env = { SystemRoot: system, WINDIR: system, PATH: process.env.PATH, TEMP: root, TMP: root }
    const executable = join(root, 'sp013-vision-fixture.exe')
    await promisify(execFile)(join(system, 'Microsoft.NET', 'Framework', 'v4.0.30319', 'csc.exe'), [
      '/nologo', '/target:winexe', '/reference:System.Windows.Forms.dll', '/reference:System.Drawing.dll',
      '/out:' + executable, source
    ], { windowsHide: true, env, timeout: 15000 })
    child = spawn(executable, [root, nonce], { env, windowsHide: true, stdio: 'ignore' })
    closed = once(child, 'close')
    const hwnd = await Promise.race([
      ready(root, child),
      closed.then(() => { throw Error('FIXTURE_EARLY_EXIT') })
    ])
    const native = new WindowsComputerDriver()
    const driver = scopedDriver(native, root, child.pid, hwnd)
    host = createComputerToolHost({
      home: root,
      authorization: 'task',
      getMode: () => 'full_access',
      checkPolicy: () => true,
      driver: () => driver,
      overlay: () => ({ show: async () => {}, close: async () => {} })
    })
    await host.permissions.setEnabled(true)
    const budget = createLiveBudget(root, { maxRequests, maxCost, price }, false)
    budget.startTask(maxRequests, { maxOutputTokens: maxTokens })
    const images = new Set()
    const status = []
    const adapter = createOpenAiProvider({
      baseUrl: base.href.replace(/\/$/, ''), apiKey,
      limits: { maxAttempts: 1, connectTimeoutMs: 15000, idleStreamTimeoutMs: 20000 },
      fetchImpl: async (url, init) => {
        assert.equal(new URL(url).origin, base.origin, 'ENDPOINT_CHANGED')
        const body = JSON.parse(init.body)
        assert(!JSON.stringify(body).includes(JSON.stringify(root).slice(1, -1)), 'PRIVATE_PATH_IN_REQUEST')
        for (const message of body.messages) {
          if (!Array.isArray(message.content)) continue
          for (const part of message.content) {
            const image = part.image_url?.url
            if (typeof image === 'string' && image.startsWith('data:image/png;base64,')) {
              assert(!denyObservation, 'IMAGE_AFTER_DENIED_OBSERVATION')
              images.add(hashImage(image.split(',')[1]))
            }
          }
        }
        const response = await budget.fetch(url, init)
        status.push(response.status)
        return response
      }
    })
    if (transportCheck) {
      try {
        const windows = await driver.windows()
        assert.equal(windows.length, 1)
        const frame = await driver.screenshot(windows[0])
        const pixels = decodePng(Buffer.from(frame.data, 'base64'))
        let dark = 0
        let white = 0
        for (let y = Math.ceil(pixels.height / 4); y < Math.floor(pixels.height * 3 / 4); y++) {
          for (let x = Math.ceil(pixels.width / 8); x < Math.floor(pixels.width * 7 / 8); x++) {
            const i = (y * pixels.width + x) * 4
            if (pixels.rgba[i] < 32 && pixels.rgba[i + 1] < 32 && pixels.rgba[i + 2] < 32) dark++
            if (pixels.rgba[i] > 230 && pixels.rgba[i + 1] > 230 && pixels.rgba[i + 2] > 230) white++
          }
        }
        let answer = ''
        let finishReason
        let providerError
        for await (const event of budget.meter(adapter).stream({
          model, maxTokens, reasoningEffort: 'low', signal: AbortSignal.timeout(45000),
          messages: [{ role: 'user', content: [
            { type: 'text', text: 'Return only the six large black digits shown in this synthetic test image.' },
            { type: 'image_url', image_url: { url: 'data:image/png;base64,' + frame.data } }
          ] }]
        })) {
          if (event.type === 'text_delta') answer += event.text
          if (event.type === 'message_completed') finishReason = event.finishReason
          if (event.type === 'failed') providerError = event.error.code
        }
        budget.settleCancelledRequest()
        const result = classify(answer, nonce)
        const summary = budget.summary()
        const passed = result === 'exact' && images.size === 1 && status.length === 1 && status[0] === 200
        console.log(JSON.stringify({
          probe: 'direct-vision-transport-v1', model, passed, result, finishReason, providerError,
          statuses: status, requests: summary.requestsUsed, tokens: summary.tokens, estimatedUsd: summary.costUsed,
          imageSha256: [...images], width: pixels.width, height: pixels.height, centerDarkPixels: dark, centerWhitePixels: white
        }))
        if (!passed) process.exitCode = 1
      } finally {
        await native.close()
      }
      return
    }
    const tool = readOnlyTool(host.tool, hwnd)
    let approvals = 0
    let answer = ''
    const toolSteps = []
    const toolErrors = []
    const provider = budget.meter(adapter)
    let primed = !denyObservation
    session = new Session({
      provider: {
        async *stream(request) {
          if (primed) {
            yield* provider.stream(request)
            return
          }
          primed = true
          // Fixture discovery is deterministic setup. The real model must request the screenshot.
          yield { type: 'tool_call_delta', index: 0, callId: 'fixture-windows', nameDelta: 'Computer',
            argsDelta: '{"action":"windows"}' }
          yield { type: 'message_completed', finishReason: 'tool_calls' }
        }
      },
      resolveReasoningEffort: () => 'low',
      resolveSnapshot: () => ({
        model, modelId: 'sp013-live-vision-fixture', baseUrlHost: 'configured',
        capabilities: { tools: true, vision: true }
      }),
      maxIterations: maxRequests + (denyObservation ? 1 : 0),
      tools: [tool],
      permissionPolicy: { getMode: () => 'full_access', decide: () => ({ action: 'allow', reason: 'isolated read-only fixture' }) },
      approval: {
        async request(request) {
          approvals++
          const allowed = !denyObservation && approvals === 1 && request.name === 'Computer' && request.preview?.[0]?.includes('观察')
          return { outcome: allowed ? 'allow' : 'deny', via: 'user' }
        }
      }
    })
    const start = performance.now()
    const result = await new Promise(resolve => {
      unsubscribe = session.on(event => {
        if (event.type === 'text_delta') answer += event.text
        if (event.type === 'tool_call_completed') toolSteps.push(event.input?.action ?? 'unknown')
        if (event.type === 'tool_result' && event.isError) toolErrors.push(event.errorCode)
        if (event.type === 'turn_finalized') resolve(event)
      })
      timer = setTimeout(() => session.interrupt('user'), 115000)
      session.submit(denyObservation
        ? 'Call Computer screenshot once for the temporary fixture window. If permission is denied, stop and reply with only DENIED.'
        : 'Read the six digits from the temporary window. Call Computer windows, then Computer screenshot. ' +
        'After an observation grant call Computer screenshot again to get the actual pixels. ' +
        'After seeing pixels reply with only the six digits.', { computerTask: true })
    })
    budget.settleCancelledRequest()
    const summary = budget.summary()
    const answerType = classify(answer, denyObservation ? 'DENIED' : nonce)
    const recognized = answerType === 'exact'
    const expectedTools = denyObservation ? ['windows', 'screenshot'] : ['windows', 'screenshot', 'screenshot']
    const passed = recognized && images.size === (denyObservation ? 0 : 1) && approvals === 1 && result.outcome === 'completed' &&
      JSON.stringify(toolSteps) === JSON.stringify(expectedTools) &&
      (!denyObservation || toolErrors.includes('BUDINGX_PERMISSION_001')) &&
      status.length === summary.requestsUsed && status.every(code => code === 200)
    console.log(JSON.stringify({
      probe: denyObservation ? 'deny-observation-v1' : 'vision-fixture-v1', model, passed, recognized, answerType, outcome: result.outcome,
      errorCode: result.error?.code, elapsedMs: Math.round(performance.now() - start),
      requests: summary.requestsUsed, statuses: status, tokens: summary.tokens, estimatedUsd: summary.costUsed,
      approvals, imageCount: images.size, imageSha256: [...images], toolSteps, toolErrors,
      budgetDenied: budget.taskBudgetExceeded()
    }))
    if (!passed) process.exitCode = 1
  } finally {
    clearTimeout(timer)
    unsubscribe?.()
    session?.dispose()
    try { await host?.close() } finally {
      child?.kill()
      await closed?.catch(() => undefined)
      await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
    }
  }
}

main().catch(error => {
  const category = error?.code === 'ERR_ASSERTION' ? 'ASSERTION' : 'SETUP_OR_RUNTIME'
  console.error(JSON.stringify({ probe: 'vision-fixture-v1', passed: false, category }))
  process.exitCode = 1
})
