import assert from 'node:assert/strict'
import test from 'node:test'
import { COMPUTER_ERROR, ComputerError } from '../../tui/dist/computer/errors.js'
import { desktopSummary, nativeReads } from '../../tui/dist/computer/native-policy.js'
import { ObservationState } from '../../tui/dist/computer/observation-state.js'
import { taskCounters } from '../../tui/dist/computer/efficiency-report.js'
import { WINCU_NATIVE_TOOLS } from '../../tui/dist/computer/wincu.js'
import {
  DEFAULT_BATCH_LIMIT, autoBackgroundAllowsTool, createEfficiencyCounters,
  dryRunAllowsTool, normalizeBatchSteps, normalizeObserveAfter
} from '../../tui/dist/computer/efficiency.js'

const invalidInput = error => error instanceof ComputerError && error.code === COMPUTER_ERROR.INVALID_INPUT
const step = { tool: 'computer_set_value', input: { elementId: 'e1', value: 'fixture' } }

test('未完整读取的窗口不能作为增量基线，摘要控件的禁用和屏外状态也要生效', () => {
  const view = new ObservationState()
  const counters = taskCounters('session', 'turn', 'normal')
  const id = 'uia:rt:1-2'
  view.base({ hwnd: 'fixture' }, {})
  view.update({ tree: { id, focused: true }, treeId: 'partial', hasUnreadableElements: true }, true, counters)
  assert.equal(view.incomplete, true)
  assert.equal(view.focusedId, undefined)
  assert.equal(view.base({ hwnd: 'fixture' }, {}), 'start')
  view.update({ tree: { id, disabled: true, offscreen: true, focused: true }, treeId: 'full' }, true, counters)
  assert.equal(view.element(id).isEnabled, false)
  assert.equal(view.element(id).isOffscreen, true)
  assert.equal(view.focusedId, undefined)
  view.update({ treeId: 'next', delta: { base: 'full', changed: [{ id, disabled: null, offscreen: null }] } }, true, counters)
  assert.equal(view.focusedId, id)
})

test('不匹配的增量不得与旧窗口树拼接', () => {
  const view = new ObservationState()
  const counters = taskCounters('session', 'turn', 'normal')
  const id = 'uia:rt:1-2'
  view.update({ tree: { id, focused: true }, treeId: 'full' }, true, counters)
  view.update({ treeId: 'next', delta: { base: 'unrelated', changed: [{ id, value: 'other' }] } }, true, counters)
  assert.equal(view.incomplete, true)
  assert.equal(view.size, 0)
  assert.equal(counters.diffHits, 0)
})

test('桌面工具说明优先可见目标，不以搜索输入为默认示例', () => {
  const find = desktopSummary('find', true, 'Windows')
  assert.doesNotMatch(find, /"query":"搜索"/)
  assert.match(find, /可见/)
  assert.match(desktopSummary('type_text', true, 'Windows'), /结果未确认.*不重/)
})

test('observeAfter: 不传或 false 关闭，默认 compact，支持三种模式和节点上限', () => {
  for (const raw of [undefined, false]) assert.equal(normalizeObserveAfter(raw), undefined)
  for (const raw of [true, {}, 'compact']) assert.deepEqual(normalizeObserveAfter(raw), { mode: 'compact' })
  for (const mode of ['full', 'screenshot']) assert.deepEqual(normalizeObserveAfter(mode), { mode })
  for (const maxNodes of [1, 200, 500]) {
    const raw = Object.freeze({ mode: 'full', maxNodes })
    assert.deepEqual(normalizeObserveAfter(raw), raw)
    assert.notEqual(normalizeObserveAfter(raw), raw)
    assert.deepEqual(normalizeObserveAfter({ maxNodes }), { mode: 'compact', maxNodes })
  }
})

test('observeAfter: 非法参数不降级为默认回读', () => {
  for (const raw of [null, 1, [], 'other', { mode: null }, { mode: 'other' }, { maxNode: 1 }])
    assert.throws(() => normalizeObserveAfter(raw), invalidInput)
  for (const maxNodes of [0, 1.1, 501, NaN, Infinity, null, '10'])
    assert.throws(() => normalizeObserveAfter({ maxNodes }), invalidInput)
})

test('batch: 保留原生工具全名与参数，只返回 tool 和 input，校验默认和配置上限', () => {
  assert.equal(DEFAULT_BATCH_LIMIT, 12)
  assert.deepEqual(normalizeBatchSteps([{ ...step, other: true }]), [step])
  assert.equal(normalizeBatchSteps(Array(12).fill(step)).length, 12)
  assert.equal(normalizeBatchSteps(Array(20).fill(step), 20).length, 20)
  assert.throws(() => normalizeBatchSteps(Array(13).fill(step)), invalidInput)
  assert.throws(() => normalizeBatchSteps(Array(3).fill(step), 2), invalidInput)
  for (const limit of [1, 21, 2.5, NaN, Infinity])
    assert.throws(() => normalizeBatchSteps([step], limit), invalidInput)
})

test('batch: 拒绝缺参、非法步骤、嵌套和窗口操作，整批检查后才返回', () => {
  for (const raw of [null, 'bad', {}, [], Array(1), [null], [[]], [{ input: {} }],
    [{ tool: step.tool }], [{ ...step, input: null }], [{ ...step, input: [] }]])
    assert.throws(() => normalizeBatchSteps(raw), invalidInput)
  for (const tool of ['Computer', 'batch', 'computer_batch', 'computer_unknown', 'click',
    'windows_computer_use_click', 'computer_activate_window', 'computer_close_window', 'computer_move_window'])
    assert.throws(() => normalizeBatchSteps([step, { tool, input: {} }]), invalidInput)
  for (const override of [{ action: 'batch' }, { steps: [step] }, { window: 'other' }, { windowId: 'other' },
    { app: 'other' }, { hwnd: 'other' }, { nativeWindowHandle: 2 }, { processId: 3 }, { windowTitle: 'other' },
    { _budingx_target: {} }, { scope: 'desktop' }, { browserTab: 'other' }, { captureWindow: false },
    { observationToken: 'other' }, { treeDeltaBase: 'other' }]) {
    assert.throws(() => normalizeBatchSteps([step, { ...step, ...override }]), invalidInput)
    assert.throws(() => normalizeBatchSteps([step, { ...step, input: override }]), invalidInput)
  }
  const invalidReadback = { ...step, input: { ...step.input, observeAfter: { maxNodes: 501 } } }
  assert.throws(() => normalizeBatchSteps([step, invalidReadback]), invalidInput)
})

test('模式门控: 预演只有八种原生读取，后台只额外允许 set_value，普通 invoke 不代表 Toggle', () => {
  assert.equal(nativeReads.size, 8)
  assert.equal(autoBackgroundAllowsTool('invoke'), false)
  for (const short of [...WINCU_NATIVE_TOOLS, 'unknown', 'computer_snapshot', 'batch', 'Computer']) {
    assert.equal(dryRunAllowsTool(short), nativeReads.has(short), short)
    assert.equal(autoBackgroundAllowsTool(short), nativeReads.has(short) || short === 'set_value', short)
  }
})

test('效率计数与阶段耗时每次独立归零', () => {
  const counters = createEfficiencyCounters()
  counters.batchSteps++
  counters.phaseMs.dispatch++
  assert.deepEqual(createEfficiencyCounters(), {
    toolCalls: 0, readCalls: 0, writeCalls: 0, batchCalls: 0, batchSteps: 0,
    observeAfterCalls: 0, readbacks: 0, diffRequests: 0, diffFallbacks: 0, screenshots: 0,
    treeBytes: 0, imageBytes: 0, windowListCalls: 0, windowReuseHits: 0,
    phaseMs: { observation: 0, dispatch: 0, readback: 0, wait: 0 }
  })
})
