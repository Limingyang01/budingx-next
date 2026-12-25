import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtempSync, appendFileSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Session } from '../../tui/dist/core/session.js'
import { normalizeForApi } from '../../tui/dist/core/normalize.js'
import { toAnthropicBody } from '../../tui/dist/provider/anthropic.js'

const png = {
  mediaType: 'image/png',
  width: 1,
  height: 1,
  data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j6L8AAAAASUVORK5CYII='
}
const marker = 'sp012-private-entry-49c'
const policy = {
  getMode: () => 'full_access',
  decide: () => ({ action: 'allow', reason: 'full' }),
  canRemember: () => true,
  remember() {}
}
const input = { action: 'type', text: marker }
const call = (index, id, name = 'Browser', params = input) => ({
  type: 'tool_call_delta',
  index,
  callId: id,
  nameDelta: name,
  argsDelta: JSON.stringify(params)
})

function providerFor(batches) {
  const requests = []
  return {
    requests,
    async *stream(request) {
      const batch = batches[requests.length] || []
      requests.push(request)
      for (const event of batch) yield event
      if (!batch.length) yield { type: 'text_delta', text: 'ok' }
      yield { type: 'message_completed', finishReason: batch.length ? 'tool_calls' : 'stop' }
    }
  }
}

function makeSession(provider, opts) {
  return new Session({
    provider,
    permissionPolicy: policy,
    resolveSnapshot: () => ({
      modelId: 'm',
      model: 'm',
      baseUrlHost: 'local',
      capabilities: { tools: true, vision: true }
    }),
    approval: { request: async () => ({ outcome: 'deny', via: 'user' }) },
    ...opts
  })
}

async function run(session) {
  await new Promise((resolve) => {
    const off = session.on((event) => {
      if (event.type === 'turn_finalized') {
        off()
        resolve()
      }
    })
    session.submit('test')
  })
}

for (const vision of [undefined, true, false]) {
  test('workspace Read image reaches both request formats only when vision permits: ' + vision, async t => {
    const { createWorkspace } = await import('../../tui/dist/workspace/paths.js')
    const { createWorkspaceTools } = await import('../../tui/dist/workspace/tools.js')
    const root = mkdtempSync(join(tmpdir(), 'read-picture-'))
    t.after(() => rmSync(root, { recursive: true, force: true }))
    writeFileSync(join(root, 'contact.png'), Buffer.from(png.data, 'base64'))
    const provider = providerFor([[call(0, 'read-picture', 'Read', { file_path: 'contact.png' })]])
    const session = makeSession(provider, {
      tools: createWorkspaceTools(createWorkspace(root)).tools,
      resolveSnapshot: () => ({ modelId:'m', model:'m', baseUrlHost:'local', capabilities:{ tools:true, vision } })
    })
    t.after(() => session.dispose())
    const events = []
    session.on(e => events.push(e))
    await run(session)
    const request = provider.requests[1]
    const result = request.messages.find(m => m.tool_call_id === 'read-picture')
    const anthropic = toAnthropicBody(request).messages.at(-1).content
    assert.ok(!JSON.stringify([events, session.publicHistory]).includes(png.data))
    if (vision === false) {
      assert.match(result.content, /图片未附加：当前模型不支持视觉输入/)
      assert.doesNotMatch(JSON.stringify(request.messages), /image_url/)
      assert.deepEqual(anthropic.map(block => block.type), ['tool_result'])
      return
    }
    assert.equal(request.messages.at(-2), result)
    assert.equal(result.content.match(/1 image\(s\) attached/g)?.length, 1)
    const [label, picture] = request.messages.at(-1).content
    assert.equal(label.text, '<tool_image call_id="read-picture"/>')
    assert.equal(picture.image_url.url, 'data:image/png;base64,' + png.data)
    assert.deepEqual(anthropic.map(block => block.type), ['tool_result', 'text', 'image'])
    assert.equal(anthropic[2].source.data, png.data)
  })
}

test('TI-06/07 真实审批来源、owner 及敏感输入记录隔离', async (t) => {
  for (const via of ['user', 'policy']) {
    const dir = mkdtempSync(join(tmpdir(), 'budingx-private-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    const file = join(dir, 'records.jsonl')
    const publicPayloads = []
    const executed = []
    const preflights = []
    const provider = providerFor([[call(0, 'a')]])
    const session = makeSession(provider, {
      transcript: {
        append(record) {
          appendFileSync(file, JSON.stringify(record) + '\n')
        }
      },
      tracer: {
        begin() {
          return { id: 'trace' }
        },
        end() {},
        setAttributes() {},
        setPayload(_span, _key, value) {
          publicPayloads.push(value)
        }
      },
      tools: [
        {
          name: 'Browser',
          redactInput(args) {
            return { action: args.action, text: '[redacted]' }
          },
          mandatoryApproval(_input, context) {
            preflights.push(context?.sessionId)
            return true
          },
          describe(args) {
            return JSON.stringify(args)
          },
          async execute(args, ctx) {
            executed.push({ args, owner: ctx.sessionId, user: ctx.userApproved, approved: ctx.approved })
            return 'ok'
          }
        }
      ],
      approval: {
        request: async (req) => {
          publicPayloads.push(req)
          return { outcome: 'allow', via }
        }
      }
    })
    t.after(() => session.dispose())
    session.on((e) => publicPayloads.push(e))
    await run(session)
    assert.deepEqual(preflights, [session.id])
    assert.deepEqual(executed, [{ args: input, owner: session.id, user: via === 'user', approved: true }])
    assert.ok(!readFileSync(file, 'utf8').includes(marker))
    assert.ok(!JSON.stringify(publicPayloads).includes(marker))
    assert.ok(!JSON.stringify(provider.requests[1].messages).includes(marker))
  }
})

test('TI-01/02/04 同一批工具的结果完整后才发送图片，转录可恢复，两种协议顺序合法', async (t) => {
  const provider = providerFor([[call(0, 'one', 'Capture', {}), call(1, 'two', 'Read', {})]])
  const session = makeSession(provider, {
    tools: [
      {
        name: 'Capture',
        concurrencySafe: true,
        describe: () => 'capture',
        execute: async () => ({ text: 'image text', images: [png] })
      },
      { name: 'Read', concurrencySafe: true, describe: () => 'read', execute: async () => 'read text' }
    ]
  })
  t.after(() => session.dispose())
  const events = []
  session.on((e) => events.push(e))
  await run(session)
  const msgs = provider.requests[1].messages
  const assistant = msgs.findIndex((m) => m.tool_calls)
  assert.deepEqual(
    msgs.slice(assistant + 1).map((m) => [m.role, m.tool_call_id]),
    [
      ['tool', 'one'],
      ['tool', 'two'],
      ['user', undefined]
    ]
  )
  const parts = msgs.at(-1).content
  assert.equal(parts.find((p) => p.type === 'image_url').image_url.url, 'data:image/png;base64,' + png.data)
  assert.ok(!JSON.stringify(events).includes(png.data))
  const body = toAnthropicBody(provider.requests[1])
  assert.deepEqual(
    body.messages.at(-1).content.map((b) => b.type),
    ['tool_result', 'tool_result', 'text', 'image']
  )
  const restored = makeSession(providerFor([]), {})
  t.after(() => restored.dispose())
  const visible = []
  restored.on((e) => visible.push(e))
  restored.restoreHistory(JSON.parse(JSON.stringify(session.history)))
  assert.deepEqual(normalizeForApi(restored.history).find((m) => Array.isArray(m.content)).content, parts)
  assert.ok(!JSON.stringify(visible).includes(png.data))
  assert.ok(restored.publicHistory.some((m) => m.role === 'tool'))
  assert.ok(!JSON.stringify(restored.publicHistory).includes(png.data))
})

test('TI-02 缺失结果先补位，其他调用的孤立图片不能进入模型', () => {
  const messages = [
    {
      id: 'a',
      role: 'assistant',
      blocks: ['x', 'y'].map((id) => ({ type: 'tool_use', id, name: 't', input: {} }))
    },
    {
      id: 'b',
      role: 'tool',
      blocks: [
        { type: 'tool_result', callId: 'x', content: 'done', isError: false },
        { type: 'tool_image', callId: 'x', id: 1, ...png },
        { type: 'tool_image', callId: 'z', id: 2, ...png }
      ]
    }
  ]
  const result = normalizeForApi(messages)
  assert.deepEqual(
    result.map((m) => [m.role, m.tool_call_id]),
    [
      ['assistant', undefined],
      ['tool', 'x'],
      ['tool', 'y'],
      ['user', undefined]
    ]
  )
  assert.equal(result.at(-1).content.filter((p) => p.type === 'image_url').length, 1)
})

test('TI-06 入口前置拒绝保留固定提示，不调用 hook、policy、审批或执行器', async (t) => {
  for (const mode of ['read_only', 'workspace_edit']) {
    const observed = []
    const provider = providerFor([[call(0, 'a')]])
    const session = makeSession(provider, {
      permissionPolicy: {
        ...policy,
        getMode: () => mode,
        decide() {
          observed.push('policy')
          return { action: 'allow' }
        }
      },
      approval: {
        request: async () => {
          observed.push('approval')
          return { outcome: 'allow', via: 'user' }
        }
      },
      hooks: {
        run(event) {
          if (event === 'PreToolUse') observed.push('hook')
          return {}
        }
      },
      tools: [
        {
          name: 'Browser',
          describe: () => 'browser',
          preflight: (_args, ctx) => {
            assert.equal(ctx.sessionId, session.id)
            assert.equal(ctx.permissionMode, mode)
            return '该命令只有全自动模式才能使用'
          },
          execute: async () => {
            observed.push('execute')
            return 'ran'
          }
        }
      ]
    })
    t.after(() => session.dispose())
    await run(session)
    assert.deepEqual(observed, [])
    assert.match(
      provider.requests[1].messages.find((m) => m.role === 'tool').content,
      /该命令只有全自动模式才能使用/
    )
  }
})

test('TI-01/03 无视觉或损坏图片得到文本说明，无图片请求', async (t) => {
  for (const vision of [false, true]) {
    const provider = providerFor([[call(0, 'i', 'Capture', {})]])
    const session = makeSession(provider, {
      resolveSnapshot: () => ({
        modelId: 'm',
        model: 'm',
        baseUrlHost: 'local',
        capabilities: { tools: true, vision }
      }),
      tools: [
        {
          name: 'Capture',
          describe: () => 'capture',
          execute: async () => ({
            text: 'file saved',
            images: [vision ? { ...png, data: 'not base64' } : png]
          })
        }
      ]
    })
    t.after(() => session.dispose())
    await run(session)
    const result = provider.requests[1].messages.find((m) => m.role === 'tool')
    assert.match(result.content, /file saved/)
    assert.match(result.content, /图|image/i)
    assert.ok(!JSON.stringify(provider.requests[1].messages).includes('data:image'))
  }
})

test('TI-03/04 工具图片与用户图片共享预算，恢复时损坏数据只保留文本', async (t) => {
  const provider = providerFor([[call(0, 'shot', 'Capture', {})]])
  const session = makeSession(provider, {
    tools: [
      { name: 'Capture', describe: () => 'capture', execute: async () => ({ text: 'saved', images: [png] }) }
    ]
  })
  t.after(() => session.dispose())
  session.restoreHistory([
    {
      role: 'user',
      id: 'history',
      blocks: Array.from({ length: 100 }, (_, i) => ({ type: 'image', id: i + 1, ...png }))
    }
  ])
  await run(session)
  const parts = provider.requests[1].messages.flatMap((m) => (Array.isArray(m.content) ? m.content : []))
  assert.equal(parts.filter((p) => p.type === 'image_url').length, 100)
  const history = structuredClone(session.history)
  const tool = history.find((m) => m.role === 'tool')
  const block = tool.blocks.find((b) => b.type === 'tool_image')
  assert.ok(block)
  block.data = 'corrupt'
  session.restoreHistory(history)
  const restored = session.history.find((m) => m.role === 'tool')
  assert.ok(!restored.blocks.some((b) => b.type === 'tool_image'))
  assert.match(restored.blocks[0].content, /损坏|损毀|corrupt/i)
})

test('TI-04 缺失整个工具图片块时，恢复结果撤销原有附图成功说明', async (t) => {
  const provider = providerFor([[call(0, 'shot', 'Capture', {})]])
  const session = makeSession(provider, {
    tools: [
      { name: 'Capture', describe: () => 'capture', execute: async () => ({ text: 'saved', images: [png] }) }
    ]
  })
  t.after(() => session.dispose())
  await run(session)
  const history = structuredClone(session.history)
  const message = history.find((m) => m.role === 'tool')
  message.blocks = message.blocks.filter((block) => block.type !== 'tool_image')
  session.restoreHistory(history)
  const result = session.history.find((m) => m.role === 'tool').blocks[0]
  assert.match(result.content, /缺失|损坏/)
  assert.doesNotMatch(result.content, /1 image\(s\) attached/)
})

test('TI-01 边界 MIME、尺寸、base64 长度和每次上限', async (t) => {
  const goodBytes = Buffer.from(png.data, 'base64')
  const maxBytes = Buffer.alloc((1572864 * 3) / 4)
  goodBytes.copy(maxBytes)
  goodBytes.copy(maxBytes, maxBytes.length - 12, goodBytes.length - 12)
  const atLimit = { ...png, data: maxBytes.toString('base64') }
  const candidates = [
    { ...png, mediaType: 'image/jpeg' },
    { ...png, width: 1569 },
    { ...atLimit, data: atLimit.data + 'AAAA' },
    atLimit,
    png,
    png
  ]
  const provider = providerFor([[call(0, 'shot', 'Capture', {})]])
  const session = makeSession(provider, {
    tools: [
      {
        name: 'Capture',
        describe: () => 'capture',
        execute: async () => ({ text: 'saved', images: candidates })
      }
    ]
  })
  t.after(() => session.dispose())
  await run(session)
  const message = session.history.find((m) => m.role === 'tool')
  assert.equal(message.blocks.filter((b) => b.type === 'tool_image').length, 2)
  assert.match(message.blocks[0].content, /无效|上限/)
  assert.equal(message.blocks[1].data.length, 1572864)
})

test('TI-02 HTTP 协议回环：两种真实适配器发送工具结果后传递哈希相同的图片', async (t) => {
  const { createServer } = await import('node:http')
  const { once } = await import('node:events')
  const { createHash } = await import('node:crypto')
  const { createOpenAiProvider } = await import('../../tui/dist/provider/openai.js')
  const { createAnthropicProvider } = await import('../../tui/dist/provider/anthropic.js')
  const { startFrame, textBlock, deltaFrame, stopFrame } =
    await import('../../provider/test/anthropic-helpers.mjs')
  const received = []
  const server = createServer(async (req, res) => {
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    received.push(JSON.parse(Buffer.concat(chunks)))
    const anthropic = req.url.endsWith('/messages')
    const frames = anthropic
      ? [startFrame(), ...textBlock(0, 'ok'), deltaFrame('end_turn', 2), stopFrame]
      : [{ choices: [{ delta: { content: 'ok' }, finish_reason: 'stop' }] }]
    res.writeHead(200, { 'Content-Type': 'text/event-stream' })
    res.end(
      frames.map((f) => 'data: ' + JSON.stringify(f) + '\n\n').join('') +
        (anthropic ? '' : 'data: [DONE]\n\n')
    )
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => {
    server.closeAllConnections()
    server.close()
  })
  const history = [
    { id: 'q', role: 'user', blocks: [{ type: 'text', text: 'test' }] },
    { id: 'a', role: 'assistant', blocks: [{ type: 'tool_use', id: 'capture', name: 'Capture', input: {} }] },
    {
      id: 'r',
      role: 'tool',
      blocks: [
        { type: 'tool_result', callId: 'capture', content: 'ok', isError: false },
        { type: 'tool_image', callId: 'capture', id: 1, ...png }
      ]
    }
  ]
  for (const factory of [createOpenAiProvider, createAnthropicProvider]) {
    const p = factory({
      baseUrl: 'http://127.0.0.1:' + server.address().port + '/v1',
      limits: { maxAttempts: 1 }
    })
    const events = []
    for await (const event of p.stream({ model: 'fixture', messages: normalizeForApi(history) }))
      events.push(event)
    assert.ok(events.some((e) => e.type === 'message_completed'))
  }
  const [openai, anthropic] = received
  assert.equal(openai.messages.at(-2).tool_call_id, 'capture')
  assert.equal(anthropic.messages.at(-1).content[0].tool_use_id, 'capture')
  const hash = (data) => createHash('sha256').update(Buffer.from(data, 'base64')).digest('hex')
  assert.equal(hash(openai.messages.at(-1).content.at(-1).image_url.url.split(',')[1]), hash(png.data))
  assert.equal(hash(anthropic.messages.at(-1).content.at(-1).source.data), hash(png.data))
})

test('TI-05 宿主 history 与三种用户导出格式隐藏工具图片内容', async (t) => {
  const { createHostEngine } = await import('../../tui/dist/tui/host-engine.js')
  const { serializeSession } = await import('../../tui/dist/tui/export.js')
  const provider = providerFor([[call(0, 'capture', 'Capture', {})]])
  const session = makeSession(provider, {
    tools: [
      {
        name: 'Capture',
        describe: () => 'capture',
        execute: async () => ({ text: 'captured', images: [png] })
      }
    ]
  })
  t.after(() => session.dispose())
  await run(session)
  const engine = createHostEngine({ runtime: { session, policy }, workspaceId: 'temporary-workspace' })
  const serialized = ['jsonl', 'text', 'markdown'].map((format) => serializeSession(session.history, format))
  for (const output of [JSON.stringify(engine.history()), ...serialized]) {
    assert.match(output, /captured/)
    assert.ok(!output.includes(png.data), 'model-only image reached public output')
  }
})

test('a failed desktop action can attach a refreshed frame without dropping the error or leaking it to tracing', async t => {
  const provider = providerFor([[call(0,'fail','computer_keypress',{keys:['down']})]])
  const payloads = []
  const session = makeSession(provider,{
    tracer:{ begin:()=>({id:'x'}), end(){}, setAttributes(){}, setPayload(_h,_k,v){payloads.push(v)} },
    tools:['computer_keypress','computer_screenshot'].map(name=>({
      name, desktopTool:true, describe:()=>name,
      async execute(_,ctx){
        ctx.desktopRecoveryFrame?.(png)
        throw Object.assign(Error('failure'),{code:'BUDINGX_COMPUTER_017'})
      }
    }))
  })
  t.after(()=>session.dispose())
  await run(session)
  const next = JSON.stringify(provider.requests[1].messages)
  assert.ok(next.includes('failure'))
  assert.ok(next.includes(png.data))
  assert.ok(!JSON.stringify(payloads).includes(png.data))
})
