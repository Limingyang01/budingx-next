import type { ToolResult } from '../core/tools.js'
import type { BatchStep } from './efficiency.js'
import { COMPUTER_ERROR, ComputerError } from './errors.js'
import type { CuaOperation, CuaWindow } from './dsh/api.js'

const navigation = new Set(['up', 'down', 'left', 'right', 'pageup', 'pagedown', 'home', 'end', 'tab'])
const inspectTools = new Set(['computer_snapshot', 'computer_screenshot', 'computer_accessibility_tree', 'computer_find', 'computer_ocr'])
const runtimeId = /^uia:rt:-?\d+(?:--?\d+)+$/

function invalid(): never {
  throw new ComputerError(COMPUTER_ERROR.INVALID_INPUT,
    'run 只接受同一窗口内的确定动作：控件赋值、点击后输入、导航或滚动，可在最后加一次只读观察。提交、组合键和需要判断的步骤请单独执行。')
}

export function inspectStep(step: BatchStep) {
  return inspectTools.has(step.tool)
}

export function validateProgram(steps: BatchStep[], background: boolean) {
  const actions = inspectStep(steps.at(-1)!) ? steps.slice(0, -1) : steps
  if (!actions.length) invalid()
  const fields = actions.every(step => step.tool === 'computer_set_value')
  const navigate = actions.every(step => step.tool === 'computer_keypress')
  const scroll = actions.every(step => step.tool === 'computer_scroll')
  const clickText = actions.length === 2 && actions[0].tool === 'computer_click' && actions[1].tool === 'computer_type_text'
  if (background && !fields || !fields && !navigate && !scroll && !clickText && actions.length !== 1) invalid()
  const targets = new Set<string>()
  for (const [index, step] of actions.entries()) {
    const { tool, input } = step
    const hasOnly = (...names: string[]) => Object.keys(input).every(key => names.includes(key) ||
      key === 'observeAfter' && index === steps.length - 1)
    if (tool === 'computer_set_value' || tool === 'computer_invoke' || tool === 'computer_click' && 'elementId' in input) {
      if (typeof input.elementId !== 'string' || !runtimeId.test(input.elementId) || targets.has(input.elementId)) invalid()
      if (tool === 'computer_set_value' ? !hasOnly('elementId', 'value') || typeof input.value !== 'string'
        : !hasOnly('elementId')) invalid()
      targets.add(input.elementId)
    } else if (tool === 'computer_type_text') {
      if (!hasOnly('text') || typeof input.text !== 'string' || !input.text || /[\p{Cc}\u2028\u2029]/u.test(input.text)) invalid()
    } else if (tool === 'computer_keypress') {
      if (!hasOnly('keys') || !Array.isArray(input.keys) || input.keys.length !== 1 ||
          typeof input.keys[0] !== 'string' || !navigation.has(input.keys[0].toLowerCase())) invalid()
    } else if (tool === 'computer_click' || tool === 'computer_scroll') {
      if (input.coordinateSpace !== 'image' || !Number.isSafeInteger(input.x) || !Number.isSafeInteger(input.y)) invalid()
      if (tool === 'computer_click' && !hasOnly('x','y','coordinateSpace')) invalid()
      if (tool === 'computer_scroll' && (!hasOnly('x','y','coordinateSpace','deltaY') ||
          typeof input.deltaY !== 'number' || !input.deltaY || !Number.isInteger(input.deltaY / 120) ||
          Math.abs(input.deltaY) > 1200 || input.x !== actions[0].input.x || input.y !== actions[0].input.y)) invalid()
    } else invalid()
  }
}

type Dispatch = (short: string, input: Record<string, unknown>) => Promise<ToolResult>

export class CuaProgram {
  private window?: CuaWindow
  private dispatch?: Dispatch
  private result?: ToolResult
  private snapshotId = ''
  private tree = ''

  constructor(readonly target: string, private readonly hwnd: string) {}

  private async operation({ method, params }: CuaOperation) {
    if (method === 'getCapabilities') return {
      platform: 'windows', appLevelAccessibility: false, keyboard: ['window'], sessionLocked: null,
      permissions: { accessibility: true, screenRecording: false }, coordinateSpace: 'screenshot-pixels',
      browser: false, methods: ['getState','setValue','invoke','click','typeText','pressKey','scroll']
    }
    if (method === 'getApp' && params.selector === this.target)
      return { appHandle: this.target, name: 'selected', running: true }
    if (params.appHandle !== this.target || params.windowId !== this.hwnd)
      throw new ComputerError(COMPUTER_ERROR.STALE_ELEMENT)
    if (method === 'getState') return {
      appHandle: this.target, windowId: this.hwnd, snapshotId: this.snapshotId,
      tree: this.tree, windows: [], truncated: false
    }
    if (!this.dispatch || params.snapshotId !== undefined && params.snapshotId !== this.snapshotId)
      throw new ComputerError(COMPUTER_ERROR.STALE_ELEMENT)
    const point = { x: params.x, y: params.y, coordinateSpace: 'image' }
    switch (method) {
      case 'click':
        this.result = await this.dispatch('click', params.elementId ? { elementId: params.elementId } : point)
        break
      case 'invoke':
        this.result = await this.dispatch('invoke', { elementId: params.elementId })
        break
      case 'setValue':
        this.result = await this.dispatch('set_value', { elementId: params.elementId, value: params.value })
        break
      case 'typeText':
        this.result = await this.dispatch('type_text', { text: params.text })
        break
      case 'pressKey':
        this.result = await this.dispatch('keypress', { keys: [params.key] })
        break
      case 'scroll':
        this.result = await this.dispatch('scroll', { ...point, deltaY: Number(params.deltaLinesY) * 120 })
        break
      default: return invalid()
    }
    return { dispatched: true }
  }

  async execute(step: BatchStep, generation: number, elements: () => Iterable<unknown>, dispatch: Dispatch): Promise<ToolResult> {
    if (!this.window) {
      const { createCuaApi } = await import('./dsh/api.js')
      const cua = createCuaApi(operation => this.operation(operation))
      const app = await cua.getApp(this.target)
      this.window = await app.getWindow(this.hwnd)
    }
    const { input, tool } = step
    if (typeof input.elementId === 'string' && this.snapshotId !== String(generation)) {
      this.snapshotId = String(generation)
      this.tree = JSON.stringify(Array.from(elements()))
      try { await this.window.getAccessibilityTree() }
      finally { this.tree = '' }
    }
    try {
      this.dispatch = dispatch
      switch (tool) {
        case 'computer_click':
          await this.window.click(typeof input.elementId === 'string' ? input.elementId : [Number(input.x), Number(input.y)])
          break
        case 'computer_invoke': await this.window.invoke(String(input.elementId)); break
        case 'computer_set_value': await this.window.setValue(String(input.elementId), String(input.value)); break
        case 'computer_type_text': await this.window.typeText(String(input.text)); break
        case 'computer_keypress': await this.window.pressKey((input.keys as string[])[0]); break
        case 'computer_scroll':
          await this.window.scroll({ x: Number(input.x), y: Number(input.y), deltaLinesX: 0, deltaLinesY: Number(input.deltaY) / 120 })
          break
        default: return invalid()
      }
      if (!this.result) return invalid()
      return this.result
    } finally {
      this.dispatch = undefined
      this.result = undefined
    }
  }
}
