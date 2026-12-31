import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, readFile, readdir, writeFile, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { encodePng } from '../../tui/dist/imaging/png.js'
import { COMPUTER_ERROR, ComputerError } from '../../tui/dist/computer/errors.js'
import { createWindowsMcpToolHost } from '../../tui/dist/computer/windows-mcp.js'
import { engineMetadata, failureMetadata } from '../../tui/dist/core/tool-diagnostics.js'
import { Session } from '../../tui/dist/core/session.js'
import { formatEfficiencyReport as formatPhases } from '../../tui/dist/computer/efficiency-report.js'
import { createOpenAiProvider } from '../../tui/dist/provider/openai.js'

const prefix = 'windows_computer_use_'
const publicPrefix = 'computer_'
const names = ['snapshot', 'screenshot', 'find', 'click', 'double_click', 'scroll', 'keypress', 'type_text', 'ocr', 'accessibility_tree', 'wait_for', 'drag', 'batch', 'launch_app', 'activate_window', 'move_window', 'close_window', 'set_value', 'focus', 'invoke']
async function fixture(t, extra = {}, enginePrefix = prefix) {
  const home = await mkdtemp(join(tmpdir(), 'native-policy-'))
  t.after(() => rm(home, { recursive: true, force: true }))
  const state = { enabled: true, protected: false, revision: 0, connections: 0, calls: [], writes: 0,
    window: { hwnd: '7', pid: 8, processStartedAt: '2026', path: 'C:\\fixture.exe', title: 'note', app: 'fixture',
      foreground: true, bounds: { left: 20, top: 10, width: 200, height: 100 } } }
  async function open() {
    const ctx = { sessionId: 's', turnId: 't', computerTask: true, permissionMode: 'full_access', signal: new AbortController().signal }
    const host = createWindowsMcpToolHost({
      home, permissions: { get enabled() { return state.enabled }, isAppEnabled: p => p === state.window.path,
        get revision() { return state.revision }, onRevoke(fn) { state.revoke = fn; return () => { state.revoke = undefined } } },
      getMode: () => 'full_access', checkPolicy: () => true,
      nativeDriver: () => ({ get platform() { return state.platform }, displays: async () => [{ bounds: { left: -800, top: 0, width: 1600, height: 600 } }], windows: async () => state.windows ?? [state.window], inspectWindow: async expected => state.inspect ? state.inspect(expected) : state.window,
        hasProtectedContent: async () => state.checkContent ? state.checkContent() : state.protected, stop: async () => {}, close: async () => {} }),
      ...extra,
      overlay: () => ({ show: async view => { state.overlayState = view.state }, close: async () => {} }),
      connect: async () => {
        state.connections++
        return { tools: names.map(n => ({ name: enginePrefix + n, description: 'engine-only browserTab nativeWindowHandle',
          inputSchema: { type: 'object', properties: {} } })),
          async callTool(name, args, signal) {
            state.calls.push({ name, args, signal })
            if (name === enginePrefix + 'type_text' || name === enginePrefix + 'keypress') state.writes++
            await state.hook?.(name, signal)
            if (state.image && name.endsWith('screenshot')) return { content: [
              { type: 'text', text: JSON.stringify({ ok: true, screenshot: { method: 'printwindow', imageScale: 1, bounds: state.image } }) },
              { type: 'image', mimeType: 'image/png', data: encodePng(90, 40, Buffer.alloc(90 * 40 * 4, state.color ?? 0)).toString('base64') }
            ] }
            return { _meta: state.meta, content: [{ type: 'text', text: JSON.stringify(state.result ?? { ok: true, tree: { name: 'note' } }) }] }
          }, async close() {} }
      }
    })
    t.after(() => host.close())
    await host.prepare()
    const call = (n, args = {}, extra = {}) => host.tools.find(tool => tool.name === (n === 'Computer' ? n : publicPrefix + n))
      .execute(args, { ...ctx, ...extra })
    return { host, call }
  }
  return { ...await open(), open, state, home }
}

test('desktop trace correlates incoming, parsed, rewritten and dispatched arguments without values', async t => {
  const { host, state } = await fixture(t)
  state.platform='darwin'
  state.hook=name=>{
    state.result=name.endsWith('_click')
      ? {ok:true,receipt:{state:'dispatched_unverified',mechanism:'window_targeted_events',retrySafety:'unsafe',
        mode:'background',evidence:'delivery_accepted',extra:'private-query'}}
      : {ok:true,truncated:true,truncation:{depth:true,elements:true,private:true}}
  }
  const spans = []
  const tracer = {
    begin(name, attrs) {
      const handle = { id: String(spans.length), name, attrs: { ...attrs } }
      spans.push(handle)
      return handle
    },
    setAttributes(handle, attrs) { Object.assign(handle.attrs, attrs) },
    setPayload(handle, key, value) { handle[key] = value },
    end(handle, outcome, error) { Object.assign(handle, { outcome, error }) }
  }
  const steps = [
    ['Computer', [{ action: 'windows' }]],
    ['computer_snapshot', []],
    ['computer_click', ['{}']],
    ['computer_find', ['{"query":"private-query",', '"private-key":true}']],
    ['computer_click', ['{}', '{"x":95,"y":55}']],
    ['computer_click', ['{"x":']],
    ['computer_screenshot', ['{}']]
  ]
  let iteration = 0
  const provider = createOpenAiProvider({ baseUrl: 'http://localhost', fetchImpl: async () => {
    const step = steps[iteration++]
    state.protected = iteration === 7
    const frames = step ? (step[1].length ? step[1] : [undefined]).map((args, index) => ({
      delta: { tool_calls: [{ index: 0, ...(!index && { id: 't' + iteration }),
        function: { ...(!index && { name: step[0] }), arguments: args } }] }
    })) : [{ delta: { content: 'done' } }]
    frames.push({ finish_reason: step ? 'tool_calls' : 'stop' })
    return new Response(frames.map(choice => 'data: ' + JSON.stringify({ choices: [choice] }) + '\n\n').join('') +
      'data: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } })
  } })
  const session = new Session({
    provider, tracer, tools: host.tools,
    hooks: { run: async (name, input) => name === 'PreToolUse' && input.tool_use_id === 't4' ? { updatedInput: {} } : {} },
    permissionPolicy: { getMode: () => 'full_access', decide: () => ({ action: 'allow' }) },
    approval: { request: async () => ({ outcome: 'deny', via: 'policy' }) },
    resolveSnapshot: () => ({ model: 'fixture', modelId: 'fixture', baseUrlHost: 'fixture', capabilities: { tools: true } })
  })
  t.after(() => session.dispose())
  await new Promise(resolve => {
    session.on(event => { if (event.type === 'turn_finalized') resolve() })
    session.submit('fixture')
  })
  const tools = spans.filter(s => s.name.startsWith('tool.'))
  assert.equal(tools.length, steps.length)
  const attrs = tools.map(s => Object.fromEntries(Object.entries(s.attrs).map(([k, v]) => [k.split('.').at(-1), v])))
  assert.equal(attrs[0].action, 'windows')
  assert.equal(attrs[0].provider, 'openai-compatible')
  assert.equal(attrs[0].argumentFormat, 'object')
  assert.equal(attrs[1].argumentState, 'omitted')
  assert.equal(attrs[2].argumentState, 'empty_object')
  assert.equal(attrs[2].argumentBytes, 2)
  assert.equal(attrs[2].reason, 'missing_target')
  assert.equal(attrs[2].requiredTarget, 'elementId|x+y')
  assert.equal(attrs[2].dispatchState, 'not_attempted')
  assert.equal(attrs[2].stage, 'validation')
  assert.equal(attrs[2].engineCalled, false)
  assert.equal(attrs[3].parsedFields, 'query')
  assert.equal(attrs[3].parsedTypes, 'query:string')
  assert.equal(attrs[3].effectiveTypes, 'none')
  assert.equal(attrs[3].unknownFieldCount, 1)
  assert.equal(attrs[3].effectiveFields, 'none')
  assert.equal(attrs[3].toolFields, 'none')
  assert.equal(attrs[3].hookRewritten, true)
  assert.equal(attrs[3].reason, 'missing_query')
  assert.equal(attrs[4].engineCalled, true)
  assert.equal(attrs[4].toolFields, 'x,y')
  assert.equal(attrs[4].toolTypes, 'x:number,y:number')
  assert.equal(attrs[4].dispatchState, 'sent')
  assert.equal(attrs[4].desktopReceipt, 'sent')
  assert.equal(attrs[1].axTruncation,'depth_elements')
  assert.equal(attrs[4].engineState,'dispatched_unverified')
  assert.equal(attrs[4].engineMechanism,'window_targeted_events')
  assert.equal(attrs[4].engineRetrySafety,'unsafe')
  assert.equal(attrs[4].engineEvidence,'delivery_accepted')
  assert.equal(attrs[4].modelRequest, 5)
  assert.equal(attrs[4].argumentFragments, 2)
  assert.equal(attrs[4].placeholderDropped, true)
  assert.equal(attrs[5].stage, 'parse')
  assert.equal(attrs[5].argumentState, 'invalid_json')
  assert.equal(spans.filter(s => s.name === 'model.request')[5].attrs['langfuse.observation.metadata.invalidArgumentCount'], 1)
  assert.equal(attrs[6].reason, 'password_control')
  assert.equal(attrs[6].engineCalled, false)
  assert.ok(tools.every(s => !s.input && !s.output))
  assert.doesNotMatch(JSON.stringify(tools), /private-query|private-key|fixture.exe|密码控件/)
})

test('native directory hides launch and batch, rejects scope expansion and out-of-window paths', async t => {
  const { host, call, state } = await fixture(t)
  assert.ok(!host.tools.some(tool => /_(launch_app|batch)$/.test(tool.name)))
  for (const [name, input] of [['snapshot', { scope: 'desktop' }], ['snapshot', { captureWindow: false }],
    ['ocr', { scope: 'desktop' }], ['wait_for', { scope: 'desktop' }], ['snapshot', { nativeWindowHandle: 99 }]]) {
    await assert.rejects(call(name, input))
  }
  await call('snapshot', {}, { vision: false })
  assert.equal(state.calls.at(-1).args.includeScreenshot, false)
  await assert.rejects(call('drag', { path: [{ x: 40, y: 30 }, { x: 0, y: 0 }] }))
  assert.equal(state.calls.length, 1)
})

test('Computer Use tool descriptions explain permissions, observation, stop and uncertain receipts', async t => {
  const { host } = await fixture(t)
  const computer = host.tools.find(tool => tool.name === 'Computer')
  assert.ok(computer, 'Computer coordinator tool is registered')
  assert.match(computer.summary, /完全权限/)
  assert.match(computer.summary, /computer-permissions/)
  assert.match(computer.summary, /观察/)
  assert.match(computer.summary, /结果未确认/)
  assert.match(computer.summary, /stop 急停/)
  const click = host.tools.find(tool => tool.name === 'computer_click')
  assert.match(click.summary, /elementId.*x.*y.*脱敏/)
  assert.equal(click.parameters.minProperties, 1)
  for (const tool of host.tools) assert.doesNotMatch(tool.summary, /browserTab|nativeWindowHandle/)
  assert.match(host.tools.find(tool => tool.name === 'computer_activate_window').summary, /\{\}/)
  assert.match(host.tools.find(tool => tool.name === 'computer_wait_for').summary, /condition.*query/)
  for (const name of ['snapshot', 'screenshot', 'click', 'type_text']) {
    const tool = host.tools.find(candidate => candidate.name === publicPrefix + name)
    assert.ok(tool, name + ' tool is registered')
    assert.match(tool.summary, /完全权限/)
    assert.match(tool.summary, /观察/)
    assert.match(tool.summary, /结果未确认/)
    assert.match(tool.summary, /Esc|停止/)
  }
})

test('find exposes the elementId expected by set_value without guessing missing targets', async t => {
  const { call, state } = await fixture(t)
  await call('snapshot')
  state.result = { ok: true, results: [{ id: 'uia:rt:42-1', name: 'Chart Name' }, { id: 'uia:root.1' }] }
  const rows = JSON.parse(await call('find', { query: 'Chart Name' })).results
  assert.equal(rows[0].elementId, 'uia:rt:42-1')
  assert.equal(rows[0].id, rows[0].elementId)
  assert.equal(rows[1].elementId, undefined)
  state.result = { ok: true, action: 'set_value' }
  await call('set_value', { elementId: rows[0].elementId, value: 'fixture' })
  assert.equal(state.calls.at(-1).args.elementId, rows[0].id)
  for (const name of ['find', 'set_value', 'click']) {
    await assert.rejects(call(name, {}), { code: COMPUTER_ERROR.INVALID_INPUT })
  }
  assert.equal(state.calls.length, 3)
})

test('bad read options fail locally without invalidating an observed window', async t => {
  const { state, call } = await fixture(t)
  await call('snapshot')
  for (const args of [{ region: [0.9, 0, 0.1, 1] }, { query: 5 }, { includeScreenshot: 'yes' }]) {
    await assert.rejects(call('ocr', args), { code: COMPUTER_ERROR.INVALID_INPUT, diagnosticReason: 'invalid_read_option' })
  }
  await call('click', { x: 55, y: 55 })
  assert.deepEqual(state.calls.map(c => c.name), [prefix + 'snapshot', prefix + 'click'])
})

test('find strips screenshot-only options and desktop calls never forward history markers', async t => {
  const { state, call } = await fixture(t)
  await call('snapshot')
  state.result = { ok: true, results: [] }
  const found = JSON.parse(await call('find', { query: 'Chart', includeScreenshot: true }))
  assert.equal(state.calls.at(-1).args.includeScreenshot, undefined)
  assert.equal(found.screenshotIncluded, false)
  state.result = { ok: true, action: 'click' }
  await call('click', { x: 48, y: 45, redactedFields: ['x', 'y'] })
  assert.equal(state.calls.at(-1).args.redactedFields, undefined)
  await assert.rejects(call('click', { redactedFields: ['x', 'y'] }), {
    code: COMPUTER_ERROR.INVALID_INPUT, diagnosticReason: 'history_metadata_only'
  })
  assert.equal(state.calls.filter(c => c.name.endsWith('_click')).length, 1)
})

test('failed read-only queries preserve a verified frame only for the same unchanged window', async t => {
  const { state, call } = await fixture(t)
  state.image = { x: 20, y: 10, width: 200, height: 100 }
  const click = () => call('click', { coordinateSpace: 'image', x: 40, y: 20 })
  for (const op of ['find', 'ocr']) {
    await call('screenshot')
    state.hook = name => {
      if (name === prefix + op) throw Object.assign(Error(op === 'ocr' ? 'OCR failed: fixture' : 'INVALID_ARGUMENTS: fixture'),
        { code: 'BUDINGX_MCP_TOOL_ERROR' })
    }
    await assert.rejects(call(op, { query: 'fixture' }), {
      code: op === 'ocr' ? COMPUTER_ERROR.ENGINE_ERROR : COMPUTER_ERROR.INVALID_INPUT
    })
    state.hook = undefined
    await click()
  }
  assert.equal(state.calls.filter(c => c.name.endsWith('_click')).length, 2)
  await call('screenshot')
  state.hook = name => {
    if (name.endsWith('_ocr')) {
      state.color = 42
      throw Object.assign(Error('OCR failed: fixture'), { code: 'BUDINGX_MCP_TOOL_ERROR' })
    }
  }
  await assert.rejects(call('ocr'))
  state.hook = undefined
  await assert.rejects(click(), { code: COMPUTER_ERROR.STALE_ELEMENT })
  await call('screenshot')
  state.hook = () => {
    state.window = { ...state.window, title: 'different document' }
    throw Object.assign(Error('OCR failed: fixture'), { code: 'BUDINGX_MCP_TOOL_ERROR' })
  }
  await assert.rejects(call('ocr'), { diagnosticReason: 'ocr_failed' })
  state.hook = undefined
  await assert.rejects(click(), { code: COMPUTER_ERROR.STALE_ELEMENT })
})

test('OCR retries an unavailable language once on the same window and reports fallback', async t => {
  const { state, call } = await fixture(t)
  await call('snapshot')
  let attempts = 0
  state.hook = name => {
    if (name.endsWith('_ocr') && ++attempts === 1)
      throw Object.assign(Error("OCR language 'xx' is not installed."), { code: 'BUDINGX_MCP_TOOL_ERROR' })
  }
  state.result = { ok: true, lines: [] }
  const result = JSON.parse(await call('ocr', { query: 'chart', language: 'xx' }))
  assert.equal(result.languageFallback, true)
  assert.equal(attempts, 2)
  assert.equal(state.calls.at(-1).args.language, undefined)
  assert.equal(state.calls.at(-1).args.query, 'chart')
})

test('a controlled browser download accompanies the desktop click receipt exactly once', async t => {
  const { state, call } = await fixture(t, {
    async watchDesktopDownload(pid, ctx, run, expect) {
      assert.equal(pid, 8)
      assert.equal(expect, true)
      return { result: await run(), download: { state: 'completed', artifact: { path: 'fixture.xlsx' } } }
    }
  })
  await call('snapshot')
  state.result = { ok: true, action: 'click' }
  const result = JSON.parse(await call('click', { x: 55, y: 50, expectDownload: true }))
  assert.equal(state.calls.at(-1).args.expectDownload, undefined)
  assert.equal(result.download.artifact.path, 'fixture.xlsx')
  assert.equal(state.calls.filter(c => c.name.endsWith('_click')).length, 1)
})

test('desktop history distinguishes redacted parameters from missing ones without revealing values', async t => {
  const { host } = await fixture(t)
  const redact = (name, args) => host.tools.find(tool => tool.name === name).redactInput(args)
  assert.deepEqual(redact('Computer', { action: 'select', window: '123' }), { action: 'select', redactedFields: ['window'] })
  assert.deepEqual(redact('computer_keypress', { keys: ['Secret'], privateField: 'private' }), { redactedFields: ['keys'] })
  assert.deepEqual(redact('computer_click', { x: 100, y: 200 }), { redactedFields: ['x', 'y'] })
  assert.deepEqual(redact('computer_click', {}), {})
})

test('selection reports background and protected windows invalidate previous input observations', async t => {
  const { call, state } = await fixture(t)
  await call('snapshot')
  state.window = { ...state.window, foreground: false }
  await call('Computer', { action: 'windows' })
  const selected = await call('Computer', { action: 'select', window: '7' })
  assert.match(selected, /后台.*observe/)
  await assert.rejects(call('keypress', { keys: ['escape'] }), { code: COMPUTER_ERROR.FOCUS_CHANGED, message: /observe/ })
  state.window = { ...state.window, foreground: true }
  await assert.rejects(call('keypress', { keys: ['escape'] }), { code: COMPUTER_ERROR.STALE_ELEMENT })
  await call('snapshot')
  state.protected = true
  await assert.rejects(call('keypress', { keys: ['escape'] }), { code: COMPUTER_ERROR.TARGET_DENIED, message: /密码控件.*停止重试/ })
  state.protected = false
  await assert.rejects(call('keypress', { keys: ['escape'] }), { code: COMPUTER_ERROR.STALE_ELEMENT })
  assert.equal(state.writes, 0)
})

test('guard both sides of capture and reject stale permissions, geometry and degraded results', async t => {
  const { call, state } = await fixture(t)
  await assert.rejects(call('type_text', { text: 'no observation' }))
  state.protected = true
  await assert.rejects(call('snapshot'))
  assert.equal(state.calls.length, 0)
  state.protected = false
  state.hook = () => { state.protected = true }
  await assert.rejects(call('snapshot'))
  state.protected = false
  state.hook = undefined
  for (const result of [{ degraded: true }, { screenshot: { occludedPossible: true } }, { source: 'desktop' }]) {
    state.result = result
    await assert.rejects(call('snapshot'))
  }
  state.result = undefined
  await call('snapshot')
  state.window = { ...state.window, bounds: { ...state.window.bounds, left: 21 } }
  await assert.rejects(call('type_text', { text: 'stale' }))
  state.hook = () => { state.revision++ }
  await assert.rejects(call('snapshot'))
  assert.equal(state.writes, 0)
})

test('single unconfirmed receipt is not an error and later independent sessions work', async t => {
  const { host, call, state, open } = await fixture(t)
  await call('snapshot')
  state.result = { ok: true, action: 'type_text', method: 'clipboard-paste', length: 2,
    verified: false, verification: 'unconfirmed' }
  const receipt = JSON.parse(await call('type_text', { text: '测试' }, { callId: 'a' }))
  assert.equal(receipt.ok, true)
  assert.equal(receipt.verification, 'unconfirmed')
  assert.match(receipt.status, /未确认|观察/)
  assert.equal(state.writes, 1)
  // The same task must observe before another write, but nothing is locked globally.
  await assert.rejects(call('keypress', { keys: ['enter'] }, { callId: 'b' }), { code: COMPUTER_ERROR.STALE_ELEMENT })
  state.result = undefined
  await call('snapshot')
  await call('keypress', { keys: ['enter'] }, { callId: 'c' })
  assert.equal(state.writes, 2)
  await host.close()

  // A: unconfirmed in one session; B: background window observe/activate; C: foreground click.
  state.window = { ...state.window, foreground: true }
  const a = await open()
  await a.call('snapshot', {}, { sessionId: 'A', turnId: 'tA' })
  state.result = { ok: true, action: 'type_text', length: 1, verified: false, verification: 'unconfirmed' }
  const aReceipt = JSON.parse(await a.call('type_text', { text: 'A' }, { sessionId: 'A', turnId: 'tA', callId: 'a1' }))
  assert.equal(aReceipt.verification, 'unconfirmed')
  await a.host.close()
  state.result = undefined

  state.window = { ...state.window, foreground: false }
  state.hook = name => { if (name === 'BudingxActivate') state.window = { ...state.window, foreground: true } }
  const b = await open()
  await b.call('activate_window', {}, { sessionId: 'B', turnId: 'tB', callId: 'b1' })
  assert.equal(state.window.foreground, true)
  await b.call('snapshot', {}, { sessionId: 'B', turnId: 'tB' })
  assert.equal((await b.host.command('B', 'status')).includes('未确认'), false)
  await b.host.close()

  state.hook = undefined
  state.window = { ...state.window, foreground: true }
  const c = await open()
  await c.call('snapshot', {}, { sessionId: 'C', turnId: 'tC' })
  state.result = { ok: true, action: 'click', verification: 'sent' }
  const clicked = JSON.parse(await c.call('click', { x: 25, y: 15 }, { sessionId: 'C', turnId: 'tC', callId: 'c1' }))
  assert.equal(clicked.ok, true)
  await c.host.close()
})

test('same session new task and continuation work after an unconfirmed action', async t => {
  const { host, call, state } = await fixture(t)
  await call('snapshot')
  state.result = { ok: true, action: 'type_text', length: 1, verified: false, verification: 'unconfirmed' }
  await call('type_text', { text: 'one' }, { callId: 'one' })
  await host.close()
  // Same session, new task id: no continuation receipt.
  await host.prepare(undefined, { sessionId: 's', turnId: 'next', taskId: 'new-task', continuation: false })
  await call('snapshot', {}, { turnId: 'next' })
  state.result = { ok: true, action: 'type_text', length: 2, verification: 'sent' }
  await call('type_text', { text: 'two' }, { turnId: 'next', callId: 'two' })
  await host.close()
  // Same task continuation: still needs observation, then continues.
  await host.prepare(undefined, { sessionId: 's', turnId: 'next-2', taskId: 'new-task', continuation: true })
  await call('snapshot', {}, { turnId: 'next-2' })
  state.result = { ok: true, action: 'keypress', verification: 'sent' }
  await call('keypress', { keys: ['enter'] }, { turnId: 'next-2', callId: 'enter' })
  assert.equal(state.writes, 3)
})

test('legacy unresolved marker is ignored, not deleted or rewritten, and resolve is informational', async t => {
  const { host, call, state, home } = await fixture(t)
  const marker = join(home, '.budingx', 'computer', 'unconfirmed.json')
  await mkdir(join(home, '.budingx', 'computer'), { recursive: true })
  await writeFile(marker, '{"operation":"click","key":"old"}')
  const before = await stat(marker)
  await call('snapshot')
  await call('keypress', { keys: ['enter'] })
  assert.equal(state.writes, 1)
  const after = await stat(marker)
  assert.equal(after.size, before.size)
  assert.equal(await readFile(marker, 'utf8'), '{"operation":"click","key":"old"}')
  assert.doesNotMatch(await host.command('s', 'status'), /未知|核对后使用/)
  assert.match(await host.command('s', 'resolve applied'), /停用|不会自动删除|不再阻塞/)
  assert.match(await host.command('s', 'resolve not-applied'), /停用|不会自动删除|不再阻塞/)
  // Still not deleted after the informational command.
  assert.equal(await readFile(marker, 'utf8'), '{"operation":"click","key":"old"}')
})

test('stop aborts in-flight work immediately, concurrent writes and late replies are denied', async t => {
  const { state, call } = await fixture(t)
  await call('snapshot')
  const started = Promise.withResolvers(), end = Promise.withResolvers()
  state.hook = async (name, signal) => {
    if (name.endsWith('type_text')) { started.resolve(signal); await end.promise }
  }
  const pending = call('type_text', { text: 'once' }).catch(e => e)
  const signal = await started.promise
  await assert.rejects(call('keypress', { keys: ['enter'] }))
  await call('Computer', { action: 'stop' })
  end.resolve()
  assert.equal(signal.aborted, true)
  assert.ok((await pending) instanceof Error)
  assert.equal(state.writes, 1)
})

test('revocation invalidates even a fast regrant, blocks late results and leaves no retry', async t => {
  const { state, call } = await fixture(t)
  await call('snapshot')
  state.hook = (_, signal) => {
    state.enabled = false
    state.revoke()
    state.enabled = true
    assert.ok(signal.aborted)
  }
  await assert.rejects(call('type_text', { text: 'one' }))
  await assert.rejects(call('keypress', { keys: ['enter'] }))
  assert.equal(state.writes, 1)
})

test('native accepts ordinary turns and rejects competing sessions, replaced PID instances and root-relative ids', async t => {
  const { state, call } = await fixture(t)
  await call('snapshot', {}, { computerTask: false })
  await assert.rejects(call('snapshot', {}, { permissionMode: 'default' }))
  await assert.rejects(call('snapshot', {}, { sessionId: 'other' }))
  await assert.rejects(call('click', { elementId: 'uia:root.1.0' }))
  state.window = { ...state.window, processStartedAt: 'replacement' }
  await assert.rejects(call('snapshot'))
  assert.equal(state.calls.length, 1)
})

test('a confirmed action cannot be replayed with its original call id in a continuation', async t => {
  const { state, call, host } = await fixture(t)
  await call('snapshot')
  await call('type_text', { text: 'once' }, { callId: 'same' })
  await host.close()
  await host.prepare(undefined, { sessionId: 's', turnId: 't2', taskId: 't', continuation: true })
  await call('snapshot', {}, { turnId: 't2' })
  await assert.rejects(call('type_text', { text: 'once' }, { turnId: 't2', callId: 'same' }))
  assert.equal(state.writes, 1)
})

test('a failed pre-dispatch journal write prevents the action', async t => {
  const { home, state, call } = await fixture(t)
  await call('snapshot')
  const base = join(home, '.budingx', 'computer', 'sessions')
  const journal = join(base, (await readdir(base))[0], 'journal.jsonl')
  await rm(journal)
  await mkdir(journal)
  await assert.rejects(call('type_text', { text: 'never' }))
  assert.equal(state.writes, 0)
})

test('preparation can report progress without grants but cannot connect to the engine', async () => {
  const order = []
  const host = createWindowsMcpToolHost({
    getMode: () => 'full_access', checkPolicy: () => true,
    permissions: { enabled: true, hasApplications: false, isAppEnabled: () => false },
    provisioning: { state: 'ready', ensureReady: async () => { order.push('progress') } },
    connect: async () => { order.push('connect'); throw Error('unexpected connection') }
  })
  await assert.rejects(host.prepare(undefined, { sessionId: 's', turnId: 't', continuation: false }),
    { code: 'BUDINGX_COMPUTER_003' })
  assert.deepEqual(order, ['progress'])
})

test('one call observes a unique matching app after exactly one authorized activation', async t => {
  const { call, state } = await fixture(t)
  state.window = { ...state.window, foreground: false, minimized: true }
  state.hook = name => {
    if (name === 'BudingxActivate') state.window = { ...state.window, foreground: true, minimized: false }
  }
  const timings = []
  await call('Computer', { action: 'observe', app: 'fixture' }, { desktopTiming: phase => timings.push(phase) })
  assert.deepEqual(timings, ['activationGuard', 'activationJournal', 'activationEngine', 'activationCheck', 'snapshotEngine',
    'windowList', 'windowResolve', 'appLookup'])
  assert.deepEqual(state.calls.map(c => c.name), ['BudingxActivate', prefix + 'snapshot'])
  assert.equal(state.calls[1].args._budingx_target.hwnd, '7')
  assert.equal(state.calls[1].args.includeScreenshot, true)
  await call('Computer', { action: 'observe' })
  assert.equal(state.calls.filter(c => c.name === 'BudingxActivate').length, 1)
})

async function dialogFixture(t) {
  const { call, state } = await fixture(t)
  const main = state.window
  const dialog = { ...main, hwnd: '8', ownerHwnd: main.hwnd, title: 'Choose file' }
  const open = () => { state.windows = [{ ...main, foreground: false }, dialog] }
  const close = () => { state.windows = [main] }
  state.inspect = expected => {
    const current = state.windows.find(w => w.hwnd === expected.hwnd)
    if (!current) throw new ComputerError(COMPUTER_ERROR.TARGET_DENIED)
    return current
  }
  close()
  await call('snapshot')
  return { call, state, main, dialog, open, close, lastTarget: () => state.calls.at(-1).args._budingx_target.hwnd }
}

test('observe follows the owned foreground dialog and screenshot returns to its owner after close', async t => {
  const { call, state, open, close, lastTarget } = await dialogFixture(t)
  open()
  await call('Computer', { action: 'windows' })
  await call('Computer', { action: 'observe' })
  assert.equal(lastTarget(), '8')
  close()
  await call('screenshot')
  assert.equal(lastTarget(), '7')
  assert.ok(!state.calls.some(c => c.name === 'BudingxActivate'))
})

test('dialog transitions preserve receipts but require a fresh observation before input', async t => {
  const { call, state, open, close, lastTarget } = await dialogFixture(t)
  state.hook = name => {
    if (name.endsWith('_click')) open()
    if (name.endsWith('_keypress')) close()
  }
  const click = JSON.parse(await call('click', { x: 80, y: 50 }))
  assert.equal(click.observationRequired, true)
  await assert.rejects(call('keypress', { keys: ['enter'] }), { code: COMPUTER_ERROR.STALE_ELEMENT })
  await call('snapshot')
  assert.equal(lastTarget(), '8')
  const enter = JSON.parse(await call('keypress', { keys: ['enter'] }))
  assert.equal(enter.observationRequired, true)
  await call('screenshot')
  assert.equal(lastTarget(), '7')
  assert.equal(state.writes, 1)
  assert.equal(state.calls.filter(c => c.name.endsWith('_click')).length, 1)
})

test('covered click rebinds the owned popup for observation without replaying input', async t => {
  const { call, state, open, lastTarget } = await dialogFixture(t)
  state.hook = () => {
    open()
    throw Object.assign(Error('POINT_COVERED: the selected window does not own this point.'), { code: 'BUDINGX_MCP_TOOL_ERROR' })
  }
  await assert.rejects(call('click', { x: 60, y: 30 }), { code: COMPUTER_ERROR.POINT_COVERED })
  state.hook = undefined
  await assert.rejects(call('keypress', { keys: ['enter'] }), { code: COMPUTER_ERROR.STALE_ELEMENT })
  await call('screenshot')
  assert.equal(lastTarget(), '8')
  assert.equal(state.calls.filter(c => c.name.endsWith('_click')).length, 1)
})

test('window recovery excludes unrelated, protected, ambiguous and recycled windows', async t => {
  const { call, state, main, dialog } = await dialogFixture(t)
  for (const changes of [{ ownerHwnd: undefined }, { pid: 99 }, { processStartedAt: 'later' },
    { title: 'Windows Security' }, { path: 'other.exe' }, { minimized: true }]) {
    state.windows = [{ ...main, foreground: false }, { ...dialog, ...changes }]
    await assert.rejects(call('screenshot'))
  }
  state.windows = [{ ...main, foreground: false }, dialog, { ...dialog, hwnd: '9' }]
  await assert.rejects(call('screenshot'))
  state.windows = [{ ...main, foreground: false, processStartedAt: 'later' }, dialog]
  await assert.rejects(call('screenshot'))
  assert.equal(state.calls.length, 1)
})

test('dialog arriving during activation is observed without another activation', async t => {
  const { call, state, main, open, lastTarget } = await dialogFixture(t)
  state.windows = [{ ...main, foreground: false }]
  state.hook = name => { if (name === 'BudingxActivate') open() }
  await call('Computer', { action: 'observe' })
  assert.equal(lastTarget(), '8')
  assert.equal(state.calls.filter(c => c.name === 'BudingxActivate').length, 1)
})

test('app observation follows nested dialogs and returns one owner at a time', async t => {
  const { call, state, main, dialog, open, close, lastTarget } = await dialogFixture(t)
  open()
  await call('Computer', { action: 'observe', app: 'fixture' })
  assert.equal(lastTarget(), '8')
  const repeated = await call('Computer', { action: 'observe', app: 'fixture' })
  assert.doesNotMatch(repeated, /selectionRequired/)
  state.windows = [{ ...main, foreground: false }, { ...dialog, foreground: false },
    { ...dialog, hwnd: '10', ownerHwnd: '8' }]
  await call('snapshot')
  assert.equal(lastTarget(), '10')
  open()
  await call('snapshot')
  assert.equal(lastTarget(), '8')
  close()
  await call('snapshot')
  assert.equal(lastTarget(), '7')
})

test('when a dialog closes during capture, discard stale output and retry only the read once', async t => {
  const { state, call, open, close, lastTarget } = await dialogFixture(t)
  open()
  await call('snapshot')
  let captures = 0
  state.hook = name => {
    if (!name.endsWith('_screenshot')) return
    if (++captures === 1) close()
    state.result = { ok: true, label: captures === 1 ? 'old-dialog' : 'main' }
  }
  const result = await call('screenshot')
  assert.match(result, /main/)
  assert.doesNotMatch(result, /old-dialog/)
  assert.equal(lastTarget(), '7')
  assert.equal(captures, 2)
  assert.equal(state.writes, 0)
})

test('a second change during the recovery read stops instead of chasing windows', async t => {
  const { state, call, open, close } = await dialogFixture(t)
  open()
  await call('snapshot')
  let captures = 0
  state.hook = name => {
    if (!name.endsWith('_screenshot')) return
    if (++captures === 1) close()
    else open()
  }
  await assert.rejects(call('screenshot'), { code: COMPUTER_ERROR.FOCUS_CHANGED })
  assert.equal(captures, 2)
  assert.equal(state.writes, 0)
})

test('closing a verified dialog keeps the owner as the next observation target', async t => {
  const { state, call, open, close, lastTarget } = await dialogFixture(t)
  open()
  await call('snapshot')
  state.hook = name => { if (name.endsWith('_close_window')) close() }
  state.result = { ok: true, action: 'close_window', posted: true, closed: true }
  const receipt = JSON.parse(await call('close_window'))
  assert.equal(receipt.closed, true)
  assert.equal(receipt.observationRequired, true)
  state.result = undefined
  await call('snapshot')
  assert.equal(lastTarget(), '7')
  assert.equal(state.calls.filter(c => c.name.endsWith('_close_window')).length, 1)
})

test('explicit observe does not silently redirect, and protected dialog pixels never reach the engine', async t => {
  const { call, state, open } = await dialogFixture(t)
  open()
  await call('Computer', { action: 'windows' })
  await assert.rejects(call('Computer', { action: 'observe', window: '7' }), { code: COMPUTER_ERROR.FOCUS_CHANGED })
  state.protected = true
  await assert.rejects(call('screenshot'), { code: COMPUTER_ERROR.TARGET_DENIED })
  assert.equal(state.calls.filter(c => c.name.endsWith('screenshot')).length, 0)
})

test('select without a handle returns fresh choices without guessing a window', async t => {
  const { call, state, open } = await dialogFixture(t)
  const pending = JSON.parse(await call('Computer', { action: 'select' }))
  assert.equal(pending.selectionRequired, true)
  await assert.rejects(call('keypress', { keys: ['enter'] }), { code: COMPUTER_ERROR.STALE_ELEMENT })
  open()
  const result = JSON.parse(await call('Computer', { action: 'select' }))
  assert.equal(result.selectionRequired, true)
  assert.equal(result.windows.length, 2)
  assert.equal(state.calls.length, 1)
  await call('Computer', { action: 'select', window: '8' })
  await assert.rejects(call('Computer', { action: 'select', window: '99' }))
})

test('observe does not guess ambiguous windows and never accepts an unlisted handle', async t => {
  const { call, state } = await fixture(t)
  state.windows = [state.window, { ...state.window, hwnd: '8' }]
  const result = await call('Computer', { action: 'observe', app: 'fixture' })
  assert.match(result, /fixture/)
  await assert.rejects(call('Computer', { action: 'observe', window: 'other' }))
  assert.equal(state.calls.length, 0)
  await call('Computer', { action: 'observe', window: '7' }, { vision: false })
  assert.equal(state.calls.at(-1).args.includeScreenshot, false)
})

test('native activate_window accepts an authorized background window and still rejects scope overrides', async t => {
  const { call, state } = await fixture(t)
  state.window = { ...state.window, foreground: false }
  state.hook = name => { if (name === 'BudingxActivate') state.window = { ...state.window, foreground: true } }
  await assert.rejects(call('activate_window', { nativeWindowHandle: 999 }))
  await call('activate_window')
  assert.equal(state.calls[0].name, 'BudingxActivate')
  await assert.rejects(call('type_text', { text: 'not observed' }))
})

test('unconfirmed clipboard edit is returned to the model and does not trigger a second readback', async t => {
  const { state, call } = await fixture(t)
  await call('snapshot')
  state.result = { ok: true, method: 'clipboard-paste', verified: true, verification: 'observed' }
  const receipt = await call('type_text', { text: 'private-query' })
  assert.doesNotMatch(receipt, /private-query/)
  assert.equal(JSON.parse(receipt).verification, 'observed')
  state.result = undefined
  await call('snapshot')
  state.result = { ok: true, action: 'type_text', method: 'clipboard-paste', length: 5,
    verified: false, verification: 'unconfirmed' }
  let readback = false
  const unconfirmed = await call('type_text', { text: 'other' }, {
    readDesktopEdit: async () => { readback = true; return undefined }
  })
  assert.equal(JSON.parse(unconfirmed).verification, 'unconfirmed')
  assert.equal(readback, false)
  // The next independent action requires observation, not manual unlock.
  await assert.rejects(call('keypress', { keys: ['enter'] }), { code: COMPUTER_ERROR.STALE_ELEMENT })
  state.result = undefined
  await call('snapshot')
  await call('keypress', { keys: ['enter'] })
  assert.equal(state.writes, 3)
})

test('covered point refreshes same-app window choices without replay or keyboard fallback', async t => {
  const { call, state } = await fixture(t)
  await call('snapshot')
  state.windows = [state.window, { ...state.window, hwnd: '42', title: 'private window title' },
    { ...state.window, hwnd: '99', path: 'other.exe' }]
  state.hook = () => { throw Object.assign(new Error('MCP: POINT_COVERED: the selected window does not own this point.'),
    { code: 'BUDINGX_MCP_TOOL_ERROR' }) }
  await assert.rejects(call('click', { x: 80, y: 50 }), error => {
    assert.equal(error.code, 'BUDINGX_COMPUTER_016')
    assert.match(error.message, /observe.*42/)
    assert.doesNotMatch(error.message, /99|private window title|禁止操作/)
    return true
  })
  state.hook = undefined
  await assert.rejects(call('keypress', { keys: ['enter'] }), { code: COMPUTER_ERROR.STALE_ELEMENT })
  assert.equal(state.calls.filter(c => c.name.endsWith('click')).length, 1)
  assert.equal(state.writes, 0)
  await call('snapshot')
  await call('keypress', { keys: ['enter'] })
  assert.equal(state.writes, 1)
})

test('desktop normalizes arrow chords and rejects invalid follow-up chords before sending any key', async t => {
  const { call, state, host } = await fixture(t)
  await call('snapshot')
  await assert.rejects(call('keypress', { keys: ['Enter'], thenKeys: [['down', 'enter']] }),
    { code: 'BUDINGX_COMPUTER_018', message: /thenKeys/, diagnosticReason: 'invalid_keys' })
  assert.equal(state.writes, 0)
  await call('keypress', { keys: ['ArrowDown'], thenKeys: [['Shift', 'ArrowLeft']] })
  assert.deepEqual(state.calls.at(-1).args.keys, ['down'])
  assert.deepEqual(state.calls.at(-1).args.thenKeys, [['Shift', 'left']])
  assert.equal(state.writes, 1)
  assert.match(host.tools.find(tool => tool.name === 'computer_keypress').summary, /thenKeys/)
})

test('unclassified engine error is not falsely attributed to denied target', async t => {
  const { call, state } = await fixture(t)
  await call('snapshot')
  state.hook = () => { throw Object.assign(new Error('internal backend failure'), { code: 'BUDINGX_MCP_TOOL_ERROR' }) }
  await assert.rejects(call('keypress', { keys: ['enter'] }), { code: 'BUDINGX_COMPUTER_017' })
  assert.equal(state.writes, 1)
})

test('known engine refusals retain specific recovery and never replay the click', async t => {
  const { call, state } = await fixture(t)
  for (const [detail, code] of [
    ['The target window is no longer in front, so the requested input was stopped.', COMPUTER_ERROR.FOCUS_CHANGED],
    ['ELEMENT_POINT_UNAVAILABLE: the element has no click point.', COMPUTER_ERROR.STALE_ELEMENT],
    ['HOST_INPUT_DENIED: protected', COMPUTER_ERROR.TARGET_DENIED],
    ['EMERGENCY STOP: failsafe', COMPUTER_ERROR.STOPPED]
  ]) {
    state.hook = undefined
    await call('snapshot')
    state.hook = () => { throw Object.assign(new Error('MCP fixture: ' + detail), { code: 'BUDINGX_MCP_TOOL_ERROR' }) }
    await assert.rejects(call('click', { x: 80, y: 50 }), { code })
  }
  assert.equal(state.calls.filter(c => c.name.endsWith('click')).length, 4)
  await assert.rejects(call('snapshot'), { code: COMPUTER_ERROR.STOPPED })
})

test('invalid arguments never reach a write and do not leave a global hold', async t => {
  const { call, state } = await fixture(t)
  await call('snapshot')
  for (const [name, args] of [['type_text', {}], ['type_text', { text: '' }], ['keypress', { keys: [] }],
    ['set_value', { elementId: 'x' }], ['click', {}], ['focus', {}], ['invoke', {}]]) {
    await assert.rejects(call(name, args), { code: 'BUDINGX_COMPUTER_018' })
  }
  assert.equal(state.calls.length, 1)
  await call('click', { x: 55, y: 55 })
})

test('a window move uses monitor bounds, invalidates old positions, and a refused move stays a normal receipt', async t => {
  const { call, state } = await fixture(t)
  await call('snapshot')
  await assert.rejects(call('move_window', { x: 900, y: 110 }))
  state.hook = name => {
    if (name.endsWith('move_window')) state.window = { ...state.window, bounds: { ...state.window.bounds, left: -600, top: 110 } }
  }
  state.result = { ok: true, action: 'move_window', moved: true, verification: 'sent' }
  await call('move_window', { x: -600, y: 110 })
  await assert.rejects(call('keypress', { keys: ['enter'] }), { code: 'BUDINGX_COMPUTER_005' })
  state.result = undefined
  await call('snapshot')
  state.result = { ok: true, action: 'move_window', moved: false, verification: 'unconfirmed' }
  const moved = JSON.parse(await call('move_window', { x: -580, y: 110 }))
  assert.equal(moved.verification, 'unconfirmed')
  await assert.rejects(call('click', { x: -570, y: 125 }), { code: 'BUDINGX_COMPUTER_005' })
  state.result = undefined
  await call('snapshot')
  await call('click', { x: -550, y: 125 })
})

test('confirmed close can lose the original window without freezing the desktop', async t => {
  const { call, state, host } = await fixture(t)
  await call('snapshot')
  state.result = { ok: true, action: 'close_window', posted: true, closed: true }
  state.hook = name => {
    if (name.endsWith('close_window')) state.window = { ...state.window, hwnd: '9', foreground: false }
  }
  assert.equal(JSON.parse(await call('close_window')).closed, true)
  assert.doesNotMatch(await host.command('s', 'status'), /未知/)
})

test('a wait timeout is not success and it does not create an input hold', async t => {
  const { call, state } = await fixture(t)
  await call('snapshot')
  state.result = { ok: true, conclusive: false, timedOut: true, verification: 'unconfirmed' }
  await assert.rejects(call('wait_for', { condition: 'text', query: 'missing' }), { code: 'BUDINGX_COMPUTER_007' })
  state.result = undefined
  await call('snapshot')
  await call('click', { x: 80, y: 50 })
})

for (const verification of ['sent', 'observed', 'unconfirmed']) test('a click that opens a same-process popup returns its receipt and reselection: ' + verification, async t => {
  const { call, state, host } = await fixture(t)
  await call('snapshot')
  state.hook = name => {
    if (!name.endsWith('click')) return
    state.window = { ...state.window, foreground: false }
    state.windows = [state.window, { ...state.window, hwnd: '9', foreground: true }]
  }
  state.result = { ok: true, action: 'click', verification }
  const receipt = JSON.parse(await call('click', { x: 80, y: 50 }))
  assert.equal(receipt.selectionRequired, true)
  assert.equal(receipt.ok, true)
  assert.doesNotMatch(await host.command('s', 'status'), /未知/)
  await assert.rejects(call('keypress', { keys: ['enter'] }), { code: COMPUTER_ERROR.STALE_ELEMENT })
  assert.equal(state.writes, 0)
})

test('a click followed by another foreground window returns its receipt and requires the next observation', async t => {
  const { call, state } = await fixture(t)
  await call('snapshot')
  state.hook = name => {
    if (!name.endsWith('click')) return
    state.window = { ...state.window, foreground: false }
    state.windows = [state.window, { ...state.window, hwnd: '9', pid: 99, foreground: true }]
  }
  state.result = { ok: true, action: 'click', verification: 'sent' }
  const receipt = JSON.parse(await call('click', { x: 30, y: 30 }))
  assert.equal(receipt.ok, true)
  assert.equal(receipt.focusChanged, true)
  assert.equal(receipt.selectionRequired, true)
  await assert.rejects(call('keypress', { keys: ['enter'] }), { code: COMPUTER_ERROR.FOCUS_CHANGED })
  state.hook = undefined
  state.result = undefined
  state.window = { ...state.window, foreground: true }
  state.windows = undefined
  await call('snapshot')
  await call('keypress', { keys: ['enter'] })
})

test('a transport error after dispatch is a normal error, not a refusal or cross-session lock', async t => {
  const { call, state } = await fixture(t)
  await call('snapshot')
  state.hook = () => { throw Error('not_dispatched: INVALID_ARGUMENTS') }
  await assert.rejects(call('type_text', { text: 'x' }, { callId: 'x' }), error =>
    error.code !== COMPUTER_ERROR.NOT_DISPATCHED && error.code !== COMPUTER_ERROR.EFFECT_UNCONFIRMED)
  await assert.rejects(call('keypress', { keys: ['enter'] }), { code: COMPUTER_ERROR.STALE_ELEMENT })
  state.hook = undefined
  await call('snapshot')
  await call('keypress', { keys: ['enter'] }, { callId: 'y' })
  assert.equal(state.writes, 2)
})

test('a repeated edit with a new call ID is an intentional repeat; the same call ID is still deduplicated', async t => {
  const { state, call } = await fixture(t)
  await call('snapshot')
  await call('type_text', { text: 'x' }, { callId: '1' })
  await call('type_text', { text: 'x', method: 'auto' }, { callId: '2' })
  assert.equal(state.writes, 2)
  await assert.rejects(call('type_text', { text: 'x' }, { callId: '2' }), { code: COMPUTER_ERROR.STOPPED })
  assert.equal(state.writes, 2)
})

for (const verification of ['sent', 'observed']) test('partial sequence overrides ' + verification + ' and requires observation', async t => {
  const { call, state } = await fixture(t)
  await call('snapshot')
  state.result = { ok: true, action: 'keypress', chordsSent: 1, verification }
  const receipt = JSON.parse(await call('keypress', { keys: ['ctrl', 'a'], thenKeys: [['enter']] }))
  assert.equal(receipt.verification, 'unconfirmed')
  await assert.rejects(call('keypress', { keys: ['enter'] }), { code: COMPUTER_ERROR.STALE_ELEMENT })
  await call('snapshot')
  await call('keypress', { keys: ['enter'] })
})

test('trusted activation and input preflight rejections allow a new observation and corrected call', async t => {
  const { call, host, state } = await fixture(t)
  for (const n of ['activate_window', 'click']) {
    await call('snapshot')
    state.hook = () => { throw new ComputerError(COMPUTER_ERROR.NOT_DISPATCHED, 'arguments.x') }
    await assert.rejects(call(n, n === 'click' ? { x: 56, y: 45 } : {}), {
      code: 'BUDINGX_COMPUTER_015', message: /快照.*arguments\.x/
    })
    state.hook = undefined
    assert.doesNotMatch(await host.command('s', 'status'), /未知/)
  }
  await call('snapshot')
  await call('type_text', { text: 'ok' })
})

test('a posted close that has not finished requires observation and never claims closed', async t => {
  const { call, state } = await fixture(t)
  await call('snapshot')
  state.result = { ok: true, posted: true, closed: false, action: 'close_window', verification: 'sent' }
  const result = JSON.parse(await call('close_window'))
  assert.equal(result.closed, false)
  await assert.rejects(call('keypress', { keys: ['enter'] }), { code: 'BUDINGX_COMPUTER_005' })
  assert.equal(state.writes, 0)
})

test('image coordinates use the delivered frame and capture origin, never guessing from overlap', async t => {
  const { call, state } = await fixture(t)
  state.image = { x: 30, y: 20, width: 180, height: 80 }
  const frame = await call('screenshot')
  assert.equal(JSON.parse(frame.text).screenshot.imageWidth, 90)
  await call('click', { coordinateSpace: 'image', x: 40, y: 20 })
  const last = state.calls.at(-1).args
  assert.equal(last.x, 110)
  assert.equal(last.y, 60)
  assert.equal(last.coordinateSpace, undefined)
  await call('click', { coordinateSpace: 'screen', x: 40, y: 20 })
  assert.equal(state.calls.at(-1).args.x, 40)
  await assert.rejects(call('click', { coordinateSpace: 'image', x: 90, y: 10 }))
  await call('snapshot')
  await assert.rejects(call('click', { coordinateSpace: 'image', x: 12, y: 10 }))
})

test('native tool discovery reuses schemas after close, then observe reconnects on demand', async t => {
  const { host, call, state } = await fixture(t)
  await host.close()
  await host.prepare(undefined, { sessionId: 's', turnId: 'next', continuation: false })
  assert.equal(state.connections, 1)
  await call('Computer', { action: 'observe' }, { turnId: 'next' })
  assert.equal(state.connections, 2)
  assert.equal(state.calls.at(-1).name, prefix + 'snapshot')
})

test('AC16: a verified registered running name skips inventory; duplicate grants remain ambiguous', async t => {
  const grants = [{ path: 'C:\\fixture.exe', name: 'Demo Editor' }]
  let inventory = 0
  const { state, call } = await fixture(t, {
    permissions: { enabled: true, isAppEnabled: () => true, grantedApplications: () => grants,
      list: async () => { inventory++; return { applications: grants, windows: [] } } }
  })
  const phases = {}
  const timing = { desktopTiming: (phase, elapsed) => { phases[phase] = elapsed } }
  await call('Computer', { action: 'observe', app: 'Demo Editor' }, timing)
  assert.equal(inventory, 0)
  assert.deepEqual(state.calls.map(item => item.name), [prefix + 'snapshot'])
  assert.ok(['windowList','windowResolve','appLookup'].every(key => phases[key] >= 0))
  assert.equal(phases.appInventory, undefined)
  grants.push({ name: 'Demo Editor', path: 'C:\\other.exe' })
  await assert.rejects(call('Computer', { action: 'observe', app: 'Demo Editor' }, timing), { diagnosticReason: 'app_ambiguous' })
  assert.equal(state.calls.length, 1)
})

test('AC16: slow-path discovery separates inventory, consent, launch, polling and denial, including failures', async t => {
  const phases = []
  const timing = { desktopTiming: (phase, ms) => { assert.ok(ms >= 0); phases.push(phase) } }
  let approve = true
  const { state, call, host } = await fixture(t, {
    permissions: { enabled: true, isAppEnabled: () => false,
      list: async () => ({ applications: [{ path: state.window.path, name: 'Example', registered: true }] }) },
    requestApp: async () => approve ? 'once' : 'deny',
    launchApp: async () => { state.windows = [state.window] }
  })
  state.windows = []
  await call('Computer', { action: 'observe', app: 'Example' }, timing)
  for (const phase of ['windowList','windowResolve','appInventory','appApproval','appLaunch','appWindowWait'])
    assert.ok(phases.includes(phase), phase)
  assert.match(formatPhases(host.efficiency('s')), /列窗耗时.*窗口解析.*应用匹配.*清单.*授权等待.*启动.*等窗口/)
  await host.close()
  phases.length = 0
  approve = false
  await assert.rejects(call('Computer', { action: 'observe', app: 'Example' }, { ...timing, turnId: 'deny' }))
  assert.ok(phases.includes('appApproval') && !phases.includes('appLaunch'))
})

test('first use asks before launching, observes the exact approved app and expires once at turn end', async t => {
  const path = 'C:\\fixture.exe'
  const decisions = ['once', 'deny']
  let launches = 0
  const { state, call, host } = await fixture(t, {
    permissions: { enabled: true, isAppEnabled: () => false,
      list: async () => ({ applications: [{ name: '编辑器', path, registered: true }], windows: [] }) },
    requestApp: async () => decisions.shift(),
    launchApp: async app => { assert.equal(app.path, path); launches++; state.windows = [state.window] }
  })
  state.windows = []
  await call('Computer', { action: 'observe', app: '编辑器' })
  assert.equal(launches, 1)
  assert.equal(state.calls[0].name, prefix + 'snapshot')
  await host.close()
  await assert.rejects(call('Computer', { action: 'observe', app: '编辑器' }, { turnId: 'next' }))
  assert.equal(decisions.length, 0)
  assert.equal(launches, 1)
  assert.equal(state.calls.length, 1)
})

test('no launch for ambiguous names, model paths, extra arguments, or a grant revoked during consent', async t => {
  let revision = 0, prompts = 0, launches = 0
  const apps = ['a', 'b'].map(folder => ({ name: 'Editor', path: 'C:\\' + folder + '\\editor.exe', registered: true }))
  const { call, state } = await fixture(t, {
    permissions: { enabled: true, isAppEnabled: () => false, get revision() { return revision },
      list: async () => ({ applications: apps, windows: [] }) },
    requestApp: async () => { prompts++; revision++; return 'once' },
    launchApp: async () => { launches++ }
  })
  state.windows = []
  await assert.rejects(call('Computer', { action: 'observe', app: 'Editor' }))
  apps.pop()
  await assert.rejects(call('Computer', { action: 'observe', app: apps[0].path }))
  await assert.rejects(call('Computer', { action: 'observe', app: 'Editor', args: ['extra'] }))
  assert.equal(prompts, 0)
  await assert.rejects(call('Computer', { action: 'observe', app: 'Editor' }))
  assert.equal(prompts, 1)
  assert.equal(launches, 0)
})

test('macOS observed owner survives missing background AX fields and a brief gap in foreground reporting', async t => {
  const { call, state, main, dialog, open, lastTarget } = await dialogFixture(t)
  state.platform = 'darwin'
  open()
  await call('snapshot')
  assert.equal(lastTarget(), dialog.hwnd)
  const old = { ...dialog, foreground: false, ownerHwnd: undefined }
  let reads = 0
  Object.defineProperty(state, 'windows', { get: () => [old, { ...main, foreground: ++reads > 3 }] })
  await call('snapshot')
  assert.equal(lastTarget(), main.hwnd)
  assert.ok(reads <= 8)
  assert.equal(state.calls.length, 3)
})

test('macOS read can reacquire a briefly absent selected window but never a replacement process', async t => {
  const { call, state, main } = await dialogFixture(t)
  state.platform = 'darwin'
  const inspect = state.inspect
  state.inspect = expected => { state.inspect = inspect; return undefined }
  await call('snapshot')
  assert.equal(state.calls.length, 2)
  state.windows = [{ ...main, processStartedAt: 'replacement' }]
  await assert.rejects(call('snapshot'), { code: COMPUTER_ERROR.FOCUS_CHANGED })
  assert.equal(state.calls.length, 2)
})

test('macOS attachment check and peer receive the last checked focus and only preflight refusal rolls back', async t => {
  const { call, state, main } = await dialogFixture(t)
  state.platform = 'darwin'
  let checks = 0, refusals = 0, verified
  state.inspect = () => ({ ...main, focusedSearch: ++checks === 1 })
  const ctx = { verifyAttachment: async (_, args, target) => { verified = target }, attachmentNotDispatched: () => refusals++ }
  state.hook = () => { throw new ComputerError(COMPUTER_ERROR.FOCUS_CHANGED) }
  await assert.rejects(call('keypress', { keys: ['enter'] }, ctx), { code: COMPUTER_ERROR.FOCUS_CHANGED })
  assert.equal(verified.focusedSearch, false)
  assert.equal(state.calls.at(-1).args._budingx_target.focusedSearch, false)
  assert.equal(refusals, 1)
  state.hook = undefined
  await call('snapshot')
  state.hook = () => { throw new ComputerError(COMPUTER_ERROR.ACTION_TIMEOUT) }
  await assert.rejects(call('keypress', { keys: ['enter'] }, ctx), { code: COMPUTER_ERROR.ACTION_TIMEOUT })
  assert.equal(refusals, 1)
  assert.equal(state.writes, 2)
})

test('macOS WeChat search, same-ID file panel and confirmed attachment use one send only', async t => {
  const { createAttachmentGuard } = await import('../../tui/dist/browser/desktop-download.js')
  const { createHash } = await import('node:crypto')
  const { home, state, call } = await fixture(t)
  const path = join(home, 'report.csv')
  await writeFile(path, 'a,b')
  state.platform = 'darwin'
  state.image = {x:20,y:10,width:200,height:100}
  Object.assign(state.window, {app:'WeChat',windowRole:'window',focusSource:'axElement',focusedSearch:true,filePicker:false})
  const chat = state.window
  const panel = {...chat,windowRole:'sheet',filePicker:true,focusedSearch:false}
  const guard = createAttachmentGuard(true)
  guard.record({state:'completed',source:'blob',artifact:{path,bytes:3,sha256:createHash('sha256').update('a,b').digest('hex')}})
  const run = (name,args={}) => call(name,args,{ verifyAttachment:guard.verify,observeAttachment:guard.observe,
    attachmentNotDispatched:guard.notDispatched,vision:true })
  await run('screenshot')
  await run('keypress',{keys:['return']})
  state.window = {...chat, focusedSearch:false}
  await run('screenshot')
  state.hook = () => { state.window = panel }
  await run('click',{x:50,y:30})
  state.hook = undefined
  await run('screenshot')
  await run('type_text',{text:path})
  await run('screenshot')
  state.hook = () => { state.window = {...chat, focusedSearch:false} }
  await run('keypress',{keys:['enter']})
  state.hook = undefined
  await run('screenshot')
  const send = {x:50,y:30,attachmentConfirmation:{recipient:'文件传输助手',fileName:'report.csv',bytes:3}}
  await run('click',send)
  await run('screenshot')
  await assert.rejects(run('click',send),{code:COMPUTER_ERROR.NOT_DISPATCHED})
  assert.equal(state.calls.filter(c=>c.name.endsWith('_click')).length,2)
})

for (const reason of [COMPUTER_ERROR.ENGINE_ERROR, COMPUTER_ERROR.EFFECT_UNCONFIRMED, COMPUTER_ERROR.NOT_DISPATCHED])
test('macOS refreshes the authorized frame after keyboard failure ' + reason, async t => {
  const {call,state} = await fixture(t)
  state.platform = 'darwin'
  state.image = {x:20,y:10,width:200,height:100}
  await call('screenshot')
  state.hook = name => {
    if (name.endsWith('keypress')) {
      state.color = 128
      throw new ComputerError(reason)
    }
  }
  let fresh
  await assert.rejects(call('keypress',{keys:['down']},{
    vision:true, desktopRecoveryFrame: image => { fresh = image; return true }
  }),{code:reason})
  assert.equal(fresh?.width,90)
  assert.equal(state.writes,1)
  await call('click',{x:10,y:5,coordinateSpace:'image'})
  assert.equal(state.calls.filter(c=>c.name.endsWith('click')).length,1)
  assert.equal(state.calls.filter(c=>c.name.endsWith('screenshot')).length,2)
})

for (const reason of ['protected','restricted','text-only','moved']) test('macOS recovery stays closed when '+reason,async t=>{
  const {call,state} = await fixture(t)
  state.platform = 'darwin'
  state.image = {x:20,y:10,width:200,height:100}
  await call('screenshot')
  state.hook = name => {
    if (!name.endsWith('keypress')) return
    if (reason==='protected') state.protected=true
    if (reason==='moved') state.window={...state.window,title:'changed'}
    throw new ComputerError(COMPUTER_ERROR.ENGINE_ERROR)
  }
  let captured = false
  await assert.rejects(call('keypress',{keys:['down']},{
    vision:reason!=='text-only', allowedToolNames:reason==='restricted'?['computer_keypress']:undefined,
    desktopRecoveryFrame:()=>{captured=true;return true}
  }),{code:COMPUTER_ERROR.ENGINE_ERROR})
  assert.equal(captured,false)
  assert.equal(state.calls.length,2)
})

test('macOS observe identifies the AX main window among hidden untitled siblings, then rechecks an uncertain activation', async t => {
  const {state,call} = await fixture(t)
  state.platform = 'darwin'
  const main = {...state.window,title:'微信',app:'WeChat',foreground:false,mainWindow:true,onScreen:false}
  const extra = {...main,hwnd:'8',mainWindow:false,title:''}
  state.windows=[extra,main]
  state.inspect=expected=>state.windows.find(w=>w.hwnd===expected.hwnd)
  state.hook=name=>{
    if(name==='BudingxActivate'){
      state.windows=[extra,{...main,onScreen:true,foreground:true,windowRole:'window'}]
      throw new ComputerError(COMPUTER_ERROR.ENGINE_ERROR)
    }
  }
  await call('Computer',{action:'observe',app:'WeChat'})
  assert.deepEqual(state.calls.map(c=>c.name),['BudingxActivate',prefix+'snapshot'])
  assert.ok(state.calls.every(c=>c.args._budingx_target.hwnd==='7'))
})
test('macOS one fresh inventory permits one exact off-Space activation recovery', async t => {
  const { state, call } = await fixture(t)
  state.platform = 'darwin'
  Object.assign(state.window, { foreground: false, onScreen: false, preferredWindow: true })
  state.checkContent = () => {
    if (!state.window.foreground)
      throw new ComputerError(COMPUTER_ERROR.OPEN_MANUALLY, undefined, 'window_check_unavailable')
    return false
  }
  let attempts = 0
  state.hook = name => {
    if (name === 'BudingxActivate' && ++attempts === 2)
      Object.assign(state.window, { foreground: true, onScreen: true })
  }
  await assert.rejects(call('Computer', { action: 'observe' }), /list_windows/)
  await assert.rejects(call('activate_window'), /list_windows/)
  assert.equal(attempts, 1)
  assert.match(await call('Computer', { action: 'status' }), /onScreen=false.*list_windows/)
  await call('Computer', { action: 'list_windows' })
  await call('Computer', { action: 'observe', window: '7' })
  assert.equal(attempts, 2)
  assert.equal(state.calls.at(-1).name, prefix + 'snapshot')
})

test('macOS activation recovery is bounded across aliases and reports a private-safe stage', async t => {
  const { state, call } = await fixture(t)
  state.platform = 'darwin'
  Object.assign(state.window, { foreground: false, onScreen: false, preferredWindow: true })
  const evidence = {}
  const ctx = { desktopEvidence: value => Object.assign(evidence, engineMetadata(value)) }
  state.hook = () => {
    const error = new ComputerError(COMPUTER_ERROR.FOCUS_CHANGED)
    error.engineReceipt = { activationPhase: 'space', spaceState: 'unavailable', title: 'PRIVATE' }
    throw error
  }
  await assert.rejects(call('Computer', { action: 'activate' }, ctx), /space.*list_windows/)
  await call('Computer', { action: 'windows' })
  await assert.rejects(call('activate_window', {}, ctx), /恢复已用完/)
  await call('Computer', { action: 'list_windows' })
  await assert.rejects(call('Computer', { action: 'observe', window: '7' }, ctx), /恢复已用完/)
  assert.equal(state.calls.length, 2)
  assert.deepEqual(evidence, { activationPhase: 'space', spaceState: 'unavailable' })
})

test('macOS failed activation does not repeat across tool aliases, manual focus restores observation',async t=>{
  const {state,call} = await fixture(t)
  state.platform='darwin'
  state.window={...state.window,foreground:false}
  state.hook=name=>{ if(name==='BudingxActivate') throw new ComputerError(COMPUTER_ERROR.ENGINE_ERROR) }
  await assert.rejects(call('Computer',{action:'activate'}),{code:COMPUTER_ERROR.FOCUS_CHANGED})
  await assert.rejects(call('activate_window'),{code:COMPUTER_ERROR.FOCUS_CHANGED})
  assert.equal(state.calls.length,1)
  state.window={...state.window,foreground:true}
  await call('Computer',{action:'observe'})
  assert.deepEqual(state.calls.map(c=>c.name),['BudingxActivate',prefix+'snapshot'])
})
test('macOS observe keeps a choice between named windows or different processes',async t=>{
  const {state,call}=await fixture(t)
  state.platform='darwin'
  const main={...state.window,foreground:false,mainWindow:true}
  for(const sibling of [{...main,hwnd:'8',title:'second',mainWindow:false},{...main,hwnd:'8',pid:90,title:'',mainWindow:false}]){
    state.windows=[main,sibling]
    assert.equal(JSON.parse(await call('Computer',{action:'observe',app:'fixture'})).selectionRequired,true)
  }
  assert.equal(state.calls.length,0)
})

test('macOS reselect after activating the same window keeps the current verified image, not cached background metadata', async t=>{
  const {call,state} = await fixture(t)
  state.platform='darwin'
  state.window={...state.window,foreground:false}
  await call('Computer',{action:'list_windows'})
  await call('Computer',{action:'select',window:'7'})
  state.window={...state.window,foreground:true,windowRole:'window',filePicker:false}
  state.image={x:20,y:10,width:200,height:100}
  await call('screenshot')
  await call('Computer',{action:'select',window:'7'})
  await call('click',{x:12,y:12,coordinateSpace:'image'})
  assert.equal(state.calls.filter(c=>c.name.endsWith('_click')).length,1)
})

test('generic snapshots discard legacy private labels without applying chat policy',async t=>{
  const {call,state}=await fixture(t)
  state.platform='darwin'
  state.window={...state.window,app:'WeChat',windowRole:'window'}
  const row=(text,x=70)=>({text,center:{x,y:40},confidence:0.93})
  state.result={ok:true,elements:[],_visibleLabels:[row('联系人甲'),row('无关消息'),row('联系人甲',4000)]}
  const response=JSON.parse(await call('snapshot',{}, {userRequest:'把文档通过微信发给联系人甲'}))
  assert.equal(response.visibleMatches,undefined)
  assert.equal(response._visibleLabels,undefined)
  assert.ok(!JSON.stringify(response).includes('无关消息'))
  assert.equal(state.calls.length,1)
  state.result._visibleLabels.push(row('联系人甲',150))
  const ambiguous=JSON.parse(await call('snapshot',{}, {userRequest:'发给联系人甲'}))
  assert.deepEqual(ambiguous,response)
  const outside=JSON.parse(await call('snapshot',{}, {userRequest:'查看窗口'}))
  assert.equal(outside.visibleMatches,undefined)
  assert.equal(outside._visibleLabels,undefined)
})

async function chatFixture(t, mode = 'normal') {
  const {call,state} = await fixture(t,{},publicPrefix)
  state.platform='darwin'
  Object.assign(state.window,{app:'WeChat',windowRole:'window',bounds:{left:-100,top:100,width:1000,height:740}})
  const row=(text,x,y)=>({text,confidence:0.96,bounds:{x:x-100,y:y+100,width:40,height:20},center:{x:x-80,y:y+110}})
  let reads=0, clicks=0
  state.hook=name=>{
    if(name.endsWith('_click')) { clicks++; state.result={ok:true}; return }
    if(!name.endsWith('_ocr')) return
    reads++
    const selected=mode==='already'||(clicks>0&&mode!=='unchanged')
    const lines=[row('搜索',107,20),row(selected?'联系人甲':'公众号',360,20),
      row('联系人甲',570,190),row('其他人',134,170),row('联系人甲',134,198)]
    if(mode!=='body') lines.push(row('联系人甲',134,mode==='moved'&&reads>1?105:78),row('你好',134,106),row('13:47',296,78))
    if(mode==='duplicate') lines.push(row('联系人甲',134,300),row('消息',134,330),row('14:00',296,300))
    state.result={ok:true,complete:mode!=='partial',source:'ocr',lines,
      windowObservation:{hwnd:state.window.hwnd,processId:state.window.pid}}
  }
  return {call, state, calls:state.calls,clicks:()=>clicks, open:async (contact='联系人甲')=>JSON.parse(await call('Computer',
    {action:'open_conversation',contact},{userRequest:'请在微信中打开联系人甲的会话'}))}
}

test('macOS opens the named visible conversation once and verifies the chat header, ignoring previews and messages',async t=>{
  const {open,clicks,calls}=await chatFixture(t)
  assert.equal((await open()).verified,true)
  assert.equal((await open()).verified,true)
  assert.equal(clicks(),1)
  const click=calls.find(c=>c.name.endsWith('_click'))
  assert.deepEqual([click.args.x,click.args.y],[54,188])
  assert.ok(calls.every(c=>/_(ocr|click)$/.test(c.name)))
})

for (const mode of ['already','body','duplicate','moved','partial','unchanged']) {
  test('macOS conversation selection verifies without guessing: '+mode,async t=>{
    const {open,clicks}=await chatFixture(t,mode)
    const result=await open()
    assert.equal(result.verified,mode==='already')
    assert.equal(clicks(),mode==='unchanged'?1:0)
    assert.ok(!JSON.stringify(result).includes('你好'))
    if (mode==='unchanged') {
      assert.equal((await open()).verified,false)
      assert.equal(clicks(),1)
    }
  })
}
test('macOS does not open a chat named only by page content',async t=>{
  const {open,calls}=await chatFixture(t)
  await assert.rejects(open('其他人'))
  assert.equal(calls.length,0)
})

test('a failed header check prevents shortcut replay after another observation', async t=>{
  const {call,open,clicks}=await chatFixture(t,'unchanged')
  assert.equal((await open()).state,'unconfirmed')
  await call('snapshot')
  assert.equal((await open()).state,'unconfirmed')
  assert.equal(clicks(),1)
})
test('a shortened recipient or restricted tool scope cannot switch conversations', async t=>{
  const {call,calls}=await chatFixture(t)
  const input={action:'open_conversation',contact:'联系人甲'}
  await assert.rejects(call('Computer',input,{userRequest:'发给联系人甲乙'}))
  await assert.rejects(call('Computer',input,{userRequest:'发给联系人甲',allowedToolNames:['Computer']}))
  assert.equal(calls.length,0)
})

test('unavailable OCR does not dispatch and permits a fresh guarded selection',async t=>{
  const {call,state,open,clicks}=await chatFixture(t,'partial')
  const result=await open()
  assert.equal(result.state,'unavailable')
  await call('snapshot')
  assert.equal(clicks(),0)
  assert.equal(state.writes,0)
  assert.equal(result.reason,'ocr_incomplete')
  const hook=state.hook
  state.hook=name=>{
    hook(name)
    if(name.endsWith('_ocr')) state.result.complete=true
  }
  assert.equal((await open()).verified,true)
  assert.equal(clicks(),1)
})

test('transient missing header requires two fresh matching rows before click',async t=>{
  const {state,open,clicks}=await chatFixture(t)
  const hook=state.hook
  let reads=0
  state.hook=name=>{
    hook(name)
    if(name.endsWith('_ocr') && ++reads===1) state.result.lines.splice(1,1)
    if(name.endsWith('_click')) assert.equal(reads,3)
  }
  assert.equal((await open()).verified,true)
  assert.equal(clicks(),1)
})

test('macOS hit refusal reports no dispatch, partial double click remains unknown', async t => {
  const {call,state}=await fixture(t)
  state.platform='darwin'
  for (const [error,status] of [
    [new ComputerError(COMPUTER_ERROR.POINT_COVERED,undefined,'hit_window'),'not_dispatched'],
    [new ComputerError(COMPUTER_ERROR.EFFECT_UNCONFIRMED),'unknown']
  ]) {
    state.hook=undefined
    await call('snapshot')
    const receipts=[]
    state.hook=()=>{throw error}
    await assert.rejects(call('click',{x:60,y:30},{desktopReceipt:r=>receipts.push(r.status)}),{code:error.code})
    assert.deepEqual(receipts,[status])
  }
  assert.equal(state.calls.filter(c=>c.name.endsWith('_click')).length,2)
})

test('invalid conversation requests explain the correction without dispatch',async t=>{
  const {call,open,clicks}=await chatFixture(t)
  const ctx={userRequest:'请在微信中打开联系人甲的会话'}
  for(const [args,reason] of [
    [{},'missing_contact'],[{contact:123},'invalid_contact'],[{contact:'甲'.repeat(41)},'contact_too_long'],
    [{contact:'联系人甲',app:'微信'},'conversation_fields'],[{contact:'联系人'},'contact_not_named']
  ]) {
    await assert.rejects(call('Computer',{action:'open_conversation',...args},ctx),error=>{
      assert.equal(failureMetadata(error,error.code).reason,reason)
      assert.match(error.message,/"action":"open_conversation","contact":/)
      assert.doesNotMatch(error.publicReason,/联系人甲/)
      return true
    })
  }
  await call('snapshot')
  await call('keypress',{keys:['down']})
  assert.equal(clicks(),0)
  assert.equal((await open()).verified,true)
  assert.equal(clicks(),1)
  await call('snapshot')
  await call('keypress',{keys:['down']})
})

test('unknown WeChat sheet action stops cross-tool replay until the main window is observed',async t=>{
  const {state,call}=await fixture(t)
  state.platform='darwin'
  Object.assign(state.window,{app:'WeChat',windowRole:'sheet',filePicker:false})
  await call('snapshot')
  state.hook=()=>{throw new ComputerError(COMPUTER_ERROR.EFFECT_UNCONFIRMED)}
  await assert.rejects(call('keypress',{keys:['down']}),{code:COMPUTER_ERROR.EFFECT_UNCONFIRMED,diagnosticReason:'sheet_unconfirmed'})
  state.hook=undefined
  await call('snapshot')
  const before=state.calls.length
  for(const [action,args] of [['click',{x:60,y:30}],['keypress',{keys:['enter']}],['drag',{}],['scroll',{}],['double_click',{x:60,y:30}]])
    await assert.rejects(call(action,args),{diagnosticReason:'sheet_unconfirmed'})
  assert.equal(state.calls.length,before)
  state.window={...state.window,windowRole:'window',mainWindow:true}
  await call('snapshot')
  await call('keypress',{keys:['down']})
})

test('unconfirmed WeChat sheet receipt keeps observation available but pauses input',async t=>{
  const {state,call}=await fixture(t)
  state.platform='darwin'
  Object.assign(state.window,{app:'微信',windowRole:'sheet',filePicker:false})
  await call('snapshot')
  state.result={ok:true,verification:'unconfirmed'}
  const receipt=JSON.parse(await call('click',{x:60,y:30}))
  assert.match(receipt.status,/弹窗/)
  state.result=undefined
  await call('snapshot')
  await assert.rejects(call('keypress',{keys:['enter']}),{diagnosticReason:'sheet_unconfirmed'})
})

for (const [app,filePicker] of [['微信',true],['Other App',false]]) {
  test('macOS sheet after observe without reselect prevents replay: '+app,async t=>{
    const {state,call}=await fixture(t)
    state.platform='darwin'
    Object.assign(state.window,{app,windowRole:'window',mainWindow:true,filePicker:false})
    await call('snapshot')
    state.window={...state.window,windowRole:'sheet',mainWindow:false,filePicker}
    const observed=JSON.parse(await call('Computer',{action:'observe'},{vision:false}))
    state.hook=name=>{if(name.endsWith('_click')) throw new ComputerError(COMPUTER_ERROR.EFFECT_UNCONFIRMED)}
    await assert.rejects(call('click',{x:60,y:30}),{code:COMPUTER_ERROR.EFFECT_UNCONFIRMED,diagnosticReason:'sheet_unconfirmed'})
    const refreshed=JSON.parse(await call('snapshot'))
    await assert.rejects(call('click',{x:60,y:30}),{code:COMPUTER_ERROR.NOT_DISPATCHED,diagnosticReason:'sheet_unconfirmed'})
    assert.equal(state.calls.filter(c=>c.name.endsWith('_click')).length,1)
    assert.match(observed.hint,/computer_invoke/)
    assert.match(refreshed.hint,/停止输入/)
    state.hook=undefined
    state.window={...state.window,windowRole:'window',mainWindow:true,filePicker:false}
    await call('snapshot')
    await call('click',{x:60,y:30})
  })
}

test('explicit pre-dispatch sheet rejection allows a corrected action after observation',async t=>{
  const {state,call}=await fixture(t)
  state.platform='darwin'
  Object.assign(state.window,{windowRole:'sheet',filePicker:true})
  await call('snapshot')
  state.hook=()=>{throw new ComputerError(COMPUTER_ERROR.POINT_COVERED,undefined,'hit_sheet')}
  await assert.rejects(call('click',{x:60,y:30}),{diagnosticReason:'hit_sheet'})
  state.hook=undefined
  await call('snapshot')
  await call('keypress',{keys:['escape']})
})

test('automatic fresh frame on a macOS file sheet does not authorize a second input',async t=>{
  const {state,call}=await fixture(t)
  state.platform='darwin'
  state.image={x:20,y:10,width:200,height:100}
  Object.assign(state.window,{windowRole:'sheet',filePicker:true,mainWindow:false})
  await call('screenshot')
  state.hook=name=>{if(name.endsWith('_click')) throw new ComputerError(COMPUTER_ERROR.EFFECT_UNCONFIRMED)}
  let fresh=false
  await assert.rejects(call('click',{x:60,y:30},{vision:true,desktopRecoveryFrame:()=>{fresh=true;return true}}),
    {diagnosticReason:'sheet_unconfirmed'})
  assert.equal(fresh,true)
  await assert.rejects(call('keypress',{keys:['enter']}),{diagnosticReason:'sheet_unconfirmed'})
  assert.equal(state.writes,0)
})

test('missing search label: verify the open header or open a stable row without guessing',async t=>{
  for (const mode of ['already','normal','duplicate','body']) await t.test(mode,async t=>{
    const {state,open,clicks}=await chatFixture(t,mode)
    const hook=state.hook
    state.hook=name=>{
      hook(name)
      if(name.endsWith('_ocr')) state.result.lines.shift()
    }
    const result=await open()
    assert.equal(result.verified,mode==='already'||mode==='normal')
    assert.equal(clicks(),mode==='normal'?1:0)
    if(mode==='duplicate') assert.equal(result.state,'ambiguous')
  })
})

test('AX fallback uses a complete current window and never treats body text as a heading',async t=>{
  const {state,open,clicks}=await chatFixture(t)
  let role='AXStaticText', truncated=false
  state.hook=name=>{
    const observation={hwnd:state.window.hwnd,processId:state.window.pid}
    if(name.endsWith('_ocr')) state.result={source:'ocr',complete:true,lines:[],windowObservation:observation}
    if(name.endsWith('_accessibility_tree')) state.result={truncated,windowObservation:observation,
      elements:[{role,label:'联系人甲',bounds:{x:260,y:120,width:80,height:20}}]}
  }
  assert.equal((await open()).verified,false)
  role='AXHeading'
  truncated=true
  assert.equal((await open()).verified,false)
  truncated=false
  assert.equal((await open()).verified,true)
  assert.equal(clicks(),0)
})

test('attachment verification still gates submission after a failed optional lookup',async t=>{
  const {call,open}=await chatFixture(t,'partial')
  await open()
  await call('snapshot')
  await call('scroll',{x:54,y:188,deltaY:80})
  await call('snapshot')
  await call('keypress',{keys:['cmd','f']})
  await call('snapshot')
  const denied={verifyAttachment:async()=>{throw Error('missing recipient')}}
  for(const args of [{keys:['enter']},{keys:['cmd','f'],thenKeys:[['enter']]}])
    await assert.rejects(call('keypress',args,denied),{code:COMPUTER_ERROR.NOT_DISPATCHED})
  await assert.rejects(call('type_text',{text:'x'},denied),{code:COMPUTER_ERROR.NOT_DISPATCHED})
})

test('desktop allows 120 steps and rejects step 121 before dispatch', async t => {
  const { call, state } = await fixture(t)
  for (let i = 0; i < 120; i++) await call('snapshot')
  await assert.rejects(call('snapshot'), { code: 'BUDINGX_COMPUTER_012', message: /120/ })
  assert.equal(state.calls.length, 120)
})

test('question waiting pauses only this turn and resumes the remaining desktop budget',async t=>{
  const stops=[]
  const {host,call}=await fixture(t,{onStop:(_,reason)=>stops.push(reason)})
  await host.prepare()
  t.mock.timers.enable({apis:['setTimeout']})
  let now=0
  t.mock.method(performance,'now',()=>now)
  const tick=ms=>{now+=ms;t.mock.timers.tick(ms)}
  await call('snapshot')
  tick(800000)
  host.questionWaiting('s','t',true)
  tick(200000)
  host.questionWaiting('s','other',false)
  tick(400000)
  assert.deepEqual(stops,[])
  host.questionWaiting('s','t',false)
  await assert.rejects(call('click',{x:60,y:30}),{code:COMPUTER_ERROR.STALE_ELEMENT})
  tick(99999)
  assert.deepEqual(stops,[])
  tick(1)
  assert.deepEqual(stops,['watchdog'])
  t.mock.timers.reset()
})

test('read-only conversation verification does not demand or dispatch clicks',async t=>{
  const {call,clicks}=await chatFixture(t,'already')
  const result=JSON.parse(await call('Computer',{action:'open_conversation',contact:'联系人甲'},
    {userRequest:'给联系人甲发送文档',allowedToolNames:['Computer','computer_ocr']}))
  assert.equal(result.verified,true)
  assert.equal(clicks(),0)
})

test('unstable header without search label cannot authorize a send',async t=>{
  const {state,open,call,clicks}=await chatFixture(t,'already')
  const hook=state.hook
  let reads=0
  state.hook=name=>{
    hook(name)
    if(name.endsWith('_ocr')){
      state.result.lines.shift()
      if(++reads===2) state.result.lines[0].text='其他人'
    }
  }
  assert.equal((await open()).verified,false)
  assert.equal(clicks(),0)
  await call('snapshot')
  assert.equal(state.writes,0)
})

test('AX-only stable row and header work when OCR is unavailable',async t=>{
  const {state,open}=await chatFixture(t)
  let clicks=0
  state.hook=name=>{
    if(name.endsWith('_ocr')) throw new ComputerError(COMPUTER_ERROR.ENGINE_ERROR,undefined,'ocr_unavailable')
    if(name.endsWith('_click')) {clicks++;state.result={ok:true};return}
    if(name.endsWith('_accessibility_tree')) state.result={truncated:false,
      windowObservation:{hwnd:state.window.hwnd,processId:state.window.pid},
      elements:[{role:'AXHeading',label:clicks?'联系人甲':'其他人',bounds:{x:260,y:120,width:80,height:20}},
        {role:'AXRow',label:'联系人甲',bounds:{x:34,y:178,width:100,height:40}}]}
  }
  assert.equal((await open()).verified,true)
  assert.equal(clicks,1)
})

test('stop while awaiting an answer cannot rearm a closed desktop task',async t=>{
  const {host,call}=await fixture(t)
  await call('snapshot')
  host.questionWaiting('s','t',true)
  await assert.rejects(call('snapshot'),{code:COMPUTER_ERROR.BUSY})
  await call('Computer',{action:'stop'})
  host.questionWaiting('s','t',false)
  await assert.rejects(call('snapshot'),{code:COMPUTER_ERROR.STOPPED})
})

test('generic text input is independent of a failed shortcut and bound to current search focus',async t=>{
  const {call,state,open}=await chatFixture(t,'partial')
  await open()
  await call('snapshot')
  await call('type_text',{text:'联系人甲'})
  state.window={...state.window,focusedSearch:true}
  await call('snapshot')
  await call('type_text',{text:'搜索条件'})
  assert.equal(state.writes,2)
  assert.equal(state.calls.at(-1).args._budingx_target.focusedSearch,true)
})

test('optional conversation lookup does not change generic desktop permissions',async t=>{
  const {call,state,open}=await chatFixture(t,'partial')
  await assert.rejects(open('其他人'),{code:COMPUTER_ERROR.INVALID_INPUT})
  await call('snapshot')
  await call('click',{x:54,y:188})
  await open()
  state.hook=undefined
  state.result={ok:true}
  for(const [action,args] of [['focus',{elementId:'test'}],['invoke',{elementId:'test'}],
    ['type_text',{text:'search'}],['keypress',{keys:['down']}]]){
    await call('snapshot')
    await call(action,args)
  }
  await call('snapshot')
  await assert.rejects(call('click',{x:54,y:188},{verifyAttachment:async()=>{throw Error('missing proof')}}),
    {code:COMPUTER_ERROR.NOT_DISPATCHED})
})

test('macOS prepare_attachment resolves only a unique desktop stem and a named destination', async t => {
  const { createAttachmentGuard } = await import('../../tui/dist/browser/desktop-download.js')
  const { home, state, call } = await fixture(t, {}, publicPrefix)
  const directory = join(home, 'Desktop')
  await mkdir(directory)
  await writeFile(join(directory, 'test001.txt'), 'hello')
  state.platform = 'darwin'
  Object.assign(state.window, { app: 'WeChat', title: '菜菜', windowRole: 'window' })
  const guard = createAttachmentGuard(false, home)
  const ctx = { userRequest: '将test001的文件发给微信里的菜菜', prepareAttachment: guard.prepareLocal }
  const prepare = (args, userRequest = ctx.userRequest) =>
    call('Computer', { action: 'prepare_attachment', ...args }, { ...ctx, userRequest })
  await call('snapshot')
  const args = { contact: '菜菜', fileName: 'test001.txt' }
  await assert.rejects(prepare({ fileName: args.fileName }), { code: COMPUTER_ERROR.INVALID_INPUT, message: /缺少.*contact/ })
  await assert.rejects(prepare({ contact: args.contact }), { code: COMPUTER_ERROR.INVALID_INPUT, message: /缺少.*fileName/ })
  for (const request of ['不要将test001的文件发给微信里的菜菜','将test001.pdf发给微信里的菜菜',
    '将test001的文件发给微信里的菜菜酱','将下载目录里的test001发给微信里的菜菜'])
    await assert.rejects(prepare(args, request))
  await writeFile(join(directory, 'test001.pdf'), 'other')
  await assert.rejects(prepare(args), /多个|不唯一/)
  await rm(join(directory, 'test001.pdf'))
  assert.equal(JSON.parse(await prepare(args)).fileName, 'test001.txt')
})

async function desktopTransfer(t, recipient) {
  const { createAttachmentGuard } = await import('../../tui/dist/browser/desktop-download.js')
  const { home, state, call } = await fixture(t, {}, publicPrefix)
  const directory = join(home, 'Desktop')
  await mkdir(directory)
  const path = join(directory, 'sample.txt')
  await writeFile(path, 'hello')
  state.platform = 'darwin'
  state.image = { x: 20, y: 10, width: 200, height: 100 }
  const main = { ...state.window, windowRole: 'window', filePicker: false, onScreen: true,
    app: recipient ? 'WeChat' : 'Editor', title: recipient ?? 'Project' }
  state.window = main
  const picker = { ...main, windowRole: 'sheet', filePicker: true, title: 'Open' }
  const guard = createAttachmentGuard(false, home)
  const ctx = {
    userRequest: recipient ? '将sample的文件发给微信里的' + recipient : '在 Editor 中打开桌面的 sample.txt',
    prepareAttachment: guard.prepareLocal, verifyAttachment: guard.verify, observeAttachment: guard.observe,
    attachmentNotDispatched: guard.notDispatched, attachmentSelected: guard.selectionCompleted,
    attachmentDiagnostics: guard.diagnostics, vision: true
  }
  const run = (name, args = {}) => call(name, args, ctx)
  const computer = (action, args = {}) => run('Computer', { action, ...args })
  const prepare = () => recipient
    ? computer('prepare_attachment', { contact: recipient, fileName: 'sample.txt' })
    : computer('resolve_file', { fileName: 'sample.txt' })
  await run('screenshot')
  return { main, picker, state, ctx, guard, run, computer, prepare, path, home }
}

test('22:11: the short instruction binds the same recipient and unique file from either entry', async t => {
  const { ctx, computer, home, guard, state, picker, run } = await desktopTransfer(t, '菜菜')
  ctx.userRequest = '将test001文件发给微信菜菜'
  const fileName = 'test001.txt'
  await writeFile(join(home, 'Desktop', fileName), 'hello')
  await writeFile(join(home, 'Desktop', 'test001.pdf'), 'other')
  await assert.rejects(computer('prepare_attachment', { fileName, contact: '菜菜' }), /多个/)
  await rm(join(home, 'Desktop', 'test001.pdf'))
  const receipt = JSON.parse(await computer('resolve_file', { fileName: 'test001' }))
  assert.equal(receipt.recipientVerified, true)
  assert.equal(receipt.fileName, fileName)
  const prepared = JSON.parse(await computer('prepare_attachment', { fileName, contact: '菜菜' }))
  assert.equal(prepared.sha256, receipt.sha256)
  state.window = picker
  await run('screenshot')
  state.result = { ok: true, action: 'select_attachment', fileSelected: true, verification: 'sent' }
  await computer('file_dialog_select')
  assert.equal(guard.diagnostics().fileSelectionState, 'selected')
  assert.equal(state.calls.filter(c => c.name === 'BudingxSelectAttachment').length, 1)
})

test('22:11: a premature picker can be dismissed without granting permission to select or send', async t => {
  const { ctx, state, main, picker, run, computer, guard } = await desktopTransfer(t, '菜菜')
  ctx.userRequest = '将sample文件发给微信菜菜'
  state.window = picker
  await run('screenshot')
  await assert.rejects(computer('file_dialog_select'), /computer_keypress.*escape/)
  const recovery = JSON.parse(await computer('resolve_file', { fileName: 'sample' }))
  assert.equal(recovery.nextAction, 'computer_keypress')
  assert.equal(guard.diagnostics().attachmentFileReady, false)
  state.hook = name => { if (name === 'computer_keypress') state.window = main }
  await run('keypress', { keys: ['escape'] })
  await run('screenshot')
  assert.equal(JSON.parse(await computer('resolve_file', { fileName: 'sample' })).recipientVerified, true)
  assert.equal(state.calls.filter(c => c.name === 'BudingxSelectAttachment').length, 0)
})

for (const [round, request, fileName] of [
  ['21:11', '将sample的文件发给微信里的菜菜', 'sample.txt'],
  ['22:11', '将test001文件发给微信菜菜', 'test001.txt']
]) test('desktop transfer: CLI preserves the entry instruction and completes the retry sequence ' + round, async t => {
  const { createAttachmentGuard } = await import('../../tui/dist/browser/desktop-download.js')
  const { host, state, home } = await fixture(t, { nativeCatalog: { platformLabel: 'macOS', tools: [] } }, publicPrefix)
  await mkdir(join(home, 'Desktop'))
  await writeFile(join(home, 'Desktop', fileName), 'hello')
  state.platform = 'darwin'
  state.image = { x: 20, y: 10, width: 200, height: 100 }
  const chat = { ...state.window, app: 'WeChat', title: '菜菜', windowRole: 'window', filePicker: false, onScreen: true }
  state.window = chat
  let opened = false
  state.hook = name => {
    state.result = undefined
    if (name === 'computer_click' && !opened) {
      state.window = { ...chat, title: 'Open', windowRole: 'sheet', filePicker: true }
      opened = true
    }
    if (name === 'BudingxSelectAttachment') {
      state.window = chat
      state.result = { ok: true, fileSelected: true, action: 'select_attachment', verification: 'sent' }
    }
  }
  const prepare = ['Computer', { action: 'prepare_attachment', fileName, contact: '菜菜' }]
  const screenshot = ['computer_screenshot', {}]
  const steps = [screenshot, prepare, ['Computer', { action: 'select_attachment' }], screenshot,
    prepare, prepare, prepare, ['computer_click', { x: 60, y: 30 }], screenshot,
    ['Computer', { action: 'file_dialog_select' }], screenshot,
    ['computer_click', { x: 70, y: 40, attachmentConfirmation: { recipient: '菜菜', fileName, bytes: 5 } }],
    screenshot]
  const requests = []
  const provider = createOpenAiProvider({ baseUrl: 'http://localhost', fetchImpl: async (_, init) => {
    const step = steps[requests.length]
    requests.push(JSON.parse(init.body))
    const delta = step ? { tool_calls: [{ id: 'transfer-' + requests.length, index: 0,
      function: { name: step[0], arguments: JSON.stringify(step[1]) } }] } : { content: 'done' }
    const frames = [{ delta }, { finish_reason: step ? 'tool_calls' : 'stop' }]
    return new Response(frames.map(choice => 'data: ' + JSON.stringify({ choices: [choice] }) + '\n\n').join('') +
      'data: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } })
  } })
  const guard = createAttachmentGuard(false, home)
  const session = new Session({
    tools: host.tools, provider, createAttachmentGuard: () => guard,
    resolveComputerCapability: () => ({ platform: 'macOS', enabled: true, supported: true }),
    permissionPolicy: { getMode: () => 'full_access', decide: () => ({ action: 'allow' }) },
    approval: { request: async () => ({ outcome: 'deny', via: 'policy' }) },
    resolveSnapshot: () => ({ model: 'fixture', modelId: 'fixture', baseUrlHost: 'fixture', capabilities: { tools: true, vision: true } })
  })
  t.after(() => session.dispose())
  const outcome = await new Promise(resolve => {
    session.on(event => { if (event.type === 'turn_finalized') resolve(event) })
    session.submit(request)
  })
  assert.equal(outcome.outcome, 'completed', JSON.stringify({ error: outcome.error, state: guard.diagnostics(),
    calls: state.calls.map(call => call.name) }))
  assert.match(JSON.stringify(requests[3].messages.filter(m => m.role === 'tool')), /computer_click/)
  assert.equal(guard.diagnostics().attachmentStage, 'send_recheck')
  assert.equal(state.calls.filter(c => c.name === 'computer_click').length, 2)
  assert.equal(state.calls.filter(c => c.name === 'BudingxSelectAttachment').length, 1)
})

test('desktop transfer: 21:11 repeated preparation leads to an explicit entry click and one selection', async t => {
  const { main, picker, state, guard, run, computer, prepare } = await desktopTransfer(t, '菜菜')
  const first = JSON.parse(await prepare())
  assert.equal(first.picker.open, false)
  assert.match(first.status, /computer_click/)
  assert.match(first.sha256, /^[a-f0-9]{64}$/)
  const early = JSON.parse(await computer('select_attachment'))
  assert.equal(early.nextAction, 'computer_click')
  assert.doesNotMatch(early.status, /准备附件|prepare_attachment|旧观察/)
  assert.equal(state.calls.filter(c => c.name === 'BudingxSelectAttachment').length, 0)
  const observed = JSON.parse(await computer('observe'))
  assert.equal(observed.picker.open, false)
  assert.match(observed.attachmentHint, /computer_click/)
  for (let i = 0; i < 3; i++) assert.equal(JSON.parse(await prepare()).sha256, first.sha256)
  assert.match(await computer('status'), /open_entry/)
  state.hook = name => {
    if (name === 'computer_click') state.window = picker
    if (name === 'BudingxSelectAttachment') {
      state.result = { ok: true, action: 'select_attachment', fileSelected: true, verification: 'sent' }
      state.window = main
    }
  }
  await run('click', { x: 60, y: 30 })
  const view = JSON.parse((await run('screenshot')).text)
  assert.equal(view.picker.open, true)
  const selected = JSON.parse(await computer('file_dialog_select'))
  assert.equal(selected.selectedName, 'sample.txt')
  assert.equal(selected.bytes, 5)
  assert.equal(guard.diagnostics().fileSelectionState, 'selected')
  state.result = undefined
  await run('screenshot')
  await assert.rejects(computer('select_attachment'))
  assert.equal(state.calls.filter(c => c.name === 'BudingxSelectAttachment').length, 1)
})

test('desktop transfer: generic file selection binds source and refuses changed files and unknown replay', async t => {
  const { state, run, guard, picker, prepare, computer, path } = await desktopTransfer(t)
  await assert.rejects(computer('resolve_file', { fileName: '../sample.txt' }))
  await assert.rejects(computer('resolve_file', { fileName: 'other.txt' }))
  const first = JSON.parse(await prepare())
  assert.equal(first.sha256, JSON.parse(await prepare()).sha256)
  await assert.rejects(computer('file_dialog_select', { path }))
  state.window = picker
  await run('screenshot')
  await writeFile(path, 'other')
  await assert.rejects(computer('file_dialog_select'), /变化/)
  assert.equal(guard.diagnostics().fileResolveState, 'changed')
  await writeFile(path, 'hello')
  await run('screenshot')
  state.hook = name => {
    if (name === 'BudingxSelectAttachment') throw new ComputerError(COMPUTER_ERROR.EFFECT_UNCONFIRMED)
  }
  await assert.rejects(computer('file_dialog_select'), { code: COMPUTER_ERROR.EFFECT_UNCONFIRMED })
  await run('screenshot')
  await assert.rejects(computer('file_dialog_select'))
  assert.equal(guard.diagnostics().fileSelectionState, 'unconfirmed')
  assert.equal(state.calls.filter(c => c.name === 'BudingxSelectAttachment').length, 1)
})

test('desktop transfer: unique AX entry, picker ownership and mismatched receipt', async t => {
  const { state, run, guard, computer, prepare, picker } = await desktopTransfer(t)
  await prepare()
  state.result = { ok: true, elements: [
    { role: 'AXButton', elementId: 'entry7', enabled: true, isActionable: true, label: '选择文件' }
  ] }
  const view = JSON.parse(await run('snapshot'))
  assert.match(view.attachmentHint, /computer_invoke.*entry7/)
  state.result = undefined
  state.window = { ...picker, hwnd: '55', ownerHwnd: '42' }
  state.windows = [state.window]
  await computer('list_windows')
  await computer('select', { window: '55' })
  await run('screenshot')
  await assert.rejects(computer('file_dialog_select'), /不属于/)
  assert.ok(!state.calls.some(c => c.name === 'BudingxSelectAttachment'))
  state.window = picker
  state.windows = [picker]
  await computer('list_windows')
  await computer('select', { window: picker.hwnd })
  await run('screenshot')
  state.result = { ok: true, fileSelected: true, selectedName: 'other.txt', verification: 'sent' }
  await assert.rejects(computer('file_dialog_select'), { code: COMPUTER_ERROR.EFFECT_UNCONFIRMED })
  assert.equal(guard.diagnostics().fileSelectionState, 'mismatch')
  assert.equal(guard.diagnostics().transferStage, 'unknown')
})

test('desktop transfer: generic entry cannot replace a named recipient or a changed file', async t => {
  const { prepare, computer, path, guard, ctx, state, main, run } = await desktopTransfer(t, '菜菜')
  const first = JSON.parse(await prepare())
  const refreshed = JSON.parse(await computer('resolve_file', { fileName: 'sample.txt' }))
  assert.equal(refreshed.recipientVerified, true)
  assert.equal(refreshed.sha256, first.sha256)
  const original = ctx.userRequest
  ctx.userRequest = '将sample文件发给微信小李'
  state.window = { ...main, title: '小李' }
  await run('screenshot')
  await assert.rejects(computer('resolve_file', { fileName: 'sample.txt' }), /收件人/)
  assert.equal(guard.diagnostics().attachmentBlockedReason, 'transfer_bound')
  ctx.userRequest = original
  state.window = main
  await computer('observe')
  await writeFile(path, 'other')
  await assert.rejects(prepare(), /变化/)
  assert.equal(guard.diagnostics().fileResolveState, 'changed')
  await writeFile(path, 'hello')
  assert.equal(JSON.parse(await prepare()).sha256, first.sha256)
})

test('desktop transfer: directory intent and workspace policy control resolution', async t => {
  const { createAttachmentGuard } = await import('../../tui/dist/browser/desktop-download.js')
  const { home, main, ctx, computer } = await desktopTransfer(t)
  const guard = createAttachmentGuard(false, home, {
    root: home, sensitive: name => name === 'secret.txt', allowed: path => path === join(home, 'note.txt')
  })
  await writeFile(join(home, 'note.txt'), 'data')
  ctx.prepareAttachment = guard.prepareLocal
  ctx.userRequest = '在 Editor 中打开工作区的 note.txt'
  await assert.rejects(computer('resolve_file', { fileName: 'note.txt', directory: 'desktop' }))
  await assert.rejects(guard.prepareLocal('secret.txt', undefined, main, undefined, 'workspace'))
  await assert.rejects(guard.prepareLocal('other.txt', undefined, main, undefined, 'workspace'), /策略/)
  const info = JSON.parse(await computer('resolve_file', { fileName: 'note.txt', directory: 'workspace' }))
  assert.equal(info.path, join(home, 'note.txt'))
  assert.equal(info.bytes, 4)
})

test('desktop document to a named chat: verify local file, picker, recipient, single dispatch and readback',async t=>{
  const {createAttachmentGuard}=await import('../../tui/dist/browser/desktop-download.js')
  const {home,state,call}=await fixture(t,{},publicPrefix)
  await mkdir(join(home,'Desktop'))
  const path=join(home,'Desktop','sample.txt')
  await writeFile(path,'hello')
  state.platform='darwin'
  state.image={x:20,y:10,width:200,height:100}
  const chat={...state.window,app:'WeChat',title:'联系人甲',windowRole:'window',filePicker:false}
  state.window=chat
  const picker={...chat,title:'Open',windowRole:'sheet',filePicker:true}
  const guard=createAttachmentGuard(false,home)
  const ctx={userRequest:'将桌面上名为 sample.txt 的文档通过微信发给联系人甲',vision:true,
    prepareAttachment:guard.prepareLocal,verifyAttachment:guard.verify,observeAttachment:guard.observe,
    attachmentNotDispatched:guard.notDispatched}
  const run=(n,args={})=>call(n,args,ctx)
  const request={action:'prepare_attachment',fileName:'sample.txt',contact:'联系人甲'}
  await run('screenshot')
  for(const invalid of [{fileName:'../sample.txt'},{fileName:'ample.txt'},{contact:'联系人'}])
    await assert.rejects(run('Computer',{...request,...invalid}))
  await assert.rejects(call('Computer',request,{...ctx,userRequest:'将桌面上的 sample.txt 通过微信发给联系人乙，联系人甲只抄送文字'}),
    { diagnosticReason: 'transfer_not_named' })
  await assert.rejects(run('Computer',{...request,path}), { diagnosticReason: 'invalid_parameters' })
  await assert.rejects(call('Computer',request,{...ctx,prepareAttachment:undefined}), { diagnosticReason: 'attachment_unavailable' })
  const prepared=JSON.parse(await run('Computer',request))
  assert.equal(prepared.bytes,5)
  assert.equal(prepared.path,path)
  assert.equal(guard.diagnostics().attachmentStage,'file_ready')
  await assert.rejects(run('type_text',{text:path}),{code:COMPUTER_ERROR.NOT_DISPATCHED})
  state.window=picker
  await run('screenshot')
  await assert.rejects(run('type_text',{text:path+'.other'}),{code:COMPUTER_ERROR.NOT_DISPATCHED})
  await run('type_text',{text:path})
  await run('screenshot')
  await assert.rejects(run('type_text',{text:'unrelated.txt'}),{code:COMPUTER_ERROR.NOT_DISPATCHED})
  await run('keypress',{keys:['enter']})
  state.window=chat
  await run('screenshot')
  const confirmation={fileName:'sample.txt',recipient:'联系人甲',bytes:5}
  const send=(proof=confirmation)=>run('keypress',{keys:['enter'],attachmentConfirmation:proof})
  state.window={...chat,title:'其他人'}
  await run('screenshot')
  await assert.rejects(send(),{code:COMPUTER_ERROR.NOT_DISPATCHED})
  state.window=chat
  await run('screenshot')
  await assert.rejects(send({...confirmation,recipient:'他人'}),{code:COMPUTER_ERROR.NOT_DISPATCHED})
  await writeFile(path,'other')
  await assert.rejects(send(),{code:COMPUTER_ERROR.NOT_DISPATCHED})
  await writeFile(path,'hello')
  await send()
  assert.equal(guard.diagnostics().attachmentStage,'send_attempted')
  await run('screenshot')
  assert.equal(guard.diagnostics().attachmentStage,'send_recheck')
  await assert.rejects(send(),{code:COMPUTER_ERROR.NOT_DISPATCHED})
  await assert.rejects(run('Computer',request))
  assert.equal(state.calls.filter(c=>c.name.endsWith('_keypress')).length,2)
})

async function roundEightSheet(t) {
  const {createAttachmentGuard}=await import('../../tui/dist/browser/desktop-download.js')
  const {home,state,call}=await fixture(t,{},publicPrefix)
  await mkdir(join(home,'Desktop'))
  const path=join(home,'Desktop','sample.txt')
  await writeFile(path,'hello')
  state.platform='darwin'
  state.image={x:20,y:10,width:200,height:100}
  const chat={...state.window,app:'WeChat',title:'联系人甲',windowRole:'window',filePicker:false}
  state.window=chat
  const guard=createAttachmentGuard(false,home)
  const ctx={userRequest:'将桌面上名为 sample.txt 的文档通过微信发给联系人甲',vision:true,
    prepareAttachment:guard.prepareLocal,verifyAttachment:guard.verify,observeAttachment:guard.observe,
    attachmentNotDispatched:guard.notDispatched}
  const run=(name,args={})=>call(name,args,ctx)
  await run('screenshot')
  await run('Computer',{action:'prepare_attachment',fileName:'sample.txt',contact:'联系人甲'})
  assert.equal(guard.diagnostics().attachmentStage,'file_ready')
  state.window={...chat,windowRole:'sheet',mainWindow:false,title:'',focusSource:'axWindow',onScreen:true}
  await run('screenshot')
  return {state,run,guard,chat,path,ctx}
}

test('round 8: prepared file can open Go to Folder on the observed attached sheet, never type until recognized',async t=>{
  const {state,run,guard,chat,path}=await roundEightSheet(t)
  const go={keys:['command','shift','g']}
  for(const input of [{keys:['enter']},{...go,thenKeys:[['return']]},{keys:['cmd','v']}])
    await assert.rejects(run('keypress',input),{code:COMPUTER_ERROR.NOT_DISPATCHED})
  await assert.rejects(run('type_text',{text:path}),{code:COMPUTER_ERROR.NOT_DISPATCHED})
  await assert.rejects(run('click',{x:60,y:30}),{code:COMPUTER_ERROR.NOT_DISPATCHED})
  await run('keypress',go)
  assert.equal(state.calls.at(-1).args._budingx_target.attachmentNavigation,true)
  assert.equal(guard.diagnostics().attachmentStage,'awaiting_picker')
  const waiting=JSON.parse((await run('screenshot')).text)
  assert.match(waiting.attachmentHint,/list_windows/)
  await assert.rejects(run('keypress',go),{code:COMPUTER_ERROR.NOT_DISPATCHED})
  await assert.rejects(run('type_text',{text:path}),{code:COMPUTER_ERROR.NOT_DISPATCHED})
  state.window={...state.window,filePicker:true}
  const panel=JSON.parse((await run('screenshot')).text)
  assert.match(panel.attachmentHint,/完整路径/)
  await run('type_text',{text:path})
  await run('screenshot')
  await run('keypress',{keys:['enter']})
  state.window=chat
  await run('screenshot')
  await run('keypress',{keys:['enter'],attachmentConfirmation:{fileName:'sample.txt',bytes:5,recipient:'联系人甲'}})
  await run('screenshot')
  assert.equal(guard.diagnostics().attachmentStage,'send_recheck')
  assert.equal(state.writes,4)
})

test('round 8: a failed sheet scroll requires a fresh observation, not a permanent write lock',async t=>{
  const {run,state}=await roundEightSheet(t)
  state.hook=name=>{if(name.endsWith('_scroll'))throw new ComputerError(COMPUTER_ERROR.ENGINE_ERROR)}
  await assert.rejects(run('scroll',{x:60,y:30,deltaY:80}),{code:COMPUTER_ERROR.ENGINE_ERROR})
  const go={keys:['cmd','shift','g']}
  await assert.rejects(run('keypress',go),{code:COMPUTER_ERROR.STALE_ELEMENT})
  await run('screenshot')
  await run('keypress',go)
  assert.equal(state.writes,1)
})

test('round 8: unrecognized sheets cannot borrow another process or unrelated window for navigation',async t=>{
  const {run,state}=await roundEightSheet(t)
  state.window={...state.window,ownerHwnd:'99'}
  await run('screenshot')
  await assert.rejects(run('keypress',{keys:['cmd','shift','g']}),{code:COMPUTER_ERROR.NOT_DISPATCHED})
  assert.equal(state.writes,0)
})

test('round 8: pending navigation can only retry after an explicit pre-dispatch refusal',async t=>{
  const {run,state,guard}=await roundEightSheet(t)
  const go={keys:['cmd','shift','g']}
  state.hook=()=>{throw new ComputerError(COMPUTER_ERROR.NOT_DISPATCHED)}
  await assert.rejects(run('keypress',go),{code:COMPUTER_ERROR.NOT_DISPATCHED})
  assert.equal(guard.diagnostics().attachmentStage,'file_ready')
  state.hook=undefined
  await run('screenshot')
  await run('keypress',go)
  await run('screenshot')
  await assert.rejects(run('keypress',go),{code:COMPUTER_ERROR.NOT_DISPATCHED})
  assert.equal(guard.diagnostics().attachmentBlockedReason,'picker_unconfirmed')
  assert.equal(guard.diagnostics().attachmentFileReady,true)
  assert.equal(state.writes,2)
})

test('round 8: a child sheet can lead to a nested picker, but never an unrelated picker',async t=>{
  const {run,state,path}=await roundEightSheet(t)
  const child={...state.window,hwnd:'8',ownerHwnd:'7'}
  state.windows=[state.window,child]
  state.window=child
  await run('Computer',{action:'windows'})
  await run('Computer',{action:'select',window:'8'})
  await run('screenshot')
  await run('keypress',{keys:['cmd','shift','g']})
  const nested={...child,hwnd:'9',ownerHwnd:'8',filePicker:true}
  const unrelated={...nested,hwnd:'10',ownerHwnd:'42'}
  state.windows=[child,nested,unrelated]
  await run('Computer',{action:'windows'})
  for(const next of [unrelated,nested]){
    state.window=next
    await run('Computer',{action:'select',window:next.hwnd})
    await run('screenshot')
    if(next===unrelated)await assert.rejects(run('type_text',{text:path}),{code:COMPUTER_ERROR.NOT_DISPATCHED})
    else await run('type_text',{text:path})
  }
  assert.equal(state.writes,2)
})

async function roundNinePicker(t) {
  const fixture=await roundEightSheet(t)
  const {state,run,ctx,guard}=fixture
  ctx.attachmentSelected=guard.selectionCompleted
  state.window={...state.window,filePicker:true}
  await run('screenshot')
  return fixture
}

test('round 9: fresh explicit picker observation permits only guarded navigation after unknown click',async t=>{
  const {state,run,guard,path,chat,ctx}=await roundNinePicker(t)
  ctx.desktopRecoveryFrame=()=>true
  state.hook=name=>{if(name.endsWith('_click'))throw new ComputerError(COMPUTER_ERROR.EFFECT_UNCONFIRMED)}
  await assert.rejects(run('click',{x:60,y:30}),{diagnosticReason:'sheet_unconfirmed'})
  const go={keys:['Command+Shift+G']}
  await assert.rejects(run('keypress',go),{diagnosticReason:'sheet_unconfirmed'})
  const view=JSON.parse((await run('screenshot')).text)
  assert.match(view.attachmentHint,/select_attachment/)
  for(const args of [{keys:['return']},{keys:['cmd','v']},{...go,thenKeys:[['return']]}])
    await assert.rejects(run('keypress',args),{diagnosticReason:'sheet_unconfirmed'})
  await assert.rejects(run('click',{x:60,y:30}),{diagnosticReason:'sheet_unconfirmed'})
  await assert.rejects(run('type_text',{text:path}),{diagnosticReason:'sheet_unconfirmed'})
  await run('keypress',go)
  assert.deepEqual(state.calls.at(-1).args.keys,['cmd','shift','g'])
  assert.equal(state.calls.at(-1).args._budingx_target.attachmentNavigation,true)
  await run('screenshot')
  await run('type_text',{text:path})
  await run('screenshot')
  await run('keypress',{keys:['return']})
  state.window=chat
  await run('screenshot')
  const send={keys:['enter'],attachmentConfirmation:{recipient:'联系人甲',fileName:'sample.txt',bytes:5}}
  await run('keypress',send)
  await run('screenshot')
  assert.equal(guard.diagnostics().attachmentStage,'send_recheck')
  await assert.rejects(run('keypress',send))
  assert.equal(state.calls.filter(c=>c.name.endsWith('_click')).length,1)
})

async function attachedChat(t) {
  const { state, run, chat, guard, ctx } = await roundNinePicker(t)
  state.hook = name => {
    if (name !== 'BudingxSelectAttachment') return
    state.result = { ok: true, action: 'select_attachment', fileSelected: true, verification: 'sent' }
    state.window = chat
  }
  await run('Computer', { action: 'select_attachment' })
  state.result = undefined
  state.hook = undefined
  const proof = { recipient: '联系人甲', fileName: 'sample.txt', bytes: 5 }
  const click = { x: 60, y: 30, attachmentConfirmation: proof }
  return { state, run, guard, chat, click, proof, ctx }
}

test('round 11: nested recipient OCR restores the acting overlay before a single send', async t => {
  const { state, run, chat, click, guard } = await attachedChat(t)
  state.window = { ...chat, title: '微信' }
  await run('screenshot')
  const states = []
  state.hook = name => {
    states.push([name, state.overlayState])
    if (name === 'computer_ocr') {
      const line = (text, x) => ({ text, confidence: 1, bounds: { x, y: 11, width: 25, height: 6 } })
      state.result = { ok: true, complete: true, source: 'ocr', lines: [line('搜索', 38), line('联系人甲', 102)],
        windowObservation: { hwnd: chat.hwnd, processId: chat.pid } }
    } else {
      if (state.overlayState !== 'acting') throw new ComputerError(COMPUTER_ERROR.NOT_DISPATCHED, 'overlay')
      state.result = { ok: true }
    }
  }
  await run('click', click)
  assert.deepEqual(states, [['computer_ocr', 'observing'], ['computer_click', 'acting']])
  assert.equal(guard.diagnostics().attachmentStage, 'send_attempted')
})

test('round 11: AX fallback verifies the header twice before restoring input for Return', async t => {
  const { state, run, chat, proof } = await attachedChat(t)
  state.window = { ...chat, title: '微信' }
  await run('screenshot')
  const windowObservation = { hwnd: chat.hwnd, processId: chat.pid }
  const states = []
  state.hook = name => {
    states.push([name, state.overlayState])
    if (name === 'computer_ocr') state.result = { source: 'ocr', complete: true, lines: [], windowObservation }
    else if (name === 'computer_accessibility_tree') state.result = {
      truncated: false, windowObservation,
      elements: [{ role: 'AXHeading', label: proof.recipient, bounds: { x: 102, y: 11, width: 25, height: 6 } }]
    }
    else state.result = { ok: true, chordsSent: 1 }
  }
  await run('keypress', { keys: ['enter'], attachmentConfirmation: proof })
  const reads = [['computer_ocr', 'observing'], ['computer_accessibility_tree', 'observing']]
  assert.deepEqual(states, [...reads, ...reads, ['computer_keypress', 'acting']])
})

test('round 11: uncertain send blocks replay even after fresh observation', async t => {
  const { state, run, click, guard } = await attachedChat(t)
  await run('screenshot')
  state.hook = name => {
    if (name === 'computer_click') throw new ComputerError(COMPUTER_ERROR.EFFECT_UNCONFIRMED)
  }
  await assert.rejects(run('click', click), { code: COMPUTER_ERROR.EFFECT_UNCONFIRMED })
  await run('screenshot')
  await assert.rejects(run('keypress', { keys: ['enter'], attachmentConfirmation: click.attachmentConfirmation }))
  assert.equal(guard.diagnostics().attachmentBlockedReason, 'already_attempted')
  assert.equal(state.calls.filter(c => c.name === 'computer_click').length, 1)
  assert.equal(state.writes, 0)
})

test('round 11: a verified desktop attachment authorizes one send click and readback', async t => {
  const { state, run, click, proof, guard, ctx } = await attachedChat(t)
  const timings = {}
  ctx.desktopTiming = (phase, ms) => { timings[phase] = ms }
  const view = JSON.parse((await run('screenshot')).text)
  assert.match(view.attachmentHint, /attachmentConfirmation/)
  assert.match(view.attachmentHint, /computer_invoke/)
  await assert.rejects(run('click', { ...click, attachmentConfirmation: { ...proof, bytes: 8 } }))
  assert.equal(guard.diagnostics().attachmentBlockedReason, 'proof_mismatch')
  await assert.rejects(run('click', { ...click, button: 'right' }))
  assert.equal(state.calls.filter(c => c.name.endsWith('_click')).length, 0)
  state.hook = name => {
    if (name.endsWith('_click')) throw new ComputerError(COMPUTER_ERROR.NOT_DISPATCHED)
  }
  await assert.rejects(run('click', click), { code: COMPUTER_ERROR.NOT_DISPATCHED })
  assert.ok(timings.recipientCheck >= 0 && timings.attachmentDispatch >= 0)
  assert.equal(state.calls.at(-1).args.attachmentConfirmation, undefined)
  assert.equal(guard.diagnostics().attachmentStage, 'verify_attachment')
  await assert.rejects(run('click', click))
  await run('screenshot')
  state.hook = undefined
  await run('click', click)
  assert.equal(guard.diagnostics().attachmentStage, 'send_attempted')
  await run('screenshot')
  assert.equal(guard.diagnostics().attachmentStage, 'send_recheck')
  await assert.rejects(run('click', click))
  assert.equal(state.calls.filter(c => c.name.endsWith('_click')).length, 2)
})

test('round 9: native file selection uses only the prepared file and sends nothing itself',async t=>{
  const {state,run,path,chat,guard}=await roundNinePicker(t)
  const select={action:'select_attachment'}
  await assert.rejects(run('Computer',{...select,path:'other'}))
  state.hook=name=>{
    if(name!=='BudingxSelectAttachment')return
    state.result={ok:true,action:'select_attachment',fileSelected:true,verification:'sent'}
    state.window=chat
  }
  const result=JSON.parse(await run('Computer',select))
  assert.equal(result.fileSelected,true)
  assert.equal(state.calls.at(-1).args.path,path)
  assert.equal(state.writes,0)
  state.hook=undefined
  state.result=undefined
  await run('screenshot')
  assert.equal(guard.diagnostics().attachmentStage,'verify_attachment')
  await assert.rejects(run('Computer',select))
  const send={keys:['enter'],attachmentConfirmation:{recipient:'联系人甲',fileName:'sample.txt',bytes:5}}
  await assert.rejects(run('keypress',{...send,attachmentConfirmation:{...send.attachmentConfirmation,recipient:'其他人'}}))
  await run('keypress',send)
  await run('screenshot')
  await assert.rejects(run('keypress',send))
  assert.equal(state.writes,1)
})

test('round 16: one verified readback follows a changed navigation sheet without replaying selection', async t => {
  assert.deepEqual(engineMetadata({ pickerAction: 'file_url' }), { pickerAction: 'file_url' })
  for (const phase of ['sheet_read', 'field_discovery', 'sheet_ambiguous', 'row_select'])
    assert.equal(engineMetadata({ receipt: { pickerPhase: phase } }).pickerAction, phase)
  const { state, run, ctx, guard } = await roundNinePicker(t)
  const panel = state.window
  const child = { ...panel, hwnd: '8', ownerHwnd: panel.hwnd, filePicker: false }
  const frames = []
  ctx.attachmentDiagnostics = guard.diagnostics
  ctx.desktopRecoveryFrame = image => { frames.push(image); return true }
  state.hook = name => {
    if (name !== 'BudingxSelectAttachment') return
    state.windows = [{ ...panel, foreground: false }, child]
    state.inspect = expected => state.windows.find(w => w.hwnd === expected.hwnd)
    const error = new ComputerError(COMPUTER_ERROR.EFFECT_UNCONFIRMED)
    error.engineReceipt = { pickerPhase: 'sheet_discovery', units: 1, evidence: 'completion_unknown' }
    throw error
  }
  const start = state.calls.length
  await assert.rejects(run('Computer', { action: 'file_dialog_select' }), { code: COMPUTER_ERROR.EFFECT_UNCONFIRMED })
  assert.deepEqual(state.calls.slice(start).map(c => c.name), ['BudingxSelectAttachment', 'computer_screenshot'])
  assert.equal(state.calls.at(-1).args._budingx_target.hwnd, child.hwnd)
  assert.equal(frames.length, 1)
  assert.equal(guard.diagnostics().transferStage, 'unknown')
  await assert.rejects(run('keypress', { keys: ['enter'] }), { diagnosticReason: 'sheet_unconfirmed' })
})

test('round 14: native picker failure reports a bounded phase and stops blind input', async t => {
  const { state, run, ctx } = await roundNinePicker(t)
  const evidence = {}
  ctx.desktopEvidence = value => Object.assign(evidence, engineMetadata(value))
  state.hook = name => {
    if (name !== 'BudingxSelectAttachment') return
    const error = new ComputerError(COMPUTER_ERROR.EFFECT_UNCONFIRMED)
    error.engineReceipt = { pickerPhase: 'sheet_focus', units: 1, evidence: 'completion_unknown' }
    throw error
  }
  await assert.rejects(run('Computer', { action: 'select_attachment' }), error => {
    assert.equal(error.diagnosticReason, 'sheet_unconfirmed')
    assert.match(error.message, /前往.*输入框焦点/)
    assert.match(error.message, /不要.*回车/)
    return true
  })
  assert.equal(evidence.pickerAction, 'sheet_focus')
  assert.equal(evidence.engineUnits, 1)
  assert.deepEqual(engineMetadata({ receipt: { pickerPhase: '/private/path' } }), {})
  const view = JSON.parse(await run('snapshot'))
  assert.match(view.hint, /前往.*输入框焦点/)
  await run('screenshot')
  await assert.rejects(run('keypress', { keys: ['enter'] }), error => {
    assert.equal(error.diagnosticReason, 'sheet_unconfirmed')
    assert.doesNotMatch(error.message, /旧观察|先获取新快照/)
    assert.match(error.message, /前往.*输入框焦点/)
    return true
  })
  assert.equal(state.writes, 0)
})

test('round 9: an unknown native file selection cannot be replayed or followed by Enter',async t=>{
  const {state,run,chat}=await roundNinePicker(t)
  state.hook=name=>{if(name==='BudingxSelectAttachment')throw new ComputerError(COMPUTER_ERROR.EFFECT_UNCONFIRMED)}
  await assert.rejects(run('Computer',{action:'select_attachment'}),{code:COMPUTER_ERROR.EFFECT_UNCONFIRMED})
  await run('screenshot')
  await assert.rejects(run('Computer',{action:'select_attachment'}))
  await assert.rejects(run('keypress',{keys:['cmd','shift','g']}))
  state.window=chat
  await run('screenshot')
  await assert.rejects(run('keypress',{keys:['enter'],attachmentConfirmation:{recipient:'联系人甲',fileName:'sample.txt',bytes:5}}))
  assert.equal(state.calls.filter(c=>c.name==='BudingxSelectAttachment').length,1)
  assert.equal(state.writes,0)
})

test('round 9: a native pre-dispatch refusal permits navigation, while a changed file never reaches native code',async t=>{
  const {state,run,path,guard}=await roundNinePicker(t)
  const select={action:'select_attachment'}
  await writeFile(path,'other')
  await assert.rejects(run('Computer',select),{code:COMPUTER_ERROR.NOT_DISPATCHED})
  assert.equal(state.calls.filter(c=>c.name==='BudingxSelectAttachment').length,0)
  await writeFile(path,'hello')
  state.hook=name=>{if(name==='BudingxSelectAttachment')throw new ComputerError(COMPUTER_ERROR.NOT_DISPATCHED)}
  await assert.rejects(run('Computer',select),{code:COMPUTER_ERROR.NOT_DISPATCHED})
  assert.equal(guard.diagnostics().attachmentStage,'picker')
  await run('screenshot')
  await run('keypress',{keys:['shift','cmd','g']})
  assert.equal(guard.diagnostics().attachmentStage,'awaiting_picker')
})

test('round 9: failed picker click can recover by native selection only after a new visual read',async t=>{
  const {state,run}=await roundNinePicker(t)
  const select={action:'select_attachment'}
  state.hook=name=>{
    if(name.endsWith('_click')) throw new ComputerError(COMPUTER_ERROR.EFFECT_UNCONFIRMED)
    if(name==='BudingxSelectAttachment')state.result={ok:true,fileSelected:true,verification:'sent'}
  }
  await assert.rejects(run('click',{x:60,y:30}),{diagnosticReason:'sheet_unconfirmed'})
  await assert.rejects(run('Computer',select),{diagnosticReason:'sheet_unconfirmed'})
  await run('screenshot')
  assert.equal(JSON.parse(await run('Computer',select)).fileSelected,true)
  assert.equal(state.calls.filter(c=>c.name==='BudingxSelectAttachment').length,1)
})

test('round 13: macOS chooses the unique titled preferred surface across hidden helpers for any app', async t => {
  for (const app of ['Notes', 'WeChat']) {
    const { state, call, chat } = await roundTwelveWindows(t)
    for (const w of state.windows) {
      w.app = app
      w.onScreen = false
      if (w.title) w.title = app
    }
    const result = JSON.parse(await call('Computer', { action: 'windows' }))
    assert.deepEqual(result.map(w => w.hwnd), [chat.hwnd])
    await call('Computer', { action: 'observe', app })
    assert.deepEqual(state.calls.map(c => c.name), ['BudingxActivate', prefix + 'snapshot'])
    assert.ok(state.calls.every(c => c.args._budingx_target.hwnd === chat.hwnd))
  }
})

test('round 13: Windows retains its window list, choice and click dispatch', async t => {
  const { state, call, chat } = await roundTwelveWindows(t)
  state.platform = 'win32'
  const result = JSON.parse(await call('Computer', { action: 'windows' }))
  assert.equal(result.length, 5)
  assert.equal(JSON.parse(await call('Computer', { action: 'observe', app: 'WeChat' })).selectionRequired, true)
  chat.foreground = true
  await call('Computer', { action: 'observe', window: chat.hwnd })
  await call('click', { x: 60, y: 45 })
  assert.equal(state.calls.at(-1).args.dispatch, undefined)
})

test('round 13: stable list row opens despite absent header, then requires a verified title', async t => {
  const { state, open, clicks } = await chatFixture(t)
  const hook = state.hook
  state.hook = name => {
    hook(name)
    if (name.endsWith('_ocr') && !clicks()) state.result.lines.splice(1, 1)
  }
  assert.equal((await open()).verified, true)
  assert.equal(clicks(), 1)
  assert.equal(state.writes, 0)
})

async function roundTwelveWindows(t) {
  const { state, call } = await fixture(t)
  state.platform = 'darwin'
  const window = (hwnd, pid, title, onScreen, preferredWindow, width, height) => ({
    ...state.window, hwnd, pid, title, app: 'WeChat', foreground: false, mainWindow: false,
    onScreen, preferredWindow, bounds: { left: 20, top: 10, width, height }
  })
  const chat = window('6976', 60397, '微信', true, true, 880, 640)
  state.windows = [
    window('7076', 61771, '', false, true, 64, 64),
    window('6967', 60397, '微信', false, false, 280, 380),
    window('6972', 60397, '', false, false, 500, 500),
    window('6975', 60411, '', false, true, 312, 237),
    chat
  ]
  state.hook = name => {
    if (name === 'BudingxActivate') chat.foreground = true
  }
  let scans = 0
  const listed = state.windows
  Object.defineProperty(state, 'windows', { configurable: true, get: () => { scans++; return listed } })
  state.inspect = expected => listed.find(w => w.hwnd === expected.hwnd)
  return { state, call, chat, scans: () => scans }
}

test('round 12: three process preferences and no AX main flag resolve to one visible chat', async t => {
  const { state, call, chat, scans } = await roundTwelveWindows(t)
  const windows = JSON.parse(await call('Computer', { action: 'list_windows' }))
  assert.deepEqual(windows.map(w => w.hwnd), [chat.hwnd])
  assert.equal(windows[0].preferredWindow, true)
  const selected = []
  await call('Computer', { action: 'select', window: chat.hwnd }, { desktopWindow: w => selected.push(w.hwnd) })
  assert.deepEqual(selected, [chat.hwnd])
  await call('Computer', { action: 'observe' })
  assert.deepEqual(state.calls.map(c => c.name), ['BudingxActivate', prefix + 'snapshot'])
  assert.ok(state.calls.every(c => c.args._budingx_target.hwnd === chat.hwnd))
  assert.ok(scans() <= 2)
})

test('round 12: observe by app tolerates a temporary gap after activation without replay', async t => {
  const { state, call, chat } = await roundTwelveWindows(t)
  let missing = true
  state.inspect = expected => {
    if (chat.foreground && missing) { missing = false; return undefined }
    return state.windows.find(w => w.hwnd === expected.hwnd)
  }
  await call('Computer', { action: 'observe', app: 'WeChat' })
  assert.equal(missing, false)
  assert.deepEqual(state.calls.map(c => c.name), ['BudingxActivate', prefix + 'snapshot'])
})

test('round 12: competing visible windows or a named hidden chat require a choice', async t => {
  for (const change of [{ onScreen: true }, { title: 'Other chat' }, { filePicker: true }]) {
    const { state, call } = await roundTwelveWindows(t)
    Object.assign(state.windows[0], change)
    const result = JSON.parse(await call('Computer', { action: 'observe', app: 'WeChat' }))
    assert.equal(result.selectionRequired, true)
    assert.equal(state.calls.length, 0)
  }
})

test('round 12: activation readback rejects a reused window ID from another process generation', async t => {
  const { state, call, chat } = await roundTwelveWindows(t)
  let checks = 0
  state.hook = () => {
    state.inspect = () => {
      checks++
      return { ...chat, processStartedAt: 'replacement', foreground: true }
    }
  }
  await assert.rejects(call('Computer', { action: 'observe', app: 'WeChat' }), { diagnosticReason: 'window_changed' })
  assert.deepEqual(state.calls.map(c => c.name), ['BudingxActivate'])
  assert.equal(checks, 1)
})

test('round 10: Peekaboo preferred window resolves a hidden WeChat sibling when AX reports no main window', async t => {
  const { state, call } = await fixture(t)
  state.platform = 'darwin'
  const preferred = { ...state.window, app: 'WeChat', title: '微信', mainWindow: false, preferredWindow: true, onScreen: true }
  state.windows = [{ ...preferred, hwnd: '8', preferredWindow: false, foreground: false, onScreen: false }, preferred]
  state.inspect = expected => state.windows.find(w => w.hwnd === expected.hwnd)
  await call('Computer', { action: 'observe', app: 'WeChat' })
  assert.deepEqual(state.calls.map(c => c.args._budingx_target.hwnd), ['7'])
})

test('round 10: observe by app selects the unique main chat over a hidden same-title window', async t => {
  const { state, call } = await fixture(t)
  state.platform = 'darwin'
  const main = { ...state.window, app: 'WeChat', title: '微信', mainWindow: true, onScreen: true }
  state.windows = [{ ...main, hwnd: '8', mainWindow: false, foreground: false, onScreen: false }, main]
  state.inspect = expected => state.windows.find(w => w.hwnd === expected.hwnd)
  await call('Computer', { action: 'observe', app: 'WeChat' })
  assert.deepEqual(state.calls.map(c => c.args._budingx_target.hwnd), ['7'])
})

test('round 10: select then observe recovers the same WeChat process main window before capture', async t => {
  for (const foreground of [true, false]) {
    const { state, call } = await fixture(t)
    state.platform = 'darwin'
    const main = { ...state.window, app: 'WeChat', title: '微信', mainWindow: true, foreground, onScreen: foreground }
    const hidden = { ...main, hwnd: '8', mainWindow: false, foreground: false, onScreen: false }
    state.windows = [hidden, main]
    state.inspect = expected => state.windows.find(w => w.hwnd === expected.hwnd)
    state.hook = name => {
      if (name === 'BudingxActivate') Object.assign(main, { foreground: true, onScreen: true })
    }
    await call('Computer', { action: 'list_windows' })
    await call('Computer', { action: 'select', window: '8' })
    await call('Computer', { action: 'observe', ...(foreground ? { window: '8' } : {}) })
    assert.deepEqual(state.calls.map(c => c.name), foreground ? [prefix + 'snapshot'] : ['BudingxActivate', prefix + 'snapshot'])
    assert.ok(state.calls.every(c => c.args._budingx_target.hwnd === '7'))
  }
})

test('round 10: off-Space main window is raised once and checked in foreground before any read', async t => {
  for (const result of ['clear', 'protected', 'unavailable']) {
    const { state, call } = await fixture(t)
    state.platform = 'darwin'
    Object.assign(state.window, { app: 'WeChat', mainWindow: true, onScreen: false, foreground: false })
    state.checkContent = () => {
      if (!state.window.foreground || result === 'unavailable')
        throw new ComputerError(COMPUTER_ERROR.OPEN_MANUALLY, undefined, 'window_check_unavailable')
      return result === 'protected'
    }
    state.hook = name => {
      if (name === 'BudingxActivate') Object.assign(state.window, { foreground: true, onScreen: true })
    }
    const observation = call('Computer', { action: 'observe' })
    if (result === 'clear') await observation
    else await assert.rejects(observation, {
      code: result === 'protected' ? COMPUTER_ERROR.TARGET_DENIED : COMPUTER_ERROR.OPEN_MANUALLY
    })
    assert.deepEqual(state.calls.map(c => c.name), result === 'clear'
      ? ['BudingxActivate', prefix + 'snapshot'] : ['BudingxActivate'])
  }
})

test('round 10: never redirect to another process, an ambiguous main window or a picker', async t => {
  for (const change of [{ pid: 99 }, { processStartedAt: 'later' }, { filePicker: true }, { duplicate: true }]) {
    const { state, call } = await fixture(t)
    state.platform = 'darwin'
    const hidden = { ...state.window, app: 'WeChat', title: '', mainWindow: false, foreground: false, onScreen: false }
    const main = { ...hidden, hwnd: '8', mainWindow: true, foreground: true, onScreen: true, ...change }
    state.windows = [hidden, main]
    if (change.duplicate) state.windows.push({ ...main, hwnd: '9' })
    state.inspect = expected => state.windows.find(w => w.hwnd === expected.hwnd)
    state.checkContent = () => { throw new ComputerError(COMPUTER_ERROR.OPEN_MANUALLY) }
    await call('Computer', { action: 'windows' })
    await call('Computer', { action: 'select', window: hidden.hwnd })
    await assert.rejects(call('Computer', { action: 'observe' }))
    assert.equal(state.calls.length, 0)
  }
})

test('round 9: background protection 023 waits for manual foreground rather than retrying activation',async t=>{
  const {call,state}=await fixture(t)
  state.platform='darwin'
  state.window.foreground=false
  let checks=0
  state.checkContent=()=>{checks++;throw new ComputerError(COMPUTER_ERROR.OPEN_MANUALLY)}
  await assert.rejects(call('Computer',{action:'activate'}),{code:COMPUTER_ERROR.OPEN_MANUALLY})
  await assert.rejects(call('activate_window'),{code:COMPUTER_ERROR.FOCUS_CHANGED})
  assert.equal(checks,1)
  state.window.foreground=true
  state.checkContent=undefined
  await call('Computer',{action:'observe'})
  assert.equal(state.calls.length,1)
})

test('round 9: ambiguous key sequences and unprepared sheets cannot recover an unknown click',async t=>{
  const {state,call}=await fixture(t,{},publicPrefix)
  state.platform='darwin'
  state.image={x:20,y:10,width:200,height:100}
  Object.assign(state.window,{app:'WeChat',windowRole:'sheet',filePicker:true})
  await call('screenshot')
  state.hook=()=>{throw new ComputerError(COMPUTER_ERROR.EFFECT_UNCONFIRMED)}
  await assert.rejects(call('click',{x:60,y:30}),{diagnosticReason:'sheet_unconfirmed'})
  state.hook=undefined
  await call('screenshot')
  await assert.rejects(call('keypress',{keys:['cmd','shift','g']}),{diagnosticReason:'sheet_unconfirmed'})
  assert.equal(state.writes,0)
})
