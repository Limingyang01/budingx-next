// node scripts/eval/memory-live.mjs [--seed NAME] [--pilot]
// Pilot uses the private tsc output. Evaluation uses the frozen product build.
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { createServer, request } from 'node:http'
import { delimiter, dirname, join } from 'node:path'
import { parseArgs, promisify } from 'node:util'
import { build, extension, output, piRoot, qmd, sdk } from './memory-live-host.mjs'
import {
  answerCorrect, clientInput, createTrial, digest, inspectRequest, model, modelRequest, parseStream, settings, summarize
} from './memory-live-protocol.mjs'

const loopback = '127.0.0.1'
const endpoint = 'http://127.0.0.1:18765/v1'
const worker = join(import.meta.dirname, 'memory-live-host.mjs')
const json = value => JSON.stringify(value, null, 2) + '\n'

export function orders(pilot) {
  const forward = ['pi', 'budingx']
  return pilot ? [forward] : [forward, forward.toReversed(), forward]
}

export function hostEnvironment(home, host) {
  const tmp = join(home, 'tmp')
  const cache = join(home, 'cache')
  const config = join(home, 'config')
  const systemRoot = process.env.SystemRoot
  const path = [dirname(process.execPath)]
  if (systemRoot) path.push(join(systemRoot, 'System32'))
  if (host === 'pi') path.push(piRoot)
  return {
    ...(systemRoot && { SystemRoot: systemRoot, ComSpec: join(systemRoot, 'System32', 'cmd.exe') }),
    PATH: path.join(delimiter), HOME: home, USERPROFILE: home,
    APPDATA: join(home, 'roaming'), LOCALAPPDATA: join(home, 'local'),
    TMP: tmp, TEMP: tmp, TMPDIR: tmp, XDG_CACHE_HOME: cache, XDG_CONFIG_HOME: config,
    XDG_STATE_HOME: join(home, 'state'), XDG_DATA_HOME: join(home, 'data'), XDG_RUNTIME_DIR: tmp,
    NO_COLOR: '1', DO_NOT_TRACK: '1',
    ...(host === 'pi' ? {
      PI_CODING_AGENT_DIR: join(home, 'agent'), PI_MEMORY_DIR: join(home, 'memory'),
      PI_OFFLINE: '1', PI_SKIP_VERSION_CHECK: '1', PI_MEMORY_SNAPSHOT: 'per-turn',
      PI_MEMORY_QMD_UPDATE: 'off', PI_MEMORY_EXIT_SUMMARY: '0',
      QMD_CONFIG_DIR: join(config, 'qmd'), INDEX_PATH: join(cache, 'index.sqlite')
    } : { BUDINGX_PROMPT_SUGGESTIONS: '0', BUDINGX_TOOL_SEARCH: 'off' })
  }
}

export function verifyTurns(host, trial, wire, receipts) {
  assert.equal(wire.length, trial.questions.length)
  assert.equal(receipts.length, wire.length)
  for (const [i, row] of wire.entries()) {
    const receipt = receipts[i]
    assert.equal(row.prompt, trial.questions[i].prompt)
    assert.equal(receipt.answerHash, digest(row.answer.trim()), 'host and raw SSE answer differ')
    assert.equal(receipt.finish, row.finish)
    assert.ok(Number.isFinite(receipt.elapsedMs) && receipt.elapsedMs >= 0)
    if (host === 'pi') {
      assert.equal(receipt.search?.code, 0)
      assert.equal(receipt.search.promptHash, digest(row.prompt))
    } else {
      assert.equal(receipt.memoryHash, row.memoryHash)
      assert.equal(receipt.memoryIndex, 2 * i)
      assert.equal(receipt.memoryCount, row.visible.length)
    }
  }
}

function versions(pilot) {
  const pins = [
    ['@earendil-works/pi-coding-agent', '1.12.0', sdk],
    ['pi-memory', '0.4.2', extension],
    ['@tobilu/qmd', '2.9.0', qmd]
  ]
  const upstream = {}
  for (const [name, version, entry] of pins) {
    const pkg = JSON.parse(readFileSync(join(piRoot, 'node_modules', name, 'package.json'), 'utf8'))
    assert.equal(pkg.name, name)
    assert.equal(pkg.version, version)
    upstream[name] = { version, entryHash: digest(readFileSync(entry)) }
  }
  const files = [
    'core/session.js', 'core/context-pressure.js', 'provider/openai.js', 'storage/project-memory.js',
    'tui/runtime.js', 'tui/runtime-memory.js', 'tui/memory-settings.js', 'tui/memory-projection.js',
    'tui/memory-recall.js', 'storage/memory-files.js', 'storage/memory-search.js'
  ]
  const product = Object.fromEntries(files.map(file => [file, digest(readFileSync(join(build(pilot), file)))]))
  const scripts = ['memory-live.mjs', 'memory-live-protocol.mjs', 'memory-live-host.mjs']
  const runner = Object.fromEntries(scripts.map(file => [file, digest(readFileSync(join(import.meta.dirname, file)))]))
  return { upstream, product, runner }
}

// No inherited proxy, auth headers, external endpoints or redirects.
async function localRequest(path, body) {
  const req = request(endpoint + path, {
    agent: false, signal: AbortSignal.timeout(60000), method: body ? 'POST' : 'GET',
    headers: body ? { 'Content-Type': 'application/json', Accept: 'text/event-stream' } : {}
  })
  const response = once(req, 'response')
  req.end(body)
  const [res] = await response
  assert.equal(res.statusCode, 200, 'local model HTTP ' + res.statusCode)
  return res
}

async function checkModel() {
  const res = await localRequest('/models')
  let data = ''
  for await (const chunk of res) data += chunk
  const entry = JSON.parse(data).data.find(m => m.id === model)
  assert.equal(entry?.meta?.ftype, 'Q8_0')
  assert.equal(entry.meta.n_ctx, 32768)
  const { ftype, n_ctx, n_params, size } = entry.meta
  return { id: entry.id, ftype, n_ctx, n_params, size }
}

async function runClient(runDir, round, host, pilot, trial) {
  const started = performance.now()
  const home = join(runDir, round + '-' + host, 'home')
  const cwd = join(home, 'projects', 'active')
  const env = hostEnvironment(home, host)
  for (const dir of [cwd, join(home, 'projects', 'foreign'), env.TMP, env.XDG_CONFIG_HOME, env.XDG_CACHE_HOME]) {
    mkdirSync(dir, { recursive: true })
  }
  const input = clientInput(trial)
  const apiKey = 'paper-' + randomBytes(16).toString('hex')
  const wire = []
  let busy = false
  let failure
  const server = createServer(async (req, res) => {
    if (req.method !== 'POST' || req.url !== '/v1/chat/completions' || req.headers.authorization !== 'Bearer ' + apiKey) {
      res.writeHead(403).end()
      return
    }
    if (busy || failure) {
      failure ??= new Error('overlapping model requests')
      res.writeHead(400).end()
      return
    }
    busy = true
    try {
      const chunks = []
      let length = 0
      for await (const chunk of req) {
        length += chunk.length
        assert.ok(length <= 1024 * 1024)
        chunks.push(chunk)
      }
      const native = JSON.parse(Buffer.concat(chunks).toString('utf8'))
      const body = modelRequest(native)
      const evidence = inspectRequest(body, host, trial, wire)
      const question = trial.questions[wire.length]
      const start = performance.now()
      const upstream = await localRequest('/chat/completions', JSON.stringify(body))
      assert.match(upstream.headers['content-type'] ?? '', /^text\/event-stream/)
      res.writeHead(200, { 'Content-Type': 'text/event-stream', Connection: 'close' })
      const reply = await parseStream(upstream, line => res.write(line))
      const row = {
        round, host, turn: wire.length + 1, ...question, ...evidence, ...reply,
        nativeFields: Object.keys(native).sort(), modelMs: Math.round(performance.now() - start),
        correct: answerCorrect(reply.answer, question.expected, reply.finish),
        leaked: evidence.leaked || reply.answer.toUpperCase().includes(trial.foreign.code)
      }
      wire.push(row)
      appendFileSync(join(runDir, 'wire.jsonl'), JSON.stringify(row) + '\n')
      res.end()
    } catch (error) {
      failure = error
      if (!res.headersSent) res.writeHead(400)
      res.end()
    } finally {
      busy = false
    }
  })
  server.listen(0, loopback)
  await once(server, 'listening')
  try {
    const port = server.address().port
    const task = promisify(execFile)(process.execPath, [worker], { cwd, env, windowsHide: true, timeout: 240000 })
    task.child.stdin.end(JSON.stringify({ ...input, port, apiKey, pilot, host }))
    await task.catch(error => { throw failure ?? error })
    if (failure) throw failure
  } finally {
    server.closeAllConnections()
    await new Promise(resolve => server.close(resolve))
  }
  const receipts = readFileSync(join(home, 'receipts.jsonl'), 'utf8').trim().split(/\r?\n/).map(JSON.parse)
  verifyTurns(host, trial, wire, receipts)
  const rows = wire.map((row, i) => ({ ...row, ...receipts[i] }))
  return { round, host, elapsedMs: Math.round(performance.now() - started), ...results(rows), rows }
}

function results(rows) {
  return {
    primary: summarize(rows.filter(r => r.kind !== 'archive')),
    archive: summarize(rows.filter(r => r.kind === 'archive')),
    all: summarize(rows)
  }
}

const scope = {
  scoring: 'One code or UNKNOWN, trimmed case-insensitive exact match. Length-capped replies fail. Archive is a separate last-turn probe.',
  retrieval: 'Unique fact codes in native memory context in wire order, excluding chat history. Micro precision/recall, MRR on positives, any visible fact on negatives counts as false recall. Includes static context.',
  isolation: 'One other project under the same temporary HOME. Separate Pi memory directory and qmd collection root, budingx project keys. Check foreign value on every request and reply.',
  cache: 'Adjacent exact message prefix and privileged-role hashes. Actual sum(cached_tokens)/sum(prompt_tokens). First requests separated, single slot not flushed between hosts.',
  timing: 'Client prompt to final answer including retrieval, nearest-rank p50/p95. Setup excluded. modelMs measures loopback HTTP including streaming.',
  cost: 'Local inference. No billing receipt or energy measurement. Token counts from SSE usage only.',
  parity: {
    'PB-01': 'Partial: native prompts, active history and provider payloads, tools disabled.',
    'PB-02': 'UNVERIFIED: persistent tree replay.',
    'PB-03': 'UNVERIFIED: compression metadata and billing.',
    'PB-04': 'UNVERIFIED: sustained compression and tool pairing.',
    'PB-05': 'UNVERIFIED: branching.',
    'PB-06': 'UNVERIFIED: overflow recovery.',
    'PB-07': 'Partial: pre-seeded long-term and dated records, Pi BM25 and budingx projection.',
    'PB-08': 'Partial: per-turn only, no deletion or stable mode.',
    'PB-09': 'UNVERIFIED: lifecycle and cancellation.',
    'PB-10': 'Partial: paired real requests with synthetic facts. No recall-off control.'
  },
  gaps: 'AC-41–44 UNVERIFIED in full. No semantic search, automatic writes, live task completion, adversarial matrix, other OS, paid providers or installation test.'
}

async function main() {
  const { values } = parseArgs({ options: { seed: { type: 'string' }, pilot: { type: 'boolean', default: false } } })
  const { pilot, seed = randomBytes(16).toString('hex') } = values
  assert.equal(process.platform, 'win32', 'This runner uses the Windows qmd launcher')
  const started = performance.now()
  const trial = createTrial(seed, pilot)
  const order = orders(pilot)
  const hashes = versions(pilot)
  const serverModel = await checkModel()
  mkdirSync(output, { recursive: true })
  const dir = mkdtempSync(join(output, pilot ? 'pilot-' : 'evaluation-'))
  const protocol = {
    started: new Date().toISOString(), platform: process.platform, arch: process.arch, node: process.version,
    pilot, seed, order, endpoint, serverModel, settings, hashes, scope, trial,
    panelHash: digest(JSON.stringify(trial)), inputHash: digest(JSON.stringify(clientInput(trial)))
  }
  const frozen = json(protocol)
  writeFileSync(join(dir, 'protocol.json'), frozen, { flag: 'wx' })
  console.log(dir, 'seed', seed, 'panel', protocol.panelHash)
  const runs = []
  for (const [i, pair] of order.entries()) {
    for (const host of pair) {
      const run = await runClient(dir, i + 1, host, pilot, trial)
      runs.push(run)
      writeFileSync(join(dir, run.round + '-' + host + '.json'), json(run))
      console.log('round', run.round, host, run.primary.correct + '/' + run.primary.count,
        'archive', run.archive.correct, 'follow-up cache', run.all.followUp.cacheRate, run.elapsedMs + 'ms')
    }
  }
  const rows = runs.flatMap(run => run.rows)
  const pi = results(rows.filter(r => r.host === 'pi'))
  const budingx = results(rows.filter(r => r.host === 'budingx'))
  const failures = rows.filter(r => !r.correct || r.leaked || r.host === 'budingx' && r.systemBody)
  const report = {
    protocolHash: digest(frozen), elapsedMs: Math.round(performance.now() - started),
    pi, budingx, rounds: runs.map(({ rows, ...summary }) => summary), failures
  }
  assert.deepEqual(versions(pilot), hashes, 'build or runner changed during the trial')
  assert.equal(readFileSync(join(dir, 'protocol.json'), 'utf8'), frozen)
  assert.deepEqual(await checkModel(), serverModel)
  writeFileSync(join(dir, 'report.json'), json(report))
  console.log('requests', rows.length, 'elapsed', report.elapsedMs + 'ms', 'failures', failures.length)
  assert.ok(runs.filter(r => r.host === 'pi').every(r => r.all.bm25Contexts > 0), 'no automatic BM25 context')
  assert.equal(pi.all.leaks + budingx.all.leaks, 0, 'foreign code observed')
  assert.equal(budingx.all.systemBodies, 0, 'budingx promoted memory to system')
}

if (import.meta.main) await main()
