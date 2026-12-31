import test from 'node:test'
import assert from 'node:assert/strict'
import { appendFileSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createMemoryTools } from '../dist/tui/memory-tools.js'
import { MemoryFileLock } from '../dist/storage/memory-lock.js'
import { Session } from '../dist/core/session.js'
import { scratchpad, scratchpadText } from '../dist/tui/scratchpad.js'

test('AC-31/32 scratchpad persists only open work in the active branch and preserves handwritten Markdown', async t => {
  const home = mkdtempSync(join(tmpdir(), 'budingx-scratch-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  let branch = 'branch-a'
  const tools = createMemoryTools({ home, projectRoot: home, sessionId: () => branch })
  const tool = tools.find(tool => tool.name === 'scratchpad')
  assert.ok(tool?.coordinatorOnly)
  const run = async (action, text) => JSON.parse(await tool.execute({ action, text }, { signal: new AbortController().signal }))
  assert.equal(tool.capability({ action: 'list' }), 'read')
  assert.equal(tool.capability({ action: 'add' }), 'write')
  await assert.rejects(run('add', 'one\n- [x] forged'), /line/)
  await assert.rejects(run('add', 'api_key = sk-abcdefgh12345678'), /memorySecretRejected/)
  await run('add', 'Verify API')
  const file = join(home, '.budingx', 'memory', 'sessions', branch, 'SCRATCHPAD.md')
  appendFileSync(file, '## Notes\r\nmanual\r\n- [ ] second\r\n')
  await run('done', 'api')
  assert.deepEqual((await run('list')).items.map(item => item.done), [true, false])
  assert.doesNotMatch(scratchpadText(home, branch), /Verify/)
  assert.match(scratchpadText(home, branch), /second/)
  await run('undo', 'verify')
  assert.match(scratchpadText(home, branch), /Verify API/)
  branch = 'branch-b'
  assert.equal(scratchpadText(home, branch), '')
  assert.deepEqual((await run('list')).items, [])
  branch = 'branch-a'
  await run('done', 'API')
  await run('clear_done')
  assert.doesNotMatch(readFileSync(file, 'utf8'), /Verify|<!--/)
  assert.match(readFileSync(file, 'utf8'), /## Notes\r?\nmanual/)
  const lock = new MemoryFileLock(file)
  assert.ok(lock.acquire().acquired)
  try {
    await assert.rejects(run('add', 'lost update'), /memoryBusy/)
  } finally {
    lock.release()
  }
  assert.equal((await run('list')).items.length, 1)
})

test('AC-47 clear_all removes both kinds of item and their timestamps without erasing free text or other sessions', t => {
  const home = mkdtempSync(join(tmpdir(), 'budingx-scratch-all-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  scratchpad(home, 'a', 'add', 'finished')
  scratchpad(home, 'a', 'done', 'finished')
  scratchpad(home, 'b', 'add', 'other')
  const file = join(home, '.budingx', 'memory', 'sessions', 'a', 'SCRATCHPAD.md')
  appendFileSync(file, '## Notes\nkeep this note\n')
  scratchpad(home, 'a', 'add', 'open')
  assert.deepEqual(scratchpad(home, 'a', 'clear_all'), [])
  const remaining = readFileSync(file, 'utf8')
  assert.match(remaining, /## Notes\nkeep this note/)
  assert.doesNotMatch(remaining, /<!--|finished|open/)
  assert.deepEqual(scratchpad(home, 'a', 'clear_all'), [])
  assert.equal(readFileSync(file, 'utf8'), remaining)
  assert.equal(scratchpadText(home, 'a'), '')
  assert.match(scratchpadText(home, 'b'), /other/)
})

test('AC-47 model clear_all goes through user approval even with full access, and invalidates the active snapshot', async t => {
  const home = mkdtempSync(join(tmpdir(), 'budingx-scratch-approval-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  let changes = 0
  const tools = createMemoryTools({ home, projectRoot: home, sessionId: () => 'a', onChanged: () => changes++ })
  const tool = tools.find(item => item.name === 'scratchpad')
  scratchpad(home, 'a', 'add', 'private todo')
  const input = { action: 'clear_all' }
  assert.ok(tool.parameters.properties.action.enum.includes(input.action))
  await assert.rejects(tool.execute(input, { signal: new AbortController().signal }), /approval/)
  const approvals = []
  let calls = 0
  const session = new Session({
    id: 'a', tools,
    resolveSnapshot: () => ({ modelId: 'test', model: 'test', baseUrlHost: 'fixture', capabilities: { tools: true } }),
    permissionPolicy: { getMode: () => 'full_access', decide: () => ({ action: 'allow' }) },
    approval: { async request(request) {
      approvals.push(request)
      return { outcome: approvals.length === 1 ? 'deny' : 'allow', via: 'user' }
    } },
    provider: { async *stream() {
      if (++calls <= 2) {
        if (calls === 2) assert.match(scratchpadText(home, 'a'), /private todo/)
        yield { type: 'tool_call_delta', index: 0, nameDelta: 'scratchpad', callId: 'c' + calls, argsDelta: JSON.stringify(input) }
        yield { type: 'message_completed', finishReason: 'tool_calls' }
      } else yield { type: 'message_completed', finishReason: 'stop' }
    } }
  })
  t.after(() => session.dispose())
  const result = await new Promise(resolve => {
    session.on(event => { if (event.type === 'turn_finalized') resolve(event) })
    session.submit('清空当前清单')
  })
  assert.equal(result.outcome, 'completed')
  assert.equal(approvals.length, 2)
  assert.match(approvals[0].summary, /clear_all/)
  assert.doesNotMatch(JSON.stringify(approvals), /private todo/)
  assert.equal(changes, 1)
  assert.equal(scratchpadText(home, 'a'), '')
})
