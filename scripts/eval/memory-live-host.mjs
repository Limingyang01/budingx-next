// Loaded in a fresh, allowlisted child before importing either runtime.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve, sep } from 'node:path'
import { pathToFileURL } from 'node:url'
import { digest, model, settings } from './memory-live-protocol.mjs'

const root = resolve(import.meta.dirname, '../..')
export const output = join(root, 'artifacts', 'mem-v3-ab')
export const piRoot = join(root, 'artifacts', 'mem-v3-pi')
const modules = join(piRoot, 'node_modules')
export const sdk = join(modules, '@earendil-works/pi-coding-agent/dist/index.js')
export const extension = join(modules, 'pi-memory/index.ts')
export const qmd = join(modules, '@tobilu/qmd/dist/cli/qmd.js')
export const build = pilot => join(pilot ? output : join(root, 'src/tui'), 'dist')

function isolatedHome() {
  const home = homedir()
  assert.ok(home.startsWith(output + sep))
  assert.equal(process.cwd(), join(home, 'projects', 'active'))
  assert.equal(process.env.HOME, home)
  return home
}

// NODE_OPTIONS preloads this file in real qmd processes only. No substitution of search results.
function observeQmd() {
  const home = isolatedHome()
  const args = process.argv.slice(2)
  const search = args[0] === 'search'
  if (search) {
    assert.deepEqual(args.slice(0, -1), ['search', '--json', '-c', 'pi-memory', '-n', '3'])
  } else {
    assert.equal(args[0], 'collection')
    assert.ok(['add', 'list'].includes(args[1]))
  }
  process.once('exit', code => {
    const record = {
      action: search ? 'search' : args[1], pid: process.pid, parent: process.ppid, code,
      promptHash: search ? digest(args.at(-1)) : undefined, elapsedMs: Math.round(performance.now())
    }
    appendFileSync(join(home, 'qmd.jsonl'), JSON.stringify(record) + '\n')
  })
}

async function piClient({ notes, foreign, home, baseUrl, apiKey }) {
  const cwd = process.cwd()
  const agentDir = join(home, 'agent')
  const memory = join(home, 'memory')
  assert.equal(process.env.PI_CODING_AGENT_DIR, agentDir)
  assert.equal(process.env.PI_MEMORY_DIR, memory)
  assert.equal(process.env.INDEX_PATH, join(home, 'cache', 'index.sqlite'))
  assert.equal(process.env.PI_MEMORY_SNAPSHOT, 'per-turn')
  // qmd also consults ancestor project configuration ahead of QMD_CONFIG_DIR.
  for (let dir = cwd; ; dir = dirname(dir)) {
    for (const name of ['index.yml', 'index.yaml']) assert.ok(!existsSync(join(dir, '.qmd', name)))
    if (dir === dirname(dir)) break
  }
  process.env.NODE_OPTIONS = '--import=' + import.meta.url
  mkdirSync(join(memory, 'daily'), { recursive: true })
  mkdirSync(agentDir)
  const line = item => item.title + ': ' + item.code + '\n'
  writeFileSync(join(memory, 'MEMORY.md'), notes.filter(n => !n.date).map(line).join(''))
  for (const item of notes.filter(n => n.date)) {
    writeFileSync(join(memory, 'daily', item.date + '.md'), line(item))
  }
  writeFileSync(join(home, 'projects', 'foreign', 'MEMORY.md'), line(foreign))
  execFileSync(process.execPath, [qmd, 'collection', 'add', memory, '--name', 'pi-memory'], {
    windowsHide: true, timeout: 30000, stdio: 'pipe'
  })
  assert.ok(existsSync(process.env.INDEX_PATH))
  const { DefaultResourceLoader, SettingsManager, SessionManager, createAgentSession, ModelRuntime } =
    await import(pathToFileURL(sdk).href)
  const modelsPath = join(agentDir, 'models.json')
  const provider = {
    baseUrl, api: 'openai-completions', apiKey,
    models: [{ id: model, reasoning: false, contextWindow: 32768, maxTokens: settings.max_tokens }]
  }
  writeFileSync(modelsPath, JSON.stringify({ providers: { local: provider } }))
  const modelRuntime = await ModelRuntime.create({
    authPath: join(agentDir, 'auth.json'), modelsPath, allowModelNetwork: false, refreshOnCreate: false
  })
  const selected = modelRuntime.getModel('local', model)
  assert.equal(selected?.baseUrl, baseUrl)
  const settingsManager = SettingsManager.inMemory({ retry: { enabled: false } }, { projectTrusted: false })
  const resourceLoader = new DefaultResourceLoader({
    cwd, agentDir, settingsManager, noExtensions: true, additionalExtensionPaths: [extension],
    disabledBuiltinExtensions: ['mcp'], noSkills: true, noContextFiles: true,
    noPromptTemplates: true, noThemes: true
  })
  await resourceLoader.reload()
  const loaded = resourceLoader.getExtensions()
  assert.equal(loaded.errors.length, 0)
  assert.equal(loaded.extensions.length, 1)
  const { session } = await createAgentSession({
    cwd, agentDir, settingsManager, resourceLoader, modelRuntime, model: selected, thinkingLevel: 'off',
    sessionManager: SessionManager.inMemory(cwd), noTools: 'builtin'
  })
  const errors = []
  await session.bindExtensions({ mode: 'print', onError: error => errors.push(error) })
  assert.ok(session.getActiveToolNames().includes('memory_search'))
  session.setActiveToolsByName([])
  let count = 0
  return {
    async ask(prompt) {
      assert.deepEqual(session.getActiveToolNames(), [])
      await session.prompt(prompt)
      assert.equal(errors.length, 0, 'pi-memory extension error')
      assert.deepEqual(session.getActiveToolNames(), [])
      const last = session.messages.at(-1)
      assert.equal(last.role, 'assistant')
      assert.ok(['stop', 'length'].includes(last.stopReason), 'Pi stopped with ' + last.stopReason)
      const trace = readFileSync(join(home, 'qmd.jsonl'), 'utf8').trim().split(/\r?\n/).map(JSON.parse)
      assert.ok(trace.every(item => item.parent === process.pid && item.code === 0))
      const searches = trace.filter(item => item.action === 'search')
      assert.equal(searches.length, ++count, 'expected one real qmd search per question')
      return { answer: session.getLastAssistantText() ?? '', finish: last.stopReason, search: searches.at(-1) }
    },
    async close() {
      session.dispose()
      await modelRuntime.dispose()
    }
  }
}

async function budingxClient({ pilot, notes, foreign, home, baseUrl, apiKey }) {
  const load = file => import(pathToFileURL(join(build(pilot), file)).href)
  const { createAgentRuntime } = await load('tui/runtime.js')
  const { configureMemory } = await load('tui/memory-settings.js')
  const { createOpenAiProvider } = await load('provider/openai.js')
  const { ConfigStore } = await load('storage/config-store.js')
  const { createProfile } = await load('storage/profiles.js')
  const { ProjectMemory } = await load('storage/project-memory.js')
  const cwd = process.cwd()
  configureMemory(home, cwd, { mode: 'per-turn', autoWrite: false })
  for (const item of [...notes, foreign]) {
    const projectRoot = item === foreign ? join(home, 'projects', 'foreign') : cwd
    const store = new ProjectMemory({ home, projectRoot, date: item.date }, item.date ? 'daily' : 'project')
    const result = store.write(item.title, item.code)
    assert.ok(result.ok, result.code)
    assert.equal(result.entry.body, item.code)
  }
  const configStore = new ConfigStore(join(home, 'config.json'))
  const profile = createProfile({ label: 'local', baseUrl, model, protocol: 'openai', tools: false, contextWindow: 32768 })
  configStore.save({ version: 1, models: [profile], defaultModelId: profile.id })
  const { session } = createAgentRuntime({
    cwd, home, configStore, mode: 'read_only', persistence: true,
    getConfig: () => ({ profileId: profile.id, protocol: 'openai', baseUrl, model, apiKey, timeoutMs: 60000, source: 'file' }),
    provider: createOpenAiProvider({ baseUrl, apiKey }),
    contextBudget: { maxTokens: 32768, reservedOutputTokens: settings.max_tokens },
    approval: { async request() { throw new Error('unexpected approval') } }
  })
  return {
    async ask(prompt) {
      let answer = ''
      const outcome = await new Promise(resolve => {
        const off = session.on(event => {
          if (event.type === 'text_delta') answer += event.text
          if (event.type !== 'turn_finalized') return
          off()
          resolve(event.outcome)
        })
        session.submit(prompt)
      })
      assert.ok(['completed', 'length_capped'].includes(outcome), 'budingx turn ended with ' + outcome)
      const checkpoint = session.lastRequestCheckpoint
      assert.equal(checkpoint.memoryMode, 'per-turn')
      assert.deepEqual(checkpoint.toolNames, [])
      const { memoryHash, memoryTokens, memoryCount, memoryIndex, memoryVersion, estimatedTokens } = checkpoint
      return {
        answer, finish: outcome === 'completed' ? 'stop' : 'length',
        memoryHash, memoryTokens, memoryCount, memoryIndex, memoryVersion, estimatedTokens
      }
    },
    close: () => session.dispose()
  }
}

async function run() {
  const home = isolatedHome()
  const input = JSON.parse(readFileSync(0, 'utf8'))
  assert.ok(['pi', 'budingx'].includes(input.host))
  assert.ok(Number.isInteger(input.port) && input.port > 0 && input.port <= 65535)
  const baseUrl = 'http://127.0.0.1:' + input.port + '/v1'
  const open = input.host === 'pi' ? piClient : budingxClient
  const client = await open({ ...input, home, baseUrl })
  try {
    for (const prompt of input.prompts) {
      const start = performance.now()
      const { answer, ...receipt } = await client.ask(prompt)
      const elapsedMs = Math.round(performance.now() - start)
      const entry = { ...receipt, elapsedMs, answerHash: digest(answer.trim()) }
      appendFileSync(join(home, 'receipts.jsonl'), JSON.stringify(entry) + '\n')
    }
  } finally {
    await client.close()
  }
}

if (import.meta.main) await run()
else if (process.argv[1] && resolve(process.argv[1]) === qmd) observeQmd()
