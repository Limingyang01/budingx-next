// 0.13.4（A 路线）：wincu（dsh-computer-use-win）执行后端的纯映射层。
// 产品侧工具名/参数保持稳定；这里翻译为 wincu MCP 的 windows_computer_use_* 调用，
// 并把宿主注入的授权目标转换为 nativeWindowHandle/processId 作用域。
export type WincuTarget = { hwnd: string; pid: number }
export type WindowsMcpToolDescriptor = { name: string; description?: string; inputSchema?: unknown }

import { deriveModelPng } from '../imaging/png.js'

export const WINCU_PREFIX = 'windows_computer_use_'
// 对齐原仓：Computer 回合暴露的原生桌面工具（排除本产品的窗口生命周期与工具管理）。
export const WINCU_NATIVE_TOOLS = new Set([
  'snapshot', 'screenshot', 'click', 'double_click', 'move', 'drag', 'scroll', 'type_text',
  'keypress', 'focus', 'invoke', 'set_value', 'wait', 'wait_for', 'ocr', 'find', 'element_info',
  'accessibility_tree', 'activate_window', 'launch_app', 'close_window', 'move_window', 'batch'
])
export function isNativeTool(name: string): boolean {
  return name.startsWith(WINCU_PREFIX) && WINCU_NATIVE_TOOLS.has(name.slice(WINCU_PREFIX.length))
}
// 产品图片通道上限（core/tool-images.ts）：模型可接收的最大边与 base64 长度。
const MODEL_MAX_EDGE = 1568
const MODEL_MAX_ENCODED = 1_572_864

const clickSchema = {
  type: 'object', additionalProperties: false, properties: {
    elementId: { type: 'string', description: 'Snapshot 返回的元素 id（推荐）' },
    loc: { type: 'array', items: { type: 'integer' }, minItems: 2, maxItems: 2, description: '坐标 [x,y]（屏幕坐标或最新截图内图片坐标）' },
    x: { type: 'integer', description: '屏幕 x（也可用 loc）' },
    y: { type: 'integer', description: '屏幕 y（也可用 loc）' },
    button: { type: 'string', enum: ['left', 'right', 'middle'] }
  }
}
const snapshotSchema = {
  type: 'object', additionalProperties: false, properties: {
    use_vision: { type: 'boolean', description: '附带窗口截图（默认 true）' },
    max_depth: { type: 'integer' }
  }
}
const typeSchema = {
  type: 'object', additionalProperties: false, required: ['text'],
  properties: {
    text: { type: 'string' },
    clear: { type: 'boolean', description: '先 Ctrl+A 覆盖焦点控件已有内容再输入（搜索框/输入框重复输入会累积）' }
  }
}

/** 暴露给模型的工具面（名称与历史一致，语义按 wincu 能力调整）。 */
export function wincuToolDescriptors(): WindowsMcpToolDescriptor[] {
  return [
    { name: 'Snapshot', description: '观察授权窗口：返回 UI 树与元素 id（默认不含截图）。需要看像素时传 use_vision: true，或单独调用 Screenshot。',
      inputSchema: snapshotSchema },
    { name: 'Screenshot', description: '截取授权窗口图像。', inputSchema: { type: 'object', additionalProperties: false, properties: {} } },
    { name: 'Click', description: '点击授权窗口：优先传 Snapshot 的 elementId；也可传 loc:[x,y] 或 x/y（屏幕坐标，或最新截图内的图片坐标，宿主自动换算）。',
      inputSchema: clickSchema },
    { name: 'Type', description: '向当前焦点控件输入文本（用 click 先聚焦）；成功结果包含实际输入字符数。搜索框/输入框重复输入会追加，需覆盖时传 clear: true。',
      inputSchema: typeSchema },
    { name: 'Shortcut', description: '授权窗口内的按键组合，如 ctrl+a、ctrl+v、enter。',
      inputSchema: { type: 'object', additionalProperties: false, required: ['shortcut'],
        properties: { shortcut: { type: 'string' } } } },
    { name: 'Scroll', description: '滚动授权窗口：elementId 或 loc 定位 + 方向/次数或 deltaY。',
      inputSchema: { type: 'object', additionalProperties: false, properties: {
        elementId: { type: 'string' }, loc: { type: 'array', items: { type: 'integer' }, minItems: 2, maxItems: 2 },
        direction: { type: 'string', enum: ['up', 'down'] }, wheel_times: { type: 'integer' }, deltaY: { type: 'integer' } } } },
    { name: 'Move', description: '移动指针到 elementId 或 loc；drag 时提供 from_loc（拖动到 loc）。',
      inputSchema: { type: 'object', additionalProperties: false, properties: {
        elementId: { type: 'string' }, loc: { type: 'array', items: { type: 'integer' }, minItems: 2, maxItems: 2 },
        drag: { type: 'boolean' }, from_loc: { type: 'array', items: { type: 'integer' }, minItems: 2, maxItems: 2 },
        duration: { type: 'number' } } } },
    { name: 'WaitFor', description: '等待授权窗口出现指定文本或元素。',
      inputSchema: { type: 'object', additionalProperties: false, properties: {
        condition: { type: 'string', enum: ['element', 'text'] }, text: { type: 'string' }, timeout: { type: 'integer' } } } }
  ]
}

function targetScope(target: WincuTarget): Record<string, unknown> {
  return { nativeWindowHandle: Number(target.hwnd), processId: target.pid }
}

/** 把产品工具调用翻译为 wincu 工具调用；未知工具名返回 undefined。 */
export function toWincuCall(name: string, input: Record<string, unknown>, target: WincuTarget):
{ tool: string; args: Record<string, unknown> } | undefined {
  const scope = targetScope(target)
  switch (name) {
    case 'Snapshot':
      // 对齐 wincu 原仓库：Snapshot 默认只返回 UI 树/元素 id，需要像素时显式 use_vision 或调用 Screenshot。
      return { tool: WINCU_PREFIX + 'snapshot', args: { ...scope, includeScreenshot: input.use_vision === true } }
    case 'Screenshot':
      return { tool: WINCU_PREFIX + 'screenshot', args: { ...scope } }
    case 'Click': {
      const args: Record<string, unknown> = { ...scope }
      if (typeof input.elementId === 'string') args.elementId = input.elementId
      if (Array.isArray(input.loc)) { args.x = input.loc[0]; args.y = input.loc[1] }
      else if (Number.isInteger(input.x) && Number.isInteger(input.y)) { args.x = input.x; args.y = input.y }
      if (typeof input.button === 'string') args.button = input.button
      return { tool: WINCU_PREFIX + 'click', args }
    }
    case 'Type': {
      if (typeof input.text !== 'string') return undefined
      return { tool: WINCU_PREFIX + 'type_text', args: { ...scope, text: input.text } }
    }    case 'Shortcut': {
      if (typeof input.shortcut !== 'string') return undefined
      const keys = input.shortcut.split('+').map(key => key.trim().toLowerCase()).filter(Boolean)
      return { tool: WINCU_PREFIX + 'keypress', args: { ...scope, keys } }
    }
    case 'Scroll': {
      const args: Record<string, unknown> = { ...scope }
      if (typeof input.elementId === 'string') args.elementId = input.elementId
      if (Array.isArray(input.loc)) { args.x = input.loc[0]; args.y = input.loc[1] }
      const times = Number.isInteger(input.wheel_times) ? Number(input.wheel_times) : 1
      const delta = Number.isInteger(input.deltaY) ? Number(input.deltaY) : (input.direction === 'up' ? -480 : 480) * times
      args.deltaY = delta
      return { tool: WINCU_PREFIX + 'scroll', args }
    }
    case 'Move': {
      const args: Record<string, unknown> = { ...scope }
      if (typeof input.elementId === 'string') args.elementId = input.elementId
      if (Array.isArray(input.from_loc) && Array.isArray(input.loc)) {
        return { tool: WINCU_PREFIX + 'drag',
          args: { ...scope, path: [{ x: input.from_loc[0], y: input.from_loc[1] }, { x: input.loc[0], y: input.loc[1] }] } }
      }
      if (Array.isArray(input.loc)) { args.x = input.loc[0]; args.y = input.loc[1] }
      return { tool: WINCU_PREFIX + 'move', args }
    }
    case 'WaitFor': {
      const args: Record<string, unknown> = { ...scope }
      if (typeof input.text === 'string') { args.condition = 'text'; args.query = input.text }
      if (Number.isInteger(input.timeout)) args.timeoutMs = input.timeout
      return { tool: WINCU_PREFIX + 'wait_for', args }
    }
    case 'ControlStatus':
      // wincu 自行管理接管租约；产品的释放请求无需上游动作。
      return { tool: WINCU_PREFIX + 'health', args: {} }
    case 'BudingxActivate':
      return { tool: WINCU_PREFIX + 'activate_window', args: scope }
    default:
      return undefined
  }
}

/** 产品侧只接受 wincu 的 MCP 内容块；这里保持透传，由 windowsMcpResult 统一校验。 */
export function fromWincuResult(raw: unknown): unknown { return raw }

/** 判定结果里是否仍有超出产品图片通道的 PNG（用于重取一次更大压缩）。 */
export function oversizedImage(raw: unknown): boolean {
  const content = (raw as { content?: unknown[] } | null)?.content
  if (!Array.isArray(content)) return false
  for (const block of content) {
    const item = block as { type?: string; mimeType?: string; data?: unknown }
    if (item.type !== 'image' || item.mimeType !== 'image/png' || typeof item.data !== 'string') continue
    if (item.data.length > MODEL_MAX_ENCODED) return true
    const bytes = Buffer.from(item.data, 'base64')
    if (bytes.length < 24 || bytes.toString('hex', 0, 8) !== '89504e470d0a1a0a') return true
    if (bytes.readUInt32BE(16) > MODEL_MAX_EDGE || bytes.readUInt32BE(20) > MODEL_MAX_EDGE) return true
  }
  return false
}

/**
 * wincu 按自身默认输出截图（宽 1600px）；产品图片通道上限为 1568px/1.5MB base64。
 * 用产品已有的 deriveModelPng（与粘贴图片同一管线）把图压到通道预算内，
 * 不修改引擎参数，也不影响 wincu 自己在 DSH 里的 file 模式。
 */
export function normalizeToolImages(raw: unknown): unknown {
  const result = raw as { content?: unknown[] } | null
  if (!result || !Array.isArray(result.content)) return raw
  let changed = false
  const content = result.content.map(block => {
    const item = block as { type?: string; mimeType?: string; data?: unknown }
    if (item.type !== 'image' || item.mimeType !== 'image/png' || typeof item.data !== 'string') return block
    try {
      const derived = deriveModelPng(Buffer.from(item.data, 'base64'), MODEL_MAX_EDGE, MODEL_MAX_ENCODED)
      const data = derived.toString('base64')
      if (data === item.data) return block
      changed = true
      return { ...item, data }
    } catch {
      return block
    }
  })
  return changed ? { ...result, content } : raw
}
