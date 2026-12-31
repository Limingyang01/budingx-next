import test from 'node:test'
import assert from 'node:assert/strict'
import { appendFileSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createMemoryTools } from '../dist/tui/memory-tools.js'
import { MemoryFileLock } from '../dist/storage/memory-lock.js'

test('AC-31/32 scratchpad persists only open work in the active branch and preserves handwritten Markdown', async t => {
  const home = mkdtempSync(join(tmpdir(), 'budingx-scratch-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  let branch = 'branch-a'
  const tools = createMemoryTools({ home, projectRoot: home, sessionId: () => branch })
  const tool = tools.find(tool => tool.name === 'scratchpad')
  assert.ok(tool?.coordinatorOnly)
  const { scratchpadText } = await import('../dist/tui/scratchpad.js')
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
