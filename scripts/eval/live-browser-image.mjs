#!/usr/bin/env node
// Explicit opt-in. A scripted first turn asks the real Browser tool to capture a
// synthetic page. The follow-up alone goes to the configured visual model.
import assert from 'node:assert/strict'
import { randomInt, createHash } from 'node:crypto'
import { once } from 'node:events'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseEnv } from 'node:util'
import { createBrowserHost } from '../../src/tui/dist/browser/tools.js'
import { Session } from '../../src/tui/dist/core/session.js'
import { createOpenAiProvider } from '../../src/tui/dist/provider/openai.js'
import { createLiveBudget } from './lib/live-budget.mjs'

const callId = 'synthetic-screenshot'
const digest = (data) => createHash('sha256').update(Buffer.from(data, 'base64')).digest('hex')

async function main() {
  if (!process.argv.includes('--live')) throw Error('OPT_IN_REQUIRED')
  const env = parseEnv(await readFile(new URL('../../.env.e2e.local', import.meta.url), 'utf8'))
  const configPresent = [env.BUDINGX_API_KEY, env.BUDINGX_MODEL, env.BUDINGX_BASE_URL].every(Boolean)
  const requests = Number(env.BUDINGX_E2E_MAX_REQUESTS)
  const maxTokens = Math.min(128, Number(env.BUDINGX_E2E_MAX_TOKENS))
  const maxCost = Number(env.BUDINGX_E2E_BUDGET_USD)
  if (
    !configPresent ||
    !Number.isSafeInteger(requests) ||
    requests < 1 ||
    !Number.isSafeInteger(maxTokens) ||
    maxTokens < 1 ||
    !Number.isFinite(maxCost) ||
    maxCost <= 0
  )
    throw Error('LIVE_CONFIG_REQUIRED')
  const base = new URL(env.BUDINGX_BASE_URL)
  if (base.protocol !== 'https:' || base.username || base.password || base.search || base.hash)
    throw Error('HTTPS_CONFIG_REQUIRED')
  // SP011 live-news uses a conservative $10/M token reservation; honor a higher configured rate.
  const price = Math.max(0.01, Number(env.BUDINGX_E2E_PRICE_PER_1K_TOKENS || 0))
  if (!Number.isFinite(price)) throw Error('LIVE_PRICE_INVALID')
  const home = await mkdtemp(join(tmpdir(), 'budingx-browser-vision-'))
  const marker = String(randomInt(100000, 1000000))
  const server = createServer((_req, res) => {
    res.setHeader('content-type', 'text/html; charset=utf-8')
    res.end(
      '<!doctype html><title>Fixture</title><body style="display:grid;place-content:center;height:95vh;margin:0;font:bold 72px monospace">' +
        marker +
        '</body>'
    )
  })
  const browser = createBrowserHost({
    home,
    getMode: () => 'full_access',
    checkPolicy: () => true,
    validateUpload: () => {
      throw Error('not permitted')
    }
  })
  let session
  try {
    await mkdir(join(home, '.budingx'))
    await writeFile(
      join(home, '.budingx', 'browser.json'),
      JSON.stringify({ schemaVersion: 1, viewport: { width: 560, height: 200 } })
    )
    const budget = createLiveBudget(home, { maxRequests: 1, maxCost, price }, false)
    budget.startTask(1, { maxOutputTokens: maxTokens })
    let sentHash
    let status
    const adapter = createOpenAiProvider({
      baseUrl: base.href.replace(/\/$/, ''),
      apiKey: env.BUDINGX_API_KEY,
      limits: { maxAttempts: 1, connectTimeoutMs: 20000, idleStreamTimeoutMs: 35000 },
      fetchImpl: async (url, init) => {
        if (new URL(url).origin !== base.origin) throw Error('ENDPOINT_MISMATCH')
        const payload = JSON.parse(init.body)
        const result = payload.messages.find((m) => m.role === 'tool' && m.tool_call_id === callId)
        const image = payload.messages.at(-1).content.find((p) => p.type === 'image_url')
        const actualHash = digest(image.image_url.url.split(',')[1])
        assert.equal(actualHash, JSON.parse(result.content.split('\n')[0]).artifact.modelImage.sha256)
        // The provider needs pixels, not the user's temp-directory path or the loopback port.
        result.content = 'Synthetic test screenshot attached.'
        const text = JSON.stringify(payload, (key, value) => (key === 'image_url' ? '[image]' : value))
        if (text.includes(marker) || text.includes(home) || text.includes('127.0.0.1'))
          throw Error('NON_IMAGE_DATA_UNEXPECTED')
        sentHash = actualHash
        const response = await budget.fetch(url, {
          ...init,
          body: JSON.stringify(payload),
          redirect: 'error'
        })
        status = response.status
        return response
      }
    })
    const metered = budget.meter(adapter)
    let rounds = 0
    const provider = {
      async *stream(request) {
        if (!rounds++) {
          yield {
            type: 'tool_call_delta',
            index: 0,
            callId,
            nameDelta: 'Browser',
            argsDelta: '{"action":"screenshot"}'
          }
          yield { type: 'message_completed', finishReason: 'tool_calls' }
        } else if (rounds === 2) {
          yield* metered.stream({ ...request, maxTokens })
        } else {
          yield {
            type: 'failed',
            error: {
              class: 'bad_request',
              code: 'LIVE_REQUEST_LIMIT',
              message: 'One live request allowed',
              retryable: false
            }
          }
        }
      }
    }
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    const opened = JSON.parse(
      await browser.command('synthetic', 'open http://127.0.0.1:' + server.address().port)
    )
    if (!opened.ok) throw Error('BROWSER_OPEN_FAILED')
    session = new Session({
      id: 'synthetic',
      provider,
      resolveSnapshot: () => ({
        model: env.BUDINGX_MODEL,
        modelId: 'visual-fixture',
        baseUrlHost: 'synthetic',
        capabilities: { tools: true, vision: true }
      }),
      tools: [browser.tool],
      approval: { request: async () => ({ outcome: 'deny', via: 'policy' }) },
      permissionPolicy: {
        getMode: () => 'full_access',
        decide: () => ({ action: 'allow', reason: 'fixture' }),
        remember() {},
        setMode() {}
      }
    })
    let answer = ''
    let finalized
    let timer
    try {
      finalized = await new Promise((resolve) => {
        session.on((event) => {
          if (event.type === 'text_delta') answer += event.text
          if (event.type === 'turn_finalized') resolve(event)
        })
        timer = setTimeout(() => session.interrupt('user'), 60000)
        session.submit(
          'Read the six digits printed in the attached screenshot. Reply with only the six digits.'
        )
      })
    } finally {
      clearTimeout(timer)
    }
    const summary = budget.summary()
    const recognized = answer.trim() === marker
    console.log(
      JSON.stringify({
        model: env.BUDINGX_MODEL,
        requests: summary.requestsUsed,
        httpStatus: status,
        usage: finalized.usage,
        estimatedUsd: summary.costUsed,
        callId,
        imageSha256: sentHash,
        syntheticMarker: marker,
        recognized,
        outcome: finalized.outcome,
        budgetDenied: budget.taskBudgetExceeded(),
        externalBilling: 'UNVERIFIED'
      })
    )
    if (!recognized || summary.requestsUsed !== 1 || !sentHash || !status || status >= 300)
      process.exitCode = 1
  } finally {
    session?.dispose()
    await browser.dispose()
    server.closeAllConnections()
    if (server.listening) await new Promise((resolve) => server.close(resolve))
    await rm(home, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 })
  }
}

// Errors may originate from authenticated HTTP libraries. Never print their payloads.
main().catch((error) => {
  console.error(
    'Browser vision check failed: ' +
      (/^[A-Z_]+$/.test(error.message) ? error.message : 'LOCAL_OR_PROVIDER_ERROR')
  )
  process.exitCode = 1
})
