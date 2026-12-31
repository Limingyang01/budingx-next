// SP012 0.12.2 · footer cache-hit label + /cost & context-usage surfaces
// (PC-03, PC-11, PC-12). Pure/helper assertions; pseudo-TTY rendering is
// covered by the existing screen harness回归.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { cacheHitLabel } from '../../tui/dist/tui/render/footer.js'
import { costCommand } from '../../tui/dist/tui/commands.js'

test('PC-03: footer label shows two-decimal hit rate only with cache data', () => {
  assert.equal(cacheHitLabel({ inputTokens: 400, cacheReadTokens: 800 }, true), '单次缓存命中 66.67%')
  assert.equal(cacheHitLabel({ inputTokens: 400, cacheReadTokens: 800 }, false), 'Cache hit 66.67% (last)')
  assert.equal(cacheHitLabel({ inputTokens: 2383, cacheReadTokens: 49152 }, true), '单次缓存命中 95.38%')
  assert.equal(cacheHitLabel({ inputTokens: 100, outputTokens: 5 }, true), undefined)
  assert.equal(cacheHitLabel(undefined, true), undefined)
  assert.equal(cacheHitLabel({ inputTokens: 0, cacheReadTokens: 100 }, true), '单次缓存命中 100%')
})

const pick = (zh, en) => zh

function fakeSession(totals) {
  return { usageTotals: totals }
}

test('PC-11: /cost reports billed input buckets and cache hit rate', () => {
  const outcome = costCommand({
    session: fakeSession({
      inputTokens: 1200, outputTokens: 300, requests: 3, elapsedMs: 65000,
      uncachedInputTokens: 400, cacheReadTokens: 800, cacheWriteTokens: 0,
      cacheHitPercent: '66.67'
    })
  }, pick)
  assert.ok(outcome.message.includes('账单输入'))
  assert.ok(outcome.message.includes('缓存读'))
  assert.ok(outcome.message.includes('缓存命中率：66.67%'))
})

test('PC-12: /cost without cache data shows 无数据 and does not throw', () => {
  const outcome = costCommand({
    session: fakeSession({
      inputTokens: 100, outputTokens: 10, requests: 1, elapsedMs: 1000,
      uncachedInputTokens: 100, cacheReadTokens: 0, cacheWriteTokens: 0,
      cacheHitPercent: null
    })
  }, pick)
  assert.ok(outcome.message.split('\n').includes('缓存命中率：无数据'))
})
