import type { TeamLimits } from '../team/types.js'

export function formatTeamBudget(
  limits: Pick<TeamLimits, 'tokenBudget' | 'tokenBudgetMode'>,
  language: 'zh' | 'en'
): string {
  if (limits.tokenBudget !== undefined) return String(limits.tokenBudget)
  if (limits.tokenBudgetMode === 'unlimited') return language === 'zh' ? '无上限（已选择）' : 'Unlimited (explicit)'
  return language === 'zh' ? '默认（无上限）' : 'Default (unlimited)'
}
