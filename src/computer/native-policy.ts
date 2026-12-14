import { actionKey } from './action-state.js'
import type { Rectangle } from './driver.js'
import { ComputerError, COMPUTER_ERROR } from './errors.js'

export const nativeReads = new Set(['snapshot', 'screenshot', 'find', 'element_info', 'ocr', 'wait', 'wait_for', 'accessibility_tree'])
export const observesWindow = new Set(['snapshot', 'screenshot', 'accessibility_tree'])
const reserved = new Set(['nativeWindowHandle', 'processId', 'windowTitle', 'activate', 'browserTab', 'desktop',
  'observationToken', 'testCase', 'experience', 'steps', 'plan', 'task', 'scope', 'captureWindow', 'treeDeltaBase'])

export const pointerTools = new Set(['click', 'double_click', 'move', 'drag', 'scroll', 'element_info'])
export type DesktopFrame = { width: number; height: number; bounds: Rectangle }

export function visibleSchema(schema: unknown, short = '') {
  const original = schema as { properties?: Record<string, unknown> }
  const properties = Object.fromEntries(Object.entries(original?.properties ?? {})
    .filter(([key]) => !reserved.has(key) && !key.startsWith('_')))
  // The product always preserves the selected field. Advertising "main" would
  // invite an implicit refocus that the authorization boundary must refuse.
  delete properties.focusMode
  for (const key of ['method', 'dispatch']) {
    const field = properties[key] as { enum?: string[] } | undefined
    if (field?.enum) properties[key] = { ...field, enum: field.enum.filter(value => value !== 'background') }
  }
  if (short === 'type_text') properties.text = { type: 'string', minLength: 1 }
  if (pointerTools.has(short)) {
    properties.coordinateSpace = { type: 'string', enum: ['image', 'screen'],
      description: 'image = 最新截图内像素（左上角 0,0），自动换算。screen = 屏幕物理像素（默认，适用于 OCR）。' }
    for (const axis of ['x', 'y']) if (properties[axis])
      properties[axis] = { ...properties[axis] as object, description: 'Pixel in the specified coordinateSpace' }
  }
  return { ...original, properties }
}

export function scopedInput(short: string, raw: Record<string, unknown>, bounds: Rectangle, vision?: boolean, frame?: DesktopFrame) {
  const input = { ...raw }
  const deny = (): never => { throw new ComputerError(COMPUTER_ERROR.TARGET_DENIED, '禁止扩大窗口范围或使用无效坐标') }
  for (const key of Object.keys(input)) {
    if (key === 'scope' && input.scope === 'active_window' || key === 'captureWindow' && input.captureWindow === true) continue
    if (reserved.has(key) || key.startsWith('_')) deny()
  }
  const space = input.coordinateSpace ?? 'screen'
  if ('coordinateSpace' in input && (!pointerTools.has(short) || !['image', 'screen'].includes(String(space)))) deny()
  delete input.coordinateSpace
  if (space === 'image') {
    if (!frame || input.elementId != null) throw new ComputerError(COMPUTER_ERROR.STALE_ELEMENT, '请获取最新截图后再使用图片坐标')
    const map = (value: unknown) => {
      const { x, y } = (value ?? {}) as { x: number; y: number }
      if (!Number.isSafeInteger(x) || !Number.isSafeInteger(y) || x < 0 || y < 0 || x >= frame.width || y >= frame.height) deny()
      return { x: frame.bounds.left + Math.floor(x * frame.bounds.width / frame.width),
        y: frame.bounds.top + Math.floor(y * frame.bounds.height / frame.height) }
    }
    if (short === 'drag' && Array.isArray(input.path)) input.path = input.path.map(map)
    else Object.assign(input, map(input))
  }
  function point(value: unknown) {
    const { x, y } = (value ?? {}) as { x: number; y: number }
    if (!Number.isSafeInteger(x) || !Number.isSafeInteger(y) || x < bounds.left || y < bounds.top ||
        x >= bounds.left + bounds.width || y >= bounds.top + bounds.height) deny()
  }
  if (typeof input.elementId === 'string' && /^uia:root(?:\.|$)/i.test(input.elementId)) deny()
  if (input.dispatch === 'background' || input.method === 'background' || input.focusMode === 'main')
    throw new ComputerError(COMPUTER_ERROR.TARGET_DENIED, '不允许后台输入或自动切换焦点，请先点击输入框再仅传 text')
  const element = typeof input.elementId === 'string' && input.elementId.trim().length > 0
  if (['click', 'double_click', 'move'].includes(short) && !element && !('x' in input)) deny()
  if (['set_value', 'focus', 'invoke'].includes(short) && !element) deny()
  if (short === 'set_value' && typeof input.value !== 'string') deny()
  if (short === 'type_text' && (typeof input.text !== 'string' || !input.text.length))
    throw new ComputerError(COMPUTER_ERROR.TARGET_DENIED, '未执行输入。请传入非空 text，目标为刚才聚焦的输入框')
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
