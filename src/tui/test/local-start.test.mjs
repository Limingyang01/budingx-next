import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs'
import { ConfigStore } from '../dist/storage/config-store.js'
import { CredentialStore } from '../dist/storage/credentials.js'
import { createProfile } from '../dist/storage/profiles.js'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'

const manifest = JSON.parse(
  readFileSync(new URL('../../../package.json', import.meta.url), 'utf8')
)
const cli = fileURLToPath(new URL('../dist/tui/cli.js', import.meta.url))
const preload = new URL('../../../scripts/local-env.mjs', import.meta.url).href
const configNames = ['BUDINGX_BASE_URL', 'BUDINGX_MODEL', 'BUDINGX_API_KEY']

function run(file, overrides = {}, production = false, dir = mkdtempSync(join(tmpdir(), 'budingx-local-start-')), input = '/config\n/exit\n') {
  if (file !== undefined) writeFileSync(join(dir, '.env.e2e.local'), file)
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([name]) => !configNames.includes(name))
  )
  Object.assign(env, { HOME: dir, USERPROFILE: dir }, overrides)
  const [command, ...args] = manifest.scripts.start.split(/\s+/)
  assert.equal(command, 'node')
  return spawnSync(
    process.execPath,
    production ? [cli] : args.map(arg => arg === 'src/tui/dist/tui/cli.js' ? cli :
      arg === './scripts/local-env.mjs' ? preload : arg),
    {
      cwd: dir,
      env,
      input,
      encoding: 'utf8',
      timeout: 10000
    }
  )
}

test('跨进程选择的档案优先于开发文件，不串用开发密钥；显式环境覆盖不改变记忆', context => {
  const home = mkdtempSync(join(tmpdir(), 'budingx-restart-'))
  context.after(() => rmSync(home, { recursive: true, force: true }))
  const models = ['first', 'second'].map(model => createProfile({ label: model, model, baseUrl: 'https://fixture.invalid/v1' }))
  const store = new ConfigStore(join(home, '.budingx', 'config.json'))
  store.save({ version: 1, models, defaultModelId: null })
  const credentials = new CredentialStore(join(home, '.budingx', 'credentials.json'))
  credentials.set(models[1].id, 'fixture.invalid', 'fixture-saved-1234')
  credentials.set('unused', 'fixture.invalid', 'fixture-unused-5678')
  const local = 'BUDINGX_BASE_URL=https://local.invalid/v1\nBUDINGX_MODEL=from-file\nBUDINGX_API_KEY=fixture-file-8765\n'
  const choose = run(local, {}, false, home, '/model second\n/exit\n')
  assert.equal(choose.status, 0, choose.stderr)
  assert.doesNotMatch(choose.stderr, /Orphan credentials|use O/)
  assert.equal(store.load().defaultModelId, models[1].id)
  for (const production of [true, false]) {
    const next = run(undefined, {}, production, home)
    assert.equal(next.status, 0, next.stderr)
    assert.match(next.stdout, /second/)
    assert.match(next.stdout, /fixture\.invalid/)
    assert.match(next.stdout, /1234/)
    assert.doesNotMatch(next.stdout + next.stderr, /from-file|8765|fixture-saved|fixture-unused/)
  }
  const explicit = run(undefined, { BUDINGX_MODEL: 'manual' }, false, home)
  assert.match(explicit.stdout, /manual/)
  assert.equal(store.load().defaultModelId, models[1].id)
  assert.equal(credentials.list().length, 2)
})

test('本地 start 自动读取 e2e 模型配置且不回显密钥', () => {
  const result = run(
    'BUDINGX_BASE_URL=https://fixture.invalid/v1\nBUDINGX_MODEL=local-model\nBUDINGX_API_KEY=fixture-private-key\n'
  )
  assert.equal(result.status, 0, result.stderr)
  assert.match(result.stdout, /local-model/)
  assert.match(result.stdout, /https:\/\/fixture.invalid\/v1/)
  assert.equal((result.stdout + result.stderr).includes('fixture-private-key'), false)
})

test('缺少本地文件时继续使用显式环境配置', () => {
  const result = run(undefined, {
    BUDINGX_MODEL: 'explicit-model',
    BUDINGX_BASE_URL: 'https://explicit.invalid/v1'
  })
  assert.equal(result.status, 0, result.stderr)
  assert.match(result.stdout, /explicit-model/)
})

test('显式环境配置优先于本地文件', () => {
  const result = run('BUDINGX_MODEL=file-model\n', { BUDINGX_MODEL: 'explicit-model' })
  assert.equal(result.status, 0, result.stderr)
  assert.match(result.stdout, /explicit-model/)
  assert.equal(result.stdout.includes('file-model'), false)
})

test('正式产品入口不自动读取 cwd 的 e2e 文件', () => {
  const result = run(
    'BUDINGX_MODEL=should-not-load\nBUDINGX_API_KEY=fixture-private-key\n',
    {},
    true
  )
  assert.equal(result.status, 0, result.stderr)
  assert.equal(result.stdout.includes('should-not-load'), false)
  assert.equal((result.stdout + result.stderr).includes('fixture-private-key'), false)
})
