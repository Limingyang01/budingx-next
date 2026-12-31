import { estimateText } from '../core/context-budget.js'
import { active } from './memory-format.js'
import type { MemoryFilters, MemoryMatch } from './project-memory.js'
import { readTopic, type StoredNote } from './memory-files.js'

// Expand common domain vocabulary locally, preserving literal matches and IDs.
const aliases = [
  ['回复', '答复', '回答', 'reply', 'response'],
  ['语言', '语种', 'language'],
  ['构建', '编译', 'build', 'compile'],
  ['测试', '验证', 'test', 'verify'],
  ['文档', '说明书', 'documentation', 'docs'],
  ['仓库', '代码库', 'repository', 'repo'],
  ['偏好', '习惯', 'preference'],
  ['配置', '设置', 'config', 'settings'],
  ['回退', '回滚', 'rollback'],
  ['分支', 'branch'],
  ['部署', 'deploy', 'deployment', 'deployed', 'deploying', 'rollout'],
  ['认证', '鉴权', 'authentication', 'auth'],
  ['流水线', 'ci/cd', 'ci', 'pipeline'],
  ['选择', 'choose', 'chosen', 'chose', 'choice'],
  ['评估', 'evaluate', 'evaluated', 'considered'],
  ['发布', 'release'],
  ['数据库', 'database', 'db'],
  ['迁移', 'migration'],
  ['金额', '钱', '货币', 'amount', 'currency'],
  ['计费', 'billing'],
  ['代码', 'code'],
  ['审查', '评审', 'review', 'reviews'],
  ['建议', '意见', 'suggestion', 'suggestions', 'feedback'],
  ['事故', '故障', 'incident'],
  ['汇报', '通报', 'report', 'reports', '报表'],
  ['客户', 'customer', 'customers'],
  ['欧洲', '欧盟', 'european', 'europe', 'eu'],
  ['备份', 'backup', 'backups'],
  ['导出', 'export', 'exported'],
  ['桌面', '电脑', 'desktop'],
  ['登录', 'login', 'sign-in'],
  ['回调', 'callback', 'webhook'],
  ['错误', '报错', 'error', 'errors'],
  ['文件', 'file', 'files'],
  ['证书', 'certificate', 'certificates'],
  ['签名', 'signing', 'signature'],
  ['权限', 'permission', 'permissions']
]
const equivalents = new Map(aliases.flatMap(group => group.map(word => [word, group] as const)))
const stop = new Set((
  'the a an is was are i how when can we it what where for do does to on in at of which my you and or from this that if ' +
  'am were s did our their why was have had with using use currently recently today yesterday ' +
  '现在 可以 什么时候 如何 怎么 怎么办 哪些 什么 为什么 我们 时候 需要 希望 是否 有没有 几个 还是 已经 支持 之前 到底 多少 直接'
).split(' '))
const segmenter = new Intl.Segmenter('zh', { granularity: 'word' })
const chineseWords = [...equivalents.keys()].filter(term => /\p{Script=Han}/u.test(term)).sort((a, b) => b.length - a.length)
const splitConcepts = new RegExp('(' + chineseWords.join('|') + ')', 'gu')

/** Preserve technical identifiers, split CJK sentences and recover adjacent
 * single-character words which ICU often emits for software terminology. */
export function memoryTerms(query: string) {
  const input = query.slice(0, 1024).toLowerCase().trim()
  const words = new Set<string>()
  for (const [token] of input.matchAll(/\p{Script=Han}+|(?:(?!\p{Script=Han})[\p{L}\p{N}_./-])+/gu)) {
    if (!/\p{Script=Han}/u.test(token)) {
      const word = token.replace(/^\.+|\.+$/g, '')
      if (word && !stop.has(word)) words.add(word)
      continue
    }
    for (const phrase of token.split(splitConcepts)) {
      if (!phrase) continue
      if (equivalents.has(phrase)) {
        words.add(phrase)
        continue
      }
      let previous = ''
      for (const { segment } of segmenter.segment(phrase)) {
        if (segment.length > 1 && !stop.has(segment)) words.add(segment)
        if (previous && segment.length === 1 && !stop.has(previous + segment)) words.add(previous + segment)
        previous = segment.length === 1 && !'的了么吗你我他是要能有也还就和与在后前到时及吗找去个'.includes(segment) ? segment : ''
      }
    }
  }
  if (!words.size && input) words.add(input)
  return [...words].slice(0, 24)
}

function alternatives(term: string) {
  return equivalents.get(term) ?? [term]
}

function hasWord(text: string, term: string) {
  if (!text.includes(term)) return false
  if (!/^[a-z]{1,3}$/.test(term)) return true
  return new RegExp('\\b' + term + 's?\\b').test(text)
}

function snippet(body: string, terms: string[]): string {
  const text = body.toLowerCase()
  const hits = terms.map(term => text.indexOf(term)).filter(index => index >= 0)
  let start = hits.length ? Math.max(0, Math.min(...hits) - 80) : 0
  if (/[\uDC00-\uDFFF]/.test(body.charAt(start))) start--
  return Array.from(body.slice(start, start + 768)).slice(0, 384).join('')
}

export function searchNotes(
  file: string, notes: StoredNote[], now: string, query: string, limit: number, filters: MemoryFilters
): MemoryMatch[] {
  const terms = memoryTerms(query)
  const tags = filters.tags?.map(tag => tag.toLowerCase()) ?? []
  const since = filters.since ? Date.parse(filters.since) : -Infinity
  const until = filters.until ? Date.parse(filters.until) : Infinity
  if ((!terms.length && !tags.length && !filters.since && !filters.until) ||
      !Number.isFinite(limit) || limit < 1 || Number.isNaN(since) || Number.isNaN(until)) return []
  const matches: (MemoryMatch & { score: number; covered: number })[] = []
  const expanded = [...new Set(terms.flatMap(alternatives))]
  const sentence = terms.length >= 4 || /[?？]/u.test(query)
  const focus = /(?:支持哪些|支持什么|有哪些|which kinds of|what types of)(.+)/iu.exec(query)
  const focusTerms = focus ? memoryTerms(focus[1]) : []
  const deadline = performance.now() + 500
  for (const note of notes) {
    if (performance.now() > deadline) {
      filters.onTimeout?.()
      break
    }
    const { entry, words } = note
    if (!active(entry, now)) continue
    const time = Date.parse(entry.updatedAt ?? entry.createdAt)
    const labels = entry.tags?.map(tag => tag.toLowerCase()) ?? []
    if (time < since || time > until || !tags.every(tag => labels.includes(tag))) continue
    const title = entry.title.toLowerCase()
    const references = entry.references?.join(' ').toLowerCase() ?? ''
    const header = [title, references, ...labels].join('\n')
    if (expanded.length && words && expanded.every(term => /^[\p{L}\p{N}_]+$/u.test(term) &&
        !header.includes(term) && !words.some(word => word.includes(term)))) continue
    const { body } = readTopic(file, note)
    const normalized = body.toLowerCase()
    const raw = header + '\n' + normalized
    const hits = terms.filter(term => alternatives(term).some(word => hasWord(raw, word)))
    const covered = hits.length
    if (terms.length && !covered) continue
    if (focusTerms.length && !focusTerms.some(term => hits.includes(term))) continue
    const titleHits = hits.filter(term => hasWord(title, term)).length
    const tagHits = hits.filter(term => labels.includes(term)).length
    const referenceHits = hits.filter(term => hasWord(references, term)).length
    const bodyHits = hits.filter(term => hasWord(normalized, term)).length
    const literal = hits.filter(term => hasWord(raw, term)).length
    const score = covered * 4 + titleHits * 2 + tagHits * 2 + referenceHits + bodyHits + literal
    const matchReasons = []
    if (titleHits) matchReasons.push('title')
    if (tagHits || tags.length) matchReasons.push('tags')
    if (referenceHits) matchReasons.push('references')
    if (bodyHits) matchReasons.push('body')
    if (covered > literal) matchReasons.push('alias')
    if (filters.since || filters.until) matchReasons.push('time')
    matches.push({ ...entry, body: snippet(body, expanded), score, covered, matchReasons })
  }
  matches.sort((a, b) => b.score - a.score ||
    Number(b.author === 'user') - Number(a.author === 'user') ||
    Date.parse(b.updatedAt ?? b.createdAt) - Date.parse(a.updatedAt ?? a.createdAt) ||
    a.id.localeCompare(b.id))
  const results: MemoryMatch[] = []
  let tokens = 2048
  let bytes = 8192
  const titles = new Set<string>()
  const repeats: MemoryMatch[] = []
  const best = Math.max(0, ...matches.map(match => match.covered))
  const minimum = best === terms.length ? best : sentence ? Math.max(2, Math.ceil(best * 0.6)) : 1
  const unique = matches.filter(match => {
    if (match.covered < minimum) return false
    const title = match.title.toLowerCase()
    if (titles.has(title)) {
      repeats.push(match)
      return false
    }
    titles.add(title)
    return true
  })
  for (const match of [...unique, ...repeats]) {
    const text = JSON.stringify(match)
    const cost = estimateText(text) + 2
    const size = Buffer.byteLength(text) + 2
    if (cost > tokens || size > bytes) continue
    results.push(match)
    tokens -= cost
    bytes -= size
    if (results.length >= Math.min(20, Math.floor(limit))) break
  }
  return results
}
