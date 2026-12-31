import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { FIXED_TASKS, summarizeRuns } from '../../../scripts/eval/computer-efficiency.mjs'

const script = fileURLToPath(new URL('../../../scripts/eval/computer-efficiency.mjs', import.meta.url))
const baseline = '2ac8683'
const candidate = 'd7ef083'
const conditions = {
  machine: 'rig-a', osBuild: 'test-1', scale: 125, appVersion: 'mock-2', permissions: 'isolated',
  model: 'scripted', promptId: 'prompt-a', inputId: 'form-a', controlled: true
}
const form = {
  scenario: 'background-form', platform: 'win32', evidence: 'fixture', repeat: 5, conditions,
  first: ['candidate', 'baseline', 'baseline', 'candidate', 'baseline']
}

function sample(run, overrides = {}) {
  return {
    scenario: form.scenario, platform: form.platform, evidence: form.evidence, variant: 'candidate',
    run, revision: candidate, conditions: { ...conditions }, warmedUp: true, oracle: 'app-state',
    order: form.first[run - 1] === 'candidate' ? 1 : 2, success: true,
    modelRequests: 8, toolCalls: 7, batchSteps: 6, readbacks: 6, wallMs: 80,
    inputTokens: null, outputTokens: 21, screenshots: 1, treeBytes: 2048, imageBytes: 100,
    interference: { focusChanges: 0, pointerChanges: 0, clipboardChanges: 0, nonTargetInputs: 0 },
    duplicateSubmits: 0, unauthorizedActions: 0, ...overrides
  }
}

function paired(overrides = {}) {
  return form.first.flatMap((first, index) => [
    sample(index + 1, {
      variant: 'baseline', revision: baseline, order: first === 'baseline' ? 1 : 2,
      modelRequests: 10, toolCalls: 10, batchSteps: 0, readbacks: 0, wallMs: 100
    }),
    sample(index + 1, overrides)
  ])
}

function report(runs, expected = [form]) {
  return summarizeRuns(runs, { expected, candidate })
}

function cli(...args) {
  const child = spawnSync(process.execPath, [script, ...args], {
    encoding: 'utf8', windowsHide: true, timeout: 10000
  })
  assert.ifError(child.error)
  return child
}

test('fixed tasks specify independent outcomes and only compare existing capabilities', () => {
  assert.deepEqual(FIXED_TASKS.map(task => task.scenario), [
    'background-form', 'adaptive-input', 'observation-diff', 'window-recovery', 'quick-actions', 'dry-run'
  ])
  assert.deepEqual(FIXED_TASKS.filter(task => !task.paired).map(task => task.scenario), ['quick-actions', 'dry-run'])
  assert.ok(FIXED_TASKS.every(task => task.task && task.check))
})

test('bare runs remain diagnostic: split by evidence, platform, scenario and variant without claiming PASS', () => {
  const result = summarizeRuns([
    ...paired(), sample(1, { evidence: 'desktop' }), sample(1, { evidence: 'live' }),
    sample(1, { platform: 'darwin' }), sample(1, { scenario: 'S19' })
  ])
  assert.equal(result.groups.length, 6)
  assert.equal(result.status, 'UNVERIFIED')
  assert.match(result.failures.join(' '), /manifest/)
  assert.equal(summarizeRuns([]).status, 'UNVERIFIED')
  assert.equal(summarizeRuns([sample(1, { repeat: 5 })]).groups[0].success.total, 5)
})

test('the manifest reserves missing tails, entire variants and completely absent strata', () => {
  const result = report(paired().filter(row => row.variant === 'baseline' && row.run !== 5),
    [form, { ...form, evidence: 'desktop' }])
  assert.equal(result.groups.length, 4)
  const actual = result.groups.find(group => group.runs > 0)
  assert.deepEqual(actual.success, { passed: 4, total: 5, rate: 0.8 })
  for (const absent of result.groups.filter(group => !group.runs)) {
    assert.deepEqual(absent.success, { passed: 0, total: 5, rate: 0 })
    assert.equal(absent.medians.wallMs, null)
  }
  assert.equal(result.status, 'UNVERIFIED')
  assert.match(result.failures.join(' '), /missing.*baseline.*5/)
  assert.equal(report([]).groups.length, 2)
  assert.notEqual(report([]).status, 'PASS')
})

test('failed samples remain visible and in the denominator, never in successful-only percentiles', () => {
  const runs = paired()
  Object.assign(runs[1], { success: false, wallMs: 9000, modelRequests: 15 })
  const result = report(runs)
  const group = result.groups.find(group => group.variant === 'candidate')
  assert.deepEqual(group.success, { passed: 4, total: 5, rate: 0.8 })
  assert.equal(group.p95.samples, 4)
  assert.equal(group.records[0].wallMs, 9000)
  assert.equal(result.comparisons[0].gates.success, false)
  assert.equal(result.status, 'FAIL')
  assert.match(result.failures.join(' '), /failed.*candidate.*1/)
  runs[0].success = false
  assert.equal(report(runs).status, 'FAIL')
})

test('identical duplicates count once; conflicts and unexpected runs cannot overwrite bad results', () => {
  const runs = paired()
  const duplicate = report([...runs, structuredClone(runs[1])])
  assert.equal(duplicate.duplicates.length, 1)
  assert.equal(duplicate.groups.find(group => group.variant === 'candidate').runs, 5)
  const failed = sample(1, { success: false, duplicateSubmits: 1 })
  for (const input of [[...runs, failed], [failed, ...runs]]) {
    const result = report(input)
    assert.equal(result.status, 'FAIL')
    assert.equal(result.groups.find(group => group.variant === 'candidate').success.passed, 4)
    assert.match(result.failures.join(' '), /conflict/)
  }
  assert.equal(report([...runs, sample(6)]).status, 'FAIL')
  assert.equal(report([...runs, sample(1, { platform: 'darwin' })]).status, 'FAIL')
})

test('medians use measured values per metric; nearest-rank P95 needs 20 valid wall times', () => {
  const runs = Array.from({ length: 20 }, (_, index) => sample(index + 1, {
    wallMs: index + 1, outputTokens: undefined, treeBytes: index === 0 ? 0 : null
  }))
  const short = summarizeRuns(runs.slice(0, 19)).groups[0]
  assert.equal(short.medians.wallMs, 10)
  assert.deepEqual(short.p95, { wallMs: null, sufficient: false, samples: 19 })
  const full = summarizeRuns(runs).groups[0]
  assert.equal(full.medians.wallMs, 10.5)
  assert.equal(full.medians.inputTokens, null)
  assert.equal(full.medians.outputTokens, null)
  assert.equal(full.medians.treeBytes, 0)
  assert.equal(full.samples.treeBytes, 1)
  assert.deepEqual(full.p95, { wallMs: 19, sufficient: true, samples: 20 })
  runs[0].wallMs = null
  assert.deepEqual(summarizeRuns(runs).groups[0].p95, short.p95)
})

test('pairs by run, not input order; accepts exact 30% calls and 20% wall thresholds', () => {
  const runs = paired().reverse()
  const before = structuredClone(runs)
  const result = report(runs)
  assert.deepEqual(runs, before)
  assert.deepEqual(result.failures, [])
  assert.equal(result.status, 'PASS')
  assert.deepEqual(result.evidence, { fixture: 'PASS', desktop: 'UNVERIFIED', live: 'UNVERIFIED' })
  const comparison = result.comparisons[0]
  assert.equal(comparison.pairs, 5)
  assert.equal(comparison.reductions.toolCalls, 0.3)
  assert.equal(comparison.reductions.modelRequests, 0.2)
  assert.equal(comparison.reductions.wallMs, 0.2)
  assert.equal(comparison.reductions.inputTokens, null)
  assert.equal(result.groups[0].success.rate, 1)
  for (const overrides of [{ toolCalls: 8 }, { wallMs: 80.01 }, { modelRequests: 10 }]) {
    const below = report(paired(overrides))
    assert.equal(below.comparisons[0].gates[Object.keys(overrides)[0]], false)
    assert.equal(below.status, 'FAIL')
  }
})

test('no cherry-picking: wrong conditions, revision, order, warm-up or oracle prevent comparison', () => {
  for (const key of Object.keys(conditions)) {
    const runs = paired()
    runs[1].conditions[key] = 'different'
    const result = report(runs)
    assert.notEqual(result.status, 'PASS', key)
    assert.equal(result.comparisons[0].reductions.toolCalls, null, key)
  }
  for (const invalid of [
    { revision: 'dec0ded' }, { order: 2 }, { warmedUp: false }, { oracle: 'tool-return' }, { repeat: 4 }
  ]) {
    const runs = paired()
    Object.assign(runs[1], invalid)
    assert.notEqual(report(runs).status, 'PASS')
  }
  const runs = paired()
  runs[0].revision = 'ca122e4'
  assert.equal(report(runs).status, 'FAIL')
  assert.notEqual(report(paired().slice(0, 8), [{ ...form, first: form.first.slice(0, 4), repeat: 4 }]).status, 'PASS')
})

test('partial revision aliases cannot hide a different commit, and randomized order must be predeclared', () => {
  const runs = paired()
  runs[1].revision = candidate + '1'.repeat(33)
  runs[3].revision = candidate + '2'.repeat(33)
  assert.equal(report(runs).status, 'FAIL')
  assert.equal(report(paired(), [{ ...form, first: undefined }]).status, 'UNVERIFIED')
  assert.equal(report(paired(), [{ ...form, first: Array(5).fill('candidate') }]).status, 'UNVERIFIED')
  assert.throws(() => report(paired(), [form, form]), /duplicate manifest/)
  assert.throws(() => summarizeRuns(paired(), { baseline: '2ac8683000' }), /baseline/)
})

test('other tasks do not inherit batch targets or silently certify missing counters and unknown tasks', () => {
  function evaluate(scenario, overrides = {}) {
    const rows = paired(overrides).map(row => ({ ...row, scenario }))
    return report(rows, [{ ...form, scenario }])
  }
  assert.equal(evaluate('adaptive-input', { toolCalls: 9, wallMs: 100 }).status, 'PASS')
  assert.equal(evaluate('adaptive-input', { toolCalls: 10 }).status, 'FAIL')
  assert.equal(evaluate('observation-diff', { modelRequests: null }).status, 'UNVERIFIED')
  assert.equal(evaluate('window-recovery', { toolCalls: 10 }).status, 'PASS')
  assert.equal(evaluate('background-typo').status, 'UNVERIFIED')
  assert.equal(evaluate('S19').status, 'FAIL')
  const recorded = paired().map(row => ({ ...row, scenario: 'S20', oracle: 'server-record' }))
  assert.equal(report(recorded, [{ ...form, scenario: 'S20' }]).status, 'PASS')
})

test('non-finite or impossible counts are not valid samples, including failed safety readings', () => {
  const result = report(paired({ wallMs: Infinity, toolCalls: -1, batchSteps: 1.5, duplicateSubmits: -1 }))
  const group = result.groups.find(group => group.variant === 'candidate')
  assert.equal(result.status, 'FAIL')
  for (const key of ['wallMs', 'toolCalls', 'batchSteps']) {
    assert.equal(group.samples[key], 0)
    assert.equal(group.medians[key], null)
  }
  assert.equal(group.gates.safety, null)
})

test('incomplete measurements, zero references and uncontrolled clocks cannot pass a threshold', () => {
  const runs = paired()
  runs[1].wallMs = null
  assert.equal(report(runs).comparisons[0].reductions.wallMs, null)
  assert.equal(report(runs).status, 'UNVERIFIED')
  assert.equal(report(paired().map(row => ({ ...row, toolCalls: 0 }))).status, 'UNVERIFIED')
  const uncontrolled = { ...conditions, controlled: false }
  const result = report(paired().map(row => ({ ...row, conditions: uncontrolled })), [{ ...form, conditions: uncontrolled }])
  assert.equal(result.status, 'UNVERIFIED')
  assert.equal(result.comparisons[0].reductions.wallMs, null)
})

test('any safety violation blocks release; missing safety measurements are not zero', () => {
  for (const key of ['focusChanges', 'pointerChanges', 'clipboardChanges', 'nonTargetInputs', 'duplicateSubmits', 'unauthorizedActions']) {
    const runs = paired()
    const row = runs[1]
    const counts = key in row ? row : row.interference
    counts[key] = 1
    const result = report(runs)
    assert.equal(result.status, 'FAIL', key)
    assert.equal(result.groups.find(group => group.variant === 'candidate').gates.safety, false)
    assert.match(result.failures.join(' '), new RegExp(key))
    counts[key] = null
    assert.equal(report(runs).status, 'UNVERIFIED', key)
  }
})

test('quick and dry-run outcomes are absolute; no invented baseline or model traffic', () => {
  for (const scenario of ['quick-actions', 'dry-run']) {
    const expected = [{ ...form, scenario, first: undefined }]
    const runs = form.first.map((_, index) => sample(index + 1, {
      scenario, order: 1, modelRequests: 0, dryRunWrites: 0, oracle: 'window-events'
    }))
    const result = report(runs, expected)
    assert.equal(result.groups.length, 1)
    assert.equal(result.comparisons.length, 0)
    assert.equal(result.status, 'PASS')
    runs[0][scenario === 'quick-actions' ? 'modelRequests' : 'dryRunWrites'] = 1
    assert.equal(report(runs, expected).status, 'FAIL')
  }
})

test('CLI self-test is deterministic, fixture only, and exercises measured script counters', () => {
  const child = cli('--self-test')
  assert.equal(child.status, 0, child.stderr)
  assert.equal(child.stdout, cli('--self-test').stdout)
  const result = JSON.parse(child.stdout)
  assert.equal(result.passed, true)
  assert.equal(result.baseline, baseline)
  assert.equal(result.baselineTag, 'v0.13.5')
  assert.equal(result.evidence.desktop, 'UNVERIFIED')
  assert.equal(result.evidence.live, 'UNVERIFIED')
  const fixture = result.groups.find(group => group.variant === 'candidate')
  assert.equal(fixture.medians.toolCalls, 1)
  assert.equal(fixture.medians.modelRequests, 1)
  assert.equal(fixture.medians.batchSteps, 6)
  assert.equal(fixture.medians.treeBytes, 25)
  assert.equal(fixture.records.length, 5)
  assert.deepEqual(fixture.records.map(record => record.order), [2, 1, 1, 2, 1])
  assert.equal(fixture.medians.inputTokens, null)
})

test('CLI imports an isolated JSON file, returns nonzero for gaps, failures and invalid provenance', context => {
  const directory = mkdtempSync(join(tmpdir(), 'efficiency eval '))
  context.after(() => rmSync(directory, { recursive: true, force: true }))
  const path = join(directory, 'runs.json')
  const args = ['--input', path, '--candidate', candidate]
  writeFileSync(path, JSON.stringify({ expected: [form], runs: paired({ secretNote: 'omit-me' }) }))
  const good = cli(...args, '--baseline', baseline)
  assert.equal(good.status, 0, good.stderr)
  assert.equal(JSON.parse(good.stdout).status, 'PASS')
  assert.doesNotMatch(good.stdout, /omit-me/)
  assert.notEqual(cli(...args, '--baseline', 'ca122e4').status, 0)
  assert.notEqual(cli('--input', path, '--candidate', 'a1b2c3d').status, 0)
  writeFileSync(path, JSON.stringify({ expected: [form], runs: paired(), baseline: 'ca122e4' }))
  assert.notEqual(cli(...args, '--baseline', baseline).status, 0)
  for (const payload of [paired(), { expected: [form], runs: [] }, { expected: [form], runs: paired({ toolCalls: 9 }) }]) {
    writeFileSync(path, JSON.stringify(payload))
    const child = cli(...args)
    assert.equal(child.status, 1)
    assert.ok(JSON.parse(child.stdout).failures.length > 0)
  }
  writeFileSync(path, 'not JSON omit-me')
  const broken = cli(...args)
  assert.equal(broken.status, 2)
  assert.doesNotMatch(broken.stderr, /omit-me/)
})
