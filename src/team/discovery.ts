import { hostname } from 'node:os'
import { isProcessAlive } from './lock.js'
import type { TeamStore } from './store.js'
import type { TeamRecord } from './types.js'

type Availability = 'current' | 'available' | 'busy' | 'closed' | 'foreign_host' | 'budget_exhausted'

function availability(
  team: TeamRecord,
  session: string,
  released: (team: TeamRecord) => boolean
): Availability {
  if (team.status === 'closed') return 'closed'
  if (team.host.hostId !== hostname()) return 'foreign_host'
  if (
    team.status === 'paused' &&
    team.limits.tokenBudget !== undefined &&
    team.usage.tokens >= team.limits.tokenBudget
  ) {
    return 'budget_exhausted'
  }
  if (team.host.pid === process.pid && team.lead.sessionId === session) return 'current'
  if (isProcessAlive(team.host.pid) && !released(team)) return 'busy'
  return 'available'
}

const stopwords = new Set([
  'team',
  'teams',
  'worker',
  'workers',
  'reviewer',
  'reviewers',
  'lead',
  'the',
  'and',
  'for',
  '团队',
  '小组',
  '工作',
  '一个',
  '使用',
  '负责', '已有', '找到', '今天', '请用', 'existing', 'please', 'use'
])
const segmenter = new Intl.Segmenter('zh', { granularity: 'word' })
const normalize = (value: string) => value.normalize('NFKC').toLowerCase().trim()
function words(value: string): Set<string> {
  const result = new Set<string>()
  for (const word of segmenter.segment(normalize(value))) {
    if (word.isWordLike && word.segment.length > 1 && !stopwords.has(word.segment)) result.add(word.segment)
  }
  return result
}

/** Exact identities and task/member evidence are ranked separately. */
export function discoverTeams(
  store: TeamStore,
  session: string,
  query: string,
  purpose: string,
  released: (team: TeamRecord) => boolean
) {
  const target = normalize(query)
  const keywords = words(query + ' ' + purpose)
  const rows = store.listTeams().map((team) => {
    const tasks = store
      .listTasks(team.id)
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .slice(0, 3)
    const members = team.members
      .filter((m) => m.role !== 'lead')
      .slice(0, 6)
      .map((m) => ({ name: m.name, role: m.role }))
    const recentTasks = tasks.map((task) => ({ subject: task.subject.slice(0, 120), status: task.status }))
    const terms = words(
      [
        team.name,
        team.slug.replace(/[_-]/g, ' '),
        ...members.map((m) => m.name),
        ...tasks.map((task) => task.subject + ' ' + task.description.slice(0, 180))
      ].join(' ')
    )
    const exact = !!target && [team.id, team.slug, team.name].some((field) => normalize(field) === target)
    const score = [...keywords].filter((word) => terms.has(word)).length
    return {
      id: team.id,
      name: team.name,
      slug: team.slug,
      status: team.status,
      workspaceRoot: team.host.workspaceRoot,
      availability: availability(team, session, released),
      members,
      recentTasks,
      exact,
      strongPurpose: score >= 2 && score * 3 >= keywords.size * 2,
      score
    }
  })
  return rows.sort(
    (a, b) => Number(b.exact) - Number(a.exact) || b.score - a.score || a.name.localeCompare(b.name)
  )
}

export type TeamCandidate = ReturnType<typeof discoverTeams>[number]

export function uniquePurposeMatch(available: TeamCandidate[]): TeamCandidate | undefined {
  const [first, second] = available
  // Require two pieces of matching evidence and a clear lead over the runner-up.
  return first?.strongPurpose && first.score - (second?.score ?? 0) >= 2 ? first : undefined
}
