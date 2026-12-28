import type { ToolResult } from '../core/tools.js'
import { ComputerError, COMPUTER_ERROR } from './errors.js'

export function validateObservation(result: ToolResult, vision?: boolean, target?: { hwnd: string; pid: number }) {
  const fail = (): never => { throw new ComputerError(COMPUTER_ERROR.CAPTURE_FAILED, '观察来源或窗口状态无法确认') }
  const text = typeof result === 'string' ? result : result.text
  let data
  try { data = JSON.parse(text) } catch { return fail() }
  if (!data || typeof data !== 'object' || data.ok === false || data.degraded || data.targetResponsive === false ||
      data.occludedPossible || data.source === 'desktop' || data.scope === 'desktop' || data.captureError ||
      data.budget?.fullResultPath || data.image) fail()
  const observed = data.windowObservation
  if (observed && target && (String(observed.hwnd) !== target.hwnd || observed.processId !== target.pid)) fail()
  const shot = data.screenshot
  if (shot && (shot.path || shot.occludedPossible || shot.minimized || shot.windowCaptureFailed ||
      !['printwindow', 'window'].includes(shot.method))) fail()
  if (typeof result !== 'string' && result.images?.length && (!shot || vision === false)) fail()
}
