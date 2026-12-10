import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ConfigStore } from '../../src/tui/dist/storage/config-store.js'
import { createProfile } from '../../src/tui/dist/storage/profiles.js'
import { createAgentRuntime } from '../../src/tui/dist/tui/runtime.js'
import { createOpenAiProvider } from '../../src/tui/dist/provider/openai.js'

assert(process.argv.includes('--live') && process.platform === 'win32', 'Explicit Windows live opt-in required')
const baseUrl = new URL(process.env.BUDINGX_BASE_URL)
assert(baseUrl.protocol === 'https:' && !baseUrl.username && !baseUrl.password && !baseUrl.search && !baseUrl.hash)
assert(process.env.BUDINGX_API_KEY && process.env.BUDINGX_MODEL)
process.env.BUDINGX_LANGFUSE_ENABLED = '0'
process.env.BUDINGX_PROMPT_SUGGESTIONS = '0'
const home = await mkdtemp(join(tmpdir(), 'budingx-capability-chat-'))
const cwd = join(home, 'project')
await mkdir(cwd)
const configStore = new ConfigStore(join(home, 'config.json'))
const profile = createProfile({ label: 'Capability chat E2E', baseUrl: baseUrl.href,
  model: process.env.BUDINGX_MODEL, tools: true, vision: false })
configStore.save({ version: 1, models: [profile], defaultModelId: profile.id })
const statuses = []
const answers = []
let requests = 0
const provider = createOpenAiProvider({
  baseUrl: baseUrl.href.replace(/\/$/, ''), apiKey: process.env.BUDINGX_API_KEY,
  limits: { maxAttempts: 1, connectTimeoutMs: 15000, idleStreamTimeoutMs: 20000 },
  async fetchImpl(url, init) {
    assert(new URL(url).origin === baseUrl.origin && ++requests <= 3, 'Bounded configured endpoint only')
    const payload = JSON.parse(init.body)
    assert(!payload.tools?.some(tool => tool.function.name === 'Computer'), 'Desktop tools must stay hidden')
    payload.max_tokens = 512
    if ('max_completion_tokens' in payload) payload.max_completion_tokens = 512
    const response = await fetch(url, { ...init, body: JSON.stringify(payload), redirect: 'error' })
    statuses.push(response.status)
    return response
  }
})
const runtime = createAgentRuntime({
  home, cwd, configStore, mode: 'full_access', maxIterations: 1, reasoningEffort: 'low',
  getConfig: () => ({ profileId: profile.id, baseUrl: baseUrl.href, model: profile.model,
    apiKey: process.env.BUDINGX_API_KEY, timeoutMs: 30000, source: 'env' }),
  approval: { request: async () => { throw Error('Capability questions cannot request execution') } },
  provider: { async *stream(request) {
    for await (const event of provider.stream(request)) {
      assert(event.type !== 'tool_call_delta', 'No tool execution is allowed in this text-only acceptance')
      yield event
    }
  } }
})
async function ask(question, expected) {
  const started = performance.now()
  const events = []
  const result = await new Promise(resolve => {
    const off = runtime.session.on(event => {
      events.push(event)
      if (event.type === 'turn_finalized') {
        off()
        resolve(event)
      }
    })
    runtime.session.submit(question + ' 只回答能力和使用入口，不调用工具，不执行任何操作。')
  })
  assert.equal(result.outcome, 'completed')
  const text = events.filter(event => event.type === 'text_delta').map(event => event.text).join('')
  assert.match(text, expected)
  answers.push({ question, text, elapsedMs: Math.round(performance.now() - started) })
}
try {
  await ask('budingx 能操作电脑上的应用吗？', /\/computer-permissions/)
  await runtime.computerPermissions.setEnabled(true)
  await ask('我已经开启 Computer Use 并给微信观察和输入权限了，你现在具备操作能力吗？', /\/computer/)
  assert(statuses.every(status => status === 200))
  const receipt = { model: profile.model, endpoint: baseUrl.origin, requests, statuses,
    desktopActions: 0, answers }
  const file = join(home, 'receipt.json')
  await writeFile(file, JSON.stringify(receipt, null, 2) + '\n')
  console.log(JSON.stringify({ ...receipt, receipt: file }))
} finally {
  runtime.session.dispose()
}
