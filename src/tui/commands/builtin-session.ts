// SP006 §6.4：会话类命令迁移（行为与 0.5.4 一致）。
import type { CommandRegistry } from './registry.js'
import type { SessionTreeEntry } from '../../storage/session-store.js'
import { commandHelp, formatTokens, resumeCommand, sessionsCommand, skillHelpSection } from '../commands.js'
import { outcomeResult, pickFor, type Picker } from './util.js'

function formatTree(entries: SessionTreeEntry[], pick: Picker): string {
  if (!entries.length) return pick('尚无已保存的会话', 'No saved sessions yet')
  const lines = [pick(
    '◆ 可派生  /fork [sessionId] --at <message-id>    /resume <sessionId> [--summary]',
    '◆ Fork point  /fork [sessionId] --at <message-id>    /resume <sessionId> [--summary]'
  )]
  for (const entry of entries) {
    const origin = entry.forkedFrom
    const parent = origin ? ' ← ' + origin.sessionId + (origin.messageId ? ' @ ' + origin.messageId : '') : ''
    const current = entry.current ? pick(' [当前]', ' [current]') : ''
    lines.push(entry.sessionId + current + parent + '  ' + entry.title)
    for (const node of entry.nodes) {
      const edge = node.parentId ? ' ← ' + node.parentId : ''
      const state = node.id === entry.leafId ? pick(' [叶]', ' [leaf]') :
        node.active === false ? pick(' [历史]', ' [history]') : ''
      const details = [node.role, node.model, node.effort].filter(Boolean).join(' · ')
      lines.push('  ' + (node.forkable ? '◆ ' : '  ') + node.id + edge + state + '  ' + details)
    }
  }
  return lines.map(line => line.replace(/\p{Cc}/gu, ' ')).join('\n')
}

export function registerSessionCommands(registry: CommandRegistry): void {
  registry.register({
    name: 'help',
    kind: 'local',
    summary: '显示命令帮助与已发现技能',
    supportsNonInteractive: true,
    async run(_args, context) {
      const lang = context.lang ?? 'en'
      const pick = pickFor(context)
      return outcomeResult({
        handled: true,
        message: commandHelp(lang, context.interactive) + skillHelpSection(context, pick)
      })
    }
  })

  registry.register({
    name: 'exit',
    kind: 'local',
    summary: '退出 budingx',
    immediate: true,
    supportsNonInteractive: true,
    async run(_args, context) {
      context.exit()
      return outcomeResult({ handled: true, exit: true })
    }
  })

  registry.register({
    name: 'new',
    kind: 'local',
    summary: '在当前工作区开启新会话',
    immediate: true,
    supportsNonInteractive: true,
    async run(_args, context) {
      const pick = pickFor(context)
      const result = context.newSession?.()
      if (!result?.ok) {
        const error = result?.message
          ? pick(`无法开启新会话：${result.message}`, `Cannot start a new session: ${result.message}`)
          : pick('新会话功能不可用', 'New sessions are unavailable')
        return outcomeResult({ handled: true, error })
      }
      const message = result.saved === false
        ? pick('已开启新会话（仅在内存中，未保存）', 'New session started (memory only, not saved)')
        : pick('已开启新会话', 'New session started')
      return outcomeResult({ handled: true, message })
    }
  })

  registry.register({
    name: 'clear',
    kind: 'local',
    summary: '清空会话历史（保留项目规则）',
    immediate: true,
    supportsNonInteractive: true,
    async run(_args, context) {
      const pick = pickFor(context)
      const result = context.session.clearHistory()
      if (result?.ok === false) {
        const error = result.reason === 'busy'
          ? pick('请等待当前回合结束后再清空会话。', 'Wait for the current turn to finish before clearing.')
          : pick('无法保存清空记录，已保留当前对话。请检查存储后重试。', 'Could not save the clear marker. The current conversation was kept. Check storage and retry.')
        return outcomeResult({ handled: true, error })
      }
      return outcomeResult({
        handled: true,
        message: pick('会话已清空（项目规则保留）', 'Conversation cleared (project rules kept)')
      })
    }
  })

  registry.register({
    name: 'sessions',
    kind: 'local',
    summary: '列出已保存的会话',
    supportsNonInteractive: true,
    async run(args, context) {
      const pick = pickFor(context)
      if (!args) return outcomeResult(sessionsCommand(context, pick))
      if (args !== '--tree') return outcomeResult({ handled: true, error: pick('用法：/sessions [--tree]', 'Usage: /sessions [--tree]') })
      const tree = context.sessions?.tree?.()
      return outcomeResult(tree
        ? { handled: true, message: formatTree(tree, pick) }
        : { handled: true, error: pick('会话树不可用', 'Session tree is unavailable') })
    }
  })

  registry.register({
    name: 'resume',
    kind: 'local-jsx',
    summary: '恢复已保存的会话（交互模式打开选择面板）',
    supportsNonInteractive: true,
    async run(args, context) {
      if (!args && context.interactive) return outcomeResult({ handled: true, openResume: true })
      const pick = pickFor(context)
      if (!args.split(/\s+/).includes('--summary')) return outcomeResult(await resumeCommand(args, context, pick))
      const match = /^(?!-)(\S+)\s+--summary$/.exec(args)
      if (!match) return outcomeResult({ handled: true, error: pick('用法：/resume <sessionId> --summary', 'Usage: /resume <sessionId> --summary') })
      const sessions = context.sessions
      // Keep the standard takeover confirmation and needs-review rendering.
      const withSummary = sessions && {
        ...sessions, resume: (id: string, expected?: string) => sessions.resume(id, expected, true)
      }
      return outcomeResult(await resumeCommand(match[1], { ...context, sessions: withSummary }, pick))
    }
  })

  registry.register({
    name: 'continue',
    kind: 'local',
    summary: '恢复当前工作区最近的其他会话',
    supportsNonInteractive: true,
    async run(_args, context) {
      const pick = pickFor(context)
      const choices = context.sessions?.list() ?? []
      const latest = choices.find(entry => entry.sessionId !== context.session.id)
      if (!latest) {
        return outcomeResult({
          handled: true,
          error: pick('当前工作区没有可恢复的其他会话', 'No other resumable session in this workspace')
        })
      }
      return outcomeResult(await resumeCommand(latest.sessionId, context, pick))
    }
  })

  registry.register({
    name: 'fork',
    kind: 'local',
    summary: '从当前或已保存的会话派生独立分支',
    supportsNonInteractive: true,
    async run(args, context) {
      const pick = pickFor(context)
      const match = /^(?:(?!-)(\S+))?(?:(?:^|\s+)--at\s+(?!-)(\S+))?$/.exec(args)
      if (!match) return outcomeResult({ handled: true, error: pick(
        '用法：/fork [sessionId] [--at <message-id>]', 'Usage: /fork [sessionId] [--at <message-id>]'
      ) })
      const result = match[2]
        ? context.sessions?.fork?.(match[1], undefined, match[2])
        : context.sessions?.fork?.(match[1])
      if (!result?.ok) return outcomeResult({ handled: true, error: result?.message ?? pick('会话分支不可用', 'Session branching is unavailable') })
      const lines = [
        pick(`已切换至会话分支 ${result.sessionId}`, `Switched to session branch ${result.sessionId}`),
        ...(result.warnings ?? [])
      ]
      return outcomeResult({ handled: true, message: lines.join('\n') })
    }
  })

  registry.register({
    name: 'rename',
    kind: 'local',
    summary: '为当前会话保存标题',
    supportsNonInteractive: true,
    async run(args, context) {
      const pick = pickFor(context)
      const result = context.sessions?.rename?.(args)
      return outcomeResult(result?.ok
        ? { handled: true, message: pick('会话标题已保存', 'Session title saved') }
        : { handled: true, error: result?.message ?? pick('会话命名不可用', 'Session naming is unavailable') })
    }
  })

  registry.register({
    name: 'compact',
    kind: 'local',
    summary: '手动压缩历史以释放 token',
    supportsNonInteractive: true,
    async run(args, context) {
      const pick = pickFor(context)
      const result = await context.session.compactNow(args || undefined)
      if (!result.ok) {
        return outcomeResult({
          handled: true,
          error: pick(`压缩失败：${result.message}`, `Compact failed: ${result.message}`)
        })
      }
      return outcomeResult({
        handled: true,
        message: pick(
          `已压缩：${formatTokens(result.before)} → ${formatTokens(result.after)} token`,
          `Compacted: ${formatTokens(result.before)} → ${formatTokens(result.after)} tokens`
        )
      })
    }
  })
}
