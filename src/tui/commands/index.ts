// SP006 §6：内置命令注册入口。
import { isBrowserActionCommand } from '../../browser/tools.js'
import { FULL_AUTO_REQUIRED } from '../../browser/errors.js'
import type { CommandDefinition } from './types.js'
import { createCommandRegistry, type CommandRegistry } from './registry.js'
import { registerSessionCommands } from './builtin-session.js'
import { registerConfigCommands } from './builtin-config.js'
import { registerPermissionCommands } from './builtin-permission.js'
import { registerViewCommands } from './builtin-view.js'
import { EXTENDED_COMMANDS } from './builtin-extended.js'
import { AGENTS_COMMANDS } from './builtin-agents.js'
import { DIAGNOSTICS_COMMANDS } from './builtin-diagnostics.js'
import { IMAGE_COMMANDS } from './builtin-image.js'
import { TEAM_COMMANDS } from './builtin-team.js'

export type {
  CommandContext,
  CommandDefinition,
  CommandKind,
  CommandOutcome,
  CommandResult,
  ModalSlot
} from './types.js'
export { createCommandRegistry, parseCommandInput } from './registry.js'
export type { CommandRegistry, ParsedCommandInput, ResolvedCommand } from './registry.js'

/** 注册本轮全部内置命令（22 条既有 + 后续新增）。 */
export function registerBuiltinCommands(registry: CommandRegistry): CommandRegistry {
  registry.register({
    name: 'browser', kind: 'local', summary: '用自然语言让模型操作浏览器（全自动模式）',
    async run(args, context) {
      if (!isBrowserActionCommand(args)) {
        if (!context.browser || context.permission?.policy.getMode() !== 'full_access') {
          return { kind: 'text', value: FULL_AUTO_REQUIRED }
        }
        if (context.session.planMode.active) return { kind: 'text', value: '请先退出计划模式再操作浏览器' }
        return { kind: 'text', value: '', outcome: {
          handled: true, prompt: { text: args, options: { browserTask: true } }
        } }
      }
      const value = context.browser ? await context.browser(args) : FULL_AUTO_REQUIRED
      return { kind: 'text', value }
    }
  })
  registerSessionCommands(registry)
  registerConfigCommands(registry)
  registerPermissionCommands(registry)
  registerViewCommands(registry)
  for (const command of EXTENDED_COMMANDS) registry.register(command)
  for (const command of AGENTS_COMMANDS) registry.register(command)
  for (const command of DIAGNOSTICS_COMMANDS) registry.register(command)
  for (const command of IMAGE_COMMANDS) registry.register(command)
  for (const command of TEAM_COMMANDS) registry.register(command)
  return registry
}

let defaultRegistry: CommandRegistry | undefined

export function getDefaultRegistry(): CommandRegistry {
  if (!defaultRegistry) {
    defaultRegistry = registerBuiltinCommands(createCommandRegistry())
  }
  return defaultRegistry
}
