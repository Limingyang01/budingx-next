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

async function fixture(context, mode = 'normal', foreground = true, platform) {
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
      'invoke','accessibility_tree','activate_window','find','keypress','scroll','element_info','double_click'].map(short => ({ name: prefix + short, inputSchema: { type: 'object', properties: {} } })),
      async callTool(name, args) {
        const short = name.replace(prefix, '')
        state.calls.push({ short, args })
        if (short === 'BudingxActivate') {
          for (const candidate of state.windows ?? [window]) candidate.foreground = candidate.hwnd === args._budingx_target.hwnd
        }
        if (short === 'screenshot') return { content: [
          { type: 'text', text: JSON.stringify({ ok: true, screenshot: { method: 'printwindow', bounds: { x: 20, y: 10, width: 200, height: 100 } } }) },
          { type: 'image', mimeType: 'image/png', data: encodePng(10, 10, Buffer.alloc(400, state.color ?? 0)).toString('base64') }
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
    for (const extra of [{ observeAfter: null }, { observeAfter: 'invalid' }, { observeAfter: true, window: '6' }])
      await assert.rejects(run('Computer', { action, steps, ...extra }))
    await assert.rejects(run('Computer', { action, steps: [steps[0], { ...steps[1], observeAfter: true }] }))
    await assert.rejects(run('Computer', { action, steps: [steps[0]], observeAfter: 'screenshot' },
      { allowedToolNames: ['Computer', 'computer_set_value', 'computer_snapshot'] }))
    await assert.rejects(run('Computer', { action, steps: [steps[0]], observeAfter: 'screenshot' }, { vision: false }))
  }
  assert.deepEqual(state.calls.map(call => call.short), ['snapshot'])
})

for (const action of ['run', 'batch']) {
  test(action + ' validates the requested readback before writing even with a trailing observation', async context => {
    const { state, run, observe } = await fixture(context)
    await observe()
    const snapshot = { tool: 'computer_snapshot', input: { includeScreenshot: false } }
    const request = { action, steps: [steps[0], snapshot], observeAfter: 'screenshot' }
    await assert.rejects(run('Computer', request, { vision: false }), { code: COMPUTER_ERROR.CAPTURE_FAILED })
    await assert.rejects(run('Computer', request, { allowedToolNames: ['Computer','computer_snapshot','computer_set_value'] }),
      { code: COMPUTER_ERROR.TARGET_DENIED })
    await assert.rejects(run('Computer', request), { diagnosticReason: 'invalid_read_option' })
    assert.deepEqual(state.calls.map(call => call.short), ['snapshot'])
    const result = await run('Computer', { ...request, steps: [steps[0], { tool: 'computer_screenshot', input: {} }] })
    assert.equal(result.images?.length, 1)
    assert.deepEqual(state.calls.map(call => call.short), ['snapshot','set_value','screenshot'])
  })
}

for (const action of ['run', 'batch']) {
  test(action + ' accepts an exact window assertion without switching, extra reads or forwarding the handle', async context => {
    const { run, state, observe } = await fixture(context)
    const request = { action, steps: [steps[0]], window: '5', observeAfter: true }
    await assert.rejects(run('Computer', request))
    await observe()
    const answer = JSON.parse(await run('Computer', request))
    assert.equal(answer.completed, 1)
    assert.deepEqual(state.calls.map(call => call.short), ['snapshot', 'set_value', 'accessibility_tree'])
    assert.ok(state.calls.every(call => !('window' in call.args)))
    for (const window of [5, '', null, '6', ' 5']) {
      await assert.rejects(run('Computer', { ...request, window }), { diagnosticReason: 'invalid_window' })
    }
    await assert.rejects(run('Computer', { ...request, app: 'fixture' }))
    await assert.rejects(run('Computer', { ...request, steps: [{ ...steps[0], input: { ...steps[0].input, window: '5' } }] }))
    state.inspect = target => ({ ...target, processStartedAt: 'other' })
    const stopped = JSON.parse(await run('Computer', request))
    assert.equal(stopped.ok, false)
    assert.equal(state.calls.filter(call => call.short === 'set_value').length, 1)
  })
}

test('a visual run supplies the next image before a double click, with no extra model screenshot request', async context => {
  const { run, state } = await fixture(context)
  const model = { desktopEfficiency: true, vision: true }
  const point = { x: 4, y: 5, coordinateSpace: 'image' }
  const click = { tool: 'computer_click', input: point }
  const double = { tool: 'computer_double_click', input: point }
  await run('computer_screenshot', {})
  const first = await run('Computer', { action: 'run', steps: [click] }, model)
  assert.equal(first.images?.length, 1)
  const second = await run('Computer', { action: 'run', steps: [double] }, model)
  assert.equal(second.images?.length, 1)
  assert.deepEqual(state.calls.map(call => call.short), ['screenshot', 'click', 'screenshot', 'double_click', 'screenshot'])
  assert.deepEqual(state.calls.filter(call => call.short.endsWith('click')).map(call => [call.args.x, call.args.y]), [[100, 60], [100, 60]])
  const explicit = await run('Computer', { action: 'run', steps: [click], observeAfter: 'compact' }, model)
  assert.equal(typeof explicit, 'string')
  assert.equal(state.calls.at(-1).short, 'accessibility_tree')
  await assert.rejects(run('computer_double_click', point, model), { code: COMPUTER_ERROR.STALE_ELEMENT })
  assert.equal(state.calls.filter(call => call.short === 'double_click').length, 1)
})

test('Windows compares actual click frames and blocks only a repeated unchanged target before dispatch', async context => {
  const { run, state } = await fixture(context)
  const reports = []
  const model = { desktopEfficiency: true, vision: true, desktopVisual: report => reports.push(report) }
  const point = { coordinateSpace: 'image', x: 3, y: 4 }
  const click = () => run('computer_click', point, model)
  await run('computer_screenshot', {}, model)
  const first = await click()
  assert.match(first.text, /unchanged/)
  assert.equal(first.images.length, 1)
  await run('Computer', { action: 'windows' }, model)
  const next = await click()
  assert.match(next.text, /不要重复点击/)
  await run('computer_screenshot', {}, model)
  await assert.rejects(click(), { code: COMPUTER_ERROR.NOT_DISPATCHED, diagnosticReason: 'unchanged_target' })
  const wrapped = { action: 'run', steps: [{ tool: 'computer_click', input: point }] }
  const stopped = JSON.parse(await run('Computer', wrapped, model))
  assert.equal(stopped.ok, false)
  assert.equal(state.calls.filter(item => item.short === 'click').length, 2)
  await run('computer_click', { ...point, x: 5 }, model)
  assert.equal(state.calls.filter(item => item.short === 'click').length, 3)
  state.color = 255
  await click()
  assert.deepEqual(reports.map(item => item.state), ['unchanged','unchanged','blocked','blocked','unchanged','changed'])
  assert.deepEqual(reports.slice(0,2).map(item => item.repeats), [1,2])
  assert.ok(reports.every(item => Object.keys(item).every(key => ['state','repeats'].includes(key))))
  assert.equal(state.calls.filter(item => item.short === 'screenshot').length, 6)
})

test('no-progress feedback does not recommend unavailable tools or wrongly claim that the observation expired', async context => {
  const { run } = await fixture(context)
  const owner = { desktopEfficiency: true, vision: true, allowedToolNames: ['computer_click','computer_screenshot'] }
  const click = () => run('computer_click', { coordinateSpace: 'image', x: 1, y: 4 }, owner)
  await run('computer_screenshot', {}, owner)
  const first = await click()
  assert.doesNotMatch(first.text, /控件树|accessibility_tree/)
  await click()
  await assert.rejects(click(), error => {
    assert.equal(error.diagnosticReason, 'unchanged_target')
    assert.doesNotMatch(error.message, /旧观察已失效|控件树|accessibility_tree/)
    assert.match(error.message, /未派发/)
    return true
  })
})

test('a changed desktop layout invalidates click evidence even if the same window and pixels return', async context => {
  const { run, state } = await fixture(context)
  const model = { desktopEfficiency: true, vision: true }
  const click = () => run('computer_click', { coordinateSpace: 'image', x: 2, y: 2 }, model)
  state.window.desktopLayout = 'first'
  await run('computer_screenshot', {}, model)
  await click()
  await click()
  state.window.desktopLayout = 'second'
  await run('Computer', { action: 'observe', app: 'test', observeAfter: 'screenshot' }, model)
  await click()
  assert.equal(state.calls.filter(item => item.short === 'click').length, 3)
})

test('a fresh different image clears the same-point guard, unknown outcomes never count as visual success', async context => {
  const { run, state } = await fixture(context)
  const changes = []
  const owner = { desktopEfficiency: true, vision: true, desktopVisual: event => changes.push(event.state) }
  const click = () => run('computer_click', { coordinateSpace: 'image', x: 2, y: 2 }, owner)
  await run('computer_screenshot', {}, owner)
  await click()
  await click()
  state.color = 250
  await run('computer_screenshot', {}, owner)
  await click()
  state.reply = short => short === 'click' ? { verification: 'unconfirmed' } : undefined
  const unknown = await click()
  assert.match(unknown.text, /unconfirmed/)
  assert.deepEqual(changes, ['unchanged','unchanged','unchanged'])
})

test('run does not infer a double click, admit a submission or escalate a scoped readback', async context => {
  const { run, state, observe } = await fixture(context)
  const click = { tool: 'computer_click', input: { elementId: fields[0] } }
  const double = { tool: 'computer_double_click', input: { elementId: fields[0] } }
  const press = keys => ({ tool: 'computer_keypress', input: { keys } })
  await observe()
  for (const invalid of [[click, click], [double, steps[1]], [double, press(['enter'])]]) {
    await assert.rejects(run('Computer', { action: 'run', steps: invalid }), { diagnosticReason: 'program_sequence' })
  }
  await assert.rejects(run('Computer', { action: 'run', steps: [press(['ctrl', 'v'])] }),
    { diagnosticReason: 'program_key', message: /computer_keypress/ })
  await assert.rejects(run('Computer', { action: 'run', steps: [double] }, { allowedToolNames: ['Computer', 'computer_click'] }))
  assert.equal(state.calls.length, 1)
  const allowed = ['Computer', 'computer_keypress', 'computer_accessibility_tree']
  const result = await run('Computer', { action: 'run', steps: [press(['ArrowDown'])] },
    { desktopEfficiency: true, vision: true, allowedToolNames: allowed })
  assert.equal(JSON.parse(result).completed, 1)
  assert.deepEqual(state.calls.map(call => call.short), ['snapshot', 'keypress', 'accessibility_tree'])
  assert.deepEqual(state.calls[1].args.keys, ['down'])
})

for (const source of ['single', 'run']) {
  test(source + ' attaches the fresh owned dialog to the original receipt without another action', async context => {
    const { state, observe, run } = await fixture(context)
    const main = state.window
    const dialog = { ...main, hwnd: '7', ownerHwnd: main.hwnd, title: 'fixture dialog' }
    const model = { vision: true, desktopEfficiency: true }
    await observe()
    state.inspect = expected => (state.windows ?? [main]).find(item => item.hwnd === expected.hwnd)
    state.reply = short => {
      if (short === 'click') state.windows = [{ ...main, foreground: false }, dialog]
      if (short === 'keypress') state.windows = [main]
      return { verification: 'sent' }
    }
    const click = { tool: 'computer_click', input: { elementId: fields[0] } }
    const result = source === 'run'
      ? await run('Computer', { action: 'run', steps: [click], observeAfter: 'screenshot' }, model)
      : await run(click.tool, { ...click.input, observeAfter: 'screenshot' }, model)
    assert.equal(result.images?.length, 1)
    assert.equal(JSON.parse(result.text).readback.windowChanged, true)
    assert.match(result.text, /sent/)
    assert.equal(state.calls.at(-1).args._budingx_target.hwnd, dialog.hwnd)
    const back = await run('computer_keypress', { keys: ['escape'] }, model)
    assert.equal(back.images?.length, 1)
    assert.equal(state.calls.at(-1).args._budingx_target.hwnd, main.hwnd)
    assert.deepEqual(state.calls.map(call => call.short), ['snapshot', 'click', 'screenshot', 'keypress', 'screenshot'])
  })
}

test('a changed window cannot silently grant a new target or run the next step', async context => {
  const { state, observe, run } = await fixture(context)
  const main = state.window
  const other = { ...main, hwnd: '7', title: 'unrelated' }
  await observe()
  state.inspect = expected => (state.windows ?? [main]).find(item => item.hwnd === expected.hwnd)
  state.reply = short => {
    if (short === 'click') state.windows = [{ ...main, foreground: false }, other]
    return { verification: 'sent' }
  }
  const result = await run('Computer', { action: 'run', steps: [
    { tool: 'computer_click', input: { elementId: fields[0] } },
    { tool: 'computer_type_text', input: { text: 'do not dispatch' } }
  ] }, { vision: true, desktopEfficiency: true })
  assert.equal(JSON.parse(result).ok, false)
  assert.deepEqual(state.calls.map(call => call.short), ['snapshot', 'click'])
})

test('malformed program input identifies the failing step before any dispatch', async context => {
  const { run, observe, state } = await fixture(context)
  await observe()
  for (const [bad, reason] of [
    [{ tool: 'computer_set_value' }, 'program_shape'],
    [{ tool: 'private_action', input: {} }, 'program_tool'],
    [{ ...steps[1], input: { ...steps[1].input, window: '5' } }, 'program_target'],
    [{ ...steps[1], observeAfter: false }, 'program_shape']
  ]) {
    await assert.rejects(run('Computer', { action: 'run', steps: [steps[0], bad] }),
      { diagnosticReason: reason, stepIndex: 1 })
  }
  assert.equal(state.calls.length, 1)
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
  assert.match(formatEfficiencyReport(host.efficiency('owner')), /进入执行 run 1.*batch 0/)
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

test('AC16: an unconfirmed input can be verified only by a fresh exact value on the same focused control', async context => {
  for (const variant of ['exact','other','moved','password','truncated','unreadable','different','unknown','disabled','denied','opt-out']) {
    const { state, run, observe } = await fixture(context)
    const text = 'private-field-003'
    const statuses = []
    const element = { id: fields[0], hasKeyboardFocus: true, isEnabled: true, isOffscreen: false, controlType: 'Edit' }
    state.reply = short => {
      if (short === 'snapshot') return { elements: [{ ...element, value: '' }] }
      if (short === 'type_text') return { verification: variant === 'unknown' ? 'unknown' : 'unconfirmed', verified: false, verifyValue: text }
      if (short === 'element_info') return { truncated: variant === 'truncated', unreadable: variant === 'unreadable',
        element: { ...element, id: variant === 'other' ? fields[1] : fields[0], hasKeyboardFocus: variant !== 'moved',
          isPassword: variant === 'password', isEnabled: variant !== 'disabled', value: variant === 'different' ? text + text : text } }
    }
    await observe()
    const result = await run('computer_type_text', { text, ...(variant === 'opt-out' ? { observeAfter: false } : {}) }, {
      desktopEfficiency: true, desktopReceipt: receipt => statuses.push(receipt.status),
      ...(variant === 'denied' ? { allowedToolNames: ['computer_type_text','computer_screenshot'] } : {})
    })
    const receipt = JSON.parse(typeof result === 'string' ? result : JSON.parse(result.text).receipt)
    assert.equal(receipt.verification, variant === 'exact' ? 'observed' : variant === 'unknown' ? 'unknown' : 'unconfirmed', variant)
    assert.deepEqual(statuses, [receipt.verification])
    assert.ok(!JSON.stringify(receipt).includes(text))
    const probes = state.calls.filter(call => call.short === 'element_info')
    assert.equal(probes.length, ['unknown','denied','opt-out'].includes(variant) ? 0 : 1)
    if (probes.length) assert.equal(probes[0].args.detailLevel, 'full')
    if (variant !== 'exact') {
      await observe()
      await assert.rejects(run('computer_type_text', { text }), { code: COMPUTER_ERROR.NOT_DISPATCHED })
    }
    assert.equal(state.calls.filter(call => call.short === 'type_text').length, 1)
  }
})

test('AC16: screenshot click followed by typing uses scoped focused-value evidence, not a second write or OCR', async context => {
  for (const variant of ['exact','unreadable','unknown','changed']) {
    const { state, run } = await fixture(context)
    const model = { desktopEfficiency: true, vision: true }
    await run('computer_screenshot', {}, model)
    state.color = 1
    await run('computer_click', { x: 2, y: 3, coordinateSpace: 'image' }, model)
    state.reply = short => {
      if (short !== 'type_text') return
      if (variant === 'changed') state.window.title = 'another'
      return { verified: false, verification: variant === 'unknown' ? 'unknown' : 'unconfirmed',
        method: 'clipboard-paste', focusValueMatched: variant !== 'unreadable', inputVerifyMs: 8 }
    }
    const result = await run('computer_type_text', { text: 'private-test' }, model)
    const output = typeof result === 'string' ? result : result.text
    assert.doesNotMatch(output, /private-test|verifyValue/)
    const receipt = JSON.parse(JSON.parse(output).receipt)
    assert.equal(receipt.verification, variant === 'exact' ? 'observed' : variant === 'unknown' ? 'unknown' : 'unconfirmed')
    assert.deepEqual(state.calls.map(item => item.short), ['screenshot','click','screenshot','type_text',
      ...(variant === 'changed' ? [] : ['screenshot'])])
  }
})

test('AC16: focus lost before dispatch observes only a verified owned popup, never replays a click', async context => {
  for (const related of [true, false]) {
    const { state, run, observe } = await fixture(context)
    await observe()
    state.window.foreground = false
    const popup = { ...state.window, foreground: true, hwnd: '9', ownerHwnd: related ? '5' : undefined }
    state.windows = [state.window, popup]
    state.inspect = expected => state.windows.find(window => window.hwnd === expected.hwnd)
    const frames = []
    await assert.rejects(run('computer_click', { elementId: fields[0] }, {
      desktopEfficiency: true, vision: true, desktopRecoveryFrame(image) { frames.push(image); return true }
    }), { code: COMPUTER_ERROR.FOCUS_CHANGED })
    assert.equal(frames.length, related ? 1 : 0)
    assert.deepEqual(state.calls.map(item => item.short), related ? ['snapshot','screenshot'] : ['snapshot'])
    if (related) assert.equal(state.calls.at(-1).args._budingx_target.hwnd, '9')
  }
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
  const mixed = { ...usage, modelMs: 76000, commandMs: 46000, commandCalls: 6, commandPending: 3, toolErrors: 8,
    modelPhases: { samples: 2, firstMs: 10500, tailMs: 62000 }, unchangedClicks: 2, reusedImages: 1, blockedClicks: 1 }
  const report = formatEfficiencyReport(summary, mixed)
  assert.match(report, /主模型耗时 76000.*ms/)
  assert.match(report, /桌面报错 8/)
  assert.match(report, /有响应的请求 2.*首段前累计 10500 ms.*首段后累计 62000 ms/)
  assert.match(report, /画面不变 2.*复用图片 1.*拦截重复点击 1/)
  assert.match(report, /命令 6.*前台等待 46000.*ms.*未结束 3/)
  assert.doesNotMatch(formatEfficiencyReport(summary, { ...mixed, turnId: 'other' }), /76000|46000|桌面报错 8/)
  assert.match(formatEfficiencyReport(summary, { ...usage, turnId: 'other' }), /模型请求 不可测/)
  assert.doesNotMatch(formatEfficiencyReport(summary, usage), /private|test.exe/)
  const totals = { ...usage, modelRequests: 27, inputTokens: 1236313, cachedTokens: 1164544, outputTokens: 3480 }
  assert.match(formatEfficiencyReport(summary, totals), /本轮缓存命中 94\.19%.*1164544.*1236313/)
  assert.match(formatEfficiencyReport(summary, { ...totals, cachedTokens: 0 }), /本轮缓存命中 0\.00%/)
  assert.doesNotMatch(formatEfficiencyReport(summary, { ...totals, cachedTokens: undefined }), /本轮缓存命中 [\d.]+%/)
  assert.doesNotMatch(formatEfficiencyReport(summary, { ...totals, sessionId: 'another' }), /94\.19%|1164544/)
  assert.match(formatEfficiencyReport({ ...summary, outcome: 'failed' }, { ...totals, turnOutcome: 'completed', toolErrors: 6 }),
    /Computer · normal · 失败[\s\S]*桌面报错 6/)
  host.resetEfficiency()
  assert.equal(host.efficiency('owner'), undefined)
})

async function runScriptedSession(context, program, expectedFields = fields, setup) {
  const { host, state } = await fixture(context)
  setup?.(state)
  const requests = []
  const provider = createOpenAiProvider({ baseUrl: 'http://localhost', fetchImpl: async (_, options) => {
    const index = requests.push(JSON.parse(options.body))
    const response = program[index - 1]
    const call = typeof response === 'string' ? undefined : response
    const delta = call ? { tool_calls: [call].flat().map((step, position) => ({
      index: position, id: 'step' + index + '-' + position, function: { name: step.tool, arguments: JSON.stringify(step.input) }
    })) }
      : { content: response ?? 'done' }
    return new Response([{ delta }, { finish_reason: call ? 'tool_calls' : 'stop' }]
      .map(choice => 'data: ' + JSON.stringify({ choices: [choice] }) + '\n\n').join('') + 'data: [DONE]\n\n',
    { headers: { 'content-type': 'text/event-stream' } })
  } })
  const session = new Session({ provider, tools: host.tools, tracer: state.tracer,
    resolveComputerCapability: () => ({ enabled: true, supported: true, platform: 'Windows', hasApplications: true }),
    permissionPolicy: { getMode: () => 'full_access', decide: () => ({ action: 'allow' }) },
    approval: { request: async () => ({ outcome: 'deny', via: 'policy' }) },
    resolveSnapshot: () => ({ model: 'fixture', modelId: 'fixture', baseUrlHost: 'fixture', capabilities: { tools: true, vision: true } }) })
  context.after(() => session.dispose())
  const events = []
  await new Promise(resolve => {
    session.on(event => {
      events.push(event)
      if (event.type === 'turn_finalized') resolve()
    })
    session.submit(state.instruction ?? 'fill the three fields')
  })
  assert.equal(events.at(-1).outcome, 'completed', JSON.stringify(events.slice(-4)))
  assert.deepEqual(state.calls.filter(call => call.short === 'set_value').map(call => call.args.elementId), expectedFields)
  assert.equal(host.efficiency('owner'), undefined)
  return { session, requests, summary: host.efficiency(session.id), actions: state.calls.map(call => call.short), events }
}

function twoWindows(state) {
  state.windows = [state.window, { ...state.window, hwnd: '7', pid: 45, processStartedAt: '456', foreground: false }]
  state.inspect = expected => ({ ...state.windows.find(item => item.hwnd === expected.hwnd) })
}

const coordinator = (action, args = {}) => ({ tool: 'Computer', input: { action, ...args } })
const hasImage = request => JSON.stringify(request.messages).includes('data:image/png')

test('AC20 explicit compact and screenshot can check an uncertain write once, without changing its receipt', async context => {
  for (const mode of ['compact', 'screenshot', undefined, false]) {
    const { state, run, observe } = await fixture(context)
    await observe()
    state.reply = short => short === 'type_text' ? { verification: 'unconfirmed' } : undefined
    const reports = []
    const result = await run('computer_type_text', { text: 'draft', observeAfter: mode },
      { desktopEfficiency: true, desktopEfficiencyResult: result => reports.push(result) })
    const parsed = JSON.parse(typeof result === 'string' ? result : result.text)
    if (mode === false) {
      assert.equal(reports.length, 0)
      assert.equal(state.calls.length, 2)
    } else {
      assert.equal(parsed.readback.error, undefined)
      assert.match(parsed.receipt, /unconfirmed/)
      assert.equal(reports[0].outcome, 'completed')
      assert.equal(state.calls[2].short, mode === 'compact' ? 'accessibility_tree' : 'screenshot')
      assert.equal(state.calls.length, 3)
    }
    await assert.rejects(run('computer_type_text', { text: 'draft' }), { code: COMPUTER_ERROR.NOT_DISPATCHED })
    assert.equal(state.calls.filter(call => call.short === 'type_text').length, 1)
  }
})

test('AC20 explicit checks fail closed on changed bounds and report only bounded failure reasons', async context => {
  for (const reason of ['target_changed','readback_failed','incomplete_observation']) {
    const { run, state, observe } = await fixture(context)
    await observe()
    const reports = []
    state.reply = short => {
      if (short === 'click' && reason === 'target_changed')
        state.window.bounds = { ...state.window.bounds, left: 45 }
      if (short === 'accessibility_tree') {
        if (reason === 'readback_failed') throw Error('PRIVATE_REASON')
        return { tree: { id: 'root' }, truncated: true }
      }
    }
    const result = await run('computer_click', { elementId: fields[0], observeAfter: true },
      { desktopEfficiency: true, desktopEfficiencyResult: value => reports.push(value) })
    assert.equal(reports[0].outcome, 'failed')
    assert.equal(reports[0].readbackFailure, reason)
    assert.match(result, /不要重放|不得重放/)
    assert.doesNotMatch(JSON.stringify(reports) + result, /PRIVATE_REASON/)
    assert.equal(state.calls.filter(call => call.short === 'click').length, 1)
  }
})

test('AC20 unique visible stable controls take precedence; ambiguity and incomplete observations never pick a target', async context => {
  for (const variant of ['unique','duplicate','truncated','hidden','unrelated','substring']) {
    const { run, state } = await fixture(context)
    const target = { id: fields[0], controlType: 'ListItem', name: 'Quarterly report', isEnabled: true, isOffscreen: variant === 'hidden' }
    state.reply = () => ({ elements: [target, ...(variant === 'duplicate' ? [{ ...target, id: fields[1] }] : [])],
      truncated: variant === 'truncated' })
    const result = JSON.parse(await run('Computer', { action: 'observe' }, {
      userRequest: variant === 'unrelated' ? 'open a different item' : variant === 'substring' ? 'open Quarterly reports' : 'open Quarterly report', desktopEfficiency: true
    }))
    if (variant === 'unique') {
      assert.equal(result.visibleTarget.elementId, fields[0])
      assert.match(result.visibleTarget.hint, /不.*搜索/)
      assert.ok(!JSON.stringify(result.visibleTarget).includes(target.name))
    } else assert.equal(result.visibleTarget, undefined)
    assert.deepEqual(state.calls.map(call => call.short), ['snapshot'])
  }
})

test('AC20 covered click recovers one authorized owned window only, without calling activation or retrying the click', async context => {
  for (const variant of ['owned','foreign','denied']) {
    const { state, run, observe } = await fixture(context)
    await observe()
    const frames = [], receipts = []
    state.reply = short => {
      if (short !== 'click') return
      state.window.foreground = false
      const popup = { ...state.window, hwnd: '8', ownerHwnd: '5', foreground: true,
        processStartedAt: variant === 'foreign' ? 'changed' : state.window.processStartedAt }
      state.windows = [state.window, popup]
      state.inspect = expected => state.windows.find(item => item.hwnd === expected.hwnd)
      throw new ComputerError(COMPUTER_ERROR.POINT_COVERED)
    }
    await assert.rejects(run('computer_click', { elementId: fields[0] }, {
      desktopEfficiency: true, vision: true, desktopRecoveryFrame: image => !!frames.push(image),
      desktopReceipt: receipt => receipts.push(receipt.status),
      ...(variant === 'denied' ? { allowedToolNames: ['computer_click'] } : {})
    }), { code: COMPUTER_ERROR.POINT_COVERED })
    assert.equal(frames.length, variant === 'owned' ? 1 : 0)
    assert.deepEqual(receipts, ['unknown'])
    assert.deepEqual(state.calls.map(item => item.short), ['snapshot','click',...(variant === 'owned' ? ['screenshot'] : [])])
  }
})

test('AC20 target denials preserve a safe subreason without native payloads', async context => {
  for (const [token, reason] of [['HOST_INPUT_DENIED','host_input_denied'],['INPUT_TARGET_ACCESS_UNCONFIRMED','target_access_unconfirmed']]) {
    const { state, run, observe } = await fixture(context)
    await observe()
    state.reply = () => { throw Object.assign(Error(token + ': PRIVATE'), { code: 'BUDINGX_MCP_TOOL_ERROR' }) }
    await assert.rejects(run('computer_click', { elementId: fields[0] }), error =>
      error.code === COMPUTER_ERROR.TARGET_DENIED && error.diagnosticReason === reason && !error.message.includes('PRIVATE'))
  }
})

test('AC20 submit flags cannot enter batches, change a read, or bypass the current goal or preflight', async context => {
  const { state, run, observe } = await fixture(context)
  await observe()
  const click = { tool: 'computer_click', input: { elementId: fields[0], submit: true } }
  await assert.rejects(run(click.tool, click.input), { code: COMPUTER_ERROR.INVALID_INPUT })
  const goal = { desktopGoal: 'submit' }
  await assert.rejects(run('computer_screenshot', { submit: true }, goal))
  for (const action of ['batch','run']) {
    await assert.rejects(run('Computer', { action, steps: [steps[0],click] }, goal))
  }
  assert.deepEqual(state.calls.map(item => item.short), ['snapshot'])
})

test('AC20 run rejection names the double-click tool but never guesses or dispatches it', async context => {
  const { run, state, observe } = await fixture(context)
  await observe()
  const click = { tool: 'computer_click', input: { elementId: fields[0] } }
  await assert.rejects(run('Computer', { action: 'run', steps: [click,click] }),
    { diagnosticReason: 'program_sequence', message: /computer_double_click/ })
  assert.deepEqual(state.calls.map(item => item.short), ['snapshot'])
})

function preparedDialog(state) {
  state.instruction = '把指定文件发送给收件人'
  const main = state.window
  const dialog = { ...main, hwnd: '7', title: 'Choose', ownerHwnd: main.hwnd }
  state.windows = [{ ...main, foreground: false },dialog]
  state.inspect = target => state.windows.find(item => item.hwnd === target.hwnd)
  state.reply = short => {
    if (short === 'click') {
      state.windows = [main]
      return { verification: 'sent' }
    }
  }
}

const pickFile = [coordinator('windows'), coordinator('observe', { window: '7' }),
  { tool: 'computer_click', input: { elementId: fields[0], observeAfter: 'screenshot' } }]

test('AC20 a file picker closing and a draft screenshot cannot produce a streamed or persisted success', async context => {
  const result = await runScriptedSession(context, [
    ...pickFile, { tool: 'computer_screenshot', input: {} }, '已完成，附件已发送。', '已发送成功。'
  ], [], preparedDialog)
  assert.deepEqual(result.actions, ['snapshot','click','screenshot','screenshot'])
  const answer = result.events.filter(event => event.type === 'text_delta').map(event => event.text).join('')
  assert.doesNotMatch(answer, /已完成|已发送/)
  assert.match(answer, /提交失败.*准备步骤/)
  assert.doesNotMatch(JSON.stringify(result.session.history), /已发送成功|已完成，附件/)
  assert.equal(result.events.at(-1).desktopResult, 'prepared')
  assert.equal(result.requests.length, 6)
  assert.match(JSON.stringify(result.requests.at(-1).messages), /待提交.*不.*重/)
  assert.match(formatEfficiencyReport(result.summary, result.session.computerUsageSummary()), /任务状态 失败/)
})

test('AC23 macOS reports observation readiness and invalidates the frame on stop', async context => {
  const { run } = await fixture(context, 'normal', true, 'darwin')
  const states = []
  const owner = { desktopObservationState: state => states.push(state) }
  await run('Computer', { action: 'observe', observeAfter: 'screenshot' }, owner)
  assert.equal(states.at(-1), 'ready')
  await run('Computer', { action: 'stop' }, owner)
  assert.equal(states.at(-1), 'invalid')
})

test('AC23 a busy Windows result check prepares a new passive host turn with a fresh frame', async context => {
  const { host, state } = await fixture(context)
  const modes = []
  const events = []
  const question = '查看发送成功了吗'
  const checked = Promise.withResolvers()
  const session = new Session({
    tools: host.tools, queueAutostartMs: 0,
    resolveComputerCapability: () => ({ enabled: true, supported: true, platform: 'Windows', hasApplications: true }),
    prepareComputerTools: async (signal, owner) => {
      modes.push(owner.mode)
      await host.prepare(signal, owner)
      return host.toolsFor(owner.mode)
    },
    permissionPolicy: { getMode: () => 'full_access', decide: () => ({ action: 'allow' }) },
    approval: { request: async () => ({ outcome: 'deny', via: 'policy' }) },
    resolveSnapshot: () => ({ model: 'fixture', modelId: 'fixture', baseUrlHost: 'fixture', capabilities: { tools: true, vision: true } }),
    provider: { async *stream(request) {
      const inquiry = request.messages.some(message => message.role === 'user' && message.content === question)
      if (!state.calls.length || inquiry && !events.some(event => event.type === 'tool_result' && event.callId === 'check')) {
        yield { type: 'tool_call_delta', index: 0, callId: inquiry ? 'check' : 'initial', nameDelta: 'Computer',
          argsDelta: JSON.stringify({ action: 'observe', observeAfter: inquiry ? 'screenshot' : 'full' }) }
        yield { type: 'message_completed', finishReason: 'tool_calls' }
      } else {
        yield { type: 'text_delta', text: hasImage(request) ? '右侧可见文件气泡。' : '仍需检查。' }
        yield { type: 'message_completed', finishReason: 'stop' }
      }
    } }
  })
  context.after(() => session.dispose())
  session.on(event => {
    events.push(event)
    if (event.type === 'tool_result' && event.callId === 'initial') session.submit(question)
    if (event.type === 'turn_finalized') {
      void host.close(session.id, event.turnId)
      if (events.some(item => item.type === 'input_injected')) checked.resolve()
    }
  })
  session.submit('发送文件给收件人')
  await checked.promise
  assert.equal(events.find(event => event.type === 'tool_result' && event.callId === 'check').isError, false)
  assert.deepEqual(modes, ['normal', 'dry-run'])
  assert.deepEqual(state.calls.map(call => call.short), ['snapshot', 'screenshot'])
  assert.ok(events.some(event => event.type === 'text_delta' && event.text.includes('右侧可见文件气泡')))
})

test('AC20 read-only result review uses the fresh screenshot after unavailable OCR and never resends', async context => {
  const run = await runScriptedSession(context, [
    { tool: 'computer_ocr', input: {} },
    coordinator('observe', { observeAfter: 'screenshot' }),
    'Task completion is unverified. Check the result in the target window.',
    'The current chat has a file bubble on the right with a check mark. It went through.'
  ], [], state => {
    state.window.foreground = false
    state.instruction = 'Did the file get sent?'
  })
  assert.deepEqual(run.actions, ['screenshot'])
  assert.ok(run.events.some(event => event.type === 'tool_result' && event.callId === 'step1-0' && event.isError))
  assert.deepEqual(run.requests.map(hasImage), [false, false, true, true])
  assert.equal(run.requests.at(-1).tools?.length ?? 0, 0)
  const answer = run.events.filter(event => event.type === 'text_delta').map(event => event.text).join('')
  assert.match(answer, /file bubble on the right with a check mark/)
  assert.match(answer, /verification failed/i)
  assert.doesNotMatch(answer, /went through|private-title|data:image/)
  assert.doesNotMatch(JSON.stringify(run.session.history), /went through|data:image/)
  assert.equal(run.events.at(-1).desktopResult, 'unverified')
})

test('AC24 a real host send with no StatusBar reports completion and never repeats the file send', async context => {
  const result = await runScriptedSession(context, [
    coordinator('observe'),
    { tool: 'computer_click', input: { elementId: fields[1], submit: true } },
    { tool: 'computer_screenshot', input: {} },
    '文件传输助手底部出现新的文件气泡，列表预览同步更新。发送结果未核实。'
  ], [], state => {
    state.instruction = '发送文件给微信文件传输助手'
    state.reply = name => {
      if (name === 'click') return { verification: 'sent' }
      if (name === 'snapshot') return { elements: [
        { id: fields[1], controlType: 'Button', name: '发送', isEnabled: true, isOffscreen: false }
      ] }
    }
  })
  assert.equal(result.actions.filter(action => action === 'click').length, 1)
  const answer = result.events.filter(event => event.type === 'text_delta').map(event => event.text).join('')
  assert.match(answer, /文件气泡/)
  assert.match(answer, /发送已完成/)
  assert.doesNotMatch(answer, /未核实|重发|对方.*收到/)
  assert.equal(result.events.at(-1).desktopResult, 'sent')
  assert.match(formatEfficiencyReport(result.summary, result.session.computerUsageSummary()), /任务状态 已完成/)
})

test('AC24 a marked open-file button cannot be upgraded into a successful send', async context => {
  const result = await runScriptedSession(context, [coordinator('observe'),
    { tool: 'computer_click', input: { elementId: fields[1], submit: true } }, '已发送成功。'
  ], [], state => {
    state.instruction = '将附件发送给收件人'
    state.reply = short => short === 'snapshot' ? { elements: [
      { id: fields[1], controlType: 'Button', name: '打开文件', isEnabled: true, isOffscreen: false }
    ] } : undefined
  })
  assert.notEqual(result.events.at(-1).desktopResult, 'sent')
  assert.doesNotMatch(JSON.stringify(result.session.history), /已发送成功|发送已完成/)
})

for (const prior of ['就绪', '已发送', undefined]) {
  test('AC24 application failure overrides dispatch, original status ' + prior, async context => {
    let clicked = false
    const result = await runScriptedSession(context, [coordinator('observe'),
      { tool: 'computer_click', input: { elementId: fields[1], submit: true, observeAfter: 'compact' } },
      '已完成，发送成功。'
    ], [], state => {
      state.instruction = '发送文件给联系人'
      state.reply = short => {
        if (short === 'click') {
          clicked = true
          return { verification: 'sent' }
        }
        const elements = [{ id: fields[1], controlType: 'Button', name: '发送', isEnabled: true, isOffscreen: false }]
        if (prior || clicked) elements.push({
          id: fields[2], controlType: 'StatusBar', isEnabled: true, isOffscreen: false, name: clicked ? '发送失败' : prior
        })
        if (short === 'snapshot') return { elements }
        if (short === 'accessibility_tree') return { tree: { id: 'root', children: elements } }
      }
    })
    assert.equal(result.events.at(-1).desktopResult, 'issues')
    const answer = result.events.filter(event => event.type === 'text_delta').map(event => event.text).join('')
    assert.match(answer, /发送失败/)
    assert.doesNotMatch(answer, /已完成|发送成功|未核实/)
    const report = formatEfficiencyReport(result.summary, result.session.computerUsageSummary())
    assert.match(report.split('\n')[0], /失败/)
  })
}

test('AC20 the final action requires independent same-window status evidence; no unknown or repeated submit', async context => {
  const submit = { tool: 'computer_click', input: { elementId: fields[1], submit: true, observeAfter: 'compact' } }
  for (const variant of ['fresh','same','foreign','unknown','text','truncated']) {
    const result = await runScriptedSession(context, [coordinator('observe'),submit,submit,'已完成，发送成功。'], [], state => {
      state.instruction = '发送这封邮件'
      let clicked = false
      state.reply = (short, args) => {
        if (short === 'click') {
          assert.ok(!Object.hasOwn(args, 'submit'))
          clicked = true
          if (variant === 'foreign') state.window.processStartedAt = 'different'
          return { verification: variant === 'unknown' ? 'unknown' : 'sent' }
        }
        const status = { id: fields[2], controlType: variant === 'text' ? 'Text' : 'StatusBar',
          isEnabled: true, isOffscreen: false, name: clicked || variant === 'same' ? '发送成功' : '就绪' }
        const elements = [status,{ id: fields[1], controlType: 'Button', name: '发送', isEnabled: true, isOffscreen: false }]
        if (short === 'snapshot') return { elements }
        if (short === 'accessibility_tree') return { tree: { id: 'root', children: elements }, truncated: variant === 'truncated' }
      }
    })
    assert.equal(result.actions.filter(action => action === 'click').length, 1, variant)
    const text = result.events.filter(event => event.type === 'text_delta').map(event => event.text).join('')
    assert.equal(text.includes('发送成功'), variant === 'fresh', variant)
    assert.equal(result.events.at(-1).desktopResult === 'verified', variant === 'fresh', variant)
    assert.ok(result.events.filter(event => event.type === 'tool_result').at(-1).isError)
    assert.equal(result.requests[1].tools.find(tool => tool.function.name === 'computer_click').function.parameters.properties.submit.type, 'boolean')
  }
})

test('AC16: stopping desktop work removes prior desktop evidence from follow-up requests', async context => {
  const result = await runScriptedSession(context, [
    coordinator('observe', { observeAfter: 'screenshot' }), coordinator('stop')
  ], [])
  assert.deepEqual(result.requests.map(hasImage), [false,true,false])
})

test('AC16: same-window selection keeps the frame, switching retires it before activate, independent of tracing', async context => {
  for (const tracing of [false, true]) {
    const spans = []
    const result = await runScriptedSession(context, [
      coordinator('windows'), coordinator('observe', { window: '5', observeAfter: 'screenshot' }),
      coordinator('select', { window: '5' }), coordinator('select', { window: '7' }),
      coordinator('activate', { window: '7', observeAfter: 'screenshot' }), coordinator('activate', { window: '7' })
    ], [], state => {
      twoWindows(state)
      if (tracing) state.tracer = {
        begin(name, attrs) {
          const span = { name, attrs: { ...attrs }, id: String(spans.length) }
          spans.push(span)
          return span
        },
        setAttributes(span, attrs) { Object.assign(span.attrs, attrs) }, setPayload() {}, end() {}
      }
    })
    assert.deepEqual(result.requests.map(hasImage), [false, false, true, true, false, true, true])
    assert.doesNotMatch(JSON.stringify(result.requests[4].messages), /image\(s\) attached/)
    assert.deepEqual(result.actions, ['screenshot', 'BudingxActivate', 'screenshot'])
    assert.ok(result.events.filter(event => event.type === 'tool_result').every(event => !event.isError))
    assert.deepEqual(result.session.computerUsageSummary().desktopOffers, { run: 7, batch: 7, clickType: 7, observed: 4 })
    if (tracing) {
      const models = spans.filter(item => item.name === 'model.request')
      const key = 'langfuse.observation.metadata.'
      assert.ok(models.length === 7 && models.every(span => span.attrs[key + 'desktopRunOffered'] && span.attrs[key + 'desktopBatchOffered']))
      assert.equal(models[4].attrs[key + 'desktopObservationReady'], false)
      assert.equal(models[5].attrs[key + 'desktopObservationReady'], true)
      assert.ok(spans.some(span => Number.isInteger(span.attrs[key + 'windowResolveMs'])))
    }
    assert.match(formatEfficiencyReport(result.summary, result.session.computerUsageSummary()), /run 7.*batch 7.*点击后输入 7.*有效观察 4/)
  }
})

test('AC16: failed or ambiguous target resolution cannot leave a screenshot in the next model request', async context => {
  for (const reason of ['ambiguous', 'focus', 'protected', 'gone']) {
    const last = reason === 'ambiguous' ? coordinator('observe', { app: 'test' })
      : reason === 'gone' ? coordinator('windows') : { tool: 'computer_click', input: { x: 40, y: 40 } }
    const result = await runScriptedSession(context, [
      coordinator('windows'), coordinator('observe', { window: '5', observeAfter: 'screenshot' }), last
    ], [], state => {
      twoWindows(state)
      const original = state.window
      const changed = { ...original, foreground: false, ...(reason === 'protected' ? { title: 'password' } : {}) }
      Object.defineProperty(state, 'windows', { get() {
        const captured = state.calls.some(call => call.short === 'screenshot')
        const switchNow = captured && (state.lists > 1 || state.afterCapture)
        if (reason === 'gone' && switchNow) return []
        return [switchNow ? changed : original, { ...original, hwnd: '7', foreground: false }]
      } })
      const inspect = state.inspect
      state.inspect = expected => {
        const window = inspect(expected)
        if (state.calls.some(call => call.short === 'screenshot')) state.afterCapture = true
        return window
      }
    })
    assert.deepEqual(result.requests.map(hasImage), [false, false, true, false], reason)
    assert.deepEqual(result.actions, ['screenshot'])
  }
})

test('AC16: follow a window choice with one observe; activate asserts identity and cannot redirect or bypass Auto', async context => {
  const { run, state } = await fixture(context)
  twoWindows(state)
  const windows = JSON.parse(await run('Computer', { action: 'windows' }, { desktopEfficiency: true }))
  assert.deepEqual(windows[1].observe, { action: 'observe', window: '7' })
  await assert.rejects(run('Computer', { action: 'activate', window: '7' }), { diagnosticReason: 'invalid_window' })
  await run('Computer', windows[1].observe)
  await assert.rejects(run('Computer', { action: 'activate', window: '5' }), { diagnosticReason: 'invalid_window' })
  const result = await run('Computer', { action: 'activate', window: '7', observeAfter: 'compact' })
  assert.equal(JSON.parse(result).readback.mode, 'compact')
  state.windows[1].processStartedAt = 'another'
  await assert.rejects(run('Computer', { action: 'activate', window: '7' }), { diagnosticReason: 'window_changed' })
  assert.deepEqual(state.calls.map(item => item.short), ['BudingxActivate', 'snapshot', 'accessibility_tree'])
  const auto = await fixture(context, 'auto', false)
  await auto.observe()
  await assert.rejects(auto.run('Computer', { action: 'activate', window: '5' }), { code: COMPUTER_ERROR.NOT_DISPATCHED })
  assert.equal(auto.state.confirms, 1)
  assert.equal(auto.state.calls.length, 1)
})

test('AC16: a required activation returns a single permitted observation, respecting opt-out', async context => {
  for (const extra of [{}, { observeAfter: false }]) {
    const { state, run } = await fixture(context, 'normal', false)
    await run('Computer', { action: 'windows' })
    const result = await run('Computer', { action: 'activate', window: '5', ...extra }, { desktopEfficiency: true })
    if (extra.observeAfter === false) assert.equal(state.calls.length, 1)
    else {
      assert.equal(JSON.parse(result).readback.mode, 'compact')
      assert.deepEqual(state.calls.map(item => item.short), ['BudingxActivate', 'accessibility_tree'])
    }
  }
})

test('session E2E: a verified dialog and fresh image stop same-response input, including after a successful run', async context => {
  const initial = { tool: 'Computer', input: { action: 'observe' } }
  const click = { tool: 'computer_click', input: { elementId: fields[0] } }
  const press = { tool: 'computer_keypress', input: { keys: ['enter'] } }
  for (const entry of [
    { ...click, input: { ...click.input, observeAfter: 'screenshot' } },
    { tool: 'Computer', input: { action: 'run', steps: [click], observeAfter: 'screenshot' } }
  ]) {
    const run = await runScriptedSession(context, [initial, [entry, press]], [], state => {
      const main = state.window
      const dialog = { ...main, hwnd: '7', title: 'dialog', ownerHwnd: main.hwnd }
      state.inspect = target => (state.windows ?? [main]).find(item => item.hwnd === target.hwnd)
      state.reply = short => {
        if (short !== 'click') return
        state.windows = [{ ...main, foreground: false }, dialog]
        return { verification: 'sent' }
      }
    })
    assert.deepEqual(run.actions, ['snapshot','click','screenshot'])
    assert.match(JSON.stringify(run.requests.at(-1).messages), /windowChanged/)
    assert.ok(run.events.some(event => event.type === 'tool_result' && event.callId === 'step2-1' && event.isError && /窗口/.test(event.content)))
    assert.equal(run.session.computerUsageSummary().interruptions ?? 0, 0)
  }
})

test('a stale first program step cannot fall through to a later submit in the same response', async context => {
  const initial = { tool: 'Computer', input: { action: 'observe' } }
  const program = { tool: 'Computer', input: { action: 'run', steps: [
    { tool: 'computer_click', input: { elementId: 'uia:rt:99-100' } }
  ] } }
  const press = { tool: 'computer_keypress', input: { keys: ['enter'] } }
  const result = await runScriptedSession(context, [initial, [program, press]], [])
  assert.deepEqual(result.actions, ['snapshot'])
  assert.equal(result.events.filter(event => event.type === 'tool_result' && event.isError).length, 2)
})

test('a desktop frame from a completed turn is absent from the next ordinary model request', async context => {
  const { session, requests } = await runScriptedSession(context, [{ tool: 'computer_screenshot', input: {} }], [])
  assert.match(JSON.stringify(requests.at(-1).messages), /data:image\/png/)
  await new Promise(resolve => {
    session.on(event => { if (event.type === 'turn_finalized') resolve() })
    session.submit('next independent turn')
  })
  assert.doesNotMatch(JSON.stringify(requests.at(-1).messages), /data:image\/png|image\(s\) attached/)
})

test('session E2E: unchanged click reuses the existing model frame; an explicit screenshot is still fresh', async context => {
  const point = { coordinateSpace: 'image', x: 2, y: 3 }
  const click = { tool: 'computer_click', input: point }
  const { requests, session, actions } = await runScriptedSession(context, [
    { tool: 'computer_screenshot', input: {} }, click, { ...click, input: { ...point, observeAfter: 'screenshot' } }
  ], [])
  assert.deepEqual(actions, ['screenshot','click','screenshot','click','screenshot'])
  const frameOwner = request => request.messages.find(message => JSON.stringify(message).includes('data:image/png'))
  assert.match(JSON.stringify(frameOwner(requests[2])), /step1-0/)
  assert.match(JSON.stringify(frameOwner(requests[3])), /step3-0/)
  assert.deepEqual(requests[2].messages.slice(0, requests[1].messages.length), requests[1].messages)
  assert.equal(session.computerUsageSummary().reusedImages, 1)
  assert.equal(session.computerUsageSummary().unchangedClicks, 2)
})

test('session E2E: run reuses identical automatic frames but respects explicit final images', async context => {
  const click = { tool: 'computer_click', input: { coordinateSpace: 'image', x: 3, y: 3 } }
  const run = { action: 'run', steps: [click] }
  const { requests, session } = await runScriptedSession(context, [
    { tool: 'computer_screenshot', input: {} }, { tool: 'Computer', input: run },
    { tool: 'Computer', input: { ...run, observeAfter: 'screenshot' } }
  ], [])
  assert.equal(session.computerUsageSummary().reusedImages, 1)
  assert.deepEqual(requests[2].messages.slice(0, requests[1].messages.length), requests[1].messages)
  assert.match(JSON.stringify(requests[3].messages), /tool_image.*step3-0/)
})

test('session E2E: two unchanged clicks then a third request cannot send another click or the next key', async context => {
  const click = { tool: 'computer_click', input: { coordinateSpace: 'image', x: 3, y: 5 } }
  const submit = { tool: 'computer_keypress', input: { keys: ['enter'] } }
  const { actions, session, events, requests } = await runScriptedSession(context, [
    { tool: 'computer_screenshot', input: {} }, click, click, [click, submit]
  ], [])
  assert.deepEqual(actions, ['screenshot','click','screenshot','click','screenshot'])
  const summary = session.computerUsageSummary()
  assert.equal(summary.unchangedClicks, 2)
  assert.equal(summary.reusedImages, 2)
  assert.equal(summary.blockedClicks, 1)
  assert.equal(events.filter(event => event.type === 'tool_result' && event.isError).length, 2)
  assert.equal(requests.length, 5)
  assert.match(JSON.stringify(requests.at(-1).messages), /重复点击已拦截/)
})

test('session E2E: visual programs return the next frame, compact observations retire the prior pixels', async context => {
  const point = { coordinateSpace: 'image', x: 3, y: 4 }
  const initial = { tool: 'computer_screenshot', input: {} }
  const program = { tool: 'Computer', input: { action: 'run', window: '5', steps: [
    { tool: 'computer_click', input: point }, { tool: 'computer_type_text', input: { text: 'draft' } }
  ] } }
  const final = { tool: 'computer_double_click', input: { ...point, observeAfter: 'compact' } }
  const result = await runScriptedSession(context, [initial, program, final], [])
  assert.deepEqual(result.actions, ['screenshot', 'click', 'element_info', 'type_text', 'screenshot', 'double_click', 'accessibility_tree'])
  assert.equal(result.requests.length, 4)
  assert.deepEqual(result.requests.map(request => (JSON.stringify(request.messages).match(/data:image\/png/g) ?? []).length), [0,1,1,0])
  assert.doesNotMatch(JSON.stringify(result.requests.at(-1).messages), /image\(s\) attached/)
  assert.ok(!result.events.some(event => event.type === 'tool_result' && event.isError))
})

test('session E2E: interrupted batches keep a machine-readable receipt and skip the remaining fields', async context => {
  const request = { action: 'batch', steps: [steps[0], { ...steps[1], input: { elementId: 'uia:rt:19-91', value: 'other' } }, steps[2]] }
  const result = await runScriptedSession(context, [
    { tool: 'Computer', input: { action: 'observe' } }, { tool: 'Computer', input: request }
  ], [fields[0]])
  const receipt = JSON.parse(result.events.filter(event => event.type === 'tool_result').at(-1).content)
  assert.equal(receipt.stoppedReason, 'stale_element')
  assert.equal(receipt.stoppedIndex, 1)
  assert.equal(receipt.skipped, 1)
  assert.match(receipt.hint, /不要重放/)
})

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
