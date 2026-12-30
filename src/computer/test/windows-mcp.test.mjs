import assert from 'node:assert/strict'
import { mkdtemp, rm, mkdir, writeFile, readFile, utimes, readdir } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { fileURLToPath } from 'node:url'
import { createWindowsMcpToolHost } from '../../tui/dist/computer/windows-mcp.js'
import { ComputerError, COMPUTER_ERROR } from '../../tui/dist/computer/errors.js'

const target = { hwnd: '123', pid: 321, processStartedAt: '2026-12-11T01:00:00.000Z',
  app: 'fixture', path: 'C:\\fixture.exe', title: 'Synthetic note', foreground: true,
  bounds: { left: 100, top: 80, width: 400, height: 240 } }
const schema = { type: 'object', properties: { text: { type: 'string' }, loc: { type: 'array' } }, required: ['text'] }
const fields = {
  Snapshot: ['use_vision', 'use_dom', 'use_annotation', 'use_ui_tree', 'display', 'region', 'save_path'],
  Screenshot: ['use_annotation', 'display', 'region', 'save_path'], Click: ['loc', 'label', 'button', 'clicks'],
  Shortcut: ['shortcut'], Scroll: ['loc', 'label', 'type', 'direction', 'wheel_times'],
  Move: ['loc', 'label', 'drag', 'from_loc', 'duration'], WaitFor: ['condition', 'text', 'window_name', 'timeout', 'interval', 'use_dom']
}
async function setup(t) {
  const home = await mkdtemp(join(tmpdir(), 'budingx-mcp-bridge-'))
  const calls = [], nativeCalls = []
  const state = { enabled: true, target: { ...target }, fail: false, waiting: undefined, activateThrows: false,
    activationReads: 0, openModal: false, windows: undefined, releaseWait: undefined, beforeTypeError: undefined,
    protected: false, protectedAfterCapture: false, typeWait: undefined }
  const peer = {
    tools: ['Snapshot', 'Screenshot', 'Click', 'Type', 'Shortcut', 'Scroll', 'Move', 'WaitFor', 'ControlStatus', 'BudingxActivate']
      .map(name => ({ name, inputSchema: name === 'Type' ? schema : { type: 'object', additionalProperties: false,
        properties: Object.fromEntries((fields[name] ?? []).map(field => [field, {}])) }, description: name })),
    async callTool(name, args) {
      calls.push([name, args])
      if (name === 'BudingxActivate') {
        state.target = { ...state.target, foreground: state.activationReads ? false : true, minimized: false }
        if (state.activateThrows) throw new ComputerError(COMPUTER_ERROR.FOCUS_CHANGED)
      }
      if (state.releaseWait && name === 'ControlStatus') await state.releaseWait
      if (state.waiting && name === 'Screenshot') await state.waiting
      if (state.beforeTypeError && name === 'Type') await state.beforeTypeError()
      if (state.typeWait && name === 'Type') await state.typeWait
      if (state.fail && name === 'Type') throw new Error('fixture timeout: result unknown')
      if (state.openModal && name === 'Type') {
        state.openModal = false
        state.target = { ...state.target, foreground: false }
        state.windows = [state.target, { ...target, hwnd: '124', foreground: true, title: 'Synthetic modal' }]
      }
      if (name === 'Screenshot') {
        if (state.protectedAfterCapture) state.protected = true
        return { content: [
        { type: 'text', text: 'Scoped upstream screenshot' },
        { type: 'image', mimeType: 'image/png', data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==' }
        ] }
      }
      return { content: [{ type: 'text', text: 'upstream result' }] }
    },
    async close() { calls.push(['close']) }
  }
  const driver = { windows: async () => state.windows ?? [state.target], inspectWindow: async expected => {
      if (state.activationReads > 0) {
        state.activationReads--
        if (!state.activationReads) state.target = { ...state.target, foreground: true }
      }
      return state.windows?.find(window => window.hwnd === expected.hwnd) ?? state.target
    },
    perform: async (_, action) => {
      nativeCalls.push(action)
      state.target = { ...state.target, foreground: state.activationReads ? false : true, minimized: false }
      if (state.activateThrows) throw new ComputerError(COMPUTER_ERROR.FOCUS_CHANGED)
    },
    hasProtectedContent: async () => state.protected,
    stop: async () => {}, close: async () => {} }
  const host = createWindowsMcpToolHost({ home, permissions: { get enabled() { return state.enabled },
    isAppEnabled: path => state.enabled && path === target.path }, getMode: () => 'full_access',
    checkPolicy: () => true, nativeDriver: () => driver, connect: async () => peer,
    overlay: () => ({ prepare: async () => {}, show: async update => { calls.push(['overlay', update.state]) }, close: async () => {} }) })
  const context = { sessionId: 'owner', turnId: 'turn', computerTask: true, permissionMode: 'full_access',
    signal: new AbortController().signal, vision: true }
  await host.prepare()
  const invoke = (name, args = {}) => host.tools.find(tool => tool.name === name).execute(args, context)
  t.after(async () => { await host.close(); await rm(home, { recursive: true, force: true }) })
  return { home, host, invoke, calls, nativeCalls, state, context }
}

test('Windows-MCP independent tools retain upstream required fields and use trusted selected scope', async t => {
  const { host, invoke, calls, nativeCalls } = await setup(t)
  const type = host.tools.find(tool => tool.name === 'ComputerType')
  assert.ok(type, 'upstream Type must be independently registered')
  assert.deepEqual(type.parameters, schema)
  await invoke('Computer', { action: 'windows' })
  await invoke('ComputerScreenshot')
  await invoke('ComputerType', { text: '合成测试', loc: [130, 110] })
  const [name, args] = calls.find(call => call[0] === 'Type')
  assert.equal(name, 'Type')
  assert.equal(args.text, '合成测试')
  assert.equal(args._budingx_target.hwnd, target.hwnd)
  assert.equal(args._budingx_target.path, target.path)
  assert.deepEqual(nativeCalls, [], 'native driver must never type or click')
})

test('missing text, injected trusted scope and out-of-window points fail before upstream input', async t => {
  const { invoke, calls } = await setup(t)
  await invoke('Computer', { action: 'windows' })
  await invoke('ComputerScreenshot')
  for (const args of [{ loc: [130, 110] }, { text: 'x', _budingx_target: target }, { text: 'x', loc: [1, 1] }])
    await assert.rejects(invoke('ComputerType', args))
  assert.equal(calls.filter(call => call[0] === 'Type').length, 0)
})

test('capture forces selected region, strips save_path/display escape, and delivers upstream PNG', async t => {
  const { host, invoke, calls } = await setup(t)
  const shot = host.tools.find(tool => tool.name === 'ComputerScreenshot')
  assert.equal('region' in (shot.parameters.properties ?? {}), false, 'capture scope must not be advertised')
  assert.equal('display' in (shot.parameters.properties ?? {}), false)
  assert.equal('save_path' in (shot.parameters.properties ?? {}), false)
  await invoke('Computer', { action: 'windows' })
  const result = await invoke('ComputerScreenshot')
  const [, args] = calls.find(call => call[0] === 'Screenshot')
  assert.deepEqual(args.region, [100, 80, 500, 320])
  assert.equal(result.text, 'Scoped upstream screenshot')
  assert.equal(result.images[0].width, 1)
  assert.equal(result.images[0].height, 1)
  await assert.rejects(invoke('ComputerScreenshot', { region: [0, 0, 500, 500] }))
  await assert.rejects(invoke('ComputerScreenshot', { save_path: 'C:\\unsafe.png' }))
})

test('revocation, changed identity and background targets cannot reach upstream', async t => {
  const { invoke, calls, state } = await setup(t)
  await invoke('Computer', { action: 'windows' })
  await invoke('ComputerScreenshot')
  state.target = { ...state.target, pid: 999 }
  await assert.rejects(invoke('ComputerType', { text: 'x', loc: [130, 110] }))
  state.target = { ...target, foreground: false }
  await assert.rejects(invoke('ComputerType', { text: 'x', loc: [130, 110] }))
  state.target = target
  state.enabled = false
  await assert.rejects(invoke('ComputerType', { text: 'x', loc: [130, 110] }))
  assert.equal(calls.filter(call => call[0] === 'Type').length, 0)
})

test('uncertain upstream input is never replayed and stop releases upstream ownership', async t => {
  const { invoke, calls, state } = await setup(t)
  await invoke('Computer', { action: 'windows' })
  await invoke('ComputerScreenshot')
  state.fail = true
  await assert.rejects(invoke('ComputerType', { text: 'x', loc: [130, 110] }))
  state.fail = false
  await assert.rejects(invoke('ComputerType', { text: 'x', loc: [130, 110] }))
  await invoke('Computer', { action: 'stop' })
  assert.equal(calls.filter(call => call[0] === 'Type').length, 1)
  assert.ok(calls.some(([name, args]) => name === 'ControlStatus' && args.release === true))
})

test('late connection is closed after preparation cancellation', async t => {
  const home = await mkdtemp(join(tmpdir(), 'budingx-mcp-cancel-'))
  t.after(() => rm(home, { recursive: true, force: true }))
  const connection = Promise.withResolvers()
  let closed = false
  const abort = new AbortController()
  const host = createWindowsMcpToolHost({ home, permissions: { enabled: true, isAppEnabled: () => true },
    getMode: () => 'full_access', checkPolicy: () => true, connect: () => connection.promise })
  const pending = host.prepare(abort.signal)
  abort.abort()
  connection.resolve({ tools: [], close: async () => { closed = true } })
  await assert.rejects(pending)
  assert.equal(closed, true)
  assert.equal(host.tools.length, 1)
})

test('application revocation during a pending capture releases the peer and discards the late result', async t => {
  const { invoke, calls, state } = await setup(t)
  await invoke('Computer', { action: 'windows' })
  const waiting = Promise.withResolvers()
  state.waiting = waiting.promise
  const request = invoke('ComputerScreenshot')
  while (!calls.some(([name]) => name === 'Screenshot')) await new Promise(resolve => setTimeout(resolve, 5))
  state.enabled = false
  await new Promise(resolve => setTimeout(resolve, 80))
  waiting.resolve()
  await assert.rejects(request)
  assert.ok(calls.some(([name, args]) => name === 'ControlStatus' && args.release))
  assert.ok(calls.some(([name]) => name === 'close'))
})

test('revocation between model calls immediately releases the retained upstream lease', async t => {
  const { invoke, calls, state } = await setup(t)
  await invoke('Computer', { action: 'windows' })
  await invoke('ComputerScreenshot')
  await invoke('ComputerType', { text: 'fixture', loc: [130, 110] })
  state.enabled = false
  await new Promise(resolve => setTimeout(resolve, 90))
  assert.ok(calls.some(([name, args]) => name === 'ControlStatus' && args.release), 'idle app revocation must release control')
})

test('activation observes a restored native target after a transient focus result without replaying activation', async t => {
  const { invoke, nativeCalls, state } = await setup(t)
  state.target = { ...target, foreground: false, minimized: true }
  await invoke('Computer', { action: 'windows' })
  state.activateThrows = true
  state.activationReads = 3
  assert.match(await invoke('Computer', { action: 'activate' }), /已恢复/)
  assert.deepEqual(nativeCalls, [])
})

test('successful input opening an authorized modal stays successful and requires new selection plus observation', async t => {
  const { invoke, state, calls } = await setup(t)
  await invoke('Computer', { action: 'windows' })
  await invoke('ComputerScreenshot')
  state.openModal = true
  assert.match(await invoke('ComputerType', { text: 'fixture', loc: [130, 110] }), /upstream result/)
  await assert.rejects(invoke('ComputerType', { text: 'wrong focus', loc: [130, 110] }))
  const windows = JSON.parse(await invoke('Computer', { action: 'windows' }))
  assert.ok(windows.some(window => window.hwnd === '124'))
  await invoke('Computer', { action: 'select', window: '124' })
  await assert.rejects(invoke('ComputerType', { text: 'no observation', loc: [130, 110] }))
  await invoke('ComputerScreenshot')
  assert.match(await invoke('ComputerType', { text: 'modal fixture', loc: [130, 110] }), /upstream result/)
  assert.equal(calls.filter(([name]) => name === 'Type').length, 2)
})

test('initial selection and activation require an observation before coordinate input', async t => {
  const { invoke, calls } = await setup(t)
  await invoke('Computer', { action: 'windows' })
  await assert.rejects(invoke('ComputerType', { text: 'unseen', loc: [130, 110] }),
    { code: COMPUTER_ERROR.STALE_ELEMENT })
  await invoke('ComputerScreenshot')
  await invoke('ComputerType', { text: 'observed', loc: [130, 110] })
  await invoke('Computer', { action: 'activate' })
  await assert.rejects(invoke('ComputerType', { text: 'old location', loc: [130, 110] }),
    { code: COMPUTER_ERROR.STALE_ELEMENT })
  await invoke('ComputerScreenshot')
  await invoke('ComputerType', { text: 'new observation', loc: [130, 110] })
  assert.equal(calls.filter(([name]) => name === 'Type').length, 2)
})

test('the same owner can begin a new turn after the previous task finishes closing', async t => {
  const { host, invoke, state, context } = await setup(t)
  await invoke('Computer', { action: 'windows' })
  const release = Promise.withResolvers()
  state.releaseWait = release.promise
  const closing = host.close(context.sessionId, context.turnId)
  const request = host.tools.find(tool => tool.name === 'Computer').execute({ action: 'windows' },
    { ...context, turnId: 'next-turn' }).then(value => ({ value }), error => ({ error }))
  release.resolve()
  await closing
  const result = await request
  assert.equal(result.error, undefined, 'same-owner continuation must await its old close instead of reporting BUSY')
  assert.match(result.value, /fixture/)
})

test('global Ctrl+Escape variants are rejected without issuing a desktop shortcut', async t => {
  const { invoke, calls } = await setup(t)
  await invoke('Computer', { action: 'windows' })
  await invoke('ComputerScreenshot')
  for (const shortcut of ['ctrl+escape', 'ctrl+shift+escape', 'CTRL+ESCAPE', 'ctrl+esc', 'shift+ctrl+escape', 'win+r', 'alt+tab'])
    await assert.rejects(invoke('ComputerShortcut', { shortcut }))
  await invoke('ComputerShortcut', { shortcut: 'ctrl+a' })
  assert.deepEqual(calls.filter(([name]) => name === 'Shortcut').map(([, args]) => args.shortcut), ['ctrl+a'])
})

test('a target moved after observation requires a fresh capture even when old coordinates remain inside it', async t => {
  const { invoke, state, calls } = await setup(t)
  await invoke('Computer', { action: 'windows' })
  await invoke('ComputerScreenshot')
  state.target = { ...target, bounds: { ...target.bounds, left: target.bounds.left + 20 } }
  await assert.rejects(invoke('ComputerType', { text: 'stale point', loc: [130, 110] }),
    { code: COMPUTER_ERROR.STALE_ELEMENT })
  await invoke('ComputerScreenshot')
  await invoke('ComputerType', { text: 'observed point', loc: [130, 110] })
  assert.equal(calls.filter(([name]) => name === 'Type').length, 1)
})

test('starting the replacement host preserves unexpired historical screenshots and expires only the configured retention', async t => {
  const { home, invoke } = await setup(t)
  const directory = join(home, '.budingx', 'computer', 'sessions', randomUUID())
  await mkdir(directory, { recursive: true })
  const recent = join(directory, randomUUID() + '.json')
  const expired = join(directory, randomUUID() + '.json')
  await Promise.all([writeFile(recent, 'recent fixture evidence'), writeFile(expired, 'expired fixture evidence')])
  const hourAgo = new Date(Date.now() - 3600000)
  const eightDaysAgo = new Date(Date.now() - 8 * 86400000)
  await Promise.all([utimes(recent, hourAgo, hourAgo), utimes(expired, eightDaysAgo, eightDaysAgo)])
  await invoke('Computer', { action: 'windows' })
  assert.equal(await readFile(recent, 'utf8'), 'recent fixture evidence')
  await assert.rejects(readFile(expired), { code: 'ENOENT' })
})

test('journal setup failure releases the desktop lock so a corrected temporary home can retry', async t => {
  const { home, invoke } = await setup(t)
  const blocker = join(home, '.budingx', 'computer', 'sessions')
  await mkdir(join(blocker, '..'), { recursive: true })
  await writeFile(blocker, 'synthetic non-directory')
  await assert.rejects(invoke('Computer', { action: 'windows' }), { code: 'ENOTDIR' })
  await rm(blocker)
  await mkdir(blocker)
  assert.match(await invoke('Computer', { action: 'windows' }), /fixture/)
})

test('unknown input releases ownership and a fresh observation allows the next action', async t => {
  const { host, invoke, state, calls, context } = await setup(t)
  await invoke('Computer', { action: 'windows' })
  await invoke('ComputerScreenshot')
  state.fail = true
  await assert.rejects(invoke('ComputerType', { text: 'uncertain fixture', loc: [130, 110] }))
  assert.ok(calls.some(([name, args]) => name === 'ControlStatus' && args.release), 'unknown input must release ownership')
  assert.equal(calls.filter(([name]) => name === 'overlay').at(-1)[1], 'paused')
  await invoke('ComputerScreenshot')
  state.fail = false
  await assert.rejects(invoke('ComputerType', { text: 'uncertain fixture', loc: [130, 110] }), { code: COMPUTER_ERROR.NOT_DISPATCHED })
  await invoke('ComputerType', { text: 'recovered after observation', loc: [130, 110] })
  assert.equal(calls.filter(([name]) => name === 'Type').length, 2)
  await invoke('Computer', { action: 'stop' })
  await assert.rejects(invoke('Computer', { action: 'windows' }), { code: COMPUTER_ERROR.STOPPED })
  await assert.rejects(invoke('ComputerType', { text: 'replay', loc: [130, 110] }), { code: COMPUTER_ERROR.STOPPED })
  const next = { ...context, turnId: 'new-explicit-turn' }
  assert.match(await host.tools.find(tool => tool.name === 'Computer').execute({ action: 'windows' }, next), /fixture/)
})

test('authorized window titles are sanitized untrusted selection metadata and other apps stay absent', async t => {
  const { invoke, state } = await setup(t)
  state.target = { ...target, title: 'Synthetic main\u001b window' }
  state.windows = [state.target, { ...target, hwnd: '999', path: 'C:\\not-authorized.exe', title: 'Private other app' }]
  const windows = JSON.parse(await invoke('Computer', { action: 'windows' }))
  assert.equal(windows.length, 1)
  assert.equal(windows[0].title, 'Synthetic main  window')
  assert.equal(windows[0].untrusted, true)
})

test('a model stop cannot rebuild an unknown write task in the same trusted turn', async t => {
  const { invoke, state, calls } = await setup(t)
  await invoke('Computer', { action: 'windows' })
  await invoke('ComputerScreenshot')
  state.fail = true
  await assert.rejects(invoke('ComputerType', { text: 'uncertain', loc: [130, 110] }))
  await invoke('Computer', { action: 'stop' })
  state.fail = false
  await assert.rejects(invoke('Computer', { action: 'windows' }), { code: COMPUTER_ERROR.STOPPED })
  assert.equal(calls.filter(([name]) => name === 'Type').length, 1)
})

test('geometry changing while capture completes discards its image rather than rebinding old pixels to new bounds', async t => {
  const { invoke, state, calls } = await setup(t)
  await invoke('Computer', { action: 'windows' })
  await invoke('ComputerScreenshot')
  const waiting = Promise.withResolvers()
  state.waiting = waiting.promise
  const request = invoke('ComputerScreenshot')
  while (calls.filter(([name]) => name === 'Screenshot').length < 2) await new Promise(resolve => setTimeout(resolve, 5))
  state.target = { ...target, bounds: { ...target.bounds, left: target.bounds.left + 20 } }
  const denied = assert.rejects(request, { code: COMPUTER_ERROR.STALE_ELEMENT })
  waiting.resolve()
  await denied
  await assert.rejects(invoke('ComputerType', { text: 'stale capture', loc: [130, 110] }), { code: COMPUTER_ERROR.STALE_ELEMENT })
  assert.equal(calls.filter(([name]) => name === 'Type').length, 0)
})

test('an inaccessible failure journal cannot retain the input lease or overwrite the original action failure', async t => {
  const { home, invoke, state, calls } = await setup(t)
  await invoke('Computer', { action: 'windows' })
  await invoke('ComputerScreenshot')
  const directory = join(home, '.budingx', 'computer', 'sessions')
  const [session] = await readdir(directory)
  const journal = join(directory, session, 'journal.jsonl')
  state.fail = true
  state.beforeTypeError = async () => { await rm(journal); await mkdir(journal) }
  await assert.rejects(invoke('ComputerType', { text: 'uncertain journal fixture', loc: [130, 110] }),
    { message: /fixture timeout: result unknown/ })
  assert.ok(calls.some(([name, args]) => name === 'ControlStatus' && args.release))
  assert.equal(calls.filter(([name]) => name === 'overlay').at(-1)[1], 'paused')
})

test('password protection blocks capture, typing and focused shortcuts without dispatching upstream input', async t => {
  const { invoke, state, calls } = await setup(t)
  await invoke('Computer', { action: 'windows' })
  await invoke('ComputerScreenshot')
  state.protected = true
  await assert.rejects(invoke('ComputerScreenshot'), { code: COMPUTER_ERROR.TARGET_DENIED })
  await assert.rejects(invoke('ComputerType', { text: 'secret', loc: [130, 110] }), { code: COMPUTER_ERROR.TARGET_DENIED })
  for (const shortcut of ['a', 'enter'])
    await assert.rejects(invoke('ComputerShortcut', { shortcut }), { code: COMPUTER_ERROR.TARGET_DENIED })
  assert.equal(calls.filter(([name]) => ['Type', 'Shortcut'].includes(name)).length, 0)
})

test('a password appearing while capture completes prevents delivering the image', async t => {
  const { invoke, state } = await setup(t)
  await invoke('Computer', { action: 'windows' })
  state.protectedAfterCapture = true
  await assert.rejects(invoke('ComputerScreenshot'), { code: COMPUTER_ERROR.TARGET_DENIED })
})

test('cold preparation retries with a fresh signal after an older cancelled generation settles', async t => {
  const home = await mkdtemp(join(tmpdir(), 'budingx-mcp-generation-'))
  t.after(() => rm(home, { recursive: true, force: true }))
  const first = Promise.withResolvers()
  let connections = 0
  const peer = { tools: [{ name: 'Type', inputSchema: schema }, { name: 'Screenshot' }],
    callTool: async () => ({ content: [] }), close: async () => {} }
  const host = createWindowsMcpToolHost({ home, permissions: { enabled: true, isAppEnabled: () => true },
    getMode: () => 'full_access', checkPolicy: () => true, connect: async () => ++connections === 1 ? first.promise : peer })
  t.after(() => host.close())
  const oldSignal = new AbortController()
  const old = host.prepare(oldSignal.signal).catch(error => error)
  oldSignal.abort()
  await host.close()
  const next = host.prepare(new AbortController().signal)
  first.resolve(peer)
  await old
  await next
  assert.equal(connections, 2)
})

test('continuation remains bound to its old target instead of selecting another sole granted window', async t => {
  const { host, invoke, state, context } = await setup(t)
  await invoke('Computer', { action: 'windows' })
  await invoke('ComputerScreenshot')
  await host.close(context.sessionId, context.turnId)
  const next = { ...context, turnId: 'continued' }
  state.target = { ...target, hwnd: '999', pid: 999 }
  await host.prepare(undefined, { sessionId: next.sessionId, turnId: next.turnId, taskId: context.turnId, continuation: true })
  const control = host.tools.find(tool => tool.name === 'Computer')
  assert.deepEqual(JSON.parse(await control.execute({ action: 'windows' }, next)), [])
  await assert.rejects(control.execute({ action: 'select', window: '999' }, next))
})

test('an in-flight write stays blocked until continuation observes the target', async t => {
  const { host, invoke, state, context, calls } = await setup(t)
  await invoke('Computer', { action: 'windows' })
  await invoke('ComputerScreenshot')
  const wait = Promise.withResolvers()
  state.typeWait = wait.promise
  const pending = invoke('ComputerType', { text: 'pending', loc: [130, 110] }).catch(error => error)
  while (!calls.some(([name]) => name === 'Type')) await new Promise(resolve => setTimeout(resolve, 5))
  await host.close(context.sessionId, context.turnId)
  wait.resolve()
  await pending
  state.typeWait = undefined
  const next = { ...context, turnId: 'continued-pending' }
  await host.prepare(undefined, { sessionId: next.sessionId, turnId: next.turnId, taskId: context.turnId, continuation: true })
  const typeTool = host.tools.find(tool => tool.name === 'ComputerType')
  await assert.rejects(typeTool.execute({ text: 'before-observation', loc: [130, 110] }, next), { code: COMPUTER_ERROR.STALE_ELEMENT })
  await host.tools.find(tool => tool.name === 'ComputerScreenshot').execute({}, next)
  await typeTool.execute({ text: 'after-observation', loc: [130, 110] }, next)
  assert.equal(calls.filter(([name]) => name === 'Type').length, 2)
})

test('activation delegates the exact authorized HWND to the upstream restoration helper', async t => {
  const { invoke, calls, nativeCalls, state } = await setup(t)
  state.target = { ...target, minimized: true, foreground: false }
  await invoke('Computer', { action: 'windows' })
  await invoke('Computer', { action: 'activate' })
  assert.equal(calls.find(([name]) => name === 'BudingxActivate')?.[1]._budingx_target.hwnd, target.hwnd)
  assert.equal(nativeCalls.length, 0)
})

test('a continuation with no earlier target may discover its first newly authorized window', async t => {
  const { host, invoke, state, context } = await setup(t)
  state.windows = []
  assert.deepEqual(JSON.parse(await invoke('Computer', { action: 'windows' })), [])
  await host.close(context.sessionId, context.turnId)
  const next = { ...context, turnId: 'newly-authorized' }
  state.windows = [target]
  await host.prepare(undefined, { sessionId: next.sessionId, turnId: next.turnId, taskId: context.turnId, continuation: true })
  const windows = JSON.parse(await host.tools.find(tool => tool.name === 'Computer').execute({ action: 'windows' }, next))
  assert.equal(windows[0].hwnd, target.hwnd)
})

test('a different trusted task id cannot inherit an older goal target after an earlier permissions block', async t => {
  const { host, invoke, state, context } = await setup(t)
  await invoke('Computer', { action: 'windows' })
  await invoke('ComputerScreenshot')
  await host.close(context.sessionId, context.turnId)
  state.target = { ...target, hwnd: '999', pid: 999 }
  const next = { ...context, turnId: 'goal-B-after-enabled' }
  await host.prepare(undefined, { sessionId: next.sessionId, turnId: next.turnId, taskId: 'separate-explicit-goal-B', continuation: true })
  const windows = JSON.parse(await host.tools.find(tool => tool.name === 'Computer').execute({ action: 'windows' }, next))
  assert.equal(windows.length, 1)
  assert.equal(windows[0].hwnd, '999')
})

test('independent tools strip only a matching redundant action before upstream dispatch', async t => {
  const { host, invoke, calls, context } = await setup(t)
  await invoke('Computer', { action: 'windows' })
  await invoke('ComputerScreenshot')
  const type = host.tools.find(tool => tool.name === 'ComputerType')
  assert.equal(type.preflight?.({ action: 'type', text: 'fixture', loc: [130, 110] }, context), undefined)
  await invoke('ComputerType', { action: 'tYpE', text: 'fixture', loc: [130, 110] })
  await invoke('ComputerSnapshot', { action: 'Snapshot' })
  assert.equal(calls.find(([name]) => name === 'Type')[1].action, undefined)
  assert.equal(calls.find(([name]) => name === 'Snapshot')[1].action, undefined)
})

test('a wrong redundant action is rejected before dispatch and cannot poison the task as unknown', async t => {
  const { host, invoke, calls, context } = await setup(t)
  await invoke('Computer', { action: 'windows' })
  await invoke('ComputerScreenshot')
  const type = host.tools.find(tool => tool.name === 'ComputerType')
  assert.ok(typeof type.preflight?.({ action: 'Click', text: 'fixture', loc: [130, 110] }, context) === 'string')
  await assert.rejects(invoke('ComputerType', { action: 'Click', text: 'fixture', loc: [130, 110] }))
  await invoke('ComputerType', { text: 'valid correction', loc: [130, 110] })
  assert.equal(calls.filter(([name]) => name === 'Type').length, 1)
})

test('unknown independent-tool keys are rejected synchronously without marking an undispatched effect unknown', async t => {
  const { host, invoke, calls, context } = await setup(t)
  await invoke('Computer', { action: 'windows' })
  await invoke('ComputerScreenshot')
  const click = host.tools.find(tool => tool.name === 'ComputerClick')
  assert.ok(typeof click.preflight?.({ loc: [130, 110], surplus: true }, context) === 'string')
  await assert.rejects(invoke('ComputerClick', { loc: [130, 110], surplus: true }))
  await invoke('ComputerClick', { loc: [130, 110] })
  assert.equal(calls.filter(([name]) => name === 'Click').length, 1)
})

test('Python boundary fixtures cover native ticks, pointer starts, drag and spoofed visual markers', async () => {
  const fixture = fileURLToPath(new URL('./fixtures/windows-mcp-boundary.py', import.meta.url))
  const shim = fileURLToPath(new URL('../helper/windows-mcp-shim.py', import.meta.url))
  const { stderr } = await promisify(execFile)('python', ['-I', '-B', fixture, shim], { windowsHide: true })
  assert.match(stderr, /Ran 8 tests/)
  assert.match(stderr, /OK/)
})

test('Python scope shim restricts tree roots, capture and point ownership without desktop APIs', async () => {
  const fixture = fileURLToPath(new URL('./fixtures/windows-mcp-scope.py', import.meta.url))
  const shim = fileURLToPath(new URL('../helper/windows-mcp-shim.py', import.meta.url))
  const { stdout } = await promisify(execFile)('python', ['-I', '-B', fixture, shim], { windowsHide: true })
  assert.match(stdout, /authorization\/capture\/input checks passed/)
})

test('prepare waits for background provisioning and connects only once ready', async t => {
  const home = await mkdtemp(join(tmpdir(), 'budingx-mcp-provision-'))
  t.after(() => rm(home, { recursive: true, force: true }))
  let resolveReady
  const provisioning = { state: 'provisioning', phase: undefined, error: undefined,
    subscribe: () => () => {}, start() {}, cancel() {},
    ensureReady: () => new Promise(resolve => { resolveReady = resolve }) }
  const connected = []
  const host = createWindowsMcpToolHost({ home, permissions: { enabled: true, isAppEnabled: () => true },
    getMode: () => 'full_access', checkPolicy: () => true, provisioning,
    connect: async () => { connected.push(1); return { tools: [{ name: 'Type' }, { name: 'Screenshot' }],
      callTool: async () => ({}), close: async () => {} } },
    nativeDriver: () => ({ windows: async () => [], stop: async () => {}, close: async () => {} }),
    overlay: () => ({ prepare: async () => {}, show: async () => {}, close: async () => {} }) })
  const preparing = host.prepare()
  await new Promise(resolve => setTimeout(resolve, 20))
  assert.equal(connected.length, 0, 'must not connect before provisioning is ready')
  provisioning.state = 'ready'
  resolveReady({ command: 'fixture', args: [], env: {} })
  await preparing
  assert.equal(connected.length, 1)
  await host.close()
})

test('provisioning failure rejects prepare with the provisioning reason instead of hanging', async t => {
  const home = await mkdtemp(join(tmpdir(), 'budingx-mcp-provision-fail-'))
  t.after(() => rm(home, { recursive: true, force: true }))
  const provisioning = { state: 'failed', phase: undefined, error: '官方 uv 下载失败（GitHub: timeout）',
    subscribe: () => () => {}, start() {}, cancel() {},
    ensureReady: async () => { throw new Error('官方 uv 下载失败（GitHub: timeout）') } }
  const host = createWindowsMcpToolHost({ home, permissions: { enabled: true, isAppEnabled: () => true },
    getMode: () => 'full_access', checkPolicy: () => true, provisioning,
    connect: async () => { throw new Error('must not connect on failed provisioning') },
    nativeDriver: () => ({ windows: async () => [], stop: async () => {}, close: async () => {} }),
    overlay: () => ({ prepare: async () => {}, show: async () => {}, close: async () => {} }) })
  await assert.rejects(host.prepare(), /官方 uv 下载失败/)
  await host.close()
})

test('latest capture authorizes image-relative points and a fresh observation clears the unknown-input state', async t => {
  const { invoke, calls, state } = await setup(t)
  await invoke('Computer', { action: 'windows' })
  await invoke('ComputerScreenshot')
  await invoke('ComputerType', { text: '图片坐标', loc: [0, 0] })
  const typeCall = calls.filter(call => call[0] === 'Type').at(-1)
  assert.deepEqual(typeCall[1].loc, [100, 80], 'image coordinates translate through the captured window geometry')
  state.fail = true
  await assert.rejects(invoke('ComputerType', { text: 'y', loc: [130, 110] }))
  await assert.rejects(invoke('ComputerClick', { loc: [130, 110] }), { code: COMPUTER_ERROR.STALE_ELEMENT })
  await invoke('ComputerScreenshot')
  const before = calls.filter(call => call[0] === 'Click').length
  await invoke('ComputerClick', { loc: [130, 110] })
  assert.equal(calls.filter(call => call[0] === 'Click').length, before + 1)
})
