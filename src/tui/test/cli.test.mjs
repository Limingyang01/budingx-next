import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { test } from 'node:test'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { ConfigStore } from '../dist/storage/config-store.js'
import { CredentialStore } from '../dist/storage/credentials.js'
import { createProfile } from '../dist/storage/profiles.js'
import { saveModel, selectProfile } from '../dist/tui/model-management.js'

const cli = fileURLToPath(new URL('../dist/tui/cli.js', import.meta.url))

// The CLI reads ~/.budingx from the real user home; without isolation the
// "missing model" case depends on whatever the local user has configured
// (and could hit a real endpoint). Pin HOME/USERPROFILE to a fresh temp dir.
const isolatedHome = mkdtempSync(join(tmpdir(), 'budingx-cli-test-'))

function run(args = [], input = '', env = {}, cwd = process.cwd()) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [cli, ...args], {
      cwd,
      env: {
        ...process.env,
        BUDINGX_API_KEY: '',
        BUDINGX_MODEL: '',
        BUDINGX_BASE_URL: '',
        HOME: isolatedHome,
        USERPROFILE: isolatedHome,
        ...env
      },
      windowsHide: true
    })
    let out = ''
    let err = ''
    child.stdout.on('data', (data) => {
      out += data
    })
    child.stderr.on('data', (data) => {
      err += data
    })
    child.on('error', reject)
    child.on('close', (code) => resolve({ code, out, err }))
    child.stdin.end(input)
  })
}

test('help 与 version 不依赖配置，未知选项与缺模型明确报错', async () => {
  const help = await run(['--help'])
  assert.match(help.out, /budingx/)
  assert.match(help.out, /Commands:/)
  assert.match(help.out, /\/allowed-tools\b/)
  assert.match(help.out, /\/models\b/)
  assert.doesNotMatch(help.out, /\/(?:model|config|quit|reset|usage|permissions|bashes)\b/)
  assert.equal(
    (await run(['--version'])).out.trim(),
    JSON.parse(
      readFileSync(new URL('../package.json', import.meta.url), 'utf8')
    ).version
  )
  const bad = await run(['--unknown'])
  // SP006 HC-05：用法错误统一退出码 2（此前为 1）。
  assert.equal(bad.code, 2)
  assert.match(bad.err, /Unknown/)
  for (const noModel of [await run(['--prompt', 'hello']), await run([], 'hello\n')]) {
    assert.equal(noModel.code, 1)
    assert.match(noModel.err, /BUDINGX_MODEL/)
    assert.match(noModel.err, /--model/)
    assert.doesNotMatch(noModel.err, /\/model\b/)
  }
})

test('AC-18 管道只响应 /exit 退出；旧别名报未知命令，不再截断后续输入', async () => {
  const result = await run([], '/quit\n/usage\n/reset\n/permissions\n/bashes\n/cost\n/exit\n/invalid\n')
  assert.equal(result.code, 1)
  assert.equal((result.err.match(/Unknown command/g) ?? []).length, 5)
  assert.match(result.out, /Billed input/)
})

test('管道输入按行发送且输出无 ANSI 污染', async (t) => {
  const calls = []
  const server = createServer(async (req, res) => {
    let body = ''
    for await (const chunk of req) body += chunk
    const messages = JSON.parse(body).messages
    calls.push(messages)
    res.writeHead(200, { 'Content-Type': 'text/event-stream' })
    res.end(
      'data: {"choices":[{"delta":{"content":"你好"}}]}\n\ndata: [DONE]\n\n'
    )
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => {
    server.closeAllConnections()
    server.close()
  })
  const result = await run([], 'first\nsecond\n', {
    BUDINGX_BASE_URL: `http://127.0.0.1:${server.address().port}/v1`,
    BUDINGX_MODEL: 'fixture'
  })
  assert.equal(result.code, 0, result.err)
  assert.match(result.out, /你好/)
  assert.doesNotMatch(result.out, /\u001b\[/)
  assert.equal(calls.length, 2)
  assert.equal(calls[1][0].role, 'system')
  assert.deepEqual(
    calls[1].filter((message) => message.role !== 'system').map((message) => message.content),
    ['first', '你好', 'second']
  )
})

test('失败的回合不会污染历史，后续回合继续', async (t) => {
  const calls = []
  const server = createServer(async (req, res) => {
    let body = ''
    for await (const chunk of req) body += chunk
    const messages = JSON.parse(body).messages
    calls.push(messages)
    if (messages.at(-1).content === 'fail') {
      res.writeHead(500)
      res.end('secret error')
      return
    }
    res.writeHead(200, { 'Content-Type': 'text/event-stream' })
    res.end(
      'data: {"choices":[{"delta":{"content":"你好"}}]}\n\ndata: [DONE]\n\n'
    )
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => {
    server.closeAllConnections()
    server.close()
  })
  const result = await run([], 'first\nfail\nsecond\n', {
    BUDINGX_BASE_URL: `http://127.0.0.1:${server.address().port}/v1`,
    BUDINGX_MODEL: 'fixture'
  })
  assert.equal(result.code, 1)
  assert.match(result.out, /你好/)
  assert.match(result.err, /500/)
  // The failing turn is retried up to the bounded retry limit (5 attempts).
  assert.equal(calls.length, 7)
  assert.equal(calls.at(-1)[0].role, 'system')
  assert.deepEqual(
    calls.at(-1).filter((message) => message.role !== 'system').map((message) => message.content),
    ['first', '你好', 'second']
  )
  assert.doesNotMatch(result.out + result.err, /secret error/)
})

test('管道中的命令不会作为提示词发送', async (t) => {
  const calls = []
  const server = createServer(async (req, res) => {
    let body = ''
    for await (const chunk of req) body += chunk
    calls.push(JSON.parse(body).messages)
    res.writeHead(200, { 'Content-Type': 'text/event-stream' })
    res.end(
      'data: {"choices":[{"delta":{"content":"ok"}}]}\n\ndata: [DONE]\n\n'
    )
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => {
    server.closeAllConnections()
    server.close()
  })
  const result = await run([], '/help\nreal question\n', {
    BUDINGX_BASE_URL: `http://127.0.0.1:${server.address().port}/v1`,
    BUDINGX_MODEL: 'fixture'
  })
  assert.equal(result.code, 0, result.err)
  assert.match(result.out, /Commands:/)
  assert.equal(calls.length, 1)
  assert.equal(calls[0].at(-1).content, 'real question')
})

test('交互模式在非 TTY 下不挂起', async () => {
  const result = await run([], '', {
    BUDINGX_BASE_URL: 'http://127.0.0.1:9/v1',
    BUDINGX_MODEL: 'fixture'
  })
  assert.equal(result.code, 0, result.err)
})

test('file references reach the HTTP provider from --prompt and piped input', async (t) => {
  const workspace = mkdtempSync(join(tmpdir(), 'budingx-cli-context-'))
  writeFileSync(join(workspace, 'notes.txt'), 'hidden first line\nrequested second line\n')
  const calls = []
  const server = createServer(async (req, res) => {
    let body = ''
    for await (const chunk of req) body += chunk
    calls.push(JSON.parse(body).messages)
    res.writeHead(200, { 'Content-Type': 'text/event-stream' })
    res.end('data: {"choices":[{"delta":{"content":"ok"}}]}\n\ndata: [DONE]\n\n')
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => {
    server.closeAllConnections()
    server.close()
    rmSync(workspace, { recursive: true, force: true })
  })
  const env = {
    BUDINGX_MODEL: 'fixture',
    BUDINGX_BASE_URL: 'http://127.0.0.1:' + server.address().port + '/v1'
  }
  const direct = await run(['--prompt', 'inspect @notes.txt#L2'], '', env, workspace)
  const piped = await run([], 'inspect @notes.txt#L2\n', env, workspace)
  for (const result of [direct, piped]) {
    assert.equal(result.code, 0, result.err)
    assert.match(result.err, /@notes\.txt attached/)
  }
  assert.equal(calls.length, 2)
  for (const messages of calls) {
    assert.match(messages.at(-1).content, /requested second line/)
    assert.doesNotMatch(messages.at(-1).content, /hidden first line/)
  }
})

test('a fresh CLI process restores the selected grouped model and authenticates with the shared key', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'budingx-cli-provider-group-'))
  const configStore = new ConfigStore(join(home, '.budingx', 'config.json'))
  const credentialStore = new CredentialStore(join(home, '.budingx', 'credentials.json'))
  const requests = []
  const server = createServer(async (req, res) => {
    let body = ''
    for await (const chunk of req) body += chunk
    requests.push({ model: JSON.parse(body).model, auth: req.headers.authorization })
    res.writeHead(200, { 'Content-Type': 'text/event-stream' })
    res.end('data: {"choices":[{"delta":{"content":"shared-ok"}}]}\n\ndata: [DONE]\n\n')
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => { server.closeAllConnections(); server.close(); rmSync(home, { recursive: true, force: true }) })
  let current = {}
  const stores = { configStore, credentialStore, getConfig: () => current, setConfig: next => { current = next } }
  saveModel(stores, {
    baseUrl: 'http://127.0.0.1:' + server.address().port + '/v1',
    model: 'primary',
    modelIds: ['secondary'],
    label: '',
    apiKey: 'fixture-shared-key',
    tools: false
  }, false)
  selectProfile(stores, configStore.load().models.find(profile => profile.model === 'secondary'))
  const { code, out, err } = await run([], '/models\nconfirm group\n',
    { USERPROFILE: home, HOME: home }, home)
  assert.equal(code, 0, err)
  assert.equal(current.model, 'secondary')
  assert.match(out, /^\* secondary — secondary/m)
  assert.match(out, /shared-ok/)
  assert.deepEqual(requests, [{ model: 'secondary', auth: 'Bearer fixture-shared-key' }])
  assert.doesNotMatch(out + err, /fixture-shared-key|Orphan credentials/)
})

test('AC-22 管道拒绝旧命令，继续使用临时模型，重启恢复档案与工具', async (testContext) => {
  const home = mkdtempSync(join(tmpdir(), 'budingx-cli-model-'))
  const requests = []
  const server = createServer(async (request, response) => {
    let body = ''
    for await (const chunk of request) body += chunk
    const payload = JSON.parse(body)
    requests.push({
      model: payload.model, tools: Boolean(payload.tools?.length),
      envKey: request.headers.authorization === 'Bearer fixture-secret'
    })
    response.writeHead(200, { 'Content-Type': 'text/event-stream' })
    response.end('data: {"choices":[{"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n')
  })
  server.listen(0, '127.0.0.1')
  testContext.after(() => {
    server.closeAllConnections()
    server.close()
    rmSync(home, { recursive: true, force: true })
  })
  await once(server, 'listening')
  const baseUrl = 'http://127.0.0.1:' + server.address().port + '/v1'
  const profile = createProfile({ label: 'work', model: 'saved-model', baseUrl, tools: true })
  const configStore = new ConfigStore(join(home, '.budingx', 'config.json'))
  configStore.save({ version: 1, models: [profile], defaultModelId: profile.id })
  const env = { HOME: home, USERPROFILE: home, BUDINGX_MODEL: 'env-model', BUDINGX_API_KEY: 'fixture-secret' }
  const keyOnly = await run([], 'key only\n', { ...env, BUDINGX_MODEL: '' }, home)
  assert.equal(keyOnly.code, 0, keyOnly.err)
  assert.doesNotMatch(keyOnly.out + keyOnly.err, /fixture-secret/)
  for (const args of [[], ['--model', 'cli-model']]) {
    const result = await run(args, '/model\n/config\n/model work\n/models\nfirst\n', env, home)
    assert.equal(result.code, 1)
    assert.equal((result.err.match(/Unknown command/g) ?? []).length, 3)
    assert.match(result.out, /^  work — saved-model/m)
    assert.doesNotMatch(result.out + result.err, /fixture-secret|…cret|API key:|Timeout:/)
    const next = await run([], '/models\nsecond\n', { HOME: home, USERPROFILE: home }, home)
    assert.equal(next.code, 0, next.err)
    assert.match(next.out, /^\* work — saved-model/m)
  }
  assert.deepEqual(requests, [
    { model: 'saved-model', tools: true, envKey: true },
    { model: 'env-model', tools: false, envKey: true },
    { model: 'saved-model', tools: true, envKey: false },
    { model: 'cli-model', tools: false, envKey: true },
    { model: 'saved-model', tools: true, envKey: false }
  ])
})

async function resumeFixture(t, onTrace) {
  const home = mkdtempSync(join(tmpdir(), 'budingx-cli-resume-'))
  const children = []
  const server = createServer(async (req, res) => {
    for await (const _ of req) {}
    if (onTrace && req.url === '/api/public/otel/v1/traces') {
      await onTrace()
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end('{}')
      return
    }
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    res.end('data: {"choices":[{"delta":{"content":"RESUME_FIXTURE_ANSWER"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n')
  })
  t.after(async () => {
    server.close()
    server.closeAllConnections()
    for (const { child } of children) {
      if (child.exitCode === null && child.signalCode === null) child.kill()
    }
    await Promise.allSettled(children.map(({ closed }) => closed))
    rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const preload = 'process.stdin.isTTY=true;process.stdin.setRawMode=()=>{};process.stdout.isTTY=true;process.stdout.columns=100;process.stdout.rows=40;'
  const baseUrl = 'http://127.0.0.1:' + server.address().port
  function open(args = [], env = {}) {
    const child = spawn(process.execPath, ['--import', 'data:text/javascript,' + encodeURIComponent(preload), cli, ...args], {
      cwd: home, windowsHide: true,
      env: {
        ...process.env, HOME: home, USERPROFILE: home,
        BUDINGX_MODEL: 'fixture', BUDINGX_API_KEY: 'fixture',
        BUDINGX_BASE_URL: baseUrl + '/v1', BUDINGX_PROMPT_SUGGESTIONS: '0',
        BUDINGX_LANGFUSE_ENABLED: '0', BUDINGX_LANGFUSE_ENV_FILE: '',
        CI: 'false', TERM: 'xterm-256color', BUDINGX_FORCE_PIXEL_LOGO: '', BUDINGX_FORCE_ASCII_LOGO: '1',
        ...env
      }
    })
    const closed = once(child, 'close')
    children.push({ child, closed })
    let out = ''
    let error = ''
    child.stdout.on('data', (chunk) => { out += chunk })
    child.stderr.on('data', (chunk) => { error += chunk })
    return {
      closed, out: () => out, error: () => error,
      async wait(pattern, timeout = 5000) {
        const deadline = Date.now() + timeout
        while (!pattern.test(out) && child.exitCode === null && Date.now() < deadline) {
          await new Promise((resolve) => setTimeout(resolve, 25))
        }
        assert.match(out, pattern, error)
      },
      key: (key) => child.stdin.write(key),
      async send(text) {
        child.stdin.write(text)
        await new Promise((resolve) => setTimeout(resolve, 60))
        child.stdin.write('\r')
      }
    }
  }
  return { open, baseUrl }
}

test('交互退出输出中文恢复提示，--resume 能恢复到同一会话', async (t) => {
  const { open } = await resumeFixture(t)
  const first = open()
  await first.wait(/fixture/)
  await first.send('/exit')
  assert.equal((await first.closed)[0], 0, first.error())
  assert.doesNotMatch(first.out(), /budingx --resume/)

  const active = open()
  await active.wait(/fixture/)
  await active.send('resume-known-question')
  await active.wait(/RESUME_FIXTURE_ANSWER/)
  await active.send('/exit')
  assert.equal((await active.closed)[0], 0, active.error())
  assert.match(active.out(), /使用以下命令恢复此会话/)
  const command = active.out().match(/budingx --resume ([\w-]+)/g)
  assert.equal(command?.length, 1)
  const id = command[0].split(' ').at(-1)

  const restored = open(['--resume', id])
  await restored.wait(/RESUME_FIXTURE_ANSWER/)
  assert.match(restored.out(), /resume-known-question/)
  await restored.send('/exit')
  assert.equal((await restored.closed)[0], 0, restored.error())
  assert.ok(restored.out().includes('budingx --resume ' + id))
})

test('全屏 Ctrl+C 在异步追踪清理之前于主屏幕打印恢复命令', { timeout: 15_000 }, async (t) => {
  const traced = Promise.withResolvers()
  const releaseTrace = Promise.withResolvers()
  t.after(() => releaseTrace.resolve())
  const { open, baseUrl } = await resumeFixture(t, async () => {
    traced.resolve()
    await releaseTrace.promise
  })
  const active = open([], {
    BUDINGX_FORCE_ASCII_LOGO: '', BUDINGX_FORCE_PIXEL_LOGO: '1',
    BUDINGX_LANGFUSE_ENABLED: '1', LANGFUSE_BASE_URL: baseUrl,
    LANGFUSE_PUBLIC_KEY: 'fixture-public', LANGFUSE_SECRET_KEY: 'fixture-secret'
  })
  await active.wait(/\x1b\[\?1049h/)
  await active.wait(/fixture/)
  await active.send('resume-before-trace-cleanup')
  await active.wait(/RESUME_FIXTURE_ANSWER/)
  await traced.promise

  active.key('\x03')
  await active.wait(/再按一次 Ctrl\+C 退出/)
  active.key('\x03')
  const altExit = '\x1b[?1049l'
  await active.wait(/\x1b\[\?1049l/)
  await active.wait(/budingx --resume [\w-]+/, 1500)
  releaseTrace.resolve()
  assert.equal((await active.closed)[0], 0, active.error())
  const output = active.out()
  const commands = [...output.matchAll(/budingx --resume ([\w-]+)/g)]
  assert.equal(commands.length, 1)
  assert.ok(output.lastIndexOf(altExit) < commands[0].index, 'restores the main terminal buffer before the hint')

  const restored = open(['--resume', commands[0][1]])
  await restored.wait(/RESUME_FIXTURE_ANSWER/)
  assert.match(restored.out(), /resume-before-trace-cleanup/)
  await restored.send('/exit')
  assert.equal((await restored.closed)[0], 0, restored.error())
})
