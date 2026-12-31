import type { ToolResult } from '../core/tools.js'
import type { BatchStep } from './efficiency.js'
import { COMPUTER_ERROR, ComputerError } from './errors.js'
import { normalizeWindowsKeys } from './native-policy.js'
import type { CuaOperation, CuaWindow } from './dsh/api.js'

const navigation = new Set(['up', 'down', 'left', 'right', 'pageup', 'pagedown', 'home', 'end', 'tab'])
const inspectTools = new Set(['computer_snapshot', 'computer_screenshot', 'computer_accessibility_tree', 'computer_find', 'computer_ocr'])
const runtimeId = /^uia:rt:-?\d+(?:--?\d+)+$/

function invalid(reason: 'program_key' | 'program_sequence' | 'program_target' | 'program_input' | 'program_tool' = 'program_input', index?: number): never {
  const advice = {
    program_sequence: '只合并同窗多字段赋值、点击后输入、连续导航或同点滚动。不要合并多次点击、提交或切窗。确需双击且本轮可用时单独用 computer_double_click；两个独立目标请分别单击并核对。',
    program_key: '只支持单个导航键。其他按键请单独使用 computer_keypress，提交前先确认。',
    program_target: '使用最近观察的有效 elementId 或最新截图的 x、y、coordinateSpace="image"。',
    program_input: '只传对应动作所需的字段。',
    program_tool: '该操作不支持合并。'
  }
  throw new ComputerError(COMPUTER_ERROR.INVALID_INPUT,
    'run 未执行。' + (index === undefined ? '' : '第 ' + (index + 1) + ' 步：') + advice[reason] + '改用单步工具，不要重复提交原批次。', reason, index)
}

export function inspectStep(step: BatchStep) {
  return inspectTools.has(step.tool)
}

export function validateProgram(steps: BatchStep[], background: boolean) {
  const actions = inspectStep(steps.at(-1)!) ? steps.slice(0, -1) : steps
  if (!actions.length) invalid('program_sequence')
  const fields = actions.every(step => step.tool === 'computer_set_value')
  const navigate = actions.every(step => step.tool === 'computer_keypress')
  const scroll = actions.every(step => step.tool === 'computer_scroll')
  const clickText = actions.length === 2 && actions[0].tool === 'computer_click' && actions[1].tool === 'computer_type_text'
  if (background && !fields || !fields && !navigate && !scroll && !clickText && actions.length !== 1) invalid('program_sequence')
  const targets = new Set<string>()
  for (const [index, step] of actions.entries()) {
    const { tool, input } = step
    const hasOnly = (...names: string[]) => Object.keys(input).every(key => names.includes(key) ||
      key === 'observeAfter' && index === steps.length - 1)
    const click = tool === 'computer_click' || tool === 'computer_double_click'
    if (tool === 'computer_set_value' || tool === 'computer_invoke' || click && 'elementId' in input) {
      if (typeof input.elementId !== 'string' || !runtimeId.test(input.elementId) || targets.has(input.elementId)) invalid('program_target', index)
      if (tool === 'computer_set_value' ? !hasOnly('elementId', 'value') || typeof input.value !== 'string'
        : !hasOnly('elementId')) invalid('program_input', index)
      targets.add(input.elementId)
    } else if (tool === 'computer_type_text') {
      if (!hasOnly('text') || typeof input.text !== 'string' || !input.text || /[\p{Cc}\u2028\u2029]/u.test(input.text)) invalid('program_input', index)
    } else if (tool === 'computer_keypress') {
      if (!hasOnly('keys') || !Array.isArray(input.keys) || input.keys.length !== 1) invalid('program_key', index)
      try { normalizeWindowsKeys(input) } catch (error) {
        if (error instanceof ComputerError && error.code === COMPUTER_ERROR.INVALID_INPUT) invalid('program_key', index)
        throw error
      }
      if (!navigation.has(input.keys[0].toLowerCase())) invalid('program_key', index)
    } else if (click || tool === 'computer_scroll') {
      if (input.coordinateSpace !== 'image' || !Number.isSafeInteger(input.x) || !Number.isSafeInteger(input.y)) invalid('program_target', index)
      if (click && !hasOnly('x','y','coordinateSpace')) invalid('program_input', index)
      if (tool === 'computer_scroll' && (!hasOnly('x','y','coordinateSpace','deltaY') ||
          typeof input.deltaY !== 'number' || !input.deltaY || !Number.isInteger(input.deltaY / 120) ||
          Math.abs(input.deltaY) > 1200 || input.x !== actions[0].input.x || input.y !== actions[0].input.y)) invalid('program_input', index)
    } else invalid('program_tool', index)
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
        this.result = await this.dispatch(params.clickCount === 2 ? 'double_click' : 'click',
          params.elementId ? { elementId: params.elementId } : point)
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
        case 'computer_double_click':
          await this.window.click(typeof input.elementId === 'string' ? input.elementId : [Number(input.x), Number(input.y)],
            tool === 'computer_double_click' ? { clickCount: 2 } : undefined)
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
