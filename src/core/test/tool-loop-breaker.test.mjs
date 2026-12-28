import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Session } from '../../tui/dist/core/session.js'
import { ComputerError, COMPUTER_ERROR } from '../../tui/dist/computer/errors.js'
import { ERROR_CODES } from '../../tui/dist/core/constants.js'
import { createSessionTranscript } from '../../tui/dist/storage/session-transcript.js'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const SNAPSHOT = {
  modelId: 'm1',
  model: 'test-model',
  baseUrlHost: 'api.example.test',
  capabilities: { tools: true }
}

function loopProvider(limit) {
  const calls = []
  let index = 0
  return {
    calls,
    provider: {
      async *stream(request) {
        calls.push(request)
        index += 1
        if (index > limit) {
          yield { type: 'message_completed', finishReason: 'stop' }
          return
        }
        yield {
          type: 'tool_call_delta',
          index: 0,
          callId: `call-${index}`,
          nameDelta: 'Read',
          argsDelta: '{"path":"missing.txt"}'
        }
        yield { type: 'message_completed', finishReason: 'tool_calls' }
      }
    }
  }
}

function waitFor(session, predicate) {
  return new Promise((resolve) => {
    const off = session.on((event) => {
      if (predicate(event)) {
        off()
        resolve(event)
      }
    })
  })
}

for (const [label, steps, stopAt] of [
  ['observe resets repeated arguments', ['x', 'x', 'observe', 'x', 'x']],
  ['click and screenshot reset repeated arguments', ['x', 'click', 'x', 'screenshot', 'x']],
  ['another successful tool resets the same error', ['a', 'b', 'c', 'd', 'Read', 'e', 'f']],
  ['three fresh identical failures still stop', ['x', 'x', 'select', 'x', 'x', 'x', 'x'], 6],
  ['five fresh failures with changing parameters still stop', ['a', 'b', 'screenshot', 'c', 'd', 'e', 'f', 'g'], 8]
]) test('macOS desktop breaker: ' + label, async t => {
  let index = 0
  const spans = []
  const tracer = {
    begin(name, attrs) {
      const span = { id: String(spans.length), name, attrs }
      spans.push(span)
      return span
    },
    setAttributes(span, attrs) { Object.assign(span.attrs, attrs) },
    setPayload() {},
    end() {}
  }
  const session = new Session({
    tracer,
    provider: { async *stream() {
      const step = steps[index++]
      if (step) {
        const name = { Read: 'Read', click: 'computer_click', screenshot: 'computer_screenshot' }[step] ?? 'Computer'
        const args = step.length === 1 ? { action: 'prepare_attachment', fileName: step, contact: 'test' } : { action: step }
        yield { type: 'tool_call_delta', index: 0, callId: 'step-' + index, nameDelta: name, argsDelta: JSON.stringify(args) }
      } else yield { type: 'text_delta', text: 'done' }
      yield { type: 'message_completed', finishReason: step ? 'tool_calls' : 'stop' }
    } },
    resolveSnapshot: () => SNAPSHOT,
    resolveComputerCapability: () => ({ platform: 'macOS', supported: true, enabled: true }),
    approval: { async request() { return { outcome: 'allow', via: 'user' } } },
    tools: ['Computer', 'computer_click', 'computer_screenshot', 'Read'].map(name => ({
      name, desktopTool: name !== 'Read', describe: () => name, async execute(input) {
        if (input.action === 'prepare_attachment') throw new ComputerError(COMPUTER_ERROR.INVALID_INPUT)
        return 'ok'
      }
    }))
  })
  t.after(() => session.dispose())
  const done = waitFor(session, e => e.type === 'turn_finalized')
  session.submit('fixture')
  const result = await done
  assert.equal(result.outcome, stopAt ? 'error' : 'completed')
  if (stopAt) assert.equal(result.error.code, ERROR_CODES.coreToolLoopDetected)
  assert.equal(index, stopAt ?? steps.length + 1)
  const key = 'langfuse.observation.metadata.'
  const root = spans.find(span => span.name === 'agent.run')
  const executed = steps.slice(0, stopAt)
  assert.equal(root.attrs[key + 'desktopToolErrors'], executed.filter(step => step.length === 1).length)
  const tools = spans.filter(span => span.name.startsWith('tool.'))
  let previous
  let sameArguments = 0
  let sameError = 0
  for (const [i, step] of executed.entries()) {
    sameArguments = step.length === 1 ? (previous === step ? sameArguments + 1 : 1) : 0
    sameError = step.length === 1 ? sameError + 1 : 0
    previous = step
    if (step === 'Read') continue
    assert.equal(tools[i].attrs[key + 'consecutiveSameArgs'], sameArguments)
    assert.equal(tools[i].attrs[key + 'consecutiveSameError'], sameError)
  }
})

for (const kind of ['selection', 'foreground', 'recovered']) {
  test('round 16: macOS stops a stalled desktop flow without counting successful reads as failures: ' + kind, async t => {
    const calls = []
    const steps = kind === 'selection'
      ? ['file_dialog_select', 'status', 'windows', 'select', 'observe', 'status']
      : Array.from({ length: 24 }, (_, i) => ['activate', 'windows', 'select', 'status'][i % 4])
    let index = 0
    const session = new Session({
      provider: { async *stream() {
        const action = steps[index++]
        if (action) yield { type: 'tool_call_delta', index: 0, callId: 'call-' + index,
          nameDelta: 'Computer', argsDelta: JSON.stringify({ action }) }
        else yield { type: 'text_delta', text: 'done' }
        yield { type: 'message_completed', finishReason: action ? 'tool_calls' : 'stop' }
      } },
      resolveSnapshot: () => SNAPSHOT,
      resolveComputerCapability: () => ({ platform: 'macOS', enabled: true, supported: true }),
      createAttachmentGuard: () => ({
        diagnostics: () => kind === 'selection'
          ? { attachmentStage: 'selecting_file', transferStage: 'unknown', fileSelectionState: 'unconfirmed' }
          : { attachmentStage: 'inactive' }
      }),
      tools: [{ name: 'Computer', desktopTool: true, describe: () => 'desktop', async execute(input, ctx) {
        calls.push(input.action)
        if (input.action === 'file_dialog_select')
          throw new ComputerError(COMPUTER_ERROR.EFFECT_UNCONFIRMED, '无法确认前往弹窗', 'sheet_unconfirmed')
        if (input.action === 'activate')
          throw new ComputerError(COMPUTER_ERROR.FOCUS_CHANGED, undefined, 'not_foreground')
        if (kind === 'recovered' && input.action === 'select') ctx.desktopObserved()
        return 'ok'
      } }],
      approval: { async request() { return { outcome: 'allow', via: 'user' } } }
    })
    t.after(() => session.dispose())
    const done = waitFor(session, e => e.type === 'turn_finalized')
    session.submit('fixture')
    const result = await done
    if (kind === 'recovered') {
      assert.equal(result.outcome, 'completed')
      assert.equal(calls.length, steps.length)
    } else {
      assert.equal(result.outcome, 'error')
      assert.equal(result.error.code, kind === 'selection' ? COMPUTER_ERROR.EFFECT_UNCONFIRMED : COMPUTER_ERROR.FOCUS_CHANGED)
      assert.ok(calls.length <= (kind === 'selection' ? 2 : 13))
      assert.doesNotMatch(result.error.message, /same arguments|same error/)
    }
  })
}

for (const corrected of [false, true]) test('Windows covered click gets one recovery after a verified observation: ' + corrected, async t => {
  const requests = []
  let attempts = 0
  const session = new Session({
    provider: { async *stream(request) {
      requests.push(request)
      const step = requests.length
      if (step <= 5) {
        const read = step === 3
        yield { type: 'tool_call_delta', index: 0, callId: 'c' + step,
          nameDelta: read ? 'computer_screenshot' : 'computer_click',
          argsDelta: read ? '{}' : JSON.stringify({ x: corrected && step === 5 ? 45 : 25, y: 33, coordinateSpace: 'image' }) }
      } else yield { type: 'text_delta', text: 'done' }
      yield { type: 'message_completed', finishReason: step <= 5 ? 'tool_calls' : 'stop' }
    } },
    resolveSnapshot: () => SNAPSHOT,
    resolveComputerCapability: () => ({ platform: 'Windows', supported: true, enabled: true, hasApplications: true }),
    approval: { async request() { return { outcome: 'allow', via: 'user' } } },
    tools: [
      { name: 'computer_click', desktopTool: true, describe: () => 'click', async execute(input) {
        attempts++
        if (input.x === 45) return 'sent'
        throw new ComputerError(COMPUTER_ERROR.POINT_COVERED)
      } },
      { name: 'computer_screenshot', desktopTool: true, describe: () => 'screen', async execute(_, ctx) {
        ctx.desktopObserved()
        return 'fresh'
      } }
    ]
  })
  t.after(() => session.dispose())
  const done = waitFor(session, e => e.type === 'turn_finalized')
  session.submit('检查搜索结果')
  const final = await done
  assert.match(requests[1].messages.at(-1).content, /coordinateSpace.*image/)
  assert.equal(final.outcome, corrected ? 'completed' : 'error')
  assert.equal(attempts, 4)
  if (!corrected) assert.equal(final.error.code, ERROR_CODES.coreToolLoopDetected)
})

for (const correct of [true, false]) test('one correction after valid target, stale frame and fresh observation: ' + correct, async t => {
  const placeholder = { redactedFields: ['x', 'y', 'coordinateSpace'] }
  const click = { x: 25, y: 33, coordinateSpace: 'image' }
  const steps = [placeholder, click, 'snapshot', placeholder, placeholder, correct ? click : placeholder]
  let index = 0
  let writes = 0
  let observed = false
  const session = new Session({
    provider: { async *stream() {
      const step = steps[index++]
      if (step) yield { type: 'tool_call_delta', index: 0, callId: 'step-' + index,
        nameDelta: step === 'snapshot' ? 'computer_screenshot' : 'computer_click',
        argsDelta: JSON.stringify(step === 'snapshot' ? {} : step) }
      else yield { type: 'text_delta', text: 'done' }
      yield { type: 'message_completed', finishReason: step ? 'tool_calls' : 'stop' }
    } },
    resolveSnapshot: () => SNAPSHOT,
    approval: { async request() { return { outcome: 'allow', via: 'user' } } },
    tools: [
      { name: 'computer_click', desktopTool: true, describe: () => 'click', async execute(input) {
        if (input.redactedFields) throw new ComputerError(COMPUTER_ERROR.INVALID_INPUT, undefined, 'history_metadata_only')
        if (!observed) throw new ComputerError(COMPUTER_ERROR.STALE_ELEMENT)
        writes++
        return 'sent'
      } },
      { name: 'computer_screenshot', desktopTool: true, describe: () => 'screenshot', async execute(_, ctx) {
        observed = true
        ctx.desktopObserved?.()
        return 'observed'
      } }
    ]
  })
  t.after(() => session.dispose())
  const finalized = waitFor(session, event => event.type === 'turn_finalized')
  session.submit('fixture')
  const event = await finalized
  assert.equal(event.outcome, correct ? 'completed' : 'error')
  assert.equal(writes, correct ? 1 : 0)
  assert.equal(index, correct ? 7 : 6)
  if (!correct) assert.equal(event.error.code, ERROR_CODES.coreToolLoopDetected)
})

for (const browser of [false, true]) {
  for (const recovered of [false, true]) {
    const name = browser ? 'Browser' : 'computer_click'
    test(`${name}: ${recovered ? 'successful click clears earlier missing-target failures' : 'observation alone does not reset the click breaker'}`, async t => {
      const click = x => [name, browser
        ? { action: 'click', ...(x ? { ref: 'item-' + x } : {}) }
        : x ? { x, y: 161 } : {}]
      const steps = [click(), click()]
      if (recovered) steps.push(click(157))
      steps.push(browser ? ['Browser', { action: 'snapshot' }] : ['computer_screenshot', {}], click(), click(310))
      const successes = []
      let index = 0
      const session = new Session({
        provider: { async *stream() {
          const step = steps[index++]
          if (step) yield { type: 'tool_call_delta', index: 0, callId: 'step-' + index,
            nameDelta: step[0], argsDelta: JSON.stringify(step[1]) }
          else yield { type: 'text_delta', text: 'done' }
          yield { type: 'message_completed', finishReason: step ? 'tool_calls' : 'stop' }
        } },
        resolveSnapshot: () => SNAPSHOT,
        approval: { async request() { return { outcome: 'allow', via: 'user' } } },
        tools: (browser ? ['Browser'] : ['computer_click', 'computer_screenshot']).map(tool => ({
          name: tool, desktopTool: !browser, describe: () => tool, redactInput: () => ({}),
          async execute(input) {
            if (input.action === 'snapshot' || tool === 'computer_screenshot') return 'observed'
            if (!input.x && !input.ref) throw new ComputerError(COMPUTER_ERROR.INVALID_INPUT)
            successes.push(input.ref ?? input.x)
            return 'sent'
          }
        }))
      })
      t.after(() => session.dispose())
      const finalized = waitFor(session, event => event.type === 'turn_finalized')
      session.submit('click two different targets')
      const event = await finalized
      assert.equal(event.outcome, recovered ? 'completed' : 'error')
      if (!recovered) assert.equal(event.error.code, ERROR_CODES.coreToolLoopDetected)
      assert.deepEqual(successes, recovered ? (browser ? ['item-157', 'item-310'] : [157, 310]) : [])
    })
  }
}

for (const [code, reason] of [
  [COMPUTER_ERROR.POINT_COVERED, /遮挡.*observe/],
  [COMPUTER_ERROR.MAC_ACCESSIBILITY, /辅助功能.*宿主/],
  [COMPUTER_ERROR.APP_NOT_AUTHORIZED, /尚未授权/],
  [COMPUTER_ERROR.NO_WINDOW, /选定.*observe/],
  [COMPUTER_ERROR.OPEN_MANUALLY, /手动打开/]
]) test('desktop breaker retains safe cause without private engine detail: ' + code, async t => {
  const { provider, calls } = loopProvider(8)
  const session = new Session({
    provider, resolveSnapshot: () => SNAPSHOT,
    approval: { async request() { return { outcome: 'allow', via: 'user' } } },
    tools: [{ name: 'Read', desktopTool: true, describe: () => 'fixture',
      async execute() { throw new ComputerError(code, 'PRIVATE_TITLE') }
    }]
  })
  t.after(() => session.dispose())
  const finalized = waitFor(session, event => event.type === 'turn_finalized')
  session.submit('test blocked input')
  const event = await finalized
  assert.equal(event.error.code, ERROR_CODES.coreToolLoopDetected)
  assert.match(event.error.message, reason)
  assert.doesNotMatch(event.error.message, /PRIVATE_TITLE/)
  assert.equal(calls.length, 3)
})

test('FR-05 同一工具同一参数连续失败达到上限后熔断，不再空转', async () => {
  const { provider, calls } = loopProvider(20)
  const session = new Session({
    provider,
    approval: { async request() { return { outcome: 'allow', via: 'user' } } },
    resolveSnapshot: () => SNAPSHOT,
    tools: [
      {
        name: 'Read',
        summary: 'read a file',
        describe: () => 'read a file',
        async execute() {
          throw new Error('File not found: missing.txt')
        }
      }
    ]
  })
  const finalized = waitFor(session, (event) => event.type === 'turn_finalized')
  session.submit('read the missing file')
  const event = await finalized
  assert.equal(event.outcome, 'error')
  assert.equal(event.error.code, ERROR_CODES.coreToolLoopDetected)
  assert.match(event.error.message, /stop retrying the same arguments/i)
  // The breaker must stop the loop early, not let it spin to maxIterations.
  assert.ok(calls.length <= 4, `expected the loop to stop early, got ${calls.length} model calls`)
})

test('FR-05 熔断原因写入转录并出现在回合失败原因里', async () => {
  const home = mkdtempSync(join(tmpdir(), 'budingx-sp005-loop-'))
  const sessionId = 'loop-session'
  const transcript = createSessionTranscript({ sessionId, home })
  const { provider, calls } = loopProvider(20)
  const session = new Session({
    provider,
    approval: { async request() { return { outcome: 'allow', via: 'user' } } },
    resolveSnapshot: () => SNAPSHOT,
    transcript,
    tools: [
      {
        name: 'Read',
        summary: 'read a file',
        describe: () => 'read a file',
        async execute() {
          throw new Error('File not found: missing.txt')
        }
      }
    ]
  })
  const finalized = waitFor(session, (event) => event.type === 'turn_finalized')
  session.submit('read the missing file')
  const event = await finalized
  // The turn error carries the stable code.
  assert.equal(event.error.code, ERROR_CODES.coreToolLoopDetected)
  assert.match(event.error.message, /BUDINGX_CORE_010/)
  // The breaker explanation is durable in the transcript.
  const read = transcript.read()
  const steps = read.records.filter((record) => record.type === 'tool_step')
  const breakerStep = steps.find((step) => step.status === 'failed' && step.detail === ERROR_CODES.coreToolLoopDetected)
  assert.ok(breakerStep, 'the breaker step must be recorded in the transcript')
  // The tool was attempted at most the breaker limit times.
  const attempts = steps.filter((step) => step.name === 'Read')
  assert.ok(attempts.length <= 3, `expected at most 3 attempts, got ${attempts.length}`)
  assert.ok(calls.length <= 4)
})

test('FR-05 成功过的调用不计入连续失败计数', async () => {
  let attempt = 0
  const { provider } = {
    provider: {
      async *stream() {
        attempt += 1
        if (attempt <= 4) {
          yield {
            type: 'tool_call_delta',
            index: 0,
            callId: `call-${attempt}`,
            nameDelta: 'Read',
            argsDelta: '{"path":"missing.txt"}'
          }
          yield { type: 'message_completed', finishReason: 'tool_calls' }
          return
        }
        yield { type: 'message_completed', finishReason: 'stop' }
      }
    }
  }
  const session = new Session({
    provider,
    approval: { async request() { return { outcome: 'allow', via: 'user' } } },
    resolveSnapshot: () => SNAPSHOT,
    tools: [
      {
        name: 'Read',
        summary: 'read a file',
        describe: () => 'read a file',
        async execute() {
          // The first two attempts fail, the third succeeds, the fourth fails again.
          if (attempt === 3) return 'file content'
          throw new Error('File not found: missing.txt')
        }
      }
    ]
  })
  const finalized = waitFor(session, (event) => event.type === 'turn_finalized')
  session.submit('read the missing file')
  const event = await finalized
  // Without a successful call in between the breaker would trip on attempt 3.
  assert.notEqual(event.error?.code, ERROR_CODES.coreToolLoopDetected)
});

test('FR-05 换参数反复试同一工具（同一错误码）也会熔断', async () => {
  const paths = ['a.txt', 'b.txt', 'c.txt', 'd.txt', 'e.txt', 'f.txt', 'g.txt', 'h.txt']
  let attempt = 0
  const { provider } = {
    provider: {
      async *stream() {
        const target = paths[attempt] ?? paths[paths.length - 1]
        attempt += 1
        if (attempt > 12) {
          yield { type: 'message_completed', finishReason: 'stop' }
          return
        }
        yield {
          type: 'tool_call_delta',
          index: 0,
          callId: `call-${attempt}`,
          nameDelta: 'Read',
          argsDelta: JSON.stringify({ path: target })
        }
        yield { type: 'message_completed', finishReason: 'tool_calls' }
      }
    }
  }
  const session = new Session({
    provider,
    approval: { async request() { return { outcome: 'allow', via: 'user' } } },
    resolveSnapshot: () => SNAPSHOT,
    tools: [
      {
        name: 'Read',
        summary: 'read a file',
        describe: () => 'read a file',
        async execute() {
          const error = new Error('File not found: ' + paths[attempt - 1])
          error.code = 'BUDINGX_WORKSPACE_002'
          throw error
        }
      }
    ]
  })
  const finalized = waitFor(session, (event) => event.type === 'turn_finalized')
  session.submit('find the file')
  const event = await finalized
  assert.equal(event.outcome, 'error')
  assert.equal(event.error.code, ERROR_CODES.coreToolLoopDetected)
  assert.match(event.error.message, /same error/)
  assert.match(event.error.message, /switch to a different tool or strategy/i)
  // Five same-error failures in a row must stop the turn, not run to 12.
  assert.ok(attempt <= 7, `expected the streak breaker to stop early, got ${attempt} attempts`)
});

test('desktop stale observation and engine failures do not add up to three identical causes', async t => {
  let index = 0
  const errors = [COMPUTER_ERROR.ENGINE_ERROR, COMPUTER_ERROR.ENGINE_ERROR, COMPUTER_ERROR.STALE_ELEMENT]
  const session = new Session({
    provider: { async *stream() {
      if (index++ < 4) {
        yield {type:'tool_call_delta', index:0, callId:'c'+index, nameDelta:'computer_click',argsDelta:'{"x":15,"y":31}'}
        yield {type:'message_completed', finishReason:'tool_calls'}
      } else yield {type:'message_completed',finishReason:'stop'}
    }},
    tools:[{name:'computer_click',desktopTool:true,describe:()=> 'click',execute:async()=>{
      const code=errors.shift()
      if(code)throw new ComputerError(code)
      return 'ok'
    }}],
    resolveSnapshot:()=>SNAPSHOT,approval:{async request(){return {outcome:'allow',via:'user'}}}
  })
  t.after(()=>session.dispose())
  const done=waitFor(session,e=>e.type==='turn_finalized')
  session.submit('test')
  assert.equal((await done).outcome,'completed')
})
