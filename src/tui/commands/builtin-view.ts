// SP006 §6.4：改动查看/回滚类命令迁移（行为与 0.5.4 一致）。
import type { CommandRegistry } from './registry.js'
import { diffCommand, undoCommand } from '../commands.js'
import { outcomeResult, pickFor } from './util.js'

export function registerViewCommands(registry: CommandRegistry): void {
  registry.register({
    name: 'diff',
    kind: 'local-jsx',
    summary: '查看本会话改动（交互模式打开对话框）',
    supportsNonInteractive: true,
    async run(args, context) {
      return outcomeResult(diffCommand(args, context, pickFor(context)))
    }
  })

  registry.register({
    name: 'undo',
    kind: 'local',
    summary: '仅撤销最近一组文件改动或指定文件',
    supportsNonInteractive: true,
    async run(args, context) {
      return outcomeResult(undoCommand(args, context, pickFor(context)))
    }
  })

  registry.register({
    name: 'rewind',
    kind: 'local-jsx',
    summary: '交互选择回退对话与关联文件的检查点',
    supportsNonInteractive: false,
    async run(args, context) {
      if (!args && context.interactive) return outcomeResult({ handled: true, openRewind: true })
      return outcomeResult({ handled: true, error: pickFor(context)(
        '/rewind 仅支持交互模式无参数回退对话与关联文件；只撤销文件请用 /undo [路径]',
        'Use /rewind interactively without arguments for conversation and files. For files only use /undo [path].'
      ) })
    }
  })
}
