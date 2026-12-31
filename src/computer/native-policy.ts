import type { Rectangle } from './driver.js'
import { CuaCoordinates } from './dsh/coordinates.js'
import { macToolHints } from './macos-tool-policy.js'
import { ComputerError, COMPUTER_ERROR } from './errors.js'

export const nativeReads = new Set(['snapshot', 'screenshot', 'find', 'element_info', 'ocr', 'wait', 'wait_for', 'accessibility_tree'])
export const observesWindow = new Set(['snapshot', 'screenshot', 'accessibility_tree'])
const reserved = new Set(['nativeWindowHandle', 'processId', 'windowTitle', 'activate', 'browserTab', 'desktop',
  'observationToken', 'testCase', 'experience', 'steps', 'plan', 'task', 'scope', 'captureWindow', 'treeDeltaBase'])

export const pointerTools = new Set(['click', 'double_click', 'move', 'drag', 'scroll', 'element_info'])
export type DesktopFrame = ReturnType<typeof bindDesktopFrame>

export function bindDesktopFrame(appHandle: string, windowId: string, bounds: Rectangle, image: { width: number; height: number }) {
  const coordinates = new CuaCoordinates()
  coordinates.screenshot(appHandle, windowId, bounds, image)
  return { appHandle, windowId, bounds, coordinates }
}

// The upstream descriptors also describe browser tabs, background actions and
// arbitrary target windows. Only document the surface actually exposed here.
const pointTarget = '。传最新 elementId 或顶层整数 x、y，二选一。截图用 coordinateSpace="image"，OCR 用 screen。历史参数已脱敏。'
const desktopSummaries: Record<string, string> = {
  snapshot: '读取已选窗口的控件和 elementId。无需参数，纯文本观察可传 includeScreenshot=false。',
  screenshot: '截取已选窗口。无需参数。按截图定位时，下一次点击使用 coordinateSpace="image"。',
  accessibility_tree: '读取已选窗口控件树，不截图。控件缺失时再用 screenshot 或 ocr。',
  find: '已可见的唯一目标直接使用。否则传非空 query 查找当前窗口控件，核对 elementId。不附截图。',
  ocr: '识别已选窗口可见文字。可传字符串 query 查找原文，返回的屏幕坐标用 coordinateSpace="screen"。优先使用默认语言。',
  element_info: '查看元素信息' + pointTarget,
  click: '单击' + pointTarget + '被遮挡后先用 Computer observe 核对窗口。',
  double_click: '双击一次' + pointTarget,
  move: '移动鼠标指针' + pointTarget,
  scroll: '滚动，deltaY 正数向下、负数向上' + pointTarget,
  drag: '传 path 数组，包含起点和终点两个 {x,y}。截图坐标在顶层传 coordinateSpace="image"。',
  type_text: '确认焦点和已有内容后传非空 text。输入会追加，需替换时优先用 set_value。',
  keypress: '向当前焦点发一组 keys，如 ["down"] 或 ["ctrl","a"]。连续按键用 thenKeys 如 [["enter"]]。Windows 支持 ArrowDown 等别名，禁止 Windows 键。点击受阻后先重新观察。',
  focus: '用最新快照的 elementId 聚焦控件。焦点不明时先观察。',
  invoke: '传 elementId 执行控件默认动作。成功后不要对同一控件再补一次点击。',
  set_value: '传 elementId 和字符串 value 设置可编辑控件的值，完成后观察结果。',
  activate_window: '传 {} 恢复已选窗口到前台。切换目标请先列出候选窗口，再用 observe。',
  move_window: '传屏幕整数 x、y 移动已选窗口。移动后重新截图定位。',
  close_window: '请求关闭已选窗口。传 {}，出现保存提示时先核对状态。',
  wait: '传 milliseconds 短暂等待。需要确认界面变化时用 wait_for。',
  wait_for: '等待已选窗口内的条件。condition 为 text 或 element 时必须传非空 query，等待消失加 appear=false。等待窗口用 condition="window"。'
}

export function desktopSummary(short: string, windows: boolean, platform?: 'Windows' | 'macOS'): string {
  const action = short === 'move' && !windows
    ? '移动鼠标指针，传整数 x 和 y。按截图定位时传 coordinateSpace="image"。'
    : desktopSummaries[short] ?? short
  const capability = platform === 'macOS'
    ? 'macOS 使用 AX 和屏幕逻辑点，不保证后台输入或 Chromium 控件可见性。'
    : platform === 'Windows' ? 'Windows UIA，屏幕物理像素。' : '桌面平台未确认。'
  const description = platform === 'macOS' && short === 'keypress'
    ? '向当前焦点发送一组 keys，如 ["cmd","a"] 或 ["return"]。界面变化后先观察。'
    : platform === 'Windows' ? action : action.replace('Windows 支持 ArrowDown 等别名，禁止 Windows 键。', '')
  const macHelp = platform === 'macOS' ? macToolHints[short] ?? '' : ''
  return (pointerTools.has(short) || platform !== 'Windows' ? capability : '') + description + macHelp +
    '\n需完全权限。先观察，仅限已授权窗口，禁止终端、本产品、凭据和系统授权界面。结果未确认只观察不重放。Esc 急停。'
}

export function normalizeWindowsKeys(input: Record<string, unknown>) {
  const invalid = (): never => {
    throw new ComputerError(COMPUTER_ERROR.INVALID_INPUT,
      'keys 只表示一组组合键，如 ["ctrl","a"]，不要把组合键写成一个字符串。连续按键用 keys:["down"], thenKeys:[["enter"]]，桌面不支持长按', 'invalid_keys')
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

export function visibleSchema(schema: unknown, short = '', platform?: 'Windows' | 'macOS') {
  const original = schema as { properties?: Record<string, unknown> }
  const properties = Object.fromEntries(Object.entries(original?.properties ?? {})
    .filter(([key]) => !reserved.has(key) && !key.startsWith('_')))
  // The product always preserves the selected field. Advertising "main" would
  // invite an implicit refocus that the authorization boundary must refuse.
  delete properties.focusMode
  if (['click', 'double_click', 'keypress', 'invoke'].includes(short))
    properties.expectDownload = { type: 'boolean', description: '在已授权的受管浏览器或普通 Chrome 触发导出时设为 true。核对 download.state 和 download.artifact.path，不按文件名猜测。' }
  if (['click', 'keypress', 'invoke'].includes(short))
    properties.attachmentConfirmation = {
      type: 'object', required: ['recipient', 'fileName', 'bytes'],
      properties: { recipient: { type: 'string' }, fileName: { type: 'string' }, bytes: { type: 'integer' } },
      description: '发送已准备的桌面文件或下载后发送微信文件传输助手时，仅在最新截图确认聊天和待发送附件后传入收件人、文件名和回执字节数。仅发送一次。'
    }
  if (short === 'click') delete properties.modifiers
  if (short === 'keypress') delete properties.holdMs
  for (const key of ['method', 'dispatch']) {
    const field = properties[key] as { enum?: string[] } | undefined
    if (field?.enum) properties[key] = { ...field, enum: field.enum.filter(value => value !== 'background') }
  }
  if (short === 'type_text') properties.text = { type: 'string', minLength: 1 }
  if (pointerTools.has(short)) {
    properties.coordinateSpace = { type: 'string', enum: ['image', 'screen'],
      description: 'image = 最新截图内像素（左上角 0,0），自动换算。screen = ' +
        (platform === 'macOS' ? '屏幕逻辑点' : '屏幕物理像素') + '（默认，适用于 OCR）。' }
    if (properties.elementId) properties.elementId = { ...properties.elementId as object, minLength: 1,
      description: 'Use an elementId from the latest desktop snapshot, not a Browser ref. Omit x and y for this target.' }
    for (const axis of ['x', 'y']) if (properties[axis])
      properties[axis] = { ...properties[axis] as object, description: platform === 'macOS'
        ? '按 coordinateSpace 提供整数 x、y，两者同时传入。不要与 elementId 混用。'
        : 'Integer pixel in coordinateSpace. Always supply both x and y for a coordinate target.' }
  }
  const pointOrElement = pointerTools.has(short) && properties.elementId && properties.x && properties.y
  return {
    ...original, properties,
    ...(pointerTools.has(short) ? { minProperties: 1 } : {}),
    ...(pointOrElement ? { anyOf: [{ required: ['elementId'] }, { required: ['x', 'y'] }] } : {})
  }
}

function validateReadOptions(short: string, input: Record<string, unknown>) {
  const invalid = (detail: string): never => {
    throw new ComputerError(COMPUTER_ERROR.INVALID_INPUT, detail, 'invalid_read_option')
  }
  if (input.includeScreenshot !== undefined && typeof input.includeScreenshot !== 'boolean')
    invalid('includeScreenshot 只能使用布尔值 true 或 false')
  if (short === 'find') {
    if (input.maxResults !== undefined && (!Number.isInteger(input.maxResults) ||
        Number(input.maxResults) < 1 || Number(input.maxResults) > 200))
      invalid('maxResults 须为 1 到 200 之间的整数')
    return
  }
  if (input.query !== undefined && typeof input.query !== 'string') invalid('OCR 的 query 须为字符串')
  const region = input.region
  if (region !== undefined && (!Array.isArray(region) || region.length !== 4 ||
      region.some(value => !Number.isFinite(value) || value < 0 || value > 1) ||
      region[0] >= region[2] || region[1] >= region[3]))
    invalid('region 须为窗口内的 [左,上,右,下]，使用 0 到 1 的比例，不能用像素')
}

export function scopedInput(short: string, raw: Record<string, unknown>, bounds: Rectangle, vision?: boolean, frame?: DesktopFrame) {
  const input = { ...raw }
  const deny = (): never => { throw new ComputerError(COMPUTER_ERROR.TARGET_DENIED, '禁止扩大窗口范围或使用无效坐标', 'scope_denied') }
  for (const key of Object.keys(input)) {
    if (key === 'scope' && input.scope === 'active_window' || key === 'captureWindow' && input.captureWindow === true) continue
    if (reserved.has(key) || key.startsWith('_')) deny()
  }
  const space = input.coordinateSpace ?? 'screen'
  if (short === 'find' || short === 'ocr') validateReadOptions(short, input)
  if (short === 'wait_for' && input.condition === undefined) input.condition = 'window'
  if ((short === 'find' || (short === 'wait_for' && input.condition !== 'window')) &&
      (typeof input.query !== 'string' || !input.query.trim()))
    throw new ComputerError(COMPUTER_ERROR.INVALID_INPUT, '请提供非空 query，例如要查找的控件名称或界面原文', 'missing_query')
  if (short === 'click' && Array.isArray(input.modifiers) && input.modifiers.length)
    throw new ComputerError(COMPUTER_ERROR.INVALID_INPUT, '桌面点击不支持 modifiers', 'unsupported_modifiers')
  if ('coordinateSpace' in input && (!pointerTools.has(short) || input.coordinateSpace !== 'image' && input.coordinateSpace !== 'screen'))
    throw new ComputerError(COMPUTER_ERROR.INVALID_INPUT, 'coordinateSpace 只能是 image 或 screen')
  const element = typeof input.elementId === 'string' && input.elementId.trim().length > 0
  if (pointerTools.has(short) && element && ('x' in input || 'y' in input || 'path' in input))
    throw new ComputerError(COMPUTER_ERROR.INVALID_INPUT, '请只传 elementId 或坐标，不能混用')
  if (pointerTools.has(short) && short !== 'drag' && !element && (input.x == null || input.y == null))
    throw new ComputerError(COMPUTER_ERROR.INVALID_INPUT,
      '缺少目标。请传最新 snapshot 的 elementId，或按最新截图传 coordinateSpace="image" 和顶层整数 x、y。历史参数已脱敏，不能照抄空对象。', 'missing_target')
  delete input.coordinateSpace
  if (space === 'image') {
    if (!frame || input.elementId != null) throw new ComputerError(COMPUTER_ERROR.STALE_ELEMENT, '请获取最新截图后再使用图片坐标')
    const map = (value: unknown) => {
      const { x, y } = (value ?? {}) as { x: number; y: number }
      if (!Number.isSafeInteger(x) || !Number.isSafeInteger(y) || x < 0 || y < 0) deny()
      const mapped = frame.coordinates.parameters({ params: { appHandle: frame.appHandle, windowId: frame.windowId, x, y } })
      return { x: frame.bounds.left + Math.floor(mapped.x), y: frame.bounds.top + Math.floor(mapped.y) }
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
  if (['set_value', 'focus', 'invoke'].includes(short) && !element)
    throw new ComputerError(COMPUTER_ERROR.INVALID_INPUT, '请先观察窗口并选择 elementId', 'missing_element')
  if (short === 'set_value' && typeof input.value !== 'string')
    throw new ComputerError(COMPUTER_ERROR.INVALID_INPUT, '请提供字符串 value', 'missing_value')
  if (short === 'type_text' && (typeof input.text !== 'string' || !input.text.length))
    throw new ComputerError(COMPUTER_ERROR.INVALID_INPUT, '未执行输入。请传入非空 text，目标为刚才聚焦的输入框', 'missing_text')
  if (short === 'keypress' && (!Array.isArray(input.keys) || !input.keys.length ||
      input.keys.some(key => typeof key !== 'string' || !key.trim())))
    throw new ComputerError(COMPUTER_ERROR.INVALID_INPUT, '请用非空按键数组，如 keys:["enter"]', 'invalid_keys')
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
