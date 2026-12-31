import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { runCommand } from '../dist/tui/commands.js'
import { ConfigStore } from '../dist/storage/config-store.js'
import { CredentialStore } from '../dist/storage/credentials.js'
import { createProfile } from '../dist/storage/profiles.js'

function context(lang) {
  const home = mkdtempSync(join(tmpdir(), 'budingx-commands-zh-'))
  mkdirSync(join(home, '.budingx'), { recursive: true })
  const configStore = new ConfigStore(join(home, '.budingx', 'config.json'))
  const credentialStore = new CredentialStore(join(home, '.budingx', 'credentials.json'))
  const cleared = []
  const config = {
    baseUrl: 'https://api.example.test/v1',
    model: 'model-one',
    apiKey: 'sk-secret-value',
    timeoutMs: 120000,
    source: 'env'
  }
  return {
    configStore,
    cleared,
    config,
    ctx: {
      session: { clearHistory: () => cleared.push(true) },
      configStore,
      credentialStore,
      getConfig: () => config,
      setConfig: (next) => Object.assign(config, next),
      exit: () => {},
      ...(lang ? { lang } : {})
    }
  }
}

test('zh：/help 与 /clear 与未知命令回显中文', async () => {
  const { ctx } = context('zh')
  const help = await runCommand('/help', ctx)
  assert.match(help.message, /命令：/)
  assert.match(help.message, /\/models/)
  const clear = await runCommand('/clear', ctx)
  assert.equal(clear.message, '会话已清空（项目规则保留）')
  const unknown = await runCommand('/nope', ctx)
  assert.equal(unknown.error, '未知命令；使用 /help')
})

test('zh：/models 在管道列出档案，隐藏密钥并保留会话', async () => {
  const { ctx, configStore, cleared } = context('zh')
  const profile = createProfile({
    label: 'second',
    baseUrl: 'https://api.example.test/v1',
    model: 'model-two'
  })
  configStore.save({ version: 1, models: [profile] })
  const outcome = await runCommand('/models', ctx)
  assert.match(outcome.message, /second — model-two/)
  assert.doesNotMatch(outcome.message, /sk-secret-value|…alue/)
  assert.equal(cleared.length, 0)
})

test('zh：/models 使用说明和已移除命令反馈', async () => {
  const { ctx } = context('zh')
  assert.match((await runCommand('/models extra', ctx)).error, /用法：\/models/)
  assert.match((await runCommand('/provider add', ctx)).error, /未知命令/)
})

test('默认（无 lang）保持英文，管道/机器面不受中文化影响', async () => {
  const { ctx } = context()
  const clear = await runCommand('/clear', ctx)
  assert.equal(clear.message, 'Conversation cleared (project rules kept)')
  const help = await runCommand('/help', ctx)
  assert.match(help.message, /Commands:/)
})
