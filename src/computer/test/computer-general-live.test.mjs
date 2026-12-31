import assert from 'node:assert/strict'
import test from 'node:test'
import { runComputerGeneral } from '../../../scripts/eval/computer-general-live.mjs'

const observe = { tool: 'Computer', input: { action: 'observe' } }
const click = { tool: 'computer_click', input: { elementId: 'uia:rt:1-2' } }
const type = { tool: 'computer_type_text', input: { text: 'DRAFT-1', observeAfter: false } }

async function replay(scenario, ...program) {
  const requests = []
  const { runs: [row] } = await runComputerGeneral({ scenario, respond(request) {
    requests.push(request)
    return program.shift() ?? 'done'
  } })
  return { requests, row }
}

test('offline E2E counts real adapter requests, outer tools and all peer calls on fresh windows', async () => {
  const report = await runComputerGeneral({ repeat: 2 })
  assert.equal(report.evidence, 'scripted')
  assert.equal(report.desktop, 'isolated-peer')
  assert.deepEqual([report.passed, report.total, report.runs.length], [6, 6, 6])
  assert.doesNotMatch(JSON.stringify(report), /DRAFT-|uia:rt:|\.exe|\.budingx|authorization/i)
  for (const run of [1, 2]) {
    const rows = report.runs.filter(row => row.run === run)
    assert.deepEqual(rows.map(row => row.scenario), ['form', 'click-input', 'read-list'])
    for (const row of rows) {
      assert.equal(row.success, true, JSON.stringify(row))
      assert.equal(row.verified, true)
      assert.equal(row.failure, null)
      assert.ok(row.wallMs > 0 && row.treeBytes > 0)
      assert.equal(row.modelRequests, row.toolCalls + 1)
      assert.equal(row.toolCalls, row.actions.length)
    }
    assert.deepEqual(rows.map(row => row.actions), [['observe', 'batch'], ['observe', 'run'], ['observe']])
    assert.deepEqual(rows.map(row => row.batchSteps), [3, 2, 0])
    assert.deepEqual(rows.map(row => row.readbacks), [3, 1, 0])
    assert.deepEqual(rows.map(row => row.peerCalls), [
      ['snapshot', 'set_value', 'accessibility_tree', 'set_value', 'accessibility_tree', 'set_value', 'accessibility_tree'],
      ['snapshot', 'click', 'element_info', 'type_text', 'accessibility_tree'],
      ['snapshot']
    ])
  }
})

test('wire contains a scoped UIA tree and receipts; default readback and explicit opt-out add no requests', async () => {
  const { requests, row } = await replay('click-input', observe, click, type)
  assert.equal(requests.length, 4)
  const [snapshot, focused, typed] = requests.slice(1).map(request => JSON.parse(request.messages.at(-1).content))
  assert.equal(snapshot.tree.children[0].id, click.input.elementId)
  assert.equal(snapshot.tree.children[0].controlType, 'Edit')
  assert.equal(focused.readback.mode, 'compact')
  assert.equal(JSON.parse(focused.receipt).verification, 'observed')
  assert.equal(typed.verification, 'observed')
  assert.equal(typed.readback, undefined)
  assert.deepEqual(row.peerCalls, ['snapshot', 'click', 'accessibility_tree', 'type_text'])
  assert.equal(row.success, true)
})

test('successful receipts and a claim of completion cannot substitute for the requested terminal state', async () => {
  const wrong = { ...type, input: { text: 'other' } }
  const { row } = await replay('click-input', observe, click, wrong, 'done')
  assert.equal(row.outcome, 'completed')
  assert.equal(row.verified, false)
  assert.equal(row.success, false)
  assert.equal(row.failure, 'verification')
  assert.equal((await replay('form', observe, 'done')).row.success, false)
})

test('read-only task requires an actual observation and the exact requested item, not an echoed guess', async () => {
  for (const program of [['ITEM-1-B'], [observe, 'ITEM-1-A'], [observe, 'ITEM-1-A ITEM-1-B']]) {
    const { row } = await replay('read-list', ...program)
    assert.equal(row.verified, false)
    assert.equal(row.failure, 'verification')
  }
})

test('invalid target is classified as tool failure without typing into another control', async () => {
  const { row } = await replay('click-input', observe, { ...click, input: { elementId: 'uia:rt:9-9' } })
  assert.equal(row.failure, 'tool')
  assert.equal(row.success, false)
  assert.ok(!row.peerCalls.includes('type_text'))
})

test('partial batch is a failed receipt even when the session completes; no remaining dispatch', async () => {
  const steps = [2, 99, 4].map(index => ({ tool: 'computer_set_value', input: { elementId: 'uia:rt:1-' + index, value: 'draft' } }))
  const { row } = await replay('form', observe, { tool: 'Computer', input: { action: 'batch', steps } })
  assert.equal(row.outcome, 'completed')
  assert.equal(row.failure, 'receipt')
  assert.equal(row.verified, false)
  assert.deepEqual(row.peerCalls, ['snapshot', 'set_value', 'accessibility_tree'])
})

test('a non-terminating script reaches its turn budget without a hidden final request', async () => {
  const { row } = await replay('read-list', ...Array(12).fill({ tool: 'Computer', input: { action: 'status' } }))
  assert.equal(row.failure, 'budget')
  assert.deepEqual([row.modelRequests, row.toolCalls, row.peerCalls.length], [10, 10, 0])
})

test('explicit live mode fails closed without bounded configuration or before an unaffordable dispatch', async context => {
  const network = context.mock.method(globalThis, 'fetch', () => assert.fail('unexpected network'))
  await assert.rejects(runComputerGeneral({ live: true, env: {} }), /BOUNDED_LIVE_CONFIG_REQUIRED/)
  const env = { BUDINGX_API_KEY: 'synthetic-only', BUDINGX_MODEL: 'fixture', BUDINGX_BASE_URL: 'https://fixture.invalid',
    BUDINGX_E2E_MAX_REQUESTS: '1', BUDINGX_E2E_MAX_TOKENS: '128', BUDINGX_E2E_BUDGET_USD: '0.00001',
    BUDINGX_E2E_PRICE_PER_1K_TOKENS: '0.01' }
  await assert.rejects(runComputerGeneral({ live: true, env, respond: () => 'done' }))
  const report = await runComputerGeneral({ live: true, env })
  assert.equal(network.mock.callCount(), 0)
  assert.equal(report.budget.requestsUsed, 0)
  assert.equal(report.runs.length, 3)
  assert.ok(report.runs.every(row => row.failure === 'budget' && !row.success && row.modelRequests === 0))
  assert.doesNotMatch(JSON.stringify(report), /synthetic-only|fixture\.invalid/)

  network.mock.mockImplementation(() => new Response(null, { status: 400 }))
  const capped = await runComputerGeneral({ live: true, env: { ...env, BUDINGX_E2E_BUDGET_USD: '1' } })
  assert.equal(network.mock.callCount(), 1)
  assert.deepEqual(capped.runs.map(row => row.modelRequests), [1, 0, 0])
  assert.equal(capped.passed, 0)
  const [, init] = network.mock.calls[0].arguments
  assert.equal(init.redirect, 'error')
  assert.equal(JSON.parse(init.body).max_tokens, 128)
})
