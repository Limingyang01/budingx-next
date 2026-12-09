import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { createComputerToolHost } from '../../tui/dist/computer/tools.js'

const first = {
  hwnd: '42', pid: 42, processStartedAt: 'first', path: 'C:\\fixture.exe',
  title: 'Fixture', app: 'fixture.exe', foreground: true, bounds: { left: 0, top: 0, width: 50, height: 50 }
}
const second = { ...first, hwnd: '43', pid: 43, title: 'Unapproved', app: 'other.exe', path: 'C:\\other.exe' }

test('panel is off by default and scopes discovery and input to explicit window grants', async t => {
  const home = await mkdtemp(join(tmpdir(), 'budingx-computer-panel-'))
  let scans = 0
  const actions = []
  let generation = 0
  let windows = [first, second]
  const host = createComputerToolHost({
    home, platform: 'win32', getMode: () => 'full_access', checkPolicy: () => true,
    inventory: async () => { scans++; return [{ id: 'registered', name: 'Registered app' }] },
    driver: () => ({
      windows: async () => windows,
      snapshot: async window => ({ window, generation: ++generation, elements: [
        { label: 'edit', name: 'Draft', controlType: 'Edit', automationId: 'edit',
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
  await host.permissions.setGrant(target.id, 'observe', true)
  assert.deepEqual(JSON.parse(await host.tool.execute({ action: 'windows' }, active)).map(x => x.hwnd), ['42'])
  const snap = JSON.parse(await host.tool.execute({ action: 'snapshot', window: '42' }, active))
  const type = { action: 'type', window: '42', text: 'hello', label: 'edit', generation: snap.generation }
  await assert.rejects(host.tool.execute(type, active), { code: 'BUDINGX_COMPUTER_003' })
  assert.deepEqual(actions, [])
  await host.permissions.setGrant(target.id, 'input', true)
  await host.tool.execute(type, active)
  assert.deepEqual(actions, [['42', 'type']])
  await host.permissions.setGrant(target.id, 'observe', false)
  assert.deepEqual(JSON.parse(await host.tool.execute({ action: 'windows' }, context('after-revoke'))), [])
  await host.close()
  windows = [{ ...first, processStartedAt: 'different-process' }]
  await assert.rejects(host.permissions.setGrant(target.id, 'observe', true), { code: 'BUDINGX_COMPUTER_005' })
  await host.permissions.setEnabled(false)
  assert.equal(host.supported, false)
  assert.equal(host.permissions.enabled, false)
})
