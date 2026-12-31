import assert from 'node:assert/strict'
import { test } from 'node:test'
import { runCommand } from '../dist/tui/commands.js'

test('AC21 invalid legacy memory commands must not write notes', async () => {
  const written = []
  const context = {
    memory: {
      read: () => ({ entries: [] }),
      write: (scope, title, text) => {
        written.push({ scope, title, text })
        return { ok: true }
      }
    }
  }
  const outcome = await runCommand('/memory project add 没有冒号的标题', context)
  assert.match(outcome.error, /Unknown command/)
  assert.equal(written.length, 0)
})
