// Evaluation inputs only. MIT, Copyright (c) 2026 Earendil Inc. (Pi)
// and Copyright (c) 2026 Jay Zeng (pi-memory). Keep each LICENSE with its
// isolated .txt inputs. No package entry point, CLI or extension is loaded.
import assert from 'node:assert/strict'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import {
  digest, entries, evaluateRetrieval, history, limits, markers, projectionEvidence,
  prompts, queries, snapshotEntries, tasks, timestamp, visibleEntries
} from './memory-cases.mjs'

const pi = 'https://raw.githubusercontent.com/earendil-works/pi/145f6b3a1f9239e82e587ad60a17290227ae1b55'
const memory = 'https://raw.githubusercontent.com/jayzeng/pi-memory/39e6b998a2279c8fad4a2c6c64e26828c1d6023e'
const core = pi + '/packages/coding-agent/src/core/'

// Inclusive, one-based source lines from the exact raw bytes checked below.
export const sources = {
  'pi-LICENSE': {
    url: pi + '/LICENSE',
    sha256: '4780a6e9d4b2213784027092b8f305d49059728495fab1ddb93f3c6fb8b283c7'
  },
  'pi-memory-LICENSE': {
    url: memory + '/LICENSE',
    sha256: 'bb316985cbc35d1229c55d5dc539c4de6c046677f2ad3b491dd53b3baa62bdef'
  },
  session: {
    url: core + 'session-manager.ts',
    sha256: '6c9e5f3acdeba6c09df1bdcb148276e64a7a6ce1e6459cabc716608a0257e3b8',
    lines: [[381, 576]]
  },
  messages: {
    url: core + 'messages.ts',
    sha256: 'eaac9278be6dc849585a3f87394d337e65675e9860257c1f297e459e86374416',
    lines: [[118, 129]]
  },
  compaction: {
    url: core + 'compaction/compaction.ts',
    sha256: 'd864d565e4f085a2783d32b548aa7a66f1e932e21afa8359f262b9da8e3fef3c',
    lines: [[276, 503]]
  },
  recall: {
    url: memory + '/test/eval-recall.ts',
    sha256: 'd17bf30788e814a5c291af8f854d32aec9d567d87545ed4eeb9070f0d40d7640',
    lines: [[62, 201], [216, 322], [448, 451]]
  },
  memory: {
    url: memory + '/index.ts',
    sha256: '4203842d44eef03d50166ad5e6d30b1e9491d036690fb2aec2bce685277edefc',
    lines: [
      [151, 159], [180, 267], [287, 296], [563, 594], [601, 604], [619, 662], [675, 725], [780, 869],
      [950, 950], [1193, 1235], [1394, 1411], [1540, 1584]
    ]
  }
}

export function verifyInput(name, bytes) {
  assert.equal(digest(bytes), sources[name].sha256, 'unexpected pinned input: ' + name)
}

export async function prepare(directory) {
  mkdirSync(directory, { recursive: true })
  for (const [name, { url }] of Object.entries(sources)) {
    const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(20000) })
    if (!response.ok) throw new Error(url + ' HTTP ' + response.status)
    const bytes = Buffer.from(await response.arrayBuffer())
    verifyInput(name, bytes)
    writeFileSync(join(directory, name + '.txt'), bytes)
  }
}

export function loadInputs(directory) {
  const fragments = []
  for (const [name, { lines }] of Object.entries(sources)) {
    const bytes = readFileSync(join(directory, name + '.txt'))
    verifyInput(name, bytes)
    if (!lines) continue
    const raw = bytes.toString('utf8').split('\n')
    for (const [first, last] of lines) fragments.push(raw.slice(first - 1, last).join('\n'))
  }
  const result = ts.transpileModule(fragments.join('\n'), {
    compilerOptions: { target: ts.ScriptTarget.ES2023, module: ts.ModuleKind.CommonJS },
    reportDiagnostics: true
  })
  assert.deepEqual(result.diagnostics.map(item => item.messageText), [])
  return result.outputText
}

// Only the reviewed slices above are executable. File reads, clock and Pi's
// event registration are replaced with in-memory inputs. No fs, exec, fetch,
// credentials, timers, package imports or qmd implementation in this context.
function extension(compiled, corpus, logs = {}) {
  const markdown = corpus.map(({ title, body }) =>
    '<!-- 2026-12-31 12:00:00 [fixture] -->\n' + title + '\n' + body
  ).join('\n\n')
  const fixture = `
    const exports = {}
    const process = { env: {} }
    const MEMORY_FILE = 'MEMORY.md'
    const SCRATCHPAD_FILE = 'SCRATCHPAD.md'
    const ensureDirs = () => {}
    const todayStr = () => '2026-12-31'
    const daysAgo = n => new Date(Date.UTC(2026, 11, 31 - n)).toISOString().slice(0, 10)
    const yesterdayStr = () => '2026-12-30'
    const nowTimestamp = () => '2026-12-31 12:00:00'
    const dailyPath = day => day
    const readFileSafe = name => name === MEMORY_FILE ? markdown : logs[name] ?? null
    const pi = { on(name, handler) { exports[name] = handler } }
  `
  // Model the caller's state change after successful forget (index.ts:2120).
  const adapter = `
    exports.forget = match => {
      const result = forgetBlocks(markdown, match)
      markdown = result.content
      if (result.removed.length) snapshotDirty = true
      return result.removed
    }
    exports.limit = CONTEXT_LONG_TERM_MAX_CHARS
    exports.searchLimit = CONTEXT_SEARCH_MAX_CHARS
    exports.corpus = CORPUS
    exports.questions = QUESTIONS
    exports.score = scoreResponse
    exports
  `
  return runInNewContext(fixture + compiled + adapter, { markdown, logs }, {
    timeout: 2000, contextCodeGeneration: { strings: false, wasm: false }
  })
}

// Use the pinned author's complete question set without changing the questions
// or gold keywords. This probes evidence availability, not answer correctness.
export async function pinnedRecall(compiled) {
  const { corpus, questions, score } = extension(compiled, [])
  const logs = {}
  const notes = []
  for (const [index, item] of corpus.entries()) {
    const title = 'entry-' + index
    const offset = item.date ? (Date.parse('2026-12-31') - Date.parse(item.date)) / 86400000 : undefined
    notes.push({ title, body: item.content, offset })
    if (item.date) logs[item.date] = [logs[item.date], item.content].filter(Boolean).join('\n\n')
  }
  const api = extension(compiled, notes.filter(note => note.offset === undefined), logs)
  const rows = []
  for (const { id, question, source, expectedKeywords } of questions) {
    const { systemPrompt } = await api.before_agent_start({ prompt: question, systemPrompt: '' })
    rows.push({ id, question, source, expectedKeywords, upstream: score(systemPrompt, expectedKeywords) })
  }
  assert.equal(rows.length, 15)
  return { rows, notes }
}

function workingSet(api) {
  let content = ''
  for (const task of tasks) {
    content = api.scratchpadAdd(content, task, '<!-- 2026-12-31 12:00:00 [fixture] -->')
  }
  const toggled = api.scratchpadToggle(content, tasks[0], true)
  const result = api.scratchpadClearDone(toggled.content)
  const open = api.parseScratchpad(result.content).filter(item => !item.done).map(item => item.text)
  return { open, removed: result.removed }
}

function projection(api) {
  const messages = history.messages.map(({ role, text, call, path, result }, index) => {
    let message = { role, content: [{ type: 'text', text }] }
    if (call) message = { role, content: [{ type: 'toolCall', id: call, name: 'Read', arguments: { path } }] }
    if (result) message = { ...message, role: 'toolResult', toolCallId: result, toolName: 'Read' }
    return { id: 'm' + index, type: 'message', parentId: index ? 'm' + (index - 1) : null, message }
  })
  const { firstKeptEntryIndex } = api.findCutPoint(messages, 0, messages.length, limits.keepRecentTokens)
  const tokensBefore = messages.reduce((sum, entry) => sum + api.estimateTokens(entry.message), 0)
  const follow = (id, content) => ({ id, parentId: 'cut', type: 'message', message: { role: 'user', content } })
  const records = [
    ...messages,
    { type: 'compaction', id: 'cut', parentId: messages.at(-1).id, timestamp,
      summary: history.summary, firstKeptEntryId: messages[firstKeptEntryIndex].id, tokensBefore },
    follow('sibling', history.sibling), follow('next', history.next)
  ]
  const result = api.buildSessionProjection(records, 'next')
  return projectionEvidence(firstKeptEntryIndex, result.messages.map(item => {
    if (item.role === 'compactionSummary') return { text: item.summary }
    if (item.role === 'toolResult') return { result: item.toolCallId, text: item.content[0].text }
    if (typeof item.content === 'string') return { text: item.content }
    const block = item.content[0]
    return block.type === 'toolCall' ? { call: block.id } : { text: block.text }
  }))
}

export async function upstreamRound(compiled) {
  const api = extension(compiled, entries)
  assert.equal(api.limit, limits.longTermChars)
  assert.equal(api.searchLimit, limits.searchChars)
  const rows = []
  const corpusPrompts = []
  for (const sample of queries) {
    const { systemPrompt } = await api.before_agent_start({ prompt: sample.query, systemPrompt: '' })
    corpusPrompts.push({
      query: sample.query, systemEntries: visibleEntries(systemPrompt), hash: digest(systemPrompt)
    })
    const output = await api.searchRelevantMemories(sample.query)
    // Only an observed empty answer in the pinned no-qmd branch maps to [].
    assert.equal(output, '', 'unexpected nonempty upstream output requires real result parsing')
    rows.push({ ...sample, output, hits: [] })
  }
  const stable = extension(compiled, snapshotEntries)
  const snapshots = []
  let removed
  for (const [index, prompt] of prompts.entries()) {
    if (index === 2) removed = stable.forget('REMOVE_CANARY')
    const { systemPrompt } = await stable.before_agent_start({ prompt, systemPrompt: '' })
    snapshots.push({
      prompt, systemPrompt, chars: systemPrompt.length, bytes: Buffer.byteLength(systemPrompt),
      systemMarkers: markers.filter(marker => systemPrompt.includes(marker)),
      hash: digest(systemPrompt)
    })
  }
  return {
    corpusPrompts,
    scratchpad: workingSet(api),
    retrieval: evaluateRetrieval(rows, queries.length),
    projection: projection(api),
    snapshots, removed,
    stable: snapshots[0].hash === snapshots[1].hash,
    systemPromptWithBody: snapshots.filter(row => row.systemMarkers.length).length
  }
}
