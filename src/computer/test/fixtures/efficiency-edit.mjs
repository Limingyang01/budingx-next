import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { COMPUTER_ERROR } from '../../../tui/dist/computer/errors.js'
import { WINCU_PREFIX } from '../../../tui/dist/computer/wincu.js'
import { createWindowsMcpToolHost } from '../../../tui/dist/computer/windows-mcp.js'
import { createWincuConnector } from '../../../tui/dist/tui/computer-mcp.js'

assert.equal(process.env.WCU_BACKGROUND_DESKTOP, '1')
assert.match(process.env.BUDINGX_EDIT_DESKTOP, /^Wincu-[a-f0-9]{32}$/)
const home = process.env.BUDINGX_EDIT_HOME
const child = spawn(join(home, 'edit.exe'), { windowsHide: true, stdio: ['pipe', 'pipe', 'inherit'] })
const closed = once(child, 'close')
const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]()
async function state(command = 'read') {
  child.stdin.write(command + '\n')
  const { value: line } = await lines.next()
  assert.ok(line, 'isolated fixture did not start')
  const [hwnd, other, fields, foreground, active, focused, activations, focus, clipboard, cursor, changes, ticks, value, forms, text,
    processStartedAt, left, top, width, height, count] = line.split('|')
  return { hwnd, other, forms, text, fields: fields.split(','), changes: Number(changes), ticks: Number(ticks), value,
    protectedContent: count !== '1',
    window: { hwnd, pid: child.pid, path: join(home, 'edit.exe'), processStartedAt, app: 'edit.exe', title: 'Isolated edit',
      foreground: foreground === 'target', minimized: false,
      bounds: { left: Number(left), top: Number(top), width: Number(width), height: Number(height) } },
    stable: { foreground, active, focused, activations, focus, clipboard, cursor } }
}

async function hostScenario(initial, action) {
  const permitted = path => path === initial.window.path
  const receipts = []
  const calls = []
  const host = createWindowsMcpToolHost({
    home, getMode: () => 'full_access', checkPolicy: path => path === undefined || permitted(path),
    permissions: { enabled: true, isAppEnabled: permitted, revision: 1, list: () => [], onRevoke: () => () => {} },
    nativeDriver: () => ({
      platform: 'win32', windows: async () => [(await state()).window],
      async inspectWindow(expected) {
        const actual = (await state()).window
        assert.deepEqual(actual, expected)
        return actual
      },
      async hasProtectedContent() { return (await state()).protectedContent },
      stop() {}, close() {}
    }),
    confirmForeground: async () => assert.fail('foreground confirmation requested'),
    connect: async signal => {
      const real = await createWincuConnector(home, { isolatedDesktop: true })(signal)
      return { ...real, async callTool(name, args, callSignal) {
        const step = { name: name.slice(WINCU_PREFIX.length), keys: Object.keys(args), backgroundValue: args._budingx_target?.backgroundValue }
        calls.push(step)
        try {
          const result = await real.callTool(name, args, callSignal)
          const data = JSON.parse(result.content.find(part => part.type === 'text').text)
          step.truncated = data.truncated
          step.verification = data.verification
          step.verificationReason = data.verificationReason
          return result
        } catch (error) {
          step.error = error.message
          throw error
        }
      } }
    },
    overlay: () => ({ prepare() {}, show() {}, close() {} })
  })
  try {
    const ctx = { sessionId: 'edit-host', turnId: 'auto', computerMode: 'auto', computerTask: true, permissionMode: 'full_access',
      signal: new AbortController().signal, vision: false, desktopReceipt: receipt => receipts.push(receipt.status) }
    await host.prepare(ctx.signal, { sessionId: ctx.sessionId, turnId: ctx.turnId, mode: 'auto', continuation: false })
    const run = async (name, args) => {
      const result = await host.tools.find(tool => tool.name === name).execute(args, ctx)
      return JSON.parse(typeof result === 'string' ? result : result.text)
    }
    const handles = [initial.fields[0], initial.forms]
    const edits = observation => handles.map(handle => observation.tree.children.find(node =>
      node.controlType === 'Edit' && String(node.nativeWindowHandle) === handle))
    const ids = edits(await run('Computer', { action: 'observe' })).map(node => node.id)
    const values = ['host-native', 'host-表单']
    const steps = ids.map((elementId, index) => ({ tool: 'computer_set_value', input: { elementId, value: values[index] } }))
    const batch = await run('Computer', { action, steps })
    assert.equal(batch.ok, true, JSON.stringify({ reason: batch.stoppedReason, calls }))
    assert.equal(batch.completed, 2)
    assert.equal(batch.skipped, 0)
    assert.deepEqual(receipts, ['observed', 'observed'])
    assert.deepEqual(calls.map(step => step.name), ['snapshot', 'set_value', 'accessibility_tree', 'set_value', 'accessibility_tree'])
    assert.deepEqual(calls.filter(step => step.name === 'set_value').map(step => [step.backgroundValue, step.verification]),
      [[true, 'observed'], [true, 'observed']])
    const readback = JSON.parse(batch.observation)
    assert.equal(readback.truncated, false)
    assert.deepEqual(readback.removed, [])
    assert.equal(readback.changed.find(node => node.id === ids[1])?.name, values[1])
    const verified = await run('computer_accessibility_tree', { detailLevel: 'full' })
    assert.deepEqual(edits(verified).map(node => node.value), values)
    const actual = await state()
    assert.deepEqual([actual.value, actual.text], values)
    assert.deepEqual(actual.stable, initial.stable)
    assert.ok(actual.ticks > initial.ticks)
    console.log('Auto observe -> ' + action + ' 2/2 observed -> UIA full tree and independent fixture values matched')
  } finally {
    await host.close()
  }
}

async function engineScenario(initial, connection) {
  const target = { hwnd: initial.hwnd, pid: child.pid }
  const call = async (name, args, scope = target) => {
    const result = await connection.callTool(WINCU_PREFIX + name, { ...args, _budingx_target: scope })
    return JSON.parse(result.content.find(part => part.type === 'text').text)
  }
  async function observe(name = 'accessibility_tree', options = {}) {
    const observation = await call(name, options)
    const ids = initial.fields.map(handle => observation.tree.children.find(node => String(node.nativeWindowHandle) === handle)?.id)
    for (const id of ids) assert.match(id, /^uia:rt:/)
    return ids
  }
  const background = { ...target, backgroundValue: true }
  const write = (elementId, scope = background) => call('set_value', { elementId, value: 'verified-中文', fallbackType: false }, scope)
  const refused = { code: COMPUTER_ERROR.NOT_DISPATCHED }
  const ids = await observe('snapshot', { includeScreenshot: false })
  await assert.rejects(write(ids[0], target), refused)
  await assert.rejects(write((await observe())[0], { ...background, pid: child.pid + 1 }), refused)
  await assert.rejects(write((await observe())[0], { ...background, hwnd: initial.other }), refused)
  for (let index = 1; index < ids.length; index++) await assert.rejects(write((await observe())[index]), refused)
  for (const [lock, unlock] of [['protect', 'unprotect'], ['readonly', 'writable']]) {
    await observe()
    await state(lock)
    await assert.rejects(write(ids[0]), refused)
    await state(unlock)
  }
  await observe()
  await state('change')
  await assert.rejects(write(ids[0]), refused)
  assert.equal((await state()).value, 'Before')
  await observe()
  await state('move')
  await assert.rejects(write(ids[0]), refused)
  await observe()
  await call('accessibility_tree', { maxNodes: 1 })
  await assert.rejects(write(ids[0]), refused)
  const before = await state()
  assert.equal(before.changes, initial.changes + 1)
  assert.deepEqual(before.stable, initial.stable)
  const [edit] = await observe()
  const receipt = await write(edit)
  assert.equal(receipt.method, 'EM_REPLACESEL')
  assert.equal(receipt.verified, true, receipt.verificationReason)
  assert.equal(receipt.verification, 'observed')
  assert.doesNotMatch(JSON.stringify(receipt), /Before|verified-中文/)
  await assert.rejects(write(edit), refused)
  const after = await state()
  assert.equal(after.value, 'verified-中文')
  assert.equal(after.changes, before.changes + 1)
  assert.deepEqual(after.stable, initial.stable)
  assert.ok(after.ticks > before.ticks)
  await state('change')
  await observe('snapshot', { detailLevel: 'full', includeScreenshot: true })
  await state('rewrite')
  const uncertain = await write(edit)
  assert.equal(uncertain.verified, false)
  assert.equal(uncertain.verification, 'unconfirmed')
  const last = await state()
  assert.equal(last.value, 'normalized')
  assert.equal(last.changes, after.changes + 3)
  assert.deepEqual(last.stable, initial.stable)
  const tree = await call('accessibility_tree', { detailLevel: 'full' })
  const forms = tree.tree.children.find(node => String(node.nativeWindowHandle) === initial.forms)
  assert.equal(forms.controlType, 'Edit')
  assert.equal(forms.value, '')
  assert.ok(forms.patterns.includes('Value'))
  console.log('isolated UIA class:', forms.className)
  assert.equal((await write(forms.id)).verification, 'observed')
  const filled = await state()
  assert.equal(filled.text, 'verified-中文')
  assert.deepEqual(filled.stable, initial.stable)
  await observe()
  const focused = await state('focus')
  assert.equal(focused.stable.focused, 'False')
  await assert.rejects(write(edit), refused)
  assert.equal((await state()).changes, filled.changes)
}

let connection
try {
  const initial = await state()
  console.log('isolated foreground:', initial.stable.foreground, 'cursor:', initial.stable.cursor === 'unavailable' ? 'unavailable' : 'available')
  assert.equal(initial.stable.active, 'True')
  assert.equal(initial.stable.focused, 'True')
  const scenario = process.env.BUDINGX_EDIT_SCENARIO
  if (scenario === 'host' || scenario === 'cua') await hostScenario(initial, scenario === 'cua' ? 'run' : 'batch')
  else {
    connection = await createWincuConnector(home, { isolatedDesktop: true })()
    await engineScenario(initial, connection)
  }
  console.log('isolated ' + scenario + ' passed')
} finally {
  await connection?.close()
  child.stdin.end()
  await closed
}
