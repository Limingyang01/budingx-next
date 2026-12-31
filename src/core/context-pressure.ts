import type { Message, TurnSnapshot, Usage } from './events.js'
import type { ApiMessage, ChatRequest } from './provider.js'
import { estimateText } from './context-budget.js'
import { billedInputTokens, hashKey, toolsFingerprint } from './prompt-cache.js'
import type { MemorySnapshot, RequestCheckpoint } from './memory-context.js'

export type UsageAnchor = { key: string; hashes: string[]; input: number }

function messageKey(message: ApiMessage) {
  if (!Array.isArray(message.content)) return hashKey(JSON.stringify(message))
  return hashKey(JSON.stringify(message.content.map(part =>
    part.type === 'image_url' ? hashKey(part.image_url.url) : part.text)))
}

export function surfaceTokens(messages: ApiMessage[], history: Message[]) {
  let total = 0
  const images = history.flatMap(message => message.blocks.flatMap(block =>
    block.type === 'image' || block.type === 'tool_image' ? [block] : []))
  let index = images.length
  for (const message of [...messages].reverse()) {
    total += 4
    if (Array.isArray(message.content)) {
      for (const part of [...message.content].reverse()) {
        if (part.type === 'text') total += estimateText(part.text)
        else {
          const image = images[--index]
          total += 85 + 170 * Math.ceil((image?.width || 1024) / 512) * Math.ceil((image?.height || 1024) / 512)
        }
      }
    } else total += estimateText(message.content ?? '')
    if (message.role === 'assistant') {
      if (message.tool_calls) total += estimateText(JSON.stringify(message.tool_calls))
      if (message.reasoning_content) total += estimateText(message.reasoning_content)
    }
    if (message.role === 'tool') total += estimateText(message.tool_call_id)
  }
  return total
}

export function requestPressure(request: ChatRequest, snapshot: TurnSnapshot, endpoint: string | undefined,
  history: Message[], normalize: (messages: Message[]) => ApiMessage[], previous?: UsageAnchor, memory?: MemorySnapshot) {
  const system = request.messages.filter(message => message.role === 'system')
  const tools = request.tools?.length ? JSON.stringify(request.tools) : ''
  const key = hashKey(JSON.stringify([snapshot, endpoint, request.reasoningEffort, system, tools]))
  const messages = request.messages.filter(message => message.role !== 'system')
  const hashes = messages.map(messageKey)
  const anchored = previous?.key === key && previous.hashes.every((hash, index) => hash === hashes[index])
  let overhead: number | undefined
  const fixed = () => overhead ??= surfaceTokens(system, []) + estimateText(tools) + (memory?.tokens ?? 0)
  const before = anchored
    ? previous.input + surfaceTokens(messages.slice(previous.hashes.length), history)
    : fixed() + surfaceTokens(memory ? messages.slice(1) : messages, history)
  return {
    checkpoint(reservedOutputTokens: number, rules?: string): RequestCheckpoint {
      const ruleTokens = rules && system.some(item => item.content === rules) ? estimateText(rules) + 4 : 0
      const memoryTokens = memory?.tokens ?? 0
      const working = memory?.workingTokens ?? 0
      const body = memory ? messages.slice(1) : messages
      const historyTokens = surfaceTokens(body, history)
      let summary = 0
      let dynamic = 0
      for (const message of body) {
        if (message.role !== 'user' || typeof message.content !== 'string') continue
        if (message.content.startsWith('<compacted_summary>') || message.content.startsWith('<file_context source="branch-summary">'))
          summary += estimateText(message.content) + 4
        else if (message.content.startsWith('<file_context') || message.content.startsWith('<skill '))
          dynamic += estimateText(message.content) + 4
      }
      const breakdown = [
        { kind: 'system', tokens: surfaceTokens(system, []) - ruleTokens },
        { kind: 'rules.skills', tokens: ruleTokens },
        { kind: 'tools', tokens: estimateText(tools) },
        { kind: 'memory.snapshot', tokens: memoryTokens - working },
        { kind: 'working', tokens: working },
        { kind: 'summary', tokens: summary },
        { kind: 'dynamic', tokens: dynamic },
        { kind: 'history', tokens: historyTokens - summary - dynamic }
      ]
      return {
        model: snapshot.model, effort: request.reasoningEffort,
        systemHash: hashKey(JSON.stringify(system)),
        toolsHash: toolsFingerprint(request.tools ?? []),
        toolNames: request.tools?.map(tool => tool.name) ?? [],
        memoryHash: memory?.hash, memoryTokens, memoryCount: memory?.count ?? 0,
        memoryEntries: memory?.entries,
        memoryReason: memory?.reason, memoryVersion: memory?.version, memoryCreatedAt: memory?.createdAt,
        source: anchored ? 'provider-anchor' : 'local',
        pressure: before, estimatedTokens: breakdown.reduce((sum, item) => sum + item.tokens, 0),
        reservedOutputTokens, breakdown
      }
    },
    estimate(candidate: Message[]) {
      if (candidate === history) return before
      return fixed() + surfaceTokens(normalize(candidate), candidate)
    },
    anchor(usage?: Usage): UsageAnchor | undefined {
      const input = billedInputTokens(usage)
      if (usage?.inputTokens !== undefined && input !== undefined && Number.isSafeInteger(input) && input > 0)
        return { key, hashes, input }
    }
  }
}
