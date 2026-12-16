import type { Rectangle } from './driver.js'
import { ComputerError, COMPUTER_ERROR } from './errors.js'

export const nativeReads = new Set(['snapshot', 'screenshot', 'find', 'element_info', 'ocr', 'wait', 'wait_for', 'accessibility_tree'])
export const observesWindow = new Set(['snapshot', 'screenshot', 'accessibility_tree'])
const reserved = new Set(['nativeWindowHandle', 'processId', 'windowTitle', 'activate', 'browserTab', 'desktop',
  'observationToken', 'testCase', 'experience', 'steps', 'plan', 'task', 'scope', 'captureWindow', 'treeDeltaBase'])

export const pointerTools = new Set(['click', 'double_click', 'move', 'drag', 'scroll', 'element_info'])
export type DesktopFrame = { width: number; height: number; bounds: Rectangle }

export function normalizeWindowsKeys(input: Record<string, unknown>) {
  const invalid = (): never => {
    throw new ComputerError(COMPUTER_ERROR.INVALID_INPUT,
      'keys 只表示一组组合键，如 ["ctrl","a"]。连续按键用 keys:["down"], thenKeys:[["enter"]]，桌面不支持长按')
  }
  function chord(raw: unknown) {
    if (!Array.isArray(raw) || !raw.length || raw.length > 8) return invalid()
    const keys = raw.map((key: unknown) => {
      if (typeof key !== 'string' || !key.trim()) return invalid()
      const name = key.trim()
      if (/^(win|windows|cmd|meta)$/i.test(name)) throw new ComputerError(COMPUTER_ERROR.TARGET_DENIED)
      return /^arrow(up|down|left|right)$/i.test(name) ? name.slice(5).toLowerCase() : name
    })
    const main = keys.filter(key => !/^(ctrl|control|alt|option|shift)$/i.test(key))
    if (main.length !== 1 || (main[0].length > 1 &&
      !/^(enter|return|tab|esc|escape|backspace|bs|bksp|delete|del|home|end|pageup|pgup|pagedown|pgdn|up|down|left|right|space|insert|ins|capslock|numlock|scrolllock|pause|break|printscreen|prtsc|add|subtract|multiply|divide|f([1-9]|1\d|2[0-4]))$/i.test(main[0])))
      return invalid()
    return keys
  }
  if (input.holdMs !== undefined && input.holdMs !== 0) invalid()
  input.keys = chord(input.keys)
  if (input.thenKeys !== undefined) {
    const rest = input.thenKeys
    if (!Array.isArray(rest) || !rest.length || rest.length > 19) return invalid()
    input.thenKeys = rest.map(chord)
  }
}

export function visibleSchema(schema: unknown, short = '') {
  const original = schema as { properties?: Record<string, unknown> }
  const properties = Object.fromEntries(Object.entries(original?.properties ?? {})
    .filter(([key]) => !reserved.has(key) && !key.startsWith('_')))
  // The product always preserves the selected field. Advertising "main" would
  // invite an implicit refocus that the authorization boundary must refuse.
  delete properties.focusMode
  if (short === 'keypress') delete properties.holdMs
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
  if (['click', 'double_click', 'move'].includes(short) && !element && !('x' in input))
    throw new ComputerError(COMPUTER_ERROR.INVALID_INPUT, '请提供 elementId 或完整的 x、y 坐标')
  if (['set_value', 'focus', 'invoke'].includes(short) && !element)
    throw new ComputerError(COMPUTER_ERROR.INVALID_INPUT, '请先观察窗口并选择 elementId')
  if (short === 'set_value' && typeof input.value !== 'string')
    throw new ComputerError(COMPUTER_ERROR.INVALID_INPUT, '请提供字符串 value')
  if (short === 'type_text' && (typeof input.text !== 'string' || !input.text.length))
    throw new ComputerError(COMPUTER_ERROR.INVALID_INPUT, '未执行输入。请传入非空 text，目标为刚才聚焦的输入框')
  if (short === 'keypress' && (!Array.isArray(input.keys) || !input.keys.length ||
      input.keys.some(key => typeof key !== 'string' || !key.trim())))
    throw new ComputerError(COMPUTER_ERROR.INVALID_INPUT, '请用非空按键数组，如 keys:["enter"]')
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
