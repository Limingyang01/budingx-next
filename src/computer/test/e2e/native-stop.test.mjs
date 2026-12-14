import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import test from 'node:test'
import { createWincuConnector } from '../../../tui/dist/tui/computer-mcp.js'

// No desktop capture or input. Use the packaged Windows wait worker to exercise
// the cancellation protocol without interacting with any real application.
test('stopping a long local wait closes the engine in less than a second', {
  skip: process.platform !== 'win32', timeout: 60000
}, async t => {
  const home = await mkdtemp(join(tmpdir(), 'budingx-stop-'))
  t.after(() => rm(home, { recursive: true, force: true }))
  const connection = await createWincuConnector(home)()
  t.after(() => connection.close())
  const wait = (milliseconds, signal) => connection.callTool('windows_computer_use_wait',
    { milliseconds, _budingx_target: { hwnd: '1', pid: 1 } }, signal)
  await wait(1)
  const controller = new AbortController()
  let settled = false
  const pending = wait(30000, controller.signal).catch(error => error).finally(() => { settled = true })
  await delay(120)
  assert.equal(settled, false)
  const start = performance.now()
  controller.abort()
  await connection.close()
  assert.ok(await pending instanceof Error)
  const elapsed = performance.now() - start
  t.diagnostic('cancel to local server exit ' + Math.round(elapsed) + ' ms')
  assert.ok(elapsed < 1000)
})
