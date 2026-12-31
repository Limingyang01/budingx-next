// SP006 §6：内置命令注册入口。
import { isBrowserActionCommand } from '../../browser/tools.js'
import { FULL_AUTO_REQUIRED } from '../../browser/errors.js'
import { parseComputerCommand } from '../../computer/task-args.js'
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
    name: 'computer', kind: 'local', summary: '操作已授权应用，或查看状态与急停',
    async run(args, context) {
      const command = parseComputerCommand(args)
      if (command.kind === 'invalid') return { kind: 'text', value: command.usage }
      if (command.kind === 'control') {
        return { kind: 'text', value: context.computer
          ? await context.computer(command.args)
          : 'Computer Use 需要当前交互桌面会话' }
      }
      if ((command.kind === 'task' && !context.computer) || context.computerPermissions?.platformSupported === false)
        return { kind: 'text', value: 'Computer Use 需要当前交互桌面会话' }
      if (context.computerPermissions && !context.computerPermissions.enabled)
        return { kind: 'text', value: context.lang === 'en'
          ? 'Computer Use is off. Enable it in /computer-permissions.'
          : 'Computer Use 已关闭，请在 /computer-permissions 开启' }
      if (!context.computerSupported)
        return { kind: 'text', value: 'Computer Use 需要当前交互桌面会话' }
      if (context.permission?.policy.getMode() !== 'full_access')
        return { kind: 'text', value: 'Computer Use 需要完全权限' }
      if (context.session.planMode.active)
        return { kind: 'text', value: '请先退出计划模式再使用 Computer Use' }
      if (command.kind === 'quick') {
        if (!context.computerQuick) return { kind: 'text', value: context.lang === 'en'
          ? 'Computer Use quick actions are unavailable.' : '当前会话不支持 Computer Use 快捷操作' }
        const { request } = command
        const value = request.kind === 'scroll'
          ? await context.computerQuick(request, context.confirm)
          : await context.computerQuick(request)
        return { kind: 'text', value }
      }
      return { kind: 'text', value: '', outcome: {
        handled: true, prompt: { text: command.text, options: {
          computerTask: true, ...(command.mode === 'normal' ? {} : { computerMode: command.mode })
        } }
      } }
    }
  })
  registry.register({
    name: 'computer-permissions', kind: 'local-jsx', summary: '管理 Computer Use 开关与应用授权',
    async run(_args, context) {
      return context.interactive
        ? { kind: 'text', value: '', outcome: { handled: true, openComputerPermissions: true } }
        : { kind: 'text', value: context.lang === 'en' ? 'Open /computer-permissions in the interactive terminal.'
          : '请在交互终端打开 /computer-permissions' }
    }
  })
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
      if (/^(?:openFile|reveal)(?:\s|$)/.test(args.trim()) && !context.interactive)
        return { kind: 'text', value: '请在交互终端中打开已下载文件。' }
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
