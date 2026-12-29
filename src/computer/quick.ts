import type { ComputerDriver, DesktopWindow } from './driver.js'
import { COMPUTER_ERROR, ComputerError } from './errors.js'

export type ComputerQuickRequest = { kind: 'screenshot' } | { kind: 'scroll'; direction: 'up' | 'down' }
type GateResult = 'wait' | 'ready' | 'cancelled'
export type QuickScrollGate = { evaluate(windows: readonly DesktopWindow[], now: number): GateResult }
export const quickScrollTimeoutMs = 5000

export function isQuickTarget(window: DesktopWindow) {
  const bounds = window.bounds
  return typeof window.foreground === 'boolean' && (window.minimized === undefined || window.minimized === false) &&
    (window.onScreen === undefined || window.onScreen === true) &&
    [window.hwnd, window.path, window.processStartedAt].every(value => typeof value === 'string' && value.length > 0) &&
    Number.isSafeInteger(window.pid) && window.pid > 0 &&
    Number.isFinite(bounds?.left) && Number.isFinite(bounds?.top) &&
    Number.isFinite(bounds?.width) && Number.isFinite(bounds?.height) && bounds.width > 0 && bounds.height > 0
}

function sameWindow(expected: DesktopWindow, actual: DesktopWindow) {
  return expected.hwnd === actual.hwnd && expected.pid === actual.pid &&
    expected.processStartedAt === actual.processStartedAt && expected.path === actual.path
}

export function matchesQuickTarget(expected: DesktopWindow, actual: DesktopWindow) {
  return isQuickTarget(expected) && isQuickTarget(actual) && sameWindow(expected, actual) &&
    actual.desktopLayout === expected.desktopLayout && actual.bounds.left === expected.bounds.left &&
    actual.bounds.top === expected.bounds.top && actual.bounds.width === expected.bounds.width &&
    actual.bounds.height === expected.bounds.height
}

export function createQuickScrollGate(target: DesktopWindow, timeoutMs = quickScrollTimeoutMs): QuickScrollGate {
  const expected = { ...target, bounds: { ...target.bounds } }
  let result: GateResult = 'wait'
  let started: number | undefined
  let last = -Infinity
  let initial: DesktopWindow | undefined
  return {
    evaluate(windows, now) {
      if (result !== 'wait') return result
      started ??= now
      const candidates = windows.filter(window => window.hwnd === expected.hwnd)
      const active = windows.filter(window => window.foreground)
      if (!Number.isFinite(now) || !Number.isFinite(timeoutMs) || now < last || now - started >= timeoutMs ||
        candidates.length !== 1 || !matchesQuickTarget(expected, candidates[0]) ||
        active.length !== 1 || !isQuickTarget(active[0])) return result = 'cancelled'
      last = now
      if (active[0] === candidates[0]) return result = 'ready'
      initial ??= { ...active[0] }
      if (!sameWindow(initial, active[0])) result = 'cancelled'
      return result
    }
  }
}

export async function quickScroll(target: DesktopWindow, direction: 'up' | 'down', signal: AbortSignal,
  driver: Pick<ComputerDriver, 'quickScroll'>): Promise<void> {
  if (signal.aborted) throw new ComputerError(COMPUTER_ERROR.STOPPED)
  if (direction !== 'up' && direction !== 'down') throw new ComputerError(COMPUTER_ERROR.INVALID_INPUT)
  if (!isQuickTarget(target)) throw new ComputerError(COMPUTER_ERROR.FOCUS_CHANGED)
  if (!driver.quickScroll) throw new ComputerError(COMPUTER_ERROR.UNSUPPORTED)
  await driver.quickScroll(target, direction, signal)
}
