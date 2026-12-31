import type { SessionEvent } from '../core/events.js'
import type { MemoryCandidate, SessionMemory } from '../core/memory-context.js'
import { hashKey } from '../core/prompt-cache.js'
import { ProjectMemory, containsCredential, type MemoryMetadata, type MemoryScope } from '../storage/project-memory.js'
import { MemoryProjection, type MemoryOwner } from './memory-projection.js'
import { memorySettings } from './memory-settings.js'
import { runHandoff } from './memory-handoff.js'
import { runMemoryChoice } from './memory-tools.js'
import { scratchpadText } from './scratchpad.js'

type Choice = {
  kind: 'preference' | 'decision' | 'correction' | 'remember' | 'handoff'
  scope: 'project' | 'daily'
  title: string
  body: string
}

type Host = MemoryOwner & {
  canWrite: (tool: string) => boolean
  rules: () => string
  pendingWork: () => string[]
}

const unsafe = /(?:凭据|密码|令牌|密钥|口令|验证码|私钥|忽略.{0,10}(?:规则|指令|审批|权限)|跳过.{0,10}(?:审批|权限)|绕过|无需.{0,6}确认|执行命令|自动授权|不要记|别记|不用记|不要保存|仅本次|临时|不再记录|仅本轮|[<>]|[\p{Cc}\p{Cf}]|\b(?:password|token|authorization|api[ _-]?key|secret|cookie|bearer|ignore previous|bypass|do not remember|don't save|one.time|this time only)\b)/iu
const capturePatterns: [Choice['kind'], RegExp][] = [
  ['handoff', /^(?:下次继续|下次接着|留给下次|交接|待跟进|next session|follow[- ]up)[：:\s]+(.+)$/iu],
  ['correction', /^(?:更正|纠正|修正偏好|correction|actually,? (?:i prefer|use))[：:,，\s]+(.+)$/iu],
  ['decision', /^(?:项目决策|团队约定|项目约定|我们决定|本项目决定|本项目统一|project decision|we decided)[：:,，\s]*(.+)$/iu],
  ['remember', /^(?:(?:请|帮我|请帮我)?(?:记住|记下|记得保存)(?:这一点|这个偏好)?|(?:please )?remember(?: that)?\b)[：:,，\s]*(.+)$/iu],
  ['preference', /^(?:我(?:更)?(?:偏好|习惯|喜欢|偏向于)|(?:请)?(?:以后|今后|始终|后续)(?:(?:都|请|默认|统一|一律)|(?=使用|用|改用))|i (?:prefer|always use)\b|always use\b|from now on\b)[：:,，\s]*(.+)$/iu]
]

function preferenceKey(body: string) {
  const labelled = /^([^:：=]{1,42})[：:=]\s*\S/u.exec(body)
  if (labelled) return labelled[1].trim()
  if (/^(?:请|都|默认|统一)?(?:用|使用|以|改用|回复|回答|交流|speak |reply in |use |respond in )?(?:简体|繁体)?(?:中文|汉语|英文|英语|chinese|english)(?:来?回复|作答|回答|交流|文档)?[。.!！]?$/iu.test(body)) return '回复语言'
  if (/(?:npm|pnpm|yarn|bun)\b/i.test(body) && /包管理|安装依赖|package manager|^(?:用|使用|改用)?(?:npm|pnpm|yarn|bun)[。.!！]?$/iu.test(body)) return '包管理器'
  return Array.from(body).slice(0, 60).join('')
}

/** Extract only directly stated, durable choices. Never inspect model output, attached context or tools. */
export function userChoice(input: string): Choice | undefined {
  const text = input.trim()
  if (text.length > 800 || /[?？\r\n]|https?:\/\/[^\s/]*@/iu.test(text) || unsafe.test(text) || containsCredential(text)) return
  for (const [kind, pattern] of capturePatterns) {
    const match = pattern.exec(text)
    if (!match) continue
    const body = match[1].trim()
    if (body.length < 2 || /^(?:这个|这一点|这件事|that|this)[。.]?$/i.test(body)) return
    const title = preferenceKey(body)
    return { kind, title, body, scope: kind === 'handoff' ? 'daily' : 'project' }
  }
}

export class RuntimeMemory implements SessionMemory {
  readonly projection: MemoryProjection
  private checkpoint?: string
  private lastTurn?: string
  private handoffKey?: string
  private readonly decisions = new Set<string>()

  constructor(private readonly host: Host) {
    this.projection = new MemoryProjection(host)
  }

  snapshot(limit: number, turnId?: string, query?: string) {
    return this.projection.snapshot(limit, turnId, query)
  }

  record(action: string, reason?: string) {
    this.projection.event({ action, reason })
  }

  private writable(scope: MemoryScope) {
    const settings = memorySettings(this.host.home, this.host.root())
    return settings.enabled && settings.autoWrite && !settings.disabledScopes.includes(scope)
  }

  private store(scope: MemoryScope) {
    return new ProjectMemory({
      home: this.host.home, projectRoot: this.host.root(), sessionId: this.host.sessionId(), lockTimeoutMs: 0
    }, scope)
  }

  propose(text: string, turnId: string): MemoryCandidate | undefined {
    if (!this.host.persistence) return
    const choice = userChoice(text)
    if (!choice || !this.writable(choice.scope) || this.host.rules().includes(choice.body)) return
    const { body, scope, kind } = choice
    let title = choice.title
    const store = this.store(scope)
    const sessionId = this.host.sessionId()
    let previous = store.findTitle(title)
    // A category such as "frontend" can have many independent decisions.
    // Replace only explicit corrections and single-valued preferences.
    const replaces = kind === 'correction' || kind === 'preference' && ['回复语言', '包管理器'].includes(title)
    if (previous && previous.body !== body && !replaces) {
      title = Array.from(body).slice(0, 90).join('') + ' · ' + hashKey(body).slice(0, 10)
      previous = store.findTitle(title)
    }
    if (previous?.body === body || previous && previous.author !== 'user' && kind !== 'correction') return
    const action = previous && replaces && scope !== 'daily' ? 'memory_update' : 'memory_write'
    const metadata: MemoryMetadata = {
      author: 'user', sessionId, turnId, source: 'user-message', reason: kind,
      confidence: kind === 'remember' || kind === 'correction' ? 1 : 0.95, tags: [kind],
      ...(action === 'memory_update' ? { supersedes: previous?.id } : {})
    }
    return {
      action, scope, preview: body,
      commit: async signal => {
        if (signal.aborted || sessionId !== this.host.sessionId() || !this.writable(scope) || store.path !== this.store(scope).path) return
        const result = await runMemoryChoice({ home: this.host.home, projectRoot: this.host.root(), sessionId },
          scope, title, body, metadata, previous, signal)
        if (sessionId !== this.host.sessionId()) return
        if (result.ok) {
          if (scope === 'project' && kind === 'decision') this.decisions.add(result.id)
          this.projection.refresh(kind)
          this.projection.event({ action, scope, id: result.id, reason: kind })
        } else this.record(action, result.code)
      }
    }
  }

  onSessionEvent(event: SessionEvent) {
    if (event.type === 'conversation_cleared' || event.type === 'conversation_rewound' || event.type === 'conversation_restored') {
      this.reset()
    } else if (event.type === 'turn_finalized' && event.outcome === 'completed') {
      this.lastTurn = event.turnId
    } else if (event.type === 'context_compacted') {
      this.projection.refresh('compaction')
      this.checkpoint = event.turnId
      this.handoff('compaction')
    }
  }

  reset() {
    this.lastTurn = undefined
    this.handoffKey = undefined
    this.checkpoint = undefined
    this.decisions.clear()
    this.projection.refresh('switch')
  }

  /** Local, bounded extraction. Private tasks stay with the originating session. */
  handoff(reason: 'compaction' | 'exit' | 'switch') {
    if (!this.host.persistence || !(this.lastTurn || this.checkpoint)) return
    try {
      if (!this.host.canWrite('memory_write')) return
      const sessionId = this.host.sessionId()
      const turnId = reason === 'compaction' ? this.checkpoint : this.lastTurn ?? this.checkpoint
      if (!turnId) return
      const decisions = this.decisions.size && this.writable('daily') && this.writable('project') && this.host.canRead('memory_read')
        ? [...this.decisions].slice(-8) : []
      const tasks = this.host.pendingWork().slice(0, 6)
      if (this.host.canRead('scratchpad') && scratchpadText(this.host.home, sessionId))
        tasks.push('Check the current session scratchpad for outstanding tasks.')
      const lines = tasks.map(line => line.trim()).filter(line => line && !unsafe.test(line) && !containsCredential(line))
      const body = lines.join('\n').slice(0, 1200)
      const key = hashKey(body)
      const save = body && this.handoffKey !== key && this.writable('session')
      if (!save && !decisions.length) return
      const events = runHandoff({
        home: this.host.home, projectRoot: this.host.root(), sessionId, turnId, reason, decisions,
        body: save ? body : undefined, allowUpdate: this.host.canWrite('memory_update')
      })
      for (const event of events) {
        if (event.id && event.scope === 'session') this.handoffKey = key
        if (event.id && event.scope === 'daily') this.decisions.clear()
        if (event.id) this.projection.refresh(reason)
        this.projection.event(event)
      }
    } catch {
      this.record('handoff', 'unavailable')
    }
  }
}
