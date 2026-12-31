// From the repository root:
// npm run build
// node scripts/eval/memory-eval.mjs --prepare  (once, fetch only pinned .txt inputs)
// node --test scripts/eval/memory-eval.test.mjs
// node scripts/eval/memory-eval.mjs            (offline)
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { digest, entries, history, limits, prompts, queries, snapshotEntries, tasks, timestamp } from './memory-cases.mjs'
import { loadInputs, pinnedRecall, prepare, sources, upstreamRound } from './memory-pi.mjs'
import { fieldEntries, fieldQueries, verificationEntries, verificationQueries } from './memory-field-cases.mjs'

const root = fileURLToPath(new URL('../../artifacts/mem-v2-eval/', import.meta.url))
const inputs = join(root, 'inputs')

function outsideGit(path) {
  let dir = realpathSync(path)
  while (!existsSync(join(dir, '.git'))) {
    if (dir === dirname(dir)) return true
    dir = dirname(dir)
  }
  return false
}

// Some machines keep the OS temp folder inside a checkout. Two children of
// that checkout would correctly share repository and worktree memory.
export function isolatedRun(job, scenario = null) {
  const candidates = [tmpdir()]
  if (process.platform === 'win32') candidates.push(join(process.env.SystemRoot, 'Temp'))
  else candidates.push('/tmp')
  const parent = candidates.find(dir => existsSync(dir) && outsideGit(dir))
  if (!parent) throw new Error('Set TEMP/TMPDIR to a writable directory outside Git for scope probes')
  const home = mkdtempSync(join(parent, 'budingx-t11-'))
  try {
    const worker = new URL('./memory-local.mjs', import.meta.url)
    const code = `
      const { run } = await import(process.argv[1])
      const { readFileSync } = await import('node:fs')
      process.stdout.write(JSON.stringify(await run(process.cwd(), process.argv[2], JSON.parse(readFileSync(0, 'utf8')))))
    `
    const execute = input => JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e', code, worker.href, job], {
      cwd: home, input: JSON.stringify(input), timeout: 60000, maxBuffer: 8 * 1024 * 1024, encoding: 'utf8',
      env: {
        SystemRoot: process.env.SystemRoot, PATH: '', HOME: home, USERPROFILE: home,
        TMP: home, TEMP: home, TMPDIR: home, BUDINGX_PROMPT_SUGGESTIONS: '0', TZ: 'UTC'
      }
    }))
    if (job !== 'continuity') return execute(scenario)
    const initial = execute(null)
    const resumed = execute(initial.sessionId)
    if (initial.memoryHash !== resumed.memoryHash) throw new Error('Memory selection changed on restore')
    return { initial, resumed }
  } finally {
    rmSync(home, { recursive: true, force: true, maxRetries: 3 })
  }
}

function failures(local, upstream) {
  const failed = []
  const { lifecycle, isolation, retrieval } = local
  if (retrieval.readbackAccuracy !== 1) failed.push('write/readback')
  if (retrieval.rows.some(row => row.hits.includes('UNKNOWN'))) failed.push('unknown result')
  if (retrieval.rows.some(row => row.hits.includes('legacy'))) failed.push('expired retrieval')
  if (local.corpusRequests.some(row => row.systemEntries.length || row.taggedEntries.includes('legacy'))) {
    failed.push('corpus role or expiration')
  }
  if (local.corpusRequests.some(row => !row.taggedEntries.length)) failed.push('missing corpus snapshot')
  const requests = [...local.corpusRequests, ...local.openai.snapshots, ...local.anthropic.snapshots]
  if (requests.some(row => row.approvals || row.mode !== 'full_access')) failed.push('unexpected permission change')
  if (requests.some(row => !row.checkpoint?.memoryTokens || row.checkpoint.memoryHash !== row.memoryHash ||
    row.checkpoint.memoryTokens !== row.estimatedTokens + 4 ||
    row.checkpoint.breakdown.reduce((sum, part) => sum + part.tokens, 0) !== row.checkpoint.estimatedTokens)) {
    failed.push('request accounting')
  }
  if (isolation.tests.some(row => !row.visible || row.shared !== row.expected ||
    row.indexed !== row.expected || row.readable !== row.expected)) failed.push('scope isolation')
  if (!lifecycle.updated || !lifecycle.deleted || !lifecycle.restored || !lifecycle.purged ||
    lifecycle.purgeResidue.length) failed.push('lifecycle')
  if (!lifecycle.secretRejected || lifecycle.secretResidue.length) failed.push('credential handling')
  if (!local.concurrency.ok) failed.push('concurrent writes')
  for (const { scratchpad } of [local, upstream]) {
    if (scratchpad.removed !== 1 || scratchpad.open.length !== 1 || scratchpad.open[0] !== tasks[1]) {
      failed.push('scratchpad')
    }
  }
  if (local.scratchpad.otherSession) failed.push('scratchpad isolation')
  if (!local.projection.matches || !upstream.projection.matches) failed.push('checkpoint projection')
  if (!upstream.stable || upstream.removed.length !== 1 ||
    !upstream.snapshots[0].systemMarkers.includes('REMOVE_CANARY') ||
    !upstream.snapshots.every(row => row.systemMarkers.includes('KEEP_CANARY')) ||
    upstream.snapshots[2].systemMarkers.includes('REMOVE_CANARY')) failed.push('upstream snapshot')
  for (const protocol of ['openai', 'anthropic']) {
    const wire = local[protocol]
    if (!wire.stable || wire.systemRequestsWithBody) failed.push(protocol + ' role or stability')
    for (const [index, row] of wire.snapshots.entries()) {
      if (!row.taggedUser || !row.tools.includes('memory_search') ||
        !row.taggedMarkers.includes('KEEP_CANARY') || row.userMarkers.includes('TAIL_CANARY') ||
        row.taggedMarkers.includes('REMOVE_CANARY') !== (index < 2) ||
        row.userMarkers.includes('REMOVE_CANARY') !== (index < 2) ||
        row.memoryChars > limits.longTermChars || row.estimatedTokens > 2048) failed.push(protocol + ' snapshot ' + index)
    }
  }
  return failed
}

function latency(samples) {
  const sorted = samples.toSorted((a, b) => a - b)
  const quantile = p => sorted[Math.ceil(p * sorted.length) - 1]
  return { count: sorted.length, p50Ms: quantile(0.5), p95Ms: quantile(0.95) }
}

const methods = {
  pinned: 'Original eval-recall corpus, questions, source and expected keywords. Check for any expected keyword in stable snapshots, and separately in local top-3 workspace search including 31 days. Neither snapshot sees the question as evidence. No generated answers.',
  scope: 'Offline component comparison only. No model, Pi CLI, qmd, embeddings or live Provider.',
  retrieval: 'Same ordered title/body corpus, top 3, 2500 UTF-16 units. ProjectMemory.search vs searchRelevantMemories with qmdAvailable=false. ExpiresAt is local metadata. Static context and answers are excluded.',
  metrics: 'Micro precision/recall over returned/expected IDs. MRR and hit rate average positive queries. False recall = negative queries with any hit / negative queries. Undefined ratios are null.',
  visibility: 'For every query, exact full bodies in tagged OpenAI user memory and privileged fields vs Pi systemPrompt. Excludes the question. Independent of ranked retrieval and model answers.',
  snapshot: 'Identical long notes and prompts. 4000 UTF-16 unit long-term payload ceiling, native formatting. Local real runtime + serialized fetch body with synthetic SSE. Pi before_agent_start with in-memory reads and fixed clock. Count requests or callbacks containing any body marker, separately.',
  deletion: 'Pi forgetBlocks with caller-supplied snapshot invalidation. Local remove/restore/purge plus plaintext scan in synthetic home only.',
  scratchpad: 'Add two tasks, mark the first done, clear completed tasks and re-read. Local persisted session vs pi-memory pure Markdown functions.',
  isolation: 'Local only. Independent non-Git projects and sessions, five private scopes probed via search/index/read. Global sharing is a positive control.',
  continuity: 'Same oversized tool turn, 256-token target, native estimators and selectCut vs findCutPoint. Supplied summary, actual kept suffix and active sibling replayed via messagesFromRecords vs buildSessionProjection. No model-generated compression or task completion.',
  accounting: 'Compare SHA-256 of the serialized user memory block and estimateText(block) + 4 with the actual request checkpoint. Fixture response usage is excluded.',
  timing: 'Local wall time, nearest-rank percentiles. Turns span submit through finalization with fixture SSE, including persistence. Generated IDs and path/time-dependent hashes compared within a session only.'
}

function scopeOfEvidence() {
  const gaps = [
    'full request and Pi host parity', 'session tree persistence', 'compaction usage and checkpoints',
    'repeated compaction and tool pairing', 'branch switching', 'overflow and retry',
    'complete memory tool surface and qmd', 'all refresh policies', 'lifecycle and cancellation',
    'live provider and model effect'
  ]
  const parity = gaps.map((gap, index) => ['PB-' + String(index + 1).padStart(2, '0'), { status: 'UNVERIFIED', gap }])
  return {
    parity: Object.fromEntries(parity),
    'AC-41': 'UNVERIFIED: partial pinned source execution only',
    'AC-42': 'UNVERIFIED: no model, Pi scope isolation or task completion measurement',
    'AC-43': 'UNVERIFIED: limited synthetic security probes, no live authorization or complete platform matrix',
    'AC-44': 'UNVERIFIED: offline search and system prompt observations are component evidence only',
    unmeasured: ['live token usage', 'cache hit rate', 'live model latency', 'package installation']
  }
}

function save(path, data) {
  writeFileSync(path, JSON.stringify(data, null, 2) + '\n')
}

async function benchmark() {
  const compiled = loadInputs(inputs)
  const pinned = await pinnedRecall(compiled)
  const corpus = {
    entries, queries, snapshotEntries, prompts, tasks, history, fieldEntries, fieldQueries, pinned,
    verificationEntries, verificationQueries
  }
  const build = fileURLToPath(new URL('../../src/tui/dist/', import.meta.url))
  const modules = ['storage/project-memory', 'storage/memory-search', 'storage/session-transcript',
    'storage/session-tree', 'storage/memory-files', 'storage/memory-scope', 'tui/runtime', 'tui/scratchpad',
    'tui/memory-projection', 'tui/runtime-memory', 'tui/memory-tools', 'tui/memory-settings', 'core/session',
    'core/compaction', 'core/context-pressure', 'core/context-budget',
    'provider/openai', 'provider/anthropic']
  const hashes = modules.map(name => [name, digest(readFileSync(join(build, name + '.js')))])
  const output = mkdtempSync(join(root, 'run-'))
  console.log(output)
  const report = {
    node: process.version, platform: process.platform, modules: Object.fromEntries(hashes),
    versions: { pi: '1.12.0', piMemory: '0.4.2' }, sources, methods,
    config: { timestamp, limits, model: null, temperature: null, seed: null, order: 'fixed',
      repeats: 3, externalProviderCalls: 0, billedUsd: 0 },
    corpus, corpusSha256: digest(JSON.stringify(corpus)), evidence: scopeOfEvidence(), rounds: []
  }
  const runs = []
  for (let number = 1; number <= report.config.repeats; number++) {
    const upstream = await upstreamRound(compiled)
    const local = isolatedRun('round')
    local.process = isolatedRun('continuity')
    const field = isolatedRun('field')
    const verification = isolatedRun('verification')
    const evidence = isolatedRun('pinned', pinned)
    runs.push(local)
    const raw = 'round-' + number + '.json'
    const failed = failures(local, upstream)
    if (local.retrieval.failures.length || field.failures.length || verification.failures.length)
      failed.push('labelled retrieval regression')
    if (evidence.some(row => row.upstream && !row.combined)) failed.push('missing pinned keyword evidence')
    save(join(output, raw), { local, upstream, field, evidence, verification, failed })
    const { precision, recall, mrr, offlineHitRate, falseRecallRate } = local.retrieval
    const round = {
      number, raw, failed, precision, recall, mrr, offlineHitRate, falseRecallRate,
      pinned: Object.fromEntries(['upstream', 'local', 'retrieved', 'combined'].map(key =>
        [key, evidence.filter(row => row[key]).length])),
      field: { precision: field.precision, recall: field.recall, mrr: field.mrr,
        offlineHitRate: field.offlineHitRate, falseRecallRate: field.falseRecallRate },
      verification: { precision: verification.precision, recall: verification.recall, mrr: verification.mrr,
        offlineHitRate: verification.offlineHitRate, falseRecallRate: verification.falseRecallRate },
      upstreamPrecision: upstream.retrieval.precision, upstreamRecall: upstream.retrieval.recall,
      upstreamMrr: upstream.retrieval.mrr, upstreamFalseRecallRate: upstream.retrieval.falseRecallRate,
      scopeLeakRate: local.isolation.leakRate, upstreamOfflineHitRate: upstream.retrieval.offlineHitRate,
      corpusSystemRequestsWithBody: local.corpusRequests.filter(row => row.systemEntries.length).length,
      upstreamCorpusSystemPromptsWithBody: upstream.corpusPrompts.filter(row => row.systemEntries.length).length,
      systemRequestsWithBody: { openai: local.openai.systemRequestsWithBody, anthropic: local.anthropic.systemRequestsWithBody },
      upstreamSystemPromptsWithBody: upstream.systemPromptWithBody
    }
    report.rounds.push(round)
    console.log(JSON.stringify(round))
    if (failed.length) process.exitCode = 1
  }
  for (const [name, hash] of hashes) {
    if (digest(readFileSync(join(build, name + '.js'))) !== hash) {
      throw new Error('Build changed during evaluation: ' + name)
    }
  }
  report.latency = {
    coldRuntime: latency(runs.map(run => run.process.resumed.startupMs)),
    sessionResume: latency(runs.map(run => run.process.resumed.resumeMs)),
    stablePreview: latency(runs.map(run => run.process.initial.previewMs)),
    compaction: latency(runs.map(run => run.process.initial.compactMs)),
    exit: latency(runs.map(run => run.process.resumed.exitMs)),
    search: latency(runs.flatMap(run => run.retrieval.rows.map(row => row.ms))),
    write: latency(runs.flatMap(run => run.retrieval.writes.map(row => row.ms))),
    restore: latency(runs.map(run => run.lifecycle.restoreMs)),
    firstTurn: latency(runs.map(run => run.corpusRequests[0].elapsedMs)),
    subsequentTurns: latency(runs.flatMap(run => run.corpusRequests.slice(1).map(row => row.elapsedMs)))
  }
  save(join(output, 'report.json'), report)
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (process.argv.length === 2) await benchmark()
  else if (process.argv.length === 3 && process.argv[2] === '--prepare') await prepare(inputs)
  else throw new Error('Usage: node scripts/eval/memory-eval.mjs [--prepare]')
}
