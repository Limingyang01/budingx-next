import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createMemoryTools } from '../dist/tui/memory-tools.js'

function fixture() {
  const home = mkdtempSync(join(tmpdir(), 'budingx-memory-tools-'))
  const root = join(home, 'workspace', 'project')
  const tools = createMemoryTools({ home, projectRoot: root, sessionId: () => 'session-1' })
  const byName = (name) => tools.find((tool) => tool.name === name)
  const context = { signal: new AbortController().signal }
  return { tools, byName, context }
}

test('memory tools provide bounded read/search/write/update/delete/restore behavior', async () => {
  const { tools, byName, context } = fixture()
  assert.deepEqual(tools.map((tool) => tool.name), [
    'memory_read', 'memory_search', 'memory_write', 'memory_update', 'memory_forget', 'memory_restore', 'memory_status',
    'memory_purge', 'scratchpad'
  ])
  assert.ok(tools.every((tool) => tool.coordinatorOnly === true))

  const write = byName('memory_write')
  const created = await write.execute({ scope: 'project', title: 'release', body: 'run npm test before release' }, context)
  const createdData = JSON.parse(created)
  const id = createdData.entry.id
  assert.ok(id)
  assert.equal(write.redactInput({ scope: 'project', title: 'release', body: 'secret-like user text' }).body, '[memory body omitted]')

  const search = await byName('memory_search').execute({ scope: 'project', query: 'release', limit: 1 }, context)
  assert.equal(JSON.parse(search).entries[0].id, id)

  const read = await byName('memory_read').execute({ scope: 'project', id }, context)
  assert.equal(JSON.parse(read).entry.body, 'run npm test before release')

  const approved = { ...context, userApproved: true }
  await byName('memory_update').execute({ scope: 'project', id, title: 'updated', body: 'run npm test and npm run build' }, approved)
  assert.match(await byName('memory_read').execute({ scope: 'project', id }, context), /npm run build/)

  assert.equal(byName('memory_forget').mandatoryApproval({}, { sessionId: 's' }), true)
  await byName('memory_forget').execute({ scope: 'project', id }, approved)
  await assert.rejects(() => byName('memory_read').execute({ scope: 'project', id }, context), /not found/)

  await byName('memory_restore').execute({ scope: 'project', id }, approved)
  assert.match(await byName('memory_read').execute({ scope: 'project', id }, context), /npm run build/)
})

test('memory tools reject invalid scope and credential-shaped content', async () => {
  const { byName, context } = fixture()
  await assert.rejects(
    () => byName('memory_write').execute({ scope: 'global', title: 'x', body: 'y' }, context),
    /scope must/
  )
  await assert.rejects(
    () => byName('memory_write').execute({ scope: 'project', title: 'key', body: 'api_key = sk-abcdefgh12345678' }, context),
    /memorySecretRejected/
  )
})
