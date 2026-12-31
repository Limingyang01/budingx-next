import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { test } from 'node:test'
import { createOpenAiProvider, discoverModels, probe } from '../../tui/dist/provider/openai.js'

async function withServer(t, handler) {
  const server = createServer(handler)
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => {
    server.closeAllConnections()
    server.close()
  })
  return `http://127.0.0.1:${server.address().port}/v1`
}

async function collect(provider, request) {
  const events = []
  for await (const event of provider.stream(request)) events.push(event)
  return events
}

function sse(...frames) {
  return (
    frames.map((frame) => `data: ${JSON.stringify(frame)}\n\n`).join('') +
    'data: [DONE]\n\n'
  )
}

test('HTTP 错误分类互不混淆且不泄漏 key 明文', async (t) => {
  const cases = [
    [401, 'auth'],
    [403, 'auth'],
    [404, 'not_found'],
    [429, 'rate_limited'],
    [500, 'overloaded'],
    [400, 'bad_request']
  ]
  for (const [status, expected] of cases) {
    const baseUrl = await withServer(t, (_req, res) => {
      res.writeHead(status)
      res.end('secret upstream body test-only-key')
    })
    const provider = createOpenAiProvider({
      baseUrl,
      apiKey: 'test-only-key',
      limits: { maxAttempts: 1 }
    })
    const events = await collect(provider, { model: 'm', messages: [] })
    const failure = events.find((event) => event.type === 'failed')
    assert.ok(failure, `status ${status} must fail`)
    assert.equal(failure.error.class, expected)
    assert.match(failure.error.code, /^BUDINGX_PROVIDER_\d+$/)
    assert.equal(failure.error.message.includes('test-only-key'), false)
    assert.equal(failure.error.message.includes('upstream body'), false)
    assert.equal(failure.error.status, status)
  }
})

test('流截断与非法事件归为 invalid_stream', async (t) => {
  const truncated = await withServer(t, (_req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/event-stream' })
    res.end('data: {"choices":[{"delta":{"content":"partial"}}]}\n\n')
  })
  const provider = createOpenAiProvider({
    baseUrl: truncated,
    limits: { maxAttempts: 1 }
  })
  const events = await collect(provider, { model: 'm', messages: [] })
  const failure = events.find((event) => event.type === 'failed')
  assert.equal(failure.error.class, 'invalid_stream')

  const malformed = await withServer(t, (_req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/event-stream' })
    res.end('data: not-json\n\n')
  })
  const malformedProvider = createOpenAiProvider({
    baseUrl: malformed,
    limits: { maxAttempts: 1 }
  })
  const malformedEvents = await collect(malformedProvider, { model: 'm', messages: [] })
  const malformedFailure = malformedEvents.find((event) => event.type === 'failed')
  assert.equal(malformedFailure.error.class, 'invalid_stream')
})

test('非 SSE 响应明确失败', async (t) => {
  const baseUrl = await withServer(t, (_req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end('{}')
  })
  const provider = createOpenAiProvider({ baseUrl, limits: { maxAttempts: 1 } })
  const events = await collect(provider, { model: 'm', messages: [] })
  const failure = events.find((event) => event.type === 'failed')
  assert.equal(failure.error.class, 'invalid_stream')
})

test('重试尊重 Retry-After 且达上限后明确失败', async (t) => {
  const baseUrl = await withServer(t, (_req, res) => {
    res.writeHead(429, { 'Retry-After': '2' })
    res.end('slow down')
  })
  const delays = []
  const provider = createOpenAiProvider({
    baseUrl,
    apiKey: 'test-only-key',
    limits: { maxAttempts: 3 },
    sleep: async (ms) => {
      delays.push(ms)
    }
  })
  const events = await collect(provider, { model: 'm', messages: [] })
  const retries = events.filter((event) => event.type === 'retry')
  assert.equal(retries.length, 2)
  assert.deepEqual(delays, [2000, 2000])
  assert.equal(retries[0].errorClass, 'rate_limited')
  assert.equal(retries[0].maxAttempts, 3)
  const failure = events.find((event) => event.type === 'failed')
  assert.equal(failure.error.class, 'rate_limited')
  assert.equal(failure.error.retryable, true)
})

test('连续 5xx 走指数退避且模型始终不变（无静默换模型）', async (t) => {
  const bodies = []
  const baseUrl = await withServer(t, async (req, res) => {
    let body = ''
    for await (const chunk of req) body += chunk
    bodies.push(JSON.parse(body))
    res.writeHead(503)
    res.end('overloaded')
  })
  const delays = []
  const provider = createOpenAiProvider({
    baseUrl,
    limits: { maxAttempts: 4 },
    sleep: async (ms) => {
      delays.push(ms)
    }
  })
  const events = await collect(provider, { model: 'only-model', messages: [] })
  assert.equal(events.filter((event) => event.type === 'retry').length, 3)
  assert.ok(delays[1] > delays[0], 'delays must grow')
  assert.ok(delays[2] > delays[1], 'delays must keep growing')
  assert.equal(bodies.length, 4)
  for (const body of bodies) assert.equal(body.model, 'only-model')
})

test('中途 abort 归类为 aborted 且不重试', async (t) => {
  const baseUrl = await withServer(t, (_req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/event-stream' })
    res.write('data: {"choices":[{"delta":{"content":"partial"}}]}\n\n')
  })
  const provider = createOpenAiProvider({ baseUrl, limits: { maxAttempts: 3 } })
  const controller = new AbortController()
  const events = []
  for await (const event of provider.stream({
    model: 'm',
    messages: [],
    signal: controller.signal
  })) {
    events.push(event)
    if (event.type === 'text_delta') controller.abort()
  }
  const failure = events.find((event) => event.type === 'failed')
  assert.equal(failure.error.class, 'aborted')
  assert.equal(events.filter((event) => event.type === 'retry').length, 0)
})

test('响应超长与单事件超限触发明确限额错误', async (t) => {
  const long = await withServer(t, (_req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/event-stream' })
    res.end(sse({ choices: [{ delta: { content: 'x'.repeat(200) } }] }))
  })
  const provider = createOpenAiProvider({
    baseUrl: long,
    limits: { maxAttempts: 1, maxResponseChars: 50 }
  })
  const events = await collect(provider, { model: 'm', messages: [] })
  const failure = events.find((event) => event.type === 'failed')
  assert.equal(failure.error.class, 'context_overflow')
  assert.equal(failure.error.code, 'BUDINGX_PROVIDER_014')

  const huge = await withServer(t, (_req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/event-stream' })
    res.end('data: ' + 'x'.repeat(5000) + '\n\n')
  })
  const hugeProvider = createOpenAiProvider({
    baseUrl: huge,
    limits: { maxAttempts: 1, eventBufferBytes: 1024 }
  })
  const hugeEvents = await collect(hugeProvider, { model: 'm', messages: [] })
  const hugeFailure = hugeEvents.find((event) => event.type === 'failed')
  assert.equal(hugeFailure.error.code, 'BUDINGX_PROVIDER_013')
})

test('流式响应产出增量文本与完成事件', async (t) => {
  const baseUrl = await withServer(t, (_req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/event-stream' })
    res.end(
      sse(
        { choices: [{ delta: { content: '你' } }] },
        { choices: [{ delta: { content: '好' } }] },
        { choices: [{ finish_reason: 'stop' }] }
      )
    )
  })
  const provider = createOpenAiProvider({ baseUrl, limits: { maxAttempts: 1 } })
  const events = await collect(provider, { model: 'm', messages: [] })
  const text = events
    .filter((event) => event.type === 'text_delta')
    .map((event) => event.text)
    .join('')
  assert.equal(text, '你好')
  const completed = events.find((event) => event.type === 'message_completed')
  assert.equal(completed.finishReason, 'stop')
  const types = events.map((event) => event.type)
  assert.ok(types.indexOf('text_delta') < types.indexOf('message_completed'))
})

test('object-valued tool arguments are serialized once without dropping desktop fields', async t => {
  const input = { elementId: 'uia:fixture', value: 'Chart' }
  const baseUrl = await withServer(t, (_req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/event-stream' })
    res.end(sse({ choices: [{ delta: { tool_calls: [
      { index: 0, id: 'c1', function: { name: 'computer_set_value', arguments: input } }
    ] }, finish_reason: 'tool_calls' }] }))
  })
  const events = await collect(createOpenAiProvider({ baseUrl }), { model: 'm', messages: [] })
  assert.equal(events.find(event => event.type === 'tool_call_delta').argsDelta, JSON.stringify(input))
})

test('工具调用片段按事件产出并保留缺省 index', async (t) => {
  const baseUrl = await withServer(t, (_req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/event-stream' })
    res.end(
      'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"c1","function":{"name":"read_file","arguments":"{}"}}]}}]}\n\n' +
        'data: {"choices":[{"delta":{"tool_calls":[{"function":{"arguments":"{\\"a\\":1}"}}]}}]}\n\n' +
        'data: {"choices":[{"finish_reason":"tool_calls"}]}\n\n' +
        'data: [DONE]\n\n'
    )
  })
  const provider = createOpenAiProvider({ baseUrl, limits: { maxAttempts: 1 } })
  const events = await collect(provider, { model: 'm', messages: [] })
  const fragments = events.filter((event) => event.type === 'tool_call_delta')
  assert.equal(fragments.length, 2)
  assert.equal(fragments[0].index, 0)
  assert.equal(fragments[0].callId, 'c1')
  assert.equal(fragments[0].nameDelta, 'read_file')
  assert.equal(fragments[1].index, undefined)
  assert.equal(fragments[1].argsDelta, '{"a":1}')
  const completed = events.find((event) => event.type === 'message_completed')
  assert.equal(completed.finishReason, 'tool_calls')
})

test('流式请求显式索要用量并在完成事件里带回 usage', async (t) => {
  let body
  const baseUrl = await withServer(t, async (req, res) => {
    let raw = ''
    for await (const chunk of req) raw += chunk
    body = JSON.parse(raw)
    res.writeHead(200, { 'Content-Type': 'text/event-stream' })
    res.end(
      sse(
        { choices: [{ delta: { content: 'ok' } }] },
        { choices: [{ finish_reason: 'stop' }] },
        { choices: [], usage: { prompt_tokens: 11, completion_tokens: 7 } }
      )
    )
  })
  const provider = createOpenAiProvider({ baseUrl, limits: { maxAttempts: 1 } })
  const events = await collect(provider, { model: 'm', messages: [] })
  assert.deepEqual(body.stream_options, { include_usage: true })
  const completed = events.find((event) => event.type === 'message_completed')
  assert.deepEqual(completed.usage, { inputTokens: 11, outputTokens: 7 })
})

test('request metrics count compatibility sends, actual effort and body bytes without serializing diagnostics', async context => {
  const bodies = []
  const baseUrl = await withServer(context, async (req, res) => {
    let raw = ''
    for await (const chunk of req) raw += chunk
    bodies.push(raw)
    if (bodies.length <= 2) { res.writeHead(400); res.end(); return }
    res.writeHead(200, { 'Content-Type': 'text/event-stream' })
    res.end(sse({ choices: [{ delta: { content: 'ok' }, finish_reason: 'stop' }] }))
  })
  const provider = createOpenAiProvider({ baseUrl, limits: { maxAttempts: 1 } })
  const diagnostics = {}
  const messages = [{ role: 'user', content: 'PRIVATE_INPUT' }]
  await collect(provider, { model: 'MiniMax-M3.1-Flash', messages, reasoningEffort: 'high', diagnostics })
  assert.equal(JSON.parse(bodies[0]).reasoning_effort, 'high')
  assert.equal(diagnostics.httpAttempts, 3)
  assert.equal(diagnostics.wireEffort, 'omitted')
  assert.equal(diagnostics.wireBytes, Buffer.byteLength(bodies[2]))
  assert.ok(diagnostics.responseHeadersMs >= 0)
  assert.doesNotMatch(JSON.stringify(diagnostics), /PRIVATE|https?:/)
  assert.doesNotMatch(bodies.join(''), /diagnostics|wireEffort|httpAttempts/)
  const defaults = {}
  await collect(provider, { model: 'MiniMax-M3.1-Flash', messages, diagnostics: defaults })
  assert.equal(JSON.parse(bodies.at(-1)).reasoning_effort, 'medium')
  assert.equal(defaults.wireEffort, 'medium')
  assert.equal(defaults.httpAttempts, 1)
})

test('AC16: explicit effort rejection keeps usage and does not trigger an extra streaming retry', async () => {
  const bodies = []
  const provider = createOpenAiProvider({ baseUrl: 'http://localhost', fetchImpl: async (_, init) => {
    const body = JSON.parse(init.body)
    bodies.push(body)
    if (body.reasoning_effort) return Response.json({ error: { param: 'reasoning_effort', message: 'unsupported' } }, { status: 400 })
    const usage = body.stream_options?.include_usage ? { prompt_tokens: 100, completion_tokens: 1, prompt_tokens_details: { cached_tokens: 90 } } : undefined
    return new Response(sse({ choices: [{ delta: { content: 'ok' }, finish_reason: 'stop' }], usage }), {
      headers: { 'content-type': 'text/event-stream' }
    })
  } })
  const diagnostics = {}
  const events = await collect(provider, { model: 'm', messages: [], reasoningEffort: 'medium', diagnostics })
  assert.equal(diagnostics.httpAttempts, 2)
  assert.equal(diagnostics.wireEffort, 'omitted')
  assert.deepEqual(bodies[1].stream_options, { include_usage: true })
  assert.equal(events.find(event => event.type === 'message_completed').usage.cacheReadTokens, 90)
})

test('端点拒绝 stream_options 时去掉该字段重试一次', async (t) => {
  const bodies = []
  const baseUrl = await withServer(t, async (req, res) => {
    let raw = ''
    for await (const chunk of req) raw += chunk
    bodies.push(JSON.parse(raw))
    if (bodies.length === 1) {
      res.writeHead(400)
      res.end('unsupported stream_options')
      return
    }
    res.writeHead(200, { 'Content-Type': 'text/event-stream' })
    res.end(sse({ choices: [{ delta: { content: 'ok' } }, { finish_reason: 'stop' }] }))
  })
  const provider = createOpenAiProvider({ baseUrl, limits: { maxAttempts: 1 } })
  const events = await collect(provider, { model: 'm', messages: [] })
  assert.equal(bodies.length, 2)
  assert.deepEqual(bodies[0].stream_options, { include_usage: true })
  assert.equal('stream_options' in bodies[1], false)
  const completed = events.find((event) => event.type === 'message_completed')
  assert.ok(completed)
  assert.equal(completed.usage, undefined)
})

test('probe 探测可达性并按需检查工具能力', async (t) => {
  let calls = 0
  const baseUrl = await withServer(t, async (req, res) => {
    let body = ''
    for await (const chunk of req) body += chunk
    calls++
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end(
      JSON.stringify({
        choices: [
          {
            message: JSON.parse(body).tools
              ? {
                  tool_calls: [
                    {
                      id: 'probe-echo',
                      type: 'function',
                      function: { name: 'echo', arguments: '{}' }
                    }
                  ]
                }
              : { content: 'ok' }
          }
        ]
      })
    )
  })
  const plain = await probe({ baseUrl, model: 'm', apiKey: 'k' })
  assert.equal(plain.ok, true)
  assert.equal(calls, 1)

  const withTools = await probe({ baseUrl, model: 'm', apiKey: 'k' }, { tools: true })
  assert.equal(withTools.ok, true)
  assert.equal(withTools.supportsTools, true)
  assert.equal(calls, 3)
})

test('probe 在凭据错误时给出分类且不泄漏 key', async (t) => {
  const baseUrl = await withServer(t, (_req, res) => {
    res.writeHead(401)
    res.end('nope test-only-key')
  })
  const result = await probe({ baseUrl, model: 'm', apiKey: 'test-only-key' })
  assert.equal(result.ok, false)
  assert.equal(result.errorClass, 'auth')
  assert.equal(result.message.includes('test-only-key'), false)
})

test('G13 HTTP 200 不能冒充模型协议或工具能力', async () => {
  const profile = { baseUrl: 'https://fixture.invalid', model: 'm' }
  const bad = await probe(profile, {
    tools: true,
    fetchImpl: async () => new Response('not a model response')
  })
  assert.equal(bad.ok, false)
  assert.equal(bad.errorClass, 'invalid_stream')
  const noTool = await probe(profile, {
    tools: true,
    fetchImpl: async () => Response.json({ choices: [{ message: { content: 'ok' } }] })
  })
  assert.equal(noTool.ok, false)
  assert.equal(noTool.errorClass, 'tool_unsupported')
})
test('G14 HTTP 错误类别读取结构化错误码', async () => {
  for (const [code, expected] of [
    ['context_length_exceeded', 'context_overflow'],
    ['unsupported_tools', 'tool_unsupported']
  ]) {
    const provider = createOpenAiProvider({
      baseUrl: 'https://fixture.invalid',
      fetchImpl: async () => Response.json({ error: { code } }, { status: 400 })
    })
    assert.equal(
      (await collect(provider, { model: 'm', messages: [] })).at(-1).error.class,
      expected
    )
  }
})
test('G16 长退避等待可取消', async () => {
  let calls = 0
  const provider = createOpenAiProvider({
    baseUrl: 'https://fixture.invalid',
    fetchImpl: async () => {
      calls++
      return new Response('', { status: 429, headers: { 'Retry-After': '100' } })
    }
  })
  const controller = new AbortController()
  const events = []
  const task = (async () => {
    for await (const event of provider.stream({
      model: 'm',
      messages: [],
      signal: controller.signal
    })) {
      events.push(event)
      if (event.type === 'retry') controller.abort()
    }
  })()
  let timeout
  await Promise.race([
    task,
    new Promise((_, reject) => {
      timeout = setTimeout(() => reject(new Error('retry not cancelled')), 150)
    })
  ]).finally(() => clearTimeout(timeout))
  assert.equal(calls, 1)
  assert.equal(events.at(-1).error.class, 'aborted')
})

test('G16 Retry-After 日期形式被采用', async () => {
  const delays = []
  const date = new Date(Date.now() + 60000).toUTCString()
  const provider = createOpenAiProvider({
    baseUrl: 'https://fixture.invalid',
    limits: { maxAttempts: 2 },
    sleep: async (ms) => delays.push(ms),
    fetchImpl: async () =>
      new Response('', { status: 429, headers: { 'Retry-After': date } })
  })
  await collect(provider, { model: 'm', messages: [] })
  assert.ok(delays[0] > 58000 && delays[0] <= 60000)
})
test('PS-06 思考与工具参数同受响应上限限制', async () => {
  for (const delta of [
    { reasoning_content: 'x'.repeat(200) },
    {
      tool_calls: [
        { index: 0, id: 'c', function: { name: 'echo', arguments: 'x'.repeat(200) } }
      ]
    }
  ]) {
    const provider = createOpenAiProvider({
      baseUrl: 'https://fixture.invalid',
      limits: { maxResponseChars: 50, maxAttempts: 1 },
      fetchImpl: async () =>
        new Response(sse({ choices: [{ delta }] }), {
          headers: { 'Content-Type': 'text/event-stream' }
        })
    })
    const events = await collect(provider, { model: 'm', messages: [] })
    assert.equal(events.at(-1).type, 'failed')
    assert.equal(events.at(-1).error.code, 'BUDINGX_PROVIDER_014')
  }
})

test('live 回归：无参数工具也发送显式 object schema', async () => {
  let captured
  const provider = createOpenAiProvider({
    baseUrl: 'https://fixture.invalid',
    limits: { maxAttempts: 1 },
    fetchImpl: async (_url, options) => {
      captured = JSON.parse(options.body)
      if (!captured.tools[0].function.parameters)
        return Response.json(
          { error: { message: 'function parameters is empty' } },
          { status: 400 }
        )
      return new Response(sse({ choices: [{ delta: { content: 'ok' } }] }), {
        headers: { 'Content-Type': 'text/event-stream' }
      })
    }
  })
  const events = await collect(provider, {
    model: 'm',
    messages: [],
    tools: [{ name: 'echo', description: 'echo' }]
  })
  assert.equal(events.at(-1).type, 'message_completed')
  assert.deepEqual(captured.tools[0].function.parameters, {
    type: 'object',
    properties: {}
  })
})

test('model discovery requests compatible and DashScope lists over local HTTP', async (t) => {
  const requests = []
  const server = createServer((req, res) => {
    requests.push([req.method, req.url, req.headers.authorization])
    res.setHeader('content-type', 'application/json')
    if (req.url === '/bad/models') {
      res.writeHead(401).end('{"error":{"message":"sensitive vendor detail"}}')
    } else if (req.url === '/follow/models') {
      res.writeHead(307, { Location: '/target/models' }).end()
    } else if (req.url.startsWith('/api/v1/models')) {
      res.end('{"output":{"models":[{"model":"qwen-fixture"}]}}')
    } else {
      res.end('{"data":[{"id":"local-test"},{"id":"local-test"},{"id":"\\u001b[1munsafe"},{"ignored":true}]}')
    }
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => { server.closeAllConnections(); server.close() })
  const base = 'http://127.0.0.1:' + server.address().port
  assert.deepEqual(await discoverModels(base + '/v1/models', 'fixture-key'), ['local-test'])
  assert.deepEqual(await discoverModels(base + '/api/v1/models?page_size=100', 'fixture-key'), ['qwen-fixture'])
  await assert.rejects(discoverModels(base + '/bad/models', 'fixture-key'), /^Error: HTTP 401$/)
  await assert.rejects(discoverModels(base + '/follow/models', 'fixture-key'))
  assert.deepEqual(requests, [
    ['GET', '/v1/models', 'Bearer fixture-key'],
    ['GET', '/api/v1/models?page_size=100', 'Bearer fixture-key'],
    ['GET', '/bad/models', 'Bearer fixture-key'],
    ['GET', '/follow/models', 'Bearer fixture-key']
  ])
})

test('connection-test cancellation aborts the provider request', async () => {
  const controller = new AbortController()
  const pending = probe({ baseUrl: 'https://fixture.invalid/v1', model: 'fixture' }, {
    signal: controller.signal,
    fetchImpl: async (_, request) => new Promise((_, reject) => {
      request.signal.addEventListener('abort', () => reject(request.signal.reason), { once: true })
    })
  })
  controller.abort()
  assert.equal((await pending).ok, false)
})

test('MiniMax Flash probe reserves room for reasoning and actually checks tool calls', async () => {
  const calls = []
  const result = await probe({
    baseUrl: 'https://api.minimax.cn/v1', model: 'MiniMax-M3.1-Flash', apiKey: 'fixture'
  }, {
    tools: true,
    fetchImpl: async (url, request) => {
      const body = JSON.parse(request.body)
      calls.push({ url, body })
      if (!body.max_completion_tokens || body.max_completion_tokens < 128) {
        return Response.json({ choices: [{ finish_reason: 'length', message: { content: null, reasoning_content: 'Thinking' } }] })
      }
      return Response.json({ choices: [{ finish_reason: body.tools ? 'tool_calls' : 'stop', message: body.tools
        ? { content: null, tool_calls: [{ id: 'echo-1', type: 'function', function: { name: 'echo', arguments: '{}' } }] }
        : { content: 'ok', reasoning_content: 'Thinking' }
      }] })
    }
  })
  assert.equal(result.ok, true)
  assert.equal(result.supportsTools, true)
  assert.equal(calls.length, 2)
  assert.ok(calls.every(({ url, body }) =>
    url === 'https://api.minimax.cn/v1/chat/completions' && body.reasoning_effort === 'medium' && !('max_tokens' in body)))
})

test('a dialect-compatible MiniMax probe recognizes a reasoning-only exhausted response', async () => {
  const result = await probe({ baseUrl: 'https://api.minimax.cn/v1', model: 'MiniMax-M3.1-Flash' }, {
    fetchImpl: async () => Response.json({
      choices: [{ finish_reason: 'length', message: { content: null, reasoning_content: 'Thinking' } }]
    })
  })
  assert.equal(result.ok, true)
  assert.match(result.message, /reasoning/i)
})
