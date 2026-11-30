/** Compact human-facing token counts. Usage records keep the original integer. */
export function formatTokens(count: number): string {
  if (!Number.isFinite(count) || count <= 0) return '0'
  const value = Math.round(count)
  if (value < 1000) return String(value)
  const millions = value >= 999_950
  const scaled = value / (millions ? 1_000_000 : 1000)
  return scaled.toFixed(1).replace(/\.0$/, '') + (millions ? 'M' : 'K')
}
