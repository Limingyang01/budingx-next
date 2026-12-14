import type { Rectangle } from './driver.js'
import { ComputerError, COMPUTER_ERROR } from './errors.js'

export const nativeReads = new Set(['snapshot', 'screenshot', 'find', 'element_info', 'ocr', 'wait', 'wait_for', 'accessibility_tree'])
export const observesWindow = new Set(['snapshot', 'screenshot', 'accessibility_tree'])
const reserved = new Set(['nativeWindowHandle', 'processId', 'windowTitle', 'activate', 'browserTab', 'desktop',
  'observationToken', 'testCase', 'experience', 'steps', 'plan', 'task', 'scope', 'captureWindow', 'treeDeltaBase'])

export function visibleSchema(schema: unknown) {
  const original = schema as { properties?: Record<string, unknown> }
  return { ...original, properties: Object.fromEntries(Object.entries(original?.properties ?? {})
    .filter(([key]) => !reserved.has(key) && !key.startsWith('_'))) }
}

export function scopedInput(short: string, raw: Record<string, unknown>, bounds: Rectangle, vision?: boolean) {
  const input = { ...raw }
  const deny = (): never => { throw new ComputerError(COMPUTER_ERROR.TARGET_DENIED, '禁止扩大窗口范围或使用无效坐标') }
  for (const key of Object.keys(input)) {
    if (key === 'scope' && input.scope === 'active_window' || key === 'captureWindow' && input.captureWindow === true) continue
    if (reserved.has(key) || key.startsWith('_')) deny()
  }
  function point(value: unknown) {
    const { x, y } = (value ?? {}) as { x: number; y: number }
    if (!Number.isSafeInteger(x) || !Number.isSafeInteger(y) || x < bounds.left || y < bounds.top ||
        x >= bounds.left + bounds.width || y >= bounds.top + bounds.height) deny()
  }
  if (typeof input.elementId === 'string' && /^uia:root(?:\.|$)/i.test(input.elementId)) deny()
  if (input.dispatch === 'background' || input.method === 'background' || input.focusMode === 'main') deny()
  if ('x' in input || 'y' in input) point(input)
  if (short === 'drag') {
    if (!Array.isArray(input.path) || input.path.length < 2) return deny()
    input.path = input.path.map(item => { point(item); return { x: item.x, y: item.y } })
  }
  if (short === 'snapshot') input.captureWindow = true
  if (vision === false) {
    if (short === 'screenshot') throw new ComputerError(COMPUTER_ERROR.CAPTURE_FAILED, '当前模型不支持截图')
    if (short === 'snapshot' || short === 'ocr') input.includeScreenshot = false
  }
  return input
}
