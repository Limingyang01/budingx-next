// SP011 /team：团队状态、恢复、合并与受控回收（design §9.1）。
import type { CommandContext, CommandDefinition, CommandResult } from './types.js'
import { runTeamCommand } from '../team-command.js'

function lang(context: CommandContext): 'zh' | 'en' {
  return context.lang ?? 'zh'
}

function text(value: string, outcome?: CommandResult['outcome']): CommandResult {
  return { kind: 'text', value, ...(outcome ? { outcome } : {}) }
}

const teamCommand: CommandDefinition = {
  name: 'team',
  kind: 'local',
  summary: '打开团队管理面板，创建、编辑、切换和管理团队',
  async run(args, context) {
    if (!args.trim() && context.interactive && context.team) {
      context.team.traceOperation?.('open-panel')('success')
      return text('', { handled: true, openTeam: true })
    }
    const result = await runTeamCommand(
      args,
      {
        ...(context.team ? { team: context.team } : {}),
        ...(context.confirm && (context.interactive || !/^delete(?:\s|$)/.test(args.trim())) ? { confirm: context.confirm } : {})
      },
      lang(context)
    )
    return text(result.text)
  }
}

export const TEAM_COMMANDS: CommandDefinition[] = [teamCommand]
