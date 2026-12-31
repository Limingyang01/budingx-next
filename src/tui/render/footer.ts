// SP012 0.12.2 · footer cache-hit fragment (PC-03). Pure helper; the TUI
// renders it in the bottom meta row and refreshes on every usage event.
import stringWidth from 'string-width'
import type { Usage } from '../../core/events.js'
import { usageCacheHitPercent } from '../../core/prompt-cache.js'
import { truncateByWidth } from './cards.js'

/**
 * `缓存命中 xx.xx%` for the most recent request, or undefined when the
 * endpoint reported no cache fields (never show a misleading 0.00%).
 */
export function cacheHitLabel(usage: Usage | undefined, zh: boolean): string | undefined {
  const percent = usageCacheHitPercent(usage)
  if (percent === null) return undefined
  return zh ? `单次缓存命中 ${percent}%` : `Cache hit ${percent}% (last)`
}

export function footerMeta(input: {
  columns: number
  model: string
  effort?: string
  cache?: string
  context?: string
}) {
  const { columns, effort, cache, context } = input
  const model = input.model.trim()
  const modelWidth = stringWidth(model)
  const fullEffort = effort && effort + ' · /effort'
  const separator = ' · '
  const variants = [
    [fullEffort, cache, context],
    [fullEffort, undefined, context],
    [fullEffort],
    [effort]
  ]
  for (const [level, hit, usage] of variants) {
    const suffix = [level, hit, usage].filter(Boolean).join(separator)
    const available = columns - stringWidth(suffix) - (model && suffix ? stringWidth(separator) : 0)
    if (available < Math.min(modelWidth, level === effort ? 3 : 8)) continue
    const name = truncateByWidth(model, available)
    const text = [name, level, hit].filter(Boolean).join(separator)
    return { text: text && usage ? text + separator : text, context: usage }
  }
  return { text: columns > 0 ? truncateByWidth(model || effort || '', columns) : '' }
}
