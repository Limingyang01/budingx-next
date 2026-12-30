import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { encodePng } from '../../tui/dist/imaging/png.js'
import { COMPUTER_ERROR, ComputerError } from '../../tui/dist/computer/errors.js'
import { createWindowsMcpToolHost } from '../../tui/dist/computer/windows-mcp.js'
import { formatEfficiencyReport } from '../../tui/dist/computer/efficiency-report.js'
import { Session } from '../../tui/dist/core/session.js'
import { createHash } from 'node:crypto'
import { readFileSync, readdirSync } from 'node:fs'
import { createOpenAiProvider } from '../../tui/dist/provider/openai.js'

const prefix = 'windows_computer_use_'
const fields = ['uia:rt:1-2', 'uia:rt:1-3', 'uia:rt:1-4']
const steps = fields.map(elementId => ({ tool: 'computer_set_value', input: { elementId, value: 'private-text' } }))
const batch = { action: 'batch', steps }

test('the shipped DeepSeek Harness facade and MIT notice match the pinned official distribution', () => {
  for (const [path, sha] of Object.entries({
    'api.js': 'c95c3c3117464955cccbed8828a8c7e8ccadd3b4fd0cafca6b34dce8d1c68036',
    LICENSE: 'ebb4f09972aee8608be255debaf78451a68e95c290f55c240dec2ecfa16ea6be'
  })) {
    const file = readFileSync(new URL('../../tui/dist/computer/dsh/' + path, import.meta.url))
    assert.equal(createHash('sha256').update(file).digest('hex'), sha)
  }
})

async function fixture(context, mode = 'normal', foreground = true, platform = 'win32') {
  const home = await mkdtemp(join(tmpdir(), 'desktop-steps-'))
  context.after(() => rm(home, { recursive: true, force: true }))
  const window = { hwnd: '5', pid: 22, processStartedAt: '123', path: 'C:\\test.exe', app: 'test',
    title: 'private-title', foreground, bounds: { left: 20, top: 10, width: 200, height: 100 } }
  const state = { calls: [], confirms: 0, lists: 0, window, fields, mode, revision: 0, allowed: true }
  const host = createWindowsMcpToolHost({
    home, permissions: { enabled: true, isAppEnabled: path => state.allowed && path === window.path,
      get revision() { return state.revision }, list: () => [], onRevoke: () => () => {} },
    getMode: () => 'full_access', checkPolicy: () => true,
    confirmForeground: async () => { state.confirms++; return state.decision ?? 'skip-step' },
    nativeDriver: () => ({ platform, windows: async () => { state.lists++; return state.windows ?? [window] },
      inspectWindow: async expected => state.inspect?.(expected) ?? { ...window }, hasProtectedContent: async () => false, stop() {}, close() {} }),
    overlay: () => ({ show() {}, close() {} }),
    connect: async () => ({ platformLabel: 'Windows', tools: ['snapshot','screenshot','set_value','click','type_text',
      'invoke','accessibility_tree','activate_window','find','keypress','scroll','element_info'].map(short => ({ name: prefix + short, inputSchema: { type: 'object', properties: {} } })),
      async callTool(name, args) {
        const short = name.replace(prefix, '')
        state.calls.push({ short, args })
        if (short === 'BudingxActivate') window.foreground = true
        if (short === 'screenshot') return { content: [
          { type: 'text', text: JSON.stringify({ ok: true, screenshot: { method: 'printwindow', bounds: { x: 20, y: 10, width: 200, height: 100 } } }) },
          { type: 'image', mimeType: 'image/png', data: encodePng(10, 10, Buffer.alloc(400)).toString('base64') }
        ] }
        const elements = state.fields.map(id => ({ id, value: '', controlType: 'Edit', isEnabled: true }))
        const data = state.reply?.(short, args) ?? (short === 'element_info' ? {
          element: { id: args.elementId ?? fields[0], hasKeyboardFocus: true, controlType: 'Edit', isEnabled: true }
        } : short === 'snapshot' ? { elements }
          : short === 'accessibility_tree' ? { treeId: 'tree' + state.calls.length, tree: { id: 'root', children: elements } }
          : { verification: 'observed' })
        return { content: [{ type: 'text', text: JSON.stringify({ ok: true, ...data }) }] }
      }, async close() {} })
  })
  context.after(() => host.close())
  const ctx = { sessionId: 'owner', turnId: 'turn', computerMode: mode, permissionMode: 'full_access', signal: new AbortController().signal }
  await host.prepare(ctx.signal, { sessionId: 'owner', turnId: 'turn', continuation: false, mode })
  const run = (name, input, extra) => host.tools.find(tool => tool.name === name).execute(input, { ...ctx, ...extra })
  const observe = () => run('Computer', { action: 'observe' })
  return { host, state, run, observe, ctx, home }
}

test('Computer observe selects exactly one capture per mode and counts each as one observation', async context => {
  const { run, state, host } = await fixture(context)
  for (const observeAfter of [false, true, 'compact', { mode: 'full', maxNodes: 19 }, 'screenshot']) {
    const result = await run('Computer', { action: 'observe', observeAfter })
    if (observeAfter === 'screenshot') assert.equal(result.images.length, 1)
  }
  assert.deepEqual(state.calls.map(call => call.short),
    ['snapshot', 'accessibility_tree', 'accessibility_tree', 'snapshot', 'screenshot'])
  assert.equal(state.calls[3].args.maxNodes, 19)
  assert.equal(state.calls[3].args.includeScreenshot, false)
  assert.ok(state.calls.every(call => !('observeAfter' in call.args)))
  assert.equal(host.efficiency('owner').steps, 5)
  assert.equal(host.efficiency('owner').readbacks, 0)
})

test('dry-run advertises read-only observe options and cannot activate to take a screenshot', async context => {
  const { run, state, host } = await fixture(context, 'dry-run', false)
  const { properties } = host.toolsFor('dry-run')[0].parameters
  assert.ok(properties.observeAfter)
  assert.equal(properties.steps, undefined)
  await run('Computer', { action: 'observe', observeAfter: { maxNodes: 12 } })
  await assert.rejects(run('Computer', { action: 'observe', observeAfter: 'screenshot' }, { vision: false }))
  assert.deepEqual(state.calls.map(call => call.short), ['accessibility_tree'])
  assert.equal(state.calls[0].args.maxNodes, 12)
  assert.equal(state.confirms, 0)
})

for (const action of ['run', 'batch']) {
  test(action + ' applies observeAfter once at the end and preserves intermediate checks and budgets', async context => {
    const { run, observe, state, host } = await fixture(context)
    await observe()
    const result = await run('Computer', { action, steps: steps.slice(0, 2), observeAfter: 'screenshot' })
    assert.equal(result.images.length, 1)
    assert.equal(JSON.parse(result.text).completed, 2)
    assert.deepEqual(state.calls.map(call => call.short),
      ['snapshot', 'set_value', 'accessibility_tree', 'set_value', 'screenshot'])
    assert.equal(host.efficiency('owner').steps, 3)
    assert.equal(host.efficiency('owner').readbacks, 2)
    const inspect = { tool: 'computer_snapshot', input: { includeScreenshot: false } }
    await run('Computer', { action, steps: [steps[0], inspect], observeAfter: 'full' })
    const explicit = { ...steps[0], input: { ...steps[0].input, observeAfter: 'full' } }
    await run('Computer', { action, steps: [explicit], observeAfter: { mode: 'full', maxNodes: 28 } })
    assert.equal(state.calls.at(-1).args.maxNodes, 28)
    const disabled = JSON.parse(await run('Computer', { action, steps: [steps[0]], observeAfter: false }))
    assert.equal(disabled.observation, undefined)
    assert.deepEqual(state.calls.slice(5).map(call => call.short),
      ['set_value', 'snapshot', 'set_value', 'snapshot', 'set_value'])
    assert.ok(state.calls.every(call => !('observeAfter' in call.args)))
  })
}

test('coordinator rejects unknown fields, invalid modes and unavailable final checks before effects', async context => {
  const { run, state, observe } = await fixture(context, 'normal', false)
  await assert.rejects(run('Computer', { action: 'observe', app: 'fixture', window: '5' }),
    { code: COMPUTER_ERROR.INVALID_INPUT, diagnosticReason: 'invalid_parameters' })
  for (const input of [
    { action: 'observe', observeAfter: { maxNodes: 501 } },
    { action: 'observe', observeAfter: { mode: 'full', extra: true } },
    { action: 'observe', observeAfter: 'screenshot', steps },
    { action: 'status', observeAfter: false },
    { action: 'windows', something: true },
    { action: 'activate', steps },
    { action: 'stop', observeAfter: true }
  ]) await assert.rejects(run('Computer', input))
  assert.equal(state.calls.length, 0)
  state.window.foreground = true
  await observe()
  for (const action of ['run', 'batch']) {
    for (const extra of [{ observeAfter: null }, { observeAfter: 'invalid' }, { observeAfter: true, window: '5' }])
      await assert.rejects(run('Computer', { action, steps, ...extra }))
    await assert.rejects(run('Computer', { action, steps: [steps[0], { ...steps[1], observeAfter: true }] }))
    await assert.rejects(run('Computer', { action, steps: [steps[0]], observeAfter: 'screenshot' },
      { allowedToolNames: ['Computer', 'computer_set_value', 'computer_snapshot'] }))
    await assert.rejects(run('Computer', { action, steps: [steps[0]], observeAfter: 'screenshot' }, { vision: false }))
  }
  assert.deepEqual(state.calls.map(call => call.short), ['snapshot'])
})

test('run retains the DSH window object and inspects only the final state for a click and text input', async context => {
  const { run, observe, state, host } = await fixture(context)
  await observe()
  const diagnostics = []
  const result = JSON.parse(await run('Computer', { action: 'run', steps: [
    { tool: 'computer_click', input: { elementId: fields[0] } },
    { tool: 'computer_type_text', input: { text: 'draft' } }
  ] }, { desktopEfficiencyResult: value => diagnostics.push(value) }))
  assert.equal(result.completed, 2)
  assert.equal(result.ok, true)
  assert.ok(result.observation)
  assert.deepEqual(state.calls.map(call => call.short), ['snapshot','click','element_info','type_text','accessibility_tree'])
  assert.equal(host.efficiency('owner').steps, 3)
  assert.equal(host.efficiency('owner').readbacks, 1)
  assert.equal(diagnostics.at(-1).mode, 'run')
  assert.doesNotMatch(JSON.stringify(result), /draft/)
})

test('run supports image click then text and returns one explicit final screenshot', async context => {
  const { run, state } = await fixture(context)
  await run('computer_screenshot', {})
  const result = await run('Computer', { action: 'run', steps: [
    { tool: 'computer_click', input: { coordinateSpace: 'image', x: 2, y: 3 } },
    { tool: 'computer_type_text', input: { text: 'abc' } },
    { tool: 'computer_screenshot', input: {} }
  ] })
  assert.equal(result.images.length, 1)
  assert.equal(JSON.parse(result.text).completed, 3)
  assert.deepEqual(state.calls.map(call => call.short), ['screenshot','click','element_info','type_text','screenshot'])
  assert.equal(state.calls[1].args.x, 60)
  assert.equal(state.calls[1].args.y, 40)
})

test('a sent click without verified keyboard focus never dispatches text, even within one window', async context => {
  const { run, state, observe } = await fixture(context)
  await observe()
  state.reply = short => short === 'element_info'
    ? { element: { id: fields[0], hasKeyboardFocus: false, controlType: 'Edit', isEnabled: true } }
    : { verification: 'sent' }
  const attempt = { action: 'run', steps: [
    { tool: 'computer_click', input: { elementId: fields[0] } },
    { tool: 'computer_type_text', input: { text: 'draft' } }
  ] }
  const result = JSON.parse(await run('Computer', attempt))
  assert.equal(result.ok, false)
  assert.equal(result.stoppedReason, 'focus_unconfirmed')
  assert.equal(state.calls.filter(call => call.short === 'type_text').length, 0)
})

test('Auto reads back against the revalidated foreground target after consent', async context => {
  const { state, run, observe } = await fixture(context, 'auto', false)
  await observe()
  state.decision = 'allow-once'
  const result = await run('computer_click', { x: 55, y: 40 }, { desktopEfficiency: true, vision: true })
  assert.equal(result.images?.length, 1)
  assert.deepEqual(state.calls.slice(-4).map(call => call.short), ['BudingxActivate','snapshot','click','screenshot'])
})

test('find can supply a fresh target for run but a scoped search cannot arm global typing', async context => {
  const { state, run, observe } = await fixture(context)
  const fresh = 'uia:rt:3-2'
  state.reply = short => short === 'find' ? { results: [{ id: fresh, isEnabled: true }] } : undefined
  await run('computer_find', { query: 'fresh' })
  const input = { action: 'run', steps: [{ tool: 'computer_click', input: { elementId: fresh } },
    { tool: 'computer_type_text', input: { text: 'draft' } }] }
  await assert.rejects(run('Computer', input))
  assert.equal(state.calls.length, 1)
  await observe()
  await run('computer_find', { query: 'fresh' })
  const result = JSON.parse(await run('Computer', input))
  assert.equal(result.ok, true)
})

test('run refuses hidden targets, code, arbitrary keys and risky follow-ups before any effect', async context => {
  const { run, observe, state } = await fixture(context)
  await observe()
  for (const input of [
    { code: 'process.exit()' },
    { steps: [steps[0], { tool: 'computer_type_text', input: { text: 'ok', nativeWindowHandle: 5 } }] },
    { steps: [steps[0], { tool: 'computer_keypress', input: { keys: ['enter'] } }] },
    { steps: [{ tool: 'computer_keypress', input: { keys: ['ctrl', 'l'] } }] },
    { steps: [steps[0], { tool: 'computer_click', input: { x: 24, y: 20 } }] }
  ]) await assert.rejects(run('Computer', { action: 'run', ...input }))
  assert.equal(state.calls.length, 1)
})

test('run stops at the first uncertain input and cannot spill into another window', async context => {
  const { run, state, observe } = await fixture(context)
  await observe()
  state.reply = short => short === 'click' ? { verification: 'unconfirmed' } : undefined
  const result = JSON.parse(await run('Computer', { action: 'run', steps: [
    { tool: 'computer_click', input: { elementId: fields[0] } },
    { tool: 'computer_type_text', input: { text: 'must not dispatch' } }
  ] }))
  assert.equal(result.ok, false)
  assert.equal(result.skipped, 1)
  assert.deepEqual(state.calls.map(call => call.short), ['snapshot','click'])
})

test('ordinary model actions return usable evidence by default; false opts out; unknown writes never replay', async context => {
  const { run, state, observe } = await fixture(context)
  const model = { desktopEfficiency: true, vision: true }
  await observe()
  const click = await run('computer_click', { x: 45, y: 56 }, model)
  assert.equal(click.images?.length, 1)
  assert.equal(JSON.parse(click.text).readback.mode, 'screenshot')
  await run('computer_keypress', { keys: ['down'], observeAfter: false }, model)
  assert.equal(state.calls.at(-1).short, 'keypress')
  state.reply = short => short === 'type_text' ? { verification: 'unconfirmed' } : undefined
  const entered = await run('computer_type_text', { text: 'value' }, model)
  assert.match(JSON.parse(entered.text).receipt, /unconfirmed/)
  assert.equal(entered.images.length, 1)
  assert.deepEqual(state.calls.map(call => call.short), ['snapshot','click','screenshot','keypress','type_text','screenshot'])
})

test('unconfirmed typing survives automatic and explicit captures, reselection, changed method and call ID', async context => {
  const { run, state, observe, host, home } = await fixture(context)
  const text = 'private-input-1'
  const receipts = []
  const model = { vision: true, desktopEfficiency: true, desktopReceipt: receipt => receipts.push(receipt.status) }
  await observe()
  state.reply = short => short === 'type_text' ? { verified: false, verification: 'unconfirmed', verifyValue: text } : undefined
  const first = await run('computer_type_text', { text }, { ...model, callId: 'initial' })
  assert.equal(JSON.parse(JSON.parse(first.text).receipt).verification, 'unconfirmed')
  assert.equal(first.images.length, 1)
  for (const method of ['clipboard', 'sendinput']) {
    await assert.rejects(run('computer_type_text', { text, method }, { ...model, callId: method }),
      error => error.code === COMPUTER_ERROR.NOT_DISPATCHED && !error.message.includes(text))
    await run('computer_screenshot', {})
    await run('Computer', { action: 'select', window: state.window.hwnd })
    await observe()
  }
  assert.deepEqual(receipts, ['unconfirmed', 'not_dispatched', 'not_dispatched'])
  const same = { tool: 'computer_set_value', input: { elementId: fields[0], value: text } }
  for (const action of ['run', 'batch']) {
    await assert.rejects(run('Computer', { action, steps: [steps[1], same] }), { code: COMPUTER_ERROR.NOT_DISPATCHED })
  }
  assert.equal(state.calls.filter(call => call.short === 'type_text').length, 1)
  assert.equal(host.efficiency('owner').steps, 6)
  const sessions = join(home, '.budingx', 'computer', 'sessions')
  const journal = readFileSync(join(sessions, readdirSync(sessions)[0], 'journal.jsonl'), 'utf8')
  assert.doesNotMatch(first.text + journal + JSON.stringify(host.efficiency('owner')), /private-input-1/)
  state.reply = undefined
  await run('computer_type_text', { text: 'different' })
  await run('computer_type_text', { text: 'different' })
  assert.equal(state.calls.filter(call => call.short === 'type_text').length, 3)
})

test('unconfirmed run stops duplicate typing and assignment across tools before any earlier step', async context => {
  const { run, state, observe } = await fixture(context)
  const text = steps[0].input.value
  const clickThenType = { action: 'run', steps: [
    { tool: 'computer_click', input: { elementId: fields[0] } },
    { tool: 'computer_type_text', input: { text } }
  ] }
  await observe()
  state.reply = short => short === 'type_text' ? { verification: 'unconfirmed' } : undefined
  const first = JSON.parse(await run('Computer', clickThenType))
  assert.equal(first.stoppedReason, 'unconfirmed')
  assert.equal(first.results[1].verification, 'unconfirmed')
  state.reply = undefined
  await observe()
  const before = state.calls.length
  await assert.rejects(run('computer_type_text', { text, method: 'clipboard' }), { code: COMPUTER_ERROR.NOT_DISPATCHED })
  await assert.rejects(run('computer_set_value', steps[0].input), { code: COMPUTER_ERROR.NOT_DISPATCHED })
  await assert.rejects(run('Computer', clickThenType), { code: COMPUTER_ERROR.NOT_DISPATCHED })
  await assert.rejects(run('Computer', { action: 'batch', steps: [steps[1], steps[0]] }), { code: COMPUTER_ERROR.NOT_DISPATCHED })
  assert.equal(state.calls.length, before)
  const independent = JSON.parse(await run('Computer', { action: 'run', steps: [steps[1]] }))
  assert.equal(independent.ok, true)
  await run('computer_element_info', { elementId: fields[1] })
  await run('computer_type_text', { text })
  await run('computer_element_info', { elementId: fields[0] })
  await assert.rejects(run('computer_type_text', { text }), { code: COMPUTER_ERROR.NOT_DISPATCHED })
  assert.equal(state.calls.filter(call => call.short === 'type_text').length, 2)
})

test('an unknown engine receipt cannot be promoted to sent or replayed after a successful read', async context => {
  const { run, state, observe } = await fixture(context)
  const receipts = []
  await observe()
  state.reply = short => short === 'set_value' ? { verification: 'unknown' } : undefined
  const result = JSON.parse(await run('Computer', batch, { desktopReceipt: receipt => receipts.push(receipt.status) }))
  assert.deepEqual(receipts, ['unknown'])
  assert.equal(result.results[0].verification, 'unknown')
  assert.equal(result.skipped, 2)
  await observe()
  await assert.rejects(run('computer_set_value', steps[0].input), { code: COMPUTER_ERROR.NOT_DISPATCHED })
  assert.equal(state.calls.filter(call => call.short === 'set_value').length, 1)
})

test('unknown dispatch stays guarded through same-task continuation, unlike refusal or a new task', async context => {
  const { run, state, observe, host, ctx } = await fixture(context)
  const input = { text: 'private-draft' }
  await observe()
  state.reply = short => { if (short === 'type_text') throw new ComputerError(COMPUTER_ERROR.NOT_DISPATCHED) }
  await assert.rejects(run('computer_type_text', input), { code: COMPUTER_ERROR.NOT_DISPATCHED })
  await observe()
  state.reply = short => { if (short === 'type_text') throw new ComputerError(COMPUTER_ERROR.ACTION_TIMEOUT) }
  await assert.rejects(run('computer_type_text', input), { code: COMPUTER_ERROR.ACTION_TIMEOUT })
  state.reply = undefined
  await host.close()
  await host.prepare(ctx.signal, { sessionId: ctx.sessionId, turnId: 'next', taskId: ctx.turnId, continuation: true })
  await run('Computer', { action: 'observe' }, { turnId: 'next' })
  await assert.rejects(run('computer_type_text', input, { turnId: 'next' }), { code: COMPUTER_ERROR.NOT_DISPATCHED })
  await host.close()
  await host.prepare(ctx.signal, { sessionId: ctx.sessionId, turnId: 'new', taskId: 'other', continuation: false })
  await run('Computer', { action: 'observe' }, { turnId: 'new' })
  await run('computer_type_text', input, { turnId: 'new' })
  assert.equal(state.calls.filter(call => call.short === 'type_text').length, 3)
})

test('a pending batch field blocks the same focused input before Auto confirmation or activation', async context => {
  const { run, state, observe, host, ctx } = await fixture(context, 'auto', false)
  await observe()
  state.reply = short => short === 'set_value' ? { verification: 'unconfirmed' } : undefined
  const first = JSON.parse(await run('Computer', batch))
  assert.equal(first.skipped, 2)
  state.reply = undefined
  await observe()
  state.decision = 'allow-once'
  await assert.rejects(run('computer_type_text', { text: steps[0].input.value }), { code: COMPUTER_ERROR.NOT_DISPATCHED })
  assert.equal(state.confirms, 0)
  assert.deepEqual(state.calls.map(call => call.short), ['snapshot', 'set_value', 'snapshot'])
  await run('computer_set_value', steps[1].input)
  assert.equal(state.calls.at(-1).args.elementId, fields[1])
  await host.close()
  const next = { turnId: 'continued' }
  await host.prepare(ctx.signal, { ...next, sessionId: ctx.sessionId, taskId: ctx.turnId, continuation: true, mode: 'auto' })
  await run('Computer', { action: 'observe' }, next)
  await assert.rejects(run('computer_set_value', steps[0].input, next), { code: COMPUTER_ERROR.NOT_DISPATCHED })
  assert.equal(state.calls.filter(call => call.short === 'set_value').length, 2)
})

test('fresh focus evidence and other windows distinguish independent inputs without clearing the first guard', async context => {
  const { run, state, observe } = await fixture(context)
  const input = { text: 'draft' }
  let focused = fields[0]
  state.reply = (short, args) => short === 'snapshot'
    ? { elements: fields.map(id => ({ id, controlType: 'Edit', hasKeyboardFocus: id === focused })) }
    : short === 'type_text' && args._budingx_target.hwnd === '5' && focused === fields[0] ? { verified: false } : undefined
  await observe()
  await run('computer_type_text', input)
  focused = fields[1]
  await observe()
  await run('computer_type_text', input)
  focused = fields[0]
  state.windows = [state.window, { ...state.window, hwnd: '6' }]
  state.inspect = expected => state.windows.find(item => item.hwnd === expected.hwnd)
  await run('Computer', { action: 'list_windows' })
  await run('Computer', { action: 'observe', window: '6' })
  await run('computer_type_text', input)
  await run('Computer', { action: 'observe', window: '5' })
  await assert.rejects(run('computer_type_text', input), { code: COMPUTER_ERROR.NOT_DISPATCHED })
  assert.equal(state.calls.filter(call => call.short === 'type_text').length, 3)
})

test('find refreshes only verified RuntimeIds after a refused write, not coordinates or unrelated elements', async context => {
  const { run, state, observe } = await fixture(context)
  await observe()
  state.reply = short => {
    if (short === 'set_value') throw new ComputerError(COMPUTER_ERROR.NOT_DISPATCHED)
  }
  await assert.rejects(run('computer_set_value', steps[0].input), { code: COMPUTER_ERROR.NOT_DISPATCHED })
  state.reply = short => short === 'find' ? { results: [{ id: fields[1], isEnabled: true }] } : undefined
  await run('computer_find', { query: 'Editor' })
  await assert.rejects(run('computer_click', { x: 44, y: 35 }), { code: COMPUTER_ERROR.STALE_ELEMENT })
  await assert.rejects(run('computer_set_value', steps[0].input), { code: COMPUTER_ERROR.STALE_ELEMENT })
  await run('computer_set_value', steps[1].input)
  assert.equal(state.calls.at(-1).args.elementId, fields[1])
  assert.equal(state.calls.filter(call => call.short === 'set_value').length, 2)
})

test('an image-only capture retains window-scoped RuntimeIds without refreshing expired elements', async context => {
  const { run, state, observe } = await fixture(context)
  await observe()
  await run('computer_screenshot', {})
  await run('computer_click', { elementId: fields[0] })
  state.fields = fields.slice(1)
  await observe()
  await run('computer_screenshot', {})
  await assert.rejects(run('computer_click', { elementId: fields[0] }), { code: COMPUTER_ERROR.STALE_ELEMENT })
  assert.equal(state.calls.filter(call => call.short === 'click').length, 1)
})

test('evidence after an uncertain input never authorizes unrelated targets via find', async context => {
  const { run, state, observe } = await fixture(context)
  await observe()
  state.reply = short => short === 'type_text' ? { verification: 'unconfirmed' } : { results: [{ id: fields[0] }] }
  await run('computer_type_text', { text: 'uncertain' })
  await run('computer_find', { query: 'found' })
  await assert.rejects(run('computer_set_value', steps[0].input), { code: COMPUTER_ERROR.STALE_ELEMENT })
  assert.equal(state.calls.length, 3)
})

test('a later rejected or truncated find cannot keep a previously scoped write alive', async context => {
  const { run, state } = await fixture(context)
  state.reply = () => ({ results: [{ id: fields[0] }] })
  await run('computer_find', { query: 'fresh' })
  state.reply = () => ({ results: [{ id: fields[0] }], truncated: true })
  await run('computer_find', { query: 'incomplete' })
  await assert.rejects(run('computer_set_value', steps[0].input))
  assert.equal(state.calls.length, 2)
})

test('run handles navigation and scroll on the pinned image and refuses a mid-sequence surface switch', async context => {
  const { run, state } = await fixture(context)
  const press = { tool: 'computer_keypress', input: { keys: ['down'] } }
  const scroll = { tool: 'computer_scroll', input: { x: 3, y: 4, coordinateSpace: 'image', deltaY: 120 } }
  await run('computer_screenshot', {})
  const first = JSON.parse(await run('Computer', { action: 'run', steps: [scroll, scroll] }))
  assert.equal(first.completed, 2)
  assert.deepEqual(state.calls.map(call => call.short), ['screenshot','scroll','scroll','accessibility_tree'])
  state.reply = short => {
    if (short === 'keypress') state.window = { ...state.window, hwnd: 'another' }
  }
  state.inspect = () => state.window
  const interrupted = JSON.parse(await run('Computer', { action: 'run', steps: [press, press] }))
  assert.equal(interrupted.ok, false)
  assert.equal(state.calls.filter(call => call.short === 'keypress').length, 1)
})

test('dry-run pins mode, filters tools and cannot activate, write, launch or request access', async context => {
  const { host, state, run, observe } = await fixture(context, 'dry-run', false)
  assert.equal(host.toolsFor('dry-run').some(tool => tool.name === 'computer_click'), false)
  await observe()
  for (const input of [{ action: 'activate' }, batch, { action: 'launch' }]) await assert.rejects(run('Computer', input))
  await assert.rejects(run('computer_set_value', steps[0].input))
  await assert.rejects(run('computer_click', { x: 50, y: 30 }, { computerMode: 'normal' }))
  await run('Computer', { action: 'observe', app: 'missing' })
  assert.deepEqual(state.calls.map(call => call.short), ['snapshot'])
  assert.equal(state.confirms, 0)
})

test('auto never upgrades background input without a decision or repeats an uncertain write', async context => {
  const { state, run, observe } = await fixture(context, 'auto', false)
  await observe()
  assert.equal(state.window.foreground, false)
  await run('computer_set_value', steps[0].input)
  const write = state.calls.at(-1)
  assert.equal(write.args.fallbackType, false)
  assert.equal(write.args._budingx_target.backgroundValue, true)
  await assert.rejects(run('computer_click', { x: 50, y: 30 }))
  assert.equal(state.confirms, 1)
  assert.deepEqual(state.calls.map(call => call.short), ['snapshot', 'set_value'])
  state.decision = 'allow-once'
  await run('computer_click', { x: 50, y: 30 })
  assert.deepEqual(state.calls.slice(-3).map(call => call.short), ['BudingxActivate', 'snapshot', 'click'])
})

test('native action joins compact observation without forwarding host fields and invalidates old IDs', async context => {
  const { state, run, observe } = await fixture(context)
  await observe()
  state.fields = fields.slice(1)
  const result = JSON.parse(await run('computer_set_value', { ...steps[0].input, observeAfter: true }))
  assert.equal(result.readback.mode, 'compact')
  assert.deepEqual(JSON.parse(result.observation).removed, [fields[0]])
  assert.deepEqual(JSON.parse(result.observation).changed, [{ id: 'root' }])
  assert.equal(state.calls[1].args.observeAfter, undefined)
  await assert.rejects(run('computer_set_value', steps[0].input), { code: COMPUTER_ERROR.STALE_ELEMENT })
  assert.deepEqual(state.calls.map(call => call.short), ['snapshot','set_value','accessibility_tree'])
})

test('an unavailable explicit readback must fail before a single write, unlike an optional automatic check', async context => {
  const { state, run, observe } = await fixture(context)
  await observe()
  const update = { ...steps[0].input, observeAfter: 'screenshot' }
  await assert.rejects(run('computer_set_value', update, { vision: false }), { code: COMPUTER_ERROR.CAPTURE_FAILED })
  await assert.rejects(run('computer_set_value', update, { allowedToolNames: ['computer_set_value'] }))
  assert.deepEqual(state.calls.map(call => call.short), ['snapshot'])
  await run('computer_set_value', steps[0].input, { desktopEfficiency: true, allowedToolNames: ['computer_set_value'] })
  assert.deepEqual(state.calls.map(call => call.short), ['snapshot', 'set_value'])
})

test('failed readback preserves original receipt, invalid input does not dispatch', async context => {
  const { state, run, observe } = await fixture(context)
  await observe()
  await assert.rejects(run('computer_set_value', { ...steps[0].input, observeAfter: 'bogus' }))
  state.reply = short => { if (short === 'accessibility_tree') throw new Error('private-title') }
  const result = JSON.parse(await run('computer_set_value', { ...steps[0].input, observeAfter: true }))
  assert.match(result.receipt, /observed/)
  assert.ok(result.readback.error)
  assert.doesNotMatch(JSON.stringify(result), /private-title/)
  assert.equal(state.calls.filter(call => call.short === 'set_value').length, 1)
})

test('batch validates all tools and permissions before dispatch, reuses selection, budgets actions not readbacks', async context => {
  const { host, state, run, observe } = await fixture(context)
  await observe()
  await assert.rejects(run('Computer', { action: 'batch', steps: [...steps, { tool: 'Computer', input: batch }] }))
  await assert.rejects(run('Computer', batch, { allowedToolNames: ['Computer'] }))
  assert.equal(state.calls.length, 1)
  const result = JSON.parse(await run('Computer', batch, { callId: 'batch-id' }))
  assert.equal(result.completed, 3)
  assert.equal(result.ok, true)
  assert.equal(state.lists, 1)
  assert.equal(state.calls.length, 7)
  const summary = host.efficiency('owner')
  assert.equal(summary.batchSteps, 3)
  assert.equal(summary.readbacks, 3)
  assert.equal(summary.steps, 4)
  assert.doesNotMatch(JSON.stringify(summary), /private-|test.exe/)
  assert.equal(host.efficiency('another'), undefined)
})

test('uncertain second batch action stops immediately, never dispatches remaining step', async context => {
  const { state, run, observe } = await fixture(context)
  await observe()
  state.reply = (short, args) => args.elementId === fields[1] ? { verification: 'unconfirmed' } : undefined
  const result = JSON.parse(await run('Computer', batch))
  assert.equal(result.completed, 1)
  assert.equal(result.skipped, 1)
  assert.ok(result.stoppedReason)
  assert.equal(state.calls.filter(call => call.short === 'set_value').length, 2)
})

test('tree delta cursor is host owned and invalidated by a changed surface', async context => {
  const { state, run } = await fixture(context)
  const tree = () => run('computer_accessibility_tree', { showDiff: true })
  await tree()
  await tree()
  state.window.bounds = { ...state.window.bounds, left: 25 }
  await tree()
  assert.deepEqual(state.calls.map(call => call.args.treeDeltaBase), ['start','tree1','start'])
  assert.ok(state.calls.every(call => !('showDiff' in call.args)))
  await assert.rejects(run('computer_accessibility_tree', { treeDeltaBase: 'tree1' }))
})

test('quick screenshot uses a previously selected authorized window, no model or image in history', async context => {
  const { host, state, observe, ctx } = await fixture(context)
  await observe()
  await host.close()
  state.window.foreground = false
  const message = await host.quick({ kind: 'screenshot' }, ctx)
  assert.match(message, /10.*10/)
  assert.doesNotMatch(message, /private-|base64/)
  assert.equal(host.efficiency('owner').steps, 0)
  assert.equal(state.window.foreground, false)
  state.allowed = false
  await assert.rejects(host.quick({ kind: 'screenshot' }, ctx))
  assert.equal(state.calls.length, 2)
})

test('compact readback sends only changed controls; stale or truncated evidence never drives the next write', async context => {
  const { run, state, observe } = await fixture(context)
  await observe()
  const fieldsAfter = fields.map(id => ({ id, controlType: 'Edit', value: id === fields[0] ? 'changed' : '', isEnabled: true }))
  state.reply = short => short === 'accessibility_tree' ? { tree: { children: fieldsAfter } } : undefined
  const result = JSON.parse(await run('computer_set_value', { ...steps[0].input, observeAfter: true }))
  assert.match(result.observation, /changed/)
  assert.doesNotMatch(result.observation, /uia:rt:1-3/)
  state.reply = short => short === 'accessibility_tree' ? { truncated: true, tree: { children: fieldsAfter } } : undefined
  const stopped = JSON.parse(await run('Computer', batch))
  assert.equal(stopped.ok, false)
  assert.equal(stopped.stoppedReason, 'incomplete_observation')
  assert.equal(state.calls.filter(call => call.short === 'set_value').length, 2)
})

test('auto batch is pinned to background and stops before any foreground confirmation', async context => {
  const { state, run, observe } = await fixture(context, 'auto', false)
  await observe()
  const result = JSON.parse(await run('Computer', { action: 'batch', steps: [
    steps[0], { tool: 'computer_click', input: { elementId: fields[1] } }, steps[2]
  ] }))
  assert.equal(result.stoppedReason, 'requires_foreground')
  assert.equal(result.completed, 1)
  assert.equal(state.confirms, 0)
  assert.deepEqual(state.calls.map(call => call.short), ['snapshot','set_value','accessibility_tree'])
})

test('auto batch rejects a foreground race between its preflight and native tool execution', async context => {
  const { state, run, observe } = await fixture(context, 'auto', false)
  await observe()
  let probes = 0
  state.inspect = () => ({ ...state.window, foreground: ++probes > 1 })
  const result = JSON.parse(await run('Computer', { action: 'batch', steps }))
  assert.equal(result.completed, 0)
  assert.equal(state.confirms, 0)
  assert.deepEqual(state.calls.map(call => call.short), ['snapshot'])
})

test('unstable element tokens and missing readback capability stop the whole batch before any writes', async context => {
  const { state, run, observe } = await fixture(context)
  state.fields = [...fields, 'uia:active.4']
  await observe()
  await assert.rejects(run('Computer', { action: 'batch', steps: [
    steps[0], { tool: 'computer_set_value', input: { elementId: 'uia:active.4', value: 'wrong target' } }
  ] }))
  await assert.rejects(run('Computer', batch, { allowedToolNames: ['Computer', 'computer_set_value'] }))
  assert.deepEqual(state.calls.map(call => call.short), ['snapshot'])
})

test('macOS snapshot-scoped element tokens are not accepted for write batches, but single actions remain available', async context => {
  const { state, run, observe } = await fixture(context, 'normal', true, 'darwin')
  await observe()
  await assert.rejects(run('Computer', batch))
  assert.deepEqual(state.calls.map(call => call.short), ['snapshot'])
  await run('computer_set_value', steps[0].input)
  assert.equal(state.calls.at(-1).short, 'set_value')
})

test('batch reports the last dispatched action even when its verification read fails', async context => {
  const { state, run, observe } = await fixture(context)
  await observe()
  state.reply = short => { if (short === 'accessibility_tree') throw new Error('private-text') }
  const result = JSON.parse(await run('Computer', batch))
  assert.equal(result.ok, false)
  assert.equal(result.results[0].verification, 'observed')
  assert.equal(result.stoppedReason, 'readback_failed')
  assert.equal(result.skipped, 2)
  assert.doesNotMatch(JSON.stringify(result), /private-text/)
  assert.equal(state.calls.filter(call => call.short === 'set_value').length, 1)
})

test('efficiency report never pairs a different turn, exposes private data or retains a cleared summary', async context => {
  const { host, run, observe } = await fixture(context)
  await observe()
  await run('Computer', batch)
  await host.close()
  const summary = host.efficiency('owner')
  const usage = { turnId: 'turn', sessionId: 'owner', modelRequests: 3, inputTokens: 10, outputTokens: 2 }
  assert.match(formatEfficiencyReport(summary, usage), /模型请求 3.*10\/2/)
  assert.match(formatEfficiencyReport(summary, { ...usage, turnId: 'other' }), /模型请求 不可测/)
  assert.doesNotMatch(formatEfficiencyReport(summary, usage), /private|test.exe/)
  host.resetEfficiency()
  assert.equal(host.efficiency('owner'), undefined)
})

async function runScriptedSession(context, program) {
  const { host, state } = await fixture(context)
  const requests = []
  const provider = createOpenAiProvider({ baseUrl: 'http://localhost', fetchImpl: async (_, options) => {
    const index = requests.push(JSON.parse(options.body))
    const call = program[index - 1]
    const delta = call ? { tool_calls: [{ index: 0, id: 'step' + index, function: { name: call.tool, arguments: JSON.stringify(call.input) } }] }
      : { content: 'done' }
    return new Response([{ delta }, { finish_reason: call ? 'tool_calls' : 'stop' }]
      .map(choice => 'data: ' + JSON.stringify({ choices: [choice] }) + '\n\n').join('') + 'data: [DONE]\n\n',
    { headers: { 'content-type': 'text/event-stream' } })
  } })
  const session = new Session({ provider, tools: host.tools, permissionPolicy: { getMode: () => 'full_access', decide: () => ({ action: 'allow' }) },
    approval: { request: async () => ({ outcome: 'deny', via: 'policy' }) },
    resolveSnapshot: () => ({ model: 'fixture', modelId: 'fixture', baseUrlHost: 'fixture', capabilities: { tools: true } }) })
  context.after(() => session.dispose())
  const events = []
  await new Promise(resolve => {
    session.on(event => {
      events.push(event)
      if (event.type === 'turn_finalized') resolve()
    })
    session.submit('fill the three fields')
  })
  assert.equal(events.at(-1).outcome, 'completed', JSON.stringify(events.slice(-4)))
  assert.deepEqual(state.calls.filter(call => call.short === 'set_value').map(call => call.args.elementId), fields)
  assert.equal(host.efficiency('owner'), undefined)
  return { requests, summary: host.efficiency(session.id) }
}

test('session E2E: the same three writes require 2 tool calls with batch versus 7 sequential calls', async context => {
  const initial = { tool: 'Computer', input: { action: 'observe' } }
  const normal = await runScriptedSession(context, [initial, ...steps.flatMap(step => [
    step, { tool: 'computer_accessibility_tree', input: {} }
  ])])
  const optimized = await runScriptedSession(context, [initial, { tool: 'Computer', input: batch }])
  assert.equal(normal.requests.length, 8)
  assert.equal(optimized.requests.length, 3)
  assert.equal(normal.summary.toolCalls, 7)
  assert.equal(optimized.summary.toolCalls, 2)
  assert.equal(optimized.summary.batchSteps, 3)
  assert.match(JSON.stringify(optimized.requests.at(-1).messages), /completed.*3/)
})
