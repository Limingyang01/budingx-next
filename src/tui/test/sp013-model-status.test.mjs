import assert from 'node:assert/strict'
import { rmSync } from 'node:fs'
import { test } from 'node:test'
import stringWidth from 'string-width'
import { createProfile, mergeSources } from '../dist/storage/profiles.js'
import { buildDiagnosticsPort } from '../dist/tui/diagnostics/port.js'
import { removeModel, resolveStartupConfig, saveModel, selectProfile } from '../dist/tui/model-management.js'
import { createAgentRuntime } from '../dist/tui/runtime.js'
import { agentFixture, scriptProvider } from './helpers/agent-fixture.mjs'
import { fixtureStores, frameWidths, mountTty } from './helpers/mount-tty.mjs'

const baseUrl = 'https://fixture.invalid/v1'
const effort = { current: () => 'medium', choices: ['low', 'medium', 'high'] }

test('模型列表只保留当前标记，退役热键无副作用，Enter 记住选择', async testContext => {
  const models = ['first', 'second'].map(model => createProfile({ label: model, model, baseUrl }))
  const attempts = []
  const ui = await mountTty(testContext, {
    config: { model: 'first', profileId: models[0].id, baseUrl },
    commandOverrides: {
      discoverModels: async () => { attempts.push('discover'); return [] },
      discoverModelMetadata: async () => [],
      probe: async () => { attempts.push('test'); return { ok: true } }
    }
  })
  testContext.after(() => rmSync(ui.root, { recursive: true, force: true }))
  const file = { version: 1, models, defaultModelId: models[0].id, unrelated: { keep: true } }
  ui.configStore.save(file)
  ui.credentialStore.set('unused', 'fixture.invalid', 'unused-fixture')
  await ui.send('/models\r')
  assert.doesNotMatch(ui.last(), /A 添加|T 测试|O 清理|S 设为|\[默认\]/)
  await ui.send('\x1b[B')
  for (const key of 'atossATO') {
    await ui.send(key)
    assert.match(ui.last(), /> second/)
    assert.equal(ui.config().model, 'first')
    assert.deepEqual(ui.configStore.load(), file)
    assert.deepEqual(attempts, [])
  }
  await ui.send('e')
  assert.doesNotMatch(ui.last(), /测试连接|启动默认/)
  await ui.send('\x1b')
  await ui.send('\r')
  assert.equal(ui.config().model, 'second')
  const saved = ui.configStore.load()
  assert.deepEqual(saved, { ...file, defaultModelId: models[1].id })
  assert.equal(resolveStartupConfig(saved, ui.credentialStore, [], {}).model, 'second')
  assert.equal(ui.credentialStore.list().length, 1)
  assert.doesNotMatch(ui.raw(), /unused-fixture/)
})

test('只保存、取消或切换失败都不改上次选择，保存并使用和删除替代项随重启生效', testContext => {
  const storage = fixtureStores()
  testContext.after(() => rmSync(storage.root, { recursive: true, force: true }))
  let config = { model: '', baseUrl, apiKey: '', timeoutMs: 1000, source: 'default' }
  const stores = { ...storage, getConfig: () => config, setConfig: next => { config = next } }
  const draft = { label: 'one', model: 'one', baseUrl, apiKey: '', tools: true }
  const restart = () => resolveStartupConfig(storage.configStore.load(), storage.credentialStore, [], {})
  const first = saveModel(stores, draft, false)
  assert.equal(restart().model, '')
  const second = saveModel(stores, { ...draft, label: 'two', model: 'two' }, true)
  assert.equal(restart().model, 'two')
  saveModel(stores, { ...draft, label: 'three', model: 'three' }, false)
  assert.equal(restart().model, 'two')
  assert.throws(() => selectProfile({ ...stores, configStore: { update() { throw Error('write failed') } } }, first))
  assert.equal(config.model, 'two')
  assert.equal(restart().model, 'two')
  removeModel(stores, second.id, first.id)
  assert.equal(config.model, 'one')
  assert.equal(restart().model, 'one')
  assert.throws(() => selectProfile(stores, second))
  assert.equal(config.model, 'one')
  removeModel(stores, first.id)
  assert.equal(restart().model, '')
})

test('开发启动覆盖默认模型时定位唯一同端点同模型，移动光标不切换密钥或档案', async testContext => {
  const defaultItem = createProfile({ label: 'default', model: 'default', baseUrl: 'https://other.invalid/v1' })
  const current = createProfile({ label: 'active-model', model: 'active-model', baseUrl })
  const other = createProfile({ label: 'other', model: current.model, baseUrl: baseUrl + '/other' })
  const file = { version: 1, models: [defaultItem, other, current], defaultModelId: defaultItem.id }
  const config = resolveStartupConfig(file, { get: () => assert.fail('不读取已存凭据') }, [], {
    BUDINGX_MODEL: current.model, BUDINGX_BASE_URL: baseUrl + '/', BUDINGX_API_KEY: 'fixture-env-key'
  })
  const ui = await mountTty(testContext, { config, columns: 90 })
  testContext.after(() => rmSync(ui.root, { recursive: true, force: true }))
  ui.configStore.save(file)
  await ui.send('/models\r')
  assert.match(ui.last(), /当前模型：active-model.*环境变量/)
  assert.match(ui.last(), /> active-model \[当前\]/)
  assert.doesNotMatch(ui.last(), /\[默认\]/)
  assert.doesNotMatch(ui.last(), /active-model · active-model/)
  await ui.send('\x1b[A')
  assert.match(ui.last(), /> other · active-model/)
  assert.match(ui.last(), /  active-model \[当前\]/)
  await ui.send('\x1b')
  assert.equal(ui.config().profileId, undefined)
  assert.equal(ui.config().apiKey, 'fixture-env-key')
  assert.doesNotMatch(ui.raw(), /fixture-env-key/)
})

test('同端点同名多档案不得猜测账号，未绑定模型单列，明确选择后只标一个当前项', async testContext => {
  const models = ['first', 'second'].map(label => createProfile({ label, model: 'same', baseUrl }))
  const ui = await mountTty(testContext, { config: { baseUrl, model: 'same', source: 'cli' } })
  testContext.after(() => rmSync(ui.root, { recursive: true, force: true }))
  ui.configStore.save({ version: 1, models, defaultModelId: null })
  await ui.send('/models\r')
  assert.match(ui.last(), /当前模型：same.*命令行.*未绑定档案/)
  assert.doesNotMatch(ui.last(), /· same \[当前\]/)
  await ui.send('\x1b[B\r')
  await ui.send('/models\r')
  assert.match(ui.last(), /> second · same \[当前\]/)
  assert.equal(ui.last().match(/\[当前\]/g)?.length, 1)
  assert.doesNotMatch(ui.last(), /未绑定档案/)
})

test('窄屏里共享组和长名称不挤掉当前标记', async testContext => {
  const models = ['one', 'two'].map(label => ({
    ...createProfile({ label, baseUrl, model: label + '-long-model-'.repeat(5) }),
    apiKeyRef: 'group:12345678-1234-1234-1234-123456789abc'
  }))
  const ui = await mountTty(testContext, { columns: 42, config: { model: models[1].model, baseUrl, profileId: models[1].id } })
  testContext.after(() => rmSync(ui.root, { recursive: true, force: true }))
  ui.configStore.save({ version: 1, models, defaultModelId: models[1].id })
  await ui.send('/models\r')
  assert.match(ui.last(), /> two.*\[当前\]/)
  assert.doesNotMatch(ui.last(), /\[默认\]/)
  assert.ok(frameWidths(ui.last(), stringWidth).every(size => size <= 42))
})

for (const fullScreen of [true, false]) {
  test('模型、推理强度和用量共用一行，长模型随窗口宽度收缩和恢复 fullScreen=' + fullScreen, async (testContext) => {
    const workspace = agentFixture({ mode: 'full_access' })
    testContext.after(() => rmSync(workspace.base, { recursive: true, force: true }))
    const { provider, calls } = scriptProvider([[
      { type: 'text_delta', text: 'answer' },
      { type: 'message_completed', finishReason: 'stop', usage: { inputTokens: 100, cacheReadTokens: 900 } }
    ]])
    const model = '长模型-' + '测试'.repeat(8)
    const ui = await mountTty(testContext, {
      strategy: fullScreen ? 'pixel' : 'ascii', fullScreen, columns: 140, provider,
      config: { model, apiKey: 'fixture-hidden-key' },
      commandOverrides: {
        permission: workspace.permission, effort,
        contextUsage: { usage: () => ({ source: 'provider', percentUsed: 32.8 }) }
      }
    })
    testContext.after(() => rmSync(ui.root, { recursive: true, force: true }))
    await ui.send('hello\r')
    await ui.waitFor(frame => !ui.session.isBusy && frame.includes('90.00%'))
    const mode = fullScreen ? '全自动' : 'Full auto'
    const indicator = fullScreen ? '⊙ 中' : '* medium'
    const cache = fullScreen ? '单次缓存命中 90.00%' : 'Cache hit 90.00% (last)'
    const footer = () => ui.last().trimEnd().split('\n').at(-1)
    const expected = model + ' · ' + indicator + ' · /effort · ' + cache + ' · ◔ 32.8%'
    assert.equal(calls[0].model, model)
    assert.ok(footer().startsWith(mode) && footer().endsWith(expected), footer())
    assert.equal(stringWidth(footer()), 140)
    for (const columns of [60, 40, 24]) {
      await ui.resize(columns)
      assert.ok(frameWidths(ui.last(), stringWidth).every(size => size <= columns), ui.last())
      assert.ok(footer().startsWith(mode), footer())
      assert.ok(footer().includes('长') && footer().includes(indicator), footer())
      assert.equal(ui.last().split('\n').filter(line => line.includes(indicator)).length, 1)
    }
    await ui.resize(140)
    assert.ok(footer().endsWith(expected), footer())
    assert.doesNotMatch(ui.raw(), /fixture-hidden-key/)
  })
}

test('/models 列表确认记住选择，并同步底栏和下一次请求', async (testContext) => {
  const models = Array.from({ length: 10 }, (_, index) => createProfile({
    label: 'work-' + index, model: 'model-' + index, baseUrl
  }))
  const { provider, calls } = scriptProvider([])
  const ui = await mountTty(testContext, {
    fullScreen: true, provider, commandOverrides: { effort },
    config: { baseUrl, profileId: models[8].id, model: models[8].model }
  })
  testContext.after(() => rmSync(ui.root, { recursive: true, force: true }))
  ui.configStore.save({ version: 1, models, defaultModelId: models[8].id })
  await ui.send('/models\r')
  await ui.send('\x1b[B\r')
  await ui.send('/models\r')
  assert.match(ui.last(), /> work-9 · model-9 \[当前\]/)
  assert.doesNotMatch(ui.last(), /\[默认\]/)
  assert.equal(ui.configStore.load().defaultModelId, models[9].id)
  await ui.send('\x1b[A\r')
  assert.match(ui.last(), /model-8 · ⊙ 中 · \/effort/)
  await ui.send('hello\r')
  await ui.waitFor(() => calls.length === 1 && !ui.session.isBusy)
  assert.equal(calls[0].model, 'model-8')
  await ui.send('/models\r')
  assert.match(ui.last(), /> work-8 · model-8 \[当前\]/)
  assert.equal(ui.configStore.load().defaultModelId, models[8].id)
})

for (const override of [{ BUDINGX_MODEL: 'env-model' }, { BUDINGX_BASE_URL: 'https://fixture.invalid/other' }]) {
  test('启动覆盖后旧档案不能标为当前，编辑或删除它也不能切走会话 ' + Object.keys(override)[0], async (testContext) => {
    const saved = createProfile({ label: 'work', model: 'saved-model', baseUrl })
    const config = mergeSources({
      args: [], env: override, file: { profileId: saved.id, model: saved.model, baseUrl }
    })
    const ui = await mountTty(testContext, { config })
    testContext.after(() => rmSync(ui.root, { recursive: true, force: true }))
    ui.configStore.save({ version: 1, models: [saved], defaultModelId: saved.id })
    await ui.send('/models\r')
    assert.doesNotMatch(ui.last(), /work · saved-model \[当前\]/)
    assert.doesNotMatch(ui.last(), /\[默认\]/)
    assert.ok(ui.last().includes('当前模型：' + config.model))
    let current = config
    const stores = { ...ui, getConfig: () => current, setConfig: next => { current = next } }
    saveModel(stores, { ...saved, model: 'edited', apiKey: '', tools: false }, false)
    assert.deepEqual(current, config)
    removeModel(stores, saved.id)
    assert.deepEqual(current, config)
  })
}

test('切换档案同步协议和视觉能力，切回旧档案清除上一个模型的设置', context => {
  let config = { model: '', baseUrl, timeoutMs: 1500 }
  const storage = fixtureStores()
  context.after(() => rmSync(storage.root, { recursive: true, force: true }))
  const stores = { ...storage, getConfig: () => config, setConfig: next => { config = next } }
  const direct = createProfile({ label: 'direct', model: 'alpha', baseUrl, protocol: 'anthropic', vision: false })
  const legacy = createProfile({ label: 'legacy', model: 'beta', baseUrl })
  storage.configStore.save({ version: 1, models: [direct, legacy] })
  selectProfile(stores, direct)
  assert.equal(config.protocol, 'anthropic')
  assert.equal(config.vision, false)
  selectProfile(stores, legacy)
  assert.equal(config.protocol, undefined)
  assert.equal(config.vision, undefined)
  assert.equal(config.timeoutMs, 1500)
})

test('resolveSnapshot 拒绝残留的默认档案 ID，模型能力和上下文窗口跟随实际配置', async (testContext) => {
  const { root, configStore, credentialStore } = fixtureStores()
  const profile = createProfile({ label: 'work', model: 'default-model', baseUrl, tools: true, vision: false, contextWindow: 76543 })
  configStore.save({ version: 1, models: [profile] })
  let config = mergeSources({
    args: ['--model', 'cli-model'], env: {}, file: { profileId: profile.id, model: profile.model, baseUrl }
  })
  const { provider } = scriptProvider([])
  const runtime = createAgentRuntime({
    cwd: root, home: root, configStore, provider, getConfig: () => config,
    approval: { request: async () => assert.fail('unexpected approval') }
  })
  testContext.after(() => {
    runtime.session.dispose()
    rmSync(root, { recursive: true, force: true })
  })
  function nextSnapshot() {
    const finished = Promise.withResolvers()
    let started
    const unsubscribe = runtime.session.on(event => {
      if (event.type === 'turn_started') started = event.snapshot
      if (event.type === 'turn_finalized') {
        unsubscribe()
        finished.resolve(started)
      }
    })
    runtime.session.submit('check model')
    return finished.promise
  }
  const snapshot = await nextSnapshot()
  assert.equal(snapshot.model, 'cli-model')
  assert.equal(snapshot.modelId, 'session')
  assert.deepEqual(snapshot.capabilities, { tools: false })
  assert.notEqual(runtime.contextUsage.usage().maxTokens, profile.contextWindow)
  const status = buildDiagnosticsPort({
    runtime, configStore, getConfig: () => config, home: root, cwd: root, version: 'fixture'
  }).statusInput()
  assert.equal(status.model, snapshot.model)
  assert.equal(status.profileLabel, undefined)
  assert.equal(status.config.tools, false)
  config = resolveStartupConfig(configStore.load(), credentialStore, [], { BUDINGX_API_KEY: 'fixture-env-key' })
  const bound = await nextSnapshot()
  assert.equal(bound.modelId, profile.id)
  assert.deepEqual(bound.capabilities, { tools: true, vision: false })
  assert.equal(runtime.contextUsage.usage().maxTokens, profile.contextWindow)
})

test('启动密钥绑定完整端点，仅覆盖密钥保留原档案，兼容旧档案末尾斜线', () => {
  const profile = createProfile({ label: 'work', model: 'alpha', baseUrl, protocol: 'anthropic', vision: false })
  const file = { version: 1, models: [{ ...profile, baseUrl: baseUrl + '/' }] }
  const credentialStore = { get: () => 'fixture-file-key' }
  const legacy = resolveStartupConfig(file, credentialStore, [], {})
  assert.equal(legacy.profileId, profile.id)
  assert.equal(legacy.apiKey, 'fixture-file-key')
  assert.equal(legacy.protocol, 'anthropic')
  const external = resolveStartupConfig(file, credentialStore, [], { BUDINGX_API_KEY: 'fixture-env-key' })
  assert.equal(external.apiKey, 'fixture-env-key')
  assert.equal(external.profileId, profile.id)
  assert.equal(external.protocol, 'anthropic')
  assert.equal(external.vision, false)
  const otherModel = resolveStartupConfig(file, credentialStore, ['--model', 'override'], {})
  assert.equal(otherModel.profileId, undefined)
  assert.equal(otherModel.vision, undefined)
  const different = resolveStartupConfig(file, credentialStore, ['--base-url', 'https://fixture.invalid/other'], {})
  assert.equal(different.apiKey, '')
  assert.equal(different.profileId, undefined)
  assert.equal(different.protocol, undefined)
})

test('环境密钥优先，编辑当前档案和重选均不覆盖或持久化它，换档案使用对应密钥', testContext => {
  const { root, configStore, credentialStore } = fixtureStores()
  testContext.after(() => rmSync(root, { recursive: true, force: true }))
  const profile = createProfile({
    label: 'work', model: 'alpha', baseUrl, protocol: 'anthropic', tools: true, vision: true, contextWindow: 76543
  })
  const other = createProfile({ label: 'other', model: 'alpha', baseUrl })
  configStore.save({ version: 1, models: [profile, other], defaultModelId: profile.id })
  credentialStore.set(profile.id, 'fixture.invalid', 'fixture-saved-key')
  credentialStore.set(other.id, 'fixture.invalid', 'fixture-other-key')
  const env = { BUDINGX_API_KEY: 'fixture-env-key' }
  let current = resolveStartupConfig(configStore.load(), credentialStore, ['--model', 'alpha'], env)
  const stores = { configStore, credentialStore, getConfig: () => current, setConfig: next => { current = next } }
  const saved = saveModel(stores, {
    ...profile, label: 'renamed', tools: true, apiKey: '', contextWindow: '76543'
  }, false)
  assert.equal(current.apiKey, env.BUDINGX_API_KEY)
  selectProfile(stores, saved)
  assert.equal(current.apiKey, env.BUDINGX_API_KEY)
  assert.equal(current.profileId, profile.id)
  assert.equal(current.protocol, 'anthropic')
  assert.equal(current.vision, true)
  assert.equal(saved.capabilities.tools, true)
  assert.equal(saved.contextWindow, 76543)
  assert.equal(credentialStore.get(profile.id, 'fixture.invalid'), 'fixture-saved-key')
  assert.doesNotMatch(JSON.stringify([configStore.load(), credentialStore.load()]), /fixture-env-key/)
  selectProfile(stores, other)
  assert.equal(current.apiKey, 'fixture-other-key')
})
