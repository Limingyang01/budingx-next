import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { createServer } from 'node:http'
import { createBrowserHost } from '../../../tui/dist/browser/tools.js'
import { Session } from '../../../tui/dist/core/session.js'
import { setTimeout as delay } from 'node:timers/promises'
import { ConfigStore } from '../../../tui/dist/storage/config-store.js'
import { createAgentRuntime } from '../../../tui/dist/tui/runtime.js'
import { runCommand } from '../../../tui/dist/tui/commands.js'

const oldLine = 'const enableCounter = false'

test('browser task hands the actual downloaded artifact to a desktop fixture and resumes the tab',
  { skip: process.env.BUDINGX_BROWSER_E2E !== '1', timeout: 45000 }, async t => {
    const home = await mkdtemp(join(tmpdir(), 'budingx-handoff-'))
    const browser = createBrowserHost({ home, getMode: () => 'full_access', checkPolicy: () => true,
      validateUpload: () => { throw Error('unexpected upload') } })
    const server = createServer((req, res) => {
      if (req.url === '/chart.csv') {
        res.writeHead(200, { 'content-type': 'text/csv' })
        return res.end('month,count\nApril,7')
      }
      res.writeHead(200, { 'content-type': 'text/html' })
      res.end('<a href="/chart.csv">Export chart</a>')
    })
    t.after(async () => {
      await browser.dispose()
      server.closeAllConnections()
      server.close()
      await rm(home, { recursive: true, force: true, maxRetries: 5 })
    })
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
    const outputs = new Map()
    const result = id => JSON.parse(outputs.get(id).content)
    let attachment
    const desktop = { name: 'Computer', desktopTool: true, describe: () => 'Computer',
      async execute(input, ctx) {
        ctx.desktopToolsReady([desktop, { name: 'computer_fixture_attach', desktopTool: true,
          describe: () => 'test attachment', async execute(args) {
            attachment = await readFile(args.path, 'utf8')
            return 'attached to local fixture'
          } }])
        return 'fixture window'
      } }
    const script = [
      ['open', 'Browser', () => ({ action: 'open', url: 'http://127.0.0.1:' + server.address().port })],
      ['before', 'Browser', () => ({ action: 'snapshot' })],
      ['file', 'Browser', () => ({ action: 'download', ref: result('before').refs.find(row => row.downloadLink).ref })],
      ['observe', 'Computer', () => ({ action: 'observe', app: 'Fixture' })],
      ['attach', 'computer_fixture_attach', () => ({ path: result('file').artifact.path })],
      ['after', 'Browser', () => ({ action: 'snapshot' })]
    ]
    const session = new Session({
      tools: [browser.tool, desktop], resolveComputerCapability: () => ({ supported: true, enabled: true }),
      resolveSnapshot: () => ({ model: 'fixture', modelId: 'fixture', baseUrlHost: 'fixture', capabilities: { tools: true } }),
      permissionPolicy: { getMode: () => 'full_access', decide: () => ({ action: 'allow' }) },
      approval: { request: async () => ({ outcome: 'deny', via: 'policy' }) },
      provider: { async *stream(request) {
        const step = script.shift()
        if (step) {
          const [callId, nameDelta, args] = step
          assert.ok(request.tools.some(tool => tool.name === nameDelta))
          yield { type: 'tool_call_delta', index: 0, callId, nameDelta, argsDelta: JSON.stringify(args()) }
        } else yield { type: 'text_delta', text: 'done' }
        yield { type: 'message_completed', finishReason: step ? 'tool_calls' : 'stop' }
      } }
    })
    t.after(() => session.dispose())
    const finished = new Promise(resolve => session.on(event => {
      if (event.type === 'tool_result') outputs.set(event.callId, event)
      if (event.type === 'turn_finalized') resolve(event)
    }))
    session.submit('下载图表并交给本地测试窗口', { browserTask: true })
    const end = await finished
    assert.equal(end.outcome, 'completed', end.error?.message)
    assert.equal(attachment, 'month,count\nApril,7')
    assert.equal(result('before').pageId, result('after').pageId)
  })
const newLine = 'const enableCounter = true'
const source = [
  oldLine,
  "const panel = document.querySelector('main')",
  "panel.textContent = 'Counter disabled'",
  'if (enableCounter) {',
  "  const button = document.createElement('button')",
  "  button.id = 'record'",
  "  button.textContent = 'Record one'",
  "  const state = document.createElement('output')",
  "  state.textContent = 'Ready'",
  '  button.onclick = async () => {',
  "    const result = await (await fetch('/api/record', {method:'POST'})).json()",
  "    state.textContent = 'Recorded on server: ' + result.count",
  '  }',
  '  panel.replaceChildren(button, state)',
  '}',
  ''
].join('\n')

// Capture the source at startup. The already-running baseline keeps its original
// behavior after Edit, so the second server must really be launched by the agent.
const serverSource = [
  "import { createServer } from 'node:http'",
  "import { readFileSync, writeFileSync } from 'node:fs'",
  "const script = readFileSync(new URL('./app.js', import.meta.url),'utf8')",
  'let count = 0',
  'const server = createServer((req,res) => {',
  "  if (req.method === 'POST' && req.url === '/stop') { res.end(); server.close(); return }",
  "  if (req.url === '/app.js') { res.setHeader('content-type','application/javascript'); res.end(script); return }",
  "  if (req.url === '/api/record' && req.method === 'POST') count++",
  "  if (req.url.startsWith('/api/')) { res.setHeader('content-type','application/json'); res.end(JSON.stringify({count})); return }",
  "  res.setHeader('content-type','text/html; charset=utf-8')",
  '  res.end(\'<title>Counter fixture</title><main>Static shell</main><script type="module" src="/app.js"></script>\')',
  '})',
  "server.listen(0,'127.0.0.1',()=>writeFileSync(process.argv[2], JSON.stringify(server.address().port)))",
  'setTimeout(()=>server.close(),90000).unref()'
].join('\n')

async function waitForAddress(project, file) {
  const deadline = Date.now() + 12000
  while (Date.now() < deadline) {
    try {
      const port = JSON.parse(await readFile(join(project, file), 'utf8'))
      if (Number.isInteger(port) && port > 0) return 'http://127.0.0.1:' + port
    } catch (error) {
      if (error.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error
    }
    await delay(40)
  }
  throw new Error('Local fixture did not report its listening port: ' + file)
}

function submit(session, text) {
  return new Promise((resolve) => {
    const off = session.on((event) => {
      if (event.type === 'turn_finalized') {
        off()
        resolve(event)
      }
    })
    session.submit(text)
  })
}

test(
  'AC-PA-09 正常 Agent 工具链修改功能、启动进程、操作浏览器；同页 WebFetch 对照',
  {
    skip: process.env.BUDINGX_BROWSER_E2E !== '1',
    timeout: 90000
  },
  async (t) => {
    const base = await mkdtemp(join(tmpdir(), 'budingx-browser-coding-'))
    const project = join(base, 'project')
    const home = join(base, 'home')
    await mkdir(project)
    await mkdir(home)
    await writeFile(join(project, 'app.js'), source)
    await writeFile(join(project, 'server.mjs'), serverSource)
    const saved = process.env.BUDINGX_WEB_FETCH_ALLOW_PRIVATE
    process.env.BUDINGX_WEB_FETCH_ALLOW_PRIVATE = '1'
    const addresses = []
    let runtime
    t.after(async () => {
      if (saved === undefined) delete process.env.BUDINGX_WEB_FETCH_ALLOW_PRIVATE
      else process.env.BUDINGX_WEB_FETCH_ALLOW_PRIVATE = saved
      for (const url of addresses)
        await fetch(url + '/stop', { method: 'POST', signal: AbortSignal.timeout(2000) }).catch(() => {})
      runtime?.session.dispose()
      await rm(base, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 })
    })
    const requests = []
    const outcomes = new Map()
    const approvals = []
    const commands = []
    const script = []
    const provider = {
      async *stream(req) {
        requests.push(req.messages)
        const next = script.shift()
        if (!next) {
          yield { type: 'text_delta', text: '验收记录已获取。' }
          yield { type: 'message_completed', finishReason: 'stop' }
          return
        }
        const [id, name, input] = next
        const args = typeof input === 'function' ? await input() : input
        yield {
          type: 'tool_call_delta',
          index: 0,
          callId: id,
          nameDelta: name,
          argsDelta: JSON.stringify(args)
        }
        yield { type: 'message_completed', finishReason: 'tool_calls' }
      }
    }
    runtime = createAgentRuntime({
      cwd: project,
      home,
      mode: 'full_access',
      persistence: true,
      configStore: new ConfigStore(join(home, 'config.json')),
      provider,
      getConfig: () => ({ baseUrl: 'http://127.0.0.1', model: 'fixture', timeoutMs: 5000 }),
      approval: {
        request: async (req) => {
          approvals.push(req.name)
          return { outcome: 'deny', via: 'user' }
        }
      }
    })
    runtime.session.on((event) => {
      if (event.type === 'tool_result') outcomes.set(event.callId, event)
      if (event.type === 'command_started') commands.push(event.command)
    })
    const interpreter = process.platform === 'win32' ? 'PowerShell' : 'Bash'
    const start = (file) => ({ command: 'node server.mjs ' + file, run_in_background: true })
    const visit = (file, action) => async () => {
      const url = await waitForAddress(project, file)
      addresses.push(url)
      return { action, url }
    }
    const result = (id) => {
      const event = outcomes.get(id)
      assert.ok(event, 'Missing tool result: ' + id)
      assert.equal(event.isError, false, id + ': ' + event.content)
      if (event.content.startsWith('{') && JSON.parse(event.content).ok === false)
        assert.fail(id + ': ' + event.content)
      return event.content
    }
    script.push(
      ['old-start', interpreter, start('old.port')],
      ['old-open', 'Browser', visit('old.port', 'open')],
      ['old-wait', 'Browser', { action: 'wait', for: 'text', value: 'Counter disabled' }],
      ['old-dom', 'Browser', { action: 'snapshot' }],
      ['read', 'Read', { path: 'app.js' }],
      ['edit', 'Edit', { path: 'app.js', old_string: oldLine, new_string: newLine }],
      ['new-start', interpreter, start('new.port')],
      ['navigate', 'Browser', visit('new.port', 'navigate')],
      ['new-wait', 'Browser', { action: 'wait', for: 'selector', value: '#record' }]
    )
    assert.equal((await submit(runtime.session, '启用计数按钮，启动新版本并检查页面。')).outcome, 'completed')
    for (const id of [
      'old-start',
      'old-open',
      'old-wait',
      'old-dom',
      'read',
      'edit',
      'new-start',
      'navigate',
      'new-wait'
    ])
      result(id)
    const baseline = JSON.parse(result('old-dom'))
    assert.match(baseline.text, /Counter disabled/)
    assert.doesNotMatch(baseline.text, /Record one/)
    assert.equal(await readFile(join(project, 'app.js'), 'utf8'), source.replace(oldLine, newLine))
    assert.equal(addresses.length, 2)
    const [oldUrl, newUrl] = addresses
    assert.notEqual(oldUrl, newUrl)
    const granted = await runCommand('/browser allow', {
      session: runtime.session,
      browser: runtime.browser,
      lang: 'zh'
    })
    assert.equal(granted.handled, true)
    assert.equal(JSON.parse(granted.message).ok, true)
    script.push(
      ['menu', 'Browser', { action: 'snapshot' }],
      ...['one', 'two'].map(id => ['download-' + id, 'Browser', () => ({
        action: 'download', ref: JSON.parse(result('menu')).refs.find(row => row.name === 'Record one').ref,
        path: id + '.txt'
      })]),
      ['bad-css', 'Browser', { action: 'click', selector: 'text=Record one' }],
      ['click', 'Browser', { action: 'click', text: 'Record one' }],
      ['wait-state', 'Browser', { action: 'wait', for: 'text', value: 'Recorded on server: 1' }],
      ['new-dom', 'Browser', { action: 'snapshot' }],
      ['static-fetch', 'WebFetch', { url: newUrl }],
      ['version', 'Browser', { action: 'status' }],
      ['close', 'Browser', { action: 'close' }]
    )
    assert.equal((await submit(runtime.session, '点击一次，用页面和后端状态核对计数。')).outcome, 'completed')
    assert.equal(outcomes.get('download-one').errorCode, 'BROWSER_DOWNLOAD_LINK_REQUIRED')
    assert.equal(outcomes.get('download-two').errorCode, 'BROWSER_DOWNLOAD_RETRY_BLOCKED')
    assert.match(outcomes.get('download-two').content, /not dispatched/i)
    assert.equal(outcomes.get('bad-css').errorCode, 'BROWSER_INVALID_SELECTOR')
    assert.match(outcomes.get('bad-css').content, /CSS.*ref.*text/)
    for (const id of ['click', 'wait-state', 'new-dom', 'static-fetch', 'version', 'close']) result(id)
    const changed = JSON.parse(result('new-dom'))
    assert.match(changed.text, /Recorded on server: 1/)
    const newState = await (await fetch(newUrl + '/api/state')).json()
    const oldState = await (await fetch(oldUrl + '/api/state')).json()
    assert.deepEqual(newState, { count: 1 })
    assert.deepEqual(oldState, { count: 0 })
    const fetched = result('static-fetch')
    assert.match(fetched, /Static shell/)
    assert.doesNotMatch(fetched, /Recorded on server: 1/)
    assert.deepEqual(approvals, [])
    if (runtime.shutdownTracing) {
      await runtime.shutdownTracing()
      t.diagnostic('Langfuse session ' + runtime.session.id)
    }
    const status = JSON.parse(result('version'))
    const digest = (data) => createHash('sha256').update(data).digest('hex')
    t.diagnostic(
      JSON.stringify({
        browser: status.version,
        sourceBefore: digest(source),
        sourceAfter: digest(source.replace(oldLine, newLine)),
        commands,
        toolCallIds: [...outcomes.keys()],
        baseline: baseline.text,
        changed: changed.text,
        serverCounts: [oldState.count, newState.count],
        staticShell: true,
        modelRequests: requests.length,
        provider: 'local scripted fixture'
      })
    )
  }
)
