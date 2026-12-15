import assert from 'node:assert/strict'
import { rmSync } from 'node:fs'
import { test } from 'node:test'
import { reduceFrame } from '../dist/tui/render/reducer.js'
import { initialFrame } from '../dist/tui/render/types.js'
import { mountTty } from './helpers/mount-tty.mjs'

test('cache prefix diagnostics do not accumulate in visible notices or displace warnings', () => {
  let frame = reduceFrame(initialFrame(), {
    type: 'notice', level: 'warning', code: 'cache_stale', text: 'cache reading dropped'
  })
  for (let i = 0; i < 7; i++) {
    frame = reduceFrame(frame, {
      type: 'notice', level: 'info', code: 'cache_prefix_changed',
      text: '缓存前缀变更（tools），可能降低本次请求的命中率。'
    })
  }
  assert.deepEqual(frame.notices, [
    { level: 'warning', code: 'cache_stale', text: 'cache reading dropped' }
  ])
})

test('Ink hides tool-prefix changes while preserving cache diagnostics and hit-rate display', async (t) => {
  let includeTool = false
  let requests = 0
  const ui = await mountTty(t, {
    strategy: 'ascii',
    config: { model: 'fixture' },
    tools: [{
      name: 'Read', summary: 'Read a fixture',
      availableForRequest: () => includeTool,
      capability: () => 'read', describe: () => 'Read a fixture', execute: async () => 'fixture'
    }],
    provider: {
      async *stream() {
        requests++
        yield { type: 'text_delta', text: requests === 1 ? 'first answer' : 'second answer' }
        yield {
          type: 'message_completed', finishReason: 'stop',
          usage: { inputTokens: requests === 1 ? 100 : 200, cacheReadTokens: requests === 1 ? 900 : 800 }
        }
      }
    }
  })
  t.after(() => rmSync(ui.root, { recursive: true, force: true }))
  const diagnostics = []
  const unsubscribe = ui.session.on((event) => {
    if (event.type === 'notice' && event.code === 'cache_prefix_changed') diagnostics.push(event)
  })
  t.after(unsubscribe)
  await ui.send('first\r')
  await ui.waitFor((frame) => /缓存命中 90\.00%|Cache hit 90\.00%/.test(frame))
  includeTool = true
  await ui.send('second\r')
  await ui.waitFor((frame) => frame.includes('second answer') && /缓存命中 80\.00%|Cache hit 80\.00%/.test(frame))
  assert.equal(diagnostics.length, 1, 'the Core diagnostic event remains available')
  assert.match(diagnostics[0].text, /tools/)
  assert.equal(ui.session.usageTotals.cacheHitPercent, '85.00')
  assert.ok(ui.frames().every((frame) => !frame.includes('缓存前缀变更')), 'no terminal frame contains the diagnostic notice')
})

for (const fullScreen of [false, true]) {
  test(`Ink keeps the space above the editor free of passive notices (fullScreen=${fullScreen})`, async t => {
    const ui = await mountTty(t, {
      fullScreen, strategy: 'ascii', config: { model: 'fixture' },
      provider: { async *stream() {
        yield { type: 'text_delta', text: 'answer-complete' }
        yield { type: 'message_completed', finishReason: 'stop' }
      } }
    })
    t.after(() => rmSync(ui.root, { recursive: true, force: true }))
    await ui.send('hello\r')
    await ui.waitFor(frame => frame.includes('answer-complete'))
    for (const level of ['info', 'warning', 'warning', 'warning', 'error']) {
      ui.session.emit({ type: 'notice', level, code: 'fixture', text: 'passive-notice-' + level })
    }
    await ui.send('next-draft')
    await ui.waitFor(frame => frame.includes('next-draft'))
    assert.ok(ui.frames().every(frame => !frame.includes('passive-notice-')))
  })
}
