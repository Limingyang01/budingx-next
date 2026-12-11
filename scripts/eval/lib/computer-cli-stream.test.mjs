import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { setTimeout as delay } from 'node:timers/promises'
import test from 'node:test'
import { createComputerCliStreamObserver, safeComputerHistory } from './computer-cli-stream.mjs'

const data = value => new TextEncoder().encode('data:' + JSON.stringify(value) + '\n\n')

test('finish_reason publishes complete safe calls before a consumer closes SSE', () => {
  const secret = 'DO_NOT_LOG_TYPED_TEXT'
  const observer = createComputerCliStreamObserver(secret)
  observer.consume(data({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'synthetic-1', function: {
    name: 'ComputerType', arguments: JSON.stringify({ loc: [140, 120], text: secret })
  } }] }, finish_reason: 'tool_calls' }], usage: { prompt_tokens: 100, completion_tokens: 20 } }))
  const metadata = observer.snapshot()
  assert.equal(observer.completed, true)
  assert.equal(metadata.calls[0].name, 'ComputerType')
  assert.deepEqual(metadata.calls[0].loc, [140, 120])
  assert.equal(metadata.calls[0].textMatchesExpected, true)
  assert.deepEqual(metadata.usage, { input: 100, output: 20 })
  assert.doesNotMatch(JSON.stringify(metadata), /DO_NOT_LOG_TYPED_TEXT/)
})

test('fragmented calls are retained on incomplete streams without treating them as completed', () => {
  const observer = createComputerCliStreamObserver('fixed')
  const packet = data({ choices: [{ delta: { tool_calls: [{ index: 0, function: {
    name: 'ComputerClick', arguments: '{"loc":[140,120]}'
  } }] } }] })
  observer.consume(packet.slice(0, 31)); observer.consume(packet.slice(31)); observer.finish()
  assert.equal(observer.completed, false)
  assert.deepEqual(observer.snapshot().calls[0].loc, [140, 120])
  assert.equal(observer.snapshot().malformedSse, 0)
})

test('malformed SSE remains visible and history metadata never copies arbitrary arguments', () => {
  const observer = createComputerCliStreamObserver('fixed')
  observer.consume(new TextEncoder().encode('data:{not-json}\n\n'))
  observer.finish()
  assert.equal(observer.snapshot().malformedSse, 1)
  assert.equal(observer.completed, false)
  const history = safeComputerHistory([{ role: 'assistant', tool_calls: [{ function: {
    name: 'Computer', arguments: '{"action":"activate","window":"42","private":"DO_NOT_LOG"}'
  } }] }], 'fixed')
  assert.equal(history[0].action, 'activate')
  assert.equal(history[0].window, '42')
  assert.doesNotMatch(JSON.stringify(history), /DO_NOT_LOG/)
})

test('a real HTTP consumer stopping after finish_reason is a completed response, not an upstream abort', async () => {
  let aborted = false
  const done = Promise.withResolvers()
  const observer = createComputerCliStreamObserver('fixed')
  const server = createServer(async (_, response) => {
    response.once('close', () => { if (!observer.completed) aborted = true })
    response.writeHead(200, { 'content-type': 'text/event-stream' })
    const final = data({ choices: [{ delta: {}, finish_reason: 'stop' }] })
    observer.consume(final)
    response.write(final)
    await delay(30)
    observer.consume(new TextEncoder().encode('data:[DONE]\n\n'))
    response.end()
    done.resolve()
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  try {
    const response = await fetch('http://127.0.0.1:' + server.address().port)
    const reader = response.body.getReader()
    await reader.read(); await reader.cancel(); await done.promise
    assert.equal(aborted, false)
    assert.equal(observer.completed, true)
  } finally { await new Promise(resolve => server.close(resolve)) }
})
