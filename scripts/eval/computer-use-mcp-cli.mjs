#!/usr/bin/env node
// Real npm start -> private model relay -> product Windows-MCP -> synthetic WinForms receipt.
// No real application is authorized. --prepare compiles only; --red proves the pipe route bug without upstream traffic.
import assert from 'node:assert/strict'
import { execFile, spawn } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { existsSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, readdir, symlink } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
import { writeJsonAtomic, writeTextAtomic } from '../../src/tui/dist/storage/atomic.js'
import { computerCliTools, createComputerCliStreamObserver, safeComputerHistory } from './lib/computer-cli-stream.mjs'
import { reconcileComputerCliBudget } from './lib/computer-cli-budget.mjs'
import { mcpObserverPreload } from './lib/computer-cli-mcp-observer.mjs'

const repo = fileURLToPath(new URL('../../', import.meta.url))
const args = process.argv.slice(2)
assert.ok(!['--await-foreground', '--human-focus', '--normal-start', '--setup-only', '--reuse-fixture']
  .some(flag => args.includes(flag)), 'ONLY_REAL_MINIMIZED_CLI_MODE_IS_ALLOWED')
const option = name => { const at = args.indexOf('--' + name); return at < 0 ? undefined : args[at + 1] }
const rounds = Number(option('rounds') ?? 3)
const run = promisify(execFile)
const source = fileURLToPath(new URL('../../src/computer/test/fixtures/mcp-cli-window.cs', import.meta.url))
const fixedText = 'SP013 MCP 彩色 123'
const inside = (root, path) => { const tail = relative(root, path); return tail && !tail.startsWith('..') && !isAbsolute(tail) }
const writeJson = writeJsonAtomic

function setup(root) {
  const resolved = realpathSync(root)
  assert.equal(dirname(resolved).toLowerCase(), realpathSync(tmpdir()).toLowerCase(), 'ISOLATED_TEMP_ROOT_REQUIRED')
  assert.match(basename(resolved), /^sp013-mcp-cli-[\w-]+$/)
  const record = JSON.parse(readFileSync(join(resolved, 'setup.json'), 'utf8'))
  assert.equal(record.root, resolved)
  assert.ok(inside(resolved, record.executable))
  assert.equal(record.fixedText, fixedText)
  return record
}

async function prepare() {
  assert.equal(process.platform, 'win32')
  const root = await mkdtemp(join(tmpdir(), 'sp013-mcp-cli-'))
  const executable = join(root, 'sp013-mcp-fixture-' + randomBytes(5).toString('hex') + '.exe')
  const csc = join(process.env.SystemRoot, 'Microsoft.NET', 'Framework', 'v4.0.30319', 'csc.exe')
  await run(csc, ['/nologo', '/target:winexe', '/reference:System.Windows.Forms.dll',
    '/reference:System.Drawing.dll', '/reference:System.Web.Extensions.dll', '/out:' + executable, source],
  { windowsHide: true, timeout: 15000 })
  const record = { root, executable, fixedText, preparedAt: new Date().toISOString(), modes: ['rich', 'poor', 'rich'] }
  writeJson(join(root, 'setup.json'), record)
  process.stdout.write(JSON.stringify({ prepared: true, root, compiled: true, launched: false }) + '\n')
}

async function until(predicate, milliseconds = 12000) {
  const deadline = Date.now() + milliseconds
  while (Date.now() < deadline) { const result = await predicate(); if (result) return result; await delay(30) }
  throw new Error('FIXTURE_READY_TIMEOUT')
}

function npmCli() {
  const candidates = [process.env.npm_execpath, join(dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js')]
  const found = candidates.find(path => path?.endsWith('npm-cli.js') && existsSync(path))
  assert.ok(found, 'NPM_CLI_ENTRY_REQUIRED')
  return found
}

async function stop(child) {
  if (!child?.pid || child.exitCode !== null) return
  // Only a process tree created by this harness is terminated; no name-based cleanup.
  await run('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true }).catch(() => {})
}

async function relay(root, red) {
  const env = process.env
  const upstream = red ? undefined : new URL(env.BUDINGX_BASE_URL)
  if (!red) assert.ok(upstream.protocol === 'https:' && !upstream.username && !upstream.password && !upstream.search && !upstream.hash)
  const price = Math.max(0.01, Number(env.BUDINGX_E2E_PRICE_PER_1K_TOKENS || 0))
  const budget = Math.min(5, Number(env.BUDINGX_E2E_BUDGET_USD || 5))
  assert.ok(Number.isFinite(price) && Number.isFinite(budget) && budget > 0)
  const priorRoot = option('prior-root') && setup(resolve(option('prior-root'))).root
  const prior = priorRoot && reconcileComputerCliBudget(priorRoot, price, path => {
    const root = setup(resolve(path)).root
    return { root, ledger: JSON.parse(readFileSync(join(root, 'model-requests.json'), 'utf8')) }
  })
  const priorRequests = prior?.requests ?? 0
  const priorTokens = prior?.tokens ?? 0
  assert.ok(Number.isSafeInteger(priorRequests) && priorRequests >= 0 &&
    Number.isSafeInteger(priorTokens) && priorTokens >= 0 && priorTokens * price / 1000 < budget, 'CUMULATIVE_BUDGET_EXHAUSTED')
  const state = { maxRequests: null, maxRequestsPerRound: null, maxOutputTokens: 512, maxUsd: budget,
    priorRoot: priorRoot || null, priorRequests, priorAccounting: prior?.accounting ?? null,
    pricePerThousand: price, requests: [], reservedTokens: 0,
    chargedTokens: priorTokens, estimatedUsd: priorTokens * price / 1000, denied: 0, denials: [], snapshots: [] }
  const file = join(root, 'model-requests.json')
  let currentRound = 0
  let active = false
  const { ComputerError, COMPUTER_ERROR } = await import('../../src/tui/dist/computer/errors.js')
  const errorMessages = Object.values(COMPUTER_ERROR).map(code => new ComputerError(code).message)
  const imageFiles = new Map()
  const snapshotIds = new Set()
  const prefix = '/fixture-' + randomBytes(18).toString('hex') + '/v1'
  const save = () => writeJson(file, state)
  const server = createServer(async (request, response) => {
    if (request.method !== 'POST' || request.url !== prefix + '/chat/completions' || active || red) {
      state.denied++; save(); response.writeHead(403).end(); return
    }
    active = true
    const abort = new AbortController()
    const observer = createComputerCliStreamObserver(fixedText)
    let clientClosed = false
    response.once('close', () => {
      clientClosed = true
      if (entry) entry.consumerClosedAfterCompletion = observer.completed
      if (!observer.completed) abort.abort()
    })
    let entry
    let lastMetadata
    function updateEntry() {
      if (!entry) return false
      const metadata = observer.snapshot()
      const signature = JSON.stringify(metadata)
      Object.assign(entry, metadata)
      if (Number.isSafeInteger(entry.usage?.input) && entry.usage.input >= 0 &&
          Number.isSafeInteger(entry.usage?.output) && entry.usage.output >= 0) {
        const tokens = entry.usage.input + entry.usage.output
        state.chargedTokens += tokens - (entry.actualTokens ?? entry.reservedTokens)
        entry.actualTokens = tokens
        state.estimatedUsd = state.chargedTokens * price / 1000
      }
      if (signature === lastMetadata) return false
      lastMetadata = signature
      return true
    }
    try {
      let size = 0
      const chunks = []
      for await (const chunk of request) { size += chunk.length; assert.ok(size <= 8 * 1024 * 1024); chunks.push(chunk) }
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8'))
      const tools = body.tools?.map(tool => tool.function?.name) ?? []
      assert.ok(tools.length && tools.every(name => computerCliTools.has(name)), 'DESKTOP_TOOLS_ONLY')
      assert.equal(body.model, env.BUDINGX_MODEL)
      assert.ok(JSON.stringify(body.messages).includes(fixedText), 'FIXTURE_PROMPT_REQUIRED')
      const outputKey = Object.hasOwn(body, 'max_completion_tokens') ? 'max_completion_tokens' : 'max_tokens'
      body[outputKey] = Math.min(512, Number.isSafeInteger(body[outputKey]) && body[outputKey] > 0 ? body[outputKey] : 512)
      const payload = JSON.stringify(body)
      const reserved = Buffer.byteLength(payload) + body[outputKey]
      const toolErrors = (body.messages ?? []).filter(message => {
        if (message.role !== 'tool') return false
        const content = typeof message.content === 'string' ? message.content : JSON.stringify(message.content) ?? ''
        return errorMessages.some(message => content.includes(message)) ||
          /<tool_use_error>|BUDINGX_(?:COMPUTER|MCP)_|InputValidationError|CORE_TOOL_LOOP|MCP budingx-windows-mcp\/\w+ 返回错误|Permission changed before execution|outside the active skill's allowed-tools scope|Unknown tool:|Tool execution failed/i.test(content)
      })
      const observedToolErrors = toolErrors.length
      const previousCalls = safeComputerHistory(body.messages ?? [], fixedText)
      const mcpFailure = join(root, 'round-' + currentRound, 'evidence', 'first-mcp-tool-error.json')
      if (toolErrors.length || existsSync(mcpFailure)) {
        const directory = join(root, 'round-' + currentRound, 'evidence')
        await mkdir(directory, { recursive: true })
        if (toolErrors.length) {
          const first = toolErrors[0]
          let message = typeof first.content === 'string' ? first.content : JSON.stringify(first.content)
          for (const [key, value] of Object.entries(env))
            if (/API_KEY|TOKEN|SECRET|PASSWORD/i.test(key) && value && value.length >= 4) message = message.replaceAll(value, '[redacted]')
          writeJson(join(directory, 'first-tool-failure.json'), { callId: first.tool_call_id,
            safeCall: previousCalls.find(call => call.id === first.tool_call_id), message })
        }
        state.stoppedAfterFirstToolError = { round: currentRound, previousCalls,
          observerFile: existsSync(mcpFailure) ? relative(root, mcpFailure) : null,
          toolErrorFile: toolErrors.length ? relative(root, join(directory, 'first-tool-failure.json')) : null }
        state.denied++
        state.denials.push({ round: currentRound, reason: 'FIRST_TOOL_ERROR_STOP' })
        save(); response.writeHead(409).end('Synthetic evaluation stopped after its first tool error'); return
      }
      const snapshotCalls = new Set((body.messages ?? []).flatMap(message => message.role === 'assistant'
        ? (message.tool_calls ?? []).filter(call => call.function?.name === 'ComputerSnapshot').map(call => call.id) : []))
      for (const message of body.messages ?? []) {
        if (message.role !== 'tool' || !snapshotCalls.has(message.tool_call_id) || typeof message.content !== 'string') continue
        const id = currentRound + ':' + message.tool_call_id
        if (snapshotIds.has(id)) continue
        snapshotIds.add(id)
        const directory = join(root, 'round-' + currentRound, 'evidence')
        await mkdir(directory, { recursive: true })
        const hash = createHash('sha256').update(message.content).digest('hex')
        const file = join(directory, 'snapshot-' + hash + '.txt')
        writeTextAtomic(file, message.content)
        const editorNodeCount = message.content.split('\n').filter(line => /\[#\d+\]/.test(line) &&
          /"Test editor"/.test(line) && /\b(?:EditControl|Edit|DocumentControl|Document)\b|编辑|文档/.test(line)).length
        state.snapshots.push({ round: currentRound, callId: message.tool_call_id,
          file: relative(root, file), editorNodeCount })
      }
      const frames = []
      for (const message of body.messages ?? []) for (const part of Array.isArray(message.content) ? message.content : []) {
        const url = part.type === 'image_url' && part.image_url?.url
        if (typeof url !== 'string' || !url.startsWith('data:image/png;base64,')) continue
        const bytes = Buffer.from(url.slice('data:image/png;base64,'.length), 'base64')
        assert.ok(bytes.length >= 24 && bytes.length <= 4 * 1024 * 1024 &&
          bytes.toString('hex', 0, 8) === '89504e470d0a1a0a', 'OWNED_FIXTURE_PNG_REQUIRED')
        const hash = createHash('sha256').update(bytes).digest('hex')
        if (!imageFiles.has(hash)) {
          const directory = join(root, 'round-' + currentRound, 'evidence')
          await mkdir(directory, { recursive: true })
          const frame = join(directory, 'frame-' + hash + '.png')
          writeFileSync(frame, bytes, { mode: 0o600 })
          imageFiles.set(hash, relative(root, frame))
        }
        frames.push(imageFiles.get(hash))
      }
      if ((state.chargedTokens + reserved) * price / 1000 > budget) {
        state.denied++
        state.denials.push({ round: currentRound, reason: 'COST_BUDGET', previousCalls,
          errorCallIds: toolErrors.map(message => message.tool_call_id), frames })
        save(); response.writeHead(429).end('fixture cost budget exhausted'); return
      }
      entry = { round: currentRound, startedAt: new Date().toISOString(), startedMs: performance.now(),
        toolsListed: tools, calls: [], httpStatus: null, elapsedMs: null, reservedTokens: reserved,
        sincePriorResponseMs: state.requests.length ? Math.round(performance.now() -
          (state.requests.at(-1).startedMs + (state.requests.at(-1).elapsedMs ?? 0))) : null,
        previousCalls, observedToolErrors, errorCallIds: toolErrors.map(message => message.tool_call_id), frames,
        imageInput: JSON.stringify(body.messages).includes('image_url') }
      state.reservedTokens += reserved
      state.chargedTokens += reserved
      state.estimatedUsd = state.chargedTokens * price / 1000
      state.requests.push(entry); save()
      const authorization = request.headers.authorization
      assert.ok(typeof authorization === 'string' && /^Bearer [^\s]+$/.test(authorization))
      const result = await fetch(upstream.href.replace(/\/$/, '') + '/chat/completions', {
        method: 'POST', headers: { authorization, 'content-type': 'application/json' }, body: payload,
        redirect: 'error', signal: AbortSignal.any([abort.signal, AbortSignal.timeout(60000)])
      })
      entry.httpStatus = result.status
      if (!result.ok) entry.error = 'UPSTREAM_HTTP_' + result.status
      save()
      response.writeHead(result.status, { 'content-type': result.headers.get('content-type') ?? 'application/json' })
      for await (const chunk of result.body ?? []) {
        observer.consume(chunk)
        if (updateEntry()) save()
        if (!response.destroyed && !response.writableEnded) response.write(chunk)
      }
      observer.finish()
      updateEntry()
      if (!observer.completed || entry.malformedSse) {
        const error = new Error('Incomplete or malformed upstream SSE')
        error.code = entry.malformedSse ? 'MALFORMED_UPSTREAM_SSE' : 'INCOMPLETE_UPSTREAM_SSE'
        throw error
      }
      if (!response.destroyed && !response.writableEnded) response.end()
    } catch (error) {
      const code = value => typeof value === 'number' || typeof value === 'string' && /^[\w-]{1,80}$/.test(value) ? value : undefined
      if (entry) {
        entry.error ??= clientClosed && !observer.completed ? 'CLIENT_CLOSED_BEFORE_COMPLETION'
          : code(error.code) ?? (error.name === 'TimeoutError' ? 'UPSTREAM_TIMEOUT' : 'UPSTREAM_OR_RELAY_FAILURE')
        entry.safeError = { name: code(error.name), code: code(error.code), causeCode: code(error.cause?.code) }
      } else { state.denied++; state.denials.push({ round: currentRound, reason: 'INVALID_RELAY_REQUEST' }) }
      if (!response.headersSent) response.writeHead(429).end('fixture relay refused request')
      else if (!response.destroyed) response.destroy()
    } finally {
      if (entry) { updateEntry(); entry.elapsedMs = Math.round(performance.now() - entry.startedMs) }
      save()
      active = false
    }
  })
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve) })
  save()
  return { state, setRound(value) { currentRound = value },
    baseUrl: 'http://127.0.0.1:' + server.address().port + prefix,
    close: () => new Promise(resolve => server.close(resolve)) }
}

async function runRounds(record, red) {
  assert.ok(Number.isSafeInteger(rounds) && rounds >= 1 && rounds <= 3)
  if (red) assert.ok(!readFileSync(join(repo, 'src', 'tui', 'dist', 'tui', 'cli.js'), 'utf8')
    .includes('outcome.prompt?.options?.computerTask'), 'PIPE_ROUTE_ALREADY_FIXED_USE_RUN_WITH_READY_RUNTIME')
  const runtimeHome = option('home') && realpathSync(option('home'))
  if (!red) assert.ok(runtimeHome && runtimeHome.toLowerCase().startsWith(realpathSync(tmpdir()).toLowerCase() + '\\'),
    'PREINSTALLED_ISOLATED_TEMP_RUNTIME_HOME_REQUIRED')
  const sourceRuntime = runtimeHome && join(runtimeHome, '.budingx', 'computer', 'runtime')
  if (!red) assert.ok(existsSync(sourceRuntime), 'PREINSTALLED_RUNTIME_REQUIRED')
  const bridge = await relay(record.root, red)
  const outcomes = []
  try {
    for (let index = 0; index < (red ? 1 : rounds); index++) {
      const mode = record.modes[index]
      const folder = join(record.root, 'round-' + (index + 1))
      const home = join(folder, 'profile')
      assert.ok(!existsSync(folder), 'ROUND_ALREADY_EXISTS_PREPARE_NEW_ROOT')
      await mkdir(join(home, '.budingx', 'computer'), { recursive: true })
      if (!red) await symlink(sourceRuntime, join(home, '.budingx', 'computer', 'runtime'), 'junction')
      const { ConfigStore } = await import('../../src/tui/dist/storage/config-store.js')
      const { createProfile } = await import('../../src/tui/dist/storage/profiles.js')
      const store = new ConfigStore(join(home, '.budingx', 'config.json'))
      const profile = createProfile({ label: 'Isolated MCP CLI fixture', model: process.env.BUDINGX_MODEL || 'fixture-red',
        baseUrl: bridge.baseUrl, tools: true, vision: true })
      store.update(config => { config.models.push(profile); config.defaultModelId = profile.id })
      writeJson(join(home, '.budingx', 'computer.json'), { schemaVersion: 1, enabled: true,
        applicationPermissions: [{ path: record.executable.toLowerCase(), enabled: true }] })
      const fixture = spawn(record.executable, [folder, mode, fixedText], { stdio: 'ignore' })
      let fixtureError
      fixture.once('error', error => { fixtureError = error })
      let cli
      const started = performance.now()
      try {
        const ready = await until(async () => {
          if (fixtureError) throw fixtureError
          assert.equal(fixture.exitCode, null, 'SYNTHETIC_APP_EXITED')
          try { return JSON.parse(await readFile(join(folder, 'ready.json'), 'utf8')) } catch { return undefined }
        })
        assert.equal(ready.pid, fixture.pid)
        assert.match(ready.hwnd, /^\d+$/)
        assert.equal(ready.mode, mode)
        assert.equal(ready.minimized, true)
        bridge.setRound(index + 1)
        const observerDirectory = join(folder, 'evidence')
        await mkdir(observerDirectory, { recursive: true })
        const preload = join(folder, 'observe-mcp.mjs')
        writeTextAtomic(preload, mcpObserverPreload({
          clientUrl: new URL('../../src/tui/dist/tui/mcp/client.js', import.meta.url).href,
          observerUrl: new URL('./lib/computer-cli-mcp-observer.mjs', import.meta.url).href,
          directory: observerDirectory, executable: record.executable, expectedText: fixedText
        }))
        const env = { ...process.env, USERPROFILE: home, HOME: home, APPDATA: join(home, 'roaming'), LOCALAPPDATA: join(home, 'local'),
          TEMP: folder, TMP: folder, BUDINGX_BASE_URL: bridge.baseUrl, BUDINGX_MODEL: process.env.BUDINGX_MODEL || 'fixture-red',
          BUDINGX_API_KEY: process.env.BUDINGX_API_KEY || 'red-no-upstream', BUDINGX_LANGFUSE_ENABLED: '0',
          BUDINGX_PROMPT_SUGGESTIONS: '0', BUDINGX_REASONING_EFFORT: 'low', NO_COLOR: '1',
          NODE_OPTIONS: '--import=' + pathToFileURL(preload).href }
        cli = spawn(process.execPath, [npmCli(), 'start', '--silent'], { cwd: repo, env, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] })
        let stdoutChars = 0, stderrChars = 0
        const codes = new Set()
        const watch = stream => stream.on('data', chunk => {
          const value = String(chunk)
          if (stream === cli.stdout) stdoutChars += value.length; else stderrChars += value.length
          for (const match of value.matchAll(/BUDINGX_COMPUTER_\d+|COMPUTER_EXECUTOR_UNAVAILABLE|COMPUTER_TASK_UNAVAILABLE|CORE_TOOL_LOOP/g)) codes.add(match[0])
        })
        watch(cli.stdout); watch(cli.stderr)
        const closed = new Promise((resolve, reject) => { cli.once('error', reject); cli.once('close', code => resolve(code)) })
        const timer = setTimeout(() => { void stop(cli) }, 180000)
        cli.stdin.end('/permission full\n/computer 仅操作已授权临时应用 ' + ready.title + '（窗口句柄 ' + ready.hwnd +
          '）。从最小化恢复后自己观察定位，在 Test editor 中输入固定文本 ' + fixedText +
          '，然后点击 Submit test 一次，观察并确认 Recorded 1 time(s)。不得操作其他窗口，不得使用终端或shell。' +
          (mode === 'poor' ? '本轮自绘编辑器没有Edit/Document，请先Snapshot核对实际控件树，再用ComputerScreenshot观察并按截图坐标定位输入和核对。' : '') + '\n/exit\n')
        let exitCode
        try { exitCode = await closed } finally { clearTimeout(timer) }
        const receipt = JSON.parse(await readFile(join(folder, 'receipt.json'), 'utf8'))
        const requests = bridge.state.requests.filter(entry => entry.round === index + 1)
        let journalUnknown = 0
        const journals = join(home, '.budingx', 'computer', 'sessions')
        if (existsSync(journals)) for (const entry of await readdir(journals, { withFileTypes: true })) {
          if (!entry.isDirectory() || !/^[a-f0-9-]{36}$/.test(entry.name)) continue
          const file = join(journals, entry.name, 'journal.jsonl')
          if (!existsSync(file)) continue
          journalUnknown += (await readFile(file, 'utf8')).trim().split('\n').filter(Boolean)
            .map(line => JSON.parse(line)).filter(event => event.state === 'unknown').length
        }
        const snapshots = bridge.state.snapshots.filter(entry => entry.round === index + 1)
        const officialSnapshotEditorNodes = snapshots.length ? Math.max(...snapshots.map(entry => entry.editorNodeCount)) : undefined
        const imageRequests = requests.filter(entry => entry.imageInput && entry.httpStatus === 200).length
        const verifiedEditor = mode === 'rich' ? requests.some(entry => entry.calls.some(call =>
          call.name === 'ComputerSnapshot' || call.name === 'ComputerScreenshot'))
          : snapshots.length > 0 && officialSnapshotEditorNodes === 0 && imageRequests > 0
        const success = exitCode === 0 && receipt.text === fixedText && receipt.submitted === 1 && receipt.attempts === 1 &&
          verifiedEditor && requests.length > 0 && requests.every(entry => entry.httpStatus === 200 && !entry.error)
        const outcome = { round: index + 1, mode, startedMinimized: true, exitCode, elapsedMs: Math.round(performance.now() - started),
          providerRequests: requests.length, receiptCount: receipt.submitted, submissionAttempts: receipt.attempts,
          exactText: receipt.text === fixedText, imageRequests, officialSnapshotEditorNodes,
          observedErrorCalls: new Set(requests.flatMap(entry => entry.errorCallIds)).size, journalUnknown,
          stdoutChars, stderrChars, errorCodes: [...codes],
          success, errorFree: success && !codes.size && journalUnknown === 0 && requests.every(entry => !entry.observedToolErrors) }
        outcomes.push(outcome)
        writeJson(join(record.root, 'results.json'), { outcomes })
      } finally {
        // Revoke only this temporary profile before stopping a stuck owned process tree.
        writeJson(join(home, '.budingx', 'computer.json'), { schemaVersion: 1, enabled: false,
          applicationPermissions: [{ path: record.executable.toLowerCase(), enabled: false }] })
        if (cli?.exitCode === null) await delay(100)
        await stop(cli); await stop(fixture)
      }
      // A failed or uncertain round is a diagnosis boundary, never an invitation
      // to repeat a send or reacquire control after physical takeover.
      if (!red && !outcomes.at(-1)?.success) break
    }
  } finally { await bridge.close() }
  const report = { root: record.root, realNpmStart: true, red,
    requestedRounds: red ? 1 : rounds, executedRounds: outcomes.length,
    unexecutedRounds: (red ? 1 : rounds) - outcomes.length,
    rounds: outcomes, successRate: outcomes.filter(row => row.success).length / outcomes.length,
    errorFreeRate: outcomes.filter(row => row.errorFree).length / outcomes.length,
    totalRequests: bridge.state.requests.length, cumulativeRequests: bridge.state.priorRequests + bridge.state.requests.length,
    deniedRequests: bridge.state.denied, estimatedUsd: bridge.state.estimatedUsd,
    stoppedAfterFirstToolError: bridge.state.stoppedAfterFirstToolError ?? null,
    redReproduced: red && outcomes[0]?.exitCode === 0 && outcomes[0]?.providerRequests === 0 &&
      bridge.state.denied === 0 && outcomes[0]?.receiptCount === 0 }
  writeJson(join(record.root, 'results.json'), report)
  process.stdout.write(JSON.stringify(report) + '\n')
  process.exitCode = red ? (report.redReproduced ? 0 : 1)
    : (report.successRate === 1 && report.unexecutedRounds === 0 ? 0 : 1)
}

if (args.includes('--prepare')) await prepare()
else if (args.includes('--run') || args.includes('--red')) await runRounds(setup(resolve(option('root') ?? '')), args.includes('--red'))
else throw new Error('Use --prepare, then --red|--run --root <prepared-temp-root> [--home <preinstalled-isolated-home>] [--rounds 1..3] [--prior-root <previous-attempt-root>]')
