import assert from 'node:assert/strict'
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { createComputerToolHost } from '../../tui/dist/computer/tools.js'

const bounds = { left: 10, top: 20, width: 640, height: 480 }
const target = {
  hwnd: '20301', pid: 250, processStartedAt: '2026-12-08T12:01:00Z',
  app: 'fixture', path: 'C:\\fixture.exe', title: 'private window title', bounds, foreground: true
}
const edit = {
  label: '1', name: 'Note', controlType: 'Edit', automationId: 'note',
  bounds, isEnabled: true, isPassword: false, patterns: ['Value'], value: ''
}

async function setup(t) {
  const home = await mkdtemp(join(tmpdir(), 'budingx-sp013-policy-'))
  const calls = []
  const screen = {
    target, controls: [edit], fail: false, mode: 'full_access',
    generation: 0, text: '', stopped: false, imageData: 'dGVzdA==', denyPath: false
  }
  const controller = new AbortController()
  const driver = {
    displays: async () => [],
    windows: async () => [screen.target],
    snapshot: async () => {
      if (screen.fail) throw new Error('fixture observation failed')
      return { window: screen.target, generation: ++screen.generation,
        elements: screen.controls.map(control => control.label === '1' ? { ...control, value: screen.text } : control) }
    },
    screenshot: async () => {
      calls.push('screenshot')
      return { frameId: '00000000-0000-0000-0000-000000000001', bounds,
        mediaType: 'image/png', data: screen.imageData, width: 320, height: 240 }
    },
    perform: async (_window, operation) => {
      calls.push(operation.kind)
      if (operation.kind === 'type') screen.text = operation.text
      if (screen.fail && operation.kind === 'click') throw new Error('fixture fails after input')
    },
    launch: async () => calls.push('launch'),
    stop: async () => { screen.stopped = true },
    close: async () => { screen.stopped = true }
  }
  const host = createComputerToolHost({
    home, getMode: () => screen.mode, checkPolicy: path => !(screen.denyPath && path === target.path),
    authorization: 'task',
    platform: 'win32', driver: () => driver,
    overlay: () => ({ show: async () => {}, close: async () => {} })
  })
  await host.permissions.setEnabled(true)
  const context = {
    sessionId: 'owner', turnId: 'turn', computerTask: true, permissionMode: 'full_access', signal: controller.signal
  }
  const call = async (action, args = {}, approve = false) => {
    const input = { action, window: target.hwnd, ...args }
    if (approve) return host.tool.prepareApproval(input, context).execute({ ...context, userApproved: true })
    return host.tool.execute(input, context)
  }
  t.after(async () => {
    await host.close()
    await rm(home, { recursive: true, force: true })
  })
  return { home, calls, screen, call, host, context, controller }
}

test('only trusted Computer turns can dispatch and discovery excludes titles', async t => {
  const { call, host, context } = await setup(t)
  await assert.rejects(host.tool.execute({ action: 'windows' }, { ...context, computerTask: false }),
    { code: 'BUDINGX_COMPUTER_002' })
  const windows = JSON.parse(await call('windows'))
  assert.deepEqual(windows, [{ app: 'fixture', hwnd: target.hwnd, foreground: true }])
})

test('observe and input grants are separate; typing is verified and input is hashed in the journal', async t => {
  const { call, calls, home, screen } = await setup(t)
  await call('windows')
  await assert.rejects(call('screenshot'), { code: 'BUDINGX_COMPUTER_003' })
  assert.deepEqual(calls, [])
  assert.match(await call('snapshot', {}, true), /已授权观察/)
  const snapshot = JSON.parse(await call('snapshot'))
  const args = { label: '1', generation: snapshot.generation, text: '合成专用笔记' }
  await assert.rejects(call('type', args), { code: 'BUDINGX_COMPUTER_003' })
  assert.match(await call('type', args, true), /已授权输入/)
  assert.deepEqual(calls, [])
  const result = JSON.parse(await call('type', args))
  assert.equal(result.elements[0].value, args.text)
  assert.equal(screen.text, args.text)
  const verified = JSON.parse(await call('assert', { label: '1', generation: result.generation, value_equals: args.text }))
  assert.equal(verified.ok, true)
  const root = join(home, '.budingx', 'computer', 'sessions')
  const [id] = await readdir(root)
  const journal = await readFile(join(root, id, 'journal.jsonl'), 'utf8')
  assert.match(journal, /"inputSha256":"[a-f0-9]{64}"/)
  assert.ok(!journal.includes(args.text))
  assert.ok(!journal.includes(target.title))
})

test('a stale identity invalidates approval and a password target is refused before input', async t => {
  const { call, host, context, calls, screen } = await setup(t)
  await call('windows')
  const approved = host.tool.prepareApproval({ action: 'snapshot', window: target.hwnd }, context)
  screen.target = { ...target, processStartedAt: '2026-12-08T12:02:00Z' }
  await assert.rejects(approved.execute({ ...context, userApproved: true }), { code: 'BUDINGX_COMPUTER_006' })
  await call('windows')
  screen.controls = [{ ...edit, isPassword: true }]
  await call('snapshot', {}, true)
  const snapshot = JSON.parse(await call('snapshot'))
  const args = { label: '1', generation: snapshot.generation, text: 'synthetic' }
  await call('type', args, true)
  await assert.rejects(call('type', args), { code: 'BUDINGX_COMPUTER_004' })
  assert.deepEqual(calls, [])
})

test('empty text-only capture and repeated delivery cannot result in input twice', async t => {
  const { call, host, context, calls } = await setup(t)
  await call('windows')
  await call('snapshot', {}, true)
  const observed = JSON.parse(await call('snapshot'))
  await assert.rejects(host.tool.execute({ action: 'screenshot', window: target.hwnd }, { ...context, vision: false }),
    { code: 'BUDINGX_COMPUTER_008' })
  const typed = { action: 'type', window: target.hwnd, label: '1', generation: observed.generation, text: 'unique test' }
  await call('type', typed, true)
  const reply = JSON.parse(await host.tool.execute(typed, { ...context, callId: 'once' }))
  await assert.rejects(host.tool.execute({ ...typed, generation: reply.generation }, { ...context, callId: 'once' }),
    { code: 'BUDINGX_COMPUTER_010' })
  assert.deepEqual(calls, ['type'])
})

test('a changed pixel frame invalidates a previously confirmed coordinate action', async t => {
  const { call, screen, calls } = await setup(t)
  await call('windows')
  await call('screenshot', {}, true)
  const image = await call('screenshot')
  const click = { frame: JSON.parse(image.text).frame, x: 10, y: 10 }
  await call('click', click, true)
  screen.imageData = 'Y2hhbmdlZA=='
  await assert.rejects(call('click', click, true), { code: 'BUDINGX_COMPUTER_005' })
  assert.deepEqual(calls, ['screenshot', 'screenshot'])
})

test('an executable deny still takes effect after observation and input grants', async t => {
  const { call, screen, calls } = await setup(t)
  await call('windows')
  await call('snapshot', {}, true)
  const observed = JSON.parse(await call('snapshot'))
  const type = { label: '1', generation: observed.generation, text: 'synthetic' }
  await call('type', type, true)
  screen.denyPath = true
  await assert.rejects(call('type', type), { code: 'BUDINGX_COMPUTER_004' })
  assert.deepEqual(calls, [])
})

test('an action with an unknown outcome freezes further effects and another owner cannot use its grant', async t => {
  const { call, host, context, screen, calls, controller } = await setup(t)
  await call('windows')
  await call('snapshot', {}, true)
  const snapshot = JSON.parse(await call('snapshot'))
  const args = { label: '1', generation: snapshot.generation }
  await call('click', args, true)
  await assert.rejects(host.tool.execute({ action: 'windows' }, { ...context, sessionId: 'other' }),
    { code: 'BUDINGX_COMPUTER_013' })
  screen.fail = true
  await assert.rejects(call('click', args), /fixture fails after input/)
  await assert.rejects(call('click', args), { code: 'BUDINGX_COMPUTER_010' })
  assert.deepEqual(calls, ['click'])
  controller.abort()
  await host.close()
  assert.equal(screen.stopped, true)
})
