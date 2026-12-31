import { COMPUTER_ERROR, ComputerError } from './errors.js'
import { nativeReads } from './native-policy.js'
import { COMPUTER_NATIVE_PREFIX, WINCU_NATIVE_TOOLS } from './wincu.js'

export type ComputerMode = 'normal' | 'auto' | 'dry-run'
export type ObserveAfter = { mode?: 'compact' | 'full' | 'screenshot'; maxNodes?: number }
export type BatchStep = { tool: string; input: Record<string, unknown> }
export const DEFAULT_BATCH_LIMIT = 12

function invalid(message: string, index?: number, reason?: 'program_shape' | 'program_target' | 'program_tool'): never {
  throw new ComputerError(COMPUTER_ERROR.INVALID_INPUT,
    index === undefined ? message : '第 ' + (index + 1) + ' 步：' + message + '。本批未执行，改用单步工具。', reason, index)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function normalizeObserveAfter(raw: unknown): ObserveAfter | undefined {
  if (raw === undefined || raw === false) return undefined
  if (raw === true) return { mode: 'compact' }
  const options = typeof raw === 'string' ? { mode: raw } : raw
  if (!isRecord(options) || Object.keys(options).some(key => key !== 'mode' && key !== 'maxNodes'))
    invalid('observeAfter 仅支持布尔值、模式名或包含 mode、maxNodes 的对象')
  const { mode = 'compact', maxNodes } = options
  if (mode !== 'compact' && mode !== 'full' && mode !== 'screenshot')
    invalid('observeAfter.mode 仅支持 compact、full 或 screenshot')
  if (maxNodes === undefined) return { mode }
  if (typeof maxNodes !== 'number' || !Number.isInteger(maxNodes) || maxNodes < 1 || maxNodes > 500)
    invalid('observeAfter.maxNodes 必须是 1–500 的整数')
  return { mode, maxNodes }
}

export function isBatchLimit(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 2 && value <= 20
}

const windowActions = new Set(['activate_window', 'close_window', 'move_window'])
const batchReserved = new Set([
  'steps', 'batch', 'action', 'app', 'window', 'windowId', 'hwnd', 'pid', 'target',
  'nativeWindowHandle', 'processId', 'windowTitle', 'activate', 'browserTab', 'desktop',
  'observationToken', 'treeDeltaBase', 'submit'
])

function hasBatchOverride(fields: Record<string, unknown>): boolean {
  return Object.keys(fields).some(key => batchReserved.has(key) || key.startsWith('_')) ||
    (fields.scope !== undefined && fields.scope !== 'active_window') ||
    (fields.captureWindow !== undefined && fields.captureWindow !== true)
}

export function normalizeBatchSteps(raw: unknown, limit = DEFAULT_BATCH_LIMIT): BatchStep[] {
  if (!isBatchLimit(limit)) invalid('batchLimit 必须是 2–20 的整数')
  if (!Array.isArray(raw) || !raw.length || raw.length > limit)
    invalid(`batch.steps 必须包含 1–${limit} 步`)
  return Array.from(raw, (step, index) => {
    if (!isRecord(step) || typeof step.tool !== 'string' || !isRecord(step.input))
      invalid('每步必须提供 tool 和 input 对象', index, 'program_shape')
    const { tool, input } = step
    const short = tool.slice(COMPUTER_NATIVE_PREFIX.length)
    if (!tool.startsWith(COMPUTER_NATIVE_PREFIX) || !WINCU_NATIVE_TOOLS.has(short) || windowActions.has(short))
      invalid('只允许当前窗口的 computer_* 原生工具，不允许窗口操作', index, 'program_tool')
    if (hasBatchOverride(step) || hasBatchOverride(input) || 'tool' in input || 'input' in input)
      invalid('不允许嵌套调用或另选目标窗口', index, 'program_target')
    try { normalizeObserveAfter(input.observeAfter) } catch (error) {
      if (!(error instanceof ComputerError)) throw error
      invalid('observeAfter 只接受布尔值或有效的回读模式', index, 'program_shape')
    }
    return { tool, input: { ...input } }
  })
}

export function dryRunAllowsTool(short: string): boolean {
  return nativeReads.has(short)
}

export function autoBackgroundAllowsTool(short: string): boolean {
  return nativeReads.has(short) || short === 'set_value'
}

export type EfficiencyCounters = ReturnType<typeof createEfficiencyCounters>

export function createEfficiencyCounters() {
  return {
    toolCalls: 0, readCalls: 0, writeCalls: 0, batchCalls: 0, batchSteps: 0,
    observeAfterCalls: 0, readbacks: 0, diffRequests: 0, diffFallbacks: 0, screenshots: 0,
    treeBytes: 0, imageBytes: 0, windowListCalls: 0, windowReuseHits: 0,
    phaseMs: { observation: 0, dispatch: 0, readback: 0, wait: 0 }
  }
}
