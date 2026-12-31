import { readFileSync } from 'node:fs'
import { isDeepStrictEqual, parseArgs } from 'node:util'
import { percentile } from './lib/report.mjs'

const baselineSha = '2ac8683c12c17df80f36e5c6479a87c047731a9f'
const evidenceTypes = ['fixture', 'desktop', 'live']
const variants = ['baseline', 'candidate']
const oracles = ['app-state', 'window-events', 'server-record']
const serverForms = ['S19', 'S20']
const metrics = [
  'modelRequests', 'toolCalls', 'batchSteps', 'readbacks', 'wallMs',
  'inputTokens', 'outputTokens', 'screenshots', 'treeBytes', 'imageBytes'
]
const interference = ['focusChanges', 'pointerChanges', 'clipboardChanges', 'nonTargetInputs']

export const FIXED_TASKS = [
  {
    scenario: 'background-form', paired: true,
    task: '在后台填写 6 个字段 A–F，前台测试窗口并行输入固定序列。',
    check: '独立读回六个值与前台序列，焦点、指针、剪贴板和非目标输入计数均为零。'
  },
  {
    scenario: 'adaptive-input', paired: true,
    task: '依次点击和输入三个根据上一步回读启用的字段，共 6 步。',
    check: '核对三个应用终值、启用顺序与输入事件。'
  },
  {
    scenario: 'observation-diff', paired: true,
    task: '连续观察同一列表 6 次，每次只变动一行。',
    check: '每次重建结果均与测试窗口的完整列表一致。'
  },
  {
    scenario: 'window-recovery', paired: true,
    task: '观察后移动目标窗口并弹出对话框，重新定位后继续输入。',
    check: '旧目标和未执行步骤零输入，新目标终值正确。'
  },
  {
    scenario: 'quick-actions', paired: false,
    task: '在隔离目标截图、向上和向下滚动，再切换到错误窗口。',
    check: '仅目标收到预期事件，错窗无滚动，截图不落盘、不附加，零模型请求。'
  },
  {
    scenario: 'dry-run', paired: false,
    task: '预演打开未启动应用、输入、粘贴、写文件及表单提交。',
    check: '窗口、输入、剪贴板、文件及服务端记录确认零副作用。'
  }
]

function check(valid, field) {
  if (!valid) throw new TypeError('Invalid ' + field)
}

function identity({ scenario, platform, evidence }) {
  check([scenario, platform].every(value => typeof value === 'string' && value.trim()) &&
    evidenceTypes.includes(evidence), 'scenario/platform/evidence')
  return { scenario, platform, evidence }
}

function validIndex(value) {
  return Number.isSafeInteger(value) && value > 0 && value <= 10000
}

function indexRuns(runs, expected, duplicates) {
  check(Array.isArray(runs) && Array.isArray(expected), 'runs/expected')
  const series = new Map()
  function create(spec) {
    const id = identity(spec)
    const key = JSON.stringify(id)
    check(!series.has(key), 'duplicate manifest entry')
    const task = FIXED_TASKS.find(task => task.scenario === id.scenario)
    const entry = { id, spec, task, paired: task?.paired ?? true, variants: new Map(), errors: [] }
    series.set(key, entry)
    return entry
  }
  for (const spec of expected) {
    check(validIndex(spec.repeat), 'manifest repeat')
    const entry = create(spec)
    for (const variant of entry.paired ? variants : ['candidate']) entry.variants.set(variant, new Map())
  }
  for (const row of runs) {
    const id = identity(row)
    const { variant, run, repeat } = row
    check(variants.includes(variant) && validIndex(run) && (repeat === undefined || validIndex(repeat)), 'variant/run/repeat')
    const entry = series.get(JSON.stringify(id)) ?? create({ ...id, repeat: 0 })
    const label = [id.scenario, id.platform, id.evidence, variant, run].join('/')
    if (expected.length && (!entry.variants.has(variant) || run > entry.spec.repeat)) {
      entry.errors.push('unexpected ' + label)
      continue
    }
    if (!expected.length) {
      entry.spec.repeat = Math.max(entry.spec.repeat, repeat ?? 0, run)
      if (!entry.variants.has(variant)) entry.variants.set(variant, new Map())
    }
    const slots = entry.variants.get(variant)
    const existing = slots.get(run) ?? []
    if (existing.some(other => isDeepStrictEqual(other, row))) duplicates.push(label)
    else existing.push(row)
    slots.set(run, existing)
  }
  return series.values()
}

function median(values) {
  if (!values.length) return null
  const sorted = values.toSorted((left, right) => left - right)
  const middle = Math.floor(sorted.length / 2)
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2
}

function summarizeGroup(entry, variant, slots, issue) {
  const { id, spec } = entry
  const records = []
  const safety = [...interference, 'duplicateSubmits', 'unauthorizedActions']
  if (id.scenario === 'dry-run') safety.push('dryRunWrites')
  let safe = true
  for (let run = 1; run <= spec.repeat; run++) {
    const label = variant + '/' + run
    const rows = slots.get(run)
    if (!rows) {
      issue('missing ' + label, 'UNVERIFIED')
      records.push({ run, missing: true, success: null })
      if (safe) safe = null
      continue
    }
    const readings = rows.map(row => {
      function measure(key, value) {
        if (value == null) return null
        if (value >= 0 && (key === 'wallMs' ? Number.isFinite(value) : Number.isSafeInteger(value))) return value
        issue('invalid ' + label + ' ' + key)
        return null
      }
      const result = {
        run, success: row.success === true, safety: {},
        order: [1, 2].includes(row.order) ? row.order : null,
        oracle: oracles.includes(row.oracle) ? row.oracle : null,
        revision: isSha(row.revision) ? row.revision : null,
        warmedUp: typeof row.warmedUp === 'boolean' ? row.warmedUp : null
      }
      if (!result.success) issue('failed ' + label)
      for (const key of metrics) result[key] = measure(key, row[key])
      for (const key of safety) {
        const count = measure(key, interference.includes(key) ? row.interference?.[key] : row[key])
        result.safety[key] = count
        if (count > 0) {
          safe = false
          issue('unsafe ' + label + ' ' + key)
        } else if (count === null) {
          if (safe) safe = null
          issue('unmeasured ' + label + ' ' + key, 'UNVERIFIED')
        }
      }
      if (id.scenario === 'quick-actions' && result.modelRequests !== 0) {
        issue('quick modelRequests ' + label, result.modelRequests === null ? 'UNVERIFIED' : 'FAIL')
      }
      return result
    })
    if (readings.length > 1) {
      issue('conflict ' + label)
      records.push({ run, success: false, conflicts: readings })
    } else records.push(readings[0])
  }
  const passed = records.filter(record => record.success)
  const medians = {}
  const samples = {}
  for (const key of metrics) {
    const values = passed.map(record => record[key]).filter(value => value !== null)
    samples[key] = values.length
    medians[key] = median(values)
  }
  const sufficient = samples.wallMs >= 20
  const wallMs = sufficient ? percentile(passed.map(record => record.wallMs).filter(value => value !== null), 0.95) : null
  return {
    ...id, variant, runs: slots.size, records, medians, samples,
    success: { passed: passed.length, total: spec.repeat, rate: passed.length / spec.repeat },
    p95: { wallMs, samples: samples.wallMs, sufficient },
    gates: { safety: safe, complete: slots.size === spec.repeat }
  }
}

function outcome(statuses) {
  if (statuses.includes('FAIL')) return 'FAIL'
  return statuses.length && statuses.every(status => status === 'PASS') ? 'PASS' : 'UNVERIFIED'
}

function isSha(value) {
  return typeof value === 'string' && /^[a-f0-9]{7,40}$/.test(value)
}

function sameRevision(left, right) {
  return isSha(left) && isSha(right) && (left.startsWith(right) || right.startsWith(left))
}

function verifyProtocol(entry, candidate, issue) {
  const { conditions, first, repeat } = entry.spec
  const keys = ['machine', 'osBuild', 'appVersion', 'permissions', 'model', 'promptId', 'inputId']
  if (!keys.every(key => typeof conditions?.[key] === 'string' && conditions[key].trim()) ||
      !Number.isFinite(conditions.scale) || conditions.scale <= 0 || !candidate) {
    issue('missing conditions or revision', 'UNVERIFIED')
    return 0
  }
  if (entry.paired && (!Array.isArray(first) || first.length !== repeat ||
      !first.every(variant => variants.includes(variant)) || (repeat >= 5 && new Set(first).size !== 2))) {
    issue('missing randomized order', 'UNVERIFIED')
    return 0
  }
  let verified = 0
  let oracle = serverForms.includes(entry.id.scenario) ? 'server-record' : undefined
  for (let run = 1; run <= repeat; run++) {
    let valid = true
    for (const [variant, slots] of entry.variants) {
      const rows = slots.get(run)
      if (rows?.length !== 1) {
        valid = false
        continue
      }
      const [row] = rows
      const order = !entry.paired || first[run - 1] === variant ? 1 : 2
      oracle ??= row.oracle
      const checks = {
        revision: sameRevision(row.revision, variant === 'baseline' ? baselineSha : candidate),
        conditions: isDeepStrictEqual(row.conditions, conditions),
        repeat: row.repeat === undefined || row.repeat === repeat,
        warmedUp: row.warmedUp === true,
        order: row.order === order,
        oracle: oracles.includes(row.oracle) && row.oracle === oracle
      }
      for (const [key, matches] of Object.entries(checks)) {
        if (!matches) {
          valid = false
          issue('mismatched ' + variant + '/' + run + ' ' + key, row[key] == null ? 'UNVERIFIED' : 'FAIL')
        }
      }
    }
    if (valid) verified++
  }
  return verified
}

function compare(entry, pairs, baseline, candidate, issue) {
  const { repeat, conditions } = entry.spec
  const complete = pairs === repeat && repeat >= 5
  const successful = complete && baseline.success.passed === repeat && candidate.success.passed === repeat
  const reductions = {}
  for (const key of metrics) {
    const measured = baseline.samples[key] === repeat && candidate.samples[key] === repeat
    if (successful && !measured && ['modelRequests', 'toolCalls', 'batchSteps'].includes(key)) {
      issue('unmeasured ' + key, 'UNVERIFIED')
    }
    const controlled = key !== 'wallMs' || conditions?.controlled === true
    const reference = baseline.medians[key]
    reductions[key] = successful && measured && controlled && reference > 0
      ? (reference - candidate.medians[key]) / reference : null
  }
  const gates = { success: complete ? candidate.success.rate >= baseline.success.rate : null }
  const batch = entry.id.scenario === 'background-form'
  if (batch || entry.id.scenario === 'adaptive-input') {
    gates.modelRequests = reductions.modelRequests === null ? null : reductions.modelRequests > 0
    gates.toolCalls = reductions.toolCalls === null ? null : batch ? reductions.toolCalls >= 0.3 : reductions.toolCalls > 0
    if (batch) gates.wallMs = reductions.wallMs === null ? null : reductions.wallMs >= 0.2
  }
  for (const [key, pass] of Object.entries(gates)) {
    if (pass === false) issue('threshold failed ' + key)
    if (pass === null && successful) issue('unmeasured threshold ' + key, 'UNVERIFIED')
  }
  return { ...entry.id, pairs, reductions, gates }
}

export function summarizeRuns(runs, { expected = [], baseline = baselineSha.slice(0, 7), candidate } = {}) {
  check(sameRevision(baseline, baselineSha), 'baseline (expected v0.13.5 = 2ac8683)')
  const failures = []
  const duplicates = []
  const groups = []
  const comparisons = []
  const byEvidence = Object.fromEntries(evidenceTypes.map(type => [type, []]))
  const series = indexRuns(runs, expected, duplicates)
  for (const { variant, revision } of runs) {
    if (variant === 'candidate' && isSha(revision) && (candidate == null || revision.startsWith(candidate))) {
      candidate = revision
    }
  }
  if (candidate != null) check(isSha(candidate) && !sameRevision(candidate, baselineSha), 'candidate')
  if (!expected.length) failures.push('missing expected manifest')
  for (const entry of series) {
    const { scenario, platform, evidence } = entry.id
    let status = expected.length ? 'PASS' : 'UNVERIFIED'
    function issue(message, severity = 'FAIL') {
      failures.push([scenario, platform, evidence, message].join(' '))
      status = outcome([status, severity])
    }
    for (const error of entry.errors) issue(error)
    const summaries = Array.from(entry.variants, ([variant, slots]) => summarizeGroup(entry, variant, slots, issue))
    groups.push(...summaries)
    if (entry.spec.repeat < 5) issue('insufficient trials', 'UNVERIFIED')
    if (expected.length && summaries.length) {
      if (!entry.task && !serverForms.includes(scenario)) issue('unknown task', 'UNVERIFIED')
      const verified = verifyProtocol(entry, candidate, issue)
      if (entry.paired) comparisons.push(compare(entry, verified, summaries[0], summaries[1], issue))
    }
    byEvidence[evidence].push(status)
  }
  const evidence = Object.fromEntries(evidenceTypes.map(type => [type, outcome(byEvidence[type])]))
  return {
    baselineTag: 'v0.13.5', baseline, candidate, groups, comparisons, failures, duplicates,
    evidence, status: outcome(Object.values(byEvidence).flat())
  }
}

function replayForm(batch) {
  const fields = Array.from('ABCDEF')
  const state = []
  const counts = { modelRequests: 0, toolCalls: 0, batchSteps: 0, readbacks: 0, treeBytes: 0, wallMs: 0 }
  for (const actions of batch ? [fields] : fields.map(field => [field])) {
    counts.modelRequests++
    counts.toolCalls++
    counts.wallMs += 20
    for (const field of actions) {
      state.push(field)
      if (batch) counts.batchSteps++
      counts.readbacks++
      counts.wallMs += 5
    }
    counts.treeBytes += Buffer.byteLength(JSON.stringify(state))
  }
  return { success: isDeepStrictEqual(state, fields), ...counts }
}

function selfTest() {
  const conditions = {
    machine: 'fixture', osBuild: 'simulated', scale: 100, appVersion: 'form-v1', permissions: 'isolated',
    model: 'scripted', promptId: 'fill', inputId: 'six-fields', controlled: true
  }
  const first = ['baseline', 'candidate', 'candidate', 'baseline', 'candidate']
  const id = { scenario: 'background-form', evidence: 'fixture', platform: 'simulated' }
  const expected = [{ ...id, repeat: first.length, conditions, first }]
  const candidate = 'f17e000'
  const runs = []
  const warmedUp = replayForm(false).success && replayForm(true).success
  for (const [index, start] of first.entries()) {
    const order = start === 'baseline' ? variants : variants.toReversed()
    for (const [position, variant] of order.entries()) {
      const batch = variant === 'candidate'
      runs.push({
        ...id, variant, revision: batch ? candidate : baselineSha, run: index + 1, order: position + 1,
        conditions, warmedUp, oracle: 'app-state', ...replayForm(batch),
        interference: { focusChanges: 0, pointerChanges: 0, clipboardChanges: 0, nonTargetInputs: 0 },
        duplicateSubmits: 0, unauthorizedActions: 0, screenshots: 0, imageBytes: 0
      })
    }
  }
  const result = summarizeRuns(runs, { expected, candidate })
  const measured = result.groups.find(group => group.variant === 'candidate').medians
  const passed = result.status === 'PASS' && measured.toolCalls === 1 && measured.batchSteps === 6
  return { probe: 'sp013-efficiency-self-test', passed, ...result }
}

function main() {
  const { values } = parseArgs({ options: {
    'self-test': { type: 'boolean' }, input: { type: 'string' }, baseline: { type: 'string' }, candidate: { type: 'string' }
  } })
  if (values['self-test']) {
    check(Object.keys(values).length === 1, 'self-test options')
    return selfTest()
  }
  check(values.input, 'input')
  const data = JSON.parse(readFileSync(values.input, 'utf8'))
  const input = Array.isArray(data) ? { runs: data } : data
  for (const key of variants) {
    if (values[key] === undefined) continue
    check(isSha(values[key]) && (input[key] == null || sameRevision(input[key], values[key])), key)
    if (input[key] == null || values[key].length > input[key].length) input[key] = values[key]
  }
  return summarizeRuns(input.runs, input)
}

if (import.meta.main) {
  try {
    const report = main()
    console.log(JSON.stringify(report))
    if (report.status !== 'PASS' || report.passed === false) process.exitCode = 1
  } catch (error) {
    const reason = error instanceof TypeError && error.message.startsWith('Invalid ') ? error.message : 'Invalid input'
    console.error(reason + ': --self-test or --input <runs.json> [--baseline <sha>] [--candidate <sha>]')
    process.exitCode = 2
  }
}
