import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { COMPUTER_ERROR, ComputerError } from '../../tui/dist/computer/errors.js'
import { computerAppPath } from '../../tui/dist/computer/config.js'
import { applicationBaseName, applicationPath } from '../../tui/dist/computer/application-inventory.js'
import { listMacApplications } from '../../tui/dist/computer/macos-inventory.js'
import {
  createMacComputerEngine, macComputerToolDescriptors, MacHelperClient
} from '../../tui/dist/computer/macos-engine.js'
import { createWindowsMcpToolHost } from '../../tui/dist/computer/windows-mcp.js'
import { Session } from '../../tui/dist/core/session.js'
import { encodePng } from '../../tui/dist/imaging/png.js'

const fixture = fileURLToPath(new URL('./fixtures/macos-helper-fixture.mjs', import.meta.url))
const target = {
  hwnd: '77', pid: 4242, processStartedAt: '123456', app: 'Notes', path: '/Applications/Notes.app',
  title: 'Fixture', bounds: { left: 10, top: 20, width: 300, height: 200 }, foreground: true, minimized: false
}

async function temp(t, prefix = 'macos-engine-') {
  const dir = await mkdtemp(join(tmpdir(), prefix))
  t.after(() => rm(dir, { recursive: true, force: true }))
  return dir
}

function fixtureOptions(home, extra = {}) {
  return {
    home,
    helperCommand: process.execPath,
    helperArgs: [fixture],
    dataDir: join(home, '.budingx', 'computer', 'macos'),
    requestTimeoutMs: 10_000,
    ...extra,
  }
}

async function macHost(t, flag, authorized = true, decision = 'once') {
  const home = await temp(t)
  const log = join(home, 'events')
  process.env.FIXTURE_LOG = log
  t.after(() => { delete process.env.FIXTURE_LOG })
  const engine = createMacComputerEngine(fixtureOptions(home, { helperArgs: [fixture, flag] }))
  const host = createWindowsMcpToolHost({
    home, getMode: () => 'full_access', checkPolicy: () => true, connect: engine.connect,
    nativeDriver: () => engine.driver(), launchApp: engine.launch, requestApp: async () => decision,
    overlay: () => ({ show: async () => {}, close: async () => {} }),
    permissions: { enabled: true, isAppEnabled: () => authorized,
      list: async () => ({ applications: [{ name: 'Notes', path: target.path, registered: true }], windows: [] }) }
  })
  t.after(() => host.close())
  await host.prepare()
  const ctx = { sessionId: 'mac', turnId: 'turn', permissionMode: 'full_access', signal: new AbortController().signal }
  const call = (name, args = {}) => host.tools.find(tool => tool.name === name).execute(args, ctx)
  return { call, ctx, log, ops: async () => (await readFile(log, 'utf8')).trim().split('\n').map(line => JSON.parse(line).op) }
}

test('ordinary chat never starts the macOS helper and still works after desktop startup fails', async t => {
  for (const failure of ['missing', 'exit', 'timeout']) {
    const home = await temp(t)
    const engine = createMacComputerEngine(fixtureOptions(home, {
      helperCommand: failure === 'missing' ? join(home, 'missing-helper') : process.execPath,
      helperArgs: ['-e', failure === 'exit' ? 'process.exit(1)' : 'setInterval(() => {}, 1000)'],
      requestTimeoutMs: 500
    }))
    let connections = 0
    const host = createWindowsMcpToolHost({
      home, getMode: () => 'full_access', checkPolicy: () => true,
      permissions: { enabled: true, hasApplications: true, isAppEnabled: () => true },
      nativeCatalog: engine.catalog, nativeDriver: engine.driver,
      connect: async signal => { connections++; return engine.connect(signal) }
    })
    const requests = []
    const session = new Session({
      tools: [...host.tools],
      approval: { request: async () => ({ outcome: 'deny', via: 'policy' }) },
      resolveComputerCapability: () => ({ supported: true, enabled: true, hasApplications: true, platform: host.platformLabel }),
      prepareComputerTools: async (signal, context) => {
        await host.prepare(signal, context)
        return host.tools
      },
      permissionPolicy: { getMode: () => 'full_access', decide: () => ({ action: 'allow' }) },
      resolveSnapshot: () => ({ model: 'fixture', modelId: 'fixture', baseUrlHost: 'fixture', capabilities: { tools: true } }),
      provider: { async *stream(request) {
        requests.push(request)
        yield { type: 'text_delta', text: 'ok' }
        yield { type: 'message_completed', finishReason: 'stop' }
      } }
    })
    t.after(async () => { session.dispose(); await host.close() })
    const chat = () => new Promise(resolve => {
      const off = session.on(event => {
        if (event.type === 'turn_finalized') { off(); resolve(event.outcome) }
      })
      session.submit('普通聊天')
    })
    assert.equal(await chat(), 'completed')
    assert.equal(connections, 0)
    assert.equal(host.platformLabel, 'macOS')
    assert.ok(requests[0].tools.some(tool => tool.name === 'computer_snapshot'))
    await assert.rejects(host.tools.find(tool => tool.name === 'Computer').execute({ action: 'observe' }, {
      sessionId: session.id, turnId: 'desktop', permissionMode: 'full_access', signal: new AbortController().signal
    }), { code: failure === 'timeout' ? COMPUTER_ERROR.ACTION_TIMEOUT : COMPUTER_ERROR.HELPER_CRASHED })
    assert.equal(await chat(), 'completed')
    assert.equal(connections, 1)
    assert.ok(requests[1].tools.some(tool => tool.name === 'computer_snapshot'))
  }
})

test('macOS missing AX is diagnosed before observing the window', async t => {
  const { call, ops } = await macHost(t, '--no-ax')
  await assert.rejects(call('Computer', { action: 'observe', app: 'Notes' }), { code: 'BUDINGX_COMPUTER_019', message: /辅助功能/ })
  assert.ok(!(await ops()).some(op => ['hasProtectedContent', 'activate_window', 'snapshot'].includes(op)))
})

test('macOS denied app request cannot launch, capture or input on a later attempt', async t => {
  const { call, ops } = await macHost(t, '--cold', false, 'deny')
  for (let i = 0; i < 2; i++)
    await assert.rejects(call('Computer', { action: 'observe', app: 'Notes' }), { code: COMPUTER_ERROR.APP_NOT_AUTHORIZED })
  assert.ok((await ops()).every(op => op === 'ping' || op === 'windows'))
})

test('macOS distinguishes screen recording from event posting and does not dispatch denied actions', async t => {
  const home = await temp(t)
  const engine = flag => createMacComputerEngine(fixtureOptions(home, { helperArgs: [fixture, flag] }))
  for (const [flag, name, args, code] of [
    ['--no-screen', 'computer_screenshot', {}, 'BUDINGX_COMPUTER_020'],
    ['--no-post', 'computer_click', { x: 40, y: 50 }, 'BUDINGX_COMPUTER_021']
  ]) {
    const peer = await engine(flag).connect()
    t.after(() => peer.close())
    await assert.rejects(peer.callTool(name, { ...args, _budingx_target: target }), { code })
  }
})

test('macOS helper protocol rechecks protection after a single off-Space activation before snapshot', async t => {
  const { call, ops, log } = await macHost(t, '--off-space')
  await call('Computer', { action: 'observe', app: 'Notes' })
  const steps = await ops()
  const activation = steps.indexOf('activate_window')
  const snapshot = steps.indexOf('snapshot')
  assert.equal(steps.filter(op => op === 'activate_window').length, 1)
  const events = (await readFile(log, 'utf8')).trim().split('\n').map(JSON.parse)
  assert.equal(events.find(row => row.op === 'activate_window').params.offScreen, true)
  assert.ok(steps.slice(0, activation).includes('hasProtectedContent'))
  assert.ok(snapshot > activation && steps.slice(activation + 1, snapshot).includes('hasProtectedContent'))
})

test('macOS background wait checks only the selected window without activating or enabling input', async t => {
  const { call, ops } = await macHost(t, '--background')
  await call('Computer', { action: 'windows' })
  await call('Computer', { action: 'select', window: '77' })
  const wait = query => call('computer_wait_for', { condition: 'window', query, timeoutMs: 100, intervalMs: 50 })
  await assert.rejects(wait('Another document'), { code: COMPUTER_ERROR.ACTION_TIMEOUT })
  assert.equal(JSON.parse(await wait('Fixture')).verification, 'observed')
  await assert.rejects(call('computer_keypress', { keys: ['enter'] }), { code: COMPUTER_ERROR.FOCUS_CHANGED })
  assert.ok(!(await ops()).some(op => ['activate_window', 'keypress', 'snapshot'].includes(op)))
})

test('macOS once approval matches mixed-case bundle and cold launch reports a window inventory recovery', async t => {
  const { call, ops } = await macHost(t, '--empty', false)
  await assert.rejects(call('Computer', { action: 'observe', app: 'Notes' }), { code: 'BUDINGX_COMPUTER_023', message: /list_windows/ })
  await assert.rejects(call('computer_snapshot'), { code: 'BUDINGX_COMPUTER_022' })
  assert.equal((await ops()).filter(op => op === 'launch').length, 1)
})

test('macOS cold start is restricted to the approved bundle and rechecks its window', async t => {
  const { call, ops } = await macHost(t, '--cold', false)
  const result = await call('Computer', { action: 'observe', app: 'Notes' })
  assert.equal(JSON.parse(result).windowObservation.hwnd, '77')
  const actions = await ops()
  assert.equal(actions.filter(op => op === 'launch').length, 1)
  assert.ok(actions.lastIndexOf('windows') > actions.indexOf('launch'))
  const engine = createMacComputerEngine(fixtureOptions(await temp(t)))
  await assert.rejects(engine.launch({ path: '/Applications/Notes.app' }), { code: COMPUTER_ERROR.TARGET_DENIED })
})

test('Computer offers only actions supported by the desktop backend before connecting', () => {
  for (const platformLabel of ['Windows', 'macOS']) {
    const host = createWindowsMcpToolHost({
      permissions: { enabled: true, isAppEnabled: () => true },
      getMode: () => 'full_access', checkPolicy: () => true,
      nativeCatalog: { platformLabel, tools: [] }
    })
    const coordinator = host.tools[0]
    const fields = coordinator.parameters.properties
    assert.ok(fields.action.enum.includes('observe'))
    for (const action of ['open_conversation', 'prepare_attachment', 'select_attachment', 'resolve_file', 'file_dialog_select']) {
      assert.equal(fields.action.enum.includes(action), platformLabel === 'macOS')
      assert.equal(coordinator.summary.includes(action), platformLabel === 'macOS')
    }
    assert.equal('fileName' in fields, platformLabel === 'macOS')
    assert.equal('directory' in fields, platformLabel === 'macOS')
    assert.equal('contact' in fields, platformLabel === 'macOS')
    if (platformLabel === 'macOS') {
      assert.doesNotMatch(coordinator.summary, /请用户|手动置前|手动切换/)
      assert.match(fields.action.description, /prepare_attachment 必传 fileName 和 contact/)
      assert.match(coordinator.summary, /"action":"observe","window"/)
    }
  }
})

test('macOS tool surface uses the shared neutral names and schema shape', () => {
  const descriptors = macComputerToolDescriptors()
  assert.equal(descriptors.length, 21)
  for (const tool of descriptors) {
    assert.match(tool.name, /^computer_[a-z_]+$/)
    assert.doesNotMatch(tool.name, /windows|macos|darwin/i)
    assert.doesNotMatch(tool.description ?? '', /Windows|macOS|mac os/i)
    assert.equal(tool.inputSchema.type, 'object')
  }
  for (const short of ['snapshot', 'screenshot', 'click', 'type_text']) {
    assert.ok(descriptors.some(tool => tool.name === 'computer_' + short), short)
  }
  assert.deepEqual(descriptors.find(tool => tool.name === 'computer_click').inputSchema.properties.dispatch.enum,
    ['auto', 'foreground'])
  assert.doesNotMatch(new ComputerError(COMPUTER_ERROR.UNSUPPORTED).message, /Windows/)
  assert.doesNotMatch(new ComputerError(COMPUTER_ERROR.TARGET_DENIED).message, /UAC/)
})

test('helper protocol maps targets, paths and action results without an upstream dependency', async t => {
  const home = await temp(t)
  const log = join(home, 'helper.log')
  process.env.FIXTURE_LOG = log
  t.after(() => { delete process.env.FIXTURE_LOG })
  const engine = createMacComputerEngine(fixtureOptions(home))
  const connection = await engine.connect()
  t.after(() => connection.close())
  assert.equal(connection.tools.length, 21)
  const snapshot = await connection.callTool('computer_snapshot', { includeScreenshot: false, _budingx_target: target })
  const meta = JSON.parse(snapshot.content[0].text)
  assert.equal(meta.ok, true)
  assert.equal(meta.windowObservation.hwnd, '77')
  const drag = await connection.callTool('computer_drag', {
    path: [{ x: 30, y: 40 }, { x: 50, y: 60 }], _budingx_target: target
  })
  assert.equal(JSON.parse(drag.content[0].text).ok, true)
  const activate = await connection.callTool('BudingxActivate', { _budingx_target: target })
  assert.equal(JSON.parse(activate.content[0].text).ok, true)
  const wait = await connection.callTool('computer_wait', { milliseconds: 1, _budingx_target: target })
  assert.deepEqual(JSON.parse(wait.content[0].text), { ok: true, action: 'wait', milliseconds: 1 })
  const lines = (await readFile(log, 'utf8')).trim().split('\n').map(line => JSON.parse(line))
  const snap = lines.find(entry => entry.op === 'snapshot')
  assert.equal(snap.params.windowId, 77)
  assert.equal(snap.params.appPath, '/Applications/Notes.app')
  const dragged = lines.find(entry => entry.op === 'drag')
  assert.deepEqual(dragged.params.path, [{ x: 30, y: 40 }, { x: 50, y: 60 }])
  assert.equal(lines.find(entry => entry.op === 'activate_window')?.params.windowId, 77)
})

test('helper errors map to stable product error codes and missing targets fail closed', async t => {
  const home = await temp(t)
  const engine = createMacComputerEngine(fixtureOptions(home))
  const connection = await engine.connect()
  t.after(() => connection.close())
  await assert.rejects(connection.callTool('computer_click', { x: 30, y: 40 }), { code: COMPUTER_ERROR.NO_WINDOW })
  await assert.rejects(connection.callTool('computer_unknown', { _budingx_target: target }), { code: COMPUTER_ERROR.TARGET_DENIED })
  process.env.FIXTURE_FAIL = 'permission'
  const denied = await engine.connect()
  t.after(() => denied.close())
  await assert.rejects(denied.callTool('computer_snapshot', { _budingx_target: target }), { code: COMPUTER_ERROR.PERMISSION_MODE })
  delete process.env.FIXTURE_FAIL
})

test('helper timeout or abort stops the child and rejects pending work', async t => {
  const home = await temp(t)
  process.env.FIXTURE_HANG = 'snapshot'
  t.after(() => { delete process.env.FIXTURE_HANG })
  const client = new MacHelperClient(process.execPath, [fixture], { ...process.env }, 500)
  await client.request('ping', {})
  await assert.rejects(client.request('snapshot', {}), { code: COMPUTER_ERROR.ACTION_TIMEOUT })
  await client.close()
  const engine = createMacComputerEngine(fixtureOptions(home))
  const connection = await engine.connect()
  t.after(() => connection.close())
  const controller = new AbortController()
  const pending = connection.callTool('computer_snapshot', { _budingx_target: target }, controller.signal)
  setTimeout(() => controller.abort(), 20)
  await assert.rejects(pending, { code: COMPUTER_ERROR.STOPPED })
})

test('macOS native driver maps windows, displays and protected content', async t => {
  const home = await temp(t)
  const log = join(home, 'events')
  process.env.FIXTURE_LOG = log
  t.after(() => { delete process.env.FIXTURE_LOG })
  const engine = createMacComputerEngine(fixtureOptions(home))
  const driver = engine.driver()
  t.after(() => driver.close())
  const windows = await driver.windows()
  assert.deepEqual(windows, [{ ...target, mainWindow: true, onScreen: true }])
  assert.equal((await driver.inspectWindow(target)).title, 'Fixture')
  assert.equal(await driver.inspectWindow({ ...target, processStartedAt: 'old' }), undefined)
  const checks = (await readFile(log, 'utf8')).trim().split('\n').map(JSON.parse).filter(row => row.op === 'windows')
  assert.deepEqual(checks.map(row => row.params.pid), [undefined, target.pid, target.pid])
  assert.equal(await driver.hasProtectedContent(target), false)
  const displays = await driver.displays()
  assert.deepEqual(displays[0].bounds, { left: 0, top: 0, width: 1440, height: 900 })
  assert.equal(displays[0].scale, 2)
  await driver.close()
})

test('product host exposes neutral tool names and reuses authorization with the macOS backend', async t => {
  const home = await temp(t)
  process.env.FIXTURE_LOG = join(home, 'helper.log')
  t.after(() => { delete process.env.FIXTURE_LOG })
  const engine = createMacComputerEngine(fixtureOptions(home))
  const host = createWindowsMcpToolHost({
    home,
    permissions: {
      enabled: true, isAppEnabled: path => path === '/Applications/Notes.app',
      revision: 0, onRevoke: undefined, hasApplications: true,
      list: async () => ({ applications: [{ id: '/Applications/Notes.app', name: 'Notes', path: '/Applications/Notes.app', registered: true, enabled: true }], windows: [] })
    },
    getMode: () => 'full_access', checkPolicy: () => true,
    connect: engine.connect,
    nativeDriver: () => engine.driver(),
    overlay: () => ({ show: async () => {}, close: async () => {} }),
  })
  t.after(() => host.close())
  await host.prepare()
  const names = host.tools.map(tool => tool.name).sort()
  assert.equal(names[0], 'Computer')
  assert.ok(names.includes('computer_snapshot'))
  assert.ok(names.includes('computer_click'))
  assert.ok(!names.some(name => name.startsWith('windows_computer_use_')))
  const ctx = { sessionId: 's', turnId: 't', permissionMode: 'full_access', signal: new AbortController().signal }
  const snapshot = await host.tools.find(tool => tool.name === 'computer_snapshot').execute({ includeScreenshot: false }, ctx)
  assert.equal(JSON.parse(snapshot).ok, true)
  const click = await host.tools.find(tool => tool.name === 'computer_click').execute({ x: 40, y: 50 }, ctx)
  assert.equal(JSON.parse(click).ok, true)
  await assert.rejects(host.tools.find(tool => tool.name === 'computer_click').execute({ x: 1500, y: 50 }, ctx), {
    code: COMPUTER_ERROR.TARGET_DENIED
  })
})

test('macOS app paths use .app bundle identity and exclude terminals and self', () => {
  assert.equal(computerAppPath('/Applications/Notes.app', 'darwin'), '/Applications/Notes.app')
  assert.equal(computerAppPath('/Applications/Notes.app/Contents/MacOS/Notes', 'darwin'), undefined)
  assert.equal(computerAppPath('Notes', 'darwin'), undefined)
  assert.equal(computerAppPath('C:\\Notes.exe', 'darwin'), undefined)
  assert.equal(applicationPath('/Applications/Notes.app', 'darwin'), '/Applications/Notes.app')
  assert.equal(applicationPath('/Applications/Terminal.app', 'darwin'), undefined)
  assert.equal(applicationPath('/System/Applications/Utilities/Terminal.app', 'darwin'), undefined)
  assert.equal(applicationBaseName('/Applications/Notes.app'), 'notes')
})

test('macOS app inventory scans bundles, merges running apps and filters excluded terminals', async t => {
  const home = await temp(t, 'macos-apps-')
  const root = join(home, 'Applications')
  await mkdir(join(root, 'Notes.app', 'Contents'), { recursive: true })
  await mkdir(join(root, 'Terminal.app'), { recursive: true })
  await mkdir(join(root, 'Folder'), { recursive: true })
  await writeFile(join(root, 'Folder', 'Extra.app'), 'not a directory')
  await mkdir(join(home, 'Other', 'RunningOnly.app'), { recursive: true })
  const apps = listMacApplications(home, [
    { name: 'Notes', path: join(root, 'Notes.app'), bundleId: 'com.apple.Notes' },
    { name: 'RunningOnly', path: join(home, 'Other', 'RunningOnly.app') }
  ], [root])
  assert.deepEqual(apps.map(app => app.name), ['Notes', 'RunningOnly'])
  const notes = apps.find(app => app.name === 'Notes')
  assert.equal(notes.running, true)
  assert.equal(notes.registered, true)
  assert.equal(notes.packageId, 'com.apple.Notes')
})

test('macOS engine provenance, licenses and packaged file list are complete', async () => {
  const engineRoot = new URL('../macos/engine/', import.meta.url)
  const manifest = JSON.parse(await readFile(new URL('sources.json', engineRoot), 'utf8'))
  const licenses = ['LICENSE', 'Dependencies/AXorcist/LICENSE',
    'Dependencies/swift-algorithms/LICENSE.txt', 'Dependencies/swift-log/LICENSE.txt']
  for (const file of licenses) {
    const data = await readFile(new URL(file, engineRoot))
    assert.ok(data.length > 100, file)
  }
  for (const file of ['Package.swift', 'Helper/Sources/BudingxComputerHelper.swift', 'Helper/Sources/TaskOverlay.swift',
    'Helper/Tests/OverlayTests.swift', 'Helper/Tests/ObservationTests.swift', 'LICENSE']) {
    const hash = createHash('sha256').update(readFileSync(new URL(file, engineRoot))).digest('hex')
    assert.equal(manifest.files[file], hash, file)
  }
  assert.equal(manifest.upstream.commit, '67080734f7e5b18527092e284fcdb2f8b013c0dd')
  for (const path of Object.keys(manifest.files).filter(path => path.endsWith('Package.swift'))) {
    const file = new URL(path, engineRoot)
    const source = await readFile(file, 'utf8')
    for (const declaration of source.matchAll(/\.package\s*\(([^)]*)\)/g)) {
      const local = declaration[1].match(/^\s*path:\s*"([^"]+)"\s*$/)
      assert.ok(local, path + ' must use local Swift packages')
      const dependency = new URL(local[1] + '/Package.swift', file)
      assert.ok(dependency.href.startsWith(engineRoot.href), path)
      assert.ok(Object.hasOwn(manifest.files, dependency.href.slice(engineRoot.href.length)), dependency.href)
    }
  }
  const notices = readFileSync(new URL('../../../THIRD-PARTY-NOTICES.md', import.meta.url), 'utf8')
  assert.match(notices, /Peekaboo/)
  const files = readFileSync(new URL('../../../scripts/computer-engine-files.mjs', import.meta.url), 'utf8')
  assert.match(files, /budingx-computer-helper/)
})

test('window waits require the selected window and its process generation', async t => {
  const peer = await createMacComputerEngine(fixtureOptions(await temp(t))).connect()
  t.after(() => peer.close())
  const wait = async selection => JSON.parse((await peer.callTool('computer_wait_for', {
    condition: 'window', query: 'Fixture', timeoutMs: 100, intervalMs: 50, _budingx_target: selection
  })).content[0].text)
  assert.equal((await wait(target)).verification, 'observed')
  for (const change of [{ hwnd: '88' }, { pid: 42 }, { processStartedAt: '234' }, { path: '/Other.app' }]) {
    assert.equal((await wait({ ...target, ...change })).timedOut, true)
  }
})

test('incomplete OCR cannot establish disappearance', async t => {
  const peer = await createMacComputerEngine(fixtureOptions(await temp(t))).connect()
  t.after(() => peer.close())
  const result = await peer.callTool('computer_wait_for', {
    condition: 'text', query: 'partial', appear: false, timeoutMs: 100, intervalMs: 50, _budingx_target: target
  })
  assert.equal(JSON.parse(result.content[0].text).conclusive, false)
})

test('macOS all native descriptors accept a valid request through the helper adapter', async t => {
  const peer = await createMacComputerEngine(fixtureOptions(await temp(t))).connect()
  t.after(() => peer.close())
  const point = { x: 30, y: 40 }
  const element = { elementId: 'e1' }
  const inputs = {
    snapshot: { includeScreenshot: false }, screenshot: {}, accessibility_tree: { maxDepth: 4 },
    find: { query: 'Save' }, element_info: element, ocr: { query: 'Hello' },
    click: point, double_click: element, move: point, drag: { path: [point, { x: 40, y: 60 }] },
    scroll: { ...point, deltaY: 120 }, type_text: { text: 'example' }, keypress: { keys: ['cmd', 'f'] },
    focus: element, invoke: { ...element, action: 'default' }, set_value: { ...element, value: '' },
    wait: { milliseconds: 1 }, wait_for: { condition: 'element', query: 'Save' },
    activate_window: {}, move_window: point, close_window: {}
  }
  for (const { name } of peer.tools) {
    const input = inputs[name.slice(9)]
    assert.ok(input, name)
    const result = await peer.callTool(name, { ...input, _budingx_target: target })
    assert.equal(JSON.parse(result.content[0].text).ok, true, name)
  }
})

test('macOS all native descriptors reject malformed arguments before dispatch with field guidance', async t => {
  const peer = await createMacComputerEngine(fixtureOptions(await temp(t))).connect()
  t.after(() => peer.close())
  const cases = {
    snapshot: { maxDepth: 13 }, accessibility_tree: { maxNodes: 0 }, screenshot: { region: [] },
    click: { x: 20 }, double_click: { elementId: 'a', x: 2, y: 4 }, move: { x: 3.5, y: 2 },
    scroll: { x: 10, y: 20, deltaY: 'down' }, drag: { path: [{ x: 10 }, { x: 20, y: 30 }] },
    type_text: { text: '' }, keypress: { keys: ['cmd+f'] }, focus: { elementId: ' ' },
    invoke: { elementId: 'a', action: 'press' }, set_value: { elementId: 'x', value: 3 },
    wait: { milliseconds: -1 }, wait_for: { condition: 'text' }, ocr: { query: 2 },
    find: { query: ' ' }, element_info: {}, activate_window: { window: '77' },
    close_window: { force: true }, move_window: { x: 12 }
  }
  assert.deepEqual(Object.keys(cases).sort(), peer.tools.map(tool => tool.name.slice(9)).sort())
  for (const [op, input] of Object.entries(cases)) {
    await assert.rejects(peer.callTool('computer_' + op, { ...input, _budingx_target: target }),
      error => error.diagnosticReason === 'invalid_parameters' && error.message.includes('computer_' + op), op)
  }
})

test('unsupported actions are rejected before dispatch even without schema validation', async t => {
  const peer = await createMacComputerEngine(fixtureOptions(await temp(t))).connect()
  t.after(() => peer.close())
  const point = { x: 30, y: 40 }
  for (const [op, args] of [
    ['drag', { path: [point, point, point] }], ['drag', { path: [point, point], button: 'right' }],
    ['double_click', { ...point, button: 'middle' }], ['click', { ...point, modifiers: ['Alt'] }],
    ['move', { elementId: 'old' }], ['keypress', { keys: ['a'], holdMs: 10 }],
    ['type_text', { text: 'a', method: 'clipboard' }]
  ]) {
    await assert.rejects(peer.callTool('computer_' + op, { ...args, _budingx_target: target }),
      error => error.code === COMPUTER_ERROR.NOT_DISPATCHED, op)
  }
})

test('chords stop on focus loss and report only acknowledged dispatches', async t => {
  const home = await temp(t)
  const log = join(home, 'keys.log')
  process.env.FIXTURE_LOG = log
  t.after(() => { delete process.env.FIXTURE_LOG })
  const peer = await createMacComputerEngine(fixtureOptions(home, { helperArgs: [fixture, '--switch-focus'] })).connect()
  t.after(() => peer.close())
  const result = await peer.callTool('computer_keypress', {
    keys: ['a'], thenKeys: [['b']], intervalMs: 0, _budingx_target: target
  })
  assert.deepEqual(JSON.parse(result.content[0].text), { ok: true, chordsSent: 1, verification: 'unconfirmed' })
  const sent = (await readFile(log, 'utf8')).trim().split('\n').map(JSON.parse).filter(row => row.op === 'keypress')
  assert.equal(sent.length, 1)
  assert.deepEqual(sent[0].params.keys, ['a'])
  assert.equal(sent[0].params.thenKeys, undefined)
})

test('text input refuses a replaced window before sending text', async t => {
  const peer = await createMacComputerEngine(fixtureOptions(await temp(t))).connect()
  t.after(() => peer.close())
  await assert.rejects(peer.callTool('computer_type_text', {
    text: 'fixture', _budingx_target: { ...target, processStartedAt: '234' }
  }), error => error.code === COMPUTER_ERROR.NOT_DISPATCHED)
  const result = await peer.callTool('computer_type_text', { text: 'fixture', _budingx_target: target })
  assert.equal(JSON.parse(result.content[0].text).ok, true)
})
test('negotiated overlay stops pending work and never forwards private window text', async t => {
  const home = await temp(t)
  const log = join(home, 'overlay.log')
  process.env.FIXTURE_LOG = log
  t.after(() => { delete process.env.FIXTURE_LOG })
  const peer = await createMacComputerEngine(fixtureOptions(home, { helperArgs: [fixture, '--stop'] })).connect()
  t.after(() => peer.close())
  let stopped = 0
  const surface = peer.overlay(() => stopped++)
  await surface.prepare()
  await surface.show({ state: 'acting', bounds: target.bounds, app: 'private' })
  await assert.rejects(peer.callTool('computer_snapshot', { _budingx_target: target }), { code: COMPUTER_ERROR.STOPPED })
  assert.equal(stopped, 1)
  await surface.close()
  await surface.close()
  await assert.rejects(surface.show({ state: 'paused', bounds: target.bounds, app: '' }))
  assert.doesNotMatch(await readFile(log, 'utf8'), /private/)
})

test('legacy helper refuses overlay with upgrade guidance and typed failures redact details', async t => {
  const home = await temp(t)
  const peer = await createMacComputerEngine(fixtureOptions(home, { helperArgs: [fixture, '--legacy'] })).connect()
  t.after(() => peer.close())
  await assert.rejects(peer.overlay(() => {}).prepare(), /更新/)
  for (const [code, expected] of [['focus', COMPUTER_ERROR.FOCUS_CHANGED], ['protected', COMPUTER_ERROR.TARGET_DENIED],
    ['no_text_receiver', COMPUTER_ERROR.NOT_DISPATCHED], ['activation', COMPUTER_ERROR.FOCUS_CHANGED], ['window_check', COMPUTER_ERROR.OPEN_MANUALLY],
    ['not_dispatched', COMPUTER_ERROR.NOT_DISPATCHED], ['overlay', COMPUTER_ERROR.NOT_DISPATCHED],
    ['input_unknown', COMPUTER_ERROR.EFFECT_UNCONFIRMED],
    ['failed', COMPUTER_ERROR.ENGINE_ERROR]]) {
    const client = new MacHelperClient(process.execPath, [fixture], { ...process.env, FIXTURE_FAIL: code })
    try {
      await assert.rejects(client.request('snapshot', {}), error => error.code === expected && !error.message.includes('fixture') &&
        (code !== 'window_check' || error.diagnosticReason === 'window_check_unavailable') &&
        (code !== 'overlay' || error.diagnosticReason === 'overlay_not_ready') &&
        (code !== 'not_dispatched' || error.diagnosticReason === 'native_refused'))
    } finally { await client.close() }
  }
})

test('hardware takeover and malformed events cancel pending work without accepting extra fields', async t => {
  for (const flag of ['--takeover', '--malformed']) {
    const peer = await createMacComputerEngine(fixtureOptions(await temp(t), { helperArgs: [fixture, '--stop', flag] })).connect()
    t.after(() => peer.close())
    const reasons = []
    const overlay = peer.overlay(() => reasons.push('stop'), () => reasons.push('takeover'))
    await overlay.show({ state: 'observing', bounds: target.bounds, app: 'Notes' })
    const code = flag === '--takeover' ? COMPUTER_ERROR.STOPPED : COMPUTER_ERROR.HELPER_CRASHED
    await assert.rejects(peer.callTool('computer_snapshot', { _budingx_target: target }), { code })
    await assert.rejects(peer.callTool('computer_click', { x: 12, y: 32, _budingx_target: target }), { code })
    assert.deepEqual(reasons, [flag === '--takeover' ? 'takeover' : 'stop'])
  }
})

test('host initiated driver shutdown cannot emit another user stop', async t => {
  const driver = createMacComputerEngine(fixtureOptions(await temp(t))).driver()
  let stops = 0
  const overlay = driver.overlay(() => stops++)
  await overlay.prepare()
  await overlay.show({ state: 'observing', bounds: target.bounds, app: 'Notes' })
  await driver.stop()
  await overlay.close()
  assert.equal(stops, 0)
})

test('macOS sheet on the same window invalidates the old frame and binds verified metadata to inputs', async t => {
  const { call, ctx, log, ops } = await macHost(t, '--sheet')
  let observation, verified
  ctx.observeAttachment = w => { observation = w }
  ctx.verifyAttachment = async (_, args, w) => { verified = w }
  await call('Computer', { action: 'observe', app: 'Notes' })
  assert.equal(observation.focusSource, 'axElement')
  assert.equal(observation.focusedSearch, true)
  await call('computer_keypress', { keys: ['enter'] })
  const result = JSON.parse(await call('computer_click', { x: 40, y: 50 }))
  assert.equal(result.observationRequired, true)
  await assert.rejects(call('computer_type_text', { text: 'test' }), { code: COMPUTER_ERROR.STALE_ELEMENT })
  await call('computer_snapshot')
  assert.equal(observation.windowRole, 'sheet')
  await call('computer_type_text', { text: 'test' })
  assert.equal(verified.filePicker, true)
  const events = (await readFile(log, 'utf8')).trim().split('\n').map(JSON.parse)
  assert.equal(events.find(row => row.op === 'keypress').params.requireSearchFocus, true)
  assert.equal(events.find(row => row.op === 'type_text').params.windowRole, 'sheet')
  assert.equal((await ops()).filter(op => op === 'click').length, 1)
})

test('macOS hit refusals retain only typed reasons and the 016 code', async () => {
  for (const reason of ['hit_window','hit_owner','hit_bounds','hit_outside','hit_missing','hit_stop','hit_sheet']) {
    const client = new MacHelperClient(process.execPath, [fixture], { ...process.env, FIXTURE_FAIL: reason })
    try {
      await assert.rejects(client.request('click', {}), { code: COMPUTER_ERROR.POINT_COVERED, diagnosticReason: reason })
    } finally { await client.close() }
  }
})

test('round 13: macOS routes a foreground coordinate click once and preserves AX element actions', async t => {
  const { call, log } = await macHost(t, '--normal')
  await call('Computer', { action: 'observe', app: 'Notes' })
  await call('computer_click', { x: 40, y: 50 })
  await call('computer_snapshot')
  await call('computer_click', { elementId: 'e1' })
  const clicks = (await readFile(log, 'utf8')).trim().split('\n').map(JSON.parse).filter(row => row.op === 'click')
  assert.deepEqual(clicks.map(c => c.params.dispatch), ['foreground', undefined])
})

test('macOS search text pins the search receiver through helper dispatch',async t=>{
  const {call,log}=await macHost(t,'--sheet')
  await call('Computer',{action:'observe',app:'Notes'})
  await call('computer_type_text',{text:'fixture'})
  const events=(await readFile(log,'utf8')).trim().split('\n').map(JSON.parse)
  assert.equal(events.find(row=>row.op==='type_text').params.requireSearchFocus,true)
})

test('a truncated AX search cannot prove element disappearance',async t=>{
  const peer=await createMacComputerEngine(fixtureOptions(await temp(t))).connect()
  t.after(()=>peer.close())
  const result=await peer.callTool('computer_wait_for',{condition:'element',query:'partial',appear:false,
    timeoutMs:100,intervalMs:50,_budingx_target:target})
  assert.equal(JSON.parse(result.content[0].text).conclusive,false)
})

test('a partial Peekaboo receipt ends a chord sequence without sending the suffix',async t=>{
  const {call,log}=await macHost(t,'--partial-chord')
  await call('Computer',{action:'observe',app:'Notes'})
  const result=JSON.parse(await call('computer_keypress',{keys:['down'],thenKeys:[['enter']]}))
  assert.equal(result.verification,'unconfirmed')
  assert.equal(result.receipt.retrySafety,'unsafe')
  const events=(await readFile(log,'utf8')).trim().split('\n').map(JSON.parse)
  assert.equal(events.filter(row=>row.op==='keypress').length,1)
})

test('partial click keeps native evidence on failures without ever replaying',async()=>{
  const client=new MacHelperClient(process.execPath,[fixture],{...process.env,FIXTURE_FAIL:'partial_click'})
  try{
    await assert.rejects(client.request('click',{}),err=>{
      assert.equal(err.code,COMPUTER_ERROR.EFFECT_UNCONFIRMED)
      assert.equal(err.engineReceipt.state,'partial')
      return true
    })
  }finally{await client.close()}
})

test('only host metadata can authorize a single Go to Folder chord on an unclassified sheet',async t=>{
  const {call,ctx,log}=await macHost(t,'--sheet')
  await call('Computer',{action:'observe',app:'Notes'})
  await call('computer_click',{x:40,y:50})
  await call('computer_snapshot')
  const keys=['cmd','shift','g']
  await assert.rejects(call('computer_keypress',{keys,attachmentNavigation:true}))
  await call('computer_snapshot')
  ctx.verifyAttachment=async()=>({attachmentNavigation:true})
  await call('computer_keypress',{keys})
  const events=(await readFile(log,'utf8')).trim().split('\n').map(JSON.parse)
  const posted=events.filter(row=>row.op==='keypress')
  assert.equal(posted.length,1)
  assert.equal(posted[0].params.attachmentNavigation,true)
  assert.deepEqual(posted[0].params.keys,keys)
})

test('round 9: private file selection forwards a host-authorized picker and never exposes a raw path tool',async t=>{
  const peer=await createMacComputerEngine(fixtureOptions(await temp(t))).connect()
  t.after(()=>peer.close())
  assert.ok(!peer.tools.some(tool=>tool.name.includes('select_attachment')))
  const path='/fixture/sample.txt'
  const bound={...target,attachmentNavigation:true,windowRole:'sheet',filePicker:true}
  for(const change of [{attachmentNavigation:false},{filePicker:false},{foreground:false}])
    await assert.rejects(peer.callTool('BudingxSelectAttachment',{path,_budingx_target:{...bound,...change}}),
      {code:COMPUTER_ERROR.NOT_DISPATCHED})
  const response=await peer.callTool('BudingxSelectAttachment',{path,_budingx_target:bound})
  const receipt=JSON.parse(response.content[0].text)
  assert.equal(receipt.fileSelected,true)
  assert.equal(receipt.receipt.retrySafety,'unsafe')
  assert.ok(!response.content[0].text.includes(path))
})
