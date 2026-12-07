// SP012 0.12.2 · provider usage normalization + Anthropic cache breakpoints
// (PC-01, PC-07). Protocol fixtures only; live evidence is T11.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { toAnthropicBody, stripCacheControl, createAnthropicProvider } from '../../tui/dist/provider/anthropic.js'
import { createOpenAiProvider } from '../../tui/dist/provider/openai.js'

function sseBody(frames) {
  return frames.map((f) => `data: ${JSON.stringify(f)}\n\n`).join('') + 'data: [DONE]\n\n'
}

async function collect(provider, request) {
  const events = []
  for await (const event of provider.stream(request)) events.push(event)
  return events
}

const baseRequest = {
  model: 'MiniMax-M3.1-Flash',
  messages: [
    { role: 'system', content: 'S1 static' },
    { role: 'system', content: 'S2 session' },
    { role: 'user', content: 'hi' }
  ],
  tools: [{ name: 'Read', description: 'read', parameters: { type: 'object', properties: {} } }]
}

test('OpenAI usage subtracts cached_tokens from prompt_tokens (PC-01)', async () => {
  const frames = [
    { choices: [{ delta: { content: 'ok' }, finish_reason: 'stop' }] },
    { choices: [], usage: { prompt_tokens: 1200, completion_tokens: 300, total_tokens: 1500, prompt_tokens_details: { cached_tokens: 800 } } }
  ]
  const provider = createOpenAiProvider({ baseUrl: 'https://example.test/v1', fetchImpl: async () => new Response(sseBody(frames), { status: 200, headers: { 'content-type': 'text/event-stream' } }) })
  const events = await collect(provider, { model: 'm', messages: [{ role: 'user', content: 'hi' }] })
  const completed = events.find((e) => e.type === 'message_completed')
  assert.equal(completed.usage.inputTokens, 400)
  assert.equal(completed.usage.cacheReadTokens, 800)
  assert.equal(completed.usage.outputTokens, 300)
  assert.equal(completed.usage.totalTokens, 1500)
  const midUsage = events.find((e) => e.type === 'usage')
  assert.ok(midUsage, 'mid-stream usage event emitted')
  assert.equal(midUsage.usage.cacheReadTokens, 800)
})

test('OpenAI usage without cache fields keeps undefined (PC-01/PC-12)', async () => {
  const body = 'data: ' + JSON.stringify({ choices: [{ delta: { content: 'ok' }, finish_reason: 'stop' }] }) + '\n\n'
    + 'data: ' + JSON.stringify({ choices: [], usage: { prompt_tokens: 100, completion_tokens: 5 } }) + '\n\n'
    + 'data: [DONE]\n\n'
  const provider = createOpenAiProvider({ baseUrl: 'https://example.test/v1', fetchImpl: async () => new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } }) })
  const events = await collect(provider, { model: 'm', messages: [{ role: 'user', content: 'hi' }] })
  const usage = events.find((e) => e.type === 'message_completed').usage
  assert.equal(usage.inputTokens, 100)
  assert.equal(usage.cacheReadTokens, undefined)
})

for (const [name, inputUsage] of [
  ['DeepSeek', { prompt_cache_hit_tokens: 900, prompt_cache_miss_tokens: 100 }],
  ['OpenAI', { prompt_tokens: 1000, prompt_tokens_details: { cached_tokens: 900 } }]
]) {
  test(name + ' cache usage survives an output-only final frame', async () => {
    const frames = [
      { choices: [{ delta: { content: 'ok' }, finish_reason: 'stop' }], usage: inputUsage },
      { choices: [], usage: { completion_tokens: 20, total_tokens: 1020 } }
    ]
    const provider = createOpenAiProvider({
      baseUrl: 'https://example.test/v1',
      fetchImpl: async () => new Response(sseBody(frames), { headers: { 'content-type': 'text/event-stream' } })
    })
    const events = await collect(provider, baseRequest)
    const expected = { inputTokens: 100, cacheReadTokens: 900, outputTokens: 20, totalTokens: 1020 }
    assert.deepEqual(events.filter((e) => e.type === 'usage').at(-1)?.usage, expected)
    assert.deepEqual(events.find((e) => e.type === 'message_completed')?.usage, expected)
  })
}

test('OpenAI usage keeps an explicit miss and drops an impossible cache count', async () => {
  const frames = [
    { choices: [{ delta: { content: 'ok' }, finish_reason: 'stop' }], usage: { prompt_tokens: 100, prompt_tokens_details: { cached_tokens: 0 } } },
    { choices: [], usage: { prompt_tokens: 100, prompt_tokens_details: { cached_tokens: 900 } } }
  ]
  const provider = createOpenAiProvider({
    baseUrl: 'https://example.test/v1',
    fetchImpl: async () => new Response(sseBody(frames), { headers: { 'content-type': 'text/event-stream' } })
  })
  const events = await collect(provider, baseRequest)
  assert.deepEqual(events.find((e) => e.type === 'usage')?.usage, { inputTokens: 100, cacheReadTokens: 0 })
  assert.deepEqual(events.find((e) => e.type === 'message_completed')?.usage, { inputTokens: 100 })
})

test('Anthropic usage keeps input_tokens as uncached and reads cache buckets (PC-01)', async () => {
  const frames = [
    { type: 'message_start', message: { usage: { input_tokens: 108, output_tokens: 1, cache_read_input_tokens: 14813, cache_creation_input_tokens: 0 } } },
    { type: 'content_block_delta', delta: { type: 'text_delta', text: 'ok' } },
    { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 91 } },
    { type: 'message_stop' }
  ]
  const body = frames.map((f) => `data: ${JSON.stringify(f)}\n\n`).join('')
  const provider = createAnthropicProvider({ baseUrl: 'https://example.test', fetchImpl: async () => new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } }) })
  const events = await collect(provider, { model: 'm', messages: [{ role: 'user', content: 'hi' }] })
  const usage = events.find((e) => e.type === 'message_completed').usage
  assert.equal(usage.inputTokens, 108)
  assert.equal(usage.cacheReadTokens, 14813)
  assert.equal(usage.cacheWriteTokens, 0)
  assert.equal(usage.outputTokens, 91)
})

test('Anthropic body carries exactly 3 breakpoints at correct positions (PC-07)', () => {
  const body = toAnthropicBody(baseRequest, true)
  const markers = []
  const walk = (v, path) => {
    if (Array.isArray(v)) { v.forEach((x, i) => walk(x, path + '[' + i + ']')); return }
    if (v && typeof v === 'object') {
      if ('cache_control' in v) markers.push(path)
      for (const [k, child] of Object.entries(v)) walk(child, path + '.' + k)
    }
  }
  walk(body, 'body')
  assert.equal(markers.length, 3, markers.join(','))
  assert.ok(markers.some((m) => m.startsWith('body.system')), 'system marker')
  assert.ok(markers.some((m) => m.startsWith('body.tools')), 'tool marker')
  assert.ok(markers.some((m) => m.startsWith('body.messages')), 'message marker')
  // system marker on last block (S2)
  assert.equal(body.system.length, 2)
  assert.ok(body.system[1].cache_control)
  assert.equal(body.system[0].cache_control, undefined)
  // single message-level marker on last message last block
  const lastMsg = body.messages[body.messages.length - 1]
  assert.ok(lastMsg.content[lastMsg.content.length - 1].cache_control)
})

test('Anthropic body without cache has no markers', () => {
  const body = toAnthropicBody(baseRequest, false)
  assert.equal(JSON.stringify(body).includes('cache_control'), false)
})

test('stripCacheControl removes all markers', () => {
  const body = toAnthropicBody(baseRequest, true)
  stripCacheControl(body)
  assert.equal(JSON.stringify(body).includes('cache_control'), false)
})

test('Anthropic 400 on cache_control degrades once and succeeds (PC-07)', async () => {
  let calls = 0
  const okFrames = [
    { type: 'message_start', message: { usage: { input_tokens: 10 } } },
    { type: 'content_block_delta', delta: { type: 'text_delta', text: 'ok' } },
    { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 2 } },
    { type: 'message_stop' }
  ]
  const okBody = okFrames.map((f) => `data: ${JSON.stringify(f)}\n\n`).join('')
  const provider = createAnthropicProvider({
    baseUrl: 'https://example.test',
    fetchImpl: async (_url, init) => {
      calls++
      const sent = JSON.parse(init.body)
      if (calls === 1) {
        assert.ok(JSON.stringify(sent).includes('cache_control'))
        return new Response(JSON.stringify({ error: { type: 'invalid_request_error', message: 'Extra inputs are not permitted: cache_control' } }), { status: 400, headers: { 'content-type': 'application/json' } })
      }
      assert.equal(JSON.stringify(sent).includes('cache_control'), false)
      return new Response(okBody, { status: 200, headers: { 'content-type': 'text/event-stream' } })
    }
  })
  const events = await collect(provider, baseRequest)
  assert.equal(calls, 2)
  assert.ok(events.some((e) => e.type === 'message_completed'))
  assert.equal(events.some((e) => e.type === 'failed'), false)
})
