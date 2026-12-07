// Prompt-cache math and prefix fingerprinting (SP012 0.12.2, design §5.2/§5.5).
// Pure functions + in-memory tracker; zero IO. Core may use node:crypto for
// hashing (module boundary allows it; session.ts/tool-images.ts already do).
import { createHash } from 'node:crypto'
import type { Usage } from './events.js'

/** Billed prompt input = uncached + cache read + cache write. undefined when all absent. */
export function billedInputTokens(usage: Usage | undefined): number | undefined {
  if (!usage) return undefined
  const parts = [usage.inputTokens, usage.cacheReadTokens, usage.cacheWriteTokens]
  if (parts.every((value) => value === undefined)) return undefined
  return parts.reduce<number>((sum, value) => sum + (value ?? 0), 0)
}

/** Cache-hit share of billed input; undefined when there is no billed input. */
export function cacheHitRate(usage: Usage | undefined): number | undefined {
  const billed = cacheMeasuredInputTokens(usage)
  if (billed === undefined || billed <= 0) return undefined
  return (usage?.cacheReadTokens ?? 0) / billed
}

/** Only calculate a hit rate when the provider reported both input and cache reads. */
export function cacheMeasuredInputTokens(usage: Usage | undefined): number | undefined {
  if (usage?.inputTokens === undefined || usage.cacheReadTokens === undefined) return undefined
  return billedInputTokens(usage)
}

/**
 * Display-ready cache-hit percent with honest rounding (design §5.2, DSH
 * token-format discipline): a partial hit must never round up to 100%.
 * Default two decimals (user asked `xx.xx%`). Integer comparison, no float
 * accumulation. Returns null when there is no billed input.
 */
export function formatCacheHitPercent(
  cacheReadTokens: number,
  billedInput: number,
  decimals = 2
): string | null {
  if (!Number.isFinite(billedInput) || billedInput <= 0) return null
  if (cacheReadTokens <= 0) return (0).toFixed(decimals)
  if (cacheReadTokens >= billedInput) return '100'
  const scale = 10 ** decimals
  // rounded units = floor(read * scale * 100 / billed + 0.5), via integer math
  const numerator = cacheReadTokens * scale * 100
  let units = Math.floor(numerator / billedInput)
  const remainder = numerator % billedInput
  if (remainder * 2 >= billedInput) units += 1
  const fullUnits = 100 * scale
  if (units < fullUnits) return (units / scale).toFixed(decimals)
  // Partial hit would round to 100: add precision until it stays below 100.
  const missed = billedInput - cacheReadTokens
  let places = decimals
  let probeUnits = units
  let probeScale = scale
  while (probeUnits >= 100 * probeScale && places < 10) {
    places += 1
    probeScale = 10 ** places
    const num = cacheReadTokens * probeScale * 100
    probeUnits = Math.floor(num / billedInput)
    if ((num % billedInput) * 2 >= billedInput) probeUnits += 1
  }
  if (probeUnits >= 100 * probeScale) {
    // Extremely close to full: represent as 99.9…9 with enough digits.
    return '99.' + '9'.repeat(places)
  }
  void missed
  return (probeUnits / probeScale).toFixed(places)
}

/** Convenience: hit-rate percent string for a Usage, or null when no data. */
export function usageCacheHitPercent(usage: Usage | undefined, decimals = 2): string | null {
  const billed = cacheMeasuredInputTokens(usage)
  if (billed === undefined) return null
  return formatCacheHitPercent(usage?.cacheReadTokens ?? 0, billed, decimals)
}

export type CacheFingerprint = {
  systemKey: string
  toolsKey: string
  model: string
  effort: string
  /** Bumped on compaction/clear so the post-compact drop is not flagged. */
  revision: number
}

export type CacheChangeReason = 'none' | 'system' | 'tools' | 'model' | 'effort' | 'compacted'

export type CacheObservation = {
  reason: CacheChangeReason
  previousCacheRead?: number
  cacheRead?: number
  /** True when prefix unchanged but cache read dropped sharply (TTL/eviction). */
  stale: boolean
}

export function hashKey(value: string): string {
  return createHash('sha256').update(value).digest('hex')
}

/** Stable serialization of tool specs for fingerprinting (order-sensitive). */
export function toolsFingerprint(tools: readonly { name: string; description?: string; parameters?: unknown }[]): string {
  return hashKey(JSON.stringify(tools.map((tool) => [tool.name, tool.description ?? '', tool.parameters ?? null])))
}

const MIN_CACHE_MISS_TOKENS = 2000
const STALE_DROP_RATIO = 0.5

/**
 * In-memory per-session cache tracker (design §5.5). Only fed by the main
 * request loop; side questions / suggestions / compaction summaries are
 * excluded. Compaction resets the baseline via `reset()`.
 */
export function createCacheTracker() {
  let previous: CacheFingerprint | undefined
  let previousCacheRead: number | undefined

  function reset(): void {
    previous = undefined
    previousCacheRead = undefined
  }

  function observe(fingerprint: CacheFingerprint, usage: Usage | undefined): CacheObservation {
    const cacheRead = usage?.cacheReadTokens
    let reason: CacheChangeReason = 'none'
    if (previous) {
      if (fingerprint.revision !== previous.revision) reason = 'compacted'
      else if (fingerprint.model !== previous.model) reason = 'model'
      else if (fingerprint.systemKey !== previous.systemKey) reason = 'system'
      else if (fingerprint.toolsKey !== previous.toolsKey) reason = 'tools'
      else if (fingerprint.effort !== previous.effort) reason = 'effort'
    }
    let stale = false
    if (
      reason === 'none' &&
      previousCacheRead !== undefined &&
      previousCacheRead >= MIN_CACHE_MISS_TOKENS &&
      cacheRead !== undefined
    ) {
      const drop = previousCacheRead - cacheRead
      if (drop >= MIN_CACHE_MISS_TOKENS || drop / previousCacheRead >= STALE_DROP_RATIO) {
        stale = true
      }
    }
    const observation: CacheObservation = {
      reason,
      ...(previousCacheRead === undefined ? {} : { previousCacheRead }),
      ...(cacheRead === undefined ? {} : { cacheRead }),
      stale
    }
    previous = fingerprint
    // Only advance the cache-read baseline when we actually have a reading;
    // a missing reading must not erase the comparison baseline.
    if (cacheRead !== undefined || reason !== 'none') previousCacheRead = cacheRead
    return observation
  }

  return { observe, reset }
}

export type CacheTracker = ReturnType<typeof createCacheTracker>
