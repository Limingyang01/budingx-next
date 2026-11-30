// Tool argument summaries (SP006).
// Shared by the live reducer and the restored transcript so a resumed
// session shows the same one-line tool summary as the original run.
import { stripVTControlCharacters } from 'node:util'
import { agentCompletionSummary } from './agent-card.js'
import type { ToolTranscriptEntry } from './types.js'

/** Summarize a tool input into a single short line. */
export function toolArgument(input: unknown, name?: string): string {
  if (input && typeof input === 'object') {
    const values = input as Record<string, unknown>
    const targets = name === 'Agent' ? [values.description] : [values.path, values.pattern, values.query, values.url]
    const target = targets.find(
      (value): value is string => typeof value === 'string' && value.length > 0
    )
    return summarizeInput(target ?? (Object.keys(values).length ? input : undefined))
  }
  return summarizeInput(input)
}

/** Render an arbitrary value as text, truncated to a readable length. */
export function summarizeInput(input: unknown): string {
  if (input === undefined || input === null) return ''
  const text = typeof input === 'string' ? input : JSON.stringify(input)
  if (!text) return ''
  return text.length > 60 ? text.slice(0, 59) + '…' : text
}

const agentUsageFooter = /\r?\n\r?\n<usage>total_tokens: (\d+)\r?\ntool_uses: (\d+)\r?\nduration_ms: (\d+)<\/usage>$/

export function toolResultDisplay(entry: ToolTranscriptEntry, ascii: boolean, expanded: boolean): string {
  const result = stripVTControlCharacters(entry.result ?? '').trim()
  const agentTool = entry.text.startsWith('Agent(') || entry.text.startsWith('TaskOutput(')
  const usage = agentTool ? agentUsageFooter.exec(result) : null
  if (usage) {
    const body = result.slice(0, usage.index).trimEnd()
    const status = /^(?:status: (cancelled|budget)|AGENT_(?:CANCELLED|BUDGET):)/.test(body)
      ? 'cancelled' : entry.status === 'error' || /^status: failed\b/.test(body) ? 'failed' : 'completed'
    const summary = agentCompletionSummary(status, { tokens: Number(usage[1]), toolUses: Number(usage[2]) }, Number(usage[3]))
    if (expanded && body) return summary + '\n' + body
    if (status === 'failed' && body) return body.split(/\r?\n/, 1)[0] + ' · ' + summary
    return summary
  }
  if (!result) return entry.status === 'interrupted' ? (ascii ? 'Interrupted' : '已中断') : ''
  if (expanded) return result
  const lines = result.split(/\r?\n/)
  return lines[0] + (lines.length > 1 ? (ascii ? ' (+' + (lines.length - 1) + ' lines)' : '（另有 ' + (lines.length - 1) + ' 行）') : '')
}
