// 状态栏与推理强度选择（真实 Ink 帧）。
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { rmSync } from 'node:fs'
import { test } from 'node:test'
import { createAgentRuntime } from '../dist/tui/runtime.js'
import { runCommand } from '../dist/tui/commands.js'
import { mountTty } from './helpers/mount-tty.mjs'

test('0.5.2 状态栏显示上下文用量与推理强度', async (t) => {
  const provider = {
    async *stream() {
      yield { type: 'text_delta', text: 'ok' }
      yield {
        type: 'message_completed',
        finishReason: 'stop',
        usage: { inputTokens: 4321, outputTokens: 3 }
      }
    }
  }
  let effort = 'medium'
  const ui = await mountTty(t, {
    fullScreen: true,
    columns: 100,
    rows: 40,
    provider,
    config: { model: 'fixture' },
    commandOverrides: {
      contextUsage: {
        usage: () => ({ usedTokens: 84000, maxTokens: 256000, percentUsed: 32.8, source: 'provider' })
      },
      effort: {
        current: () => effort,
        set: (next) => { effort = next },
        choices: ['low', 'medium', 'high']
      }
    }
  })
  await ui.send('hello')
  await ui.send('\r')
  await ui.waitFor((frame) => frame.includes('ok') && !ui.session.isBusy)
  const frame = ui.last()
  assert.match(frame, /⊙ 中 · \/effort · ◔ 32\.8%/)
})

async function mountEffortTty(testContext, { rejectMedium = false, envEffort, model = 'MiniMax-M3.1-Flash' } = {}) {
  const previous = process.env.BUDINGX_REASONING_EFFORT
  if (envEffort === undefined) delete process.env.BUDINGX_REASONING_EFFORT
  else process.env.BUDINGX_REASONING_EFFORT = envEffort
  testContext.after(() => {
    if (previous === undefined) delete process.env.BUDINGX_REASONING_EFFORT
    else process.env.BUDINGX_REASONING_EFFORT = previous
  })
  const requests = []
  const server = createServer(async (req, res) => {
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    requests.push(JSON.parse(Buffer.concat(chunks).toString()))
    if (rejectMedium && requests.at(-1).reasoning_effort === 'medium') {
      res.writeHead(400, { 'content-type': 'application/json' })
      res.end('{"error":{"message":"unsupported reasoning_effort"}}')
      return
    }
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    res.end('data: {"choices":[{"delta":{"content":"ok"},"finish_reason":"stop"}],"usage":{"prompt_tokens":84000,"completion_tokens":1}}\n\ndata: [DONE]\n\n')
  })
  server.listen(0, '127.0.0.1')
  testContext.after(() => {
    server.closeAllConnections()
    server.close()
  })
  await once(server, 'listening')
  const commandOverrides = {}
  let profileReads = 0
  const ui = await mountTty(testContext, {
    fullScreen: true,
    columns: 100,
    rows: 40,
    config: { model, baseUrl: `http://127.0.0.1:${server.address().port}/v1` },
    commandOverrides,
    sessionFactory: ({ root, gateway, getConfig, configStore }) => {
      const load = configStore.load.bind(configStore)
      configStore.load = () => { profileReads++; return load() }
      const runtime = createAgentRuntime({
        cwd: root, home: root, getConfig, configStore, approval: gateway,
        contextBudget: { maxTokens: 256000 }
      })
      commandOverrides.effort = runtime.effort
      commandOverrides.contextUsage = runtime.contextUsage
      return runtime.session
    }
  })
  testContext.after(() => rmSync(ui.root, { recursive: true, force: true }))
  async function submit(line) {
    await ui.send(line)
    await ui.send('\r')
  }
  return { ui, requests, submit, profileReads: () => profileReads }
}

test('/effort defaults to medium, can cancel and sends all three selected levels', async (testContext) => {
  const { ui, requests, submit } = await mountEffortTty(testContext)
  assert.match(ui.last(), /⊙ 中 · \/effort/)
  await submit('first')
  await ui.waitFor(() => requests.length > 0 && !ui.session.isBusy)
  assert.equal(requests[0].reasoning_effort, 'medium')
  await submit('/effort')
  await ui.waitFor((frame) => frame.includes('选择思考强度') && frame.includes('❯ 中'))
  await ui.send('\x1b[B')
  await ui.send('\x1b')
  await ui.waitFor((frame) => !frame.includes('选择思考强度') && frame.includes('⊙ 中 · /effort'))
  await submit('/effort')
  await ui.waitFor((frame) => frame.includes('选择思考强度'))
  await ui.send('\x1b[B')
  await ui.send('\r')
  await ui.waitFor((frame) => frame.includes('⊙ 高 · /effort'))
  await submit('hello')
  await ui.waitFor((frame) => requests.length === 2 && !ui.session.isBusy && frame.includes('◔ 32.8%'))
  assert.equal(requests.at(-1).reasoning_effort, 'high')
  await submit('/effort low')
  await ui.waitFor((frame) => frame.includes('⊙ 低 · /effort'))
  await submit('again')
  await ui.waitFor(() => requests.length === 3 && !ui.session.isBusy)
  await submit('/effort medium')
  await ui.waitFor((frame) => frame.includes('⊙ 中 · /effort'))
  await submit('last')
  await ui.waitFor(() => requests.length === 4 && !ui.session.isBusy)
  assert.deepEqual(requests.map((body) => body.reasoning_effort), ['medium', 'high', 'low', 'medium'])
  assert.doesNotMatch(ui.raw(), /下一次请求生效/)
})

test('/effort shows an omitted parameter after compatibility retry and clears it on a new choice', async (testContext) => {
  const { ui, requests, submit, profileReads } = await mountEffortTty(testContext, { rejectMedium: true, model: 'fixture' })
  await submit('first')
  await ui.waitFor((frame) => !ui.session.isBusy && frame.includes('ok'))
  const previous = profileReads()
  assert.equal(ui.session.lastWireEffort, 'omitted')
  assert.equal(profileReads(), previous)
  assert.deepEqual(requests.map(body => body.reasoning_effort), ['medium', undefined])
  assert.deepEqual(requests[1].stream_options, { include_usage: true })
  assert.match(ui.last(), /⊙ 中（上次未发送） · \/effort/)
  await submit('/effort')
  assert.match(ui.last(), /选择思考强度.*上次未发送/)
  assert.match(ui.last(), /❯ 中/)
  await ui.send('\x1b[B')
  await ui.send('\r')
  await ui.waitFor(frame => frame.includes('⊙ 高 · /effort'))
  assert.doesNotMatch(ui.last(), /上次未发送/)
  await submit('again')
  await ui.waitFor(() => requests.length === 3 && !ui.session.isBusy)
  assert.equal(requests.at(-1).reasoning_effort, 'high')
  assert.equal(ui.session.lastWireEffort, 'high')
})

test('/effort distinguishes the frozen turn, the next setting and unsupported effort', async () => {
  const session = { activeReasoningEffort: 'medium' }
  const effort = { current: () => 'high', choices: ['low', 'medium', 'high'] }
  const context = { session, effort, lang: 'zh', interactive: false }
  assert.match((await runCommand('/effort', context)).message, /中（下轮高）/)
  session.lastWireEffort = 'low'
  assert.match((await runCommand('/effort', context)).message, /中（上次发送低，下轮高）/)
  session.activeReasoningEffort = undefined
  session.lastWireEffort = 'omitted'
  assert.match((await runCommand('/effort', context)).message, /高（上次未发送）/)
  effort.supported = false
  assert.match((await runCommand('/effort', context)).message, /高（不支持）/)
})

test('/effort overrides the initial environment setting on the next turn', async (testContext) => {
  const { ui, requests, submit } = await mountEffortTty(testContext, { envEffort: ' HIGH ' })
  assert.match(ui.last(), /⊙ 高 · \/effort/)
  await submit('first')
  await ui.waitFor(() => requests.length === 1 && !ui.session.isBusy)
  await submit('/effort low')
  await ui.waitFor(frame => frame.includes('⊙ 低 · /effort'))
  await submit('second')
  await ui.waitFor(() => requests.length === 2 && !ui.session.isBusy)
  assert.deepEqual(requests.map(body => body.reasoning_effort), ['high', 'low'])
})
