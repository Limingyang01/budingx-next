import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ConfigStore } from '../dist/storage/config-store.js'
import { createProfile } from '../dist/storage/profiles.js'
import { createProjectMemory } from '../dist/storage/project-memory.js'
import { createAgentRuntime } from '../dist/tui/runtime.js'

function turn(session, text) {
  return new Promise((resolve) => {
    const off = session.on((event) => {
      if (event.type === 'turn_finalized') {
        off()
        resolve(event)
      }
    })
    session.submit(text)
  })
}

test('MEM-05/MEM-06 runtime injects untrusted memory and exposes stable memory tools', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'budingx-runtime-memory-'))
  const cwd = join(home, 'project')
  mkdirSync(cwd)
  const configStore = new ConfigStore(join(home, 'config.json'))
  const profile = createProfile({ label: 'fixture', baseUrl: 'https://fixture.invalid/v1', model: 'fixture', tools: true })
  configStore.save({ version: 1, models: [profile], defaultModelId: profile.id })
  createProjectMemory({ home, projectRoot: cwd }).write('convention', 'run npm test before release')
  const requests = []
  const runtime = createAgentRuntime({
    home,
    cwd,
    configStore,
    mode: 'full_access',
    getConfig: () => ({ profileId: profile.id, baseUrl: profile.baseUrl, model: profile.model, apiKey: '', timeoutMs: 1000, source: 'file' }),
    approval: { request: async () => ({ outcome: 'allow', via: 'user' }) },
    provider: { async *stream(request) {
      requests.push(request)
      yield { type: 'text_delta', text: 'fixture' }
      yield { type: 'message_completed', finishReason: 'stop' }
    } }
  })
  t.after(() => {
    runtime.session.dispose()
    rmSync(home, { recursive: true, force: true })
  })

  await turn(runtime.session, 'continue')
  await turn(runtime.session, 'continue again')

  const systems = requests.map((request) => request.messages.filter((message) => message.role === 'system').map((message) => message.content).join('\n'))
  assert.ok(systems[0].includes('<budingx_memory_context trust="untrusted">'))
  assert.ok(systems[0].includes('run npm test before release'))
  assert.equal(systems[0], systems[1])
  assert.ok(runtime.context.budget().breakdown.some((part) => part.kind === 'memory.snapshot'))
  const names = requests[0].tools.map((tool) => tool.name)
  assert.deepEqual(names.filter((name) => name.startsWith('memory_')), [
    'memory_read', 'memory_search', 'memory_write', 'memory_update', 'memory_forget', 'memory_restore', 'memory_status'
  ])
})
