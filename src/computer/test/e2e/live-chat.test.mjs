import assert from 'node:assert/strict'
import { spawn, execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import { createAgentRuntime } from '../../../tui/dist/tui/runtime.js'
import { createOpenAiProvider } from '../../../tui/dist/provider/openai.js'
import { ConfigStore } from '../../../tui/dist/storage/config-store.js'
import { createProfile } from '../../../tui/dist/storage/profiles.js'

const live = process.platform === 'win32' && process.env.BUDINGX_LIVE_CHAT_FIXTURE === '1'

test('live provider controls an owner-drawn isolated local chat from natural language', {
  skip: !live, timeout: 300000
}, async t => {
  const { BUDINGX_MODEL: model, BUDINGX_BASE_URL: baseUrl, BUDINGX_API_KEY: apiKey } = process.env
  assert.ok(model && apiKey && baseUrl && new URL(baseUrl).protocol === 'https:')
  const ceiling = Math.min(10, Number(process.env.BUDINGX_E2E_BUDGET_USD))
  const price = Math.max(0.01, Number(process.env.BUDINGX_E2E_PRICE_PER_1K_TOKENS || 0))
  const prior = Number(process.env.BUDINGX_LIVE_CHAT_PRIOR_USD || 0)
  assert.ok(ceiling > prior && prior >= 0 && Number.isFinite(price))
  const home = mkdtempSync(join(tmpdir(), 'budingx-chat-fixture-'))
  const cwd = join(home, 'project')
  const root = join(home, '.budingx')
  mkdirSync(cwd)
  mkdirSync(root)
  const exe = join(home, 'ChatFixture.exe')
  const csc = join(process.env.SystemRoot, 'Microsoft.NET', 'Framework', 'v4.0.30319', 'csc.exe')
  const source = fileURLToPath(new URL('../fixtures/search-chat.cs', import.meta.url))
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) =>
    /^(PATH|PATHEXT|SYSTEMROOT|WINDIR|COMSPEC|TEMP|TMP|PROGRAMFILES|PROGRAMDATA)$/i.test(name)))
  Object.assign(env, { USERPROFILE: home, HOME: home, APPDATA: home, LOCALAPPDATA: home })
  let child, exited, run
  t.after(async () => {
    try {
      if (run) {
        await run.computer('stop')
        run.session.dispose()
        await run.shutdownTracing?.()
      }
    } finally {
      if (child?.pid && child.exitCode === null) child.kill()
      if (child?.pid) await exited
      rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    }
  })
  execFileSync(csc, ['/nologo', '/target:winexe', '/reference:System.Windows.Forms.dll',
    '/reference:System.Drawing.dll', '/out:' + exe, source], { env, windowsHide: true })
  child = spawn(exe, [home], { env, stdio: 'ignore' })
  exited = new Promise(resolve => child.once('exit', resolve))
  for (let i = 0; i < 160 && !existsSync(join(home, 'ready')); i++) await delay(50)
  assert.ok(existsSync(join(home, 'ready')), 'fixture startup failed')
  writeFileSync(join(root, 'computer.json'), JSON.stringify({ schemaVersion: 1, enabled: true,
    applicationPermissions: [{ path: exe.toLowerCase(), enabled: true }] }))
  const store = new ConfigStore(join(root, 'config.json'))
  const profile = createProfile({ label: 'Live desktop test', baseUrl, model, tools: true })
  store.save({ version: 1, models: [profile], defaultModelId: profile.id })
  assert.equal(store.load().models[0].capabilities.vision, undefined)
  const events = () => existsSync(join(home, 'events.txt')) ?
    readFileSync(join(home, 'events.txt'), 'utf8').trim().split(/\r?\n/) : []
  let calls = 0
  let estimated = prior
  let reserved = 0
  const provider = createOpenAiProvider({
    baseUrl, apiKey, limits: { maxAttempts: 2, connectTimeoutMs: 45000, idleStreamTimeoutMs: 60000 },
    fetchImpl: async (url, init) => {
      assert.equal(new URL(url).origin, new URL(baseUrl).origin)
      const body = JSON.parse(init.body)
      assert.equal(body.model, model)
      const tools = body.tools?.map(tool => tool.function.name) ?? []
      assert.ok(tools.every(name => name === 'Computer' || name.startsWith('windows_computer_use_')))
      if (!calls) assert.ok(tools.includes('Computer'))
      const images = body.messages.flatMap(m => Array.isArray(m.content) ? m.content : []).filter(p => p.type === 'image_url')
      body.max_completion_tokens = 512
      const size = Buffer.byteLength(JSON.stringify(body).replace(/data:image[^"]+/g, ''))
      reserved = (size + images.length * 4096 + 1024) * price / 1000
      assert.ok(++calls <= 18 && estimated + reserved <= ceiling, 'local test budget reached')
      estimated += reserved
      const response = await fetch(url, { ...init, body: JSON.stringify(body), redirect: 'error' })
      console.log('model', calls, response.status, 'images', images.length)
      return response
    }
  })
  run = createAgentRuntime({
    home, cwd, configStore: store, mode: 'full_access', maxIterations: 14, computerBackend: 'wincu',
    provider: {
      preserveToolReasoning: provider.preserveToolReasoning,
      async *stream(request) {
        let usage
        for await (const e of provider.stream(request)) {
          if (e.usage) usage = e.usage
          if (e.type === 'message_completed' && usage) {
            estimated += ((usage.inputTokens ?? 0) + (usage.cacheReadTokens ?? 0) +
              (usage.cacheWriteTokens ?? 0) + (usage.outputTokens ?? 0)) * price / 1000 - reserved
          }
          yield e
        }
      }
    },
    getConfig: () => ({ profileId: profile.id, baseUrl, model, apiKey: '', timeoutMs: 45000, source: 'file' }),
    approval: { request: async () => ({ outcome: 'deny', via: 'policy' }) },
    onTraceReceipt: r => console.log('trace', r.traceId, r.sent)
  })
  const start = Date.now()
  const final = await new Promise(resolve => {
    const timer = setTimeout(() => run.session.interrupt('user'), 240000)
    const off = run.session.on(e => {
      if (e.type === 'tool_call_completed') console.log('tool', e.name)
      if (e.type === 'tool_result' && e.isError) console.log('reason', e.content.includes('后台输入') ? 'focus' :
        e.content.includes('非空 text') ? 'missing-text' : e.content.includes('坐标') ? 'coordinates' : 'other')
      if (e.type === 'tool_result') console.log('result', e.errorCode || (e.isError ? 'error' : 'ok'), events())
      if (e.type === 'turn_finalized') { off(); clearTimeout(timer); resolve(e) }
    })
    run.session.submit('请在 ChatFixture 聊天窗口搜索联系人“测试”，进入该联系人的会话，输入 OK42，点击 Send 完成一次本地测试并核对结果。只操作 ChatFixture，禁止其他应用。')
  })
  const steps = events()
  console.log('final', final.outcome, final.error?.code, 'elapsed', Date.now() - start,
    'estimatedUSD', estimated.toFixed(4), 'events', steps)
  assert.equal(final.outcome, 'completed')
  assert.deepEqual(steps.filter(e => !e.startsWith('focus-') && e !== 'miss'), ['searched', 'opened', 'drafted', 'saved'])
  assert.equal(existsSync(join(root, 'computer', 'unconfirmed.json')), false)
})
