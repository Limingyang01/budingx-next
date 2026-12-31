import { buildSummaryPrompt, renderMessagesForSummary, SUMMARY_TOKEN_CAP, validatedSummary } from './compact-summary.js'
import { isSummary, safeCutPoints } from './compaction.js'
import { estimateText } from './context-budget.js'
import { requestPressure } from './context-pressure.js'
import type { Message, TurnSnapshot, Usage } from './events.js'
import type { ChatRequest, ModelProvider } from './provider.js'

export type SummaryResult = {
  text: string
  model: string
  usage?: Usage
  requests: number
}

type SummaryOptions = {
  prefix: ChatRequest
  snapshot: TurnSnapshot
  dropped: Message[]
  instruction?: string
  maxTokens: number
  reservedOutputTokens: number
  signal: AbortSignal
  timeoutMs?: number
  request: (request: ChatRequest) => Promise<{ raw: string; usage?: Usage }>
}

function addUsage(total: Usage, usage: Usage) {
  for (const key of ['inputTokens', 'outputTokens', 'cacheReadTokens', 'cacheWriteTokens', 'totalTokens'] as const) {
    const count = usage[key]
    if (count !== undefined) total[key] = (total[key] ?? 0) + count
  }
}

/** A single deadline covers all chunks, including uncooperative provider streams. */
export async function summarize(options: SummaryOptions): Promise<SummaryResult> {
  const { prefix, snapshot, dropped, instruction, maxTokens } = options
  const timeout = new AbortController()
  const signal = AbortSignal.any([options.signal, timeout.signal])
  const timer = setTimeout(() => timeout.abort(), options.timeoutMs ?? 60_000)
  try {
    signal.throwIfAborted()
    const prior = dropped.find(isSummary)
    let previous = prior && renderMessagesForSummary([prior])
    const source = dropped.filter(message => !isSummary(message))
    const points = safeCutPoints(source).filter(index => index > 0)
    const segments: string[] = []
    let start = 0
    for (const end of [...points, source.length]) {
      const segment = renderMessagesForSummary(source.slice(start, end))
      if (segment) segments.push(segment)
      start = end
    }
    if (!segments.length) throw new Error('没有可摘要的历史')
    const history: Message[] = []
    const fixed = requestPressure(prefix, snapshot, undefined, history, () => []).estimate(history)
    const output = Math.min(SUMMARY_TOKEN_CAP, options.reservedOutputTokens || Math.floor(maxTokens / 4))
    const input = maxTokens - fixed - output - 4
    const result: SummaryResult = { text: '', model: snapshot.model, requests: 0 }
    for (let index = 0; index < segments.length;) {
      signal.throwIfAborted()
      const available = input - estimateText(buildSummaryPrompt('', instruction, previous))
      const batch: string[] = []
      let tokens = 0
      while (index < segments.length) {
        const cost = estimateText(segments[index]) + 1
        if (tokens + cost > available) break
        batch.push(segments[index++])
        tokens += cost
      }
      if (!batch.length) throw new Error('摘要请求超出上下文预算，无法安全分段')
      const prompt = buildSummaryPrompt(batch.join('\n\n'), instruction, previous)
      if (estimateText(prompt) > input) throw new Error('摘要请求超出上下文预算')
      const request: ChatRequest = {
        ...prefix,
        maxTokens: output,
        signal,
        messages: [...prefix.messages, { role: 'user', content: prompt }]
      }
      const { raw, usage } = await options.request(request)
      signal.throwIfAborted()
      if (estimateText(raw) > output) throw new Error('摘要超出输出预算')
      result.text = validatedSummary(raw, previous)
      previous = result.text
      result.requests++
      if (usage) addUsage(result.usage ??= {}, usage)
    }
    return result
  } catch (error) {
    if (signal.aborted) throw new Error(options.signal.aborted ? '摘要已取消' : '摘要请求超时')
    throw error
  } finally {
    clearTimeout(timer)
  }
}

export async function readSummary(provider: ModelProvider, request: ChatRequest, onUsage: (usage: Usage) => void) {
  const signal = request.signal!
  signal.throwIfAborted()
  const stream = provider.stream(request)
  let abort: () => void
  const stopped = new Promise<never>((_, reject) => {
    abort = () => reject(signal.reason)
    signal.addEventListener('abort', abort, { once: true })
  })
  let raw = ''
  let usage: Usage | undefined
  async function consume() {
    while (!signal.aborted) {
      const { value: event, done } = await stream.next()
      signal.throwIfAborted()
      if (done) throw new Error('摘要请求未完成')
      if (event.type === 'usage') usage = event.usage
      if (event.type === 'failed' || event.type === 'tool_call_delta') throw new Error('未能生成完整的历史摘要')
      if (event.type === 'text_delta') {
        raw += event.text
        if (raw.length > SUMMARY_TOKEN_CAP * 4) throw new Error('摘要超出输出预算')
      }
      if (event.type === 'message_completed') {
        usage = event.usage ?? usage
        if (event.finishReason !== 'stop') throw new Error('摘要请求被截断')
        return { raw, usage }
      }
    }
    throw signal.reason
  }
  try {
    return await Promise.race([consume(), stopped])
  } finally {
    signal.removeEventListener('abort', abort!)
    void stream.return(undefined).catch(() => {})
    if (usage) onUsage(usage)
  }
}
