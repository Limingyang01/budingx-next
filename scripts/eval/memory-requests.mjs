// Runtime fixture. The transport returns synthetic SSE and retains only memory evidence.
import assert from 'node:assert/strict'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { entries, inspectBody, prompts, queries, snapshotEntries } from './memory-cases.mjs'
import { createOpenAiProvider } from '../../src/tui/dist/provider/openai.js'
import { createAnthropicProvider } from '../../src/tui/dist/provider/anthropic.js'
import { ConfigStore } from '../../src/tui/dist/storage/config-store.js'
import { createProfile } from '../../src/tui/dist/storage/profiles.js'
import { ProjectMemory } from '../../src/tui/dist/storage/project-memory.js'
import { localDateStr } from '../../src/tui/dist/storage/memory-scope.js'
import { createAgentRuntime } from '../../src/tui/dist/tui/runtime.js'
import { scratchpad } from '../../src/tui/dist/tui/scratchpad.js'
import { summaryFor } from '../../src/core/test/compaction-fixture.mjs'

function reply(protocol, text = 'fixture') {
  const frames = protocol === 'openai' ? [
    { choices: [{ index: 0, delta: { content: text }, finish_reason: 'stop' }] }
  ] : [
    { type: 'message_start', message: { id: 'fixture', usage: { input_tokens: 0 } } },
    { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
    { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'fixture' } },
    { type: 'content_block_stop', index: 0 },
    { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 1 } },
    { type: 'message_stop' }
  ]
  const data = frames.map(frame => 'data: ' + JSON.stringify(frame) + '\n\n').join('')
  return new Response(data + (protocol === 'openai' ? 'data: [DONE]\n\n' : ''), {
    headers: { 'Content-Type': 'text/event-stream' }
  })
}

function turn(session, prompt) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('fixture turn timed out')), 10000)
    const off = session.on(event => {
      if (event.type !== 'turn_finalized') return
      clearTimeout(timer)
      off()
      if (event.outcome === 'completed') resolve()
      else reject(new Error('fixture turn: ' + event.outcome))
    })
    session.submit(prompt)
  })
}

export async function captureRequests(home, protocol, scenario = 'snapshot') {
  const cwd = join(home, 'project')
  mkdirSync(cwd, { recursive: true })
  const store = new ProjectMemory({ home, projectRoot: cwd }, 'project')
  const notes = scenario.notes ?? (scenario === 'corpus' ? entries : snapshotEntries)
  const ids = notes.map(({ title, body, meta, offset }) => {
    const day = new Date()
    if (offset !== undefined) day.setDate(day.getDate() - offset)
    const target = offset === undefined ? store :
      new ProjectMemory({ home, projectRoot: cwd, date: localDateStr(day) }, 'daily')
    const result = target.write(title, body, meta)
    if (!result.ok) throw new Error(result.code)
    return result.entry.id
  })
  const configStore = new ConfigStore(join(home, 'config.json'))
  const baseUrl = 'https://fixture.invalid'
  const model = 'fixture'
  const profile = createProfile({ label: protocol, protocol, baseUrl, model, tools: true })
  configStore.save({ version: 1, models: [profile], defaultModelId: profile.id })
  const requests = []
  let approvals = 0
  const createProvider = protocol === 'openai' ? createOpenAiProvider : createAnthropicProvider
  const provider = createProvider({
    baseUrl, model, apiKey: '', timeoutMs: 5000,
    fetchImpl: async (_url, init) => {
      requests.push(JSON.parse(init.body))
      return reply(protocol, scenario.stage === 'initial' && requests.length === 2
        ? summaryFor('resume-build-check') : 'fixture')
    }
  })
  const runtime = createAgentRuntime({
    home, cwd, configStore, provider, mode: 'full_access', persistence: true,
    contextBudget: { maxTokens: 131072, reservedOutputTokens: 4096 },
    getConfig: () => ({ profileId: profile.id, protocol, baseUrl, model, apiKey: '', timeoutMs: 5000, source: 'file' }),
    approval: {
      async request() {
        approvals++
        return { outcome: 'deny', via: 'user' }
      }
    }
  })
  if (scenario.stage) return continuity(runtime, requests, scenario, home)
  try {
    const inputs = scenario.rows?.map(row => row.question) ?? (scenario === 'corpus' ? queries.map(row => row.query) : prompts)
    const samples = []
    for (const [index, prompt] of inputs.entries()) {
      if (scenario === 'snapshot' && index === 2) {
        const removed = store.remove(ids[0])
        if (!removed.ok) throw new Error(removed.code)
      }
      const start = performance.now()
      await turn(runtime.session, prompt)
      const elapsedMs = performance.now() - start
      assert.equal(requests.length, index + 1, 'expected one serialized request per turn')
      const checkpoint = runtime.session.lastRequestCheckpoint
      samples.push({
        body: requests[index], elapsedMs, approvals, mode: runtime.policy.getMode(),
        checkpoint: checkpoint && {
          memoryHash: checkpoint.memoryHash, memoryTokens: checkpoint.memoryTokens,
          memoryCount: checkpoint.memoryCount, estimatedTokens: checkpoint.estimatedTokens,
          reservedOutputTokens: checkpoint.reservedOutputTokens, breakdown: checkpoint.breakdown
        }
      })
    }
    return samples
  } finally {
    runtime.session.dispose()
  }
}

// Each stage runs in a distinct Node process with the same temporary home.
// No model is consulted. A successful resume must reconstruct both sources.
async function continuity(runtime, requests, scenario, home) {
  const { session } = runtime
  const times = { startupMs: performance.now() }
  try {
    if (scenario.stage === 'initial') {
      scratchpad(home, session.id, 'add', 'working-marker')
    } else {
      const start = performance.now()
      const result = runtime.sessions.resume(scenario.sessionId)
      assert.ok(result.ok, result.message)
      times.resumeMs = performance.now() - start
    }
    await turn(session, scenario.stage === 'initial' ? 'prepare build' : 'continue')
    const wire = inspectBody(requests[0])
    assert.match(wire.memory, /working-marker/)
    assert.match(wire.memory, /project-marker/)
    if (scenario.stage === 'initial') {
      const start = performance.now()
      const compacted = await session.compactNow()
      times.compactMs = performance.now() - start
      assert.ok(compacted.ok, compacted.message)
      assert.doesNotMatch(JSON.stringify(requests[1]), /working-marker|project-marker/)
    } else {
      assert.match(JSON.stringify(requests[0].messages), /resume-build-check/)
    }
    const start = performance.now()
    const samples = Array.from({ length: 10 }, () => session.contextCheckpoint().memoryHash)
    times.previewMs = (performance.now() - start) / samples.length
    assert.ok(samples.every(hash => hash === wire.memoryHash))
    return Object.assign(times, { sessionId: session.id, calls: requests.length, memoryHash: wire.memoryHash })
  } finally {
    const start = performance.now()
    session.dispose()
    times.exitMs = performance.now() - start
  }
}
