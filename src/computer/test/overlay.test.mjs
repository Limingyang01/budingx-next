import assert from 'node:assert/strict'
import childProcess from 'node:child_process'
import { once, EventEmitter } from 'node:events'
import { syncBuiltinESMExports } from 'node:module'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { PassThrough } from 'node:stream'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const output = new URL('../../tui/dist/computer/', import.meta.url)
const bounds = { left: -100, top: 0, width: 200, height: 100 }

test('overlay waits for the native surface and routes Stop without a work request', async t => {
  const starts = []
  t.mock.method(childProcess, 'spawn', (_command, flags, options) => {
    const child = new EventEmitter()
    child.stdin = new PassThrough()
    child.stdout = new PassThrough()
    child.unref = () => child
    child.kill = () => child.stdin.end()
    child.stdin.once('end', () => child.emit('close', 0))
    const input = createInterface({ input: child.stdin })
    starts.push({ child, flags, input, options, firstLine: once(input, 'line') })
    return child
  })
  t.mock.property(process, 'platform', 'win32')
  syncBuiltinESMExports()
  t.after(() => {
    t.mock.restoreAll()
    syncBuiltinESMExports()
  })
  const { createComputerOverlay } = await import(new URL('overlay.js', output))
  let stops = 0
  let takeovers = 0
  const overlay = createComputerOverlay(() => { stops++ }, () => { takeovers++ })
  t.after(() => overlay.close())
  assert.equal(starts.length, 0)

  let shown = false
  const showing = overlay.show({ bounds, state: 'observing', app: '记事本', hwnd: '1234', screen: 'private' })
    .then(() => { shown = true })
  void showing.catch(() => undefined)
  const first = starts[0]
  assert.equal(first.options.windowsHide, true)
  assert.ok(first.flags.includes('-STA'))
  const [line] = await first.firstLine
  const command = JSON.parse(line)
  assert.deepEqual(command, { id: 1, bounds, state: 'observing', app: '记事本', hwnd: '1234', watchInput: true })
  assert.equal(shown, false)
  first.child.stdout.write('{"id":')
  assert.equal(shown, false)
  first.child.stdout.write('1}\r\n')
  await showing
  first.child.stdout.write('{"event":"takeover"}\n{"event":"takeover"}\n')
  assert.equal(takeovers, 1)
  assert.equal(stops, 0)

  const updateLine = once(first.input, 'line')
  const updating = overlay.show({ bounds, state: 'paused', app: '记事本' })
  assert.equal(JSON.parse((await updateLine)[0]).state, 'paused')
  first.child.stdout.write('{"id":2}\n')
  await updating
  first.child.stdout.write('{"event":"takeover"}\n')
  assert.equal(takeovers, 1)

  const resumedLine = once(first.input, 'line')
  const resumed = overlay.show({ bounds, state: 'acting', app: '记事本' })
  assert.equal(JSON.parse((await resumedLine)[0]).state, 'acting')
  first.child.stdout.write('{"id":3}\n{"event":"takeover"}\n')
  await resumed
  assert.equal(takeovers, 2)
  first.child.stdout.write('{"event":"stop"}\n{"event":"stop"}\n')
  assert.equal(stops, 1)
  await overlay.close()
  assert.equal(stops, 1)
})

test('Windows overlay helper compiles and leaves on parent EOF before creating a surface', {
  skip: process.platform !== 'win32'
}, async () => {
  const powershell = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32/WindowsPowerShell/v1.0/powershell.exe')
  const script = fileURLToPath(new URL('helper/overlay-helper.ps1', output))
  const child = childProcess.spawn(powershell, [
    '-NoProfile', '-NonInteractive', '-STA', '-ExecutionPolicy', 'Bypass', '-File', script
  ], { windowsHide: true })
  let errors = ''
  child.stderr.setEncoding('utf8').on('data', chunk => { errors += chunk })
  child.stdout.resume()
  child.stdin.end()
  const [code] = await once(child, 'close')
  assert.equal(code, 0, errors)
})
