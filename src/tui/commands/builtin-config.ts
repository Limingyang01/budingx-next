import { activeProfile, uniqueModelMatch } from '../model-management.js'
import type { CommandRegistry } from './registry.js'
import { contextCommand, costCommand, effortCommand } from '../commands.js'
import { outcomeResult, pickFor } from './util.js'

export function registerConfigCommands(registry: CommandRegistry): void {
  registry.register({
    name: 'models',
    kind: 'local-jsx',
    summary: '查看、切换和管理模型（管道模式列出档案）',
    supportsNonInteractive: true,
    async run(args, context) {
      const pick = pickFor(context)
      if (args) return outcomeResult({ handled: true, error: pick('用法：/models', 'Usage: /models') })
      if (context.interactive) return outcomeResult({ handled: true, openModels: true })
      const stored = context.configStore.load()
      if (stored.models.length === 0) {
        return outcomeResult({ handled: true, message: pick('尚未存储模型档案', 'No model profiles stored yet') })
      }
      const config = context.getConfig()
      const current = activeProfile(stored, config) ?? uniqueModelMatch(stored, config)
      const lines = stored.models.map(
        (profile) =>
          `${profile.id === current?.id ? '*' : ' '} ${profile.label} — ${profile.model} (${profile.baseUrl})`
      )
      return outcomeResult({ handled: true, message: lines.join('\n') })
    }
  })

  registry.register({
    name: 'effort',
    kind: 'local-jsx',
    summary: '选择或设置思考强度',
    supportsNonInteractive: true,
    async run(args, context) {
      if (!args && context.interactive) return outcomeResult({ handled: true, openEffort: true })
      return outcomeResult(effortCommand(args, context, pickFor(context)))
    }
  })

  registry.register({
    name: 'context',
    kind: 'local-jsx',
    summary: '查看上下文占用网格，附 memory 查看召回明细',
    supportsNonInteractive: true,
    async run(args, context) {
      if (args === 'memory') return outcomeResult(contextCommand(context, pickFor(context), true))
      if (context.interactive) return outcomeResult({ handled: true, openContext: true })
      return outcomeResult(contextCommand(context, pickFor(context)))
    }
  })

  registry.register({
    name: 'cost',
    kind: 'local',
    summary: '累计 token 与预估费用',
    supportsNonInteractive: true,
    async run(_args, context) {
      return outcomeResult(costCommand(context, pickFor(context)))
    }
  })
}
