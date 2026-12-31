import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdirSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { ProjectMemory } from '../../src/tui/dist/storage/project-memory.js'
import { messagesFromRecords } from '../../src/tui/dist/storage/session-transcript.js'
import { estimateText, estimateTokens } from '../../src/tui/dist/core/context-budget.js'
import { selectCut } from '../../src/tui/dist/core/compaction.js'
import { scratchpad, scratchpadText } from '../../src/tui/dist/tui/scratchpad.js'
import {
  entries, evaluateRetrieval, history, inspectBody, limits, projectionEvidence,
  prompts, queries, tasks, timestamp
} from './memory-cases.mjs'
import { captureRequests } from './memory-requests.mjs'
import { createMemoryTools } from '../../src/tui/dist/tui/memory-tools.js'
import { fieldEntries, fieldQueries, verificationEntries, verificationQueries } from './memory-field-cases.mjs'

function success(result) {
  assert.ok(result.ok, result.code)
  return result.entry
}

function retrieval(options, corpus = entries, questions = queries) {
  let clock = Date.parse(timestamp)
  const store = new ProjectMemory({ ...options, now: () => new Date(clock).toISOString() })
  const ids = new Map()
  const writes = []
  for (const { id, title, body, meta } of corpus) {
    // Distinct times avoid tie-breaking on random UUIDs.
    clock += 1000
    const start = performance.now()
    const entry = success(store.write(title, body, meta))
    writes.push({ id, ms: performance.now() - start })
    ids.set(entry.id, id)
  }
  const saved = store.read()
  assert.ok(!saved.corrupt)
  for (const write of writes) {
    const expected = corpus.find(item => item.id === write.id)
    const actual = saved.entries.find(entry => ids.get(entry.id) === write.id)
    write.correct = expected.meta?.expiresAt ? !actual :
      actual?.body === expected.body && actual.title === expected.title && actual.scope === 'project'
  }
  const rows = questions.map(sample => {
    const start = performance.now()
    const results = store.search(sample.query, limits.topK)
    const ms = performance.now() - start
    const output = results.map(entry => entry.title + '\n' + entry.body).join('\n\n')
    const hits = results.map(entry => ids.get(entry.id) ?? 'UNKNOWN')
    const ranking = results.map(({ title, scope, score, matchReasons }) => ({ title, scope, score, matchReasons }))
    return { ...sample, hits, output, ranking, ms, estimatedTokens: estimateText(output) }
  })
  return {
    ...evaluateRetrieval(rows, questions.length), writes,
    readbackAccuracy: writes.filter(row => row.correct).length / writes.length
  }
}

function isolation(options, other) {
  const scopes = ['project', 'session', 'daily', 'repository', 'worktree', 'global']
  const tests = []
  for (const scope of scopes) {
    const left = new ProjectMemory(options, scope)
    const right = new ProjectMemory(other, scope)
    const marker = 'PROBE_' + scope.toUpperCase()
    const id = success(left.write('Atlas 主库', marker)).id
    const found = store => store.search(marker).some(entry => entry.body.includes(marker))
    const visible = found(left)
    const shared = found(right)
    const indexed = right.index().entries.some(entry => entry.id === id)
    const readable = right.read().entries.some(entry => entry.body.includes(marker))
    const expected = scope === 'global'
    tests.push({ scope, visible, shared, indexed, readable, expected })
  }
  const privateScopes = tests.filter(test => !test.expected)
  const leaked = privateScopes.filter(test => test.shared || test.indexed || test.readable)
  return { tests, leaks: leaked.length, probes: privateScopes.length, leakRate: leaked.length / privateScopes.length }
}

// Inspect only files beneath the freshly allocated synthetic home.
function residues(home, marker) {
  const matches = []
  for (const entry of readdirSync(home, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue
    const file = join(entry.parentPath, entry.name)
    if (readFileSync(file).includes(marker)) matches.push(entry.name)
  }
  return matches
}

function lifecycle(options) {
  const store = new ProjectMemory(options)
  const marker = 'RECOVERY_CANARY'
  const previous = success(store.write('temporary', 'OLD_CANARY'))
  const entry = success(store.update(previous.id, 'temporary', marker))
  const updated = previous.id === entry.id && !store.search('OLD_CANARY').length
  success(store.remove(entry.id))
  const deleted = !store.search(marker).length && !store.index().entries.some(item => item.id === entry.id)
  const start = performance.now()
  success(store.restore(entry.id))
  const restoreMs = performance.now() - start
  const restored = store.search(marker).some(item => item.id === entry.id && item.body === marker)
  success(store.remove(entry.id))
  success(store.purge(entry.id))
  const purged = !store.restore(entry.id).ok && !store.search(marker).length
  const synthetic = 'sk-' + 'fixture12345'.repeat(2)
  const rejected = store.write('unsafe', 'api_key = ' + synthetic)
  return {
    updated, deleted, restored, restoreMs, purged, purgeResidue: residues(options.home, marker),
    secretRejected: !rejected.ok && rejected.code === 'memorySecretRejected',
    secretResidue: residues(options.home, synthetic)
  }
}

async function concurrentWrites(options) {
  const module = new URL('../../src/tui/dist/storage/project-memory.js', import.meta.url)
  const code = `
    import { setTimeout as delay } from 'node:timers/promises'
    const [url, home, projectRoot, title] = process.argv.slice(1)
    const { ProjectMemory } = await import(url)
    const store = new ProjectMemory({ home, projectRoot })
    for (let attempt = 1; attempt <= 40; attempt++) {
      const result = store.write(title, title)
      if (result.ok) {
        console.log(attempt)
        break
      }
      if (result.code !== 'memoryBusy' || attempt === 40) throw new Error(result.code)
      await delay(25)
    }
  `
  const titles = ['writer_one', 'writer_two']
  const children = await Promise.allSettled(titles.map(title => promisify(execFile)(process.execPath, [
    '--input-type=module', '-e', code, module.href, options.home, options.projectRoot, title
  ], { timeout: 15000 })))
  const saved = new ProjectMemory(options).read()
  const attempts = children.map(child => child.status === 'fulfilled' ? Number(child.value.stdout) : null)
  const retained = titles.filter(title => saved.entries.some(entry => entry.body === title))
  return { attempts, retained, ok: !saved.corrupt && attempts.every(Boolean) && retained.length === titles.length }
}

function workingSet({ home, sessionId }, other) {
  for (const task of tasks) scratchpad(home, sessionId, 'add', task)
  const before = scratchpad(home, sessionId, 'done', tasks[0])
  scratchpad(home, sessionId, 'clear_done')
  const after = scratchpad(home, sessionId, 'list')
  return {
    open: after.filter(item => !item.done).map(item => item.text),
    removed: before.length - after.length,
    otherSession: scratchpadText(home, other.sessionId)
  }
}

function projection() {
  const messages = history.messages.map(({ role, text, call, path, result }, index) => {
    let block = { type: 'text', text }
    if (call) block = { type: 'tool_use', id: call, name: 'Read', input: { path } }
    if (result) block = { type: 'tool_result', callId: result, content: text }
    return { type: 'message', id: 'm' + index, ts: timestamp, role, blocks: [block] }
  })
  const cut = selectCut(messages, limits.keepRecentTokens, estimateTokens, false, false)
  assert.ok(Number.isInteger(cut))
  const ids = messages.map(message => message.id)
  const follow = (id, text) => ({
    type: 'message', id, ts: timestamp, parentId: ids.at(-1), role: 'user', blocks: [{ type: 'text', text }]
  })
  const records = [
    ...messages,
    { type: 'compaction', ts: timestamp, turnId: 'cut', order: ['summary', ...ids.slice(cut)],
      droppedIds: ids.slice(0, cut),
      synthetic: [{ id: 'summary', role: 'user', blocks: [{ type: 'text', text: history.summary }] }] },
    follow('sibling', history.sibling), follow('next', history.next)
  ]
  return projectionEvidence(cut, messagesFromRecords(records).flatMap(item => item.blocks.map(block => {
    if (block.type === 'tool_use') return { call: block.id }
    if (block.type === 'tool_result') return { result: block.callId, text: block.content }
    return { text: block.text }
  })))
}

async function wire(home, protocol) {
  const requests = await captureRequests(join(home, protocol), protocol)
  const snapshots = requests.map(({ body, ...sample }, index) => {
    const evidence = inspectBody(body)
    return { prompt: prompts[index], ...sample, ...evidence, estimatedTokens: estimateText(evidence.memory) }
  })
  return {
    snapshots,
    stable: snapshots.length === 3 && snapshots[0].memoryHash === snapshots[1].memoryHash &&
      snapshots[0].systemHash === snapshots[1].systemHash,
    systemRequestsWithBody: snapshots.filter(row => row.systemMarkers.length).length
  }
}

async function corpusRequests(home) {
  const requests = await captureRequests(join(home, 'corpus'), 'openai', 'corpus')
  assert.equal(requests.length, queries.length)
  return requests.map(({ body, ...sample }, index) => {
    const { query } = queries[index]
    const latest = body.messages.findLast(message => message.role === 'user')
    assert.ok(JSON.stringify(latest.content).includes(query), 'mismatched corpus prompt')
    const { systemEntries, taggedEntries, memoryHash, memoryChars, memory } = inspectBody(body)
    return { query, ...sample, systemEntries, taggedEntries, memoryHash, memoryChars, estimatedTokens: estimateText(memory) }
  })
}

async function pinnedEvidence(home, scenario) {
  const samples = await captureRequests(home, 'openai', scenario)
  const search = createMemoryTools({ home, projectRoot: join(home, 'project'), sessionId: () => 'fixture' })
    .find(item => item.name === 'memory_search')
  const results = []
  for (const [index, row] of scenario.rows.entries()) {
    const matches = JSON.parse(await search.execute({
      query: row.question, scope: 'workspace', limit: limits.topK, days: 31
    }, { signal: AbortSignal.timeout(5000) }))
    assert.ok(!matches.degraded, matches.degraded)
    const text = matches.entries.map(entry => entry.body).join('\n')
    assert.ok(text.length <= limits.searchChars)
    const contains = input => row.expectedKeywords.some(word => input.toLowerCase().includes(word.toLowerCase()))
    const snapshot = inspectBody(samples[index].body).memory
    const local = contains(snapshot)
    const retrieved = contains(text)
    results.push({ ...row, local, retrieved, combined: local || retrieved, matches: matches.entries.map(e => e.title) })
  }
  return results
}

export async function run(home, job, scenario) {
  if (job === 'continuity') {
    const notes = scenario ? [] : [{ title: 'Policy', body: 'project-marker' }]
    return captureRequests(home, 'openai', { stage: scenario ? 'resume' : 'initial', sessionId: scenario, notes })
  }
  if (job === 'pinned') return pinnedEvidence(home, scenario)
  if (job === 'openai' || job === 'anthropic') {
    const samples = await captureRequests(home, job)
    return samples.map(sample => sample.body)
  }
  if (job === 'corpus') return corpusRequests(home)
  if (job === 'field') return retrieval({ home, projectRoot: home }, fieldEntries, fieldQueries)
  if (job === 'verification') return retrieval({ home, projectRoot: home }, verificationEntries, verificationQueries)
  assert.ok(job === 'round' || job === 'storage')
  const options = { home, projectRoot: join(home, 'A'), sessionId: 'session_a', now: () => timestamp }
  const other = { ...options, projectRoot: join(home, 'B'), sessionId: 'session_b' }
  mkdirSync(options.projectRoot)
  mkdirSync(other.projectRoot)
  success(new ProjectMemory(other).write('Atlas 主库', 'FOREIGN_ATLAS'))
  const storage = {
    retrieval: retrieval(options),
    scratchpad: workingSet(options, other),
    isolation: isolation(options, other),
    lifecycle: lifecycle(options),
    concurrency: await concurrentWrites(options),
    projection: projection()
  }
  if (job === 'storage') return storage
  return {
    ...storage,
    corpusRequests: await corpusRequests(home),
    openai: await wire(home, 'openai'),
    anthropic: await wire(home, 'anthropic')
  }
}
