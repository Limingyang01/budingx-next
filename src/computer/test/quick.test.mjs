import assert from 'node:assert/strict'
import test from 'node:test'
import { WindowsComputerDriver } from '../../tui/dist/computer/windows-driver.js'
import { COMPUTER_ERROR } from '../../tui/dist/computer/errors.js'
import { createQuickScrollGate, quickScroll } from '../../tui/dist/computer/quick.js'

const target = {
  hwnd: '31', pid: 50, processStartedAt: '100', path: 'C:\\fixture.exe', app: 'fixture.exe',
  title: 'fixture', bounds: { left: 0, top: 20, width: 300, height: 200 }, foreground: false, desktopLayout: 'fixture'
}
const terminal = { ...target, hwnd: '11', pid: 22, foreground: true }
const foreground = { ...target, foreground: true }

test('Windows quick scroll cannot use the ordinary scroll path without a pre-confirmation watch', async () => {
  const driver = new WindowsComputerDriver()
  await assert.rejects(driver.quickScroll(foreground, 'up', new AbortController().signal),
    { code: COMPUTER_ERROR.FOCUS_CHANGED })
  assert.equal(driver.diagnostics.workerPid, undefined)
})

test('unsupported drivers reject arming and never fall back to enumerating windows', async () => {
  const driver = new WindowsComputerDriver({ platform: 'linux' })
  await assert.rejects(driver.armQuickScroll(target, new AbortController().signal), { code: COMPUTER_ERROR.UNSUPPORTED })
  assert.equal(driver.diagnostics.workerPid, undefined)
})

test('gate accepts a foreground target, or the first switch within the deadline, exactly once', () => {
  assert.equal(createQuickScrollGate(target).evaluate([foreground], 10), 'ready')
  const gate = createQuickScrollGate(target)
  assert.equal(gate.evaluate([terminal, target], 10), 'wait')
  assert.equal(gate.evaluate([terminal, target], 20), 'wait')
  assert.equal(gate.evaluate([foreground], 5009), 'ready')
  assert.equal(gate.evaluate([], 6000), 'ready')
})

test('a transient wrong foreground, even in the same process, is irrevocable', () => {
  const gate = createQuickScrollGate(target)
  assert.equal(gate.evaluate([terminal, target], 0), 'wait')
  assert.equal(gate.evaluate([target, { ...foreground, hwnd: '32' }], 1), 'cancelled')
  assert.equal(gate.evaluate([foreground], 2), 'cancelled')
})

test('missing, ambiguous, minimized, replaced and unobservable windows fail closed', () => {
  for (const windows of [
    [], [terminal], [target], [terminal, foreground], [target, foreground],
    [target, { ...terminal, pid: 23 }], [target, { ...terminal, minimized: true }],
    ...[{ minimized: true }, { pid: 51 }, { processStartedAt: '101' }, { path: 'C:\\other.exe' },
      { onScreen: false }, { desktopLayout: 'changed' }, { bounds: { ...target.bounds, top: 22 } }]
      .map(change => [{ ...foreground, ...change }])
  ]) {
    const gate = createQuickScrollGate(target)
    assert.equal(gate.evaluate([terminal, target], 10), 'wait')
    assert.equal(gate.evaluate(windows, 11), 'cancelled')
    assert.equal(gate.evaluate([foreground], 12), 'cancelled')
  }
})

test('timeout includes the exact deadline, invalid time and backwards clocks', () => {
  for (const now of [5010, 5011, NaN, Infinity, 10]) {
    const gate = createQuickScrollGate(target)
    gate.evaluate([terminal, target], 10)
    gate.evaluate([terminal, target], 11)
    assert.equal(gate.evaluate([foreground], now), 'cancelled')
  }
  assert.equal(createQuickScrollGate(target, 0).evaluate([foreground], 0), 'cancelled')
})

test('incomplete identities and unavailable geometry cannot establish a target or initial foreground', () => {
  for (const change of [{ hwnd: '' }, { path: '' }, { pid: 0 }, { processStartedAt: '' },
    { bounds: { ...target.bounds, width: 0 } }]) {
    const incomplete = { ...foreground, ...change }
    assert.equal(createQuickScrollGate(incomplete).evaluate([incomplete], 0), 'cancelled')
    assert.equal(createQuickScrollGate(target).evaluate([target, { ...terminal, ...change }], 0), 'cancelled')
  }
})

test('quick scroll delegates one vertical step only to a guarded driver and never retries failures', async () => {
  const signal = new AbortController().signal
  const calls = []
  const driver = {
    windows() { assert.fail('cannot prove handoff by polling') },
    perform() { assert.fail('ordinary scroll can move the pointer') },
    async quickScroll(window, direction, cancellation) {
      calls.push([window, direction, cancellation])
      if (direction === 'down') throw Object.assign(new Error(), { code: COMPUTER_ERROR.POINT_COVERED })
    }
  }
  await quickScroll(target, 'up', signal, driver)
  await assert.rejects(quickScroll(target, 'down', signal, driver), { code: COMPUTER_ERROR.POINT_COVERED })
  assert.deepEqual(calls, [[target, 'up', signal], [target, 'down', signal]])
  await assert.rejects(quickScroll(target, 'left', signal, driver), { code: COMPUTER_ERROR.INVALID_INPUT })
  await assert.rejects(quickScroll(target, 'up', AbortSignal.abort(), driver), { code: COMPUTER_ERROR.STOPPED })
  await assert.rejects(quickScroll({ ...target, minimized: true }, 'up', signal, driver),
    { code: COMPUTER_ERROR.FOCUS_CHANGED })
  await assert.rejects(quickScroll(target, 'up', signal, { perform: driver.perform }), { code: COMPUTER_ERROR.UNSUPPORTED })
  assert.equal(calls.length, 2)
})
