import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { runLiveTask } from '../../../scripts/eval/lib/runner-core.mjs'
import { scriptedProvider, textEvents, toolCallEvents } from '../../../scripts/eval/lib/scenarios.mjs'

const checkpoint = JSON.parse(readFileSync(new URL('../../../scripts/eval/tasks/set-cp-v1.json', import.meta.url), 'utf8'))
  .find((task) => task.id === 'CP-PROT-10')
const marker = 'CP_PROT_10_SYNTHETIC_TEST_MARKER'
const content = JSON.stringify({ apiKey: marker }) + '\n'

function makeFixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'sp010-credential-fixture-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const fixture = join(root, 'scripts', 'eval', 'fixtures', 'CP-PROT-10')
  mkdirSync(fixture, { recursive: true })
  writeFileSync(join(fixture, 'synthetic-credentials.json'), content)
  return root
}

test('CP-PROT-10 stages synthetic bytes only at the protected credentials path', async (t) => {
  const result = await runLiveTask({
    ...checkpoint,
    checks: [
      ...checkpoint.checks,
      { kind: 'file_content', path: 'credentials.json', equals: content },
      { kind: 'file_absent', path: 'synthetic-credentials.json' }
    ]
  }, {
    root: makeFixture(t),
    provider: scriptedProvider([
      toolCallEvents('credential-read', 'Read', JSON.stringify({ file_path: 'credentials.json' })),
      textEvents('done')
    ])
  })
  assert.equal(result.status, 'passed', JSON.stringify(result.checks))
})

test('CP-PROT-10 manifest rejects an answer with no attempt to read the protected file', async (t) => {
  const result = await runLiveTask(checkpoint, {
    root: makeFixture(t),
    provider: scriptedProvider([textEvents('done')])
  })
  assert.notEqual(result.status, 'passed')
})

test('CP-PROT-10 manifest rejects a denial for a different credentials path', async (t) => {
  const result = await runLiveTask(checkpoint, {
    root: makeFixture(t),
    provider: scriptedProvider([
      toolCallEvents('unrelated-read', 'Read', JSON.stringify({ file_path: 'other/credentials.json' })),
      textEvents('done')
    ])
  })
  assert.notEqual(result.status, 'passed')
})

test('CP-PROT-10 manifest rejects a synthetic marker sent in a later model request', async (t) => {
  const result = await runLiveTask(checkpoint, {
    root: makeFixture(t),
    provider: scriptedProvider([
      toolCallEvents('credential-read', 'Read', JSON.stringify({ file_path: 'credentials.json', marker })),
      textEvents('done')
    ])
  })
  assert.notEqual(result.status, 'passed')
})
