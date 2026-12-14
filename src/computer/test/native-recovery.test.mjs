import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, rm, readFile, readdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { createWindowsMcpToolHost } from '../../tui/dist/computer/windows-mcp.js'

const prefix = 'windows_computer_use_'
const names = ['snapshot', 'screenshot', 'click', 'keypress', 'type_text', 'ocr', 'wait_for', 'drag', 'batch', 'launch_app', 'activate_window']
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
      nativeDriver: () => ({ windows: async () => state.windows ?? [state.window], inspectWindow: async () => state.window,
        hasProtectedContent: async () => state.protected, stop: async () => {}, close: async () => {} }),
      overlay: () => ({ show: async () => {}, close: async () => {} }),
      connect: async () => ({ tools: names.map(n => ({ name: prefix + n, inputSchema: { type: 'object', properties: {} } })),
        async callTool(name, args, signal) {
          state.calls.push({ name, args, signal })
          if (name === prefix + 'type_text' || name === prefix + 'keypress') state.writes++
          await state.hook?.(name, signal)
          return { content: [{ type: 'text', text: JSON.stringify(state.result ?? { ok: true, tree: { name: 'note' } }) }] }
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
