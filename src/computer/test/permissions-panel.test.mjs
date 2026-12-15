import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { createComputerToolHost } from '../../tui/dist/computer/tools.js'
import { COMPUTER_ERROR, ComputerError } from '../../tui/dist/computer/errors.js'

const first = {
  hwnd: '42', pid: 42, processStartedAt: 'first', path: 'C:\\fixture.exe',
  title: 'Fixture', app: 'fixture.exe', foreground: true, bounds: { left: 0, top: 0, width: 50, height: 50 }
}
const second = { ...first, hwnd: '43', pid: 43, title: 'Unapproved', app: 'other.exe', path: 'C:\\other.exe' }

test('panel is off by default and scopes discovery and input to explicit window grants', async t => {
  const home = await mkdtemp(join(tmpdir(), 'budingx-computer-panel-'))
  let scans = 0
  let windowScans = 0
  const lookups = []
  const actions = []
  let generation = 0
  let windows = [first, second]
  const host = createComputerToolHost({
    home, platform: 'win32', getMode: () => 'full_access', checkPolicy: () => true,
    inventory: async () => { scans++; return [{ id: 'registered', name: 'Registered app', path: 'C:\\registered.exe' }] },
    driver: () => ({
      windows: async () => { windowScans++; return windows },
      inspectWindow: async target => {
        lookups.push(target.hwnd)
        return windows.find(window => window.hwnd === target.hwnd)
      },
      snapshot: async window => ({ window, generation: ++generation, elements: [
        { label: 'edit', name: 'Draft', controlType: 'Edit', automationId: 'edit',
          bounds: first.bounds, isEnabled: true, isPassword: false, focused: true },
        { label: 'send', name: 'Send', controlType: 'Button', automationId: 'send',
          bounds: first.bounds, isEnabled: true, isPassword: false }
      ] }),
      perform: async (window, action) => actions.push([window.hwnd, action.kind]),
      stop: async () => {}, close: async () => {}
    }),
    overlay: () => ({ show: async () => {}, close: async () => {} })
  })
  t.after(async () => {
    await host.close()
    await rm(home, { recursive: true, force: true })
  })
  const context = turnId => ({
    sessionId: 'owner', turnId, computerTask: true, permissionMode: 'full_access',
    signal: new AbortController().signal
  })
  assert.equal(host.permissions.enabled, false)
  assert.deepEqual(await host.permissions.list(), { applications: [], windows: [] })
  assert.equal(scans, 0)
  await assert.rejects(host.tool.execute({ action: 'windows' }, context('disabled')))
  await host.permissions.setEnabled(true)
  const inventory = await host.permissions.list()
  assert.ok(inventory.applications.some(app => app.name === 'Registered app'))
  assert.equal(inventory.windows.length, 2)
  const target = inventory.windows.find(window => window.app === first.app)
  const active = context('active')
  assert.deepEqual(JSON.parse(await host.tool.execute({ action: 'windows' }, active)), [])
  await assert.rejects(host.tool.execute({ action: 'snapshot' }, active), { code: 'BUDINGX_COMPUTER_005' })
  await host.permissions.setGrant(target.id, 'observe', true)
  const scansBeforeSnapshot = windowScans
  const initial = JSON.parse(await host.tool.execute({ action: 'snapshot' }, active))
  assert.equal(initial.window.hwnd, '42')
  assert.equal(windowScans, scansBeforeSnapshot + 1)
  assert.deepEqual(JSON.parse(await host.tool.execute({ action: 'windows' }, active)).map(x => x.hwnd), ['42'])
  const scansAfterDiscovery = windowScans
  const snap = JSON.parse(await host.tool.execute({ action: 'snapshot', window: '42' }, active))
  assert.equal(typeof snap.elements[0].target, 'string')
  assert.equal(windowScans, scansAfterDiscovery)
  assert.deepEqual(lookups, ['42'])
  const type = { action: 'type', window: '42', text: 'hello', label: 'edit', generation: snap.generation }
  const send = { action: 'click', window: '42', label: 'send', generation: snap.generation }
  await assert.rejects(host.tool.execute(type, active), { code: 'BUDINGX_COMPUTER_003' })
  await assert.rejects(host.tool.execute(send, active), { code: 'BUDINGX_COMPUTER_003' })
  assert.deepEqual(actions, [])
  await host.permissions.setGrant(target.id, 'input', true)
  const actionOwner = { sessionId: active.sessionId, permissionMode: active.permissionMode, computerTask: true }
  assert.match(host.tool.preflight({ action: 'click', window: '42', label: 'edit' }, actionOwner), /BUDINGX_COMPUTER_005/)
  assert.equal(host.tool.preflight({ action: 'click', window: '42', label: 'edit', generation: snap.generation }, actionOwner), undefined)
  const focusedType = { ...type, label: undefined }
  assert.equal(host.tool.preflight(focusedType, actionOwner), undefined)
  assert.match(host.tool.preflight({ ...focusedType, generation: -1 }, actionOwner), /BUDINGX_COMPUTER_005/)
  const afterType = JSON.parse(await host.tool.execute({
    action: 'type', target: snap.elements.find(node => node.label === 'edit').target, text: 'hello'
  }, active))
  const sendRef = afterType.elements.find(node => node.label === 'send').target
  assert.match(host.tool.preflight({ action: 'click', target: sendRef, generation: -1 }, actionOwner), /BUDINGX_COMPUTER_005/)
  assert.match(host.tool.preflight({ action: 'click', target: sendRef, label: 'edit' }, actionOwner), /BUDINGX_COMPUTER_005/)
  assert.match(host.tool.preflight({ action: 'click', target: sendRef, x: 1 }, actionOwner), /BUDINGX_COMPUTER_005/)
  assert.match(host.tool.preflight({
    action: 'click', target: snap.elements.find(node => node.label === 'send').target
  }, actionOwner), /BUDINGX_COMPUTER_005/)
  const sendFromLatest = { ...send, generation: afterType.generation }
  assert.equal(host.tool.mandatoryApproval(sendFromLatest, actionOwner), false)
  await host.tool.execute({
    action: 'click', target: sendRef
  }, active)
  assert.deepEqual(actions, [['42', 'type'], ['42', 'click']])
  windows = [{ ...first, processStartedAt: 'different-process' }, second]
  await assert.rejects(host.tool.execute({ ...type, generation: generation }, active), { code: 'BUDINGX_COMPUTER_006' })
  assert.deepEqual(actions, [['42', 'type'], ['42', 'click']])
  windows = [first, second]
  await host.permissions.setGrant(inventory.windows.find(window => window.hwnd === '43').id, 'observe', true)
  await host.permissions.setGrant(target.id, 'observe', false)
  await host.permissions.setGrant(target.id, 'observe', true)
  await assert.rejects(host.tool.execute({ action: 'snapshot' }, context('ambiguous')), { code: 'BUDINGX_COMPUTER_005' })
  await host.close()
  windows = [{ ...first, processStartedAt: 'different-process' }]
  await assert.rejects(host.permissions.setGrant(target.id, 'observe', true), { code: 'BUDINGX_COMPUTER_005' })
  await host.permissions.setEnabled(false)
  assert.equal(host.supported, false)
  assert.equal(host.permissions.enabled, false)
})

test('authorized minimized windows stay discoverable and only activation uses their restored bounds', async t => {
  const home = await mkdtemp(join(tmpdir(), 'budingx-computer-minimized-'))
  const restored = { ...first, bounds: { left: 100, top: 80, width: 500, height: 400 }, minimized: false }
  const iconic = { ...first, bounds: { left: -32000, top: -32000, width: 160, height: 24 }, minimized: true, foreground: false }
  let window = iconic
  let allowForeground = true
  let settling = true
  let foregroundPending = false
  let driverReady
  let overlayReady
  let prepared
  const operations = []
  const host = createComputerToolHost({
    home, platform: 'win32', getMode: () => 'full_access', checkPolicy: () => true,
    inventory: async () => [],
    driver: () => ({
      async prepare() {
        driverReady.resolve()
        await overlayReady.promise
        prepared = true
      },
      windows: async () => [window],
      inspectWindow: async () => {
        if (!foregroundPending) return window
        foregroundPending = false
        return { ...window, foreground: false }
      },
      perform: async (target, action) => {
        assert.equal(prepared, true)
        operations.push(['perform', action.kind, target])
        window = { ...restored, foreground: allowForeground }
        foregroundPending = allowForeground
        if (allowForeground) throw new ComputerError(COMPUTER_ERROR.FOCUS_CHANGED)
      },
      screenshot: async () => assert.fail('the minimized window cannot be captured'),
      snapshot: async target => {
        operations.push(['snapshot', target])
        if (settling) {
          settling = false
          throw new ComputerError(COMPUTER_ERROR.FOCUS_CHANGED)
        }
        return { window: target, generation: 2, elements: [] }
      },
      stop: async () => {}, close: async () => {}
    }),
    overlay: () => ({
      async prepare() {
        overlayReady.resolve()
        await driverReady.promise
      },
      show: async ({ bounds }) => operations.push(['overlay', bounds]), close: async () => {}
    })
  })
  t.after(async () => {
    await host.close()
    await rm(home, { recursive: true, force: true })
  })
  const active = { sessionId: 'owner', turnId: 'active', computerTask: true, permissionMode: 'full_access',
    signal: new AbortController().signal }
  driverReady = Promise.withResolvers()
  overlayReady = Promise.withResolvers()
  const execute = (action, options) => host.tool.execute({ action, ...options }, active)
  await host.permissions.setEnabled(true)
  const [target] = (await host.permissions.list()).windows
  assert.equal(target.minimized, true)
  assert.deepEqual(JSON.parse(await execute('windows')), [])
  await host.permissions.setGrant(target.id, 'observe', true)
  assert.deepEqual(JSON.parse(await execute('windows')), [{ hwnd: first.hwnd, app: first.app, foreground: false, minimized: true }])
  await assert.rejects(execute('activate', { window: first.hwnd }), { code: 'BUDINGX_COMPUTER_003' })
  await host.permissions.setGrant(target.id, 'input', true)
  for (const [action, options] of [['snapshot'], ['screenshot'], ['key', { keys: 'End' }]]) {
    await assert.rejects(execute(action, { window: first.hwnd, ...options }), { code: 'BUDINGX_COMPUTER_006' })
  }
  assert.deepEqual(operations, [])
  await host.close()
  const evidence = JSON.parse(await host.tool.execute({ action: 'activate' }, { ...active, turnId: 'implicit-activation' }))
  assert.deepEqual(evidence.window.bounds, restored.bounds)
  assert.equal(evidence.generation, 2)
  assert.deepEqual(operations, [['perform', 'activate', iconic], ['overlay', restored.bounds],
    ['snapshot', restored], ['snapshot', restored]])
  const [allowed] = (await host.permissions.list()).windows
  assert.equal(allowed.input, true)
  assert.equal(allowed.minimized, false)

  await host.close()
  window = iconic
  allowForeground = false
  const refused = { ...active, turnId: 'refused' }
  await host.tool.execute({ action: 'windows' }, refused)
  await assert.rejects(host.tool.execute({ action: 'activate', window: first.hwnd }, refused), {
    code: 'BUDINGX_COMPUTER_006', message: /请手动切换/
  })
  assert.deepEqual(operations.slice(4), [['perform', 'activate', iconic]])
})
