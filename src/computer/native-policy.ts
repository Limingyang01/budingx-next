import { actionKey } from './action-state.js'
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
  const element = typeof input.elementId === 'string' && input.elementId.trim().length > 0
  if (['click', 'double_click', 'move'].includes(short) && !element && !('x' in input)) deny()
  if (['set_value', 'focus', 'invoke'].includes(short) && !element) deny()
  if (short === 'set_value' && typeof input.value !== 'string') deny()
  if (short === 'type_text' && (typeof input.text !== 'string' || !input.text.length)) deny()
  if (short === 'keypress' && (!Array.isArray(input.keys) || !input.keys.length ||
      input.keys.some(key => typeof key !== 'string' || !key.trim()))) deny()
  if (short === 'move_window') {
    if (!Number.isSafeInteger(input.x) || !Number.isSafeInteger(input.y)) deny()
  } else if ('x' in input || 'y' in input) point(input)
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

export function nativeIntent(short: string, input: Record<string, unknown>) {
  switch (short) {
    case 'type_text': return actionKey(JSON.stringify([short, input.text]))
    case 'set_value': return actionKey(JSON.stringify([short, input.elementId, input.value]))
    case 'keypress': return actionKey(JSON.stringify([short, input.keys, input.thenKeys ?? []]).toLowerCase())
    case 'invoke': return actionKey(JSON.stringify([short, input.elementId, input.action ?? 'default']))
    case 'click':
    case 'double_click': return actionKey(JSON.stringify([short, input.elementId, input.x, input.y, input.button ?? 'left']))
  }
}
