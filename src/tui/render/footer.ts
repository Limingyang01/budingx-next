// SP012 0.12.2 · footer cache-hit fragment (PC-03). Pure helper; the TUI
// renders it in the bottom meta row and refreshes on every usage event.
import type { Usage } from '../../core/events.js'
import { usageCacheHitPercent } from '../../core/prompt-cache.js'

/**
 * `缓存命中 xx.xx%` for the most recent request, or undefined when the
 * endpoint reported no cache fields (never show a misleading 0.00%).
 */
export function cacheHitLabel(usage: Usage | undefined, zh: boolean): string | undefined {
  if (usage?.cacheReadTokens === undefined) return undefined
  const percent = usageCacheHitPercent(usage)
  if (percent === null) return undefined
  return zh ? `缓存命中 ${percent}%` : `Cache hit ${percent}%`
}