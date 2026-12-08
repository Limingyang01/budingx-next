import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { existsSync } from 'node:fs'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { WindowsComputerDriver } from '../../../tui/dist/computer/windows-driver.js'
import { decodePng } from '../../../tui/dist/imaging/png.js'

const live = process.platform === 'win32' && process.env.BUDINGX_COMPUTER_E2E === '1'

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'budingx computer t2 '))
  const child = spawn(join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'), [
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
