import assert from 'node:assert/strict'
import { execFile, spawn } from 'node:child_process'
import { once } from 'node:events'
import { existsSync } from 'node:fs'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { WindowsComputerDriver } from '../../../tui/dist/computer/windows-driver.js'
import { decodePng } from '../../../tui/dist/imaging/png.js'

const live = process.platform === 'win32' && process.env.BUDINGX_COMPUTER_E2E === '1'
const minimizeLive = process.platform === 'win32' && process.env.BUDINGX_COMPUTER_MINIMIZED_E2E === '1'
const powershell = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')

async function passwordFixture(t, args = []) {
  const root = await mkdtemp(join(tmpdir(), 'budingx computer t3 '))
  let closeFixture
  t.after(async () => {
    await closeFixture?.()
    await rm(root, { recursive: true, force: true })
  })
  const path = join(root, 'PasswordWindow.exe')
  await promisify(execFile)(powershell, ['-NoProfile', '-NonInteractive', '-Command',
    'Add-Type -Path $env:BUDINGX_TEST_FIXTURE -ReferencedAssemblies System.Windows.Forms,System.Drawing -OutputType ConsoleApplication -OutputAssembly $env:BUDINGX_TEST_EXE'], {
    windowsHide: true,
    env: { ...process.env, BUDINGX_TEST_FIXTURE: fileURLToPath(new URL('../fixtures/password-window.cs', import.meta.url)),
      BUDINGX_TEST_EXE: path }
  })
  const child = spawn(path, args, { windowsHide: true })
  const closed = once(child, 'close')
  const lines = createInterface({ input: child.stdout })
  closeFixture = async () => {
    lines.close()
    child.kill()
    await closed
  }
  const [hwnd] = await Promise.race([once(lines, 'line'), closed.then(() => { throw new Error('Password fixture exited') })])
  return { hwnd, pid: child.pid }
}

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'budingx computer t2 '))
  const child = spawn(powershell, [
    '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
    '-File', fileURLToPath(new URL('../fixtures/uia-window.ps1', import.meta.url)), '-Root', root
  ], { windowsHide: true })
  const closed = new Promise(resolve => child.once('close', resolve))
  let stderr = ''
  child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk })
  const lines = createInterface({ input: child.stdout })
  t.after(async () => {
    lines.close()
    child.kill()
    await closed
    await rm(root, { recursive: true, force: true })
  })
  const [hwnd] = await Promise.race([
    once(lines, 'line'),
    closed.then(() => { throw new Error('Fixture exited: ' + stderr) })
  ])
  assert.match(hwnd, /^\d+$/)
  return { root, target: { hwnd, pid: child.pid } }
}

async function until(predicate) {
  const deadline = performance.now() + 3500
  while (!predicate() && performance.now() < deadline) await delay(10)
  assert.ok(predicate(), 'fixture did not enter WM_GETOBJECT')
}

test('real Windows helper enumerates displays, captures the isolated window and restarts on crash', {
  skip: !live, timeout: 35_000
}, async t => {
  const driver = new WindowsComputerDriver()
  t.after(() => driver.close())
  const { target } = await fixture(t)
  const displays = await driver.displays()
  assert.ok(Array.isArray(displays) && displays.some(display => display.primary && display.dpi >= 96))
  assert.equal(await driver.probeUia(target), true)
  await assert.rejects(driver.screenshot({ ...target, pid: target.pid + 1 }), { code: 'BUDINGX_COMPUTER_004' })
  const image = await driver.screenshot(target, 320)
  for (const { bounds } of displays) {
    const window = image.bounds
    const intersects = window.left < bounds.left + bounds.width && window.left + window.width > bounds.left &&
      window.top < bounds.top + bounds.height && window.top + window.height > bounds.top
    assert.equal(intersects, false, 'fixture must stay outside the visible desktop')
  }
  const data = Buffer.from(image.data, 'base64')
  assert.equal(data.subarray(0, 8).toString('hex'), '89504e470d0a1a0a')
  assert.equal(data.readUInt32BE(16), image.width)
  assert.equal(data.readUInt32BE(20), image.height)
  assert.equal(Math.max(image.width, image.height), 320)
  const { rgba } = decodePng(data)
  const center = (Math.floor(image.height / 2) * image.width + Math.floor(image.width / 2)) * 4
  assert.deepEqual([...rgba.subarray(center, center + 3)], [100, 149, 237])
  assert.match(driver.diagnostics.helperHash, /^[a-f0-9]{64}$/)
  const worker = driver.diagnostics.workerPid
  process.kill(worker)
  const recovered = await driver.displays().catch(error => {
    assert.equal(error.code, 'BUDINGX_COMPUTER_009')
    return driver.displays()
  })
  assert.deepEqual(recovered, displays)
  assert.notEqual(driver.diagnostics.workerPid, worker)
  t.diagnostic('fixture PNG ' + image.width + 'x' + image.height + ', displays=' + displays.length)
})

test('independent stop returns within 1 s while real UIA and a queued request are blocked', {
  skip: !live, timeout: 65_000
}, async t => {
  const { root, target } = await fixture(t)
  for (let trial = 1; trial <= 5; trial++) {
    for (const marker of ['entered', 'release', 'returned']) await rm(join(root, marker), { force: true })
    const driver = new WindowsComputerDriver()
    try {
      await driver.displays()
      await writeFile(join(root, 'arm'), '')
      const pending = assert.rejects(driver.probeUia(target), { code: 'BUDINGX_COMPUTER_010' })
      pending.catch(() => {})
      await until(() => existsSync(join(root, 'entered')))
      assert.match(await readFile(join(root, 'entered'), 'utf8'), /^-(25|4)$/)
      const queued = assert.rejects(driver.displays(), { code: 'BUDINGX_COMPUTER_010' })
      queued.catch(() => {})
      await Promise.resolve()
      assert.ok(!existsSync(join(root, 'returned')))
      assert.notEqual(driver.diagnostics.controlPid, driver.diagnostics.workerPid)
      const start = performance.now()
      const receipt = await driver.stop()
      const elapsed = performance.now() - start
      assert.ok(elapsed <= 1000, 'stop took ' + elapsed.toFixed(1) + ' ms')
      assert.equal(receipt.cancelled, 2)
      assert.equal(receipt.released, 0)
      assert.equal(receipt.generation, 1)
      assert.ok(!existsSync(join(root, 'returned')))
      await Promise.all([pending, queued])
      await assert.rejects(driver.displays(), { code: 'BUDINGX_COMPUTER_010' })
      t.diagnostic('trial ' + trial + ': ' + elapsed.toFixed(1) + ' ms, cancelled=2, UIA provider still blocked')
    } finally {
      await writeFile(join(root, 'release'), '')
      await driver.close()
      if (existsSync(join(root, 'entered'))) await until(() => existsSync(join(root, 'returned')))
    }
  }
})

test('a blocked worker times out without replay and a new explicit call starts a fresh worker', {
  skip: !live, timeout: 30_000
}, async t => {
  const { root, target } = await fixture(t)
  const driver = new WindowsComputerDriver({ actionTimeoutMs: 1500 })
  t.after(() => driver.close())
  await driver.displays()
  const oldWorker = driver.diagnostics.workerPid
  await writeFile(join(root, 'arm'), '')
  const timedOut = assert.rejects(driver.probeUia(target), { code: 'BUDINGX_COMPUTER_007' })
  timedOut.catch(() => {})
  await until(() => existsSync(join(root, 'entered')))
  await timedOut
  assert.ok(!existsSync(join(root, 'returned')))
  assert.ok((await driver.displays()).length > 0)
  assert.notEqual(driver.diagnostics.workerPid, oldWorker)
})

test('Windows protection reaches a password inside 40 nested panels', {
  skip: !live, timeout: 35000
}, async t => {
  const driver = new WindowsComputerDriver()
  t.after(() => driver.close())
  const fixture = await passwordFixture(t, ['--deep'])
  const target = (await driver.windows()).find(window => window.hwnd === fixture.hwnd)
  assert.ok(target)
  assert.equal(await driver.hasProtectedContent(target), true)
})

test('native discovery, isolated capture and UIA redact a synthetic password and reject stale or background targets', {
  skip: !live, timeout: 35_000
}, async t => {
  const driver = new WindowsComputerDriver()
  t.after(() => driver.close())
  const fixture = await passwordFixture(t)
  const windows = await driver.windows()
  const target = windows.find(window => window.hwnd === fixture.hwnd)
  assert.ok(target, 'the native fixture has an independently verified app identity')
  assert.equal(target.pid, fixture.pid)
  assert.match(target.processStartedAt, /^\d+$/)
  assert.equal(target.app, 'PasswordWindow.exe')
  assert.equal(target.foreground, false)
  const durations = { discovery: [], inspect: [] }
  for (let attempt = 0; attempt < 12; attempt++) {
    const start = performance.now()
    const found = (await driver.windows()).find(window => window.hwnd === target.hwnd)
    const inspectedAt = performance.now()
    const inspected = await driver.inspectWindow(target)
    durations.discovery.push(inspectedAt - start)
    durations.inspect.push(performance.now() - inspectedAt)
    assert.deepEqual(inspected, found)
  }
  await assert.rejects(driver.inspectWindow({ ...target, processStartedAt: 'stale' }), { code: 'BUDINGX_COMPUTER_004' })
  const median = values => values.toSorted((left, right) => left - right)[Math.floor(values.length / 2)].toFixed(2)
  t.diagnostic('12 paired warm lookups: list p50 ' + median(durations.discovery) +
    ' ms, single-window p50 ' + median(durations.inspect) + ' ms')
  const snapshot = await driver.snapshot(target)
  const note = snapshot.elements.find(element => element.name === 'Test note')
  const password = snapshot.elements.find(element => element.isPassword)
  assert.equal(note?.value, 'synthetic public value')
  assert.ok(note.patterns.includes('Value'))
  assert.ok(password)
  assert.equal(Object.hasOwn(password, 'value'), false)
  assert.doesNotMatch(JSON.stringify(snapshot), /synthetic password marker/)
  const limited = await driver.snapshot(target, 1)
  assert.equal(limited.elements.length, 1)
  assert.ok(limited.generation > snapshot.generation)
  await assert.rejects(driver.snapshot(target, 2001), { code: 'BUDINGX_COMPUTER_012' })
  const frame = await driver.screenshot(target)
  const { rgba } = decodePng(Buffer.from(frame.data, 'base64'))
  const x = Math.floor((password.bounds.left - frame.bounds.left + password.bounds.width / 2) * frame.width / frame.bounds.width)
  const y = Math.floor((password.bounds.top - frame.bounds.top + password.bounds.height / 2) * frame.height / frame.bounds.height)
  assert.deepEqual([...rgba.subarray((y * frame.width + x) * 4, (y * frame.width + x) * 4 + 3)], [0, 0, 0])
  await assert.rejects(driver.snapshot({ ...target, processStartedAt: '0' }), { code: 'BUDINGX_COMPUTER_004' })
  await assert.rejects(driver.snapshot({ ...target, desktopLayout: 'stale' }), { code: 'BUDINGX_COMPUTER_006' })
  await assert.rejects(driver.screenshot({ ...target, bounds: { ...target.bounds, left: target.bounds.left + 1 } }), {
    code: 'BUDINGX_COMPUTER_006'
  })
  await assert.rejects(driver.perform(target, { kind: 'click', at: { x: 0, y: 0 } }), { code: 'BUDINGX_COMPUTER_006' })
  await assert.rejects(driver.perform(target, { kind: 'activate' }), { code: 'BUDINGX_COMPUTER_006' })
  await assert.rejects(driver.launch('cmd /c echo synthetic'), { code: 'BUDINGX_COMPUTER_004' })
})

test('native helper lists a minimized taskbar fixture and verifies the outcome of restoring it', {
  skip: !minimizeLive, timeout: 30_000
}, async t => {
  const driver = new WindowsComputerDriver()
  t.after(() => driver.close())
  const fixture = await passwordFixture(t, ['--minimized'])
  const target = (await driver.windows()).find(item => item.hwnd === fixture.hwnd && item.pid === fixture.pid)
  assert.ok(target, 'the minimized fixture must be discoverable by its verified identity')
  assert.equal(target.minimized, true)
  assert.equal(target.foreground, false)
  assert.equal((await driver.inspectWindow(target)).minimized, true)
  await assert.rejects(driver.inspectWindow({ ...target, processStartedAt: '0' }), { code: 'BUDINGX_COMPUTER_004' })
  await assert.rejects(driver.perform({ ...target, pid: target.pid + 1 }, { kind: 'activate' }), { code: 'BUDINGX_COMPUTER_004' })
  await assert.rejects(driver.snapshot(target), { code: 'BUDINGX_COMPUTER_006' })
  await assert.rejects(driver.screenshot(target), { code: 'BUDINGX_COMPUTER_006' })
  await assert.rejects(driver.perform(target, { kind: 'key', keys: 'End' }), { code: 'BUDINGX_COMPUTER_006' })
  assert.equal((await driver.inspectWindow(target)).minimized, true)
  let activated = false
  try {
    await driver.perform(target, { kind: 'activate' })
    activated = true
  } catch (error) {
    assert.equal(error.code, 'BUDINGX_COMPUTER_006')
  }
  const afterward = await driver.inspectWindow(target)
  assert.equal(afterward.minimized, false, 'the fixture must be restored even if Windows refuses foreground')
  assert.equal(afterward.foreground, activated)
  if (activated) {
    const snapshot = await driver.snapshot(afterward)
    assert.ok(snapshot.elements.some(item => item.name === 'Test note'))
  }
  t.diagnostic(activated ? 'Windows allowed foreground activation' : 'Windows refused foreground activation and the helper reported it')
})

test('typing after restore follows the focused editor even when another element covers its center', {
  skip: !minimizeLive, timeout: 25_000
}, async t => {
  const root = await mkdtemp(join(tmpdir(), 'budingx-focus-regression-'))
  const path = join(root, 'FocusFixture.exe')
  const source = fileURLToPath(new URL('../fixtures/temporary-note-window.cs', import.meta.url))
  const csc = join(process.env.SystemRoot ?? 'C:\\Windows', 'Microsoft.NET', 'Framework', 'v4.0.30319', 'csc.exe')
  let child, closed
  const driver = new WindowsComputerDriver()
  t.after(async () => {
    await driver.close()
    child?.kill()
    await closed
    await rm(root, { recursive: true, force: true })
  })
  await promisify(execFile)(csc, ['/nologo', '/target:winexe', '/reference:System.Windows.Forms.dll',
    '/reference:System.Drawing.dll', '/out:' + path, source], { windowsHide: true })
  await writeFile(join(root, 'armed.txt'), '')
  child = spawn(path, [root, 'A', 'minimized-covered'])
  closed = once(child, 'close')
  const ready = join(root, 'ready.txt')
  for (let attempt = 0; attempt < 40 && !existsSync(ready); attempt++) await delay(75)
  const hwnd = await readFile(ready, 'utf8')
  let window = (await driver.windows()).find(row => row.hwnd === hwnd && row.pid === child.pid)
  assert.ok(window?.minimized)
  await driver.perform(window, { kind: 'activate' })
  window = await driver.inspectWindow(window)
  assert.equal(window.foreground, true)
  const snapshot = await driver.snapshot(window)
  const editor = snapshot.elements.find(element => element.name === 'Note text')
  assert.equal(editor?.focused, true)
  const cover = snapshot.elements.find(element => element.name === 'Non-editable cover')
  assert.ok(cover, 'the test cover must be observable')
  const at = { label: editor.label, generation: snapshot.generation }
  await assert.rejects(driver.perform(window, { kind: 'click', at }), { code: 'BUDINGX_COMPUTER_006' })
  await assert.rejects(driver.perform(window, { kind: 'type', at: { ...at, label: cover.label }, text: 'Denied target' }),
    { code: 'BUDINGX_COMPUTER_006' })
  const text = 'SP013 focused editor'
  await driver.perform(window, { kind: 'type', at, text })
  assert.equal(await readFile(join(root, 'typed.txt'), 'utf8'), text)
})
