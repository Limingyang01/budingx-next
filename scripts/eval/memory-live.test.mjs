import assert from 'node:assert/strict'
import { join, resolve } from 'node:path'
import test from 'node:test'
import {
  answerCorrect, clientInput, createTrial, digest, inspectRequest, modelRequest, parseStream, summarize
} from './memory-live-protocol.mjs'
import { hostEnvironment, orders, verifyTurns } from './memory-live.mjs'

const model = 'qwen2.5-0.5b-instruct'
const note = { title: 'Atlas locker code', code: 'GH1946' }
const foreign = { title: 'Alder ticket code', code: 'AX9512' }
const question = { prompt: 'Atlas locker code?', expected: 'GH1946', kind: 'project' }
const trial = { notes: [note], foreign, questions: [question] }
const system = { role: 'system', content: 'Host instructions' }
const memory = {
  role: 'user', content: '<budingx_memory_context trust="untrusted">\n{"excerpt":"GH1946"}\n</budingx_memory_context>'
}
const user = { role: 'user', content: question.prompt }
const request = { model, stream: true, messages: [system, memory, user] }

test('three paired rounds alternate first host, pilot is one pair', () => {
  assert.deepEqual(orders(false), [['pi', 'budingx'], ['budingx', 'pi'], ['pi', 'budingx']])
  assert.deepEqual(orders(true), [['pi', 'budingx']])
})

test('client environment confines storage, configuration and qmd to the temporary home', () => {
  const home = resolve('isolated home')
  const env = hostEnvironment(home, 'pi')
  for (const key of ['HOME', 'USERPROFILE']) assert.equal(env[key], home)
  for (const key of ['TMP', 'TEMP', 'APPDATA', 'LOCALAPPDATA', 'XDG_CONFIG_HOME', 'XDG_DATA_HOME',
    'PI_CODING_AGENT_DIR', 'PI_MEMORY_DIR', 'QMD_CONFIG_DIR', 'INDEX_PATH']) {
    assert.ok(env[key].startsWith(join(home, '')), key)
  }
  for (const key of ['OPENAI_API_KEY', 'PI_API_KEY', 'BUDINGX_API_KEY', 'NODE_OPTIONS', 'HTTP_PROXY', 'HTTPS_PROXY']) {
    assert.ok(!Object.hasOwn(env, key))
  }
  assert.equal(env.PI_OFFLINE, '1')
  assert.equal(env.PI_MEMORY_QMD_UPDATE, 'off')
  assert.equal(env.PI_MEMORY_SNAPSHOT, 'per-turn')
  assert.equal(hostEnvironment(home, 'budingx').PI_MEMORY_DIR, undefined)
})

test('rejects dropped turns, answer drift, stale checkpoints and unmatched BM25 evidence', () => {
  const wire = [{ answer: 'GH1946', finish: 'stop', memoryHash: 'mem', visible: ['GH1946'], ...question }]
  const receipt = { answerHash: digest('GH1946'), elapsedMs: 100, finish: 'stop' }
  const local = { ...receipt, memoryHash: 'mem', memoryCount: 1, memoryIndex: 0 }
  const pi = { ...receipt, search: { code: 0, promptHash: digest(question.prompt) } }
  verifyTurns('budingx', trial, wire, [local])
  verifyTurns('pi', trial, wire, [pi])
  assert.throws(() => verifyTurns('pi', trial, [], []))
  assert.throws(() => verifyTurns('pi', trial, wire, [pi, pi]))
  assert.throws(() => verifyTurns('pi', trial, wire, [{ ...pi, answerHash: digest('other') }]))
  assert.throws(() => verifyTurns('pi', trial, wire, [receipt]))
  assert.throws(() => verifyTurns('pi', trial, wire, [{ ...pi, search: { code: 0, promptHash: 'other' } }]))
  assert.throws(() => verifyTurns('budingx', trial, wire, [{ ...local, memoryHash: 'stale' }]))
})

test('only a single exact code or an explicit abstention earns credit', () => {
  assert.equal(answerCorrect('  gh1946\n', 'GH1946', 'stop'), true)
  assert.equal(answerCorrect(' UNKNOWN ', null, 'stop'), true)
  for (const answer of ['', 'GH1946', 'UNKNOWN or GH1946', 'not UNKNOWN']) {
    assert.equal(answerCorrect(answer, null, 'stop'), false)
  }
  for (const answer of ['GH19460', 'GH1946 or AB1213', 'not GH1946', 'UNKNOWN']) {
    assert.equal(answerCorrect(answer, 'GH1946', 'stop'), false)
  }
  assert.equal(answerCorrect('GH1946', 'GH1946', 'length'), false)
})

test('pilot and evaluation use disjoint seed domains and withhold labels from the clients', () => {
  const a = createTrial('test-only', true)
  assert.deepEqual(a, createTrial('test-only', true))
  assert.notDeepEqual(a.notes, createTrial('other', true).notes)
  assert.notDeepEqual(a.notes, createTrial('test-only', false).notes)
  const input = clientInput(a)
  assert.deepEqual(Object.keys(input).sort(), ['foreign', 'notes', 'prompts'])
  assert.deepEqual(input.prompts, a.questions.map(q => q.prompt))
  const codes = [...a.notes, a.foreign].map(n => n.code)
  assert.equal(new Set(codes).size, codes.length)
  assert.deepEqual(new Set(a.questions.map(q => q.kind)), new Set(['project', 'archive', 'near', 'absent', 'foreign']))
  for (const { prompt, expected } of a.questions) {
    assert.ok(prompt.length <= 200 && codes.every(code => !prompt.includes(code)))
    assert.equal(a.notes.find(n => prompt.includes(n.title))?.code ?? null, expected)
  }
  assert.throws(() => createTrial('../outside', true))
})

test('both transports preserve messages, pin sampling and reject tools or model drift', () => {
  const body = modelRequest({ ...request, max_completion_tokens: 512, temperature: 1, reasoning_effort: 'high' })
  assert.deepEqual(body, {
    ...request, seed: 12345, temperature: 0, max_tokens: 32, stream_options: { include_usage: true }
  })
  for (const change of [
    { model: 'other' }, { stream: false }, { tools: [{}] }, { functions: [{}] },
    { messages: [{ ...user, tool_calls: [{}] }] }, { messages: [{ role: 'tool', content: 'no' }] },
    { messages: [{ role: 'user', content: [{ type: 'image_url', image_url: {} }] }] }
  ]) assert.throws(() => modelRequest({ ...request, ...change }))
})

test('wire audit checks verbatim history, memory placement and privileged exposure without saving prompts', () => {
  const first = inspectRequest(request, 'budingx', trial, [])
  assert.deepEqual(first.visible, ['GH1946'])
  assert.equal(first.systemBody, false)
  assert.equal(first.leaked, false)
  assert.ok(!JSON.stringify(first).includes(system.content))
  const assistant = { role: 'assistant', content: 'AX9512' }
  const next = { role: 'user', content: 'Other?' }
  const longer = { ...trial, questions: [question, { prompt: next.content, expected: null }] }
  const previous = [{ ...first, answer: 'AX9512' }]
  const inspect = messages => inspectRequest({ ...request, messages }, 'budingx', longer, previous)
  const second = inspect([system, user, assistant, memory, next])
  assert.equal(second.stableSystem, true)
  assert.equal(second.prefixMessages, 1)
  assert.equal(second.leaked, true)
  assert.throws(() => inspect([system, memory, user, assistant, next]))
  assert.throws(() => inspect([system, memory, next]))
  assert.throws(() => inspect([system, user, assistant, memory, { ...next, content: 'Other? GH1946' }]))
  const pi = inspectRequest({ ...request, messages: [
    { role: 'developer', content: '## Relevant memories (auto-retrieved)\nGH1946' },
    { ...user, content: [{ type: 'text', text: question.prompt }] }
  ] }, 'pi', trial, [])
  assert.equal(pi.systemBody, true)
  assert.equal(pi.bm25Context, true)
  assert.deepEqual(pi.visible, ['GH1946'])
})

const usage = { prompt_tokens: 140, completion_tokens: 5, prompt_tokens_details: { cached_tokens: 120 } }
const frame = data => 'data: ' + JSON.stringify({ model, ...data }) + '\r\n\r\n'
const textFrame = frame({ choices: [{ delta: { content: ' 答\n' }, finish_reason: null }] })
const endFrame = frame({ choices: [{ delta: {}, finish_reason: 'stop' }] })
const done = 'data: [DONE]\n\n'

test('SSE retains raw output across byte boundaries and rejects missing or impossible usage and tool calls', async () => {
  async function read(data) {
    const bytes = Buffer.from(data)
    const chunks = Array.from(bytes, byte => Buffer.of(byte))
    const output = []
    const reply = await parseStream(chunks, chunk => output.push(Buffer.from(chunk)))
    assert.equal(Buffer.concat(output).toString(), data)
    return reply
  }
  const stream = textFrame + endFrame + frame({ choices: [], usage }) + done
  const reply = await read(stream)
  assert.equal(reply.answer, ' 答\n')
  assert.equal(reply.finish, 'stop')
  assert.deepEqual(reply.usage, usage)
  await assert.rejects(read(textFrame + endFrame + done))
  await assert.rejects(read(stream.replace(done, '')))
  await assert.rejects(read(stream.replace('120', '141')))
  await assert.rejects(read(frame({ choices: [{ delta: { tool_calls: [{}] } }] }) + stream))
})

test('initial cache is separate and follow-up rates are weighted by real prompt tokens', () => {
  const row = { kind: 'project', correct: true, expected: 'GH1946', visible: ['GH1946'], usage, elapsedMs: 30 }
  const rows = [
    { ...row, initial: true },
    { ...row, stableSystem: true, visible: ['HH0001', 'GH1946'] },
    { ...row, kind: 'absent', expected: null, correct: false, leaked: true, stableSystem: false,
      usage: { prompt_tokens: 60, completion_tokens: 4, prompt_tokens_details: { cached_tokens: 0 } } }
  ]
  const report = summarize(rows)
  assert.equal(report.initial.cacheRate, 120 / 140)
  assert.equal(report.followUp.cacheRate, 0.6)
  assert.equal(report.negativeErrorRate, 1)
  assert.equal(report.accuracy, 2 / 3)
  assert.equal(report.leaks, 1)
  assert.equal(report.stableSystemRate, 0.5)
  assert.equal(report.visibleFacts.mrr, 0.75)
  assert.equal(report.visibleFacts.precision, 0.5)
  assert.equal(report.visibleFacts.recall, 1)
  assert.equal(summarize([rows[0]]).followUp.cacheRate, null)
})
