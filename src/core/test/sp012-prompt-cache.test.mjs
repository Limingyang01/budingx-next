// SP012 0.12.2 · prompt-cache math + tracker (PC-02, PC-08, PC-10).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  billedInputTokens,
  cacheHitRate,
  formatCacheHitPercent,
  usageCacheHitPercent,
  createCacheTracker,
  toolsFingerprint,
  hashKey
} from '../../tui/dist/core/prompt-cache.js'

test('billedInputTokens sums disjoint buckets and stays undefined when absent', () => {
  assert.equal(billedInputTokens(undefined), undefined)
  assert.equal(billedInputTokens({}), undefined)
  assert.equal(billedInputTokens({ inputTokens: 400, cacheReadTokens: 800 }), 1200)
  assert.equal(billedInputTokens({ inputTokens: 108, cacheReadTokens: 14813, cacheWriteTokens: 0 }), 14921)
  assert.equal(billedInputTokens({ outputTokens: 50 }), undefined)
})

test('cacheHitRate uses billed input denominator', () => {
  assert.equal(cacheHitRate({ inputTokens: 400, cacheReadTokens: 800 }), 800 / 1200)
  assert.equal(cacheHitRate({ inputTokens: 0, cacheReadTokens: 0 }), undefined)
  assert.equal(cacheHitRate(undefined), undefined)
})

test('formatCacheHitPercent never rounds a partial hit to 100', () => {
  assert.equal(formatCacheHitPercent(800, 1200), '66.67')
  assert.equal(formatCacheHitPercent(1200, 1200), '100')
  assert.equal(formatCacheHitPercent(0, 1200), '0.00')
  assert.equal(formatCacheHitPercent(100, 0), null)
  // 1199/1200 = 99.9166…% → two decimals 99.92, not 100
  assert.equal(formatCacheHitPercent(1199, 1200), '99.92')
  // A partial hit that would round to 100.00 at two decimals gains precision.
  const almost = formatCacheHitPercent(999999, 1000000)
  assert.ok(almost !== null && almost !== '100' && almost !== '100.00', almost)
  assert.ok(almost.startsWith('99.99'), almost)
})

test('usageCacheHitPercent returns null without cache data', () => {
  assert.equal(usageCacheHitPercent({ inputTokens: 100, outputTokens: 10 }), null)
  assert.equal(usageCacheHitPercent({ cacheReadTokens: 100 }), null)
  assert.equal(usageCacheHitPercent({ inputTokens: 100, cacheReadTokens: 0 }), '0.00')
  assert.equal(usageCacheHitPercent(undefined), null)
  assert.equal(usageCacheHitPercent({ inputTokens: 400, cacheReadTokens: 800 }), '66.67')
})

test('toolsFingerprint is order-sensitive and stable', () => {
  const a = [{ name: 'Read', description: 'd', parameters: { type: 'object' } }]
  const b = [{ name: 'Read', description: 'd', parameters: { type: 'object' } }]
  assert.equal(toolsFingerprint(a), toolsFingerprint(b))
  assert.notEqual(toolsFingerprint(a), toolsFingerprint([{ name: 'Read', description: 'changed' }]))
  assert.equal(hashKey('x'), hashKey('x'))
})

function fp(overrides = {}) {
  return { systemKey: 's', toolsKey: 't', model: 'm', effort: 'low', revision: 0, ...overrides }
}

test('tracker flags stale only when prefix unchanged and drop is large', () => {
  const tracker = createCacheTracker()
  tracker.observe(fp(), { inputTokens: 100, cacheReadTokens: 5000 })
  const obs = tracker.observe(fp(), { inputTokens: 4000, cacheReadTokens: 1000 })
  assert.equal(obs.reason, 'none')
  assert.equal(obs.stale, true)
})

test('tracker does not flag small drops or cold start', () => {
  const tracker = createCacheTracker()
  const first = tracker.observe(fp(), { inputTokens: 100, cacheReadTokens: 5000 })
  assert.equal(first.stale, false)
  const small = tracker.observe(fp(), { inputTokens: 100, cacheReadTokens: 4500 })
  assert.equal(small.stale, false)
})

test('tracker attributes prefix changes and does not call them stale', () => {
  const tracker = createCacheTracker()
  tracker.observe(fp(), { cacheReadTokens: 5000 })
  assert.equal(tracker.observe(fp({ model: 'm2' }), { cacheReadTokens: 0 }).reason, 'model')
  tracker.observe(fp(), { cacheReadTokens: 5000 })
  assert.equal(tracker.observe(fp({ toolsKey: 't2' }), { cacheReadTokens: 0 }).reason, 'tools')
  tracker.observe(fp(), { cacheReadTokens: 5000 })
  assert.equal(tracker.observe(fp({ systemKey: 's2' }), { cacheReadTokens: 0 }).reason, 'system')
  tracker.observe(fp(), { cacheReadTokens: 5000 })
  assert.equal(tracker.observe(fp({ effort: 'high' }), { cacheReadTokens: 0 }).reason, 'effort')
})

test('compaction revision resets baseline (PC-10)', () => {
  const tracker = createCacheTracker()
  tracker.observe(fp(), { cacheReadTokens: 5000 })
  const obs = tracker.observe(fp({ revision: 1 }), { cacheReadTokens: 0 })
  assert.equal(obs.reason, 'compacted')
  assert.equal(obs.stale, false)
  // After reset, the next unchanged-prefix reading establishes a new baseline.
  const next = tracker.observe(fp({ revision: 1 }), { cacheReadTokens: 3000 })
  assert.equal(next.stale, false)
})

test('explicit reset clears baseline', () => {
  const tracker = createCacheTracker()
  tracker.observe(fp(), { cacheReadTokens: 5000 })
  tracker.reset()
  const obs = tracker.observe(fp(), { cacheReadTokens: 0 })
  assert.equal(obs.reason, 'none')
  assert.equal(obs.stale, false)
})
