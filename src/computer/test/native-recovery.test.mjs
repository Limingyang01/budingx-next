import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, rm, readFile, readdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { encodePng } from '../../tui/dist/imaging/png.js'
import { COMPUTER_ERROR, ComputerError } from '../../tui/dist/computer/errors.js'
import { createWindowsMcpToolHost } from '../../tui/dist/computer/windows-mcp.js'

const prefix = 'windows_computer_use_'
const names = ['snapshot', 'screenshot', 'click', 'keypress', 'type_text', 'ocr', 'wait_for', 'drag', 'batch', 'launch_app', 'activate_window', 'move_window', 'close_window', 'set_value', 'focus', 'invoke']
async function fixture(t) {
  const home = await mkdtemp(join(tmpdir(), 'native-policy-'))
  t.after(() => rm(home, { recursive: true, force: true }))
  const state = { enabled: true, protected: false, revision: 0, calls: [], writes: 0,
    window: { hwnd: '7', pid: 8, processStartedAt: '2026', path: 'C:\\fixture.exe', title: 'note', app: 'fixture',
      foreground: true, bounds: { left: 20, top: 10, width: 200, height: 100 } } }
  async function open() {
    const ctx = { sessionId: 's', turnId: 't', computerTask: true, permissionMode: 'full_access', signal: new AbortController().signal }
    const host = createWindowsMcpToolHost({
      home, permissions: { get enabled() { return state.enabled }, isAppEnabled: p => p === state.window.path,
        get revision() { return state.revision }, onRevoke(fn) { state.revoke = fn; return () => { state.revoke = undefined } } },
      getMode: () => 'full_access', checkPolicy: () => true,
      nativeDriver: () => ({ displays: async () => [{ bounds: { left: -800, top: 0, width: 1600, height: 600 } }], windows: async () => state.windows ?? [state.window], inspectWindow: async () => state.window,
        hasProtectedContent: async () => state.protected, stop: async () => {}, close: async () => {} }),
      overlay: () => ({ show: async () => {}, close: async () => {} }),
      connect: async () => ({ tools: names.map(n => ({ name: prefix + n, inputSchema: { type: 'object', properties: {} } })),
        async callTool(name, args, signal) {
          state.calls.push({ name, args, signal })
          if (name === prefix + 'type_text' || name === prefix + 'keypress') state.writes++
          await state.hook?.(name, signal)
          if (state.image && name.endsWith('screenshot')) return { content: [
            { type: 'text', text: JSON.stringify({ ok: true, screenshot: { method: 'printwindow', imageScale: 1, bounds: state.image } }) },
            { type: 'image', mimeType: 'image/png', data: encodePng(90, 40, Buffer.alloc(90 * 40 * 4)).toString('base64') }
          ] }
          return { _meta: state.meta, content: [{ type: 'text', text: JSON.stringify(state.result ?? { ok: true, tree: { name: 'note' } }) }] }
        }, async close() {} })
    })
    t.after(() => host.close())
    await host.prepare()
    const call = (n, args = {}, extra = {}) => host.tools.find(tool => tool.name === (n === 'Computer' ? n : prefix + n))
      .execute(args, { ...ctx, ...extra })
    return { host, call }
  }
  return { ...await open(), open, state, home }
}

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

test('unknown dispatch persists through observation and restart until a local user resolves it', async t => {
  const { host, state, call, open, home } = await fixture(t)
  await call('snapshot')
  state.hook = name => { if (name.endsWith('type_text')) throw Error('private-marker') }
  await assert.rejects(call('type_text', { text: 'private-marker' }, { callId: 'a' }), e => !e.message.includes('private-marker'))
  state.hook = undefined
  await call('snapshot')
  await assert.rejects(call('keypress', { keys: ['enter'] }, { callId: 'b' }))
  await host.close()
  const next = await open()
  await next.call('snapshot')
  await assert.rejects(next.call('type_text', { text: 'again' }))
  assert.equal(state.writes, 1)
  await next.host.close()
  await next.host.command('s', 'resolve not-applied')
  const last = await open()
  await last.call('snapshot')
  await last.call('type_text', { text: 'new' }, { callId: 'c' })
  await assert.rejects(last.call('type_text', { text: 'new' }, { callId: 'c' }))
  assert.equal(state.writes, 2)
  const sessions = join(home, '.budingx', 'computer', 'sessions')
  for (const dir of await readdir(sessions))
    assert.doesNotMatch(await readFile(join(sessions, dir, 'journal.jsonl'), 'utf8'), /private-marker/)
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

test('native rejects untrusted turns, competing sessions, replaced PID instances and root-relative ids', async t => {
  const { state, call } = await fixture(t)
  await assert.rejects(call('snapshot', {}, { computerTask: false }))
  await assert.rejects(call('snapshot', {}, { permissionMode: 'default' }))
  await call('snapshot')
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

test('an interrupted process leaves a durable marker and neither observation nor a fresh host clears it', async t => {
  const { home, state, call, host } = await fixture(t)
  const module = new URL('../../tui/dist/computer/action-state.js', import.meta.url).href
  execFileSync(process.execPath, ['--input-type=module', '-e',
    'const {DesktopActionState}=await import(process.argv[1]); new DesktopActionState(process.argv[2]).begin("click","call"); process.exit(0)',
    module, home])
  await call('snapshot')
  await assert.rejects(call('keypress', { keys: ['enter'] }), /核对/)
  await assert.rejects(host.command('s', 'resolve applied'))
  await host.close()
  assert.match(await host.command('s', 'status'), /未知/)
  assert.match(await host.command('s', 'resolve applied'), /未自动重试/)
  assert.equal(state.writes, 0)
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
  assert.deepEqual(timings, ['activationGuard', 'activationJournal', 'activationEngine', 'activationCheck', 'snapshotEngine'])
  assert.deepEqual(state.calls.map(c => c.name), ['BudingxActivate', prefix + 'snapshot'])
  assert.equal(state.calls[1].args._budingx_target.hwnd, '7')
  assert.equal(state.calls[1].args.includeScreenshot, true)
  await call('Computer', { action: 'observe' })
  assert.equal(state.calls.filter(c => c.name === 'BudingxActivate').length, 1)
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

test('a verified clipboard edit permits selecting the result, an ambiguous one is never retried', async t => {
  const { state, call } = await fixture(t)
  await call('snapshot')
  await call('click', { x: 40, y: 30 })
  state.result = { ok: true, method: 'clipboard-paste', verified: true, verification: 'observed' }
  const receipt = await call('type_text', { text: 'private-query' })
  assert.doesNotMatch(receipt, /private-query/)
  assert.equal(JSON.parse(receipt).verification, 'observed')
  state.result = undefined
  await call('click', { x: 40, y: 66 })
  state.result = { ok: true, method: 'clipboard-paste', clipboardRequested: true, verified: false, verification: 'unconfirmed' }
  await assert.rejects(call('type_text', { text: 'other' }), { code: 'BUDINGX_COMPUTER_014' })
  await assert.rejects(call('keypress', { keys: ['enter'] }), { code: 'BUDINGX_COMPUTER_014' })
  assert.equal(state.writes, 2)
})

test('invalid arguments never reach a write and do not leave a global hold', async t => {
  const { call, state } = await fixture(t)
  await call('snapshot')
  for (const [name, args] of [['type_text', {}], ['type_text', { text: '' }], ['keypress', { keys: [] }],
    ['set_value', { elementId: 'x' }], ['click', {}], ['focus', {}], ['invoke', {}]]) {
    await assert.rejects(call(name, args), { code: 'BUDINGX_COMPUTER_004' })
  }
  assert.equal(state.calls.length, 1)
  await call('click', { x: 55, y: 55 })
})

test('a window move uses monitor bounds, invalidates old positions, and a refused move does not poison input', async t => {
  const { call, state } = await fixture(t)
  await call('snapshot')
  await assert.rejects(call('move_window', { x: 900, y: 110 }))
  state.hook = name => {
    if (name.endsWith('move_window')) state.window = { ...state.window, bounds: { ...state.window.bounds, left: -600, top: 110 } }
  }
  state.result = { ok: true, moved: true }
  await call('move_window', { x: -600, y: 110 })
  await assert.rejects(call('keypress', { keys: ['enter'] }), { code: 'BUDINGX_COMPUTER_005' })
  state.result = undefined
  await call('snapshot')
  state.result = { ok: true, moved: false, verification: 'unconfirmed' }
  await assert.rejects(call('move_window', { x: -580, y: 110 }), { code: 'BUDINGX_COMPUTER_015' })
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

test('a confirmed click opening a same-process popup requires reselection without replay', async t => {
  const { call, state, host } = await fixture(t)
  await call('snapshot')
  state.hook = name => {
    if (!name.endsWith('click')) return
    state.window = { ...state.window, foreground: false }
    state.windows = [state.window, { ...state.window, hwnd: '9', foreground: true }]
  }
  state.result = { ok: true, action: 'click', verification: 'sent' }
  assert.equal(JSON.parse(await call('click', { x: 80, y: 50 })).selectionRequired, true)
  assert.doesNotMatch(await host.command('s', 'status'), /未知/)
  await assert.rejects(call('keypress', { keys: ['enter'] }))
  assert.equal(state.writes, 0)
})

test('a transport timeout or a forged rejection in error text must still hold input', async t => {
  const { call, state } = await fixture(t)
  await call('snapshot')
  state.hook = () => { throw Error('not_dispatched: INVALID_ARGUMENTS') }
  await assert.rejects(call('type_text', { text: 'x' }), { code: 'BUDINGX_COMPUTER_014' })
  await assert.rejects(call('keypress', { keys: ['enter'] }), { code: 'BUDINGX_COMPUTER_014' })
  assert.equal(state.writes, 1)
})

test('a repeated edit with a new call ID requires fresh observation, not manual recovery', async t => {
  const { state, call } = await fixture(t)
  await call('snapshot')
  await call('type_text', { text: 'x' }, { callId: '1' })
  await assert.rejects(call('type_text', { text: 'x', method: 'auto' }, { callId: '2' }), { code: 'BUDINGX_COMPUTER_005' })
  assert.equal(state.writes, 1)
  await call('snapshot')
  await call('type_text', { text: 'x' }, { callId: '3' })
  assert.equal(state.writes, 2)
})

test('a partial key sequence requires verification before another submit', async t => {
  const { call, state, host } = await fixture(t)
  await call('snapshot')
  state.result = { ok: true, action: 'keypress', chordsSent: 1, verification: 'sent' }
  await assert.rejects(call('keypress', { keys: ['ctrl','a'], thenKeys: [['enter']] }), { code: 'BUDINGX_COMPUTER_014' })
  assert.match(await host.command('s', 'status'), /未知/)
})

test('trusted activation and input preflight rejections allow a new observation and corrected call', async t => {
  const { call, host, state } = await fixture(t)
  for (const n of ['activate_window','click']) {
    await call('snapshot')
    state.hook = () => { throw new ComputerError(COMPUTER_ERROR.NOT_DISPATCHED) }
    await assert.rejects(call(n, n === 'click' ? { x: 56, y: 45 } : {}), { code: 'BUDINGX_COMPUTER_015' })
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

for (const vision of [true, undefined]) test('one scoped visual readback without replay: ' + vision, async t => {
  const { call, state } = await fixture(t)
  await call('snapshot')
  const frames = { before: 'image-a', after: 'image-b' }
  state.meta = { budingxPaste: frames }
  state.result = { ok: true, action: 'type_text', method: 'clipboard-paste', length: 2, verified: false, verification: 'unconfirmed' }
  let checks = 0
  const receipt = await call('type_text', { text: '测试' }, {
    vision, readDesktopEdit: async (pair, signal) => {
      checks++
      assert.deepEqual(pair, frames)
      assert.equal(signal.aborted, false)
      return { before: '', after: '测试' }
    }
  })
  assert.equal(checks, 1)
  assert.equal(state.writes, 1)
  assert.equal(JSON.parse(receipt).verification, 'observed')
  assert.doesNotMatch(receipt, /测试|image-a|image-b/)
  state.result = state.meta = undefined
  await call('click', { x: 40, y: 45 })
})

for (const kind of ['old','wrong','cancel','no-vision','same-image','foreign']) test(
  'blind readback does not release pending writes: ' + kind, async t => {
    const { call, state } = await fixture(t)
    await call('snapshot')
    state.meta = { budingxPaste: { before: 'a', after: kind === 'same-image' ? 'a' : 'b' } }
    state.result = { ok: true, action: 'type_text', method: 'clipboard-paste', length: 2, verified: false, verification: 'unconfirmed' }
    let checks = 0
    await assert.rejects(call('type_text', { text: '目标' }, {
      vision: kind !== 'no-vision', readDesktopEdit: async () => {
        checks++
        if (kind === 'cancel') throw Error('cancelled')
        if (kind === 'foreign') state.window = { ...state.window, hwnd: '88' }
        return { before: kind === 'old' ? '目标' : '', after: kind === 'wrong' ? '目标目标' : '目标' }
      }
    }), { code: 'BUDINGX_COMPUTER_014' })
    assert.equal(checks, ['no-vision','same-image'].includes(kind) ? 0 : 1)
    assert.equal(state.writes, 1)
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
