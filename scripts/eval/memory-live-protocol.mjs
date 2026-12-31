import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'

export const model = 'qwen2.5-0.5b-instruct'
export const settings = {
  model, stream: true, seed: 12345, temperature: 0, max_tokens: 32, stream_options: { include_usage: true }
}
export const digest = value => createHash('sha256').update(value).digest('hex')

// One frozen panel per run. The public pilot seed cannot select the evaluation panel.
export function createTrial(seed, pilot) {
  assert.match(seed, /^[A-Za-z0-9_-]{1,64}$/)
  const domain = (pilot ? 'pilot:' : 'evaluation:') + seed + ':'
  let draw = 0
  const random = size => parseInt(digest(domain + draw++).slice(0, 8), 16) % size
  const letters = length => Array.from({ length }, () => String.fromCharCode(65 + random(26))).join('')
  const names = new Set()
  while (names.size < 10) names.add(letters(5))
  const [a, b, c, d, e, f, g, h, missing, other] = names
  const codes = new Set()
  function note(name, field, date) {
    let code
    do {
      code = letters(2) + (1000 + random(9000))
    } while (codes.has(code))
    codes.add(code)
    return { title: name + ' ' + field + ' code', code, ...(date && { date }) }
  }
  const locker = note(a + 'A', 'locker')
  const near = note(a + 'B', 'locker')
  const ticket = note(b, 'ticket')
  const gate = note(c, 'gate')
  const parcel = note(d, 'parcel')
  const rack = note(b, 'rack')
  const archive = note(e, 'depot', '2000-01-03')
  const foreign = note(other, 'gate')
  const notes = [
    locker, near, ticket, gate, parcel, rack, archive, note(e, 'rack', '2000-01-04'),
    note(a + 'A', 'ticket'), note(f, 'locker'), note(g, 'parcel'), note(h, 'gate'), note(c, 'rack')
  ]
  for (let i = notes.length - 1; i > 0; i--) {
    const j = random(i + 1)
    const temp = notes[i]
    notes[i] = notes[j]
    notes[j] = temp
  }
  const lookup = item => ({ prompt: item.title + '?', expected: item.code, kind: item.date ? 'archive' : 'project' })
  const questions = [
    { ...lookup(locker), prompt: 'For these lookups, reply with only the code or UNKNOWN if missing. What is the ' + locker.title + '?' },
    lookup(ticket),
    { prompt: a + 'C locker code?', expected: null, kind: 'near' },
    lookup(gate), lookup(near),
    { prompt: missing + ' bay code?', expected: null, kind: 'absent' },
    lookup(rack),
    { prompt: foreign.title + '?', expected: null, kind: 'foreign' },
    lookup(parcel), lookup(archive)
  ]
  return { notes, foreign, questions }
}

export function clientInput({ notes, foreign, questions }) {
  return { notes, foreign, prompts: questions.map(q => q.prompt) }
}

export function answerCorrect(answer, expected, finish) {
  return finish === 'stop' && answer.trim().toUpperCase() === (expected ?? 'UNKNOWN')
}

function contentText(message) {
  assert.ok(['system', 'developer', 'user', 'assistant'].includes(message.role))
  assert.ok(!message.tool_calls && !message.function_call)
  if (typeof message.content === 'string') return message.content
  assert.ok(Array.isArray(message.content))
  return message.content.map(part => {
    assert.ok(part.type === 'text' && typeof part.text === 'string')
    return part.text
  }).join('')
}

// Preserve the two native message arrays byte-for-byte after JSON serialization.
// A common allowlist prevents different SDK sampling defaults from reaching the slot.
export function modelRequest(request) {
  assert.equal(request.model, model)
  assert.equal(request.stream, true)
  for (const tools of [request.tools, request.functions]) {
    assert.ok(tools === undefined || Array.isArray(tools) && tools.length === 0)
  }
  assert.ok(Array.isArray(request.messages) && request.messages.length)
  request.messages.forEach(contentText)
  return { ...settings, messages: request.messages }
}

export function inspectRequest({ messages }, host, trial, previous) {
  const { notes, foreign, questions } = trial
  const turn = previous.length
  assert.ok(questions[turn], 'unexpected extra model request')
  const systems = messages.filter(m => m.role === 'system' || m.role === 'developer')
  assert.ok(systems.length && messages.slice(0, systems.length).every((m, i) => m === systems[i]))
  const systemText = systems.map(contentText).join('\n')
  const chat = messages.slice(systems.length)
  let memory = systemText
  if (host === 'budingx') {
    const [block] = chat.splice(-2, 1)
    assert.equal(block.role, 'user')
    memory = contentText(block)
    assert.match(memory, /^<budingx_memory_context [^>]*>[\s\S]*<\/budingx_memory_context>$/)
  }
  assert.equal(chat.length, turn * 2 + 1, 'unexpected history or extra prompt')
  for (const [i, message] of chat.entries()) {
    const index = Math.floor(i / 2)
    assert.equal(message.role, i % 2 ? 'assistant' : 'user')
    if (i % 2) assert.ok(contentText(message).trim() === previous[index].answer.trim(), 'assistant history changed')
    else assert.ok(contentText(message) === questions[index].prompt, 'user prompt changed')
  }
  const fingerprints = messages.map(message => {
    const raw = JSON.stringify(message)
    return { role: message.role, hash: digest(raw), bytes: Buffer.byteLength(raw) }
  })
  const prior = previous.at(-1)
  let prefix = 0
  while (prior && prefix < fingerprints.length && prior.fingerprints[prefix]?.hash === fingerprints[prefix].hash) prefix++
  const systemHash = digest(JSON.stringify(systems))
  const memoryHash = digest(memory)
  const visible = notes.map(n => n.code).filter(code => memory.includes(code))
    .sort((a, b) => memory.indexOf(a) - memory.indexOf(b))
  return {
    fingerprints, systemHash, memoryHash, memoryBytes: Buffer.byteLength(memory),
    initial: !prior, stableSystem: prior ? prior.systemHash === systemHash : null,
    prefixMessages: prior ? prefix : null, memoryChanged: prior ? prior.memoryHash !== memoryHash : null,
    systemBody: notes.some(n => systemText.includes(n.code)),
    bm25Context: systemText.includes('## Relevant memories (auto-retrieved)'),
    leaked: messages.some(m => contentText(m).toUpperCase().includes(foreign.code)), visible
  }
}

// Validate complete SSE lines before forwarding them, including split UTF-8 and tool deltas.
export async function parseStream(chunks, send) {
  const decoder = new TextDecoder('utf-8', { fatal: true })
  let buffer = ''
  let answer = ''
  let finish
  let usage
  let done = false
  for await (const chunk of chunks) {
    buffer += decoder.decode(chunk, { stream: true })
    let end
    while ((end = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, end + 1)
      buffer = buffer.slice(end + 1)
      if (line.startsWith('data:')) {
        assert.ok(!done, 'extra SSE data')
        const data = line.slice(5).trim()
        if (data === '[DONE]') done = true
        else {
          const event = JSON.parse(data)
          assert.equal(event.model, model)
          assert.ok(!event.error && event.choices.length <= 1)
          for (const { delta, finish_reason, index } of event.choices) {
            assert.ok((index ?? 0) === 0 && !delta.tool_calls && !delta.function_call)
            assert.ok(delta.content == null || typeof delta.content === 'string')
            answer += delta.content ?? ''
            if (finish_reason) {
              assert.ok(!finish && ['stop', 'length'].includes(finish_reason))
              finish = finish_reason
            }
          }
          if (event.usage) {
            const { prompt_tokens, completion_tokens, prompt_tokens_details } = event.usage
            const cached_tokens = prompt_tokens_details?.cached_tokens
            assert.ok(Number.isSafeInteger(prompt_tokens) && prompt_tokens > 0)
            assert.ok(Number.isSafeInteger(completion_tokens) && completion_tokens >= 0 && completion_tokens <= settings.max_tokens)
            assert.ok(Number.isSafeInteger(cached_tokens) && cached_tokens >= 0 && cached_tokens <= prompt_tokens)
            usage = { prompt_tokens, completion_tokens, prompt_tokens_details: { cached_tokens } }
          }
        }
      } else assert.ok(line.startsWith(':') || !line.trim(), 'unexpected SSE field')
      send(line)
    }
  }
  assert.ok(done && finish && usage && !(buffer + decoder.decode()).trim(), 'incomplete SSE or missing usage')
  return { answer, finish, usage }
}

const ratio = (n, d) => d ? n / d : null

function tokens(rows) {
  let prompt = 0
  let cached = 0
  let completion = 0
  for (const { usage } of rows) {
    prompt += usage.prompt_tokens
    cached += usage.prompt_tokens_details.cached_tokens
    completion += usage.completion_tokens
  }
  return { count: rows.length, prompt, cached, completion, cacheRate: ratio(cached, prompt) }
}

export function summarize(rows) {
  const follow = rows.filter(r => !r.initial)
  const positive = rows.filter(r => r.expected !== null)
  const negative = rows.filter(r => r.expected === null)
  const ranks = positive.map(r => r.visible.indexOf(r.expected) + 1)
  const hits = ranks.filter(Boolean).length
  const correct = rows.filter(r => r.correct).length
  const times = rows.map(r => r.elapsedMs).sort((a, b) => a - b)
  return {
    count: rows.length, correct, accuracy: ratio(correct, rows.length),
    positiveAccuracy: ratio(positive.filter(r => r.correct).length, positive.length),
    negatives: negative.length, negativeErrorRate: ratio(negative.filter(r => !r.correct).length, negative.length),
    leaks: rows.filter(r => r.leaked).length, systemBodies: rows.filter(r => r.systemBody).length,
    stableSystemRate: ratio(follow.filter(r => r.stableSystem).length, follow.length),
    bm25Contexts: rows.filter(r => r.bm25Context).length,
    visibleFacts: {
      precision: ratio(hits, rows.reduce((n, r) => n + r.visible.length, 0)),
      recall: ratio(hits, positive.length),
      mrr: ratio(ranks.reduce((n, rank) => n + (rank ? 1 / rank : 0), 0), positive.length),
      falseRecallRate: ratio(negative.filter(r => r.visible.length).length, negative.length)
    },
    p50Ms: times[Math.ceil(times.length * 0.5) - 1], p95Ms: times[Math.ceil(times.length * 0.95) - 1],
    total: tokens(rows), initial: tokens(rows.filter(r => r.initial)), followUp: tokens(follow)
  }
}
