import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { readFileSync, realpathSync, renameSync, writeFileSync } from 'node:fs'
import { mkdir, mkdtemp, readFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

const linkedFixture = fileURLToPath(new URL('../../src/computer/test/fixtures/temporary-note-window.cs', import.meta.url))

function validateRoot(root) {
  const path = realpathSync(root ?? '')
  assert(dirname(path).toLowerCase() === realpathSync(tmpdir()).toLowerCase() &&
    /^sp013-cli-[A-Za-z0-9]+$/.test(basename(path)), 'SP013_ISOLATED_TEMP_REQUIRED')
  return path
}

async function prepare() {
  assert.equal(process.platform, 'win32')
  const root = await mkdtemp(join(tmpdir(), 'sp013-cli-'))
  const home = join(root, 'profile')
  const fixtureDir = join(root, 'fixture')
  await Promise.all([mkdir(home), mkdir(fixtureDir)])
  const suffix = randomBytes(6).toString('hex')
  const executable = join(fixtureDir, 'sp013-test-note-' + suffix + '.exe')
  const marker = 'SP013-CLI-' + suffix.toUpperCase()
  const csc = join(process.env.SystemRoot, 'Microsoft.NET', 'Framework', 'v4.0.30319', 'csc.exe')
  const { ConfigStore } = await import('../../src/tui/dist/storage/config-store.js')
  const { createProfile } = await import('../../src/tui/dist/storage/profiles.js')
  const store = new ConfigStore(join(home, '.budingx', 'config.json'))
  const profile = createProfile({
    label: 'SP013 real CLI tools', model: 'model-from-env-file',
    baseUrl: 'https://fixture.invalid/v1', tools: true, vision: false
  })
  store.update(config => {
    config.models.push(profile)
    config.defaultModelId = profile.id
  })
  await promisify(execFile)(csc, [
    '/nologo', '/target:winexe', '/reference:System.Windows.Forms.dll', '/reference:System.Drawing.dll',
    '/out:' + executable, linkedFixture
  ], { windowsHide: true, timeout: 15000 })
  const fixture = { root, home, fixtureDir, executable, marker, windowTitle: 'SP013 Temporary Note A' }
  writeFileSync(join(root, 'setup.json'), JSON.stringify(fixture) + '\n', { flag: 'wx' })
  process.stdout.write(JSON.stringify(fixture) + '\n')
}

function setup(root) {
  const record = JSON.parse(readFileSync(join(root, 'setup.json'), 'utf8'))
  assert(record.root === root && record.home === join(root, 'profile') &&
    record.fixtureDir === join(root, 'fixture') && /^SP013-CLI-[A-F0-9]{12}$/.test(record.marker), 'SP013_SETUP_INVALID')
  return record
}

async function relay(root) {
  const { marker } = setup(root)
  const env = process.env
  const base = URL.parse(env.BUDINGX_BASE_URL ?? '')
  assert(base?.protocol === 'https:' && !base.username && !base.password && !base.search && !base.hash,
    'SP013_CONFIGURED_HTTPS_PROVIDER_REQUIRED')
  const endpoint = base.href.replace(/\/$/, '') + '/chat/completions'
  const priorRequests = Number(env.BUDINGX_SP013_CLI_PRIOR_REQUESTS)
  const priorUsd = Number(env.BUDINGX_SP013_CLI_PRIOR_USD)
  const cap = Math.min(8, Number(env.BUDINGX_E2E_MAX_REQUESTS) - priorRequests)
  const ceiling = Number(env.BUDINGX_E2E_BUDGET_USD) - priorUsd
  const price = Math.max(0.01, Number(env.BUDINGX_E2E_PRICE_PER_1K_TOKENS || 0))
  const tokens = Math.min(256, Number(env.BUDINGX_E2E_MAX_TOKENS))
  assert(Number.isSafeInteger(priorRequests) && priorRequests >= 0 && Number.isFinite(priorUsd) && priorUsd >= 0 &&
    Number.isSafeInteger(cap) && cap > 0 && Number.isFinite(ceiling) && ceiling > 0 &&
    Number.isFinite(price) && Number.isSafeInteger(tokens) && tokens > 0, 'SP013_BUDGET_REQUIRED')
  const file = join(root, 'cli-provider-budget.json')
  const receipt = { requests: 0, reservedTokens: 0, estimatedUsd: 0, statuses: [] }
  writeFileSync(file, JSON.stringify(receipt) + '\n', { flag: 'wx', mode: 0o600 })
  const save = () => {
    const temporary = file + '.tmp'
    writeFileSync(temporary, JSON.stringify(receipt) + '\n', 'utf8')
    renameSync(temporary, file)
  }
  const prefix = '/sp013-' + randomBytes(20).toString('hex') + '/v1'
  let inFlight = false
  const server = createServer(async (request, response) => {
    if (request.method !== 'POST' || request.url !== prefix + '/chat/completions') {
      response.writeHead(404).end()
      return
    }
    if (inFlight) {
      response.writeHead(429).end()
      return
    }
    inFlight = true
    const abort = new AbortController()
    response.once('close', () => abort.abort())
    let dispatched = false
    try {
      const authorization = request.headers.authorization
      assert(typeof authorization === 'string' && /^Bearer [^\s]+$/.test(authorization))
      let bytes = 0
      const chunks = []
      for await (const chunk of request) {
        bytes += chunk.length
        assert(bytes <= 2 * 1024 * 1024)
        chunks.push(chunk)
      }
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8'))
      assert(body.model === env.BUDINGX_MODEL && Array.isArray(body.messages) && body.messages.some(message =>
        message.role === 'user' && typeof message.content === 'string' && message.content.includes(marker)) &&
        (body.tools === undefined || (body.tools.length === 1 &&
        body.tools[0].function?.name === 'Computer')))
      const key = Object.hasOwn(body, 'max_completion_tokens') ? 'max_completion_tokens' : 'max_tokens'
      const output = body[key]
      body[key] = Number.isSafeInteger(output) && output > 0 ? Math.min(output, tokens) : tokens
      const payload = JSON.stringify(body)
      const reserved = receipt.reservedTokens + Buffer.byteLength(payload, 'utf8') + body[key]
      const cost = reserved * price / 1000
      if (receipt.requests >= cap || cost > ceiling) {
        response.writeHead(429).end()
        return
      }
      abort.signal.throwIfAborted()
      receipt.requests++
      receipt.reservedTokens = reserved
      receipt.estimatedUsd = cost
      save()
      dispatched = true
      const upstream = await fetch(endpoint, {
        method: 'POST', headers: { authorization, 'content-type': 'application/json' },
        body: payload, redirect: 'error', signal: AbortSignal.any([abort.signal, AbortSignal.timeout(45000)])
      })
      receipt.statuses.push(upstream.status)
      save()
      response.writeHead(upstream.status, { 'content-type': upstream.headers.get('content-type') ?? 'application/json' })
      if (upstream.body) await pipeline(Readable.fromWeb(upstream.body), response)
      else response.end()
    } catch {
      if (!response.headersSent) response.writeHead(dispatched ? 502 : 400).end()
      else response.destroy()
    } finally {
      inFlight = false
    }
  })
  await new Promise((done, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', done)
  })
  const address = { baseUrl: 'http://127.0.0.1:' + server.address().port + prefix }
  writeFileSync(join(root, 'relay.json'), JSON.stringify(address) + '\n', { flag: 'wx', mode: 0o600 })
  process.stdout.write('SP013 loopback model relay ready.\n')
}

async function verify(root) {
  const { fixtureDir, marker } = setup(root)
  const [typed, recorded, report] = await Promise.all([
    readFile(join(fixtureDir, 'typed.txt'), 'utf8'),
    readFile(join(fixtureDir, 'records.txt'), 'utf8'),
    readFile(join(root, 'cli-provider-budget.json'), 'utf8').then(JSON.parse)
  ])
  assert(typed === marker && recorded === marker + '\r\n', 'SP013_FIXTURE_RECEIPT_NOT_EXACT')
  assert(report.requests > 0 && report.statuses.length === report.requests &&
    report.statuses.every(status => status === 200), 'SP013_REAL_PROVIDER_NOT_VERIFIED')
  process.stdout.write(JSON.stringify({ verified: true, recordedOnce: true, ...report }) + '\n')
}

if (process.argv[2] === 'prepare') await prepare()
else if (process.argv[2] === 'relay') await relay(validateRoot(process.argv[3]))
else if (process.argv[2] === 'verify') await verify(validateRoot(process.argv[3]))
else throw Error('Usage: node scripts/eval/computer-use-cli-start.mjs prepare | relay <temp path> | verify <temp path>')
