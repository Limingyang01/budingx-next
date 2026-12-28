// Tool argument summaries (SP006).
// Shared by the live reducer and the restored transcript so a resumed
// session shows the same one-line tool summary as the original run.
import { stripVTControlCharacters } from 'node:util'
import { displayPath, displaySize } from '../../browser/download-format.js'
import { agentCompletionSummary } from './agent-card.js'
import type { ToolTranscriptEntry } from './types.js'

/** Summarize a tool input into a single short line. */
export function toolArgument(input: unknown, name?: string): string {
  if (name?.startsWith('computer_') || (name === 'Computer' && typeof input !== 'object')) return ''
  if (input && typeof input === 'object') {
    const values = input as Record<string, unknown>
    if (name === 'Computer') {
      return typeof values.action === 'string' && /^[a-z_]{1,32}$/.test(values.action)
        ? values.action === 'windows' ? 'list_windows' : values.action
        : ''
    }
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
  if (/^(?:Browser\(|computer_[a-z_]+(?: · (?:Windows|macOS))?\()/.test(entry.text) && result.startsWith('{')) {
    try {
      const file = JSON.parse(result).download
      if (file?.recoverable) return '交付失败，可用 retryDelivery 重试保存，无需重新导出'
      if (file?.state === 'failed' || file?.state === 'cancelled' || file?.state === 'unconfirmed')
        return '下载未确认，请先核对文件，勿重复点击'
      if (file?.state === 'pending') return '等待文件导出，请查询同一下载任务'
      if (file?.state === 'timeout') return '下载超时，尚未确认文件，请勿重复点击'
      if (file?.availability === 'missing') return '已保存的文件已移除'
      if (file?.availability === 'changed') return '文件已变化，请重新核对'
      if (file?.state === 'completed' && file.persistent && typeof file.artifact?.path === 'string' &&
          Number.isSafeInteger(file.artifact.bytes)) {
        const path = displayPath(file.artifact.path)
        const name = path.split(/[\\/]/).at(-1)
        return '下载完成 · ' + name + ' · ' + displaySize(file.artifact.bytes) + '\n' + path
      }
    } catch { /* Ordinary or truncated tool output. */ }
  }
  const lines = result.split(/\r?\n/)
  return lines[0] + (lines.length > 1 ? (ascii ? ' (+' + (lines.length - 1) + ' lines)' : '（另有 ' + (lines.length - 1) + ' 行）') : '')
}
