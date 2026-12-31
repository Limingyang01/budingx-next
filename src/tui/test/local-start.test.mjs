import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs'
import { ConfigStore } from '../dist/storage/config-store.js'
import { CredentialStore } from '../dist/storage/credentials.js'
import { createProfile, profileHost } from '../dist/storage/profiles.js'
import { mountTty } from './helpers/mount-tty.mjs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { execFile } from 'node:child_process'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { promisify } from 'node:util'

const execute = promisify(execFile)

const manifest = JSON.parse(
  readFileSync(new URL('../../../package.json', import.meta.url), 'utf8')
)
const cli = fileURLToPath(new URL('../dist/tui/cli.js', import.meta.url))
const preload = new URL('../../../scripts/local-env.mjs', import.meta.url).href
const configNames = ['BUDINGX_BASE_URL', 'BUDINGX_MODEL', 'BUDINGX_API_KEY']

async function fixture(t) {
  const home = mkdtempSync(join(tmpdir(), 'budingx-local-start-'))
  const requests = []
  const server = createServer(async (req, res) => {
    let body = ''
    for await (const chunk of req) body += chunk
    requests.push({ model: JSON.parse(body).model, path: req.url, auth: req.headers.authorization })
    res.writeHead(200, { 'Content-Type': 'text/event-stream' })
    res.end('data: {"choices":[{"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n')
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => {
    server.closeAllConnections()
    server.close()
    rmSync(home, { recursive: true, force: true })
  })
  const baseUrl = 'http://127.0.0.1:' + server.address().port + '/v1'
  const [command, ...args] = manifest.scripts.start.split(/\s+/)
  assert.equal(command, 'node')
  const devArgs = args.map(arg => arg === 'src/tui/dist/tui/cli.js' ? cli :
    arg === './scripts/local-env.mjs' ? preload : arg)
  async function run(overrides = {}, production = false) {
    const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !configNames.includes(name)))
    Object.assign(env, { HOME: home, USERPROFILE: home }, overrides)
    const entry = production ? [cli] : devArgs
    const { stdout, stderr } = await execute(process.execPath, [...entry, '--prompt', 'probe'], {
      cwd: home, env, timeout: 10000, windowsHide: true
    })
    assert.match(stdout, /ok/)
    assert.doesNotMatch(stdout + stderr, /fixture-|Orphan credentials|use O/)
    return requests.at(-1)
  }
  function local(contents) {
    writeFileSync(join(home, '.env.e2e.local'), 'BUDINGX_BASE_URL=' + baseUrl + '/dev\n' + contents)
  }
  return { home, baseUrl, local, run, requests }
}

test('跨进程选择的档案优先于开发文件，不串用开发密钥；显式环境覆盖不改变记忆', async t => {
  const { home, baseUrl, local, run } = await fixture(t)
  const models = ['first', 'second'].map(model => createProfile({ label: model, model, baseUrl }))
  const configStore = new ConfigStore(join(home, '.budingx', 'config.json'))
  configStore.save({ version: 1, models, defaultModelId: null })
  const credentialStore = new CredentialStore(join(home, '.budingx', 'credentials.json'))
  credentialStore.set(models[1].id, profileHost(models[1]), 'fixture-saved-1234')
  credentialStore.set('unused', 'fixture.invalid', 'fixture-unused-5678')
  local('BUDINGX_MODEL=from-file\nBUDINGX_API_KEY=fixture-file-8765\n')
  const ui = await mountTty(t, { commandOverrides: { configStore, credentialStore } })
  t.after(() => rmSync(ui.root, { recursive: true, force: true }))
  await ui.send('/models\r')
  await ui.send('\x1b[B\r')
  assert.equal(configStore.load().defaultModelId, models[1].id)
  for (const production of [true, false]) {
    assert.deepEqual(await run({}, production), {
      model: 'second', path: '/v1/chat/completions', auth: 'Bearer fixture-saved-1234'
    })
  }
  const explicit = await run({ BUDINGX_MODEL: 'manual' })
  assert.equal(explicit.model, 'manual')
  assert.equal(configStore.load().defaultModelId, models[1].id)
  assert.equal(credentialStore.list().length, 2)
})

test('本地 start 自动读取 e2e 模型配置且不回显密钥', async t => {
  const { local, run } = await fixture(t)
  local('BUDINGX_MODEL=local-model\nBUDINGX_API_KEY=fixture-private-key\n')
  assert.deepEqual(await run(), {
    model: 'local-model', path: '/v1/dev/chat/completions', auth: 'Bearer fixture-private-key'
  })
})

test('缺少本地文件时继续使用显式环境配置', async t => {
  const { baseUrl, run } = await fixture(t)
  const request = await run({ BUDINGX_MODEL: 'explicit-model', BUDINGX_BASE_URL: baseUrl })
  assert.equal(request.model, 'explicit-model')
})

test('显式环境配置优先于本地文件', async t => {
  const { local, run } = await fixture(t)
  local('BUDINGX_MODEL=file-model\n')
  assert.equal((await run({ BUDINGX_MODEL: 'explicit-model' })).model, 'explicit-model')
})

test('正式产品入口忽略 cwd 的 e2e 文件，缺模型时给出可用的启动参数', async t => {
  const { local, run, requests } = await fixture(t)
  local('BUDINGX_MODEL=should-not-load\nBUDINGX_API_KEY=fixture-private-key\n')
  await assert.rejects(run({}, true), error => {
    assert.equal(error.code, 1)
    assert.match(error.stderr, /--model/)
    assert.doesNotMatch(error.stdout + error.stderr, /should-not-load|fixture-private-key|\/model\b/)
    return true
  })
  assert.equal(requests.length, 0)
})
