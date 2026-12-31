import type { ComputerMode } from './efficiency.js'
import type { ComputerQuickRequest } from './quick.js'

export type { ComputerQuickRequest }

export type ParsedComputerCommand =
  | { kind: 'control'; args: string }
  | { kind: 'quick'; request: ComputerQuickRequest }
  | { kind: 'task'; text: string; mode: ComputerMode }
  | { kind: 'invalid'; usage: string }

const usage = '用法 / Usage: /computer [--auto | --dry-run | --] <任务/task>\n' +
  '/computer --quick screenshot | /computer --quick scroll up|down'

export function parseComputerCommand(raw: string): ParsedComputerCommand {
  const args = raw.trim()
  if (!args || /^(?:status|stop|revoke|allow|resolve)(?:\s|$)/i.test(args)) return { kind: 'control', args }

  const [option] = args.split(/\s+/, 1)
  const text = args.slice(option.length).trimStart()
  if (option === '--' && text) return { kind: 'task', text, mode: 'normal' }
  if (/(?:^|\s)--/.test(text)) return { kind: 'invalid', usage }
  if (!option.startsWith('--')) return { kind: 'task', text: args, mode: 'normal' }
  if (text && (option === '--auto' || option === '--dry-run'))
    return { kind: 'task', text, mode: option === '--auto' ? 'auto' : 'dry-run' }
  if (option === '--quick') {
    if (text === 'screenshot') return { kind: 'quick', request: { kind: 'screenshot' } }
    if (text === 'scroll up' || text === 'scroll down')
      return { kind: 'quick', request: { kind: 'scroll', direction: text === 'scroll up' ? 'up' : 'down' } }
  }
  return { kind: 'invalid', usage }
}
